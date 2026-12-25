// Where the loop is right now, asked for on every frame.

import { type LooperCore } from "./core";
import { type TakeProgress } from "../looperApi";

export function getPhase(core: LooperCore) {
  return core.engine?.getTransportPhase() ?? {
    playing: false,
    countingIn: false,
    countInBeat: 0,
    countInBeats: 0,
    cycle: 0,
    phase: 0,
    beatInLoop: 0,
    beatInBar: 0,
    barIndex: 0,
    heardTimeS: 0,
    arrangementBlockIndex: -1,
    arrangementRepeatIndex: 0,
    arrangementTotalCycles: 0,
  };
}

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
