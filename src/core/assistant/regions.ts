// AI 拆层 · 编号分块: the program cuts the picture into regions, DeepSeek only says what they are.
//   1. from the 分区图 (core/image/qwenMaps.ts): the magenta text as lines and columns (bullets join
//      the line beside them), everything else that isn't white as graphics — pieces close together
//      are one region (an illustration's berries, leaves and steam), and long thin ones are lines,
//      small round ones dots; every region keeps its exact shape;
//   2. a numbered picture: each region outlined in a colour, its number at the top left;
//   3. DeepSeek (one request) groups the numbers into parts, names them and orders the removal — it
//      never gives a position, so nothing drifts, and a part it makes up has no numbers to stand on;
//   4. each part's box and shape is the union of its regions.
// Pure (tests/decompose_regions.test.ts).

import type { Pixels } from "../image/png.ts";
import { type Rect, rectH, rectW } from "../image/region.ts";
import { finishInk, textUnits } from "../image/textAlign.ts";
import { type CombinedMaps, foregroundMask, textMask } from "../image/qwenMaps.ts";
import { DIGITS } from "../image/grid.ts";
import { ALIGNED_OBJECT_PAD, ALIGNED_PAD, type CropOptions, type DecomposeDetail, type DecomposePart, type DecomposePlan, type PartKind, type Size, cropFor, padBox, rankRemoval } from "./decompose.ts";

export type RegionKind = "text" | "graphic" | "line" | "dot" | "missed";
export interface Region {
  id: number;
  kind: RegionKind;
  /** in the maps' pixels */
  box: Rect;
  /** 1 inside the region, over `box` */
  mask: Uint8Array;
  /** its pixels */
  area: number;
  /** 物体分色: the colour group most of it has (regions of one object share it) */
  group?: number;
  /** 新版 前景主体: a graphic in front, or behind the front ones (never one region with each other) */
  layer?: "front" | "back";
}

/** More regions than this make the numbered picture unreadable: the smallest are left out. */
export const MAX_REGIONS = 90;

const union = (a: Rect, b: Rect): Rect => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });

/** `mask` grown by `r` pixels (a square). */
export function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const W1 = w + 1, sum = new Uint32Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += mask[y * w + x] ? 1 : 0; sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + row; } }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const t = Math.max(0, y - r), b = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const l = Math.max(0, x - r), rr = Math.min(w, x + r + 1);
      out[y * w + x] = sum[b * W1 + rr] - sum[t * W1 + rr] - sum[b * W1 + l] + sum[t * W1 + l] > 0 ? 1 : 0;
    }
  }
  return out;
}

/** 8-connected components of `mask`: a label per pixel (-1 outside), and how many. */
export function label(mask: Uint8Array, w: number, h: number): { labels: Int32Array; count: number } {
  const labels = new Int32Array(w * h).fill(-1), parent: number[] = [];
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    let r = -1;
    for (const j of [x > 0 ? i - 1 : -1, y > 0 && x > 0 ? i - w - 1 : -1, y > 0 ? i - w : -1, y > 0 && x < w - 1 ? i - w + 1 : -1]) {
      if (j < 0 || labels[j] < 0) continue;
      const q = find(labels[j]);
      if (r < 0) r = q; else if (q !== r) parent[q] = r;
    }
    if (r < 0) { r = parent.length; parent.push(r); }
    labels[i] = r;
  }
  const compact = new Map<number, number>();
  for (let i = 0; i < w * h; i++) {
    if (labels[i] < 0) continue;
    const r = find(labels[i]);
    let c = compact.get(r);
    if (c === undefined) { c = compact.size; compact.set(r, c); }
    labels[i] = c;
  }
  return { labels, count: compact.size };
}

