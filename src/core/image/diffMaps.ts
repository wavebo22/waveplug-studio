// AI 拆层 · 分区图 新版（对比原图）. The old maps (core/image/qwenMaps.ts) ask Qwen to redraw the
// picture in other colours (text magenta, everything a black silhouette…) and read the colours: a
// redraw moves, thickens and drops things, and a light graphic on a white page can't be told from
// the page. Qwen is much surer at *removing* things and leaving the rest as it was, so three of the
// new pictures each remove one kind of thing, and what changed against the original is that kind —
// in the original's own pixels, faint and thin parts included:
//   1. 去掉文字  → what changed is the text
//   2. 只留背景  → what changed is everything (the full extent, for 补边 and for what the others missed)
//   3. 去掉图形  → what changed is the graphics (a block 1 and 3 both removed is a graphic: a seal)
//   4. 前景主体  → only the front objects kept, each one bright colour (no white / grey / black): which
//      graphics are in front and which behind (an arch of trees, a skyline, panels: 春分 11-29, the vase
//      and the trees behind it came out one region), and which pieces are one thing. Read only where
//      1–3 found something; it is checked against them, not the ink (a filled vase is not ink inside)
// Each picture is first moved back by its whole-picture shift (found by comparing it with the
// original), the comparison takes the best match within a couple of pixels (Qwen's redraw is never
// exact) and its threshold from the picture's own noise. Pure (tests/diff_maps.test.ts).

import type { Pixels } from "./png.ts";
import { type InkMap, inkMap } from "./textAlign.ts";
import { type CombinedMaps, type MapDef, type MapKey, type MapSet, MIN_FILLED, QWEN_MAPS, colourGroups, coverage, foregroundMask } from "./qwenMaps.ts";

const KEEP = "不要移动、缩放、重画任何保留的东西，保留部分的位置、大小、颜色、纹理都要和原图一模一样，也不要添加任何新的东西。";
export const QWEN_NO_TEXT_PROMPT = "删除画面中所有的文字：标题、书法字、标语、价格数字和¥符号、正文小字、竖排文字、地址、英文和拼音，一个字都不要留。删掉的地方用它周围的背景（纸张纹理、底色、渐变、色块、插画）自然补全，看不出痕迹。文字以外的所有东西（插画、照片、器物、印章、图标、圆点、线条、烟雾、背景）都保留。" + KEEP;
export const QWEN_PLATE_PROMPT = "删除画面中除了背景以外的所有东西：所有文字、插画、照片、器物、食物、植物、人物、印章、图标、logo、圆点、装饰线、竖线、虚线、边框、烟雾、热气和投影，很淡、很细、半透明的部分也要删干净。删掉的地方用周围的背景（纸张纹理、底色、渐变、色块）自然补全，看不出痕迹，最后只剩下一张干净的空白背景。背景本身保持不变。" + KEEP;
export const QWEN_NO_ART_PROMPT = "删除画面中所有的图形：插画、照片、器物、食物、植物、人物、印章、图标、logo 图案、圆点、装饰线、竖线、虚线、边框、烟雾和热气。删掉的地方用周围的背景（纸张纹理、底色、渐变、色块）自然补全，看不出痕迹。所有文字（包括书法标题、价格、正文小字、竖排文字）都保留，背景也保留。" + KEEP;
export const QWEN_COLOURS_PROMPT = "只保留画面最前面的主体物件（离观众最近、完整清晰的东西，如花瓶和花枝、器物、食物、人物、产品、印章、图标），位置、大小和轮廓完全不变，不要移动、缩放或重画。删除所有文字；删除所有在主体后面的背景图形（远景、树影、山、建筑剪影、拱门、窗框、栏杆、光斑、渐变、色块、底纹、地面和倒影），连同纸张底色全部变成纯白色。把每一个主体物件整个涂满一种鲜艳的纯色，同一个物件只用一种颜色，不同的物件用差别很大的颜色（红、绿、蓝、黄、紫、青、橙），不要用白色、灰色和黑色。不要添加新的东西。";

