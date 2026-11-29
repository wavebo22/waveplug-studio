// AI 拆层（规划部分）: DeepSeek (deepseek-flash) looks at a thumbnail of the picture and lists its
// separate parts — a short distinguishing name for each (it becomes the 心宝抠图 workflow's 物件名)
// and a rough box. Each part is then cut out by 心宝抠图 from a crop around its box, so the target
// fills the frame and the workflow's ~1 MP goes to that one part. Pure (tests/assistant_decompose.test.ts):
// the thumbnail size, what the model is told, checking its answer, and the crops.

import { type Rect, rectH, rectW } from "../image/region.ts";
import { type InkMap, alignTextBoxes, withoutInk } from "../image/textAlign.ts";

export type DecomposeDetail = "coarse" | "medium" | "fine";
export const isDecomposeDetail = (v: string): v is DecomposeDetail => v === "coarse" || v === "medium" || v === "fine";

/** DeepSeek scales every image to about this many pixels (api-docs.deepseek.com/guides/vision): a
 *  bigger thumbnail costs upload time and shows it nothing more. */
export const DECOMPOSE_MAX_PIXELS = 1300 * 1300;
/** More parts than this and one run takes too long (each part is one 心宝抠图 run). */
export const DECOMPOSE_MAX_PARTS = 30;
/** Longest name accepted (it goes into the 心宝 prompt 「抠出【…】」). */
const MAX_NAME = 24;
/** Boxes are given on a 0–1000 scale of the thumbnail's width and height. */
export const BOX_SCALE = 1000;

export type PartKind = "object" | "text";

export interface DecomposePart {
  name: string;
  kind: PartKind;
  /** what is cut out and removed: `raw` grown by a margin (less once aligned), in document pixels */
  box: Rect;
  /** where the model says the part is (or, aligned, where the text really is), no margin */
  raw: Rect;
  /** after alignTextParts: true — moved onto what is in the picture; false — nothing found near it
   *  that fits, the model's box kept (未校准: check it, or set it from a selection) */
  aligned?: boolean;
  /** 去除顺序 within its kind (DeepSeek's `remove`, 1 first; parts it gave none follow in list order) */
  remove: number;
  /** the box was set from a selection by the user */
  manual?: boolean;
  /** 编号分块 (core/assistant/regions.ts): the part's exact shape (255 inside) — `pixels` cover
   *  `rect` (document pixels), at the analysis' size (resize to use) */
  mask?: { rect: Rect; pixels: import("../image/png.ts").Pixels };
  /** 编号分块: the region numbers it was made of; a region DeepSeek didn't place: 未分类 */
  regions?: number[];
  unclassified?: boolean;
  /** 新版 前景主体: a graphic in front, or behind (most of its regions' pixels) */
  layer?: "front" | "back";
  /** the box came from the second, zoomed-in look (applyRefine) */
  refined?: boolean;
  /** what is sent to 心宝抠图: the box grown by a margin, in document pixels */
  crop: Rect;
}

export interface DecomposePlan {
  /** front to back (the first one is on top) */
  parts: DecomposePart[];
  /** parts of the answer left out, and why (shown under the list) */
  dropped: string[];
  /** parts merged because they plainly belong together (mergeClose), "A + B" each */
  merged?: string[];
}

export interface Size { width: number; height: number }

/** The thumbnail sent to DeepSeek: same aspect, at most DECOMPOSE_MAX_PIXELS, never enlarged. */
export function visionSize(width: number, height: number): Size {
  if (width * height <= DECOMPOSE_MAX_PIXELS) return { width: Math.round(width), height: Math.round(height) };
  const s = Math.sqrt(DECOMPOSE_MAX_PIXELS / (width * height));
  return { width: Math.max(1, Math.floor(width * s)), height: Math.max(1, Math.floor(height * s)) };
}

/** Two looks at the picture, asked at the same time: the objects and graphics, and the text. Each
 *  request then counts one kind of thing only — together, the text crowded the objects out and the
 *  boxes were looser (11-27 tests). */
export type DecomposePass = "objects" | "text";