/** The regions the two first 分区图 show (same size), numbered top to bottom, left to right. */
export function segmentRegions(magenta: Pixels, black: Pixels | null): Region[] {
  return segmentMasks(magenta.width, magenta.height, { text: textMask(magenta), fg: foregroundMask(...(black ? [magenta, black] : [magenta])), textOnly: null, artOnly: null, missed: null });
}

/** a magenta block is a graphic (a seal) when 只留文字 has less than this share of it … */
const SEAL_TEXT = 0.3;
/** … and 只留图形 more than this share. Both are needed: 只留图形 alone kept a calligraphy title
 *  (「诗画东方」 11-29), which would have stopped being text. */
const SEAL_ART = 0.4;
/** what the original has and no 分区图 shows: a region when it is at least this share of the area */
const MISSED_AREA = 0.002;

/** The regions in the merged 分区图 masks (core/image/qwenMaps.ts combineMaps), numbered top to
 *  bottom, left to right. */
export function segmentMasks(w: number, h: number, maps: Pick<CombinedMaps, "text" | "fg" | "textOnly" | "artOnly"> & { missed: Uint8Array | null; instance?: Uint8Array | null; diff?: boolean; front?: Uint8Array | null }): Region[] {
  const L = Math.max(w, h);
  // ── text: the magenta, long thin lines taken out (a rule beside a column is a graphic), as lines
  const textInk = finishInk(w, h, maps.text.slice()).ink;
  const units = textUnits({ width: w, height: h, ink: textInk, sum: new Uint32Array(0) });
  const tiny = (u: Rect) => Math.max(rectW(u), rectH(u)) < 0.015 * L;
  const boxes = units.filter(u => !tiny(u));
  for (const s of units.filter(tiny)) {
    // a bullet: on the row of a line, just before (or after) it
    const sz = Math.max(rectW(s), rectH(s));
    let best = -1, bestGap = Infinity;
    boxes.forEach((b, k) => {
      if (Math.min(s.bottom, b.bottom) - Math.max(s.top, b.top) < 0.5 * rectH(s)) return;
      const gap = Math.max(s.left - b.right, b.left - s.right);
      if (gap > Math.max(2 * sz, 0.6 * Math.min(rectW(b), rectH(b))) || gap >= bestGap) return;
      bestGap = gap; best = k;
    });
    if (best >= 0) boxes[best] = union(boxes[best], s);
    // else: a dash, a speck: left with the graphics
  }
  // a magenta block 只留文字 dropped and 只留图形 kept is a graphic (a seal): its pixels stay with them
  const onlyText = maps.textOnly ? dilate(maps.textOnly, w, h, 2) : null, onlyArt = maps.artOnly ? dilate(maps.artOnly, w, h, 1) : null;
  const inst = maps.instance ?? null;
  const isArt = (b: Rect) => {
    // 新版: a block 去掉文字 removed and 去掉图形 removed too is a graphic (a seal); 去掉图形 keeps
    // calligraphy, which is text
    if (maps.diff) {
      if (!onlyArt) return false;
      let n = 0, a = 0;
      for (let y = b.top; y < b.bottom; y++) for (let x = b.left; x < b.right; x++) { const i = y * w + x; if (textInk[i]) { n++; if (onlyArt[i]) a++; } }
      return n > 0 && a / n > 0.6;
    }
    if (!onlyArt || !onlyText && !inst) return false;
    let n = 0, t = 0, a = 0, c = 0;
    for (let y = b.top; y < b.bottom; y++) for (let x = b.left; x < b.right; x++) {
      const i = y * w + x;
      if (!textInk[i]) continue;
      n++; if (onlyText?.[i]) t++; if (onlyArt[i]) a++; if (inst?.[i]) c++;
    }
    if (!n) return false;
    if (onlyText) return t / n < SEAL_TEXT && a / n > SEAL_ART;
    // without 只留文字: both text-free pictures keep it, and it is small and squarish (a seal — not a
    // calligraphy title, which 只留图形 also kept, 11-29)
    const bw = rectW(b), bh = rectH(b);
    return a / n > 0.6 && c / n > 0.6 && Math.max(bw, bh) <= 1.6 * Math.min(bw, bh) && bw * bh <= 0.01 * w * h;
  };
  const textPix = new Uint8Array(w * h);
  const out: Omit<Region, "id">[] = [];
  for (const b of boxes) {
    if (isArt(b)) continue;
    const bw = rectW(b), bh = rectH(b), mask = new Uint8Array(bw * bh);
    let area = 0;
    for (let y = b.top; y < b.bottom; y++) for (let x = b.left; x < b.right; x++) if (textInk[y * w + x]) { mask[(y - b.top) * bw + x - b.left] = 1; textPix[y * w + x] = 1; area++; }
    if (area) out.push({ kind: "text", box: b, mask, area });
  }
  // ── graphics: what isn't white in either picture, the text (and its anti-aliased edge) taken out;
  // pieces within ~0.6% of the picture of each other are one region
  const near = dilate(textPix, w, h, 2);
  const fg = maps.fg;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = fg[i] && !near[i] ? 1 : 0;
  // 前景主体: the front graphics and the ones behind are cut apart (each labelled on its own, so a
  // vase never joins the trees behind it); without it, one layer
  const front = maps.front ?? null;
  const layers: [Uint8Array, Region["layer"]][] = front
    ? [[g.map((v, i) => v && front[i] ? 1 : 0), "front"], [g.map((v, i) => v && !front[i] ? 1 : 0), "back"]]
    : [[g, undefined]];
  for (const [gl, layer] of layers) graphicsOf(gl, layer);
  function graphicsOf(g: Uint8Array, layer: Region["layer"]) {
  const { labels, count } = label(dilate(g, w, h, Math.max(2, Math.round(0.006 * L))), w, h);
  const bx = Array.from({ length: count }, () => ({ left: w, top: h, right: 0, bottom: 0, n: 0 }));
  for (let i = 0; i < w * h; i++) {
    if (!g[i]) continue;
    const c = bx[labels[i]], x = i % w, y = (i / w) | 0;
    c.left = Math.min(c.left, x); c.top = Math.min(c.top, y); c.right = Math.max(c.right, x + 1); c.bottom = Math.max(c.bottom, y + 1); c.n++;
  }
  const minArea = Math.max(12, Math.round(0.00004 * w * h));
  bx.forEach((c, k) => {
    if (c.n < minArea) return;
    const b = { left: c.left, top: c.top, right: c.right, bottom: c.bottom }, bw = rectW(b), bh = rectH(b);
    const mask = new Uint8Array(bw * bh);
    for (let y = b.top; y < b.bottom; y++) for (let x = b.left; x < b.right; x++) { const i = y * w + x; if (g[i] && labels[i] === k) mask[(y - b.top) * bw + x - b.left] = 1; }
    const long = Math.max(bw, bh), short = Math.min(bw, bh);
    const kind: RegionKind = short <= Math.max(4, 0.008 * L) && long >= 8 * short ? "line"
      : long <= 0.025 * L && c.n >= 0.4 * bw * bh ? "dot" : "graphic";
    out.push({ kind, box: b, mask, area: c.n, ...(layer ? { layer } : {}) });
  });
  }
  // ── what the maps left out (pine branches, a painted strip, 11-29): large pieces of the original's
  // ink no picture shows, off the text — DeepSeek decides (it may skip a faint background)
  if (maps.missed) {
    const m = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) m[i] = maps.missed[i] && !near[i] && !g[i] ? 1 : 0;
    const R = Math.max(3, Math.round(0.01 * L));
    const lab = label(dilate(m, w, h, R), w, h);
    const mb = Array.from({ length: lab.count }, () => ({ left: w, top: h, right: 0, bottom: 0, n: 0 }));
    for (let i = 0; i < w * h; i++) {
      if (!m[i]) continue;
      const c = mb[lab.labels[i]], x = i % w, y = (i / w) | 0;
      c.left = Math.min(c.left, x); c.top = Math.min(c.top, y); c.right = Math.max(c.right, x + 1); c.bottom = Math.max(c.bottom, y + 1); c.n++;
    }
    mb.forEach((c, k) => {
      if (c.n < MISSED_AREA * w * h) return;
      const b = { left: c.left, top: c.top, right: c.right, bottom: c.bottom }, bw = rectW(b), bh = rectH(b);
      const mask = new Uint8Array(bw * bh);
      // the shape: the found pieces grown to fill their strokes (the ink map marks edges)
      for (let y = b.top; y < b.bottom; y++) for (let x = b.left; x < b.right; x++) { const i = y * w + x; if (lab.labels[i] === k && !near[i]) mask[(y - b.top) * bw + x - b.left] = 1; }
      out.push({ kind: "missed", box: b, mask, area: c.n });
    });
  }
  // 物体分色: each region's colour group; graphics of one colour close together are one region
  let all = out;
  if (inst) {
    for (const r of all) {
      const count = new Map<number, number>(), bw = rectW(r.box);
      for (let y = r.box.top; y < r.box.bottom; y++) for (let x = r.box.left; x < r.box.right; x++) {
        if (!r.mask[(y - r.box.top) * bw + x - r.box.left]) continue;
        const gq = inst[y * w + x];
        if (gq) count.set(gq, (count.get(gq) ?? 0) + 1);
      }
      let best = 0, bestN = 0;
      for (const [gq, n] of count) if (n > bestN) { best = gq; bestN = n; }
      if (best && bestN >= 0.4 * r.area) r.group = best;
    }
    all = mergeGroups(all, Math.max(4, Math.round(0.03 * L)));
  }
  // the largest MAX_REGIONS, numbered in reading order (rows of about a line's height)
  const kept = all.sort((a, b) => b.area - a.area).slice(0, MAX_REGIONS);
  const row = Math.max(4, 0.02 * L);
  kept.sort((a, b) => Math.floor(a.box.top / row) - Math.floor(b.box.top / row) || a.box.left - b.box.left);
  return kept.map((r, i) => ({ ...r, id: i + 1 }));
}

