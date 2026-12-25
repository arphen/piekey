// Playing at one's own pace: takes, chords and notes that are searched for.

import type { NoteResult } from "../../core/contract";
import { searchSummary } from "../../follow/search";
import { mod } from "../../musicTheory";
import { barsHeard, updateBars } from "../bars";
import { bassHint, glint, hintNote, padChord } from "../cues";
import { loadEcho, recordCall, saveEcho } from "../echoStats";
import { cleanTake, takeShare } from "../judge";
import { today, type Result } from "../leitner";
import { loadNeck, recordSet, saveNeck } from "../neckStats";
import { afterPause } from "../visit";
import type { SessionCore } from "./core";
import { finish } from "./course";
import { enterTime } from "./phases";
import { persistBars } from "./progress";
import { conclude, conditionsFor, feel } from "./results";
import { MAX_SPOTS, MAX_UNCLEAN, neckDebug, PROMPT_SECS, PULSE_NOTES, PULSE_SPREAD } from "./rules";
import { endSpot, startSpot } from "./spots";

export function countTake(core: SessionCore) {
  const { phase, card, follow, bpm, takes, estimator, evidence, barTune, spot, spotted, trouble, needClean, box, minTempo } = core.now;
  const { setTakes, setLastTake, setHandTempo, setBpm, setPhase } = core.set;
  if (phase !== "pace" || !card || card.view === "chords" || !follow.done) return;
  core.assessment = conditionsFor(core, "own-pace");
  core.assessedBpm = core.ownTempo ?? bpm;
  core.exposed = true;
  const clean = follow.takeStart === 0 && cleanTake(follow.results);
  const next = clean ? { ...takes, clean: takes.clean + 1 } : { ...takes, unclean: takes.unclean + 1 };
  setTakes(next);
  setLastTake({ ...takeShare(follow.results), clean });
  estimator.take(clean);
  feel(core);
  if (clean) glint();
  // a take that keeps going wrong in the same bar: that bar comes out. A take begun part-way
  // (the player went back to the hard part) still counts, for the bars it played.
  const abs: NoteResult[] = [];
  follow.results.forEach((r, i) => (abs[card.first + i] = i >= follow.takeStart ? r : null));
  for (let k = 1; k < follow.take; k++) evidence.restart();
  if (follow.takeStart === 0) {
    const heardAt: (number | null)[] = [];
    follow.wrongAt.forEach((m, i) => (heardAt[card.first + i] = m));
    evidence.notes(card.tl.targets.map((t) => t.midi), card.steps, abs, heardAt, card.first, card.last);
  }
  core.barBook = updateBars(core.barBook, barsHeard(card, abs), { bpm: null, day: today(), tune: barTune });
  persistBars(core, core.barBook);
  const sp = !spot && !clean && spotted < MAX_SPOTS ? trouble?.pass(abs) ?? null : null;
  core.afterTake = () => {
    if (core.now.ending) {
      if (clean) conclude(core, "ok", takeShare(follow.results).hit / Math.max(1, follow.total));
      else finish(core);
      return;
    }
    // being here at all asks for one clean take; it takes as long as it takes (an echo or a set of
    // notes on the neck is done after a few unclean ones: there is no band to play it with)
    const searching = card.family === "ear" || card.family === "fretboard";
    if (next.clean >= Math.max(1, needClean) || (searching && next.unclean >= MAX_UNCLEAN)) {
      // an echo, or a set of notes found on the neck, is done once played: no band to play it in time with
      if ((card.family === "ear" || card.family === "fretboard") && !spot) {
        const done = next.clean >= Math.max(1, needClean);
        // the neck is known when the notes come quickly: the time allowed shrinks as the box rises
        const slow = card.family === "fretboard" && follow.seconds !== null && follow.seconds / Math.max(1, follow.total) > PROMPT_SECS[Math.min(box, PROMPT_SECS.length - 1)];
        const sh = takeShare(follow.results);
        conclude(core, done ? (slow ? "ok" : "clean") : "fail", sh.total ? sh.hit / sh.total : null);
      }
      else if (spot?.band) {
        // the bar is clean at the player's own pace: back with the band from the slowest tempo
        core.visit = afterPause(core.visit);
        setHandTempo(false);
        setBpm(minTempo);
        setPhase("time");
      } else (spot ? endSpot : enterTime)(core);
    }
    // at the player's own pace there is no band to keep going: the bars that keep going wrong come out now
    else if (sp) startSpot(core, sp, "pace");
    else follow.restart();
  };
  return () => { core.afterTake = null; };
}

export function chordsDone(core: SessionCore) {
  const { phase, card, chords, bpm } = core.now;
  const { setTakes } = core.set;
  if (phase !== "pace" || !card || card.view !== "chords" || !chords.done) return;
  core.assessment = conditionsFor(core, "own-pace");
  core.assessedBpm = core.ownTempo ?? bpm;
  core.exposed = true;
  setTakes((t) => ({ ...t, clean: t.clean + 1 }));
  glint();
  core.afterTake = () => core.now.ending ? conclude(core, "ok", 1) : enterTime(core);
  return () => { core.afterTake = null; };
}