const DETAIL_GUIDE: Record<DecomposePass, Record<DecomposeDetail, string>> = {
  objects: {
    coarse: "拆分粒度：粗。只列 1～3 个最主要的部分（主插画、大的前景物件），小东西归到它挨着的部分里，不单独列出。",
    medium: "拆分粒度：中。一般 2～6 个：每一组连在一起的插画算一个，每个单独摆放、和别的东西分开的物件或明显的装饰图形各算一个。",
    fine: "拆分粒度：细。一般 4～10 个：单独摆放的小装饰、小图标、logo 的图形部分、线框、分隔线、箭头也单独列出。连在一起的一组插画仍然算一个，不要拆开。",
  },
  text: {
    coarse: "拆分粒度：粗。挨在一起的文字合成一块（如标题和副标题、一整段价格说明），但画面里每一处文字都要被某一块包含，不要漏。",
    medium: "拆分粒度：中。画面里所有文字都要列：标题、副标题、每段文案、每个价格、每个列表、标签、地址各算一块；同一句话或同一个列表换行的几行算一块。文字多就多列，不要因为数量多而漏掉。",
    fine: "拆分粒度：细。每一块排版上独立的文字都单独列出：颜色、字号、方向（横排 / 竖排）不同，或者中间有明显空白的文字分开列；很小的说明文字、角标、地址也要列，不要漏。",
  },
};

const GRID_NOTE = "附图上叠了一层品红色的细网格线，把宽和高各分成 10 格；上边和左边的数字 1～9 是网格线的位置，表示 100～900。网格线不是画面内容，只是帮你读坐标。";
const ORDER_NOTE = "每一项还要给出 remove：去除顺序（从 1 开始的整数，不重复）。这些部分抠出来以后，会按这个顺序一个一个从原图上抹掉、补出后面的背景，每次都在上一次的结果上继续。";
const BOX_RULE = "box 是范围 [左, 上, 右, 下]，按附图的宽和高换算成 0～1000 的整数（0 是左边或上边，1000 是右边或下边），对照网格线读数。框要贴着边缘：左边对齐最左的一点，右边对齐最右的一点，上下也一样。";

export const DECOMPOSE_SYSTEM: Record<DecomposePass, string> = {
  objects: `你是图像拆层助手。用户要把一张平面图拆成 Photoshop 里的独立图层：每个部分会被单独抠出来、放到自己的图层上，再从原图上抹掉。这一次你只负责文字以外的东西（文字由另一位助手负责，而且会先被去掉；背景留在原图上）。只输出 JSON。

${GRID_NOTE}

要列的东西：
- 插画、主体和物件：人物、动物、产品、器物、食物、植物……
- 装饰图形：对话气泡、线框、色块、贴纸、图标、logo 的图形部分、印章、箭头、分隔线……

规则：
1. 整体优先：互相接触、重叠、摆在一起组成一个画面的一组东西，算一个部分，整体框住，不要拆成多个。例如一桌静物插画（茶炉、茶壶、果盘、花瓶、茶杯和撒在旁边的核桃）连同飘在上面的烟雾、热气和投影，就是一个「茶炉静物插画」。只有和别的东西明显分开、单独摆放的才单独列。宁可框大一点，也不要漏掉其中一部分。
2. 不要列任何文字（标题、文案、价格、logo 里的字都不要列）。
3. 不要列背景（天空、墙面、地面、桌面、纸张纹理、纯色或渐变底、铺满画面的纹理等）。
4. 名字用中文，是一个简短的名词短语（不超过 12 个字），说清它是什么，例如「茶炉静物插画」「绿色办公椅」「橙色对话气泡框」。只有画面里有相似的东西时，才加位置或颜色区分。不要写动作和描述句。
5. 按从前到后的顺序排列：挡住别人的写在前面，被挡住的写在后面。
6. ${BOX_RULE}框住它的完整外形，包括烟雾、投影、细小的枝叶；被别的东西（包括文字）挡住的部分也估算进去。
7. 看不清、太小（不到画面的百分之一）的东西不要列。
8. ${ORDER_NOTE}挡住别人的先去除；互不遮挡时，小的、周围背景简单的先去除，大的、压在复杂背景上的后去除。

输出格式：{"parts":[{"name":"名字","box":[左,上,右,下],"remove":1}]}`,
  text: `你是图像拆层助手。用户要把一张平面图拆成 Photoshop 里的独立图层。这一次你只负责画面里的文字（图像和装饰由另一位助手负责）。请找出每一块文字和它的位置。只输出 JSON。

${GRID_NOTE}

规则：
1. 只列文字：标题、副标题、标语、正文、价格、标签、角标、logo 里的字、画面里物件上印着的大字等。不要列图形和图像。
2. 一块文字是排版上连在一起的一组字：同一句话换行的几行算一块；颜色、字号、方向（横排 / 竖排）不同，或中间有明显空白的，分成不同的块。
3. 名字写成「文字“……”」，引号里是这块文字的内容（太长写开头 8 个字左右再加……）。
4. ${BOX_RULE}框住这块文字所有笔画的外缘，包括描边、阴影、和文字连在一起的下划线或装饰符号。
5. 按从上到下、从左到右的顺序排列。
6. 看不清的小字不要列。
7. ${ORDER_NOTE}文字会在抠图形之前先全部去掉：压在图形、插画或别的文字上面的先去除；互不相干时，小的先去除，大的后去除。

输出格式：{"parts":[{"name":"文字“……”","box":[左,上,右,下],"remove":1}]}`,
};

