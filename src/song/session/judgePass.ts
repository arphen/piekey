// What a pass with the band was worth, and what follows from it: the tempo, a bar taken out, the end of the exercise.

import { lift } from "../cues";
import { barsHeard, updateBars } from "../bars";
import type { Card } from "../deck";
import { today, type AttemptConditions } from "../leitner";
import { effectivePass, visitPass, type VisitAction, type VisitStep } from "../visit";
import { finishTake } from "../../audio/recorder";
import { uid } from "../../core/uid";
import { isTimingTrusted, measuredNoiseFloorMs } from "../../listen/timingAudit";
import { keepPracticeWrite } from "../../platform/practiceWindow";
import { assessTiming } from "../../tunes/scoring";
import type { PassScore } from "../../tunes/usePlayback";
import type { SessionCore } from "./core";
import { finish } from "./course";
import { changeMemoryStage } from "./phases";
import { checkpointCleanBpm, persistBars } from "./progress";
import { conclude, conditionsFor, feel } from "./results";
import { arrangementOf, BAR_HOLDS, barShares, HEARD_FRAMES, MAX_SPOTS, RUN_CLEAN, SILENT_PASSES, WEAK_BAR } from "./rules";
import { endSpot, startBandSpot } from "./spots";

/** A pass that was played, on its way through the rules below. */
interface Pass {
  score: PassScore;
  card: Card;
  /** Notes landed, 0..1, and what it takes to pass. */
  share: number;
  threshold: number;
  bpm: number;
  conditions: AttemptConditions;
  timing: ReturnType<typeof assessTiming>;
  onTime: boolean;
}

/** The band has come round once. */
export function judgePass(core: SessionCore) {
  const { playback, phase, card, suspended, selfGuided, bpm: shownBpm, ending, wrapUp } = core.now;
  const score = playback.lastPass;
  if (phase !== "time" || !score || !card || !score.total || suspended || selfGuided) return;
  const stable = score.tempoStable === true && !core.manualTempoChanged;
  core.manualTempoChanged = false;
  const bpm = core.assessedBpm = score.bpm ?? Math.min(shownBpm, card.bpm);
  const conditions = core.assessment = conditionsFor(core, card.run && stable ? "fixed" : "adaptive");
  if (!stable) conditions.uninterrupted = false;
  core.exposed = true;
  if (score.heard < HEARD_FRAMES) {
    satOut(core);
    return;
  }
  core.set.setSilent(0);
  core.set.setHeardBpm(bpm);
  if (card.run) {
    judgeRun(core, card, score, { bpm, conditions, stable });
    return;
  }
  // A setting changed partway through: the next complete pass establishes the new tempo.
  if (!stable) {
    if (ending && !concludeBanked(core)) finish(core);
    return;
  }
  const pass = weigh(core, card, score, bpm, conditions);
  if (ending) endOn(core, pass);
  // A new phrase that has had enough for today ends after the pass that followed, unless the
  // player chose to stay on it.
  else if (wrapUp) {
    if (!concludeBanked(core)) conclude(core, "ok", pass.share);
  } else follow(core, pass);
}

/** Nothing heard: not an attempt. A few of those and the band waits for a note; nothing ends. */
function satOut(core: SessionCore): void {
  const n = core.now.silent + 1;
  core.set.setSilent(n);
  if (n < SILENT_PASSES) return;
  core.now.stop();
  core.set.setWaiting(true);
}

/** The best clean pass of this visit is what counts, if there was one. */
function concludeBanked(core: SessionCore): boolean {
  const { banked } = core;
  if (banked) conclude(core, "clean", banked.share, undefined, { bpm: banked.bpm, conditions: banked.conditions });
  return Boolean(banked);
}

/** Which notes went wrong, and by how much they were early or late: kept with the attempt. */
function note(core: SessionCore, card: Card, score: PassScore): void {
  const { evidence } = core.now;
  if (card.view === "score" || card.view === "fretboard") evidence.notes(card.tl.targets.map((t) => t.midi), card.steps, score.results, score.wrong, card.first, card.last);
  evidence.timing(score.at.slice(card.first, card.last + 1));
}

