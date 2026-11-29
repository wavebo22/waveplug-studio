// External surfaces (外附介面): UI the plugin shows outside its UXP panels, drawn natively by the
// WavePlug overlay helper (native/overlay, a Windows program) — UXP can't draw past a panel's
// edge. The plugin stays the only place that works anything out or touches Photoshop; a surface
// draws the state it is sent and reports what the user did there.
//
// One WebSocket (ws://127.0.0.1:OVERLAY_PORT, JSON text frames) carries every surface; each
// message names its surface (`panel`). Same shapes as native/overlay/src/protocol.rs.
// A surface's state is a set of named sections, and only the sections that changed are sent
// (see sections.ts). To add a surface: docs in native/overlay/HANDOFF.md, 「新增一個外附介面」.

import type { Rect } from "../image/region.ts";

export const OVERLAY_PORT = 47821;
export const OVERLAY_URL = `ws://127.0.0.1:${OVERLAY_PORT}`;

/** A screen rectangle in physical pixels (what Photoshop's view bounds and Windows both use). */
export interface ScreenRect { left: number; top: number; right: number; bottom: number }

/** plugin → helper */
export type OverlayCommand =
  | { type: "hello" }
  /** put surface `panel` up, placed against `view` (Photoshop's canvas on screen) */
  | { type: "show"; panel: string; view: ScreenRect | null }
  | { type: "hide"; panel: string }
  /** the canvas moved on screen while nothing else changed: the helper moves every window */
  /** where the canvas is (null: no document open): the status bar and every window follow it */
  | { type: "canvas"; view: ScreenRect | null }
  /** the surface's state; `rev` only grows per surface, so the helper drops anything older */
  | { type: "state"; panel: string; rev: number; sections: Record<string, unknown> }
  /** a notice in the bottom-right corner of `view` (shared by every surface; shown even while
   *  no surface is up), gone after `ms` or a click */
  | { type: "toast"; title: string; text: string; view: ScreenRect | null; ms: number }
  /** Start or reconcile the configured local ComfyUI process under the native helper. */
  | { type: "manage-comfy"; path: string; base: string; closeWithPhotoshop: boolean; restartIfNeeded: boolean; disableBrowser: boolean; startIfMissing: boolean; restart?: boolean }
  /** 性能监视 (helper ≥ MONITOR_HELPER_VERSION, native/overlay/src/monitor.rs): a small click-through
   *  box in the canvas's bottom-right corner with CPU / memory / GPU / Photoshop / ComfyUI numbers,
   *  measured by the helper. `comfy`: ComfyUI's address for its video-memory row. */
  | { type: "monitor"; on: boolean; comfy: string }
  /** 卡死保护 (helper ≥ HANG_HELPER_VERSION, native/overlay/src/hang.rs): when Photoshop hasn't
   *  answered for `seconds`, the helper asks whether to back up Photoshop's auto-recovery files
   *  (beside the document in `docs` they belong to), keep waiting, or close Photoshop. `docs` are
   *  the open documents (`path` "" when never saved), sent again whenever they change. */
  | { type: "hang-guard"; on: boolean; autoBackup: boolean; seconds: number; docs: HangDoc[] }
  /** 牵手 Illustrator (helper ≥ BRIDGE_HELPER_VERSION): a message for the other panel, relayed by
   *  the helper (core/overlay/bridge.ts) */
  | { type: "bridge"; to: "illustrator"; msg: unknown }
  /** Start the helper's exe again and quit the running copy; the ComfyUI it started keeps running. */
  | { type: "restart-helper" }
  /** 更新提醒's 「更新」: the helper installs the update it found (native/overlay/src/autoupdate.rs) */
  | { type: "update-now" }
  /** A normal WaveLayer row began dragging; the native surface tracks the global cursor until release. */
  | { type: "layer-drag-start"; docId: number; layers: { layerId: number; name: string }[]; totalCount: number; thumb?: string }
  /** Escape / cancellation: stop the external reference drop without changing the layer. */
  | { type: "layer-drag-cancel" }
  /** Independent native cursor-following card; data is limited to small cached thumbnails. */
  | { type: "layer-drag-preview-start"; layers: { layerId: number; name: string; thumb?: string }[]; totalCount: number }
  | { type: "layer-drag-preview-update"; action: string; tone: "move" | "copy" | "delete" | "workbench" | "invalid" }
  | { type: "layer-drag-preview-end" }
  /** 外置删除区 for the drag under way (helper ≥ TRASH_HELPER_VERSION): placed beside where the
   *  drag began, against `view` (the canvas) when the panel is beside it; `enabled`: something
   *  dragged can be deleted (else shown grey, never a target); `action`: the card's text over it */
  | { type: "layer-drag-trash"; view: ScreenRect | null; enabled: boolean; action: string }
  /** A WaveLayer row is hovered: a thin frame around `rect` on screen, cut to `clip` (the canvas
   *  view). Click-through and never activated; `rect: null` takes it away. */
  | { type: "hover-frame"; rect: ScreenRect | null; clip?: ScreenRect }
  /** 画布拆层 (board.rs): every part's box on the canvas (screen px), `active` with handles; no parts:
   *  the board goes. Click-through except presses inside a part, which the board takes. */
  | { type: "decompose-board"; parts: { id: number; rect: ScreenRect; label: string; color: string; dim: boolean }[]; clip?: ScreenRect; active?: number | null }
  /** A WaveLayer drag left the panel: PNGs for `totalCount` layers are being written (cross-app drag).
   *  `keys` (one per layer version) let the helper say which it already has (external-drag-cached). */
  | { type: "external-drag-prepare"; sessionId: string; docId: number; totalCount: number; keys: string[] }
  /** Every PNG is written; the helper copies them into its own cache (no image bytes on the socket). */
  | { type: "external-drag-ready"; sessionId: string; files: ExternalDragFile[] }
  /** `done` of `total` layers are exported so far: the helper's card shows the progress. */
  | { type: "external-drag-progress"; sessionId: string; done: number; total: number }
  /** The drag ended without the helper taking it over (or export failed). */
  | { type: "external-drag-cancel"; sessionId: string; reason: string }
  /** WaveLayer's right-click menu as a native menu at the cursor (native/overlay/src/menu.rs);
   *  answered by `menu-result`. */
  | { type: "menu-open"; menuId: string; title: string; items: MenuNode[] }
  /** Take the menu away (Esc, the document changed); without an id: whatever is open. */
  | { type: "menu-close"; menuId?: string }
  /** 从网页拖入 (helper ≥ WEBDROP_HELPER_VERSION, native/overlay/src/webdrop.rs): a drag without
   *  files entered the panel — the helper puts its drop catcher over the drop area (CSS px of the
   *  panel) with the point clientX/clientY under the cursor; images are written into `folder`.
   *  `on: false` takes it away. Answered by web-drop / web-drop-leave. */
  | { type: "web-catch"; on: true; clientX: number; clientY: number; left: number; top: number; width: number; height: number; folder: string }
  | { type: "web-catch"; on: false }
  /** 状态栏 (helper ≥ STATUSBAR_HELPER_VERSION): the WaveLayer panel's hints, state and last result
   *  on the bar along the canvas' bottom edge (the 性能监视 meters sit at its right) */
  | { type: "status-bar"; on: boolean; hints: StatusBarHint[]; state: StatusBarPart[]; message: StatusBarPart | null; mode?: StatusBarMode | null; view?: ScreenRect }
  /** 悬停高亮 (helper ≥ TINT_HELPER_VERSION): the hovered layer's shape (`width` × `height` coverage,
   *  base64) stretched over `rect` and tinted (`color` "#rrggbb", helper ≥ CHECK_HELPER_VERSION;
   *  the usual blue without it); no rect: take it away */
  | { type: "hover-tint"; rect: ScreenRect | null; clip?: ScreenRect; width?: number; height?: number; alpha?: string; color?: string }
  /** 检查结果 window (helper ≥ CHECK_HELPER_VERSION): the WavePlug 图层 panel is under the cursor right
   *  now (the user just clicked 检查 in it); the helper takes the window there and keeps the check
   *  window beside it */
  | { type: "panel-anchor" }
  /** the hovered item's layer rows in the 图层 panel (CSS px of its page) and their colour: the
   *  window's lines go to them too (helper ≥ ASSIST_HELPER_VERSION); no rows: none */
  | { type: "issue-rows"; left: number; right: number; rows: { top: number; bottom: number }[]; color?: string }
  /** 按键 (helper ≥ KEYS_HELPER_VERSION): report Ctrl / Shift / Alt while on (renew within 3 s) */
  | { type: "watch-keys"; on: boolean }
  /** 快捷键 (native/overlay/src/hotkey.rs): while on, Ctrl+F in Photoshop is taken from Photoshop
   *  (its 上次滤镜 doesn't run) and comes here as paste-in-place. Sent on every connect. */
  | { type: "hotkeys"; on: boolean }
  /** The settings for what the helper does (APP_SETTING_KEYS), for the WavePlug app window's
   *  功能设置: sent on connect and whenever one changes. Answered by app-settings-set. */
  | { type: "app-settings"; settings: Record<string, string | boolean> }
  /** open the WavePlug app window on a page ("settings": 功能设置, where all settings live) */
  | { type: "open-app"; tab: string };

