// The deck of one tune: every maker's cards, and the order they are introduced in.

import type { LeadSheet } from "../../tunes/musicxml";
import type { Timeline } from "../../tunes/order";
import type { Card, Deck } from "./card";
import { changesCards } from "./changesCards";
import { earCards } from "./earCards";
import { materialOf, type DeckOptions } from "./material";
import { melodyCards, passageCard } from "./melodyCards";
import { neckCards } from "./neckCards";
import { readingCards } from "./readingCards";
import { rhythmStudy } from "./rhythmStudy";
import { scaleCards } from "./scaleCards";
import { techniqueCards } from "./techniqueCards";

/** `round` and `seen` only matter to the exercises whose notes are new every time. */
export function buildDeck(sheet: LeadSheet, tl: Timeline, opts: DeckOptions = {}): Deck {
  const m = materialOf(sheet, tl, opts);
  // the melody first: what belongs to a section hangs from that section's melody card
  const melody = melodyCards(m);
  // a scale card, two melody cards, a harmony card, something to read, round and round
  const cards = takeTurns([scaleCards(m), melody, melody, changesCards(m, melody), readingCards(m, melody), earCards(m, melody), neckCards(m), techniqueCards(m)]);
  const intro = cards.filter((card) => !card.once).map((card) => card.id);

  // A new tune is the tune first: its opening (bars 1–4 joined, else its first section) before
  // any scale, line, reading or ear exercise of it is introduced.
  const opening = (["join", "section", "tune"] as const).map((kind) => melody.find((c) => c.step?.kind === kind)).find(Boolean);
  if (opening) for (const card of cards) if (card.family !== "melody") card.after = opening.id;

  // asked for by name, so not something a session introduces
  const passage = passageCard(m, melody);
  if (passage) cards.push(passage);
  const source = opts.rhythmFrom ? cards.find((card) => card.id === opts.rhythmFrom) : undefined;
  for (const study of source ? rhythmStudy(source, m.window) : []) {
    cards.push(study);
    if (!study.once) intro.push(study.id);
  }
  return { cards, harmony: m.harmony, window: m.window, intro };
}

/** One card from each stream in turn, each card once; a stream given twice gets two turns. */
function takeTurns(streams: Card[][]): Card[] {
  const queues = new Map(streams.map((stream) => [stream, [...stream]]));
  const out = new Map<string, Card>();
  while ([...queues.values()].some((queue) => queue.length))
    for (const stream of streams) {
      const queue = queues.get(stream)!;
      while (queue.length && out.has(queue[0].id)) queue.shift();
      const card = queue.shift();
      if (card) out.set(card.id, card);
    }
  return [...out.values()];
}