/** 新版: in the order they are made (去掉文字 first and needed) */
export const QWEN_MAPS_V2: MapDef[] = [
  { key: "noText", name: "去掉文字", rule: "删掉所有文字，和原图比：变了的就是文字", prompt: QWEN_NO_TEXT_PROMPT, detect: "diff" },
  { key: "plate", name: "只留背景", rule: "删掉所有东西，和原图比：变了的就是全部内容（含很淡的边）", prompt: QWEN_PLATE_PROMPT, detect: "diff" },
  { key: "noArt", name: "去掉图形", rule: "删掉所有图形，和原图比：变了的就是图形", prompt: QWEN_NO_ART_PROMPT, detect: "diff" },
  { key: "colours", name: "前景主体", rule: "只留最前面的主体并上色：分开前景和背景，哪些块是同一个东西", prompt: QWEN_COLOURS_PROMPT, detect: "colour" },
];

export type MapScheme = "v2" | "v1";
export const MAP_SCHEMES: Record<MapScheme, { name: string; tip: string; maps: MapDef[] }> = {
  v2: { name: "新版 · 对比原图", tip: "让 Qwen 分别删掉文字、删掉所有东西、删掉图形，再和原图比较：变了的地方就是被删的东西，形状取自原图，淡的、细的边也在。第四张把每个图形涂成一种颜色，用来判断哪些块是同一个东西", maps: QWEN_MAPS_V2 },
  v1: { name: "旧版 · 上色", tip: "让 Qwen 把画面重画成白底的分区图：文字品红、只留图形、物体分色、黑色剪影，程序按颜色读", maps: QWEN_MAPS },
};
export const isMapScheme = (v: string): v is MapScheme => v === "v1" || v === "v2";

/** a removal picture is used when at least this share of what changed shows nothing new (no ink
 *  where the original had none) */
export const MIN_DIFF_FIT = 0.85;
/** more than this share of the area changed: the picture was redrawn, not edited */
export const MAX_CHANGED = 0.6;
/** the largest whole-picture shift looked for (pixels of the analysed picture) */
export const MAX_SHIFT = 12;

const lumOf = (p: Pixels): Float32Array => {
  const n = p.width * p.height, out = new Float32Array(n), ch = p.channels, d = p.data;
  for (let i = 0; i < n; i++) {
    const o = i * ch;
    out[i] = ch >= 3 ? (ch === 4 && d[o + 3] < 128 ? 255 : 0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2]) : d[o];
  }
  return out;
};

/** The whole-picture shift (`pic` at x + dx, y + dy shows what `orig` has at x, y) within ±`max`,
 *  by the mean (clipped) brightness difference over a sample of points. */
export function bestShift(orig: Pixels, pic: Pixels, max = MAX_SHIFT): { dx: number; dy: number } {
  const w = orig.width, h = orig.height, a = lumOf(orig), b = lumOf(pic);
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / 30000)));
  // the sample: points with some detail around them (flat page says nothing about a shift)
  const pts: number[] = [];
  for (let y = max; y < h - max; y += step) for (let x = max; x < w - max; x += step) {
    const i = y * w + x;
    if (Math.abs(a[i] - a[i + 2]) + Math.abs(a[i] - a[i + 2 * w]) > 12) pts.push(i);
  }
  if (pts.length < 50) return { dx: 0, dy: 0 };
  let best = { dx: 0, dy: 0 }, bestScore = Infinity;
  for (let dy = -max; dy <= max; dy++) for (let dx = -max; dx <= max; dx++) {
    const off = dy * w + dx;
    let s = 0;
    for (const i of pts) s += Math.min(60, Math.abs(a[i] - b[i + off]));
    // ties go to the smaller shift
    s += (Math.abs(dx) + Math.abs(dy)) * 0.01 * pts.length;
    if (s < bestScore) { bestScore = s; best = { dx, dy }; }
  }
  return best;
}

/** `pic` moved so that its (x + dx, y + dy) lands on (x, y); white where nothing comes. */
export function shiftPic(pic: Pixels, dx: number, dy: number): Pixels {
  if (!dx && !dy) return pic;
  const { width: w, height: h, channels: ch } = pic, out = new Uint8Array(w * h * ch).fill(255);
  for (let y = 0; y < h; y++) {
    const sy = y + dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x + dx;
      if (sx < 0 || sx >= w) continue;
      const o = (y * w + x) * ch, q = (sy * w + sx) * ch;
      for (let k = 0; k < ch; k++) out[o + k] = pic.data[q + k];
    }
  }
  return { width: w, height: h, channels: ch, data: out };
}