/** Graphics (not text) of one 物体分色 group whose boxes are within `gap` of each other, joined. */
function mergeGroups(regions: Omit<Region, "id">[], gap: number): Omit<Region, "id">[] {
  const rs = regions.map(r => ({ ...r }));
  const near = (a: Rect, b: Rect) => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom) <= gap;
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < rs.length && !again; i++) for (let j = i + 1; j < rs.length; j++) {
      const a = rs[i], b = rs[j];
      if (a.kind === "text" || b.kind === "text" || !a.group || a.group !== b.group || a.layer !== b.layer || !near(a.box, b.box)) continue;
      const u = union(a.box, b.box), uw = rectW(u), mask = new Uint8Array(uw * rectH(u));
      for (const r of [a, b]) {
        const rw = rectW(r.box);
        for (let y = 0; y < rectH(r.box); y++) for (let x = 0; x < rw; x++) if (r.mask[y * rw + x]) mask[(y + r.box.top - u.top) * uw + x + r.box.left - u.left] = 1;
      }
      rs[i] = { kind: a.kind === "line" && b.kind === "line" ? "line" : "graphic", box: u, mask, area: a.area + b.area, group: a.group, ...(a.layer ? { layer: a.layer } : {}) };
      rs.splice(j, 1); again = true; break;
    }
  }
  return rs;
}