/** A run-through: once, top to bottom, and it is what it was. */
function judgeRun(core: SessionCore, card: Card, score: PassScore, { bpm, conditions, stable }: { bpm: number; conditions: AttemptConditions; stable: boolean }): void {
  const { evidence, options, tuneIds } = core.now;
  const share = score.hit / score.total;
  note(core, card, score);
  const bars = core.runBars = barShares(card, score.results);
  evidence.weak(bars.filter((b) => b.share < WEAK_BAR).map((b) => b.bar));
  // the take is kept with what it scored
  const recording = core.take;
  core.take = null;
  const id = `take-${uid()}`;
  void keepPracticeWrite(finishTake({ id, tuneId: card.tuneId, cardId: card.id, day: today(), at: Date.now(), bpm, share, conditions, arrangementFingerprint: arrangementOf(options, tuneIds, card.tuneId) }, recording));
  // a tempo changed partway proves no tempo
  conclude(core, share >= RUN_CLEAN && stable ? "clean" : share >= card.pass ? "ok" : "fail", share, id, { keepTempo: !stable });
}

function weigh(core: SessionCore, card: Card, score: PassScore, bpm: number, conditions: AttemptConditions): Pass {
  const targets = card.tl.targets.slice(card.first, card.last + 1);
  const beatMs = 60000 / bpm;
  const spacing = targets.slice(1).reduce((shortest, t, i) => Math.min(shortest, (t.t - targets[i].t) * beatMs || shortest), beatMs);
  const timing = assessTiming(score.at.slice(card.first, card.last + 1), bpm, spacing, {
    noiseFloorMs: measuredNoiseFloorMs(),
    trusted: isTimingTrusted(core.now.input.timingSource),
  });
  return {
    score, card, bpm, conditions, timing,
    share: score.hit / score.total,
    threshold: effectivePass(card.pass, core.store.settings.targetAccuracy),
    onTime: (card.view === "chords" && card.kind !== "comping") || card.kind === "improv" || timing.steeringPass,
  };
}

/** The player asked to finish after this pass. */
function endOn(core: SessionCore, { share, threshold, onTime, bpm, conditions }: Pass): void {
  const held = share >= threshold && onTime && core.now.pushing === null;
  if (held && core.banked && bpm >= core.banked.bpm) core.banked = { bpm, share, conditions };
  if (concludeBanked(core)) return;
  if (held) conclude(core, "ok", share);
  else finish(core);
}

/** An ordinary pass: the visit's rules (visit.ts) say what it was, and the session goes along. */
function follow(core: SessionCore, pass: Pass): void {
  const { spot, pushing, breakdown, checkFirst, trouble, spotted, estimator, bpm: pending } = core.now;
  const { setPassLog, setPushing, setSettling, setDecay, setPasses } = core.set;
  const { score, card, share, threshold, bpm, timing, onTime, conditions } = pass;
  const step = visitPass(core.visitCfg, core.visit, {
    share, pass: threshold, onTime, timingMeasured: timing.measured,
    bpm, pending, now: performance.now(), targetAccuracy: core.store.settings.targetAccuracy,
  });
  core.visit = step.state;
  // noodling: the player isn't attempting it yet; it is not scored at all
  if (step.quality === "noodle") return;

  // the next visit checks first: the whole unit once, then a bar that is still weak goes alone
  if (!core.checked && !spot && !step.push) {
    core.checked = true;
    const weak = breakdown?.check(score.results, checkFirst);
    if (weak) {
      startBandSpot(core, weak);
      return;
    }
  }

  // An organic stretch above the clean groove: mistakes never penalize; returns smoothly unless conquered cleanly
  if (step.push) {
    setPassLog((log) => [...log, { share, push: true, reason: "push", bpm }]);
    if (step.action.kind === "tempo") {
      setPushing(null);
      changeTempo(core, bpm, step.action.to);
    }
    return;
  }
  if (pushing !== null && step.state.push === null) setPushing(null);

  // orientation: the first passes of a visit (and after a pause) count for nothing unless clean
  if (step.action.kind === "settle") {
    setPassLog((log) => [...log, { share, settle: true, reason: "settle", bpm }]);
    setSettling(true);
    setDecay(0.15);
    return;
  }
  setSettling(false);
  note(core, card, score);
  keepBarPicture(core, pass);
  if (!spot && (!core.bestPass || share > core.bestPass.share || (share === core.bestPass.share && bpm > core.bestPass.bpm))) core.bestPass = { share, bpm, conditions };
  setPasses((shares) => [...shares, share]);

  // breaking down a short unit: one bar that keeps failing while the rest holds goes alone
  const broken = spot ? null : breakdown?.pass(score.results);
  if (broken && step.quality !== "clean") {
    setPassLog((log) => [...log, { share, clean: false, reason: "notes", bpm }]);
    startBandSpot(core, broken);
    return;
  }
  estimator.pass(share, timing.fit ? Math.max(timing.fit.spread, Math.abs(timing.fit.drift)) : null, 60000 / bpm);
  feel(core);
  const stuck = !spot && spotted < MAX_SPOTS && card.kind !== "improv" ? trouble?.pass(score.results) ?? null : null;
  if (step.quality === "clean") {
    if (afterClean(core, pass)) return;
  } else afterMiss(core, pass, step, stuck);
  act(core, step.action, bpm);
}

