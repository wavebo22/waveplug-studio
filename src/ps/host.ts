// What the panel needs from Photoshop. Implemented for real UXP (uxpHost.ts) and for the
// browser preview (main.preview.ts) so the UI can be developed without Photoshop.
//
// Results follow Photoshop's Generative Fill model: one layer group per fill, one masked pixel
// layer per variation inside it, exactly one variation visible. New
// variations are always generated from the document *without* the group, i.e. from the original.

import type { Pixels } from "../core/image/png.ts";
import type { FileDropItem, FileDropResult, FileDropSpot } from "../core/layers/fileDrop.ts";
import type { Rect } from "../core/image/region.ts";
import type { Side, TaskType } from "../core/workflow/profile.ts";
import type { ToolLayer, ToolResult } from "../core/layers/smart.ts";
import type { DocScan, SlimKind } from "../core/layers/slim.ts";
import type { CanvasView } from "../core/overlay/protocol.ts";
import type { VectorInput } from "../core/overlay/svgFragment.ts";
import type { LayerAction, MoveStep, TreeLayer } from "../core/layers/tree.ts";

export type Pads = Record<Side, number>;

export interface DocInfo {
  id: number;
  name: string;
  width: number;
  height: number;
  /** "RGBColorMode" etc. */
  mode: string;
  bits: number;
}

export interface FillGroup {
  kind: TaskType;
  /** outpaint: pixels added on each side (the original image sits inside at left/top) */
  pads?: Pads;
  docId: number;
  /** the layer group's id */
  layerId: number;
  name: string;
  /** bounds of the fill area in the document (the selection's bounds when it was created) */
  rect: Rect;
}

export interface Variation {
  layerId: number;
  number: number;
  label: string;
  prompt: string;
  visible: boolean;
}

export interface LayerInfo { id: number; name: string; depth: number; kind: string }

/** The active layer, for upscaling one layer. */
export interface ActiveLayer { id: number; name: string; kind: string; rect: Rect }

export interface Capture {
  doc: DocInfo;
  /** area that was read and will be sent to ComfyUI */
  rect: Rect;
  image: Pixels;
  /** 1-channel, 255 = repaint */
  selection: Pixels;
}

export const FILL_PREFIX = "AI填充 · ";
export const EXPAND_PREFIX = "AI扩图 · ";
export const GENERATE_PREFIX = "AI生成 · ";
export const UPSCALE_PREFIX = "AI放大 · ";
export const BLEND_PREFIX = "AI融图 · ";
export const EXTRACT_PREFIX = "AI抠图 · ";

export const padsLabel = (p: Pads) => `←${p.left} →${p.right} ↑${p.top} ↓${p.bottom}`;
export function parsePads(name: string): Pads | null {
  const m = /←(\d+)\s*→(\d+)\s*↑(\d+)\s*↓(\d+)/.exec(name);
  return m ? { left: +m[1], right: +m[2], top: +m[3], bottom: +m[4] } : null;
}

/** Layer mask for a variation: `pixels` cover `rect`; everything outside is hidden or revealed. */
export interface VariationMask { pixels: Pixels; rect: Rect; outside: "hide" | "reveal" }