export const REFINE_SYSTEM = `你是图像定位助手。用户会给你几张从同一张大图里裁出来的局部图，每张图说明要找的是哪个东西。请在每张局部图里找到它，给出贴边的范围。只输出 JSON。

每张局部图上叠了一层品红色的细网格线，把宽和高各分成 10 格；上边和左边的数字 1～9 是网格线的位置，表示 100～900。网格线不是画面内容。

规则：
1. box 是这个东西在这张局部图里的完整外形 [左, 上, 右, 下]，按这张局部图的宽和高换算成 0～1000 的整数，对照网格线读数。框要贴着它的边缘，不要留空白；被别的东西挡住的部分也估算进去。东西超出局部图边缘时，那一边写 0 或 1000。
2. 名字里的位置词（左边、右上角……）指的是在整张大图里的位置，不是在局部图里。
3. 局部图里找不到这个东西时，box 写 null。
4. i 是局部图的编号，每张图都要回答。

输出格式：{"boxes":[{"i":1,"box":[左,上,右,下]},{"i":2,"box":null}]}`;

/** The user message that goes with the thumbnail, for one of the two looks. */
export function decomposeRequest(pass: DecomposePass, detail: DecomposeDetail, thumb: Size, hint = ""): string {
  const parts = [
    `附图是要拆层的画面（${thumb.width}×${thumb.height} 像素，叠了读坐标用的网格线）。`,
    DETAIL_GUIDE[pass][detail],
  ];
  const h = hint.replace(/\s+/g, " ").trim().slice(0, 300);
  if (h) parts.push(`用户的补充要求（只看和${pass === "text" ? "文字" : "图像、物件"}有关的部分）：${h}`);
  return parts.join("\n");
}

/** The two answers as one, for parseDecomposeAnswer: the text on top (in a layout it nearly always
 *  is), then the objects front to back; each item's kind is set by which look found it. A look that
 *  failed is null. */
export function combineAnswers(text: unknown, objects: unknown): { parts: unknown[] } {
  const list = (v: unknown, kind: PartKind) => {
    const l = v && typeof v === "object" ? (v as { parts?: unknown }).parts : null;
    return Array.isArray(l) ? l.map(x => x && typeof x === "object" ? { ...x, kind } : x) : [];
  };
  return { parts: [...list(text, "text"), ...list(objects, "object")] };
}

const num = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;

/** A 0–1000 box from the answer as document pixels, or why it can't be used. */
function boxOf(v: unknown, size: Size): Rect | string {
  if (!Array.isArray(v) || v.length !== 4) return "没有给出范围";
  const n = v.map(num);
  if (n.some(x => x === null)) return "范围不是数字";
  let [x1, y1, x2, y2] = n as number[];
  if ([x1, y1, x2, y2].some(x => x < -10 || x > BOX_SCALE + 10)) return "范围超出画面";
  if (x2 < x1) [x1, x2] = [x2, x1];
  if (y2 < y1) [y1, y2] = [y2, y1];
  const cl = (x: number) => Math.max(0, Math.min(BOX_SCALE, x));
  const r = {
    left: Math.floor(cl(x1) / BOX_SCALE * size.width), top: Math.floor(cl(y1) / BOX_SCALE * size.height),
    right: Math.ceil(cl(x2) / BOX_SCALE * size.width), bottom: Math.ceil(cl(y2) / BOX_SCALE * size.height),
  };
  if (rectW(r) < 2 || rectH(r) < 2) return "范围太小";
  return r;
}

