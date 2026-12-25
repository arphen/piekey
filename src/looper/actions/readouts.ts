// Where the loop is right now, asked for on every frame.

import type { LoopPosition } from "../loopClock";
import type { TakeProgress } from "../looperApi";
import type { LooperCore } from "./core";

export const getPhase = (core: LooperCore): LoopPosition => core.engine.getTransportPhase();

/** Live bar/beat/cycle counter for an active recording or multi-cycle overdub pass. */
export function getTakeProgress(core: LooperCore): TakeProgress | null {
  const engine = core.engine;
  const job = core.job;
  if (!job) return null;
  const p = core.now.phase;
  if (p !== "recording" && p !== "overdubbing") return null;
  const sr = engine.sampleRate;
  const spb = 60 / job.bpm;
  const elapsedBeats = Math.max(0, (engine.currentFrame - job.startFrame) / (spb * sr));
  const bpb = core.settings.beatsPerBar;
  const bar = Math.floor(elapsedBeats / bpb) + 1;
  const beatInBar = Math.floor(elapsedBeats % bpb) + 1;
  const baseBars = Math.max(1, core.settings.activeBars);
  const cycle = job.kind === "overdub" ? Math.floor((bar - 1) / baseBars) + 1 : 1;
  return { bar, beat: beatInBar, cycle, dynamic: job.dynamic };
}