/** A search found to its last note: counted, never punished. The stats travel with the player. */
export function searchDone(core: SessionCore) {
  const { phase, card, searching, search, bpm, box, midis, estimator } = core.now;
  if (phase !== "pace" || !card || !searching || !search.done) return;
  core.assessment = conditionsFor(core, "own-pace");
  core.assessedBpm = bpm;
  core.exposed = true;
  const sum = searchSummary(search);
  // on the neck it is also about speed: the time allowed a note shrinks as the box rises
  const slow = card.family === "fretboard" && sum.ms / Math.max(1, sum.notes) / 1000 > PROMPT_SECS[Math.min(box, PROMPT_SECS.length - 1)];
  const result: Result = sum.clean && !slow ? "clean" : "ok";
  if (card.kind === "onstring" && neckDebug()) {
    // low-string detection, logged for checking by ear before anything changes (plan §3.8)
    console.info("[neck]", { string: card.steps[card.first]?.string, targets: midis, path: search.path, tries: search.tries, found: search.found });
  }
  if (card.family === "ear") saveEcho(recordCall(loadEcho(), { targets: midis, tries: search.tries, found: search.found }));
  else saveNeck(recordSet(loadNeck(), midis.map((_, i) => {
    const step = card.steps[card.first + i];
    return { string: step?.string ?? 0, fret: step?.fret ?? 0, ms: search.found[i], wrong: search.tries[i] };
  })));
  estimator.take(result === "clean");
  feel(core);
  if (result === "clean") glint();
  core.afterTake = () => conclude(core, result, sum.notes / Math.max(1, sum.notes + sum.wrong));
  return () => { core.afterTake = null; };
}

/**
 * Gentle ear-memory reinforcement on non-ear, non-fresh cards: if the player misses the same note twice, quietly
 * sound the target pitch once so ear, staff symbol and finger position bind together right away instead of
 * waiting 8s in silence.
 */
export function soundMissedNote(core: SessionCore) {
  const { phase, card, inactive, selfGuided, follow, cardKey } = core.now;
  if (phase !== "pace" || !card || inactive || selfGuided || card.view === "chords" || card.family === "ear" || card.fresh) {
    core.wrongEar = { key: "", count: 0, sounded: false };
    return;
  }
  const idx = card.first + follow.index;
  const slotKey = `${cardKey}:${follow.take}:${idx}`;
  if (core.wrongEar.key !== slotKey) {
    core.wrongEar = { key: slotKey, count: 0, sounded: false };
  }
  if (follow.wrong === null || core.wrongEar.sounded) return;
  core.wrongEar.count += 1;
  if (core.wrongEar.count < 2) return;
  const targetMidi = card.tl.targets[idx]?.midi;
  if (targetMidi === undefined) return;
  core.wrongEar.sounded = true;
  const id = window.setTimeout(() => hintNote(targetMidi), 360);
  return () => window.clearTimeout(id);
}

/** The harmony under your own-pace playing: a soft chord whenever it changes. */
export function padUnderPace(core: SessionCore) {
  const { phase, card, inactive, paceIndex } = core.now;
  if (phase !== "pace" || !card || inactive) {
    core.lastPad = "";
    return;
  }
  const i = card.first + Math.min(paceIndex, card.last - card.first);
  if (card.view === "chords") {
    const ctx = card.context[i];
    const sym = `${i}`;
    if (ctx?.chord && sym !== core.lastPad) bassHint(40 + mod((ctx.chord.bass ?? ctx.chord.root) - 40));
    core.lastPad = sym;
    return;
  }
  const ctx = card.context[i];
  const sym = ctx?.chord?.symbol ?? "";
  if (ctx?.chord && sym !== core.lastPad) {
    const c = ctx.chord;
    const third = c.third ?? 4;
    const low = 52 + mod(c.root + third - 52);
    padChord([40 + mod((c.bass ?? c.root) - 40), low, low + c.fifth - third, low + (c.seventh ?? 12) - third]);
  }
  core.lastPad = sym;
}

/**
 * At their own pace there is no tempo, until the player has one: once the notes come evenly, that tempo is known.
 * It is not clicked back at them (a click that follows the player teaches nothing); it decides where the click
 * starts when the band comes in.
 */
export function followPulse(core: SessionCore) {
  const { phase, card, inactive, follow, estimator } = core.now;
  const { setPulse, setDecay, setMissSerial } = core.set;
  const b = core.beat;
  if (phase !== "pace" || !card || card.view === "chords" || inactive) {
    core.beat = { index: -1, at: 0, ms: [] };
    setPulse(null);
    return;
  }
  const now = performance.now();
  core.clock.event = now;
  core.clock.nudges = 0;
  const i = follow.index - 1; // the note just played
  const t = card.tl.targets;
  const beatsTo = (k: number) => t[card.first + k].t - t[card.first + k - 1].t;
  if (i >= 1 && b.index === i - 1 && beatsTo(i) > 0) b.ms = [...b.ms, (now - b.at) / beatsTo(i)].slice(-PULSE_NOTES);
  else b.ms = [];
  const landed = b.index !== i; // a new note, not this effect running again
  b.index = i;
  b.at = now;
  if (landed && i >= 0 && follow.results[i]) {
    const hit = follow.results[i] === "hit";
    estimator.note(hit);
    feel(core);
    if (hit) setDecay((d) => Math.max(0, d - 0.11));
    else {
      setDecay((d) => Math.min(0.75, d + 0.10));
      setMissSerial((n) => n + 1);
    }
  }
  const sorted = [...b.ms].sort((x, y) => x - y);
  const mid = sorted[sorted.length >> 1];
  const steady = sorted.length === PULSE_NOTES && (sorted[sorted.length - 1] - sorted[0]) / mid < PULSE_SPREAD && mid > 250 && mid < 2000;
  if (steady) core.ownTempo = Math.round(60000 / mid);
  setPulse(steady ? Math.round(60000 / mid) : null);
}