export interface CropOptions {
  /** each box grows by this share of its longer side (at least 0.8% of the picture's), so 心宝抠图
   *  gets room around the part: DeepSeek's boxes are off by 3–5% of the picture (default 0.15;
   *  0: the model's box as it is) */
  pad?: number;
  /** margin on each side, as a share of the box's longer side (default 0.25) */
  margin?: number;
  /** a crop is at least this many pixels wide and high, so a small part keeps some context (default 384) */
  minSide?: number;
}

/** The region sent to 心宝抠图 for one part: its box grown by a margin and to a minimum size, kept
 *  inside the picture (shifted rather than cut where it can). */
export function cropFor(box: Rect, size: Size, opts: CropOptions = {}): Rect {
  const m = Math.round(Math.max(rectW(box), rectH(box)) * (opts.margin ?? 0.25));
  const minSide = opts.minSide ?? 384;
  const span = (lo: number, hi: number, limit: number): [number, number] => {
    let a = lo - m, b = hi + m;
    const want = Math.min(limit, Math.max(b - a, minSide));
    const grow = want - (b - a);
    if (grow > 0) { a -= Math.floor(grow / 2); b += Math.ceil(grow / 2); }
    if (a < 0) { b -= a; a = 0; }
    if (b > limit) { a -= b - limit; b = limit; }
    return [Math.max(0, a), Math.min(limit, b)];
  };
  const [left, right] = span(box.left, box.right, size.width);
  const [top, bottom] = span(box.top, box.bottom, size.height);
  return { left, top, right, bottom };
}

/** `box` grown by `pad` of its longer side (at least 0.8% of the picture's longer side), inside the picture. */
export function padBox(box: Rect, size: Size, pad = 0.15): Rect {
  if (pad <= 0) return box;
  const m = Math.round(Math.max(Math.max(rectW(box), rectH(box)) * pad, Math.max(size.width, size.height) * 0.008));
  return {
    left: Math.max(0, box.left - m), top: Math.max(0, box.top - m),
    right: Math.min(size.width, box.right + m), bottom: Math.min(size.height, box.bottom + m),
  };
}

/** Checks DeepSeek's answer: parts with a usable name and box, in its order (front to back), names
 *  made unique, at most DECOMPOSE_MAX_PARTS. `size` is the document's (the boxes are scaled to it). */
export function parseDecomposeAnswer(value: unknown, size: Size, crop: CropOptions = {}, region?: Rect): DecomposePlan {
  // only `region` of the picture was shown: the boxes are read against it, then moved into the
  // document (padding and crops are the document's, so they may reach outside the region)
  const seen: Size = region ? { width: rectW(region), height: rectH(region) } : size;
  const ox = region?.left ?? 0, oy = region?.top ?? 0;
  const list = value && typeof value === "object" ? (value as { parts?: unknown }).parts : null;
  if (!Array.isArray(list)) return { parts: [], dropped: ["DeepSeek 没有列出任何部分"] };
  const dropped: string[] = [];
  const area = seen.width * seen.height;
  const raw: { name: string; kind: PartKind; box: Rect; remove: number }[] = [];
  for (const item of list) {
    const o = item && typeof item === "object" ? item as { name?: unknown; kind?: unknown; box?: unknown; remove?: unknown } : {};
    const name = typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim() : "";
    if (!name) { dropped.push("有一项没有名字"); continue; }
    const got = boxOf(o.box, seen);
    if (typeof got === "string") { dropped.push(`「${name}」${got}`); continue; }
    const box = { left: got.left + ox, top: got.top + oy, right: got.right + ox, bottom: got.bottom + oy };
    if (rectW(box) * rectH(box) < area * 0.001) { dropped.push(`「${name}」太小`); continue; }
    if (rectW(box) >= seen.width * 0.95 && rectH(box) >= seen.height * 0.95) { dropped.push(`「${name}」铺满了整个${region ? "选区" : "画面"}，像是背景`); continue; }
    const r = typeof o.remove === "string" && /^\d+$/.test(o.remove.trim()) ? Number(o.remove) : o.remove;
    raw.push({ name, kind: o.kind === "text" ? "text" : "object", box, remove: typeof r === "number" && Number.isFinite(r) && r > 0 ? r : Infinity });
  }
  // text is never merged here: its boxes are about to be aligned against the picture, and merged on
  // DeepSeek's drifted places a list's lines came out as one wrong block (11-28: 15 texts → 6).
  // Graphics only when one mostly covers the other — not for being near (a seal 10 px from the
  // illustration was swallowed by it).
  const { items, merged } = mergeClose(raw, -1, { text: false });
  const parts: Omit<DecomposePart, "remove">[] = [];
  const rank: number[] = [];
  const used = new Map<string, number>();
  for (const it of items) {
    let name = it.name.length > MAX_NAME ? it.name.slice(0, MAX_NAME) : it.name;
    if (parts.length >= DECOMPOSE_MAX_PARTS) { dropped.push(`「${name}」超过 ${DECOMPOSE_MAX_PARTS} 个`); continue; }
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    if (n > 1) name = `${name}（${n}）`;
    const padded = padBox(it.box, size, crop.pad);
    parts.push({ name, kind: it.kind, box: padded, raw: it.box, crop: cropFor(padded, size, crop) });
    rank.push(it.remove);
  }
  return { parts: rankRemoval(parts, rank), dropped, merged };
}