const PALETTE: [number, number, number][] = [[230, 25, 75], [0, 130, 200], [60, 180, 75], [245, 130, 48], [145, 30, 180], [0, 160, 160], [170, 110, 40], [128, 0, 0], [0, 0, 128], [128, 128, 0]];

/** The picture with every region outlined and numbered (for DeepSeek). */
export function drawRegions(p: Pixels, regions: readonly Region[]): Pixels {
  const { width: w, height: h, channels: ch } = p;
  const data = new Uint8Array(p.data);
  const L = Math.max(w, h), t = Math.max(2, Math.round(L / 600)), s = Math.max(3, Math.round(L / 400));
  const put = (x: number, y: number, c: readonly number[]) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * ch;
    data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; if (ch === 4) data[o + 3] = 255;
  };
  for (const r of regions) {
    const c = PALETTE[(r.id - 1) % PALETTE.length], b = r.box;
    for (let k = 0; k < t; k++) {
      for (let x = b.left - t; x < b.right + t; x++) { put(x, b.top - 1 - k, c); put(x, b.bottom + k, c); }
      for (let y = b.top - t; y < b.bottom + t; y++) { put(b.left - 1 - k, y, c); put(b.right + k, y, c); }
    }
  }
  // the numbers on top of all the outlines
  for (const r of regions) {
    const c = PALETTE[(r.id - 1) % PALETTE.length], b = r.box;
    const digits = String(r.id).split("").map(Number);
    const tw = digits.length * 4 * s + s, th = 7 * s;
    const left = Math.max(0, Math.min(w - tw, b.left - t)), top = b.top - t - th >= 0 ? b.top - t - th : Math.min(h - th, b.top);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) put(left + x, top + y, c);
    digits.forEach((d, k) => DIGITS[d].forEach((rowBits, ry) => {
      for (let rx = 0; rx < 3; rx++) if (rowBits & (4 >> rx))
        for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) put(left + s + k * 4 * s + rx * s + x, top + s + ry * s + y, [255, 255, 255]);
    }));
  }
  return { width: w, height: h, channels: ch, data };
}