/** An open document for 卡死保护: its name and file path ("" when never saved). */
export interface HangDoc { name: string; path: string }

/** 卡死保护 asks after this long without an answer from Photoshop. */
export const HANG_SECONDS = 20;

/** 卡死保护's documents from the open documents' keys (a key is the file path once saved). */
export function hangDocs(docs: { name: string; docKey: string }[]): HangDoc[] {
  return docs.map(d => ({ name: d.name, path: /[\\/]/.test(d.docKey) ? d.docKey : "" }));
}

/** One row of a menu: a command (`id`), a submenu (`children`), a heading (neither) or a separator. */
export interface MenuNode {
  /** what comes back when the row is picked */
  id?: string;
  label?: string;
  /** shown at the right: a shortcut */
  hint?: string;
  enabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  children?: MenuNode[];
}

/** The helper version that first shows menus (menu-open). */
export const MENU_HELPER_VERSION = "0.8.0";

/** One exported layer of a cross-app drag; `path` is a native file path, `order` is list order (0 = top).
 *  `key` names this layer version; `path` is "" when the helper already has that key exported. */
export interface ExternalDragFile {
  layerId: number; name: string; path: string; order: number; key?: string;
  /** where the PNG's pixels sit in the document (px): the helper's combined SVG keeps the layers'
   *  positions relative to each other */
  rect?: { left: number; top: number; right: number; bottom: number };
  /** text / shape layers: the layer as an SVG fragment in document pixels (svgFragment.ts);
   *  missing when it can't be expressed (the PNG goes instead) */
  vector?: string;
  /** the document's resolution (ppi): the combined SVG lands at the layers' printed size */
  res?: number;
}

