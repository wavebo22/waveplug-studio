// A panel menu (popupMenu.ts PopItem rows) as the WavePlug 程序's menu-open rows.

import type { MenuNode } from "./protocol.ts";

export type MenuRow =
  | { label: string; hint?: string; enabled?: boolean; checked?: boolean; run: () => void }
  | { label: string; children: MenuRow[] }
  | { swatches: unknown[] }
  | { heading: string }
  | "-";

/**
 * `items` as the helper's menu rows, and what each picked id runs. The first heading is the menu's
 * title, later ones disabled rows; separators never doubled or at an end. Null with colour squares
 * (only the panel draws them).
 */
export function toMenuNodes(items: MenuRow[]): { title: string; nodes: MenuNode[]; runs: (() => void)[] } | null {
  const runs: (() => void)[] = [];
  let title = "";
  const conv = (xs: MenuRow[], top: boolean): MenuNode[] | null => {
    const out: MenuNode[] = [];
    for (const x of xs) {
      if (x === "-") { if (out.length && !out[out.length - 1].separator) out.push({ separator: true }); continue; }
      if ("swatches" in x) return null;
      if ("heading" in x) { if (top && !title && !out.length) title = x.heading; else out.push({ label: x.heading, enabled: false }); continue; }
      if ("children" in x) { const c = conv(x.children, false); if (!c) return null; out.push({ label: x.label, children: c }); continue; }
      out.push({ id: String(runs.push(x.run) - 1), label: x.label, hint: x.hint, enabled: x.enabled !== false, checked: x.checked });
    }
    while (out.length && out[out.length - 1].separator) out.pop();
    return out;
  };
  const nodes = conv(items, true);
  return nodes ? { title, nodes, runs } : null;
}
