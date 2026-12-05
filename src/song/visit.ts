// One visit to an exercise in time with the band, as pure rules (useSession wires them in).
//
// Tempo steps come from how clean the pass was and how close the player is to their ceiling: a
// clean pass closes about 40% of the gap, a pass with minor errors about 20%, so steps shrink by
// themselves near the top (docs/SESSION_CONTENT_PLAN.md §4.3). Above the ceiling a clean pass adds
// 2 bpm. A rough pass holds; falling apart twice steps down; mostly wrong twice goes back to the
// player's own pace. Mistakes never end the visit: the first passes of a visit (and after a pause)
// are orientation, a long fight only suggests moving on, and the player leaves when they want.
//
// A first visit to a phrase is *learning*: once it holds up in time (two clean passes at about
// 70% of the song's tempo) it has had enough for today. Everything else is *grinding*: it never
// ends while new highs come or the playing sits in the sweet spot. Once stable, a short push about
// 10% above tempo is offered; its passes never count, and it returns exactly where it was.

export type PassQuality = "clean" | "minor" | "rough" | "falling" | "lost" | "noodle";

export const GAP_CLEAN = 0.4; // share of the gap to the ceiling a clean pass closes
export const GAP_MINOR = 0.2; // ... and a pass with minor errors
export const ABOVE_STEP = 2; // bpm per clean pass above the ceiling
export const MAX_STEP = 24; // never more than this in one step
export const MAX_STEP_SHARE = 0.35; // ... nor more than this share of the current tempo
export const DOWN_SHARE = 0.92; // falling apart twice: about 8% slower
export const ORIENTATION = 3; // passes at the start of a visit that count for nothing unless clean
export const AFTER_PAUSE = 2; // ... and after a pause
export const STALL_PASSES = 6; // scored passes without progress before moving on is suggested
export const STALL_MS = 100_000; // ... and at least this long (a long fight is minutes, not passes)
export const PUSH_SHARE = 1.1; // the push: about 10% above the stable tempo
export const PUSH_MS = 30_000; // for about 30 seconds
export const ENOUGH_SHARE = 0.7; // a new phrase has had enough once it holds at this share of the song's tempo
export const ENOUGH_SLOW_BPM = 72; // a song this slow or slower: the song's own tempo
export const ENOUGH_PASSES = 2;

const even = (bpm: number) => Math.round(bpm / 2) * 2;

/**
 * How a pass went, judged mainly against the player's own recent passes with forgiving floors:
 * 10–15% of notes off is still a pass with minor errors, and a pass that barely resembles the
 * passage is noodling, ignored rather than scored.
 */
export function classifyPass(p: { share: number; pass: number; onTime: boolean; timingMeasured: boolean; recent: readonly number[] }): PassQuality {
  if (p.share < 0.15) return "noodle";
  if (p.share >= p.pass) {
    if (p.onTime) return "clean";
    // right notes whose timing could not be caught, or fell apart grossly: hold for another go
    return "rough";
  }
  if (p.share >= Math.max(0.6, p.pass - 0.15)) return p.onTime || !p.timingMeasured ? "minor" : "rough";
  if (p.share < 0.3) return "lost";
  const form = median(p.recent);
  if (p.share >= 0.5 || (form !== null && p.share >= 0.4 && p.share >= form - 0.1)) return "rough";
  return "falling";
}

function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/** The next tempo after a clean (or minor-error) pass: part of the gap to the ceiling, capped. */
export function gapStep(bpm: number, ceiling: number, fraction: number, top: number): number {
  if (bpm >= ceiling - 1e-9) return fraction >= GAP_CLEAN ? Math.min(top, bpm + ABOVE_STEP) : bpm;
  const cap = Math.min(MAX_STEP, bpm * MAX_STEP_SHARE);
  const step = Math.min((ceiling - bpm) * fraction, cap);
  let next = even(bpm + step);
  if (next <= bpm) next = bpm + 2;
  return Math.max(bpm, Math.min(ceiling, top, next));
}

/** Falling apart twice: a step down of about 8%, at least 2 bpm, never under the floor. */
export function stepDown(bpm: number, floor: number): number {
  return Math.max(floor, Math.min(bpm - 2, even(bpm * DOWN_SHARE)));
}

/** The tempo at which a brand-new phrase has had enough for today. */
export function enoughBpm(songBpm: number): number {
  return songBpm <= ENOUGH_SLOW_BPM ? songBpm : even(songBpm * ENOUGH_SHARE);
}

export interface VisitConfig {
  learning: boolean; // a first visit to a phrase: concludes once it holds up for today
  climbs: boolean; // the exercise has a tempo to work towards
  ceiling: number; // best tempo on this card (today's included), or the song's tempo for new material
  enough: number | null; // learning: two clean passes at or above this
  floor: number; // slowest tempo
  top: number; // fastest tempo a clean pass may lift to (grinding is open-ended up to here)
  canPace: boolean; // has an own-pace phase to fall back to
  drill: boolean; // a scale or technique drill: right notes with broken time call for a slower tempo
}