function rgbBlur(p: Pixels): Float32Array {
  const { width: w, height: h, channels: ch, data } = p, out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
      const o = (yy * w + xx) * ch;
      if (ch === 4 && data[o + 3] < 128) { r += 255; g += 255; b += 255; } else if (ch >= 3) { r += data[o]; g += data[o + 1]; b += data[o + 2]; } else { r += data[o]; g += data[o]; b += data[o]; }
      n++;
    }
    const i = (y * w + x) * 3;
    out[i] = r / n; out[i + 1] = g / n; out[i + 2] = b / n;
  }
  return out;
}

/** 1 where `pic` (aligned with `orig`) no longer shows what `orig` has: no pixel within `reach` of
 *  the same colour (after the picture's overall colour drift is taken out). The threshold comes
 *  from the picture's own noise; faint edges next to clear changes are taken too. */
export function changedMask(orig: Pixels, pic: Pixels, reach = 2): { mask: Uint8Array; level: number } {
  const w = orig.width, h = orig.height, n = w * h;
  const A = rgbBlur(orig), B = rgbBlur(pic);
  // overall colour drift: the median difference per channel
  const drift = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const hist = new Uint32Array(511), step = Math.max(1, Math.floor(n / 100000));
    let count = 0;
    for (let i = 0; i < n; i += step) { hist[Math.round(B[i * 3 + c] - A[i * 3 + c]) + 255]++; count++; }
    let acc = 0;
    for (let v = 0; v < 511; v++) { acc += hist[v]; if (acc >= count / 2) { drift[c] = v - 255; break; } }
  }
  const d = new Float32Array(n), hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 3;
    let best = Infinity;
    for (let yy = Math.max(0, y - reach); yy <= Math.min(h - 1, y + reach) && best > 0; yy++) for (let xx = Math.max(0, x - reach); xx <= Math.min(w - 1, x + reach); xx++) {
      const q = (yy * w + xx) * 3;
      const v = Math.max(Math.abs(B[q] - drift[0] - A[o]), Math.abs(B[q + 1] - drift[1] - A[o + 1]), Math.abs(B[q + 2] - drift[2] - A[o + 2]));
      if (v < best) best = v;
    }
    d[i] = best; hist[Math.min(255, Math.round(best))]++;
  }
  let acc = 0, med = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n / 2) { med = v; break; } }
  // the noise of an untouched page decides (most of the picture is untouched in a removal); half the
  // picture changed by a lot: it was redrawn, all of it counts as changed
  if (med > 30) return { mask: new Uint8Array(n).fill(1), level: med };
  const level = Math.min(60, Math.max(12, 3 * med + 8));
  // clear changes, specks taken out
  const strong = new Uint8Array(n);
  for (let i = 0; i < n; i++) strong[i] = d[i] > level ? 1 : 0;
  const mask = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!strong[i]) continue;
    let c = 0;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) c += strong[yy * w + xx];
    if (c >= 3) mask[i] = 1;
  }
  // faint parts (anti-aliasing, a thin steam, a pale vase on a pale page: 春分 11-29) joined to them,
  // a few steps out
  const weak = Math.max(8, level * 0.45);
  for (let k = 0; k < 8; k++) {
    const add: number[] = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i] || d[i] <= weak) continue;
      if (x > 0 && mask[i - 1] || x < w - 1 && mask[i + 1] || y > 0 && mask[i - w] || y < h - 1 && mask[i + w]) add.push(i);
    }
    for (const i of add) mask[i] = 1;
  }
  return { mask, level };
}

function grow(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const W1 = w + 1, sum = new Uint32Array(W1 * (h + 1)), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += mask[y * w + x] ? 1 : 0; sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + row; } }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = Math.max(0, y - r), b = Math.min(h, y + r + 1), l = Math.max(0, x - r), rr = Math.min(w, x + r + 1);
    out[y * w + x] = sum[b * W1 + rr] - sum[t * W1 + rr] - sum[b * W1 + l] + sum[t * W1 + l] > 0 ? 1 : 0;
  }
  return out;
}

/** 新版's pictures (same size as `orig`, the analysed picture; `ink` its ink map) as the masks the
 *  分块 reads. 去掉文字 is needed (ok false without it); the others are used when they fit. */