export type ExternalDragStatus = "dropped" | "cancelled" | "rejected" | "error";

/** helper → plugin, about a cross-app drag session. */
export type ExternalDragEvent =
  /** the answer to prepare: the keys the helper already has exported (no PNG needed for those) */
  | { type: "external-drag-cached"; sessionId: string; keys: string[] }
  /** the helper has its own copies: the plugin's temporary files can go */
  | { type: "external-drag-files-copied"; sessionId: string }
  /** the system drag (DoDragDrop) is over; the plugin may never see a mouseup, so this ends the drag */
  | { type: "external-drag-finished"; sessionId: string; status: ExternalDragStatus; effect: "copy" | "none" | "embed"; target?: string; count?: number };

/** helper → plugin. `action` is the surface's own (checked by that surface). */
export type ComfyManagerStatus = {
  type: "comfy-status";
  state: "not-configured" | "path-missing" | "remote" | "starting" | "ready" | "already-running" | "managed-running" | "restart-required" | "autostart-disabled" | "external-running" | "failed" | "timeout";
  message: string;
  owned: boolean;
};

/** helper → plugin, 从网页拖入 */
export type WebDropEvent =
  | { type: "web-drop"; files: { file: string; name: string }[]; html: string; text: string; url: string; formats: string[] }
  | { type: "web-drop-leave" };

export type UpdateEvent = Extract<OverlayEvent, { type: "update-available" | "update-progress" }>;

