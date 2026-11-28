// 变体位置: every variation of an AI layer keeps its "home" — where it was put when it was made —
// as data. A variation moved on its own (the move tool picked it inside the AI group) has an
// offset from its home; switching variations gives the one shown the same offset, so the picture
// stays where the user put it. Moving the whole AI layer moves every home's variation alike: no shift.

export interface Pt { x: number; y: number }
/** variation layer id → its home (document px, its bounds' top-left) */
export type Homes = Record<string, Pt>;

/**
 * How far to move `to` (about to be shown) so it sits as `from` (shown so far) does, and the homes
 * to keep. A variation without a home yet (made before homes were kept, or on another machine) is
 * taken to have started where the other one did: variations are made in the same place.
 */
export function alignShift(homes: Homes, from: { id: number; at: Pt }, to: { id: number; at: Pt }): { dx: number; dy: number; homes: Homes } {
  let fh = homes[from.id], th = homes[to.id];
  if (!fh && !th) fh = th = { ...to.at };
  else if (!fh) fh = { ...th! };
  else if (!th) th = { ...fh };
  const dx = (from.at.x - fh.x) - (to.at.x - th!.x), dy = (from.at.y - fh.y) - (to.at.y - th!.y);
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) >= 0.5;
  return { dx: ok(dx) ? dx : 0, dy: ok(dy) ? dy : 0, homes: { ...homes, [from.id]: fh, [to.id]: th! } };
}

/** All documents' homes as kept: `doc key → AI layer id → Homes`, the most recently used documents last. */
export type HomesBook = Record<string, Record<string, Homes>>;
export const HOMES_DOCS = 40;

/** `book` with `homes` for that AI layer, the document moved last and the oldest beyond HOMES_DOCS dropped. */
export function keepHomes(book: HomesBook, doc: string, group: number, homes: Homes): HomesBook {
  const { [doc]: mine = {}, ...rest } = book;
  const keys = Object.keys(rest);
  for (const k of keys.slice(0, Math.max(0, keys.length - (HOMES_DOCS - 1)))) delete rest[k];
  return { ...rest, [doc]: { ...mine, [group]: homes } };
}
