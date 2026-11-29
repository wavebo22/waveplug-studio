// AI 拆层 in WaveLayer: while an analysis is open (app/decomposeBus.ts) its parts sit above the
// layer list, the same rows the canvas shows as boxes: tick to cut it out, hover to frame it on the
// canvas, click to choose it (its handles on the canvas), double-click for Photoshop's selection,
// drag a row out to the 外置删除区 to take it out of the list. Undo, 还原, 去除背景, 开始抠图 and
// 结束编辑 are here too; while it cuts the list is locked and the line says what it is doing.

import { type CleanChoice, type DecomposeState, decomposeBus } from "../app/decomposeBus.ts";
import type { Overlay } from "../app/overlay.ts";
import type { ScreenRect } from "../core/overlay/protocol.ts";
import { log } from "../app/log.ts";
import { TRASH_DROP_MS } from "../core/layers/dragTrash.ts";
import { h, icon, replace } from "./dom.ts";

const CLEANS: [CleanChoice, string, string][] = [
  ["box", "抠完去除背景", "抠完以后把抠出的东西从原图上去掉，补出干净的背景（「去除文字」「去除图形」两个智能对象，原图层不动）"],
  ["off", "只抠图", "只抠出来，不动原图"],
];
const DRAG_PX = 5;

export function createDecomposeSection(overlayOf: () => Overlay | null | undefined, canvasView?: (docId: number) => Promise<{ view: ScreenRect } | null>) {
  const el = h("div", { class: "dcl" });
  el.hidden = true;
  let state: DecomposeState | null = null;

  // ── drag a row to the 外置删除区 ──
  let press: { i: number; x: number; y: number } | null = null;
  let dragging: { i: number } | null = null;
  /** the helper's drop may come just after the panel's own release: the drag ended last, for a while */
  let recent: { i: number; at: number } | null = null;
  const endDrag = () => {
    if (!dragging) return;
    recent = { i: dragging.i, at: Date.now() };
    dragging = null;
    overlayOf()?.endLayerDragPreview();
    el.classList.remove("dragging");
  };
  // the helper's connection may come after this panel: heard once it is there
  let heard: Overlay | null = null;
  const listen = () => {
    const o = overlayOf();
    if (!o || o === heard) return;
    heard = o;
    o.onTrashDrop(onDrop);
  };
  const onDrop = () => {
    const i = dragging?.i ?? (recent && Date.now() - recent.at < TRASH_DROP_MS ? recent.i : null);
    if (i === null) return;
    recent = null;
    log("info", "decompose trash drop", i);
    endDrag();
    recent = null;
    decomposeBus.get().control?.remove(i);
  };
  const onMove = (e: MouseEvent) => {
    if (dragging) { if (!e.buttons) endDrag(); return; }
    if (!press || !state || state.cutting) return;
    if (!e.buttons) { press = null; return; }
    if (Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) < DRAG_PX) return;
    const i = press.i, row = state.rows[i], overlay = overlayOf();
    listen();
    press = null;
    if (!row || !overlay?.beginLayerDragPreview([{ layerId: -(i + 1), name: row.name }], 1)) return;
    dragging = { i };
    el.classList.add("dragging");
    overlay.updateLayerDragPreview("拖到垃圾桶：删除这个部分", "invalid");
    const docId = state.docId;
    overlay.showDragTrash(null, true, "松开删除这个部分");
    void canvasView?.(docId).then(v => { if (v && dragging) overlay.showDragTrash(v.view, true, "松开删除这个部分"); }).catch(() => undefined);
  };
  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", () => { press = null; endDrag(); });

  function render() {
    state = decomposeBus.get().state;
    listen();
    const c = decomposeBus.get().control;
    el.hidden = !state;
    if (!state || !c) { replace(el); return; }
    const s = state, locked = !!s.cutting;
    const picked = s.rows.filter(r => r.on).length;
    const btn = (name: string, title: string, on: () => void, disabled = false) => {
      const b = h("button", { class: "dcl-icon", title, onClick: (e: Event) => { e.stopPropagation(); if (!disabled) on(); } }, icon(name, 14));
      if (disabled) b.classList.add("is-disabled");
      return b;
    };
    const head = h("div", { class: "dcl-head" },
      h("span", { class: "dcl-title", title: `「${s.docName}」的 AI 拆层结果` }, "AI 拆层"),
      h("span", { class: "dcl-count muted" }, `${picked}/${s.rows.length} 要抠`),
      h("span", { class: "grow" }),
      h("button", { class: "dcl-text-btn" + (locked || !s.canUndo ? " is-disabled" : ""), title: "撤销上一次调整（范围、勾选、删除）", onClick: () => { if (!locked && s.canUndo) c.undo(); } }, "撤销"),
      h("button", { class: "dcl-text-btn" + (locked || !s.canReset ? " is-disabled" : ""), title: "所有部分回到这次分析刚完成时的样子（可以撤销）", onClick: () => { if (!locked && s.canReset) c.reset(); } }, "还原"),
      btn("close", "结束编辑：收起这些部分和画布上的框（不改动文档）", () => c.close(), locked));
    const rows = s.rows.map((r, i) => {
      const tick = h("input", { type: "checkbox", checked: r.on, disabled: locked, title: r.on ? "要抠：取消勾选就不抠它" : "不抠：勾上就抠它" }) as HTMLInputElement;
      tick.addEventListener("click", e => e.stopPropagation());
      tick.addEventListener("change", () => c.toggle(i));
      const kind = r.kind === "text" ? "文字" : r.layer === "front" ? "前景" : r.layer === "back" ? "背景" : "图形";
      const row = h("div", { class: "dcl-row" + (r.active ? " on" : "") + (r.on ? "" : " off"), title: "单击：在画布上选中它（拖框移动、拖锚点改大小）· 双击：在 PS 里建立它的选区 · 拖到垃圾桶：删除这个部分",
        onClick: () => { if (!locked) c.pick(i); } },
        tick,
        h("span", { class: "dcl-sw", style: `background:${r.color}` }, String(i + 1)),
        h("span", { class: "dcl-name" }, r.name),
        ...r.tags.map(t => h("span", { class: "dcl-tag warn" }, t)),
        h("span", { class: "dcl-kind dcl-" + (r.kind === "text" ? "text" : r.layer ?? "obj") }, kind));
      row.addEventListener("dblclick", () => { if (!locked) c.select(i); });
      row.addEventListener("mouseenter", () => c.hover(i));
      row.addEventListener("mouseleave", () => c.hover(null));
      row.addEventListener("mousedown", (e: MouseEvent) => { if (!locked && e.button === 0 && e.target !== tick) press = { i, x: e.clientX, y: e.clientY }; });
      return row;
    });
    const cleanSeg = h("div", { class: "seg dcl-seg" }, ...CLEANS.map(([k, label, tip]) =>
      h("button", { class: "seg-btn" + (s.clean === k ? " on" : ""), title: tip, disabled: locked, onClick: () => c.setClean(k) }, label)));
    const foot = locked
      ? h("div", { class: "dcl-foot" },
        h("div", { class: "dcl-busy" }, h("b", null, "正在抠图，请不要操作 Photoshop"), h("div", { class: "muted small" }, s.cutting!)),
        h("button", { class: "btn tool-btn wide", title: "做完当前这一个就停下，已经抠好的保留", onClick: () => c.stop() }, "停止"))
      : h("div", { class: "dcl-foot" }, cleanSeg,
        h("button", { class: "btn tool-btn wide primary", disabled: !s.canCut || !picked, title: "抠文字 → 去除文字 → 抠图形 → 去除图形，每个部分一个图层；做完自动结束编辑并选中抠出的图层", onClick: () => c.cut() }, `开始抠图（${picked} 个）`));
    replace(el, head, h("div", { class: "dcl-list" }, ...rows), s.note ? h("div", { class: "dcl-note muted small" }, s.note) : null, foot);
  }
  decomposeBus.subscribe(render);
  render();
  return { el };
}
