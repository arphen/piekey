// The neck itself: notes on each string (low ones first), thirds by shape, the chords' 3rds and 7ths.
// Answered by playing, new prompts every visit, fast once known (the session times them).

import type { PatternStep } from "../../core/contract";
import { OPEN_MIDI } from "../../core/scales";
import { mod } from "../../musicTheory";
import { fingerLine, MAX_FRET } from "../fingering";
import { STRING_NAMES, stringPrompts, thirdPrompts, tonePrompts, type Prompt } from "../fretboard";
import { spellIn } from "../harmony";
import type { LineNote } from "../lines";
import { onItsOwn, stepsFor } from "./backing";
import type { Card, Context } from "./card";
import type { Material } from "./material";

function neckCard(m: Material, prompts: Prompt[], text: Pick<Card, "id" | "kind" | "title" | "detail" | "why" | "needs" | "exact">, steps?: PatternStep[]): Card | null {
  if (prompts.length < 4) return null;
  const notes: LineNote[] = prompts.map((prompt, k) => ({ midi: prompt.midi, t: k, dur: 1 }));
  const context: Context = { chord: null, scale: m.homeScale, next: null, roman: "" };
  return {
    ...m.base,
    ...text,
    family: "fretboard",
    group: "Fretboard",
    where: m.where,
    fresh: true,
    pace: true,
    pass: 0.8,
    bpm: 60,
    goalBpm: 60,
    view: "prompts",
    ...onItsOwn(notes),
    steps: steps ?? stepsFor(notes, m.window, 0),
    context: notes.map(() => context),
    prompts,
  };
}

export function neckCards(m: Material): Card[] {
  const { tl, opts, homeScale, window, rand } = m;
  const name = (midi: number) => spellIn(homeScale, midi);
  const out: Card[] = [];
  // the notes this tune's melody plays, and the frets the player is slow to find, come up more
  const melodyUse = new Map<number, number>();
  for (const { midi } of tl.targets) melodyUse.set(midi, (melodyUse.get(midi) ?? 0) + 1);
  for (const string of [5, 4, 3, 2, 1, 0]) {
    const id = `fb:string:${string}`;
    const open = OPEN_MIDI[string];
    const slow = new Set((opts.slowFrets?.[string] ?? []).slice(0, 3));
    const weight = (midi: number) => 1 + Math.min(3, melodyUse.get(midi) ?? 0) + (slow.has(midi - open) ? 2 : 0);
    const prompts = stringPrompts(homeScale.pcs, string, MAX_FRET, name, rand(id), undefined, weight);
    const steps = prompts.map(({ midi }, k) => ({ string, fret: midi - open, pc: mod(midi), midi, startBeat: k, durationBeats: 1 }));
    const card = neckCard(m, prompts, {
      id,
      kind: "onstring",
      title: `Notes on the ${STRING_NAMES[string]} string`,
      detail: "Each note where it lives on this string, as soon as you find it.",
      why: "Knowing where every note is turns shapes into choices.",
      needs: out[out.length - 1]?.id,
      // the string is given, so the note counts in any octave: fret 1 or 13, and a low string's
      // octave the detector may hear on an acoustic, are the same answer
      exact: false,
    }, steps);
    if (card) out.push(card);
  }
  const placeIn = (midi: number) => fingerLine([midi], window)[0] ?? null;
  const thirds = neckCard(m, thirdPrompts(homeScale.pcs, window.low, window.high, placeIn, name, rand("fb:thirds")), {
    id: "fb:thirds",
    kind: "shape3",
    title: "Thirds by shape",
    detail: "From the note shown, the scale's 3rd above it, in the position.",
    why: "Every arpeggio and every chord is stacked thirds: their shapes, everywhere in the position.",
    needs: "fb:string:4",
    exact: true,
  });
  const tones = neckCard(m, tonePrompts(m.spans.map((x) => x.chord), window.low + 7, rand("fb:tones")), {
    id: "fb:tones",
    kind: "tones",
    title: "3rds and 7ths of the changes",
    detail: "The 3rd or the 7th of each chord, any octave.",
    why: "The guide tones on their own: the notes that say which chord it is.",
    needs: "fb:thirds",
    exact: false,
  });
  return [...out, ...[thirds, tones].filter((card): card is Card => card !== null)];
}
