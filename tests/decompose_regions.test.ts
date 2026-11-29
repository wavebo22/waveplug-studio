import { test } from "node:test";
import assert from "node:assert/strict";
import { CLASSIFY_SYSTEM, classifyRequest, dilate, drawRegions, label, parseClassify, segmentRegions } from "../src/core/assistant/regions.ts";
import { cutText, maskOver } from "../src/core/image/textCut.ts";
import type { Pixels } from "../src/core/image/png.ts";

const W = 400, H = 600;
type C = [number, number, number];
function pic(paint: (x: number, y: number) => C | null): Pixels {
  const data = new Uint8Array(W * H * 3).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = paint(x, y); if (c) data.set(c, (y * W + x) * 3); }
  return { width: W, height: H, channels: 3, data };
}
const inR = (x: number, y: number, l: number, t: number, r: number, b: number) => x >= l && x < r && y >= t && y < b;
/** a line of 20 px glyphs, 3 px apart, from x0 for n glyphs */
const glyphs = (x: number, y: number, x0: number, top: number, n: number) => { const k = Math.floor((x - x0) / 23); return k >= 0 && k < n && (x - x0) % 23 < 20 && y >= top && y < top + 20 && (x + y) % 5 !== 0; };

// a title line with a bullet before it, an illustration of three pieces close together, a dashed
// line, a lone dot
const MAG: C = [255, 0, 255], ART: C = [140, 90, 40];
const isArt = (x: number, y: number) => inR(x, y, 100, 200, 180, 300) || inR(x, y, 183, 220, 260, 300) || inR(x, y, 120, 303, 250, 340);
const isDash = (x: number, y: number) => y >= 450 && y < 453 && x >= 20 && x < 380 && x % 12 < 8;
const isDot = (x: number, y: number) => (x - 350) ** 2 + (y - 550) ** 2 <= 36;
const isText = (x: number, y: number) => glyphs(x, y, 60, 100, 8) || inR(x, y, 48, 108, 54, 114);
const magenta = pic((x, y) => isText(x, y) ? MAG : isArt(x, y) ? ART : isDash(x, y) ? [90, 90, 90] : isDot(x, y) ? [200, 30, 40] : null);
const black = pic((x, y) => isText(x, y) ? [0, 0, 0] : isArt(x, y) ? ART : isDot(x, y) ? [200, 30, 40] : null);

test("分块：文字一行一块（前面的项目符号并进来），插画的几块连成一块，虚线是细线，小圆块是圆点", () => {
  const rs = segmentRegions(magenta, black);
  const text = rs.filter(r => r.kind === "text");
  assert.equal(text.length, 1, JSON.stringify(rs.map(r => [r.kind, r.box])));
  assert.ok(text[0].box.left <= 48 && text[0].box.right >= 60 + 7 * 23 + 19, "项目符号和整行都在");
  const art = rs.filter(r => r.kind === "graphic");
  assert.equal(art.length, 1);
  assert.deepEqual(art[0].box, { left: 100, top: 200, right: 260, bottom: 340 });
  assert.ok(rs.some(r => r.kind === "line" && r.box.left <= 24 && r.box.right >= 370), "虚线");
  assert.ok(rs.some(r => r.kind === "dot" && r.box.left >= 340 && r.box.right <= 360), "圆点");
  assert.deepEqual(rs.map(r => r.id), rs.map((_, i) => i + 1));
});

