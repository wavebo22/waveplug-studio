// AI 拆层 between the two panels: the Studio panel's 「AI 拆层」 card (ui/aiDecompose.ts) owns the
// analysis and the cutting; WaveLayer (ui/decomposeSection.ts) shows the parts above the layer list
// and edits them. Both panels live in one plugin, so this is a plain module: the card publishes
// what it has and what can be done with it, WaveLayer draws it and calls back.

export type CleanChoice = "off" | "box";

export interface DecomposeRow {
  name: string;
  kind: "text" | "object";
  /** 前景 / 背景 (graphics found with 前景主体) */
  layer?: "front" | "back";
  /** the box's colour on the canvas */
  color: string;
  /** ticked: it is cut out */
  on: boolean;
  /** chosen (handles on the canvas) */
  active: boolean;
  /** short notes: 手动, 未分类, 未校准… */
  tags: string[];
}

export interface DecomposeState {
  docId: number;
  docName: string;
  rows: DecomposeRow[];
  /** 抠图 under way: what it is doing (the parts can't be changed meanwhile) */
  cutting: string | null;
  canUndo: boolean;
  canReset: boolean;
  /** 抠图 can start (a workflow, nothing running) */
  canCut: boolean;
  clean: CleanChoice;
  /** a line under the list: what the analysis left out, what the last cut did */
  note: string;
}

export interface DecomposeControl {
  hover(i: number | null): void;
  /** chosen: its handles on the canvas */
  pick(i: number): void;
  /** Photoshop's selection of its box */
  select(i: number): void;
  toggle(i: number): void;
  /** taken out of the list (can be undone) */
  remove(i: number): void;
  undo(): void;
  reset(): void;
  cut(): void;
  stop(): void;
  setClean(c: CleanChoice): void;
  /** 结束编辑: the parts go (the canvas boxes too) */
  close(): void;
}

let state: DecomposeState | null = null, control: DecomposeControl | null = null;
const listeners = new Set<() => void>();

export const decomposeBus = {
  publish(s: DecomposeState | null, c: DecomposeControl | null) {
    state = s; control = s ? c : null;
    listeners.forEach(cb => { try { cb(); } catch { /* a listener's own trouble */ } });
  },
  get: () => ({ state, control }),
  subscribe(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; },
};