/** How each bar landed, its timing once that can be trusted, and the tempo it held at. */
function keepBarPicture(core: SessionCore, { score, card, timing, onTime, bpm }: Pass): void {
  const { fit } = timing;
  const inTime = timing.trusted && fit && timing.limitMs > 0
    ? score.at.map((off) => (off === null || off === undefined ? null : Math.abs(off - fit.offset) <= timing.limitMs))
    : undefined;
  core.barBook = updateBars(core.barBook, barsHeard(card, score.results, inTime), { bpm: onTime ? bpm : null, day: today(), tune: core.now.barTune });
  persistBars(core, core.barBook);
}

/** True when the pass has ended the exercise, or the part of it that was worked on: nothing else follows from it. */
function afterClean(core: SessionCore, { card, share, bpm, conditions }: Pass): boolean {
  const { spot, memoryExercise, memoryStage, target } = core.now;
  const { setPassLog, setLoopLocked, setSuggestedSpot, setDecay, setBankedBpm, setFreeRide } = core.set;
  setPassLog((log) => [...log, { share, clean: true, reason: "clean", bpm }]);
  setLoopLocked(true);
  setSuggestedSpot(null);
  setDecay(0);
  // Memory cards step cleanly through page → landmarks → hidden and finish when hidden lands.
  if (memoryExercise && !spot) {
    if (memoryStage === "hidden") conclude(core, "clean", share);
    else changeMemoryStage(core, memoryStage === "page" ? "landmarks" : "hidden");
    return true;
  }
  // a bar working alone: once it lands clean near the unit's tempo twice, it rejoins the unit
  if (spot?.band && core.unit) {
    if (bpm < core.unit.bpm * BAR_HOLDS - 1e-9 || ++core.holds < 2) return false;
    endSpot(core);
    return true;
  }
  if (spot) return false;
  // Bank the highest clean pass of this visit and checkpoint its tempo permanently immediately.
  if (!core.banked || bpm >= core.banked.bpm) {
    core.banked = { bpm, share, conditions };
    setBankedBpm(bpm);
    checkpointCleanBpm(core, card, bpm);
  }
  // the day's target reached: the room shifts, but nothing stops
  if (core.visitCfg.climbs && bpm >= target) setFreeRide(true);
  return false;
}

function afterMiss(core: SessionCore, { share, threshold, onTime, bpm }: Pass, step: VisitStep, stuck: Parameters<typeof startBandSpot>[1] | null): void {
  const { setPassLog, setDecay, setMissSerial, setSuggestedSpot } = core.set;
  const timingOnly = share >= threshold && !onTime;
  setPassLog((log) => [...log, { share, clean: false, reason: timingOnly ? "timing" : "notes", bpm }]);
  setDecay((d) => (timingOnly ? Math.max(d, 0.28) : step.quality === "minor" ? Math.max(0.12, d * 0.8) : Math.min(0.85, Math.max(0.36, d + 0.20))));
  setMissSerial((n) => n + 1);
  if (stuck) setSuggestedSpot(stuck); // a quiet offer; the groove stays alive
}

function changeTempo(core: SessionCore, from: number, to: number): void {
  core.set.setHandTempo(false);
  core.set.setBpm(to);
  core.set.setTempoLift({ from, to, key: Date.now() });
}

function act(core: SessionCore, action: VisitAction, bpm: number): void {
  const { stop, restartFollow, restartChords } = core.now;
  const { setPushing, setSlowed, setTakes, setLastTake, setBacked, setPhase, setWrapUp } = core.set;
  if (action.kind === "tempo") {
    changeTempo(core, bpm, action.to);
    if (action.why === "push") setPushing({ from: bpm, to: action.to });
    if (action.why === "down") setSlowed((n) => n + 1);
    else lift();
  } else if (action.kind === "pace") {
    // mostly wrong notes: the band steps back until the notes are there again; the card comes
    // round once more later in the session
    core.backFrom = bpm;
    stop();
    restartFollow();
    restartChords();
    setTakes({ clean: 0, unclean: 0 });
    setLastTake(null);
    setBacked((n) => n + 1);
    setPushing(null);
    core.clock.event = performance.now();
    setPhase("pace");
  } else if (action.kind === "enough") setWrapUp(true);
}