export interface PsHost {
  readonly kind: "uxp" | "mock";
  activeDoc(): DocInfo | null;
  docExists(id: number): boolean;
  /** Bounds of the active selection, or null when there is none. */
  selectionBounds(docId: number): Promise<Rect | null>;
  /** AI 拆层 · 调整范围: selects `rect`, then Photoshop's own 变换选区 (its handles on the canvas) until
   *  the user presses Enter — the new selection's bounds; null when they press Esc. */
  editRect?(docId: number, rect: Rect): Promise<Rect | null>;
  /** Replaces the selection with these rectangles (their union), one undo step (AI 拆层 shows a part's box). */
  selectRects?(docId: number, rects: Rect[]): Promise<void>;
  /** The composite of `rect` (null: the whole document), scaled down to at most `maxPixels`
   *  pixels, RGB or RGBA (AI 拆层's thumbnail and zoomed-in crops). Read only. */
  docPixels?(docId: number, rect: Rect | null, maxPixels: number): Promise<Pixels>;
  /** Where the document's canvas is on screen (for the floating bar, native/overlay); Photoshop only. */
  canvasView?(docId: number): Promise<CanvasView | null>;
  /** Photoshop's raw view bounds only (one cheap read), to notice the canvas moving */
  viewBounds?(docId: number): Promise<string | null>;
  /** Exact grayscale pixels of the active selection (not just its rectangular bounds). */
  selectionMask(docId: number, rect: Rect): Promise<Pixels>;
  /** The fill group the active layer is (or is inside), else null. */
  activeFillGroup(): Promise<FillGroup | null>;
  /** All AI fill groups in the document (top to bottom). */
  listFillGroups(docId: number): { layerId: number; name: string; kind: TaskType }[];
  /** A fill group by id, or null if it no longer exists / has no variations. */
  fillGroupById(docId: number, layerId: number): Promise<FillGroup | null>;
  /** Fails with a readable message if the group is gone. */
  refreshFillGroup(g: FillGroup): Promise<FillGroup>;
  /** The group's own mask over its rect (used when adding variations without a new selection). */
  groupMask(g: FillGroup): Promise<Pixels>;
  /** Reads composite pixels of `rect`; `hide` (fill groups) is hidden while reading. */
  capture(docId: number, rect: Rect, selection: "active" | Pixels, hide?: FillGroup | readonly FillGroup[]): Promise<Capture>;
  listLayers(docId: number): LayerInfo[];
  /** Pixels of a layer (RGBA when it has transparency), long edge capped at `maxEdge`. */
  layerPixels(docId: number, layerId: number, maxEdge?: number): Promise<Pixels>;
  layerThumbnail(docId: number, layerId: number, size: number): Promise<string>;
  /** The (first) selected layer of the document, or null. */
  activeLayer(docId: number): ActiveLayer | null;
  /** All selected layers of the document (top to bottom as Photoshop lists them). */
  activeLayers(docId: number): ActiveLayer[];
  /** A layer's own pixels at full resolution (RGBA when it has transparency) and where they are. */
  layerImage(docId: number, layerId: number): Promise<{ pixels: Pixels; rect: Rect }>;
  /** Writes the layer's own pixels (alpha kept) to `waveplug_drag_<sessionId>_<order>.png` in the
   *  temporary folder, for dragging out of Photoshop (native/overlay hands the file to Windows).
   *  `path` is the file's native path; `remove()` deletes it (never throws). The PSD is not touched. */
  exportLayerPng(docId: number, layerId: number, sessionId: string, order: number): Promise<{ path: string; rect: Rect; remove(): Promise<void> }>;
  /** For drags into vector programs: where the layer's pixels are (bounds without effects) and,
   *  for text and shape layers, the descriptors `svgFragment.ts` turns into SVG. Read only. */
  layerDragInfo(docId: number, layerId: number, kind: string): Promise<{ rect: Rect | null; vector: VectorInput | null; res: number }>;
  /** the document's current history state id (changes with every edit, undo or redo), null if unknown */
  docVersion(docId: number): string | null;
  /** 拖拽文件置入 (core/layers/fileDrop.ts): places files dropped on the WaveLayer panel into the
   *  active document above the selected layer, each as a linked or an embedded smart object, as one
   *  undo step; with no document open the files are opened instead. `file` is what the drop gave
   *  (a UXP entry, or an object with a native path). */
  /** `at`: the insertion line in the WaveLayer list (none: above the active layer, as Photoshop does) */
  placeDroppedFiles?(files: FileDropItem[], at?: FileDropSpot | null): Promise<FileDropResult>;
  /** 从网页拖入: downloads the image addresses (http(s) or data:) to the temporary folder; each
   *  becomes a file to place, or a failure with why (not an image, no answer). */
  downloadDropImages?(urls: string[]): Promise<{ files: FileDropItem[]; failed: string[] }>;
  /** 从网页拖入 words: a new text layer with them, in the middle of the active document. One undo step. */
  addDroppedText?(text: string): Promise<void>;
  /** 从网页拖入 through the helper: the native path of the folder it writes images into */
  webDropFolder?(): Promise<string | null>;
  /** …and the images it wrote there (`file` names), as files to place (embedded) */
  webDropItems?(files: { file: string; name: string }[]): Promise<{ items: FileDropItem[]; failed: string[] }>;
  /** Places the PNG as an embedded smart object directly above `layerId`, scaled to cover `rect`,
   *  named `name`, with the layer's opacity and blend mode; the original layer is hidden. One undo step. */
  placeUpscaledLayer(docId: number, layerId: number, png: Uint8Array, rect: Rect, name: string): Promise<number>;
  /** Image currently on the clipboard (pasted through Photoshop), or null if there is none. */
  clipboardImage(maxEdge: number): Promise<Pixels | null>;

