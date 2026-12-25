// A phrase's rhythm on one comfortable note, and then the phrase again.

import { OPEN_MIDI } from "../../core/scales";
import { mod, pitchClassToName } from "../../musicTheory";
import { windowAt, type Window } from "../fingering";
import { nice } from "../harmony";
import { isolateRhythm } from "../rhythm";
import type { Card } from "./card";

/** Decode only the explicit rhythm route; ordinary melody launches keep the normal deck. */
export function rhythmSourceId(id: string | undefined): string | undefined {
  const prefix = id?.startsWith("rhythm-context:") ? "rhythm-context:" : id?.startsWith("rhythm:") ? "rhythm:" : null;
  return prefix ? id!.slice(prefix.length) || undefined : undefined;
}

/** A selected phrase's rhythm first, then the same attacks on the original pitches with the band. */
export function rhythmStudy(source: Card, w: Window = windowAt(source.p)): [Card, Card] | [] {
  if (source.family !== "melody" || source.view !== "score" || source.rhythmPitch !== undefined || source.last < source.first) return [];
  const natural = new Set([0, 2, 4, 5, 7, 9, 11]);
  const comfortable = [2, 3].flatMap((string) => Array.from({ length: 4 }, (_, fret) => ({ string, fret: w.p + fret, midi: OPEN_MIDI[string] + w.p + fret })))
    .filter((note) => natural.has(mod(note.midi)))
    .sort((a, b) => Math.abs(a.midi - 60) - Math.abs(b.midi - 60) || a.fret - b.fret)[0];
  if (!comfortable) return [];
  const isolatedId = `rhythm:${source.id}`;
  const contextId = `rhythm-context:${source.id}`;
  const midi = comfortable.midi;
  const name = `${nice(pitchClassToName(midi))}${Math.floor(midi / 12) - 1}`;
  const isolated: Card = {
    ...source,
    id: isolatedId,
    title: `${source.where} · rhythm on ${name}`,
    detail: `The phrase's attacks, rests and ties on ${name}. Pick again only at each new note.`,
    why: "One note leaves the picking hand and the space between attacks in focus; the original pitches follow.",
    tl: isolateRhythm(source.tl, midi),
    rhythmPitch: midi,
    followedBy: contextId,
    needs: undefined,
    step: undefined,
    run: false,
    memory: false,
    pace: false,
    listen: true,
    click: true,
    exact: true,
    steps: source.tl.targets.map((target) => ({ ...comfortable, pc: mod(midi), startBeat: target.t - source.tl.slots[source.from].start, durationBeats: target.dur })),
    context: source.tl.targets.map(() => null),
    voicings: [],
  };
  const context: Card = {
    ...source,
    id: contextId,
    title: `${source.where} · original pitches`,
    detail: "The same rhythm, now with the phrase's original pitches and accompaniment.",
    why: "The isolated picking pattern returns to the tune immediately.",
    needs: isolatedId,
    followedBy: undefined,
    run: false,
    memory: false,
    listen: false,
    click: true,
  };
  return [isolated, context];
}
