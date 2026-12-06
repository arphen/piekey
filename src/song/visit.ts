// One visit to an exercise in time with the band, as pure rules (useSession wires them in).
//
// Tempo adapts around the player's target accuracy (the edge between order and chaos):
// - Clean passes close ~20% of the gap to the ceiling, strictly capped at min(6 bpm, 10% of
//   current tempo) so jumps stay calm and never kick the player into unstable territory.
// - Minor-error passes hold tempo rather than pushing faster on mistakes.
// - After any non-clean scored pass or an automatic step-down, consecutive clean passes are
//   required before climbing again (2 in balanced mode, 3 in strict precision mode).
// - Manual slow-downs pull the visit ceiling down and hold at the chosen tempo until the player
//   proves stability there (3–4 consecutive clean passes), then edge up gently (+2 bpm).
// - Brief stumbles are absorbed; sustained discomfort (consecutive missed-note rough passes, or
//   falling apart twice) eases the tempo down ~8% without nagging questions.
// - When cruising cleanly at/above ceiling (outside strict precision mode), the engine weaves in a
//   brief 2-pass stretch (+6–8%, max +8 bpm) where mistakes never count: nailing both passes keeps
//   the new speed, otherwise it returns seamlessly to the clean groove.

export type PassQuality = "clean" | "minor" | "rough" | "falling" | "lost" | "noodle";

export const DEFAULT_TARGET_ACCURACY = 0.9;
export const MIN_TARGET_ACCURACY = 0.75;
export const MAX_TARGET_ACCURACY = 0.98;

export const GAP_CLEAN = 0.2; // share of the gap to the ceiling a clean pass closes
export const GAP_MINOR = 0; // minor errors hold tempo rather than pushing into unstable territory
export const ABOVE_STEP = 2; // bpm per clean pass above the ceiling
export const MAX_STEP = 6; // never more than this in one step
export const MAX_STEP_SHARE = 0.1; // ... nor more than this share of the current tempo
export const CONFIRM_CLEANS = 2; // default clean passes in a row to climb again after a struggle or step-down
export const MANUAL_HOLD_CLEANS = 3; // default clean passes in a row after the player manually slows down
export const DOWN_SHARE = 0.92; // easing down: about 8% slower
export const ORIENTATION = 3; // passes at the start of a visit that count for nothing unless clean
export const AFTER_PAUSE = 2; // ... and after a pause
export const BURST_SHARE = 0.08; // organic stretch: about 6–8% above the clean groove
export const BURST_MAX_STEP = 8; // ... never more than +8 bpm
export const BURST_PASSES = 2; // passes per organic stretch before keeping or returning
export const BURST_COOLDOWN = 6; // passes before another organic stretch may trigger
export const ENOUGH_SHARE = 0.7; // a new phrase has had enough once it holds at this share of the song's tempo
export const ENOUGH_SLOW_BPM = 72; // a song this slow or slower: the song's own tempo
export const ENOUGH_PASSES = 2;

const even = (bpm: number) => Math.round(bpm / 2) * 2;
const floorEven = (bpm: number) => Math.floor(bpm / 2) * 2;

export function clampTargetAccuracy(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_TARGET_ACCURACY;
  return Math.round(Math.min(MAX_TARGET_ACCURACY, Math.max(MIN_TARGET_ACCURACY, value)) * 100) / 100;
}

/** Map a card's base pass threshold and the player's target accuracy to the clean bar for a pass. */
export function effectivePass(cardPass: number, targetAccuracy?: number): number {
  const t = clampTargetAccuracy(targetAccuracy);
  if (cardPass < 0.78) return Math.round(Math.min(0.95, Math.max(0.5, cardPass + (t - DEFAULT_TARGET_ACCURACY))) * 100) / 100;
  return t;
}

export interface AccuracyPolicy {
  cruisingCleans: number; // clean passes to climb when cruising smoothly
  confirmCleans: number; // clean passes in a row after a non-clean scored pass or auto step-down
  manualHoldCleans: number; // clean passes in a row after the player manually slows down
  roughDown: number; // consecutive missed-note rough/falling passes before easing down
  burstAfter: number | null; // consecutive clean passes at/above ceiling before an organic 2-pass stretch (null = off)
}

/** How tightly the tempo controller guards precision vs. leans into stretch, derived from target accuracy. */
export function accuracyPolicy(targetAccuracy?: number): AccuracyPolicy {
  const t = clampTargetAccuracy(targetAccuracy);
  if (t >= 0.94) return { cruisingCleans: 2, confirmCleans: 3, manualHoldCleans: 4, roughDown: 2, burstAfter: null };
  if (t <= 0.85) return { cruisingCleans: 1, confirmCleans: 2, manualHoldCleans: 2, roughDown: 4, burstAfter: 3 };
  return { cruisingCleans: 1, confirmCleans: CONFIRM_CLEANS, manualHoldCleans: MANUAL_HOLD_CLEANS, roughDown: 3, burstAfter: 4 };
}

