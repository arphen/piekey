import { getStoredItem, setStoredItem } from "../storage";
import type { Card, Deck } from "./deck";
import { glue, isShared, localId } from "./ids";

// What the last session did not reach comes first in the next one. A session stopped early (by
// the player, or by "finish after this pass") leaves its unplayed exercises here; the next plan
// puts them first and the queue is cleared once that session begins. It is portable practice
// state: it travels with the sync journal and the backup (see sync/model.ts).
//
// Exercises are named absolutely, so a session led by another tune still finds them: a tune's
// exercise as "<tune>::<id in that tune>", a scale, foundation or recorded exercise by its own id.

export const CARRY_KEY = "guitar-carry-v1";
export const MAX_ITEMS = 64;

export interface Carry {
  v: 1;
  day: string; // the session it was left by
  items: string[]; // absolute exercise ids, in the order they were planned
}

export function validCarry(value: unknown): value is Carry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Partial<Carry>;
  return v.v === 1 && typeof v.day === "string" && v.day.length <= 40 && Array.isArray(v.items) && v.items.length <= MAX_ITEMS
    && v.items.every((id) => typeof id === "string" && id.length > 0 && id.length <= 1024);
}

export function loadCarry(): Carry | null {
  try {
    const raw = getStoredItem(CARRY_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return validCarry(value) && value.items.length ? value : null;
  } catch {
    return null;
  }
}

export function saveCarry(items: readonly string[], day: string): void {
  const unique = [...new Set(items)].slice(0, MAX_ITEMS);
  const current = loadCarry();
  if (!unique.length && !current) return;
  if (current && current.day === day && current.items.join("\u0000") === unique.join("\u0000")) return;
  try {
    setStoredItem(CARRY_KEY, JSON.stringify({ v: 1, day, items: unique } satisfies Carry));
  } catch {
    // storage reports its own failure; the next session simply plans without it
  }
}

/** The exercise's name outside any one session. */
export function absoluteId(card: Pick<Card, "id" | "tuneId">): string {
  return isShared(card.id) ? card.id : glue(card.tuneId, localId(card.id));
}

/** The carried exercises this deck has, as its own ids, in the order they were left. */
export function carriedIn(deck: Pick<Deck, "cards">, carry: Carry | null): string[] {
  if (!carry) return [];
  const byAbsolute = new Map(deck.cards.map((card) => [absoluteId(card), card.id]));
  return carry.items.flatMap((id) => {
    const own = byAbsolute.get(id);
    return own ? [own] : [];
  });
}