export const CLASSIFY_SYSTEM = `你是图像拆层助手。用户要把一张平面设计图拆成 Photoshop 里的独立图层：每个部分会被单独抠出来放到自己的图层上，再从原图上抹掉。程序已经把画面里的东西切成了一块块区域，在附图上用彩色框标出，框的左上角是它的编号；下面也列出了每块的编号、程序猜的类型、位置和大小。你看图判断每块是什么，把属于同一个东西的编号归成一个部分。不需要、也不要给出任何坐标。只输出 JSON。

规则：
1. 每个部分是一个要单独抠出来的东西：一块文字（一句标题、一段文案、一个价格、一个列表）或一个图形（一整幅插画、一个印章、一个图标、一条装饰线）。
2. 属于同一个东西的编号放进同一个部分：一幅插画被切成了好几块（茶壶、果盘、烟雾、散落的果子）就都放进这幅插画；一个字被切开、一列竖排文字被切成几段，也合在一起；价格「¥88」的「¥」和「88」是同一个部分。
3. 互相接触、重叠、摆在一起组成一个画面的图形算一个部分；单独摆放的图形各自一个部分。但前景和背景要分开：列表里标了「前景」的是画面最前面的主体（花瓶、器物、人物、产品），标了「背景」的是它后面的远景、树影、建筑剪影、拱门、色块、底纹，前景和背景的编号不要放进同一个部分，即使它们重叠。背景图形也要拆出来（不要放进 skip），名字里写明是背景，如「背景拱门树影」。
4. 文字的 kind 写 text，名字写成「文字“内容”」，引号里是这块文字的内容（太长写开头 8 个字左右再加……）。印章、logo 的图形部分不算文字，是图形。
5. 图形的 kind 写 object，名字是简短的中文名词短语（不超过 12 个字），如「茶炉静物插画」「红色圆形印章」「虚线分隔线」。
6. 背景、看不清的碎块、不需要拆的编号放进 skip。每个编号最多出现一次，没写到的编号会被当成「未分类」。
7. remove 是去除顺序：文字一组、图形一组，各自从 1 开始的整数。压在别的东西上面的先去除；互不相干时小的先去除。

输出格式：{"parts":[{"name":"文字“围炉煮茶”","kind":"text","ids":[1,2],"remove":3},{"name":"茶炉静物插画","kind":"object","ids":[5,6,9],"remove":1}],"skip":[4]}`;

