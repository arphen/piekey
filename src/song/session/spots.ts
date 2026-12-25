// A part taken out of an exercise, worked on alone, and put back.

import { type SessionCore } from "./core";
import { type VisitConfig, startVisit, afterPause } from "../visit";
import { type Spot, spotOf } from "../spot";
import { hush } from "../cues";
import { even, BAR_START, REJOIN } from "./rules";

export function bandSpotConfig(core: SessionCore, unitBpm: number): VisitConfig {
  const { minTempo } = core.now;
  return { learning: false, climbs: true, ceiling: unitBpm, enough: null, floor: minTempo, top: unitBpm, canPace: true, drill: false, targetAccuracy: core.store.settings.targetAccuracy };
}

// ---------- a part taken out ----------

/** These bars by themselves: heard once, then at the player's own pace until they have come out clean a couple of times. */
export function startSpot(core: SessionCore, sp: Spot, from: "pace" | "time"): void {
  const { stop, cardKey, memoryExercise } = core.now;
  const { setSuggestedSpot, setSpot, setSpotted, setTakes, setLastTake, setWaiting, setPhase } = core.set;
  stop();
  hush();
  core.spotFrom = from;
  core.returnTo = null;
  setSuggestedSpot(null);
  setSpot({ ...sp, key: cardKey });
  setSpotted((n) => n + 1);
  setTakes({ clean: 0, unclean: 0 });
  setLastTake(null);
  setWaiting(false);
  core.clock.event = performance.now();
  core.clock.nudges = 0;
  setPhase("listen");
  if (memoryExercise) core.memorySeen.add("page");
}

/**
 * Breaking down: one bar of a unit alone with the band, lower, by the same gap rule; once it
 * holds it rejoins the unit just under where the unit was working.
 */
export function startBandSpot(core: SessionCore, sp: Spot): void {
  const { bpm, cardKey, minTempo, memoryExercise } = core.now;
  const { setSuggestedSpot, setPushing, setSpot, setSpotted, setTakes, setLastTake, setWaiting, setHandTempo, setBpm, setPhase, setLoopKey } = core.set;
  const at = bpm;
  core.unit = { bpm: at, visit: core.visit, cfg: core.visitCfg };
  const cfg = bandSpotConfig(core, at);
  core.visitCfg = cfg;
  core.visit = { ...startVisit(cfg, performance.now()), graceUntil: 1 };
  core.holds = 0;
  core.returnTo = null;
  core.spotFrom = "time";
  setSuggestedSpot(null);
  setPushing(null);
  setSpot({ ...sp, band: true, key: cardKey });
  setSpotted((n) => n + 1);
  setTakes({ clean: 0, unclean: 0 });
  setLastTake(null);
  setWaiting(false);
  setHandTempo(false);
  setBpm(Math.max(minTempo, even(at * BAR_START)));
  core.clock.event = performance.now();
  setPhase("time");
  setLoopKey((k) => k + 1);
  if (memoryExercise) core.memorySeen.add("page");
}

/** A bar working alone gives the unit back its own tempo rules (asking for the whole of it, again). */
export function restoreUnit(core: SessionCore): void {
  const { minTempo } = core.now;
  const { setBpm } = core.set;
  const back = core.unit;
  core.unit = null;
  if (!back) return;
  core.visitCfg = back.cfg;
  core.visit = afterPause(back.visit);
  setBpm(Math.max(minTempo, even(back.bpm * REJOIN)));
}

/** Back into the piece, where it was left. */
export function endSpot(core: SessionCore): void {
  const { stop, minTempo } = core.now;
  const { setHandTempo, setBpm, setSpot, setTakes, setLastTake, setPhase, setLoopKey } = core.set;
  stop();
  const back = core.unit;
  core.unit = null;
  if (back) {
    // a bar that worked alone rejoins the unit just under where it was working
    core.visitCfg = back.cfg;
    core.visit = afterPause(back.visit);
    setHandTempo(false);
    setBpm(Math.max(minTempo, even(back.bpm * REJOIN)));
    setSpot(null);
    setTakes({ clean: 0, unclean: 0 });
    setLastTake(null);
    core.clock.event = performance.now();
    setPhase("time");
    setLoopKey((k) => k + 1);
    return;
  }
  setSpot(null);
  setTakes({ clean: 0, unclean: 0 });
  setLastTake(null);
  core.visit = afterPause(core.visit);
  core.clock.event = performance.now();
  setPhase(core.spotFrom);
}

/** By hand: take these bars of the exercise out (slots of its timeline). */
export function spotAt(core: SessionCore, from: number, to: number): void {
  const { whole, phase, spot, selfGuided } = core.now;
  const sp = whole && phase !== "result" ? spotOf(whole, Math.max(whole.from, from), Math.min(whole.to, to)) : null;
  if (sp && phase === "time" && !spot && !selfGuided) startBandSpot(core, { ...sp, asked: true });
  else if (sp) startSpot(core, { ...sp, asked: true }, phase === "time" ? "time" : "pace");
}

export function acceptSpot(core: SessionCore): void {
  const { suggestedSpot, phase, spot, selfGuided } = core.now;
  if (!suggestedSpot || phase === "result") return;
  if (phase === "time" && !spot && !selfGuided) startBandSpot(core, { ...suggestedSpot, asked: true });
  else startSpot(core, { ...suggestedSpot, asked: true }, phase === "time" ? "time" : "pace");
}

export function dismissSpot(core: SessionCore): void {
  const { setSuggestedSpot } = core.set;
  setSuggestedSpot(null);
}
