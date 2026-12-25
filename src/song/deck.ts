// A tune turned into a deck of exercise cards that together teach it:
//   scales   — each key centre's parent scales in position: run, thirds, diatonic triads and 7ths
//   technique — holistic guitar mechanics: spider permutations, string skipping, rhythm pyramids, shifting, enclosures
//   harmony  — per section (and per cadence): arpeggios, guide-tone line, arpeggio chain
//   chords   — shell voicings through each section and cadence, with the melody playing on top
//   melody   — the learning plan's chunks, joins, sections and memory passes, over the backing
//   reading  — notes that are new every visit, so they can only be read (see reading.ts)
// Every card carries its own timeline (what to play, what the band plays) for the session player.
//
// The makers of each kind of card are in deck/; here is what a deck can be asked, and mixed or narrowed into.

import { spellForContext } from "./harmony";
import { glue } from "./ids";
import type { Card, Deck, Family } from "./deck/card";

export * from "./deck/card";
export { buildDeck } from "./deck/build";
export { rhythmSourceId, rhythmStudy } from "./deck/rhythmStudy";

/** Spelled name of a target's note, in the chord and scale harmony under it. */
export function noteName(card: Card, i: number): string {
  const midi = card.tl.targets[i]?.midi ?? 0;
  return spellForContext(card.context[i], midi);
}

/**
 * One deck out of several tunes', for a session that mixes them. `main` keeps its ids; the others'
 * exercises carry their tune in front (ids.ts). A scale both tunes ask for is one exercise. New
 * exercises are introduced in turn: one from each tune, round and round.
 */
export function mixDecks(main: Deck, others: { tuneId: string; deck: Deck }[]): Deck {
  if (!others.length) return main;
  const have = new Set(main.cards.map((c) => c.id));
  const cards = [...main.cards];
  const lanes: string[][] = [main.intro];
  for (const { tuneId, deck } of others) {
    const lane: string[] = [];
    for (const c of deck.cards) {
      const id = glue(tuneId, c.id);
      lane.push(id);
      if (have.has(id)) continue;
      have.add(id);
      cards.push({ ...c, id, needs: c.needs ? glue(tuneId, c.needs) : undefined, after: c.after ? glue(tuneId, c.after) : undefined, anchor: c.anchor ? glue(tuneId, c.anchor) : undefined, followedBy: c.followedBy ? glue(tuneId, c.followedBy) : undefined });
    }
    const at = new Map(deck.intro.map((id, i) => [glue(tuneId, id), i]));
    // `intro` leaves out cards that are only met when asked for (heard once, one-off passages): so
    // does the mix, as the main tune's lane does.
    lanes.push(lane.filter((id) => at.has(id)).sort((a, b) => at.get(a)! - at.get(b)!));
  }
  const intro: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; lanes.some((l) => i < l.length); i++)
    for (const l of lanes)
      if (i < l.length && !seen.has(l[i])) {
        seen.add(l[i]);
        intro.push(l[i]);
      }
  return { ...main, cards, intro };
}

/** A card by ID; a scale exercise asked for in its default shape is found in whichever shape it is played now. */
export function findCard(cards: readonly Card[], id: string | undefined): Card | undefined {
  if (!id) return undefined;
  return cards.find((c) => c.id === id) ?? cards.find((c) => c.base === id);
}

/** Tutor modes that run a narrowed deck: the families each one works on. */
export type Focus = "all" | "changes" | "scales" | "reading" | "ear" | "technique";
export const FOCUS_FAMILIES: Record<Exclude<Focus, "all">, Family[]> = {
  changes: ["chords", "harmony"],
  scales: ["scales", "fretboard"],
  reading: ["reading"],
  ear: ["ear"],
  technique: ["technique"],
};
export const FOCUS_LABEL: Record<Exclude<Focus, "all">, string> = { changes: "Changes", scales: "Scales", reading: "Reading", ear: "Ear", technique: "Technique" };

/** The whole-tune melody card (or run-through fallback) so a player can jump straight into playing the song. */
export function wholeTuneCard(deck: Deck): Card | undefined {
  return deck.cards.find((c) => c.step?.kind === "tune") ?? deck.cards.find((c) => c.run);
}

/**
 * The same deck narrowed to some families, for a focused session (Changes uses `chords` and
 * `harmony`). Cards whose `needs` card was removed lose that dependency: the focused deck is not a
 * curriculum that can be permanently locked behind material it does not show.
 */
export function familiesOnly(deck: Deck, families: Family[]): Deck {
  const keep = new Set(families);
  const cards = deck.cards.filter((card) => keep.has(card.family));
  const ids = new Set(cards.map((card) => card.id));
  return {
    ...deck,
    cards: cards.map((card) => {
      const lost = { ...(card.needs && !ids.has(card.needs) ? { needs: undefined } : {}), ...(card.after && !ids.has(card.after) ? { after: undefined } : {}) };
      return Object.keys(lost).length ? { ...card, ...lost } : card;
    }),
    intro: deck.intro.filter((id) => ids.has(id)),
  };
}