const KIND_NAME: Record<RegionKind, string> = { text: "文字", graphic: "图形", line: "细线", dot: "小圆点", missed: "分区图漏掉的图形（可能是背景）" };

const DETAIL: Record<DecomposeDetail, string> = {
  coarse: "拆分粒度：粗。部分尽量少：挨在一起的文字合成一块（标题和副标题、一整个价格区连同它的列表），连在一起的插画和装饰合成一块。",
  medium: "拆分粒度：中。每块排版上独立的文字（标题、每段文案、每个价格、每个列表）各一个部分；每幅插画、每个印章、每条装饰线各一个部分。",
  fine: "拆分粒度：细。文字尽量分开：列表的每一行、价格和它旁边的名称各自一个部分；单独摆放的小装饰、小图标也各自一个部分。连在一起的一幅插画仍然算一个。",
};

/** The user message: the regions listed (positions as shares of the picture), the detail, the wishes. */
export function classifyRequest(regions: readonly Region[], size: Size, detail: DecomposeDetail, hint = ""): string {
  const pct = (v: number, of: number) => `${Math.round(v / of * 100)}%`;
  // 物体分色 groups as letters A, B, C… in the order they first appear
  const letters = new Map<number, string>();
  for (const r of regions) if (r.group && !letters.has(r.group)) letters.set(r.group, String.fromCharCode(65 + letters.size % 26));
  const lines = regions.map(r => `#${r.id} ${KIND_NAME[r.kind]} · 左 ${pct(r.box.left, size.width)} 上 ${pct(r.box.top, size.height)} · 宽 ${pct(rectW(r.box), size.width)} 高 ${pct(rectH(r.box), size.height)}${r.layer ? ` · ${r.layer === "front" ? "前景" : "背景"}` : ""}${r.group ? ` · 物体色 ${letters.get(r.group)}` : ""}`);
  const h = hint.replace(/\s+/g, " ").trim().slice(0, 300);
  return [`附图是要拆层的画面（${size.width}×${size.height} 像素），程序切出的 ${regions.length} 块区域用彩色框标出，编号在框的左上角。`,
    `区域列表（编号 · 程序猜的类型 · 位置 · 大小，按画面的百分比${letters.size ? " · 物体色：另一张图里每个图形被涂成一种颜色，物体色相同的通常是同一个东西" : ""}）：`, ...lines, DETAIL[detail], ...(h ? [`用户的补充要求：${h}`] : [])].join("\n");
}

/** DeepSeek's grouping as a plan: each part the union of its regions (box and shape, in document
 *  pixels: the regions are in the maps' pixels, which show `area` at `scale` per document pixel);
 *  regions it left out (and didn't skip) become 未分类 parts. Text first, then the graphics. */