export interface VisitState {
  heard: number; // passes that were attempts (not silent, not noodling)
  graceUntil: number; // passes up to this one are orientation
  scored: number; // passes counted after orientation
  ceiling: number; // grows with every new high: a re-climb knows where it is going
  best: number | null; // fastest clean pass this visit
  streak: number; // clean passes in a row at or above `enough`
  falling: number;
  lost: number;
  timing: number; // drill passes in a row with right notes and broken time
  shares: number[]; // recent scored passes, for judging against the player's own form
  progressAt: number; // scored pass of the last climb or new high
  progressMs: number; // when that was
  suggested: boolean; // moving on has been suggested since the last progress
  quietUntil: number; // scored pass until which no suggestion is made again (kept at it)
  push: { from: number; until: number } | null;
  pushOfferedAt: number; // scored pass of the last offer, -1 for never
  pushes: number;
  clean: number; // clean passes this visit (orientation included)
  last: PassQuality | null;
}

export function startVisit(config: VisitConfig, now: number): VisitState {
  return {
    heard: 0, graceUntil: ORIENTATION, scored: 0, ceiling: config.ceiling, best: null, streak: 0, falling: 0, lost: 0, timing: 0,
    shares: [], progressAt: 0, progressMs: now, suggested: false, quietUntil: 0, push: null, pushOfferedAt: -1, pushes: 0, clean: 0, last: null,
  };
}

/** After a pause the next passes are orientation again. */
export function afterPause(state: VisitState): VisitState {
  return { ...state, graceUntil: Math.max(state.graceUntil, state.heard + AFTER_PAUSE), falling: 0, lost: 0 };
}

export type VisitAction =
  | { kind: "none" }
  | { kind: "ignore" } // noodling: not an attempt
  | { kind: "settle" } // orientation: counts for nothing
  | { kind: "tempo"; to: number; why: "climb" | "minor" | "down" | "push" | "return" }
  | { kind: "pace" } // mostly wrong twice: back to the player's own pace
  | { kind: "enough" } // a new phrase has had enough for today
  | { kind: "suggest"; reason: "stall" | "fatigue"; bpm: number };

export interface PassInput {
  share: number;
  pass: number; // the card's share for a clean pass
  onTime: boolean;
  timingMeasured: boolean;
  bpm: number; // the tempo the pass was actually played at
  pending: number; // the tempo currently set (differs from `bpm` while a change is still to land)
  now: number;
}

export interface VisitStep {
  state: VisitState;
  quality: PassQuality;
  action: VisitAction;
  bank: boolean; // a clean pass to bank (never during a push)
  push: boolean; // this pass was played during a push: it counts for nothing
  newHigh: boolean;
  offerPush: boolean; // the player is stable: a push can be offered
}

