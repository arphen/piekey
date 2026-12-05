import type { NoteResult } from "../core/contract";
import type { Card } from "./deck";
import type { Spot } from "./spot";
import { spotOf } from "./spot";

// A bar-by-bar picture of what the player understands, for every bar of every song: how reliably
// the notes land, how reliably the timing holds (once timing can be trusted) and the fastest tempo
// the bar has held up at. It persists across visits (in the tune's own box, `bars`) and decides
// which bar to split out of a unit, where a passage's real ceiling is (its weakest bar), and what
// the next visit checks first (docs/SESSION_CONTENT_PLAN.md §4.4).

export interface BarMastery {
  land: number; // 0..1, recent share of the bar's notes that landed (weighted towards the latest)
  time?: number; // 0..1, recent share of its timed notes that sat within tolerance, when timing is trusted
  held: number; // fastest tempo the bar held up at in time (0: not yet)
  n: number; // passes and takes it has been heard in
  day: string; // last heard
}

/** A tune's bars by index (`slot.bar`); in a session mixing tunes the others' carry their tune in front. */
export type BarBook = Record<string, BarMastery>;

export const WEAK_LAND = 0.7; // a bar whose notes land less often than this is weak
export const HOLD_SHARE = 0.9; // a bar holds up at a tempo when this much of it lands, in time
const WEIGHT = 0.3; // weight of the latest pass in the running picture

export const barKey = (bar: number, tune?: string) => (tune ? `${tune}::${bar}` : String(bar));

/** Notes landed per bar over the card's range (own-pace takes and passes in time alike). */
export function barsHeard(card: Pick<Card, "first" | "last" | "tl">, results: readonly NoteResult[], offsetsOk?: readonly (boolean | null)[]): { bar: number; share: number; notes: number; time: number | null }[] {
  const by = new Map<number, { notes: number; hit: number; timed: number; ok: number }>();
  for (let i = card.first; i <= card.last; i++) {
    const r = results[i];
    if (r === null || r === undefined) continue;
    const bar = card.tl.targets[i].bar;
    const t = by.get(bar) ?? { notes: 0, hit: 0, timed: 0, ok: 0 };
    t.notes++;
    if (r === "hit") t.hit++;
    const ok = offsetsOk?.[i];
    if (ok !== null && ok !== undefined) {
      t.timed++;
      if (ok) t.ok++;
    }
    by.set(bar, t);
  }
  return [...by].sort((a, b) => a[0] - b[0]).map(([bar, t]) => ({ bar, share: t.hit / t.notes, notes: t.notes, time: t.timed >= 2 ? t.ok / t.timed : null }));
}

/** The picture after one pass or take: `bpm` only for a pass in time whose timing held. */
export function updateBars(book: BarBook, heard: ReturnType<typeof barsHeard>, opts: { bpm: number | null; day: string; tune?: string }): BarBook {
  if (!heard.length) return book;
  const next = { ...book };
  for (const h of heard) {
    const key = barKey(h.bar, opts.tune);
    const prev = next[key];
    const land = prev ? prev.land * (1 - WEIGHT) + h.share * WEIGHT : h.share;
    const time = h.time === null ? prev?.time : prev?.time === undefined ? h.time : prev.time * (1 - WEIGHT) + h.time * WEIGHT;
    const held = opts.bpm !== null && h.share >= HOLD_SHARE ? Math.max(prev?.held ?? 0, Math.round(opts.bpm)) : prev?.held ?? 0;
    next[key] = { land: Math.round(land * 1000) / 1000, ...(time !== undefined ? { time: Math.round(time * 1000) / 1000 } : {}), held, n: (prev?.n ?? 0) + 1, day: opts.day };
  }
  return next;
}

const barsOf = (card: Pick<Card, "from" | "to" | "tl">) => [...new Set(card.tl.slots.slice(card.from, card.to + 1).map((s) => s.bar))];

/** A passage's real ceiling: its weakest bar's held tempo, once every bar of it has held at one. */
export function passageCeiling(book: BarBook | undefined, card: Pick<Card, "from" | "to" | "tl">, tune?: string): number | null {
  if (!book) return null;
  const held = barsOf(card).map((bar) => book[barKey(bar, tune)]?.held ?? 0);
  return held.length && held.every((h) => h > 0) ? Math.min(...held) : null;
}