  variations(g: FillGroup): Promise<Variation[]>;
  showVariation(g: FillGroup, layerId: number): Promise<void>;
  /** Selects the outer AI result group so Photoshop and WaveLayer highlight the same AI layer. */
  selectFillGroup(g: FillGroup): Promise<void>;
  /** Shows / hides the whole fill (compare with the original). Not recorded in history. */
  setFillVisible(g: FillGroup, visible: boolean): Promise<void>;
  deleteVariation(g: FillGroup, layerId: number): Promise<void>;
  /** New, empty fill group for the area `rect` (an outpaint group when `pads` is given, a
   *  text-to-image / upscale group when `kind` says so; an upscale group is named by `prompt`). */
  createFillGroup(docId: number, rect: Rect, prompt: string, pads?: Pads, kind?: TaskType): Promise<FillGroup>;
  /** New RGB 8-bit document (text-to-image without an open document, upscale results). */
  createDocument(width: number, height: number, name: string): Promise<DocInfo>;
  /** Places the PNG (which covers `placement` in document pixels) as the next variation with the
   *  given layer mask, and shows it. */
  addVariation(g: FillGroup, png: Uint8Array, placement: Rect, prompt: string, mask: VariationMask): Promise<Variation>;
  /** Moves layer `layerId` (e.g. a fill group) directly below layer `belowId`. */
  placeBelow(docId: number, layerId: number, belowId: number): Promise<void>;
  /** AI 拆层: the layer group (an AI result with its one variation) merged into one plain pixel
   *  layer named `name`, at the group's place, no variations left; its new id. */
  flattenGroup?(docId: number, layerId: number, name: string): Promise<number>;
  /** AI 拆层: the layers (next to each other) as one smart object named `name`; its id. */
  toSmartObject?(docId: number, layerIds: readonly number[], name: string): Promise<number>;
  /** Grows the canvas by `pads` (part of the document's history). */
  expandCanvas(docId: number, pads: Pads): Promise<DocInfo>;
  /** Small composite image of the whole document, for the expand editor. */
  docThumbnail(docId: number, maxEdge: number): Promise<string>;
  thumbnail(g: FillGroup, layerId: number, size: number): Promise<string>;
  /** Called (debounced) whenever document, selection or layers may have changed. */
  onChange(cb: () => void): void;
}

/** 工具 · 智能对象: each acts on the layers selected in the active document, as one undo step. */
export interface LayerTools {
  /** Layers of the active document with their smart-object details, or null without a document. */
  inspect(): Promise<ToolLayer[] | null>;
  /** 断开链接: selected instances get their own copy of the shared content */
  makeUnique(): Promise<ToolResult>;
  /** 查找同源: selects every instance sharing content with a selected smart object */
  selectSameSource(): Promise<ToolResult>;
  /** 转换为智能对象: all selected layers into one, or each into its own */
  convert(separately: boolean): Promise<ToolResult>;
  /** 转为可编辑: smart objects with image / vector / linked content become embedded ones whose
   *  content is a PSB, at full resolution, with their transform kept */
  makeEditable(): Promise<ToolResult>;
  /** 解包图层: smart objects back into their layers */
  unpack(): Promise<ToolResult>;
  resetTransform(): Promise<ToolResult>;
  /** null when the user cancels the file / folder picker */
  replaceContents(): Promise<ToolResult | null>;
  exportContents(): Promise<ToolResult | null>;
  /** 裁剪边缘: clears faint pixels and small specks of selected pixel layers (清理强度 0–1) */
  trimEdges(strength: number): Promise<ToolResult>;
  /** 像素岛: how many layers splitting the selected pixel layers would make */
  countIslands(minArea: number, merge: number): Promise<number>;
  /** 像素岛: each island (≥ minArea px; pieces ≤ merge px apart count as one) into its own layer */
  splitIslands(minArea: number, merge: number): Promise<ToolResult>;
  /** 按行拆分文字: each line of the selected text layers into its own text layer, in place */
  splitTextLines(): Promise<ToolResult>;
  /** 批量重命名: sets each layer's name (core/layers/batchRename.ts worked them out), one undo step */
  renameLayers(names: { id: number; name: string }[]): Promise<ToolResult>;
  /** 文档优化: what the active document holds that could go, or null without a document */
  scanDoc(): Promise<DocScan | null>;
  /** 文档优化: removes the given kinds of items (one undo step); `only`: just these layers of them (文档检查) */
  slim(kinds: SlimKind[], only?: number[]): Promise<ToolResult>;
  /** Photoshop's 清理 → 全部 (history, clipboard, caches); can't be undone */
  purgeMemory(): Promise<void>;
}

