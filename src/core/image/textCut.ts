// AI 拆层 · 文字直接取出: a text part is taken out of the original by its shape (the 分区图's magenta,
// core/assistant/regions.ts) instead of a 心宝 run (~20 s each). Around the shape the page's own
// colour is measured (the mean of the paper next to the strokes, per neighbourhood: panels and
// gradients change it), the text's colour inside it; each pixel's opacity is how far it lies from
// the page towards the text, and its colour is un-mixed from the page (clean anti-aliased edges, no
// paper fringe). Pure (tests/text_cut.test.ts).

import type { Pixels } from "./png.ts";
import type { Rect } from "./region.ts";

function grow(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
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

/** `mask` (any size, covering `maskRect`) as 0/1 over `rect` at `w`×`h` (nearest neighbour). */
export function maskOver(mask: Pixels, maskRect: Rect, rect: Rect, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const sx = (rect.right - rect.left) / w, sy = (rect.bottom - rect.top) / h;
  const mx = mask.width / (maskRect.right - maskRect.left), my = mask.height / (maskRect.bottom - maskRect.top);
  for (let y = 0; y < h; y++) {
    const py = Math.floor((rect.top + (y + 0.5) * sy - maskRect.top) * my);
    if (py < 0 || py >= mask.height) continue;
    for (let x = 0; x < w; x++) {
      const pxx = Math.floor((rect.left + (x + 0.5) * sx - maskRect.left) * mx);
      if (pxx >= 0 && pxx < mask.width && mask.data[(py * mask.width + pxx) * mask.channels] > 127) out[y * w + x] = 1;
    }
  }
  return out;
}

/**
 * The text in `img` (the document over some rect, RGB or RGBA) whose shape is `shape` (0/1, same
 * size), as RGBA: opaque on the strokes, transparent on the page. `k`: image pixels per pixel of the
 * shape's own resolution (the shape is coarser on a large document: the edges are searched wider).
 */
export function cutText(img: Pixels, shape: Uint8Array, k = 1): Pixels {
  const { width: w, height: h, channels: ch, data } = img;
  const r1 = Math.max(2, Math.round(1.5 * k)), r2 = r1 + Math.max(3, Math.round(3 * k)), R = Math.max(10, Math.round(12 * k));
  const inner = grow(shape, w, h, r1), outer = grow(shape, w, h, r2);
  // the page: pixels in the ring round the strokes, averaged per neighbourhood
  const W1 = w + 1, n = W1 * (h + 1);
  const sr = new Float64Array(n), sg = new Float64Array(n), sb = new Float64Array(n), sc = new Uint32Array(n);
  let gr = 0, gg = 0, gb = 0, gc = 0;
  for (let y = 0; y < h; y++) {
    let ar = 0, ag = 0, ab = 0, ac = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * ch;
      if (outer[i] && !inner[i]) { ar += data[o]; ag += data[o + 1]; ab += data[o + 2]; ac++; gr += data[o]; gg += data[o + 1]; gb += data[o + 2]; gc++; }
      const j = (y + 1) * W1 + x + 1, u = y * W1 + x + 1;
      sr[j] = sr[u] + ar; sg[j] = sg[u] + ag; sb[j] = sb[u] + ab; sc[j] = sc[u] + ac;
    }
  }
  const page = (x: number, y: number): [number, number, number] => {
    for (const rad of [R, R * 3]) {
      const t = Math.max(0, y - rad), b = Math.min(h, y + rad + 1), l = Math.max(0, x - rad), rr = Math.min(w, x + rad + 1);
      const at = (s: ArrayLike<number>) => s[b * W1 + rr] - s[t * W1 + rr] - s[b * W1 + l] + s[t * W1 + l];
      const c = at(sc);
      if (c >= 8) return [at(sr) / c, at(sg) / c, at(sb) / c];
    }
    return gc ? [gr / gc, gg / gc, gb / gc] : [255, 255, 255];
  };
  // the text's colour: the median of the shape's pixels that differ most from the page
  const bg = new Float32Array(w * h * 3), far: { d: number; i: number }[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!inner[i]) continue;
    const p = page(x, y);
    bg[i * 3] = p[0]; bg[i * 3 + 1] = p[1]; bg[i * 3 + 2] = p[2];
    if (shape[i]) { const o = i * ch; far.push({ d: Math.hypot(data[o] - p[0], data[o + 1] - p[1], data[o + 2] - p[2]), i }); }
  }
  far.sort((a, b) => b.d - a.d);
  const top = far.slice(0, Math.max(1, Math.ceil(far.length * 0.4)));
  const med = (c: number) => { const v = top.map(t => data[t.i * ch + c]).sort((a, b) => a - b); return v[v.length >> 1] ?? 0; };
  const F = [med(0), med(1), med(2)];
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    if (!inner[i]) continue;
    const o = i * ch, B = [bg[i * 3], bg[i * 3 + 1], bg[i * 3 + 2]];
    const f = [F[0] - B[0], F[1] - B[1], F[2] - B[2]], ff = f[0] * f[0] + f[1] * f[1] + f[2] * f[2];
    let a: number;
    if (ff < 400) a = shape[i] ? 1 : 0; // text about the page's colour: its shape as it is
    else {
      a = ((data[o] - B[0]) * f[0] + (data[o + 1] - B[1]) * f[1] + (data[o + 2] - B[2]) * f[2]) / ff;
      a = a < 0.06 ? 0 : a > 0.94 ? 1 : a;
    }
    if (ch === 4) a *= data[o + 3] / 255;
    if (a <= 0) continue;
    const q = i * 4;
    for (let c = 0; c < 3; c++) out[q + c] = a > 0.15 ? Math.max(0, Math.min(255, Math.round(B[c] + (data[o + c] - B[c]) / a))) : F[c];
    out[q + 3] = Math.round(a * 255);
  }
  return { width: w, height: h, channels: 4, data: out };
}