export type OverlayEvent =
  /** liveRoot: where a one-click update puts the plugin's code; appExe: the installed WavePlug.exe */
  | { type: "ready"; version: string; liveRoot?: string; appExe?: string }
  /** a newer WavePlug (dev: the source folder has new commits) */
  | { type: "update-available"; version: string; notes: string; dev: boolean }
  | { type: "update-progress"; text: string; done: boolean; ok: boolean }
  | { type: "action"; panel: string; action: unknown }
  /** Photoshop's window moved or changed size: send `show` again with the new view */
  | { type: "view-request"; panel: string }
  | ComfyManagerStatus
  | ExternalDragEvent
  /** the row picked in menu `menuId` (its id), or null when the menu was closed */
  | { type: "menu-result"; menuId: string; item: string | null }
  /** the WaveLayer drag was let go over the 外置删除区: delete what was dragged */
  | { type: "layer-drag-trash-drop" }
  /** the drag card is over another program and nothing was prepared: export now */
  | { type: "external-drag-wanted" }
  /** Ctrl / Shift / Alt as held now (after watch-keys on) */
  | { type: "keys"; ctrl: boolean; shift: boolean; alt: boolean }
  /** Ctrl+F was pressed in Photoshop (hotkeys on): run Photoshop's 原位粘贴 */
  | { type: "paste-in-place" }
  /** 画布拆层 (board.rs): what the user did on part `id`; edit carries the box let go (screen px) */
  | { type: "decompose-input"; action: "hover" | "select" | "edit" | "toggle" | "dblclick"; id: number; left?: number; top?: number; right?: number; bottom?: number }
  /** 牵手 Illustrator: a message from the Illustrator panel */
  | { type: "bridge"; from: string; msg: unknown }
  /** 功能设置 changed in the WavePlug app window: apply and save these */
  | { type: "app-settings-set"; changes: Record<string, string | boolean> }
  /** 导出诊断信息 in the app window: write the plugin's report into `folder` (a native path) */
  | { type: "plugin-report"; folder: string }
  /** 从网页拖入: let go over the helper's catcher, or it left */
  | WebDropEvent
  /** the Illustrator panel connected to the helper or went away */
  | { type: "peer"; role: string; connected: boolean };

/** The helper build this plugin's protocol needs (native/overlay/Cargo.toml). Bump both together:
 *  an older helper still connects, but e.g. can't arbitrate drag verdicts (drag_target.rs), and
 *  without this check a stale exe looks exactly like a bug in new code. */
export const EXPECTED_HELPER_VERSION = "0.38.7";
/** the native 编辑工作台 window (panel/shelf.rs) needs at least this helper; older: the in-panel workbench */
export const WORKBENCH_HELPER_VERSION = "0.11.0";
/** the 检查结果 window, panel-anchor and coloured hover-tint need at least this helper (native/overlay/HANDOFF.md 3.5b) */
export const CHECK_HELPER_VERSION = "0.31.0";
/** issue-rows (lines to the 图层 panel's rows) and the AI 整理 window need at least this helper */
export const ASSIST_HELPER_VERSION = "0.33.0";
/** the AI 改写 window (the AI 整理 window with presets) and the 检查结果 fix menus need at least this helper */
export const REWRITE_HELPER_VERSION = "0.34.0";
/** the settings panels in the canvas-corner window (检查 / AI 整理 / 改写 before they start) */
export const SETUP_HELPER_VERSION = "0.38.0";
/** the 外置删除区 (layer-drag-trash) needs at least this helper; older: the panel's left red rail */
export const TRASH_HELPER_VERSION = "0.12.0";
/** 性能监视 (monitor) needs at least this helper; an older one ignores the message */
export const MONITOR_HELPER_VERSION = "0.13.0";
/** 卡死保护 (hang-guard) needs at least this helper; an older one ignores the message */
export const HANG_HELPER_VERSION = "0.14.0";
/** 牵手 Illustrator (several clients, bridge / peer) needs at least this helper */
export const BRIDGE_HELPER_VERSION = "0.15.0";

/** The plugin settings the WavePlug app window shows and edits, with their kind. */
/** flag: on unless set off; off: off unless set on; text; dev: the 从开发文件夹加载代码 switch, not
 *  a setting (plugin/loader.js keeps it), sent only where it applies */
export const APP_SETTING_KEYS: Record<string, "flag" | "off" | "text" | "dev"> = {
  helperAutoStart: "flag", perfMonitor: "flag", hangGuard: "flag", hangAutoBackup: "flag",
  comfyUrl: "text", comfyLaunch: "text", comfyAutoStartWithPhotoshop: "flag", comfyCloseWithPhotoshop: "flag", comfyNoBrowser: "flag",
  debugFiles: "off", devLoad: "dev", deepseekKey: "text", deepseekModel: "text", deepseekPromptImage: "flag",
};

/** Settings never written to the log or a diagnostic report as they are. */
export const SECRET_SETTING_KEYS = ["deepseekKey"];
/** `settings` with every secret replaced by whether it is set. */
export function redactSettings<T extends Record<string, unknown>>(settings: T): T {
  const out: Record<string, unknown> = { ...settings };
  for (const k of SECRET_SETTING_KEYS) if (k in out) out[k] = out[k] ? "（已填写）" : "";
  return out as T;
}