/** 文档检查: what the local checks need from the active document (core/check/rules.ts). */
export interface DocChecker {
  /** null without a document or when `docId` isn't the active one */
  read(docId: number): Promise<import("../core/check/rules.ts").CheckDoc | null>;
  /** replaces `from` with `to` once in a text layer (one undo step); false when `from` is gone */
  setText(docId: number, id: number, from: string, to: string): Promise<boolean>;
  /** 一键统一: font / size / colour of whole text and fill layers, one undo step */
  restyle(docId: number, edits: import("../core/check/rules.ts").StyleEdit[]): Promise<{ done: number; skipped: string[] }>;
  /** text layers' contents and how many style ranges each has (AI 改写) */
  textInfo(docId: number, ids: number[]): Promise<{ id: number; text: string; ranges: number }[]>;
  /** AI 改写: each layer's whole text replaced, when it still is `from` (one undo step) */
  rewrite(docId: number, edits: { id: number; from: string; to: string }[]): Promise<{ done: number; skipped: string[] }>;
}

export interface LayerDeleteResult {
  kind: "delete";
  deleted: number[];
  skipped: { id: number; name: string; reason: string }[];
  selected: number | null;
}

/** WavePlug 图层 panel: the active document's layer tree, kept in step with Photoshop's Layers panel. */
/** `history`: the undo step's name; `onlyIf`: checked inside the step, just before each move,
 *  with the layer's and its parent's current names (a step whose check fails is dropped). */
export interface MoveOptions { history?: string; onlyIf?: (name: string, parentName: string) => boolean }

