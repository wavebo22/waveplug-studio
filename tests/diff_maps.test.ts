import { test } from "node:test";
import assert from "node:assert/strict";
import { bestShift, changedMask, combineDiffMaps, shiftPic } from "../src/core/image/diffMaps.ts";
import { segmentMasks } from "../src/core/assistant/regions.ts";
import { inkMap } from "../src/core/image/textAlign.ts";
import type { Pixels } from "../src/core/image/png.ts";

const W = 240, H = 160;
type Draw = (x: number, y: number) => [number, number, number] | null;
/** a page with grain (as a Qwen redraw would differ), what `draw` gives on top */
function page(draws: Draw[], seed = 1): Pixels {
  const data = new Uint8Array(W * H * 3);
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const g = Math.round(244 + rnd() * 6);
    let c: [number, number, number] = [g, g - 2, g - 6];
    for (const d of draws) { const v = d(x, y); if (v) c = v; }
    data.set(c, (y * W + x) * 3);
  }
  return { width: W, height: H, channels: 3, data };
}
// text: two lines of "strokes" (vertical bars); a red disc; a red square seal; a faint steam blob
const text: Draw = (x, y) => (y >= 20 && y < 34 || y >= 44 && y < 58) && x >= 20 && x < 120 && x % 6 < 3 ? [30, 30, 30] : null;
const disc: Draw = (x, y) => (x - 180) ** 2 + (y - 100) ** 2 < 30 ** 2 ? [200, 60, 40] : null;
const seal: Draw = (x, y) => x >= 140 && x < 156 && y >= 20 && y < 36 && (x % 4 < 2 || y % 4 < 2) ? [190, 20, 20] : null;
const steam: Draw = (x, y) => (x - 70) ** 2 + (y - 115) ** 2 < 18 ** 2 ? [232, 230, 226] : null;
const all = [text, disc, seal, steam];

test("新版分区图：整体平移能找回来", () => {
  const orig = page(all), moved = shiftPic(page(all, 7), -4, 3);
  const s = bestShift(orig, moved);
  assert.deepEqual([s.dx, s.dy], [4, -3]);
});

test("新版分区图：删掉文字后和原图比，变了的就是文字（纸纹不算）", () => {
  const orig = page(all), noText = page([disc, seal, steam], 9);
  const { mask } = changedMask(orig, noText);
  let inText = 0, outside = 0, textPx = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = !!text(x, y);
    if (t) textPx++;
    // the strokes' blurred edge (a pixel or two) belongs to them
    let near = false;
    for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2; dx++) if (text(x + dx, y + dy)) { near = true; break; }
    if (mask[y * W + x]) { if (t) inText++; else if (!near) outside++; }
  }
  assert.ok(inText / textPx > 0.95, `text found ${inText}/${textPx}`);
  assert.ok(outside < 0.05 * textPx, `outside ${outside}`);
});

test("新版分区图：三张删除图 + 平移 → 文字、图形、淡的热气都分出来；两张都删掉的印章算图形", () => {
  const orig = page(all);
  const maps = {
    noText: shiftPic(page([disc, steam, seal], 3), 2, -1),   // Qwen also took the seal (it has strokes)
    plate: page([], 5),
    noArt: page([text], 11),
  };
  const q = combineDiffMaps(maps, orig, inkMap(orig));
  assert.ok(q.ok && q.diff);
  assert.deepEqual(q.checks.noText?.shift, [-2, 1]);
  assert.ok(q.checks.plate?.used && q.checks.noArt?.used, JSON.stringify(q.checks));
  // the faint steam is in the extent
  assert.ok(q.fg[115 * W + 70] && q.extent?.[115 * W + 70]);
  const regions = segmentMasks(W, H, q);
  const texts = regions.filter(r => r.kind === "text");
  assert.ok(texts.length >= 1 && texts.every(r => r.box.right <= 125), JSON.stringify(regions.map(r => [r.kind, r.box])));
  // the seal and the disc are graphics
  assert.ok(regions.some(r => r.kind !== "text" && r.box.left >= 135 && r.box.right <= 160 && r.box.top < 40));
  assert.ok(regions.some(r => r.kind !== "text" && r.box.left >= 145 && r.box.top >= 65));
});

test("新版分区图：整张重画了的图不采用", () => {
  const orig = page(all);
  const redrawn = page([(x, y) => [((x * 7) % 255), ((y * 5) % 255), 100]], 2);
  const q = combineDiffMaps({ noText: redrawn }, orig, inkMap(orig));
  assert.equal(q.ok, false);
  assert.equal(q.checks.noText?.used, false);
});

test("新版分区图：前景主体分开前后景——花瓶和它后面重叠的背景色块是两块", () => {
  const back: Draw = (x, y) => x >= 100 && x < 230 && y >= 60 && y < 150 ? [120, 200, 90] : null;   // a panel of trees behind
  const vase: Draw = (x, y) => (x - 165) ** 2 / 400 + (y - 110) ** 2 / 900 < 1 ? [240, 200, 200] : null; // in front of it
  const orig = page([text, back, vase]);
  const maps = {
    noText: page([back, vase], 3),
    plate: page([], 5),
    noArt: page([text], 11),
    colours: (() => { const p = page([vase], 13); for (let i = 0; i < W * H; i++) { const o = i * 3; if (p.data[o] === 240) p.data.set([150, 40, 220], o); else p.data.set([255, 255, 255], o); } return p; })(),
  };
  const q = combineDiffMaps(maps, orig, inkMap(orig));
  assert.ok(q.checks.colours?.used, JSON.stringify(q.checks));
  const regions = segmentMasks(W, H, q);
  const front = regions.filter(r => r.layer === "front"), behind = regions.filter(r => r.layer === "back");
  assert.equal(front.length, 1, JSON.stringify(regions.map(r => [r.kind, r.layer, r.box])));
  assert.ok(front[0].box.left >= 140 && front[0].box.right <= 190);
  assert.ok(behind.some(r => r.box.left <= 102 && r.box.right >= 228));
});
