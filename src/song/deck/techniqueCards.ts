// Holistic mechanics & technique: spiders, rhythm pyramid, string skipping, shifting, enclosures.
// The curriculum is the switch: only selected foundations are built (all of them when no selection is given, as
// in a focused technique mode). Shared globally across all tunes in `guitar-skills` via `tech:*` IDs. Each one
// lives in the key it hangs from on Home's tree, not in this tune's key: whichever deck builds it, it is the
// same music, and rotating it into a session takes the player through keys their tunes rarely visit, in that
// key's position, with the arpeggio drills walking its I–IV–V–I.

import { chooseWindow, MAX_FRET, type Window } from "../fingering";
import type { Chord, Scale } from "../harmony";
import type { Span } from "../lines";
import { cadenceChords, cadenceRomans, enclosureLine, foundationKey, pyramidLine, selectedTracks, shiftLine, skipLine, spiderLine, techniqueSteps, type SpiderPattern, type TechniqueNote } from "../technique";
import { bandOver, onItsOwn } from "./backing";
import type { Card, Context } from "./card";
import type { Material } from "./material";

export function techniqueCards(m: Material): Card[] {
  return selectedTracks(m.opts.foundations).flatMap((track) => trackCard(m, track) ?? []);
}

type Track = ReturnType<typeof selectedTracks>[number];

interface Drill {
  notes: TechniqueNote[];
  /** How long each chord of the cadence sounds; 0 holds the tonic throughout. */
  beatsPerChord: number;
}

function drillOf(track: Track, scale: Scale, window: Window, position: number, cadence: Chord[]): Drill {
  switch (track.kind) {
    case "spider": return { notes: spiderLine(track.id.split(":")[2] as SpiderPattern, position), beatsPerChord: 0 };
    case "skip": return { notes: skipLine(track.id.endsWith(":octave") ? "octave" : "adjacent", scale, window), beatsPerChord: 0 };
    case "pyramid": return { notes: pyramidLine(scale, window, cadence), beatsPerChord: 4 };
    case "shift": return { notes: shiftLine(scale, window), beatsPerChord: 0 };
    case "enclose": return { notes: enclosureLine(scale, cadence[0], window, cadence), beatsPerChord: 2 };
  }
}

function trackCard(m: Material, track: Track): Card | null {
  const { scale, tonic, minor } = foundationKey(track);
  const window = chooseWindow(tonic);
  const position = Math.max(1, Math.min(MAX_FRET - 3, window.p));
  const cadence = cadenceChords(scale, minor);
  const romans = cadenceRomans(minor);
  const { notes, beatsPerChord } = drillOf(track, scale, window, position, cadence);
  if (!notes.length) return null;
  const harmonic = track.kind !== "spider"; // chromatic drill: keep backing clean (click + pulse only)
  const last = cadence.length - 1;
  const spansFor = (beats: number): Span[] => (beatsPerChord
    ? cadence.map((chord, i) => ({ chord, t: i * beatsPerChord, dur: i === last ? beats - i * beatsPerChord : beatsPerChord }))
    : [{ chord: cadence[0], t: 0, dur: beats }]);
  const contextAt = (t: number): Context => {
    const i = beatsPerChord ? Math.min(last, Math.floor(t / beatsPerChord + 1e-6)) : 0;
    return { chord: harmonic ? cadence[i] : null, scale, next: harmonic && beatsPerChord ? cadence[i + 1] ?? null : null, roman: romans[i] };
  };
  const shifting = track.kind === "shift";
  const lowFret = shifting ? Math.max(1, Math.min(MAX_FRET - 5, window.p)) : position;
  const highFret = shifting ? Math.min(MAX_FRET, lowFret + 5) : position + 3;
  const { id, kind, needs, title, detail, why, insight, bpm, goalBpm } = track;
  return {
    ...m.base,
    id, kind, needs, title, detail, why, insight, bpm, goalBpm,
    p: position,
    family: "technique",
    group: "Foundations",
    where: `${scale.name} · frets ${lowFret}–${highFret}`,
    pass: 0.85,
    click: true,
    ...onItsOwn(notes, harmonic ? (beats) => bandOver(spansFor(beats)) : undefined),
    steps: techniqueSteps(notes, window),
    context: notes.map((n) => contextAt(n.t)),
  };
}