/** Bars of the card the picture says are weak, weakest first. */
export function weakBars(book: BarBook | undefined, card: Pick<Card, "from" | "to" | "tl">, tune?: string): number[] {
  if (!book) return [];
  return barsOf(card)
    .flatMap((bar) => {
      const m = book[barKey(bar, tune)];
      return m && m.land < WEAK_LAND ? [{ bar, land: m.land }] : [];
    })
    .sort((a, b) => a.land - b.land)
    .map((x) => x.bar);
}

export function isValidBarBook(value: unknown): value is BarBook {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  const share = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1;
  return entries.length <= 4096 && entries.every(([key, m]) => key.length > 0 && key.length <= 600 && !!m && typeof m === "object" && !Array.isArray(m)
    && share((m as BarMastery).land) && ((m as BarMastery).time === undefined || share((m as BarMastery).time))
    && typeof (m as BarMastery).held === "number" && Number.isFinite((m as BarMastery).held) && (m as BarMastery).held >= 0
    && Number.isSafeInteger((m as BarMastery).n) && (m as BarMastery).n >= 0 && typeof (m as BarMastery).day === "string" && (m as BarMastery).day.length <= 40);
}

export interface Breakdown {
  /** One scored pass in time of the whole unit: the bar to take out alone, once it keeps failing. */
  pass(results: readonly NoteResult[]): Spot | null;
  /** The first pass of a visit: a bar the picture said was weak and that is still weak, at once. */
  check(results: readonly NoteResult[], weak: readonly number[]): Spot | null;
}

const FAIL_SHARE = 0.6; // a bar failing in a pass
const OTHERS_HOLD = 0.8; // ... while the rest of the unit holds
const FAILS = 2; // passes in a row
const MAX_BREAKDOWNS = 2; // per visit
const MAX_UNIT_BARS = 4; // a short unit: longer passages offer a drill instead

/**
 * Breaking down a short unit: when one bar keeps failing while the rest holds, that bar is taken
 * alone (with the band, lower, the same gap rule), then rejoined just under where the unit was.
 */
export function createBreakdown(card: Card): Breakdown {
  const slots = card.to - card.from + 1;
  const short = card.view === "score" && !card.run && slots >= 2 && slots <= MAX_UNIT_BARS;
  const fails = new Map<number, number>();
  let taken = 0;
  const perSlot = (results: readonly NoteResult[]) => {
    const by = new Map<number, { n: number; hit: number }>();
    for (let i = card.first; i <= card.last; i++) {
      if (results[i] === null || results[i] === undefined) continue;
      const slot = card.tl.targets[i].slot;
      const t = by.get(slot) ?? { n: 0, hit: 0 };
      t.n++;
      if (results[i] === "hit") t.hit++;
      by.set(slot, t);
    }
    return by;
  };
  const take = (slot: number): Spot | null => {
    taken++;
    fails.clear();
    return spotOf(card, slot, slot);
  };
  return {
    pass(results) {
      if (!short || taken >= MAX_BREAKDOWNS) return null;
      const by = perSlot(results);
      let worst = -1;
      for (const [slot, t] of by) {
        const share = t.hit / t.n;
        const othersHold = [...by].every(([other, o]) => other === slot || o.hit / o.n >= OTHERS_HOLD);
        const failing = share < FAIL_SHARE && othersHold;
        fails.set(slot, failing ? (fails.get(slot) ?? 0) + 1 : 0);
        if (failing && fails.get(slot)! >= FAILS && (worst < 0 || share < by.get(worst)!.hit / by.get(worst)!.n)) worst = slot;
      }
      return worst >= 0 ? take(worst) : null;
    },
    check(results, weak) {
      if (!short || taken >= MAX_BREAKDOWNS || !weak.length) return null;
      const by = perSlot(results);
      for (const bar of weak) {
        const slot = [...by.keys()].find((s) => card.tl.slots[s].bar === bar);
        if (slot === undefined) continue;
        const t = by.get(slot)!;
        if (t.hit / t.n < WEAK_LAND) return take(slot);
      }
      return null;
    },
  };
}
