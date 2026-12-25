// Reading: notes nobody could have practised. The tune's own material first (per section, a new line over its
// chords and its melody with notes moved), then a tune everybody knows or a classical motif from the library,
// in this tune's key.

import { fitWindow } from "../fingering";
import { makeScale, relativeKey } from "../harmony";
import type { LineNote } from "../lines";
import { seeded } from "../rand";
import { freshLine, knownLine, pickKnown, vary } from "../reading";
import { densityStartBpm } from "../technique";
import { onItsOwn, stepsFor, toTargets } from "./backing";
import type { Card, Context } from "./card";
import { barsLabel, contextOf, melodyIn, spanAt, spansIn, timeOf, type Chunk, type Material } from "./material";
import { anchorFor } from "./melodyCards";

const READ_BARS = 4; // a reading exercise is this long: enough to need the eyes, short enough to finish
const MAX_READ_SECTIONS = 4;

const READING = { family: "reading" as const, stage: 2 as const, fresh: true, pass: 0.8, group: "Reading" };

export function readingCards(m: Material, melody: readonly Card[]): Card[] {
  const known = knownCard(m, 1, 4);
  return [
    ...m.chunks.slice(0, MAX_READ_SECTIONS).flatMap((chunk) => sectionReading(m, chunk, anchorFor(melody, chunk)?.id)),
    known,
    known && knownCard(m, 2, 9),
  ].filter((card): card is Card => card !== null);
}

/** `n` 1 is its beginning, 2 all of it. */
function knownCard(m: Material, n: number, bars: number): Card | null {
  const { sheet, home, window, seen } = m;
  const id = `read:known:${n}`;
  const tune = pickKnown(seeded(`${sheet.id}:known:${n}`), seen(id));
  // in the tune's own signature: its key, or the relative one preserving flat/sharp spelling
  const key = relativeKey(home, tune.minor);
  const notes = knownLine(tune, key.tonic, window, bars);
  if (!notes.length) return null;
  const context: Context = { chord: null, scale: makeScale(key.tonic, tune.minor ? "naturalMinor" : "major", key.tonicName), next: null, roman: "" };
  return {
    ...m.base,
    ...READING,
    id,
    kind: "known",
    needs: n > 1 ? `read:known:${n - 1}` : undefined,
    title: n > 1 ? "A tune you know · all of it" : "A tune you know",
    detail: "Its name is not on the page.",
    why: "Read it, and the ear says what it is. Another one every time.",
    where: m.where,
    bpm: 72,
    goalBpm: 108,
    click: true,
    secret: tune.title,
    ...onItsOwn(notes),
    steps: stepsFor(notes, window, 0),
    context: notes.map(() => context),
  };
}

/** New notes in a section's place, on the tune's own timeline. */
function overTune(m: Material, notes: LineNote[], from: number, to: number, text: Pick<Card, "id" | "kind" | "title" | "detail" | "why" | "bpm" | "goalBpm" | "anchor">): Card | null {
  if (notes.length < 4) return null;
  const { sheet, tl, band, spans, homeScale } = m;
  const fit = fitWindow(notes.map((n) => n.midi), m.window.p);
  return {
    ...m.base,
    ...READING,
    ...text,
    p: fit.p,
    where: barsLabel(sheet, tl, from, to),
    tl: { slots: tl.slots, targets: toTargets(tl, notes), ...band, total: tl.total },
    from,
    to,
    first: 0,
    last: notes.length - 1,
    steps: stepsFor(notes, fit, tl.slots[from].start),
    context: notes.map((n) => {
      const span = spanAt(spans, n.t);
      return span ? contextOf(span) : { chord: null, scale: homeScale, next: null, roman: "" };
    }),
  };
}

function sectionReading(m: Material, chunk: Chunk, anchorId: string | undefined): (Card | null)[] {
  const { tl, tempo, harmony, window, homeScale } = m;
  const { from } = chunk;
  const to = Math.min(chunk.to, from + READ_BARS - 1);
  const [start, end] = timeOf(tl, from, to);
  const spans = spansIn(harmony.events, start, end);
  const anchor = anchorId ? { anchor: anchorId } : {};

  const lineId = `read:line:${chunk.key}`;
  const level = Math.min(4, Math.floor(m.seen(lineId) / 2));
  const fresh = spans.length ? freshLine(spans, window, m.rand(lineId), level) : [];
  const goalBpm = Math.max(84, Math.min(tempo, 108));
  const line = overTune(m, fresh, from, to, {
    id: lineId,
    kind: "line",
    title: `${chunk.label} · a line to read`,
    detail: level >= 3 ? "A syncopated line over these chords — new every visit." : "A line over these chords that was not there before.",
    why: level >= 4 ? "Chromatic approaches into chord tones; let the eyes read ahead by two beats." : level >= 3 ? "Syncopations and wider skips over the changes — keep the picking hand swinging." : "Nobody has heard it, so it can only be read: chord tones on the beats, the scale between them.",
    bpm: densityStartBpm(fresh, goalBpm),
    goalBpm,
    ...anchor,
  });

  const melody = melodyIn(tl, start, end).map((x) => ({ ...x, dur: Math.min(x.dur, end - x.t) }));
  const variedId = `read:var:${chunk.key}`;
  const scaleAt = (i: number) => spanAt(m.spans, melody[i].t)?.scale ?? homeScale;
  const pitches = melody.map((n) => n.midi);
  const moved = melody.length >= 4 ? vary(melody, scaleAt, m.rand(variedId), Math.min(...pitches) - 2, Math.max(...pitches) + 2).notes : [];
  const varied = overTune(m, moved, from, to, {
    id: variedId,
    kind: "varied",
    title: `${chunk.label} · with notes moved`,
    detail: "The melody, but some of its notes are not where they were.",
    why: "The fingers know the tune. Only the eyes can find what moved.",
    bpm: densityStartBpm(moved, tempo),
    goalBpm: tempo,
    ...anchor,
  });
  return [line, varied];
}
