// What a session is made of, for the rooms that show it.

import { type Result, type AttemptConditions } from "../leitner";

export type Phase = "intro" | "listen" | "pace" | "time" | "result";

export type MemoryStage = "page" | "landmarks" | "hidden";

export interface PassEntry {
  share: number;
  settle?: boolean; // orientation: did not penalize or skew profile
  clean?: boolean;
  push?: boolean; // played during a push above tempo: counts for nothing
  reason?: "clean" | "settle" | "timing" | "notes" | "push";
  bpm?: number;
}

/** What the contextual key does right now, if anything. */
export type ActKind = "stay";

export interface Outcome {
  id: string;
  at: number; // position in the session queue
  result: Result;
  from: number; // box before
  to: number;
  bpm: number;
  share: number | null; // notes landed, 0..1
  secs: number; // spent on it, playing
  also: { id: string; from: number; to: number }[]; // relatives it carried up a box
  spots: number; // parts of it that were taken out and worked on
  secret?: string; // what a tune without a name turned out to be
  bars?: { bar: number; share: number }[]; // a run-through, bar by bar
  recordingId?: string;
  conditions?: AttemptConditions;
  priorBest?: number | null; // demonstrated clean peak BPM before this visit
  startBpm?: number; // BPM this visit started at
  newBest?: boolean; // true when this visit beat priorBest (or set the first clean peak)
  unlocked?: string[]; // titles of exercises newly unlocked by reaching Box 2 (or accepting a blocker)
  excluded?: boolean; // true when the player accepted and excluded this piece from future sessions
}

export interface SessionOptions {
  suspended?: boolean; // a modal owns the shared input; do not wake or advance the session beneath it
  gap?: ReadonlySet<string>; // scale exercises to play in time with gaps in the band whatever their box (a focus on time)
  arrangementFingerprint?: string;
  arrangementFingerprints?: ReadonlyMap<string, string>;
  tempoBounds?: { minBpm: number; targetBpm: number };
  /** Start directly in a running session with this queue on mount (no Ready screen flash). */
  initialQueue?: readonly string[];
}