/**
 * How a pass went, judged against the clean threshold with forgiving floors:
 * up to ~12% below clean is minor (hold tempo), and a pass that barely resembles the passage is
 * noodling, ignored rather than scored.
 */
export function classifyPass(p: { share: number; pass: number; onTime: boolean; timingMeasured: boolean; recent: readonly number[] }): PassQuality {
  if (p.share < 0.15) return "noodle";
  if (p.share >= p.pass) {
    if (p.onTime) return "clean";
    // right notes whose timing could not be caught, or fell apart grossly: hold (drills step down if repeated)
    return "rough";
  }
  if (p.share >= Math.max(0.6, p.pass - 0.12)) return p.onTime || !p.timingMeasured ? "minor" : "rough";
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

/** The next tempo after a clean pass: part of the gap to the ceiling, strictly capped. */
export function gapStep(bpm: number, ceiling: number, fraction: number, top: number): number {
  if (fraction <= 0) return bpm;
  if (bpm >= ceiling - 1e-9) return fraction >= GAP_CLEAN ? Math.min(top, bpm + ABOVE_STEP) : bpm;
  const cap = Math.min(MAX_STEP, bpm * MAX_STEP_SHARE);
  const step = Math.min((ceiling - bpm) * fraction, cap);
  let next = floorEven(bpm + step);
  if (next <= bpm) next = bpm + 2;
  return Math.max(bpm, Math.min(ceiling, top, next));
}

/** Easing down when uncomfortable: about 8% slower, at least 2 bpm, never under the floor. */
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
  targetAccuracy?: number; // 0.75..0.98 (default 0.90): steers climb confirmation, ease-down and stretch bursts
}

export interface StretchBurst {
  from: number;
  to: number;
  passes: number;
  clean: number;
}

export interface VisitState {
  heard: number; // passes that were attempts (not silent, not noodling)
  graceUntil: number; // passes up to this one are orientation
  scored: number; // passes counted after orientation
  ceiling: number; // grows with every new high, lowered if the player manually slows down
  best: number | null; // fastest clean pass this visit
  streak: number; // clean passes in a row at or above `enough`
  falling: number;
  rough: number; // consecutive missed-note rough/falling passes
  lost: number;
  timing: number; // drill passes in a row with right notes and broken time
  shares: number[]; // recent scored passes, for judging against the player's own form
  push: StretchBurst | null;
  ceilingStreak: number; // consecutive clean passes at/above ceiling outside bursts/manual hold
  burstCooldown: number; // scored passes until another organic stretch may trigger
  pushes: number;
  clean: number; // clean passes this visit (orientation included)
  last: PassQuality | null;
  tempoAt: number | null; // tempo that `unsettled`, `manualHold` and `cleanRun` belong to
  unsettled: boolean; // had a non-clean scored pass or auto step-down here: confirm before climbing
  manualHold: boolean; // player manually slowed down here: hold until solidly clean, then climb gently
  cleanRun: number; // consecutive clean passes at `tempoAt`
}

export function startVisit(config: VisitConfig, now: number): VisitState {
  void now;
  return {
    heard: 0, graceUntil: ORIENTATION, scored: 0, ceiling: config.ceiling, best: null, streak: 0,
    falling: 0, rough: 0, lost: 0, timing: 0, shares: [],
    push: null, ceilingStreak: 0, burstCooldown: 0, pushes: 0, clean: 0, last: null,
    tempoAt: null, unsettled: false, manualHold: false, cleanRun: 0,
  };
}

/** After a pause the next passes are orientation again. */
export function afterPause(state: VisitState): VisitState {
  return { ...state, graceUntil: Math.max(state.graceUntil, state.heard + AFTER_PAUSE), falling: 0, rough: 0, lost: 0, cleanRun: 0, ceilingStreak: 0 };
}

/**
 * The player moved the tempo by hand. Slowing down pulls the visit ceiling down and holds at the
 * chosen speed until solidly clean (so one good pass never snaps them back to a fast tempo).
 */
export function manualTempo(state: VisitState, to: number, delta: number): VisitState {
  const base: VisitState = {
    ...state,
    push: null,
    falling: 0,
    rough: 0,
    lost: 0,
    timing: 0,
    cleanRun: 0,
    ceilingStreak: 0,
    tempoAt: to,
  };
  if (delta < 0) {
    return {
      ...base,
      ceiling: Math.min(state.ceiling, to),
      manualHold: true,
      unsettled: true,
      burstCooldown: BURST_COOLDOWN,
    };
  }
  return {
    ...base,
    ceiling: Math.max(state.ceiling, to),
    manualHold: false,
    unsettled: false,
  };
}

