// AI 拆层 · 分区图: two pictures of the document made by the 局部重绘 workflow (Qwen) over the whole
// area, each with one prompt — the layout kept exactly, the background gone:
//   · 品红图: white background, every text magenta, the graphics in their own colours,
//   · 黑字图: white background, every text black, the graphics in their own colours.
// The magenta is the text map (no paper grain, panels or illustration in it), everything not white
// in either is the graphics map (one picture drops what the other keeps: the black one lost the
// steam, the magenta one a dashed line, 11-28). They replace the original's ink map in the alignment
// (core/image/textAlign.ts), when they agree with the original. Pure (tests/qwen_maps.test.ts).

import type { Pixels } from "./png.ts";
import type { Rect } from "./region.ts";
import { type InkMap, finishInk } from "./textAlign.ts";

export const QWEN_TEXT_PROMPT = "保持画面中所有元素的位置、大小、形状完全不变，不要移动、缩放、重画或删除任何东西，也不要添加新的东西。把所有背景（纸张纹理、底色、色块、桌面、阴影）全部去掉，填充为纯白色。把所有文字（标题、标语、价格数字和¥符号、正文小字、竖排文字、地址）改成纯品红色（#FF00FF），文字的笔画形状保持不变。文字以外的所有图形（插画、印章、圆点、图标、竖线、虚线）保持原来的颜色；原本是白色或很浅的图形（如烟雾、热气）改成浅灰色，让它在白底上看得见。";
export const QWEN_BLACK_PROMPT = "保持画面中所有元素的位置、大小、形状完全不变，不要移动、缩放、重画或删除任何东西，也不要添加新的东西。把所有背景（纸张纹理、底色、色块、桌面、阴影）全部去掉，填充为纯白色。把所有文字（标题、标语、正文小字、竖排文字、地址）改成纯黑色。文字以外的所有图形（插画、印章、圆点、图标、装饰线）保持原来的颜色。";

export const QWEN_TEXT_ONLY_PROMPT = "保持画面中所有文字的位置、大小、形状完全不变，不要移动、缩放或重画任何文字。删除画面中文字以外的所有东西（插画、照片、印章、图标、圆点、线条、色块、纸张纹理、背景），全部填充为纯白色。把所有文字（标题、标语、价格数字和¥符号、正文小字、竖排文字、地址）改成纯黑色。不要添加新的东西。";
export const QWEN_ART_ONLY_PROMPT = "保持画面中所有图形的位置、大小、形状和颜色完全不变，不要移动、缩放或重画任何东西。删除画面中所有的文字（标题、标语、价格数字和¥符号、正文小字、竖排文字、地址），删除背景（纸张纹理、底色、色块、桌面、阴影），全部填充为纯白色。插画、印章、圆点、图标、竖线、虚线都保留原来的颜色；原本是白色或很浅的图形（如烟雾、热气）改成浅灰色，让它在白底上看得见。不要添加新的东西。";

export const QWEN_INSTANCE_PROMPT = "保持画面中所有元素的位置、大小和形状完全不变，不要移动、缩放或重画。删除画面中所有的文字，背景（纸张纹理、底色、色块、桌面）全部填充为纯白色。把每一个独立的图形整体涂满一种纯色：一整幅插画（连同上面的烟雾、果子、器物）算一个，每个印章、每个图标、每个圆点、每条装饰线各算一个。同一个图形内部只用一种颜色，不同的图形用差别很大的颜色（红、绿、蓝、黄、紫、青、橙、棕……）。不要保留纹理、细节和阴影，不要添加新的东西。";
export const QWEN_SILHOUETTE_PROMPT = "保持画面中所有元素的位置、大小、形状完全不变，不要移动、缩放或重画。把背景（纸张纹理、底色、色块、桌面）全部去掉，填充为纯白色。把画面里每一个不是背景的东西（所有文字、插画、照片、印章、图标、线条、烟雾、热气、投影）都整体涂成纯黑色的实心剪影，很淡、很细、半透明的部分也要涂黑，边缘要完整，不要漏掉任何一部分。不要添加新的东西。";

