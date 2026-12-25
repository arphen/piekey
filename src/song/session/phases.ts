// The phases of one exercise, and the keys that move it between them.

import * as Tone from "tone";
import { type SessionCore } from "./core";
import { type MemoryStage, type Phase } from "./types";
import { even, UNDER, BACK_IN } from "./rules";
import { hush } from "../cues";
import { ensureAudio } from "../../audio/context";
import { afterPause, startVisit, manualTempo, stay } from "../visit";
import { restoreUnit } from "./spots";

/** A changed page starts a fresh pass; its earlier help remains part of this visit's evidence. */
export function changeMemoryStage(core: SessionCore, next: MemoryStage, requested = false): void {
  const { memoryExercise, phase, stop, restartFollow, restartChords } = core.now;
  const { setMemoryStage, setLastTake, setTakes, setLoopKey } = core.set;
  if (!memoryExercise || phase === "result") return;
  core.memorySeen.add(next);
  core.exposed = true;
  if (requested && (phase === "pace" || phase === "time")) core.interrupted = true;
  setMemoryStage(next);
  stop();
  restartFollow();
  restartChords();
  setLastTake(null);
  setTakes({ clean: 0, unclean: 0 });
  if (phase === "time") setLoopKey((value) => value + 1);
  core.clock.event = performance.now();
}

/**
 * Into the band. A player who came in with a tempo of their own gets a click a little under it
 * (never past the exercise's goal), to settle onto; back from a fall to their own pace, it comes
 * in a little under where it was. From there clean passes close the gap to the ceiling.
 */
export function enterTime(core: SessionCore): void {
  const { card, minTempo, maxTempo, target } = core.now;
  const { setBpm, setTarget, setHandTempo, setPhase } = core.set;
  const own = core.ownTempo;
  const back = core.backFrom;
  core.backFrom = null;
  if (own && card) {
    const start = Math.max(minTempo, Math.min(card.goalBpm, maxTempo, even(own * UNDER)));
    setBpm(back !== null ? Math.min(start, back) : start);
    if (start > target) setTarget(start);
  } else if (back !== null) setBpm(Math.max(minTempo, even(back * BACK_IN)));
  setHandTempo(false);
  setPhase("time");
}

export function nextPhase(core: SessionCore, from: Phase): void {
  const { card, stop, restartFollow, restartChords, doListen, selfGuided, needClean, spot, heardBefore } = core.now;
  const { setPhase } = core.set;
  if (!card) return;
  stop();
  const back = core.returnTo;
  core.returnTo = null;
  core.clock.event = performance.now();
  if (from === "listen" && back) {
    // heard again on request: back to where the player was
    if (back === "pace") {
      restartFollow();
      restartChords();
    }
    setPhase(back);
  } else if (from === "intro" && doListen) setPhase("listen");
  else if (selfGuided) enterTime(core);
  // Once the music has been heard (just now, or on an earlier visit) it is played in time. New
  // notes every time, a part taken out, and music never heard are read through first.
  else if (needClean > 0 && (spot || card.fresh || (from === "intro" && !heardBefore))) setPhase("pace");
  else enterTime(core);
}

/** The passage once more, then back to where the player was. From the guitar, or by itself after a long silence. */
export function hear(core: SessionCore): void {
  const { card, phase, stop } = core.now;
  const { setWaiting, setPaused, setAway, setListenKey, setPhase } = core.set;
  if (!card || phase === "result") return;
  stop();
  hush();
  setWaiting(false);
  setPaused(false);
  setAway(false);
  core.clock.event = performance.now();
  if (phase === "pace" || phase === "time") core.returnTo = phase;
  if (phase === "listen") setListenKey((k) => k + 1);
  else setPhase("listen");
}

/** By hand: a note key on the guitar, the pad, a key or a pedal. */
export function togglePause(core: SessionCore): void {
  const { paused, phase, stop, input } = core.now;
  const { setLoopKey, setAway, setPaused } = core.set;
  if (!paused) {
    if (phase === "pace" || phase === "time") core.interrupted = true;
    stop();
    hush();
  } else {
    ensureAudio();
    void Tone.start().catch(() => undefined);
    if (!core.now.selfGuided && (input.status === "idle" || input.status === "error")) void input.start();
    core.lostInput = false;
    core.clock.event = performance.now();
    core.visit = afterPause(core.visit);
    if (phase === "time") setLoopKey((k) => k + 1);
  }
  setAway(false);
  setPaused(!paused);
}