/** One finished pass in time. Pure: returns the next state and what the session should do. */
export function visitPass(config: VisitConfig, state: VisitState, p: PassInput): VisitStep {
  const quality = classifyPass({ share: p.share, pass: p.pass, onTime: p.onTime, timingMeasured: p.timingMeasured, recent: state.shares.slice(-4) });
  const base = { quality, bank: false, push: false, newHigh: false, offerPush: false };
  if (quality === "noodle") return { ...base, state, action: { kind: "ignore" } };
  const s: VisitState = { ...state, heard: state.heard + 1, last: quality, shares: state.shares };

  // a push: mistakes never count, and its passes never set a best; after its time it comes back
  if (s.push) {
    if (p.now >= s.push.until) {
      const from = s.push.from;
      return { ...base, push: true, state: { ...s, push: null, falling: 0, lost: 0, quietUntil: s.scored + 2 }, action: { kind: "tempo", to: from, why: "return" } };
    }
    return { ...base, push: true, state: s, action: { kind: "none" } };
  }

  const inFlight = Math.abs(p.pending - p.bpm) > 1e-6; // a change already decided has not landed yet
  if (quality === "clean") {
    s.clean++;
    s.falling = 0;
    s.lost = 0;
    s.timing = 0;
    const newHigh = s.best === null || p.bpm > s.best;
    if (newHigh) s.best = p.bpm;
    if (s.heard > s.graceUntil) {
      s.scored++;
      s.shares = [...s.shares, p.share].slice(-8);
    }
    s.streak = config.enough !== null && p.bpm >= config.enough - 1e-9 ? s.streak + 1 : 0;
    const enough = config.learning && config.enough !== null && s.streak >= ENOUGH_PASSES;
    let action: VisitAction = { kind: "none" };
    if (enough) action = { kind: "enough" };
    else if (config.climbs && !inFlight) {
      const to = gapStep(p.bpm, s.ceiling, GAP_CLEAN, config.top);
      if (to !== p.bpm) action = { kind: "tempo", to, why: "climb" };
    }
    const progressed = newHigh || action.kind === "tempo";
    if (progressed) {
      s.progressAt = s.scored;
      s.progressMs = p.now;
      s.suggested = false;
    }
    s.ceiling = Math.max(s.ceiling, p.bpm);
    // stable: a clean pass at the top of what this visit has reached, right after another good pass
    const stable = config.climbs && !config.learning && p.bpm >= state.ceiling - 1e-9
      && (state.last === "clean" || state.last === "minor")
      && (s.pushOfferedAt < 0 || s.scored - s.pushOfferedAt >= STALL_PASSES);
    if (stable) s.pushOfferedAt = s.scored;
    return { ...base, state: s, action, bank: true, newHigh, offerPush: stable };
  }

  // orientation: the first passes of a visit (and after a pause) count for nothing, except that a
  // player clearly lost at the slowest tempo may go back to their own pace straight away
  if (s.heard <= s.graceUntil) {
    s.lost = quality === "lost" ? s.lost + 1 : 0;
    if (s.lost >= 2 && config.canPace && p.bpm <= config.floor + 2) return { ...base, state: { ...s, lost: 0 }, action: { kind: "pace" } };
    return { ...base, state: s, action: { kind: "settle" } };
  }

  s.scored++;
  s.shares = [...s.shares, p.share].slice(-8);
  s.streak = 0;
  let action: VisitAction = { kind: "none" };
  const timingBroken = quality === "rough" && p.share >= p.pass && p.timingMeasured && !p.onTime;
  s.timing = config.drill && timingBroken ? s.timing + 1 : 0;
  if (quality === "minor") {
    s.falling = 0;
    s.lost = 0;
    if (config.climbs && !inFlight) {
      const to = gapStep(p.bpm, s.ceiling, GAP_MINOR, config.top);
      if (to !== p.bpm) {
        action = { kind: "tempo", to, why: "minor" };
        s.progressAt = s.scored;
        s.progressMs = p.now;
        s.suggested = false;
      }
    }
  } else if (quality === "rough") {
    s.falling = 0;
    s.lost = 0;
    // a drill whose notes are right but whose time keeps breaking: the tempo is the problem
    if (s.timing >= 2 && p.bpm > config.floor) {
      s.timing = 0;
      action = { kind: "tempo", to: stepDown(p.bpm, config.floor), why: "down" };
    }
  } else if (quality === "falling") {
    s.lost = 0;
    s.falling++;
    if (s.falling >= 2 && p.bpm > config.floor) {
      s.falling = 0;
      action = { kind: "tempo", to: stepDown(p.bpm, config.floor), why: "down" };
    }
  } else if (quality === "lost") {
    s.falling = 0;
    s.lost++;
    if (s.lost >= 2) {
      s.lost = 0;
      if (config.canPace) action = { kind: "pace" };
      else if (p.bpm > config.floor) action = { kind: "tempo", to: stepDown(p.bpm, config.floor), why: "down" };
    }
  }

  // a long fight without progress, or tiring: suggest moving on, once, and never force it
  if (action.kind === "none" && !s.suggested && s.scored >= s.quietUntil) {
    const stalled = s.scored - s.progressAt >= STALL_PASSES && p.now - s.progressMs >= STALL_MS;
    const recent = s.shares.slice(-3);
    const earlier = s.shares.slice(0, -3);
    const tiring = recent.length === 3 && earlier.length >= 3 && mean(recent) < Math.max(...earlier) - 0.2;
    if (stalled || tiring) {
      s.suggested = true;
      action = { kind: "suggest", reason: stalled ? "stall" : "fatigue", bpm: s.best ?? p.bpm };
    }
  }
  return { ...base, state: s, action };
}

const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

/** The player chose to keep at it: no suggestion for a while. */
export function keepAtIt(state: VisitState): VisitState {
  return { ...state, suggested: false, quietUntil: state.scored + STALL_PASSES };
}

/** Start a push about 10% above the stable tempo, for about 30 seconds. */
export function startPush(config: VisitConfig, state: VisitState, bpm: number, now: number): { state: VisitState; to: number } {
  const to = Math.min(config.top, Math.max(bpm + 2, even(bpm * PUSH_SHARE)));
  return { state: { ...state, push: { from: bpm, until: now + PUSH_MS }, pushes: state.pushes + 1 }, to };
}

/** The player stays on a learning card past "enough": it becomes open-ended. */
export function stay(config: VisitConfig): VisitConfig {
  return { ...config, learning: false };
}