export type MapKey = "magenta" | "artOnly" | "instance" | "silhouette" | "black" | "textOnly" | "noText" | "noArt" | "plate" | "colours";
/** how a 分区图 is read: by its colours (旧版), or by what changed against the original (新版, core/image/diffMaps.ts) */
export type MapDetect = "colour" | "diff";
export interface MapDef { key: MapKey; name: string; rule: string; prompt: string; detect: MapDetect }
/** the 分区图, in the order they are made: each one picture of the whole area by a rule unlike the
 *  others' (two that differ little told nothing new, 11-29) */
export const QWEN_MAPS: MapDef[] = [
  { key: "magenta", name: "文字品红", rule: "白底，文字品红，图形原色：找出文字", prompt: QWEN_TEXT_PROMPT, detect: "colour" },
  { key: "artOnly", name: "只留图形", rule: "删掉文字，图形原色：确认哪些是图形", prompt: QWEN_ART_ONLY_PROMPT, detect: "colour" },
  { key: "instance", name: "物体分色", rule: "每个图形整体一种纯色：哪些块是同一个东西", prompt: QWEN_INSTANCE_PROMPT, detect: "colour" },
  { key: "silhouette", name: "黑色剪影", rule: "所有东西涂成实心黑影：补全淡的、细的边", prompt: QWEN_SILHOUETTE_PROMPT, detect: "colour" },
];
export type MapSet = Partial<Record<MapKey, Pixels | null>>;

const px = (p: Pixels, i: number): [number, number, number] => {
  const o = i * p.channels;
  if (p.channels >= 3) {
    if (p.channels === 4 && p.data[o + 3] < 128) return [255, 255, 255];
    return [p.data[o], p.data[o + 1], p.data[o + 2]];
  }
  return [p.data[o], p.data[o], p.data[o]];
};

/** magenta (or a lighter, anti-aliased magenta): red and blue well above green, about as high */
export const isMagenta = (r: number, g: number, b: number) => r > 150 && b > 110 && r - g > 50 && b - g > 30 && Math.abs(r - b) < 110;
/** not the white background: coloured, or darker than `white` (the picture's own white less a
 *  little: the light-gray steam is ~240 on a ~253 page, 11-28) */
export const isForeground = (r: number, g: number, b: number, white = 241) => Math.max(r, g, b) - Math.min(r, g, b) > 30 || 0.299 * r + 0.587 * g + 0.114 * b < white;

/** The level below which a pixel is not the page: 9 under the picture's median brightness (it is
 *  mostly white), within 200–246. */
export function whiteLevel(p: Pixels): number {
  const hist = new Uint32Array(256), n = p.width * p.height, step = Math.max(1, Math.floor(n / 200_000));
  let count = 0;
  for (let i = 0; i < n; i += step) { const [r, g, b] = px(p, i); hist[Math.round(0.299 * r + 0.587 * g + 0.114 * b)]++; count++; }
  let acc = 0, med = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= count / 2) { med = v; break; } }
  return Math.max(200, Math.min(246, med - 9));
}

export function textMask(p: Pixels): Uint8Array {
  const out = new Uint8Array(p.width * p.height);
  for (let i = 0; i < out.length; i++) { const [r, g, b] = px(p, i); out[i] = isMagenta(r, g, b) ? 1 : 0; }
  return out;
}

export function foregroundMask(...pics: Pixels[]): Uint8Array {
  const out = new Uint8Array(pics[0].width * pics[0].height);
  for (const p of pics) {
    const white = whiteLevel(p);
    for (let i = 0; i < out.length; i++) { if (out[i]) continue; const [r, g, b] = px(p, i); out[i] = isForeground(r, g, b, white) ? 1 : 0; }
  }
  return out;
}

/** The share of `original`'s ink within `reach` pixels of `fg`: how well the map lies over the picture. */
export function agreement(original: InkMap, fg: Uint8Array, reach = 3): number {
  return coverage(original.ink, fg, original.width, original.height, reach);
}