export type VisitAction =
  | { kind: "none" }
  | { kind: "ignore" } // noodling: not an attempt
  | { kind: "settle" } // orientation: counts for nothing
  | { kind: "tempo"; to: number; why: "climb" | "down" | "push" | "return" }
  | { kind: "pace" } // mostly wrong twice: back to the player's own pace
  | { kind: "enough" }; // a new phrase has had enough for today

export interface PassInput {
  share: number;
  pass: number; // the card's effective share for a clean pass
  onTime: boolean;
  timingMeasured: boolean;
  bpm: number; // the tempo the pass was actually played at
  pending: number; // the tempo currently set (differs from `bpm` while a change is still to land)
  now: number;
  targetAccuracy?: number; // overrides config.targetAccuracy when changed live in Settings
}

export interface VisitStep {
  state: VisitState;
  quality: PassQuality;
  action: VisitAction;
  bank: boolean; // a clean pass to bank (never an uncompleted stretch)
  push: boolean; // this pass was played during a stretch burst (mistakes never penalize)
  newHigh: boolean;
}

/** One finished pass in time. Pure: returns the next state and what the session should do. */
export function visitPass(config: VisitConfig, state: VisitState, p: PassInput): VisitStep {
  const policy = accuracyPolicy(p.targetAccuracy ?? config.targetAccuracy);
  const quality = classifyPass({ share: p.share, pass: p.pass, onTime: p.onTime, timingMeasured: p.timingMeasured, recent: state.shares.slice(-4) });
  const base = { quality, bank: false, push: false, newHigh: false };
  if (quality === "noodle") return { ...base, state, action: { kind: "ignore" } };
  const s: VisitState = { ...state, heard: state.heard + 1, last: quality, shares: state.shares };
  const inFlight = Math.abs(p.pending - p.bpm) > 1e-6; // a change already decided has not landed yet

  // An organic 2-pass stretch: mistakes never penalize. Nailing both passes keeps the new speed;
  // otherwise the tempo returns seamlessly to the clean groove.
  if (s.push) {
    if (inFlight || Math.abs(p.bpm - s.push.to) > 1e-6) {
      return { ...base, push: true, state: s, action: { kind: "none" } };
    }
    const nextBurst: StretchBurst = {
      ...s.push,
      passes: s.push.passes + 1,
      clean: s.push.clean + (quality === "clean" ? 1 : 0),
    };
    if (nextBurst.passes < BURST_PASSES) {
      return { ...base, push: true, state: { ...s, push: nextBurst }, action: { kind: "none" } };
    }
    if (nextBurst.clean >= BURST_PASSES) {
      const newHigh = s.best === null || p.bpm > s.best;
      if (newHigh) s.best = p.bpm;
      s.clean++;
      s.ceiling = Math.max(s.ceiling, p.bpm);
      s.push = null;
      s.burstCooldown = BURST_COOLDOWN;
      s.ceilingStreak = 0;
      s.tempoAt = p.bpm;
      s.unsettled = false;
      s.manualHold = false;
      s.cleanRun = 0;
      return { ...base, push: false, bank: true, newHigh, state: s, action: { kind: "none" } };
    }
    const from = s.push.from;
    return {
      ...base,
      push: true,
      state: {
        ...s,
        push: null,
        burstCooldown: BURST_COOLDOWN,
        ceilingStreak: 0,
        falling: 0,
        rough: 0,
        lost: 0,
        timing: 0,
        tempoAt: from,
        unsettled: false,
        cleanRun: 0,
      },
      action: { kind: "tempo", to: from, why: "return" },
    };
  }

  if (!inFlight) {
    if (s.tempoAt === null) s.tempoAt = p.bpm;
    else if (Math.abs(p.bpm - s.tempoAt) > 1e-6) {
      s.tempoAt = p.bpm;
      s.unsettled = false;
      s.manualHold = false;
      s.cleanRun = 0;
      s.ceilingStreak = 0;
    }
  }

  if (quality === "clean") {
    s.clean++;
    s.falling = 0;
    s.rough = 0;
    s.lost = 0;
    s.timing = 0;
    if (!inFlight) {
      s.cleanRun++;
      if (s.burstCooldown > 0) s.burstCooldown--;
      if (!s.manualHold && p.bpm >= state.ceiling - 1e-9) s.ceilingStreak++;
      else s.ceilingStreak = 0;
    }
    const newHigh = s.best === null || p.bpm > s.best;
    if (newHigh) s.best = p.bpm;
    if (s.heard > s.graceUntil) {
      s.scored++;
      s.shares = [...s.shares, p.share].slice(-8);
    }
    s.streak = config.enough !== null && p.bpm >= config.enough - 1e-9 ? s.streak + 1 : 0;
    const enough = config.learning && config.enough !== null && s.streak >= ENOUGH_PASSES;
    const needCleans = s.manualHold ? policy.manualHoldCleans : s.unsettled ? policy.confirmCleans : policy.cruisingCleans;
    let action: VisitAction = { kind: "none" };
    if (enough) {
      action = { kind: "enough" };
    } else if (config.climbs && !inFlight && s.cleanRun >= needCleans) {
      const canBurst = policy.burstAfter !== null
        && !config.learning
        && !s.manualHold
        && s.burstCooldown <= 0
        && p.bpm >= state.ceiling - 1e-9
        && p.bpm < config.top
        && s.ceilingStreak >= policy.burstAfter;
      if (canBurst) {
        const step = Math.min(BURST_MAX_STEP, Math.max(4, floorEven(p.bpm * BURST_SHARE)));
        const to = Math.min(config.top, p.bpm + step);
        if (to > p.bpm) {
          action = { kind: "tempo", to, why: "push" };
          s.push = { from: p.bpm, to, passes: 0, clean: 0 };
          s.pushes++;
          s.ceilingStreak = 0;
          s.unsettled = false;
          s.cleanRun = 0;
          s.tempoAt = to;
        }
      }
      if (action.kind === "none") {
        const to = gapStep(p.bpm, s.ceiling, GAP_CLEAN, config.top);
        if (to !== p.bpm) {
          action = { kind: "tempo", to, why: "climb" };
          s.manualHold = false;
          s.unsettled = false;
          s.cleanRun = 0;
          s.tempoAt = to;
        }
      }
    }
    s.ceiling = Math.max(s.ceiling, p.bpm);
    return { ...base, state: s, action, bank: true, newHigh };
  }

  // orientation: the first passes of a visit (and after a pause) count for nothing, except that a
  // player clearly lost at the slowest tempo may go back to their own pace straight away
  if (s.heard <= s.graceUntil) {
    s.cleanRun = 0;
    s.ceilingStreak = 0;
    s.lost = quality === "lost" ? s.lost + 1 : 0;
    if (s.lost >= 2 && config.canPace && p.bpm <= config.floor + 2) return { ...base, state: { ...s, lost: 0 }, action: { kind: "pace" } };
    return { ...base, state: s, action: { kind: "settle" } };
  }

  s.scored++;
  s.shares = [...s.shares, p.share].slice(-8);
  s.streak = 0;
  if (!inFlight) {
    s.cleanRun = 0;
    s.ceilingStreak = 0;
    s.unsettled = true;
    if (s.burstCooldown > 0) s.burstCooldown--;
  }
  let action: VisitAction = { kind: "none" };
  const timingBroken = quality === "rough" && p.share >= p.pass && p.timingMeasured && !p.onTime;
  const notesRough = (quality === "rough" && p.share < p.pass) || quality === "falling";
  s.timing = config.drill && timingBroken ? s.timing + 1 : 0;
  s.rough = notesRough ? s.rough + 1 : 0;
  const drop = () => {
    const to = stepDown(p.bpm, config.floor);
    s.unsettled = true;
    s.cleanRun = 0;
    s.ceilingStreak = 0;
    s.falling = 0;
    s.rough = 0;
    s.lost = 0;
    s.timing = 0;
    s.tempoAt = to;
    action = { kind: "tempo", to, why: "down" };
  };
  if (quality === "minor") {
    s.falling = 0;
    s.lost = 0;
  } else if (quality === "rough") {
    s.falling = 0;
    s.lost = 0;
    // drills with broken time twice, or sustained missed-note discomfort, ease down smoothly
    if ((s.timing >= 2 || (config.climbs && s.rough >= policy.roughDown)) && p.bpm > config.floor) drop();
  } else if (quality === "falling") {
    s.lost = 0;
    s.falling++;
    if ((s.falling >= 2 || (config.climbs && s.rough >= policy.roughDown)) && p.bpm > config.floor) drop();
  } else if (quality === "lost") {
    s.falling = 0;
    s.lost++;
    if (s.lost >= 2) {
      s.lost = 0;
      if (config.canPace) action = { kind: "pace" };
      else if (p.bpm > config.floor) drop();
    }
  }
  return { ...base, state: s, action };
}

/** The player stays on a learning card past "enough": it becomes open-ended. */
export function stay(config: VisitConfig): VisitConfig {
  return { ...config, learning: false };
}