/** `remove` as 1, 2, 3… within each kind: DeepSeek's order (ties and parts without one in list order). */
export function rankRemoval(parts: Omit<DecomposePart, "remove">[], rank: readonly number[]): DecomposePart[] {
  const out = parts.map(p => ({ ...p, remove: 0 }));
  for (const kind of ["text", "object"] as const) {
    const idx = out.map((p, i) => i).filter(i => out[i].kind === kind).sort((a, b) => (rank[a] - rank[b]) || (a - b));
    idx.forEach((i, n) => { out[i].remove = n + 1; });
  }
  return out;
}

/** The parts of `kind` in their removal order. */
export function removalOrder<T extends { kind: PartKind; remove: number }>(parts: readonly T[], kind: PartKind): T[] {
  return parts.filter(p => p.kind === kind).sort((a, b) => a.remove - b.remove);
}

/** Two parts of the same kind closer than this share of the picture's longer side are one part. */
export const MERGE_GAP = 0.01;
/** …and so are two that overlap by at least this share of the smaller one. */
export const MERGE_OVERLAP = 0.6;

/** Parts of the same kind that plainly belong together — one mostly over the other (a cow's head and
 *  its outline), or nearly touching — merged into one (the box around both, the names joined),
 *  repeatedly until nothing more merges. Kept at the place of the first. `merged`: what was joined. */
export function mergeClose<T extends { name: string; kind: PartKind; box: Rect }>(parts: readonly T[], gap: number, opts: { text?: boolean } = {}): { items: T[]; merged: string[] } {
  const items = parts.map(p => ({ ...p, names: [p.name] }));
  const close = (a: Rect, b: Rect) => {
    const iw = Math.min(a.right, b.right) - Math.max(a.left, b.left), ih = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    // overlapping (a chair under a cow's head is normal): only when one is mostly over the other
    if (iw > 0 && ih > 0) return iw * ih >= MERGE_OVERLAP * Math.min(rectW(a) * rectH(a), rectW(b) * rectH(b));
    const dx = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right)), dy = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
    return Math.max(dx, dy) <= gap;
  };
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < items.length && !again; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.kind !== b.kind || a.kind === "text" && opts.text === false || !close(a.box, b.box)) continue;
      a.box = { left: Math.min(a.box.left, b.box.left), top: Math.min(a.box.top, b.box.top), right: Math.max(a.box.right, b.box.right), bottom: Math.max(a.box.bottom, b.box.bottom) };
      a.names.push(...b.names);
      if ("remove" in a && "remove" in b) (a as { remove: number }).remove = Math.min((a as { remove: number }).remove, (b as { remove: number }).remove);
      items.splice(j, 1);
      again = true;
      break;
    }
  }
  const merged = items.filter(it => it.names.length > 1).map(it => it.names.join(" + "));
  const out = items.map(({ names, ...it }) => ({ ...it, name: names.length > 1 ? joinNames(names, it.kind) : it.name }) as unknown as T);
  return { items: out, merged };
}

