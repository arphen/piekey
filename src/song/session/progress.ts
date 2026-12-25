// What a session leaves in the box, kept the moment it is earned.

import type { BarBook } from "../bars";
import type { Card } from "../deck";
import { restoreCard, saveStores, today, type CardState, type LoopMode, type Settings, type Store } from "../leitner";
import type { SessionCore } from "./core";

export function keepStore(core: SessionCore, n: Store): void {
  const { setStore } = core.set;
  core.store = n;
  saveStores(core.now.tuneIds, n);
  setStore(n);
}

export function updateSettings(core: SessionCore, patch: Partial<Settings>): void {
  const n = { ...core.store, settings: { ...core.store.settings, ...patch } };
  keepStore(core, n);
}

/** What the tune is called and its key, kept with its box for views across tunes. */
export function setMeta(core: SessionCore, meta: { title: string; key: string }): void {
  const cur = core.store.meta;
  if (cur?.title === meta.title && cur.key === meta.key) return;
  const n = { ...core.store, meta };
  keepStore(core, n);
}

export function setLoopMode(core: SessionCore, loop: LoopMode): void {
  updateSettings(core, { loop });
}

/** Persist bar-by-bar mastery immediately so reloading or navigating away never drops heard bars. */
export function persistBars(core: SessionCore, nextBars: BarBook): void {
  if (core.now.selfGuided) return;
  if (nextBars === (core.store.bars ?? {}) || !Object.keys(nextBars).length) return;
  const n: Store = { ...core.store, bars: nextBars };
  keepStore(core, n);
}

/**
 * Checkpoint a newly proven clean tempo into the card store mid-visit without incrementing box,
 * seen/clean counts, or appending a duplicate history row yet (sync-safe: merge.ts takes max
 * bestCleanBpm and keeps box/seen unchanged until conclude/commitBanked records the visit once).
 */
export function checkpointCleanBpm(core: SessionCore, c: Card, cleanBpm: number): void {
  if (core.now.selfGuided || !Number.isFinite(cleanBpm) || cleanBpm <= 0) return;
  const before = core.store;
  const cur = before.cards[c.id];
  const pre = core.cardPreVisit;
  const farBelow = pre !== undefined && pre.box >= 2 && c.goalBpm - cleanBpm >= 20;
  const step = farBelow ? 6 : 4;
  const nextCardBpm = Math.max(cur?.bpm ?? c.bpm, Math.min(c.goalBpm, cleanBpm + step));
  const nextBest = Math.max(cur?.bestCleanBpm ?? 0, cleanBpm);
  if (cur && cur.bestCleanBpm === nextBest && cur.bpm === nextCardBpm) return;
  const day = today();
  const nextCard: CardState = cur
    ? { ...cur, bpm: nextCardBpm, bestCleanBpm: nextBest }
    : { box: 1, due: day, bpm: nextCardBpm, bestCleanBpm: nextBest, seen: 0, clean: 0, last: "clean" };
  const n: Store = {
    ...before,
    cards: { ...before.cards, [c.id]: nextCard },
    ...(core.barBook !== (before.bars ?? {}) && Object.keys(core.barBook).length ? { bars: core.barBook } : {}),
  };
  keepStore(core, n);
}

/** Return an excluded exercise back to active scheduling. */
export function restoreExcluded(core: SessionCore, id: string): void {
  const before = core.store;
  const prev = before.cards[id];
  if (!prev?.excluded) return;
  const n: Store = { ...before, cards: { ...before.cards, [id]: restoreCard(prev, today()) } };
  keepStore(core, n);
}
