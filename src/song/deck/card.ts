// An exercise card and the deck it belongs to.

import type { PatternStep } from "../../core/contract";
import type { Step } from "../../tunes/learn";
import type { Timeline } from "../../tunes/order";
import type { Window } from "../fingering";
import type { Prompt } from "../fretboard";
import type { Chord, Harmony, Scale } from "../harmony";
import type { ScaleDrill } from "../lines";
import type { TechniqueKind } from "../technique";
import type { Voicing } from "../voicings";

export type Family = "scales" | "technique" | "harmony" | "melody" | "chords" | "reading" | "ear" | "fretboard";
export type Kind = ScaleDrill | TechniqueKind | "arps" | "guides" | "chain" | "voicings" | "comping" | "improv" | "melody" | "known" | "varied" | "line" | "echo" | "onstring" | "shape3" | "tones";
export type Rhythm = "quarters" | "triplets" | "sixteenths";

export interface Context {
  chord: Chord | null;
  scale: Scale;
  next: Chord | null;
  roman: string;
}

export interface Card {
  id: string;
  tuneId: string; // the tune it was made from
  tune: string; // and that tune's title
  p: number; // first fret of the position it is fingered in
  family: Family;
  kind: Kind;
  group: string; // "D minor" · "A section" · "ii–V–I in F major"
  title: string;
  detail: string; // what to do
  why: string;
  where: string; // "bars 2–9"
  bpm: number; // starting tempo
  goalBpm: number;
  pass: number; // share of an in-time pass to get right
  listen: boolean; // hear it once first, while it's new
  pace: boolean; // an at-your-own-pace phase before playing in time
  memory: boolean; // notes hidden until played
  click: boolean; // click in time
  tl: Timeline;
  from: number; // slots, inclusive
  to: number;
  first: number; // targets, inclusive
  last: number;
  view: "fretboard" | "score" | "chords" | "improv" | "prompts";
  steps: (PatternStep | null)[]; // fingering per target
  context: (Context | null)[]; // harmony under each target
  voicings: (Voicing | null)[]; // chord cards: the shape per target
  step?: Step; // melody cards
  rhythm?: Rhythm; // scale runs in another division of the beat
  needs?: string; // the exercise this one builds on: it joins the box once that one is played clean
  after?: string; // a tune's opening (bars 1–4 joined): this side exercise is introduced once that is clean
  once?: boolean; // met once and never reviewed (hearing a new tune through before learning it)
  fresh?: boolean; // its notes are new every visit: read, never heard first, and the neck stays out of it
  secret?: string; // what it turned out to be, shown once it has been played
  spot?: boolean; // a part taken out of a longer exercise to be worked on by itself
  run?: boolean; // a run-through: once, top to bottom, nothing stops and the tempo holds
  prompts?: Prompt[]; // fretboard cards: what is asked for each note (card-relative)
  exact?: boolean; // the octave counts: the answer is one place on the neck
  rhythmPitch?: number; // source notation is shown on this one pitch, retaining its original rhythm
  followedBy?: string; // explicitly selected study continues with this card, outside the daily intro
  insight?: string; // crisp one-line musical or mechanical side-education cue
  base?: string; // scale cards: the exercise this is a shape of (its ID in the default shape)
  shape?: string; // scale cards: the chosen shape ("" the default, "E", "my1", …)
  stage?: 1 | 2 | 3; // curriculum stage: 1 = melody phrases→passages, 2 = anchored harmony/ear/reading, 3 = improv proposals
  anchor?: string; // melody section/passage card ID this card is anchored to
  proposal?: string; // concrete musical improvisation prompt grounded in the section's chords
}

export interface Deck {
  cards: Card[];
  harmony: Harmony;
  window: Window;
  intro: string[]; // card ids in the order they are introduced
}

export const FAMILY_LABEL: Record<Family, string> = { scales: "Scales", technique: "Technique", harmony: "Over the changes", melody: "Melody", chords: "Chords", reading: "Reading", ear: "Ear", fretboard: "Fretboard" };
export const KIND_LABEL: Record<Kind, string> = {
  run: "Scale",
  thirds: "Thirds",
  triads: "Diatonic triads",
  sevenths: "7th arpeggios",
  spider: "Spider",
  skip: "String skip",
  pyramid: "Rhythm pyramid",
  shift: "Position shift",
  enclose: "Enclosures",
  arps: "Arpeggios",
  guides: "Guide tones",
  chain: "Arpeggio chain",
  voicings: "Voicings",
  comping: "Comping",
  improv: "Improvising",
  melody: "Melody",
  known: "A tune you know",
  varied: "The melody, moved",
  line: "A line to read",
  echo: "An echo",
  onstring: "Notes on a string",
  shape3: "Thirds by shape",
  tones: "Chord tones",
};
