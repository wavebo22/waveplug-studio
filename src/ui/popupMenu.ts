// The panel's menus (☰, fx, adjustments, 选择 …). One rule for all of them: shown by the WavePlug
// 程序 at the pointer, like the right-click menu (outside the panel, never cut off by its edge),
// when `native` can show one; otherwise — or for colour squares, which only the panel draws — a
// small popup inside the panel, positioned in the host's own coordinates and kept inside it.

import { h, isShown, listen, replace, setShown } from "./dom.ts";
import type { MenuNode } from "../core/overlay/protocol.ts";
import { toMenuNodes } from "../core/overlay/menuNodes.ts";

/** a colour square: `color` null is "no colour" (crossed out); `on` marks the current one */
export type Swatch = { color: string | null; title: string; on?: boolean; run: () => void };
export type PopItem =
  | { label: string; hint?: string; enabled?: boolean; checked?: boolean; run: () => void }
  | { label: string; children: PopItem[] }
  | { swatches: Swatch[] }
  | { heading: string }
  | "-";

/** the helper's menu: picked row's id, or null; the call itself null when no menu can be shown */
export type NativeMenu = (title: string, items: MenuNode[]) => Promise<string | null> | null;

export function createPopup(host: HTMLElement, native?: () => NativeMenu | null) {
  const el = h("div", { class: "pm" });
  setShown(el, false);
  host.append(el);
  let opener: HTMLElement | null = null, closedAt = 0, closedBy: HTMLElement | null = null;

  function close() {
    if (!isShown(el)) return;
    setShown(el, false);
    closedAt = Date.now(); closedBy = opener; opener = null;
  }

  /** Opens below y (px relative to host top), or ending at y when upward. */
  function open(items: PopItem[], y: number, opts: { upward?: boolean; left?: number; from?: HTMLElement; title?: string } = {}) {
    if (opts.from && closedBy === opts.from && Date.now() - closedAt < 300) return;
    const menu = native?.(), m = menu ? toMenuNodes(items) : null;
    const shown = m && menu!(opts.title ?? m.title, m.nodes);
    if (m && shown) {
      close();
      void shown.then(id => { if (id !== null) m.runs[Number(id)]?.(); });
      return;
    }
    const renderOrdinary = (it: PopItem): HTMLElement => {
      if (it === "-") return h("div", { class: "pm-sep" });
      if ("heading" in it) return h("div", { class: "pm-group-heading" }, it.heading);
      if ("children" in it) {
        // a submenu in the panel: its rows replace these, under its name
        const row = h("div", { class: "pm-item" }, h("span", { class: "pm-label" }, it.label + "  ›"));
        row.addEventListener("click", () => setTimeout(() => open([{ heading: it.label }, ...it.children], y, { ...opts, from: undefined }), 0));
        return row;
      }
      if ("swatches" in it) return h("div", { class: "pm-swatches" }, ...it.swatches.map(sw => {
        const cell = h("div", { class: "pm-swatch" + (sw.color ? "" : " none") + (sw.on ? " on" : ""), title: sw.title });
        if (sw.color) cell.style.backgroundColor = sw.color;
        cell.addEventListener("click", () => { close(); sw.run(); });
        return cell;
      }));
      const row = h("div", { class: "pm-item" + (it.enabled === false ? " off" : "") },
        h("span", { class: "pm-label" }, (it.checked ? "✓ " : "") + it.label),
        it.hint ? h("span", { class: "pm-hint" }, it.hint) : null);
      if (it.enabled !== false) row.addEventListener("click", () => { close(); it.run(); });
      return row;
    };

    replace(el, ...items.map(renderOrdinary));
    el.style.maxHeight = Math.max(80, host.clientHeight - 8) + "px";
    el.style.maxWidth = Math.max(120, host.clientWidth - 8) + "px";
    el.style.left = Math.max(4, Math.min(opts.left ?? 30, host.clientWidth - 170 - 4)) + "px";
    setShown(el, true);
    opener = opts.from ?? null;
    // kept inside the host by its real width (menus with shortcut hints are wider than 170)
    el.style.left = Math.max(4, Math.min(opts.left ?? 30, host.clientWidth - el.offsetWidth - 4)) + "px";
    const hgt = el.offsetHeight;
    const top = opts.upward ? y - hgt : y;
    el.style.top = Math.max(4, Math.min(top, host.clientHeight - hgt - 4)) + "px";
  }

  listen(document, "mousedown", e => { if (isShown(el) && !el.contains(e.target as Node)) close(); });
  listen(document, "keydown", e => { if ((e as KeyboardEvent).key === "Escape") close(); });
  return { open, close, isOpen: () => isShown(el) };
}