export function parseClassify(value: unknown, regions: readonly Region[], area: Rect, scale: number, size: Size, crop: CropOptions = {}, calib?: { width: number; height: number; extent: Uint8Array | null }): DecomposePlan {
  const byId = new Map(regions.map(r => [r.id, r]));
  const v = (value && typeof value === "object" ? value : {}) as { parts?: unknown; skip?: unknown };
  const asId = (x: unknown) => { const n = typeof x === "string" && /^\s*#?\d+\s*$/.test(x) ? Number(x.replace(/[#\s]/g, "")) : x; return typeof n === "number" && Number.isInteger(n) ? n : null; };
  const used = new Set<number>(), dropped: string[] = [];
  const groups: { name: string; kind: PartKind; ids: number[]; remove: number; unclassified?: boolean }[] = [];
  for (const it of Array.isArray(v.parts) ? v.parts : []) {
    const o = (it && typeof it === "object" ? it : {}) as { name?: unknown; kind?: unknown; ids?: unknown; remove?: unknown };
    const name = typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim().slice(0, 24) : "";
    const ids = (Array.isArray(o.ids) ? o.ids : []).map(asId).filter((n): n is number => n !== null && byId.has(n) && !used.has(n));
    if (!name) { dropped.push("有一项没有名字"); continue; }
    if (!ids.length) { dropped.push(`「${name}」没有可用的编号`); continue; }
    ids.forEach(n => used.add(n));
    const r = asId(o.remove);
    groups.push({ name, kind: o.kind === "text" ? "text" : "object", ids, remove: r && r > 0 ? r : Infinity });
  }
  for (const x of Array.isArray(v.skip) ? v.skip : []) { const n = asId(x); if (n !== null) used.add(n); }
  // 校准 · 并入: a block DeepSeek left out that lies mostly by one of its parts (a stroke cut off, a
  // bullet, a leaf of the illustration) joins it — text into text, the rest into graphics
  const L = calib ? Math.max(calib.width, calib.height) : Math.max(...regions.map(r => Math.max(r.box.right, r.box.bottom)), 1);
  const reach = Math.max(3, Math.round(0.015 * L));
  const grown = (b: Rect, d: number): Rect => ({ left: b.left - d, top: b.top - d, right: b.right + d, bottom: b.bottom + d });
  const inside = (x: number, y: number, b: Rect) => x >= b.left && x < b.right && y >= b.top && y < b.bottom;
  for (const r of regions) {
    if (used.has(r.id)) continue;
    let best = -1, bestShare = 0.6;
    groups.forEach((g, k) => {
      if (g.unclassified || (g.kind === "text") !== (r.kind === "text")) return;
      const rs = g.ids.map(n => byId.get(n)!);
      const sameColour = !!r.group && rs.some(o => o.group === r.group);
      const boxes = rs.map(o => grown(o.box, sameColour ? 3 * reach : reach));
      const rw = rectW(r.box);
      let n = 0, near = 0;
      for (let y = r.box.top; y < r.box.bottom; y++) for (let x = r.box.left; x < r.box.right; x++) {
        if (!r.mask[(y - r.box.top) * rw + x - r.box.left]) continue;
        n++;
        if (boxes.some(b => inside(x, y, b))) near++;
      }
      if (n && near / n > bestShare) { bestShare = near / n; best = k; }
    });
    if (best >= 0) { groups[best].ids.push(r.id); used.add(r.id); }
  }
  for (const r of regions) if (!used.has(r.id)) groups.push({ name: `未分类 #${r.id}`, kind: r.kind === "text" ? "text" : "object", ids: [r.id], remove: Infinity, unclassified: true });

  const toDoc = (b: Rect): Rect => ({
    left: Math.max(0, Math.floor(b.left / scale + area.left)), top: Math.max(0, Math.floor(b.top / scale + area.top)),
    right: Math.min(size.width, Math.ceil(b.right / scale + area.left)), bottom: Math.min(size.height, Math.ceil(b.bottom / scale + area.top)),
  });
  const ordered = [...groups.filter(g => g.kind === "text"), ...groups.filter(g => g.kind !== "text")];
  const used2 = new Map<string, number>();
  const parts: Omit<DecomposePart, "remove">[] = [], rank: number[] = [];
  // each part's shape: its blocks together …
  const shapes = ordered.map(g => {
    const rs = g.ids.map(n => byId.get(n)!);
    const b = rs.map(r => r.box).reduce(union);
    const bw = rectW(b), data = new Uint8Array(bw * rectH(b));
    for (const r of rs) {
      const rw = rectW(r.box);
      for (let y = 0; y < rectH(r.box); y++) for (let x = 0; x < rw; x++) if (r.mask[y * rw + x]) data[(y + r.box.top - b.top) * bw + x + r.box.left - b.left] = 255;
    }
    return { b, data };
  });
  // … then 校准 · 补边: grown a pixel at a time into the 黑色剪影 (everything's full extent), a few
  // pixels for text and more for graphics, never into another part (an edge a block left out)
  if (calib?.extent) {
    const W = calib.width, Hh = calib.height, own = new Int16Array(W * Hh);
    shapes.forEach((sh, k) => {
      const bw = rectW(sh.b);
      for (let y = sh.b.top; y < sh.b.bottom; y++) for (let x = sh.b.left; x < sh.b.right; x++) if (sh.data[(y - sh.b.top) * bw + x - sh.b.left]) own[y * W + x] = k + 1;
    });
    shapes.forEach((sh, k) => {
      const steps = ordered[k].kind === "text" ? 2 : Math.max(3, Math.round(0.012 * L));
      const g = { left: Math.max(0, sh.b.left - steps), top: Math.max(0, sh.b.top - steps), right: Math.min(W, sh.b.right + steps), bottom: Math.min(Hh, sh.b.bottom + steps) };
      const gw = rectW(g), gh = rectH(g);
      let m = new Uint8Array(gw * gh);
      const bw = rectW(sh.b);
      for (let y = sh.b.top; y < sh.b.bottom; y++) for (let x = sh.b.left; x < sh.b.right; x++) if (sh.data[(y - sh.b.top) * bw + x - sh.b.left]) m[(y - g.top) * gw + x - g.left] = 1;
      for (let s = 0; s < steps; s++) {
        const next = m.slice();
        let added = 0;
        for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
          const i = y * gw + x;
          if (m[i]) continue;
          const gi = (y + g.top) * W + x + g.left;
          if (!calib.extent![gi] || own[gi] && own[gi] !== k + 1) continue;
          if (x > 0 && m[i - 1] || x < gw - 1 && m[i + 1] || y > 0 && m[i - gw] || y < gh - 1 && m[i + gw]) { next[i] = 1; added++; }
        }
        m = next;
        if (!added) break;
      }
      let l = gw, t = gh, r = 0, b = 0;
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (m[y * gw + x]) { l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x + 1); b = Math.max(b, y + 1); }
      if (r <= l) return;
      const nb = { left: g.left + l, top: g.top + t, right: g.left + r, bottom: g.top + b }, nw = r - l, data = new Uint8Array(nw * (b - t));
      for (let y = t; y < b; y++) for (let x = l; x < r; x++) if (m[y * gw + x]) data[(y - t) * nw + x - l] = 255;
      shapes[k] = { b: nb, data };
    });
  }
  for (const [k, g] of ordered.entries()) {
    const { b, data } = shapes[k], bw = rectW(b), bh = rectH(b);
    const raw = toDoc(b);
    if (rectW(raw) < 2 || rectH(raw) < 2) { dropped.push(`「${g.name}」太小`); continue; }
    let name = g.name;
    const n = (used2.get(name) ?? 0) + 1;
    used2.set(name, n);
    if (n > 1) name = `${name}（${n}）`;
    const box = padBox(raw, size, g.kind === "text" ? ALIGNED_PAD : ALIGNED_OBJECT_PAD);
    let fr = 0, bk = 0;
    for (const id of g.ids) { const rg = byId.get(id); if (rg?.layer === "front") fr += rg.area; else if (rg?.layer === "back") bk += rg.area; }
    const layer = g.kind === "text" || fr + bk === 0 ? undefined : fr >= bk ? "front" as const : "back" as const;
    parts.push({ name, kind: g.kind, raw, box, crop: cropFor(box, size, crop), aligned: !g.unclassified, unclassified: !!g.unclassified, regions: g.ids, mask: { rect: raw, pixels: { width: bw, height: bh, channels: 1, data } }, ...(layer ? { layer } : {}) });
    rank.push(g.remove);
  }
  return { parts: rankRemoval(parts, rank), dropped };
}