/** open-app (the panel's settings button opens the app window's 功能设置) needs at least this helper */
export const OPEN_APP_HELPER_VERSION = "0.17.0";

/** Only known keys with the right kind of value (what the app window sent). */
export function appSettingChanges(raw: Record<string, unknown>): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [k, kind] of Object.entries(APP_SETTING_KEYS)) {
    const v = raw[k];
    if (kind !== "text" && typeof v === "boolean") out[k] = v;
    if (kind === "text" && typeof v === "string") out[k] = v.trim().slice(0, 1000);
  }
  return out;
}

/** The app window's view of `settings`: every APP_SETTING_KEYS key, flags defaulting to on. */
export function appSettingsOf(settings: Record<string, unknown>): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [k, kind] of Object.entries(APP_SETTING_KEYS)) {
    if (kind === "dev") continue;
    out[k] = kind === "flag" ? settings[k] !== false : kind === "off" ? settings[k] === true : String(settings[k] ?? "");
  }
  return out;
}

/** 从网页拖入 through the helper's drop catcher (web-catch) needs at least this helper */
export const WEBDROP_HELPER_VERSION = "0.16.0";
/** watch-keys / keys and external-drag-wanted need at least this helper */
export const KEYS_HELPER_VERSION = "0.18.0";
/** hover-tint (the hovered layer's shape tinted on the canvas) needs at least this helper */
export const TINT_HELPER_VERSION = "0.20.0";
/** status-bar (the hints drawn along the canvas' bottom edge) needs at least this helper */
export const STATUSBAR_HELPER_VERSION = "0.19.0";
export interface StatusBarHint { keys: string[]; label: string; on: boolean }
export interface StatusBarPart { text: string; kind: string }
/** 状态模式: what the panel is in the middle of, a coloured badge at the bar's left end (嵌入 / 链接 …);
 *  `detail` follows it (where it goes); `tone` picks the colour */
export interface StatusBarMode { text: string; detail: string; tone: "embed" | "link" | "web" | "info" | "warn" }
/** status-bar `mode` (the badge) needs at least this helper */
export const BARMODE_HELPER_VERSION = "0.21.0";