test("编号图：画了框和编号；给 DeepSeek 的列表写明类型和位置，系统提示要求不报坐标", () => {
  const rs = segmentRegions(magenta, black);
  const drawn = drawRegions(magenta, rs);
  assert.notDeepEqual(drawn.data, magenta.data);
  const req = classifyRequest(rs, { width: W, height: H }, "medium", "印章不用拆");
  assert.match(req, /#1 文字 · 左 \d+% 上 \d+%/);
  assert.match(req, /用户的补充要求：印章不用拆/);
  assert.match(CLASSIFY_SYSTEM, /不要给出任何坐标/);
});

test("分组结果：编号合成部分（框和形状是并集），换算成文档坐标；跳过的不要，没提到的成「未分类」；重复编号只算一次", () => {
  const rs = segmentRegions(magenta, black);
  const t = rs.find(r => r.kind === "text")!, a = rs.find(r => r.kind === "graphic")!, line = rs.find(r => r.kind === "line")!, dot = rs.find(r => r.kind === "dot")!;
  // the maps show the document's 0..800 × 0..1200 at half size
  const size = { width: 800, height: 1200 }, area = { left: 0, top: 0, right: 800, bottom: 1200 };
  const plan = parseClassify({ parts: [
    { name: "插画", kind: "object", ids: [a.id, String(dot.id)], remove: 2 },
    { name: "文字“标题”", kind: "text", ids: [t.id, a.id], remove: 1 },
    { name: "编出来的", kind: "text", ids: [999], remove: 1 },
  ], skip: [line.id] }, rs, area, 0.5, size);
  assert.deepEqual(plan.parts.map(p => p.name), ["文字“标题”", "插画"]);
  const art = plan.parts[1];
  assert.deepEqual(art.raw, { left: 200, top: 400, right: 714, bottom: 1114 });
  assert.equal(art.mask!.pixels.width, 357 - 100);
  assert.ok(plan.dropped.some(d => /编出来的/.test(d)));
  assert.ok(!plan.parts.some(p => p.regions?.includes(line.id)));
  const loose = parseClassify({ parts: [] }, rs, area, 0.5, size);
  assert.ok(loose.parts.every(p => p.unclassified && p.aligned === false));
});

test("连通块与膨胀", () => {
  const m = new Uint8Array(10 * 3); m[0] = 1; m[2] = 1; m[29] = 1;
  assert.equal(label(m, 10, 3).count, 3);
  assert.equal(label(dilate(m, 10, 3, 1), 10, 3).count, 2);
});

test("文字直接取出：笔画不透明、底色透明，抗锯齿边缘半透明且颜色还原成字色；底色是渐变也一样", () => {
  const w = 60, h = 30;
  const data = new Uint8Array(w * h * 3), shape = new Uint8Array(w * h);
  const page = (x: number): C => [240 - x, 230 - x, 200 - x];
  const ink: C = [90, 50, 20];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = page(x), i = y * w + x;
    const stroke = x >= 20 && x < 30 && y >= 8 && y < 22, edge = x === 30 && y >= 8 && y < 22;
    const a = stroke ? 1 : edge ? 0.5 : 0;
    for (let c = 0; c < 3; c++) data[i * 3 + c] = Math.round(ink[c] * a + p[c] * (1 - a));
    if (stroke) shape[i] = 1;
  }
  const out = cutText({ width: w, height: h, channels: 3, data }, shape, 1);
  const at = (x: number, y: number) => Array.from(out.data.subarray((y * w + x) * 4, (y * w + x) * 4 + 4));
  assert.ok(at(25, 15)[3] > 240, "笔画");
  assert.equal(at(5, 15)[3], 0, "底色");
  assert.equal(at(50, 2)[3], 0, "远处");
  const e = at(30, 15);
  assert.ok(e[3] > 90 && e[3] < 165, `边缘半透明 ${e[3]}`);
  assert.ok(Math.abs(e[0] - ink[0]) < 25 && Math.abs(e[2] - ink[2]) < 25, `边缘颜色 ${e}`);
  const m = maskOver({ width: 2, height: 2, channels: 1, data: new Uint8Array([255, 0, 0, 255]) }, { left: 0, top: 0, right: 20, bottom: 20 }, { left: 0, top: 0, right: 20, bottom: 20 }, 4, 4);
  assert.deepEqual(Array.from(m), [1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1]);
});

test("四张分区图合并：对不上的那张不用；只留文字里没有、只留图形里有的品红块是图形（印章）", async () => {
  const { combineMaps } = await import("../src/core/image/qwenMaps.ts");
  const { inkMap } = await import("../src/core/image/textAlign.ts");
  const { segmentMasks } = await import("../src/core/assistant/regions.ts");
  const isSeal = (x: number, y: number) => (x - 330) ** 2 + (y - 120) ** 2 <= 400 && (x + y) % 4 !== 0;
  const original = inkMap(pic((x, y) => isText(x, y) || isSeal(x, y) ? [60, 40, 20] : isArt(x, y) && (x * y) % 7 < 3 ? [90, 60, 30] : [235, 225, 195]));
  const mag = pic((x, y) => isText(x, y) || isSeal(x, y) ? MAG : isArt(x, y) ? ART : null);
  const textOnly = pic((x, y) => isText(x, y) ? [0, 0, 0] : null);
  const artOnly = pic((x, y) => isSeal(x, y) ? [200, 30, 40] : isArt(x, y) ? ART : null);
  const moved = pic((x, y) => isText(x - 120, y + 300) ? [0, 0, 0] : null);
  const q = combineMaps({ magenta: mag, black, textOnly, artOnly }, original);
  assert.ok(q.ok && q.checks.textOnly?.used && q.checks.artOnly?.used, JSON.stringify(q.checks));
  const rs = segmentMasks(W, H, q);
  assert.ok(!rs.some(r => r.kind === "text" && r.box.left >= 300), "印章不该算文字");
  assert.ok(rs.some(r => r.kind !== "text" && r.box.left >= 300 && r.box.right <= 360), "印章是图形");
  assert.equal(rs.filter(r => r.kind === "text").length, 1);
  const bad = combineMaps({ magenta: mag, textOnly: moved }, original);
  assert.equal(bad.checks.textOnly?.used, false);
});