/** One name for merged parts: 「奶牛头和红色奶牛轮廓线」; texts as one quoted text. */
function joinNames(names: readonly string[], kind: PartKind): string {
  if (kind === "text") {
    const inner = names.map(n => /^文字“(.*)”$/.exec(n)?.[1] ?? n);
    return `文字“${inner.join(" ")}”`;
  }
  return names.join("和");
}

// ── 细化: a second look, each part in a zoomed-in crop of the full-resolution picture ──

/** Crops per refine request (the request body is limited to 48 MiB; PNG crops are ~1–2 MB each). */
export const REFINE_BATCH = 6;
/** A refine crop is read at most this many pixels. */
export const REFINE_MAX_PIXELS = 900 * 900;

/** What the second look sees for one part: its first box with plenty of room around it (the first
 *  box may be off), at least a fifth of the picture's short side. */
export function refineRegion(box: Rect, size: Size): Rect {
  const long = Math.max(rectW(box), rectH(box), 1);
  const m = Math.max(long * 0.5, Math.max(size.width, size.height) * 0.06);
  return cropFor(box, size, { margin: m / long, minSide: Math.round(Math.min(size.width, size.height) * 0.2) });
}

/** The text of the refine request for these parts' crops (numbered from 1 in this request). */
export function refineRequest(names: readonly string[]): string {
  return [`下面 ${names.length} 张是从同一张大图里裁出来的局部图，按顺序编号：`,
    ...names.map((n, i) => `第 ${i + 1} 张：找「${n}」`)].join("\n");
}

/** The parts with their boxes widened to cover the refine answers' too (one per batch of REFINE_BATCH parts, null
 *  where the request failed); a part whose crop got no usable box keeps its first box. `regions`
 *  are refineRegion's, in the parts' order. Crops are worked out again from the new boxes. */
export function applyRefine(parts: readonly DecomposePart[], regions: readonly Rect[], answers: readonly unknown[], size: Size, crop: CropOptions = {}): { parts: DecomposePart[]; notes: string[] } {
  const notes: string[] = [];
  const out = parts.map((p, j) => {
    const answer = answers[Math.floor(j / REFINE_BATCH)];
    const list = answer && typeof answer === "object" ? (answer as { boxes?: unknown }).boxes : null;
    const want = j % REFINE_BATCH + 1;
    const item = Array.isArray(list) ? list.find(x => x && typeof x === "object" && Number((x as { i?: unknown }).i) === want) as { box?: unknown } | undefined : undefined;
    const r = regions[j];
    const b = item && item.box != null && r ? boxOf(item.box, { width: rectW(r), height: rectH(r) }) : null;
    if (!b || typeof b === "string") {
      notes.push(`「${p.name}」${answer == null ? "细化请求失败" : item?.box === null ? "细化时没找到" : "细化没有给出范围"}，用第一次的框`);
      return { ...p, refined: false };
    }
    const raw = { left: r.left + b.left, top: r.top + b.top, right: r.left + b.right, bottom: r.top + b.bottom };
    // not touching the first box at all: the second look found something else
    if (raw.right <= p.box.left || raw.left >= p.box.right || raw.bottom <= p.box.top || raw.top >= p.box.bottom) {
      notes.push(`「${p.name}」细化的结果和第一次差得太远，用第一次的框`);
      return { ...p, refined: false };
    }
    // both looks are off by a few per cent, in different directions (11-27 log): the part is inside
    // either box, so the union goes to 心宝抠图
    const q = padBox(raw, size, crop.pad);
    const box = { left: Math.min(q.left, p.box.left), top: Math.min(q.top, p.box.top), right: Math.max(q.right, p.box.right), bottom: Math.max(q.bottom, p.box.bottom) };
    const both = { left: Math.min(raw.left, p.raw.left), top: Math.min(raw.top, p.raw.top), right: Math.max(raw.right, p.raw.right), bottom: Math.max(raw.bottom, p.raw.bottom) };
    return { ...p, box, raw: both, crop: cropFor(box, size, crop), refined: true };
  });
  return { parts: out, notes };
}