export interface LayerTree {
  /** Copies staged references (any open PSD) into an open PSD (the active one by default): inside one
   *  new group (the workbench) or one by one (发送到), back at their place on the canvas; one undo
   *  step of the target. Source PSDs must still be open; nothing is removed from them. */
  placeStaged(
    entries: import("../core/layers/workbench.ts").StagedLayer[],
    options?: import("./uxpWorkbench.ts").WorkbenchPlacementOptions,
  ): Promise<import("./uxpWorkbench.ts").WorkbenchPlacementResult>;
  /** The open documents (for 发送到 and the workbench's target / rebinding by docKey). */
  openDocs(): Promise<import("../core/layers/workbench.ts").OpenDoc[]>;
  /** Each staged layer as Photoshop has it now: its name, or null when its document or the layer is gone. */
  probeStaged(refs: { docId: number; layerId: number }[]): Promise<({ name: string } | null)[]>;
  /** Keeps a PNG of the layer in the plugin's data folder (core/layers/workbench.ts snapName): its file
   *  name, or null when the layer has no pixels to keep. Changes no document. */
  snapshotStaged(docId: number, docKey: string, layerId: number): Promise<string | null>;
  /** Deletes snapshot files no entry uses any more. */
  dropSnapshots(names: string[]): Promise<void>;
  /** All layers top to bottom with their status, and the selected ids; null without a document.
   *  `docKey`: the document across sessions (its file, or its name before it is saved). */
  read(): Promise<{ docId: number; docKey: string; layers: TreeLayer[]; selected: number[]; width: number; height: number } | null>;
  /** Photoshop's colour picker starting from `hex` ("#rrggbb"): the colour chosen, or null when cancelled. */
  pickColor(hex: string): Promise<string | null>;
  /** Selects `ids` and runs a layer command on them (one undo step). `arg`: the new name (rename),
   *  the adjustment (adjustment, a key of ADJUSTMENTS), "on" / "off" (toggleMask, toggleEffects). */
  /** Deletion also reports which IDs Photoshop actually removed, which were skipped, and the
   *  surviving selection. Other layer commands return void. */
  run(docId: number, action: LayerAction, ids: number[], arg?: string, opts?: RunOptions): Promise<void | LayerDeleteResult>;
  /** Makes exactly `ids` the selected layers (none when empty). */
  select(docId: number, ids: number[]): Promise<void>;
  /** AI 整理: the text of these text layers (others are left out). Read only. */
  texts(docId: number, ids: number[]): Promise<Map<number, string>>;
  /** AI 整理: renames layers and puts adjacent siblings into new named groups
   *  (core/assistant/organize.ts checked the plan), one undo step. */
  organize(docId: number, plan: { renames: { id: number; name: string }[]; groups: { name: string; ids: number[] }[] }): Promise<ToolResult>;
  /** Shows / hides `ids` (one Photoshop call, however many: a drag down the eye column). */
  setVisible(docId: number, ids: number[], visible: boolean): Promise<void>;
  /** Runs the moves (core/layers/tree.ts dropPlan) as one undo step. */
  move(docId: number, steps: MoveStep[], opts?: MoveOptions): Promise<ToolResult>;
  /** Alt-drag duplicates whole layers/groups (including AI variants), positions the copies in
   *  list order and selects only the copies, all in one Photoshop undo state. */
  copy(docId: number, steps: MoveStep[]): Promise<{ done: number; skipped: string[]; ids: number[] }>;
  /** Small pictures of the layers, each the whole `canvas` at most `size` px each way (like Photoshop's
   *  own): null for a layer without one, undefined when Photoshop couldn't read it just now; `mask`:
   *  the layer mask. One modal call. */
  /** 悬停高亮: the layer's shape — its coverage at most `size` px a side and where that lies in the
   *  document (px). null: nothing to show (empty, a layer that can't be read). */
  shape?(docId: number, layerId: number, size: number): Promise<{ bounds: { left: number; top: number; right: number; bottom: number }; width: number; height: number; alpha: Uint8Array } | null>;
  /** 总览图 (AI 整理 › 参考图层画面): the layers' own pictures, numbered 1… in cells on one or more
   *  JPEG sheets (core/image/contactSheet.ts); `cells[i]`: where layers[i] went (null: unreadable). */
  layerSheets?(docId: number, layers: { id: number; bounds: { left: number; top: number; right: number; bottom: number } }[]): Promise<{ images: string[]; cells: (import("../core/image/contactSheet.ts").Cell | null)[] }>;
  thumbnails(docId: number, layers: { id: number; mask?: boolean | "vector"; bounds?: { left: number; top: number; right: number; bottom: number } }[], canvas: { width: number; height: number }, size: number): Promise<(string | null | undefined)[]>;
  /** Called when layers may have been painted on / transformed: the edited ids, or "all" after an undo. */
  onEdited(cb: (ids: number[] | "all") => void): void;
  /** Called (debounced) when the layers may have changed, by the user or by the panel's own commands. */
  onChange(cb: () => void): void;
  /** Called when the user targets the active layer's pixels or one of its masks in Photoshop itself
   *  (Photoshop doesn't tell the panel about its own commands). */
  onTarget(cb: (part: TargetPart) => void): void;
}

/** `above`: a new layer / group / adjustment goes above this group rather than into it (an AI result
 *  group, which the panel shows as one layer), in the same undo step */
/** `afterDeleteSelect`: the next visible layer picked by the panel before a delete;
 *  the Photoshop implementation validates that this layer survived before selecting it. */
export interface RunOptions { above?: number; afterDeleteSelect?: number | null; artboardIds?: number[] }

/** what of the active layer Photoshop paints on: its pixels, layer mask, vector mask or smart filter mask */
export type TargetPart = "layer" | "mask" | "vmask" | "filterMask";

/** 新建填充或调整图层 menu: key, label */
export const ADJUSTMENTS: [string, string][] = [
  ["solidColor", "纯色（前景色）"], ["brightness", "亮度/对比度"], ["levels", "色阶"], ["curves", "曲线"], ["exposure", "曝光度"],
  ["vibrance", "自然饱和度"], ["hueSaturation", "色相/饱和度"], ["colorBalance", "色彩平衡"], ["blackAndWhite", "黑白"],
  ["photoFilter", "照片滤镜"], ["channelMixer", "通道混合器"], ["invert", "反相"], ["posterize", "色调分离"], ["threshold", "阈值"],
  ["selectiveColor", "可选颜色"],
];