test("分区图漏画了东西也照样采用（只看画的东西在不在原图上），漏掉的大块从原图补成「分区图漏掉的图形」", async () => {
  const { combineMaps } = await import("../src/core/image/qwenMaps.ts");
  const { inkMap } = await import("../src/core/image/textAlign.ts");
  const { segmentMasks } = await import("../src/core/assistant/regions.ts");
  const isPine = (x: number, y: number) => inR(x, y, 20, 400, 200, 560) && (x * 3 + y) % 9 < 4;
  const original = inkMap(pic((x, y) => isText(x, y) ? [60, 40, 20] : isPine(x, y) ? [110, 100, 60] : [235, 225, 195]));
  // the map has the text only: the pine is left out
  const mag = pic((x, y) => isText(x, y) ? MAG : null);
  const q = combineMaps({ magenta: mag }, original);
  assert.ok(q.ok, JSON.stringify(q.checks));
  assert.ok(q.agree < 0.8, "漏画让覆盖率变低，但不影响采用");
  const rs = segmentMasks(W, H, q);
  assert.ok(rs.some(r => r.kind === "missed" && r.box.left <= 25 && r.box.right >= 195 && r.box.top <= 405), JSON.stringify(rs.map(r => [r.kind, r.box])));
  assert.equal(rs.filter(r => r.kind === "text").length, 1);
});

test("校准：物体分色同色又靠近的图形合成一块；没归类但紧挨着部分的块并进去；按剪影把漏掉的边补上", async () => {
  const { segmentMasks, parseClassify } = await import("../src/core/assistant/regions.ts");
  const { colourGroups } = await import("../src/core/image/qwenMaps.ts");
  const a = (x: number, y: number) => inR(x, y, 40, 40, 100, 100), b = (x: number, y: number) => inR(x, y, 112, 40, 160, 100), c = (x: number, y: number) => inR(x, y, 250, 40, 300, 100);
  const fg = new Uint8Array(W * H), text = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (a(x, y) || b(x, y) || c(x, y)) fg[y * W + x] = 1;
  // a and b one colour (red), c another (blue)
  const inst = colourGroups(pic((x, y) => a(x, y) || b(x, y) ? [220, 20, 20] : c(x, y) ? [20, 40, 220] : null), fg);
  const rs = segmentMasks(W, H, { text, fg, textOnly: null, artOnly: null, missed: null, instance: inst });
  assert.equal(rs.length, 2, JSON.stringify(rs.map(r => r.box)));
  assert.deepEqual(rs.find(r => r.box.left === 40)!.box, { left: 40, top: 40, right: 160, bottom: 100 });
  // a bit of c left out by DeepSeek beside the part, and the silhouette reaching 6 px past c's left edge
  const extra = { id: 9, kind: "graphic" as const, box: { left: 302, top: 60, right: 306, bottom: 70 }, mask: new Uint8Array(40).fill(1), area: 40 };
  const all = [...rs, extra];
  const extent = new Uint8Array(W * H);
  for (let y = 40; y < 100; y++) for (let x = 244; x < 300; x++) extent[y * W + x] = 1;
  const cId = rs.find(r => r.box.left === 250)!.id;
  const plan = parseClassify({ parts: [{ name: "蓝色图形", kind: "object", ids: [cId], remove: 1 }], skip: rs.filter(r => r.id !== cId).map(r => r.id) }, all, { left: 0, top: 0, right: W, bottom: H }, 1, { width: W, height: H }, {}, { width: W, height: H, extent });
  const p = plan.parts.find(q => q.name === "蓝色图形")!;
  assert.ok(p.regions!.includes(9), "紧挨着的块并进来了");
  assert.equal(p.raw.left, 244, "按剪影往左补了 6 像素");
  assert.ok(p.raw.right >= 306);
  assert.ok(!plan.parts.some(q => q.unclassified));
});