/** `version` is older than EXPECTED_HELPER_VERSION (numeric x.y.z; unparsable counts as older). */
export function helperOutdated(version: string | null, expected = EXPECTED_HELPER_VERSION): boolean {
  if (version === null) return false;
  const parts = (v: string) => v.trim().split(".").map(n => Number.parseInt(n, 10));
  const a = parts(version), b = parts(expected);
  if (a.some(n => !Number.isFinite(n))) return true;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

export function parseOverlayEvent(text: string): OverlayEvent | null {
  let m: any;
  try { m = JSON.parse(text); } catch { return null; }
  if (m?.type === "ready" && typeof m.version === "string") return {
    type: "ready", version: m.version,
    ...(typeof m.liveRoot === "string" ? { liveRoot: m.liveRoot } : {}), ...(typeof m.appExe === "string" ? { appExe: m.appExe } : {}),
  };
  if (m?.type === "update-available" && typeof m.version === "string") return { type: "update-available", version: m.version, notes: typeof m.notes === "string" ? m.notes : "", dev: m.dev === true };
  if (m?.type === "update-progress" && typeof m.text === "string") return { type: "update-progress", text: m.text, done: m.done === true, ok: m.ok === true };
  if (m?.type === "comfy-status"
    && typeof m.state === "string"
    && ["not-configured", "path-missing", "remote", "starting", "ready", "already-running", "managed-running", "restart-required", "autostart-disabled", "external-running", "failed", "timeout"].includes(m.state)
    && typeof m.message === "string"
    && typeof m.owned === "boolean") {
    return { type: "comfy-status", state: m.state, message: m.message, owned: m.owned };
  }
  if (m?.type === "external-drag-cached" && typeof m.sessionId === "string" && m.sessionId
    && Array.isArray(m.keys) && m.keys.every((k: unknown) => typeof k === "string")) {
    return { type: "external-drag-cached", sessionId: m.sessionId, keys: m.keys };
  }
  if (m?.type === "external-drag-files-copied" && typeof m.sessionId === "string" && m.sessionId) {
    return { type: "external-drag-files-copied", sessionId: m.sessionId };
  }
  if (m?.type === "external-drag-finished" && typeof m.sessionId === "string" && m.sessionId
    && ["dropped", "cancelled", "rejected", "error"].includes(m.status)
    && (m.effect === "copy" || m.effect === "none" || m.effect === "embed")) {
    return {
      type: "external-drag-finished", sessionId: m.sessionId, status: m.status, effect: m.effect,
      ...(typeof m.target === "string" ? { target: m.target } : {}),
      ...(typeof m.count === "number" && Number.isFinite(m.count) ? { count: m.count } : {}),
    };
  }
  if (m?.type === "menu-result" && typeof m.menuId === "string" && m.menuId && (m.item === null || m.item === undefined || typeof m.item === "string")) {
    return { type: "menu-result", menuId: m.menuId, item: m.item ?? null };
  }
  if (m?.type === "layer-drag-trash-drop") return { type: "layer-drag-trash-drop" };
  if (m?.type === "paste-in-place") return { type: "paste-in-place" };
  if (m?.type === "decompose-input" && typeof m.action === "string" && Number.isFinite(Number(m.id))) {
    const n = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
    return { type: "decompose-input", action: m.action, id: Number(m.id), left: n(m.left), top: n(m.top), right: n(m.right), bottom: n(m.bottom) };
  }
  if (m?.type === "external-drag-wanted") return { type: "external-drag-wanted" };
  if (m?.type === "keys") return { type: "keys", ctrl: m.ctrl === true, shift: m.shift === true, alt: m.alt === true };
  if (m?.type === "web-drop-leave") return { type: "web-drop-leave" };
  if (m?.type === "app-settings-set" && m.changes && typeof m.changes === "object") return { type: "app-settings-set", changes: appSettingChanges(m.changes) };
  if (m?.type === "plugin-report" && typeof m.folder === "string" && /^[A-Za-z]:\\/.test(m.folder)) return { type: "plugin-report", folder: m.folder };
  if (m?.type === "web-drop" && Array.isArray(m.files)) {
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const files = m.files.filter((f: any) => f && typeof f.file === "string" && f.file && !/[\\/]/.test(f.file)).map((f: any) => ({ file: f.file, name: str(f.name) || f.file }));
    return { type: "web-drop", files, html: str(m.html), text: str(m.text), url: str(m.url), formats: Array.isArray(m.formats) ? m.formats.filter((x: unknown) => typeof x === "string") : [] };
  }
  if (m?.type === "bridge" && typeof m.from === "string") return { type: "bridge", from: m.from, msg: m.msg ?? null };
  if (m?.type === "peer" && typeof m.role === "string" && typeof m.connected === "boolean") return { type: "peer", role: m.role, connected: m.connected };
  if (typeof m?.panel !== "string") return null;
  if (m.type === "view-request") return { type: "view-request", panel: m.panel };
  if (m.type === "action" && m.action && typeof m.action === "object") return { type: "action", panel: m.panel, action: m.action };
  return null;
}

/** Identifies the active selection; "" when there is none. */
export const selectionKey = (docId: number | null, sel: Rect | null): string =>
  docId === null || !sel ? "" : `${docId}:${sel.left},${sel.top},${sel.right},${sel.bottom}`;

/** Where a document's canvas is on screen, from Photoshop's document properties:
 *  `view` = viewInfo.activeView.globalBounds (screen px), `center` = the document point at the
 *  view's centre (`center`, converted from points to document px), `zoom` = 1 for 100%. */
export interface CanvasView { view: ScreenRect; center: { x: number; y: number }; zoom: number }

/** A screen rectangle back in document pixels (docToScreen undone). */
export function screenToDoc(r: ScreenRect, v: CanvasView): Rect {
  const cx = (v.view.left + v.view.right) / 2, cy = (v.view.top + v.view.bottom) / 2;
  const x = (s: number) => (s - cx + v.center.x) / v.zoom, y = (s: number) => (s - cy + v.center.y) / v.zoom;
  return { left: x(r.left), top: y(r.top), right: x(r.right), bottom: y(r.bottom) };
}

/** The document rectangle `r` on screen. */
export function docToScreen(r: Rect, v: CanvasView): ScreenRect {
  const cx = (v.view.left + v.view.right) / 2, cy = (v.view.top + v.view.bottom) / 2;
  // Action Manager's center is already zoom-scaled; only the document coordinate
  // is multiplied here. Multiplying the center by zoom again causes large drift above 100%.
  const x = (d: number) => Math.round(cx + d * v.zoom - v.center.x);
  const y = (d: number) => Math.round(cy + d * v.zoom - v.center.y);
  return { left: x(r.left), top: y(r.top), right: x(r.right), bottom: y(r.bottom) };
}