/** The share of `points` that have a pixel of `ref` within `reach`. */
export function coverage(points: Uint8Array, ref: Uint8Array, w: number, h: number, reach: number): number {
  const W1 = w + 1;
  const sum = new Uint32Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += ref[y * w + x] ? 1 : 0; sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + row; } }
  let ink = 0, near = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!points[y * w + x]) continue;
    ink++;
    const l = Math.max(0, x - reach), t = Math.max(0, y - reach), r = Math.min(w, x + reach + 1), b = Math.min(h, y + reach + 1);
    if (sum[b * W1 + r] - sum[t * W1 + r] - sum[b * W1 + l] + sum[t * W1 + l] > 0) near++;
  }
  return ink ? near / ink : 0;
}

/** below this agreement the maps are not used (they don't lie over the picture) */
export const MIN_AGREEMENT = 0.6;

/** a picture is used when this share of what it drew lies on something in the original (within a
 *  few pixels). Leaving things out doesn't count against it (Qwen drops faint backgrounds, pine
 *  branches…: 「诗画东方」 11-29 covered only 52% of the original yet lay on it 100%); a picture
 *  moved by 15 px scores ~70%. */
export const MIN_PRECISION = 0.85;
/** a picture with less than this share of the area not white is empty (「只留文字」 came back blank) */
export const MIN_FILLED = 0.0005;

export interface CombinedMaps {
  /** 1: text (the magenta, and 只留文字's black when used) */
  text: Uint8Array;
  /** 1: anything (every used picture's not-white) */
  fg: Uint8Array;
  /** per used extra picture, its not-white (for telling a seal from text) */
  textOnly: Uint8Array | null;
  artOnly: Uint8Array | null;
  /** 物体分色 when used: per pixel a colour group (0: none / white), the same number for one object */
  instance: Uint8Array | null;
  /** 黑色剪影 (and the other pictures' not-white) when used: everything's full extent, for 补边 */
  extent: Uint8Array | null;
  /** how much of the original 1 + 2 show (for the log), and whether 文字品红 lies on the original
   *  (ok: the maps are used at all) */
  agree: number;
  ok: boolean;
  /** the original's ink no used picture shows (what Qwen left out) */
  missed: Uint8Array;
  /** per picture: how well it fits (1 + 2: with the original; the others: with 1 + 2), and whether it was used */
  checks: Partial<Record<MapKey, { fit: number; used: boolean; shift?: [number, number]; share?: number }>>;
  /** 新版 (对比原图): the text came from 去掉文字, the graphics from 去掉图形 (a block both removed is a graphic) */
  diff?: boolean;
  /** 新版 前景主体 when used: 1 on the graphics in front (the rest of the graphics are behind them) */
  front?: Uint8Array | null;
}

/** The pictures (same size as `original`, the original's ink map) as masks. 文字品红 is needed; every
 *  picture is used when what it drew lies on the original (MIN_PRECISION) and it isn't empty. */
export function combineMaps(maps: MapSet, original: InkMap): CombinedMaps {
  const w = original.width, h = original.height;
  if (!maps.magenta) throw new Error("缺少文字品红的分区图");
  for (const p of Object.values(maps)) if (p && (p.width !== w || p.height !== h)) throw new Error("分区图和画面大小不一致");
  const checks: CombinedMaps["checks"] = {};
  const fit = (mask: Uint8Array) => coverage(mask, original.ink, w, h, 3);
  const filled = (mask: Uint8Array) => { let n = 0; for (let i = 0; i < mask.length; i++) n += mask[i]; return n >= MIN_FILLED * w * h; };
  const use = (key: MapKey, mask: Uint8Array) => { const f = filled(mask) ? fit(mask) : 0; checks[key] = { fit: f, used: f >= MIN_PRECISION }; return f >= MIN_PRECISION; };
  // 文字品红 decides for all: its magenta (its whole picture when it has no magenta) must lie on the original
  const mag = textMask(maps.magenta), magFg = foregroundMask(maps.magenta);
  const ok = use("magenta", filled(mag) ? mag : magFg);
  const fgOf = (key: MapKey) => { const p = maps[key]; if (!p) return null; const fg = foregroundMask(p); return use(key, fg) ? fg : null; };
  const black = fgOf("black"), textOnly = fgOf("textOnly"), artOnly = fgOf("artOnly"), inst = fgOf("instance"), sil = fgOf("silhouette");
  const text = mag, fg = magFg.slice();
  for (let i = 0; i < w * h; i++) {
    if (black?.[i] || artOnly?.[i] || inst?.[i]) fg[i] = 1;
    if (textOnly?.[i]) { text[i] = 1; fg[i] = 1; }
  }
  const instance = inst && maps.instance ? colourGroups(maps.instance, inst) : null;
  // the full extent: the silhouette, and whatever any used picture shows
  let extent: Uint8Array | null = null;
  if (sil) { extent = fg.slice(); for (let i = 0; i < w * h; i++) if (sil[i]) extent[i] = 1; }
  const agree = coverage(original.ink, fg, w, h, 3);
  // what the original has and no picture shows, a few pixels off the shown parts
  const W1 = w + 1, sum = new Uint32Array(W1 * (h + 1)), r = 4;
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += fg[y * w + x]; sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + row; } }
  const missed = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!original.ink[y * w + x]) continue;
    const t = Math.max(0, y - r), b = Math.min(h, y + r + 1), l = Math.max(0, x - r), rr = Math.min(w, x + r + 1);
    if (sum[b * W1 + rr] - sum[t * W1 + rr] - sum[b * W1 + l] + sum[t * W1 + l] === 0) missed[y * w + x] = 1;
  }
  return { text, fg, textOnly, artOnly, instance, extent, agree, ok, checks, missed };
}

