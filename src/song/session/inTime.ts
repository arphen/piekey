// Playing with the band: every pass is judged, and the tempo follows.

import { record } from "../../audio/recorder";
import type { SessionCore } from "./core";
import { feel } from "./results";

export function recordRun(core: SessionCore) {
  const { runNow, input } = core.now;
  if (!runNow) return;
  const stream = input.stream?.();
  if (!stream) return;
  core.take = record(stream);
  return () => {
    const t = core.take;
    core.take = null;
    void t?.stop();
  };
}

export function feelNotes(core: SessionCore) {
  const { playback, phase, selfGuided, suspended, estimator } = core.now;
  const { setDecay, setMissSerial } = core.set;
  const before = core.scored;
  core.scored = playback.results;
  if (phase !== "time" || selfGuided || suspended) return;
  let fed = false;
  let hits = 0;
  let misses = 0;
  playback.results.forEach((r, i) => {
    if (r && !before[i]) {
      estimator.note(r === "hit");
      if (r === "hit") hits++;
      else misses++;
      fed = true;
    }
  });
  if (fed) {
    feel(core);
    if (misses > 0) {
      setDecay((d) => Math.min(0.75, d + 0.10 * misses));
      setMissSerial((n) => n + misses);
    } else if (hits > 0) {
      setDecay((d) => Math.max(0, d - 0.10 * hits));
    }
  }
}