export function combineDiffMaps(maps: MapSet, orig: Pixels, ink: InkMap): CombinedMaps {
  const w = orig.width, h = orig.height, n = w * h;
  for (const p of Object.values(maps)) if (p && (p.width !== w || p.height !== h)) throw new Error("分区图和画面大小不一致");
  const checks: CombinedMaps["checks"] = {};
  const inkNear = grow(ink.ink, w, h, 3);
  const changed = (key: MapKey): Uint8Array | null => {
    const p = maps[key];
    if (!p) return null;
    const s = bestShift(orig, p), aligned = shiftPic(p, s.dx, s.dy), { mask } = changedMask(orig, aligned);
    let c = 0, bad = 0;
    for (let i = 0; i < n; i++) c += mask[i];
    const share = c / n;
    // a removal leaves background where it changed: what changed and now shows something the
    // original didn't have there is Qwen adding or redrawing
    if (share >= MIN_FILLED && share <= MAX_CHANGED) {
      const now = inkMap(aligned).ink;
      for (let i = 0; i < n; i++) if (mask[i] && now[i] && !inkNear[i]) bad++;
    }
    const fit = share < MIN_FILLED || share > MAX_CHANGED ? 0 : 1 - bad / c;
    checks[key] = { fit, used: fit >= MIN_DIFF_FIT, shift: [s.dx, s.dy], share: +share.toFixed(4) };
    return fit >= MIN_DIFF_FIT ? mask : null;
  };
  const textD = changed("noText"), plateD = changed("plate"), artD = changed("noArt");
  const ok = !!textD;
  const text = textD ? textD.slice() : new Uint8Array(n);
  const fg = text.slice();
  for (let i = 0; i < n; i++) if (artD?.[i] || plateD?.[i]) fg[i] = 1;
  // 前景主体: what it kept lies on what 1–3 found (a little round it: Qwen's outline is its own); the
  // graphics under it are the front ones, its colours which pieces are one thing
  let instance: Uint8Array | null = null, front: Uint8Array | null = null;
  if (maps.colours && fg.some(v => v)) {
    const own = foregroundMask(maps.colours);
    let c = 0;
    for (let i = 0; i < n; i++) c += own[i];
    // its outline lies on what 1–3 found or on an edge of the original (a pale vase on a pale page
    // changes too little inside to be found, 春分 11-29)
    const edge = new Uint8Array(n), on = grow(fg, w, h, 1);
    for (let i = 0; i < n; i++) if (ink.ink[i]) on[i] = 1;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (own[i] && (!own[i - 1] || !own[i + 1] || !own[i - w] || !own[i + w])) edge[i] = 1; }
    const filled = c >= MIN_FILLED * n, f = filled ? coverage(edge, on, w, h, 4) : 0;
    const used = filled && f >= 0.85;
    checks.colours = { fit: f, used, share: +(c / n).toFixed(4) };
    if (used) {
      instance = colourGroups(maps.colours, own);
      // 去掉文字 touched the front object a little here and there (a branch's flowers): what 去掉图形
      // removed too and the front covers is not text
      for (let i = 0; i < n; i++) if (text[i] && own[i] && artD?.[i]) text[i] = 0;
      // the front: its pixels grown by 1, not text; all of it is something (fills what 1–3 left out)
      const g = grow(own, w, h, 1);
      front = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (g[i] && !text[i]) { front[i] = 1; fg[i] = 1; }
    }
  }
  const agree = coverage(ink.ink, fg, w, h, 3);
  // the original's ink no picture changed, a few pixels off what they did
  const near = grow(fg, w, h, 4), missed = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (ink.ink[i] && !near[i]) missed[i] = 1;
  return { text, fg, textOnly: null, artOnly: artD, instance, front, extent: plateD ? fg.slice() : null, agree, ok, checks, missed, diff: true };
}

/** 对比结果, for 查看分区图: the original faded, the text red, the front graphics purple, the other graphics blue, what only 只留背景
 *  found green, what no picture found orange. */
export function diffPicture(orig: Pixels, q: CombinedMaps): Pixels {
  const w = orig.width, h = orig.height, ch = orig.channels, out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * ch, v = ch >= 3 ? 0.299 * orig.data[o] + 0.587 * orig.data[o + 1] + 0.114 * orig.data[o + 2] : orig.data[o];
    const g = Math.round(255 - (255 - v) * 0.35);
    let c: [number, number, number] = [g, g, g];
    if (q.text[i]) c = [225, 30, 60];
    else if (q.front?.[i]) c = [150, 40, 200];
    else if (q.artOnly?.[i]) c = [30, 110, 230];
    else if (q.fg[i]) c = [40, 170, 80];
    else if (q.missed[i]) c = [245, 140, 20];
    out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = 255;
  }
  return { width: w, height: h, channels: 4, data: out };
}