/** 物体分色's colours as groups: each saturated pixel by its hue (24 steps), dark / grey ones by
 *  brightness; 0 where nothing is. */
export function colourGroups(p: Pixels, fg: Uint8Array): Uint8Array {
  const out = new Uint8Array(p.width * p.height);
  for (let i = 0; i < out.length; i++) {
    if (!fg[i]) continue;
    const [r, g, b] = px(p, i), mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
    if (c < 40) { out[i] = 200 + Math.min(3, Math.floor(mx / 64)); continue; }
    let hue = mx === r ? ((g - b) / c) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4;
    if (hue < 0) hue += 6;
    out[i] = 1 + Math.floor(hue * 4) % 24;
  }
  return out;
}

/** The text and graphics ink maps from the two pictures (same size as `original`, the original's
 *  ink map); `ok` false when they don't lie over the picture. */
export function qwenInk(magenta: Pixels, black: Pixels | null, original: InkMap): { text: InkMap; objects: InkMap; agree: number; ok: boolean } {
  const w = original.width, h = original.height;
  if (magenta.width !== w || magenta.height !== h || black && (black.width !== w || black.height !== h)) throw new Error("分区图和画面大小不一致");
  const fg = foregroundMask(...(black ? [magenta, black] : [magenta]));
  const agree = agreement(original, fg);
  return { text: finishInk(w, h, textMask(magenta)), objects: finishInk(w, h, fg), agree, ok: agree >= MIN_AGREEMENT };
}

/** `pic`, a picture of `outRect` of the document, as the part `area` of it at `size` (white where it
 *  doesn't reach). Nearest-neighbour: the maps are read by colour, blended edges only blur them. */
export function fitToArea(pic: Pixels, outRect: Rect, area: Rect, size: { width: number; height: number }): Pixels {
  const ch = pic.channels, out = new Uint8Array(size.width * size.height * ch).fill(255);
  const sx = (outRect.right - outRect.left) / pic.width, sy = (outRect.bottom - outRect.top) / pic.height;
  const ax = (area.right - area.left) / size.width, ay = (area.bottom - area.top) / size.height;
  for (let y = 0; y < size.height; y++) {
    const docY = area.top + (y + 0.5) * ay, py = Math.floor((docY - outRect.top) / sy);
    if (py < 0 || py >= pic.height) continue;
    for (let x = 0; x < size.width; x++) {
      const docX = area.left + (x + 0.5) * ax, pxx = Math.floor((docX - outRect.left) / sx);
      if (pxx < 0 || pxx >= pic.width) continue;
      const o = (y * size.width + x) * ch, q = (py * pic.width + pxx) * ch;
      for (let k = 0; k < ch; k++) out[o + k] = pic.data[q + k];
    }
  }
  return { width: size.width, height: size.height, channels: ch, data: out };
}