// ── 校准: the text boxes moved onto the text in the picture (core/image/textAlign.ts) ──

/** an aligned box's margin: about 0.8% of the picture's longer side (anti-aliasing, a shadow) —
 *  the 15% is for DeepSeek's errors, which the alignment took out */
export const ALIGNED_PAD = 0.02;
/** an aligned graphic's margin, of its longer side: faint parts (steam, a soft shadow) are no ink */
export const ALIGNED_OBJECT_PAD = 0.04;

/** The plan with its parts aligned against `m`, an ink map of `area` of the document scaled by
 *  `scale` (ink-map pixels per document pixel), the graphics against `objects` when given (the
 *  分区图's, core/image/qwenMaps.ts): the text first, then the graphics with the placed
 *  text's ink taken away (so the illustration's box doesn't take in the title). An aligned graphic
 *  keeps a margin (ALIGNED_OBJECT_PAD): faint parts of it (steam, a soft shadow) aren't ink. */
export function alignTextParts(plan: DecomposePlan, m: InkMap, area: Rect, scale: number, size: Size, crop: CropOptions = {}, objects?: InkMap): DecomposePlan {
  // with the 分区图 the text map is clean: its lines are the candidates
  const units = !!objects;
  const toImg = (r: Rect): Rect => ({ left: (r.left - area.left) * scale, top: (r.top - area.top) * scale, right: (r.right - area.left) * scale, bottom: (r.bottom - area.top) * scale });
  const toDoc = (r: Rect): Rect => ({
    left: Math.max(0, Math.floor(r.left / scale + area.left)), top: Math.max(0, Math.floor(r.top / scale + area.top)),
    right: Math.min(size.width, Math.ceil(r.right / scale + area.left)), bottom: Math.min(size.height, Math.ceil(r.bottom / scale + area.top)),
  });
  const parts = plan.parts.slice();
  const run = (kind: PartKind, map: InkMap, pad: number | undefined) => {
    const list = parts.map((p, i) => ({ p, i })).filter(x => x.p.kind === kind);
    if (!list.length) return [];
    const got = alignTextBoxes(map, list.map(x => toImg(x.p.raw)), { units: units && kind === "text", chars: list.map(x => expectedChars(x.p.name)) });
    const placed: Rect[] = [];
    list.forEach(({ p, i }, k) => {
      const a = got[k];
      const raw = a.ok ? toDoc(a.box) : null;
      if (!raw || rectW(raw) < 2 || rectH(raw) < 2) { parts[i] = { ...p, aligned: false }; return; }
      placed.push(a.box);
      const box = padBox(raw, size, pad);
      parts[i] = { ...p, raw, box, crop: cropFor(box, size, crop), aligned: true };
    });
    return placed;
  };
  const texts = run("text", m, ALIGNED_PAD);
  const om = objects ?? m;
  run("object", texts.length ? withoutInk(om, texts) : om, ALIGNED_OBJECT_PAD);
  return { ...plan, parts };
}

/** How many characters a text part's name says it has (CJK 1, digits / Latin / ¥ about half, the
 *  punctuation a little); null when unknown (no quoted text, or cut short with 「……」). */
export function expectedChars(name: string): number | null {
  const m = /^文字[“"「](.*)[”"」]$/.exec(name.trim());
  if (!m || /…|\.\.\./.test(m[1])) return null;
  let n = 0;
  for (const ch of m[1]) {
    if (/\s/.test(ch)) continue;
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) n += 1;
    else if (/[0-9A-Za-z¥$€£%]/.test(ch)) n += 0.55;
    else n += 0.4;
  }
  return n >= 1 ? n : null;
}

/** The part with its box set by hand (a selection in Photoshop): taken as it is, a small margin. */
export function withManualBox(p: DecomposePart, sel: Rect, size: Size, crop: CropOptions = {}): DecomposePart {
  const raw = { left: Math.max(0, Math.round(sel.left)), top: Math.max(0, Math.round(sel.top)), right: Math.min(size.width, Math.round(sel.right)), bottom: Math.min(size.height, Math.round(sel.bottom)) };
  const box = padBox(raw, size, ALIGNED_PAD);
  return { ...p, raw, box, crop: cropFor(box, size, crop), aligned: true, manual: true, mask: undefined, unclassified: false };
}
