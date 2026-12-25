// Silence, absence and a lost input.

import { midiOf } from "../../listen/pitch";
import { mod } from "../../musicTheory";
import { bassHint, hintNote, hush, say } from "../cues";
import { noteName } from "../deck";
import { afterPause } from "../visit";
import type { SessionCore } from "./core";
import { hear } from "./phases";
import { AWAY_MS, IDLE_MS, NUDGE_MS, NUDGES, REPLAY_MS, SOUND_RMS, SPOT_NUDGE_MS } from "./rules";

export function everySecond(core: SessionCore, now: number, quiet: number): void {
  const { card, inactive, selfGuided, phase, stop, memoryExercise, spot, memoryStage, paceIndex, settings } = core.now;
  const { setPaused, setAway, setNudge } = core.set;
  if (!card || inactive) return;
  if (selfGuided) return;
  if (quiet >= AWAY_MS && (phase === "pace" || phase === "time")) {
    stop();
    hush();
    setPaused(true);
    setAway(true);
    return;
  }
  if (phase !== "pace") return;
  if (memoryExercise && !spot && memoryStage !== "page") return; // recall stays quiet until help is requested
  const c = core.clock;
  const still = now - Math.max(c.heard, c.event);
  // an echo is never given away note by note: after a long silence the call is played again
  if (card.family === "ear") {
    if (still >= NUDGE_MS + REPLAY_MS) {
      c.event = now;
      hear(core);
    }
    return;
  }
  if (c.nudges >= NUDGES) {
    // a whole tune stays where the player left it: the score never jumps back to the top by itself
    if (still >= REPLAY_MS && !card.run && card.step?.kind !== "tune") {
      c.nudges = 0;
      hear(core);
    }
  } else if (still >= (spot ? SPOT_NUDGE_MS : NUDGE_MS)) {
    c.nudges++;
    core.exposed = true;
    c.event = now;
    setNudge((n) => n + 1);
    const i = card.first + Math.min(paceIndex, card.last - card.first);
    const chord = card.context[i]?.chord;
    if (card.view === "chords") {
      if (chord) bassHint(40 + mod((chord.bass ?? chord.root) - 40));
    } else {
      hintNote(card.tl.targets[i].midi);
      if (spot && settings.voice) say(noteName(card, i));
    }
  }
}

export function waitForNote(core: SessionCore) {
  const { waiting, inactive, sessionSubscribe } = core.now;
  const { setSilent, setWaiting, setLoopKey } = core.set;
  if (!waiting || inactive) return;
  let run = 0;
  let last: number | null = null;
  return sessionSubscribe((f) => {
    const m = midiOf(f);
    run = m !== null && m === last ? run + 1 : m !== null ? 1 : 0;
    last = m;
    if (run >= 4) {
      setSilent(0);
      setWaiting(false);
      core.visit = afterPause(core.visit);
      setLoopKey((k) => k + 1);
    }
  });
}

export function hearPlaying(core: SessionCore) {
  const { running, finished, suspended, sessionSubscribe } = core.now;
  if (!running || finished || suspended) return;
  return sessionSubscribe((f) => {
    // a pitch, or (strummed chords often have none) simply sound
    if (midiOf(f) !== null || f.rms > SOUND_RMS) core.clock.heard = f.now;
  });
}

export function countTime(core: SessionCore) {
  const { running, finished, selfGuided } = core.now;
  if (!running || finished) return;
  let last = performance.now();
  const id = window.setInterval(() => {
    const now = performance.now();
    const dt = now - last;
    last = now;
    const c = core.clock;
    const quiet = now - c.heard;
    // playing, or listening to the app play: not sitting in front of it
    if (!core.live.paused && (quiet < IDLE_MS || (core.live.playing && quiet < 3 * IDLE_MS) || (selfGuided && core.live.playing))) {
      c.active += dt;
      c.card += dt;
    }
    everySecond(core, now, quiet);
  }, 1000);
  return () => window.clearInterval(id);
}

/** Resting: a steady note wakes the session. */
export function wakeFromRest(core: SessionCore) {
  const { away, suspended, sessionSubscribe } = core.now;
  const { setAway, setPaused, setLoopKey } = core.set;
  if (!away || suspended) return;
  let run = 0;
  let last: number | null = null;
  return sessionSubscribe((f) => {
    const m = midiOf(f);
    run = m !== null && m === last ? run + 1 : m !== null ? 1 : 0;
    last = m;
    if (run < 4) return;
    core.clock.event = f.now;
    core.visit = afterPause(core.visit);
    setAway(false);
    setPaused(false);
    setLoopKey((k) => k + 1);
  });
}

/** The input went away (unplugged, switched off): hold still, and carry on when it is back. */
export function watchInput(core: SessionCore) {
  const { running, finished, selfGuided, suspended, listening, paused, stop } = core.now;
  const { setPaused, setLoopKey } = core.set;
  if (!running || finished || selfGuided || suspended) return;
  if (!listening && !paused) {
    core.lostInput = true;
    core.interrupted = true;
    stop();
    hush();
    setPaused(true);
  } else if (listening && core.lostInput) {
    core.lostInput = false;
    core.clock.event = performance.now();
    core.visit = afterPause(core.visit);
    setPaused(false);
    setLoopKey((k) => k + 1);
  }
}