/** Straight to one way of working on this exercise. */
export function go(core: SessionCore, to: "pace" | "time"): void {
  const { card, phase, playback, paused, waiting, stop, restartFollow, restartChords } = core.now;
  const { setPaused, setAway, setWaiting, setSpot, setTakes, setLastTake, setPhase, setLoopKey } = core.set;
  if (!card || phase === "result") return;
  // already playing in time: the pass carries on rather than jumping back to the top
  if (to === "time" && phase === "time" && playback.playing && !paused && !waiting) return;
  core.returnTo = null;
  stop();
  hush();
  setPaused(false);
  setAway(false);
  setWaiting(false);
  restoreUnit(core);
  setSpot(null); // asking for the whole of it ends a part taken out
  core.clock.event = performance.now();
  if (to === "pace") {
    restartFollow();
    restartChords();
    setTakes({ clean: 0, unclean: 0 });
    setLastTake(null);
    setPhase("pace");
  } else if (phase === "time") setLoopKey((k) => k + 1);
  else enterTime(core);
}

export function again(core: SessionCore): void {
  const { card, stop, phase, bpm, restartFollow, restartChords, restartSearch } = core.now;
  const { setPriorBest, setAttemptKey, setSpotted, setSlowed, setBacked, setOutcome, setBankedBpm, setPaused, setAway, setWaiting, setTakes, setLastTake, setPasses, setPassLog, setSettling, setLoopLocked, setTempoLift, setFreeRide, setSuggestedSpot, setPushing, setWrapUp, setDecay, setSilent, setSpot, setPhase } = core.set;
  if (!card) return;
  stop();
  if (phase === "result") {
    // The exercise was finished and counted. Playing it again is an attempt of its own, on top of
    // what the first one left, never a rewrite of it.
    const now = core.store.cards[card.id];
    core.cardPreVisit = now && now.seen > 0 ? now : undefined;
    core.visitCommitted = false;
    core.priorBest = now?.bestCleanBpm ?? null;
    setPriorBest(core.priorBest);
    core.startBpm = bpm;
    core.clock.card = 0;
    setAttemptKey((n) => n + 1);
    setSpotted(0);
    setSlowed(0);
    setBacked(0);
    setOutcome(null);
    core.banked = null;
    setBankedBpm(null);
  }
  core.bestPass = null;
  core.exposed = true;
  core.interrupted = true;
  setPaused(false);
  setAway(false);
  setWaiting(false);
  setTakes({ clean: 0, unclean: 0 });
  setLastTake(null);
  setPasses([]);
  setPassLog([]);
  setSettling(false);
  setLoopLocked(false);
  setTempoLift(null);
  // restarted partway: a clean pass already earned this visit stays banked
  setFreeRide(false);
  setSuggestedSpot(null);
  setPushing(null);
  setWrapUp(false);
  setDecay(0);
  restoreUnit(core);
  core.visit = startVisit(core.visitCfg, performance.now());
  setSilent(0);
  setSpot(null);
  restartFollow();
  restartChords();
  restartSearch();
  setPhase("intro");
}

/** By hand: the tempo moves at once (the band doesn't stop), and lowering it anchors the visit ceiling there. */
export function tempo(core: SessionCore, delta: number): void {
  const { maxTempo, minTempo, bpm, phase } = core.now;
  const { setPushing, setHandTempo, setBpm, setTarget } = core.set;
  const next = Math.min(maxTempo, Math.max(minTempo, bpm + delta));
  if (phase === "time" && next !== bpm) core.manualTempoChanged = true;
  core.visit = manualTempo(core.visit, next, delta);
  setPushing(null);
  setHandTempo(true);
  setBpm(next);
  setTarget(core.visit.ceiling);
}

/** Stay on a new phrase past "enough for today": it becomes open-ended. */
export function stayOn(core: SessionCore): void {
  const { wrapUp } = core.now;
  const { setLearning, setWrapUp } = core.set;
  if (!wrapUp) return;
  core.visitCfg = stay(core.visitCfg);
  setLearning(false);
  setWrapUp(false);
}

export function act(core: SessionCore): void {
  const { actKind } = core.now;
  if (actKind === "stay") stayOn(core);
}

/** "Hear it again" asked for by the player, not the silence: a sign the passage isn't in the ear yet. */
export function askHear(core: SessionCore): void {
  core.now.evidence.hear();
  hear(core);
}
