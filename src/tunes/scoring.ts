import { mod } from "../musicTheory";

/** Pitch policy is the same in timed playback and the own-pace follower: exact, or any octave. */
export const matchesPitch = (heard: number, written: number, anyOctave: boolean): boolean =>
  anyOctave ? mod(heard) === mod(written) : heard === written;

export interface PitchSample {
  t: number;
  midi: number | null;
  onset: number | null; // the beginning of a stable note, rather than another frame of its ring
}

export interface PitchWindow {
  midi: number;
  any?: readonly number[]; // improvisation accepts a ringing chord tone
  anyOctave: boolean;
  start: number;
  end: number;
  first: boolean;
  last: boolean;
  before: number | null;
  previousStart?: number | null;
  after?: number | null;
  nextStart?: number | null;
  lag: number;
}

/** Ties are already one timeline target. A second untied copy of a note needs a new beginning. */
export function judgePitch(samples: readonly PitchSample[], p: PitchWindow): { hit: boolean; wrong: number | null; offset: number | null } {
  const repeated = !p.any && p.before !== null && matchesPitch(p.before, p.midi, p.anyOctave);
  const repeatsNext = !p.any && p.after !== null && p.after !== undefined && matchesPitch(p.after, p.midi, p.anyOctave);
  const edge = p.start - (p.first ? 320 : 200);
  // Phase tolerance cannot give neighbouring targets ownership of the same attack.
  const lo = (p.previousStart !== null && p.previousStart !== undefined ? Math.max(edge, (p.previousStart + p.start) / 2) : edge) + p.lag;
  const end = p.end + (p.last ? 320 : 80);
  const exclusiveEnd = p.nextStart !== null && p.nextStart !== undefined;
  const hi = (exclusiveEnd ? Math.min(end, (p.start + p.nextStart!) / 2) : end) + p.lag;
  const within = (at: number) => at >= lo && (exclusiveEnd ? at < hi : at <= hi);
  const fits = (midi: number) => p.any ? p.any.includes(mod(midi)) : matchesPitch(midi, p.midi, p.anyOctave);
  const onset = samples.find((x) => x.midi !== null && fits(x.midi) && x.onset !== null && within(x.onset));
  const found = onset ?? (!repeated && !repeatsNext ? samples.find((x) => x.midi !== null && within(x.t) && fits(x.midi)) : undefined);
  if (found) return { hit: true, wrong: null, offset: onset?.onset !== null && onset?.onset !== undefined ? onset.onset - p.lag - p.start : null };
  const count = new Map<number, number>();
  for (const x of samples) {
    if (x.midi !== null && x.t >= lo && x.t <= hi && (p.before === null || mod(x.midi) !== mod(p.before))) count.set(x.midi, (count.get(x.midi) ?? 0) + 1);
  }
  const top = [...count].sort((a, b) => b[1] - a[1])[0];
  return { hit: false, wrong: top && top[1] >= 2 ? top[0] : null, offset: null };
}

export interface TimingFit {
  n: number;
  offset: number; // raw median alignment, ms; never a learned hardware latency
  spread: number; // RMS distance from that alignment, ms
  drift: number; // fitted change in offset from the first to last measured attack, ms
  driftError: number; // standard error of that drift from scatter around the fitted line, ms
}

/** Keep missing positions and temporal order: sorting the offsets would conceal tempo drift. */
export function fitTiming(offsets: readonly (number | null)[]): TimingFit | null {
  const heard = offsets.flatMap((offset, i) => offset !== null && Number.isFinite(offset) ? [{ offset, i }] : []);
  if (!heard.length) return null;
  const ordered = heard.map((x) => x.offset).sort((a, b) => a - b);
  const n = heard.length;
  const offset = (ordered[(n - 1) >> 1] + ordered[n >> 1]) / 2;
  const spread = Math.sqrt(heard.reduce((sum, x) => sum + (x.offset - offset) ** 2, 0) / n);
  const meanIndex = heard.reduce((sum, x) => sum + x.i, 0) / n;
  const meanOffset = heard.reduce((sum, x) => sum + x.offset, 0) / n;
  const variance = heard.reduce((sum, x) => sum + (x.i - meanIndex) ** 2, 0);
  const slope = variance ? heard.reduce((sum, x) => sum + (x.i - meanIndex) * (x.offset - meanOffset), 0) / variance : 0;
  const span = heard[n - 1].i - heard[0].i;
  const residual = n > 2 ? Math.sqrt(heard.reduce((sum, x) => sum + (x.offset - meanOffset - slope * (x.i - meanIndex)) ** 2, 0) / (n - 2)) : 0;
  return { n, offset, spread, drift: slope * span, driftError: variance ? residual * span / Math.sqrt(variance) : 0 };
}

/**
 * Realistic human scatter limit (ms RMS), widening gently with slower tempos and never squeezing
 * fast 16th-note runs below realistic human + pick-detection resolution (~38 ms).
 * When a hardware timing audit measured a pipeline noise floor, it adds in quadrature so
 * measurement noise is never blamed on the player.
 */
export const timingTolerance = (beatMs: number, spacingMs = beatMs, noiseFloorMs = 0): number => {
  const beatLimit = Math.max(40, Math.min(72, beatMs * 0.12));
  const spacingLimit = Math.max(38, spacingMs * 0.28);
  const base = Math.min(beatLimit, spacingLimit);
  return noiseFloorMs > 0 ? Math.hypot(base, noiseFloorMs) : base;
};

/** Stay well inside a neighbouring attack, symmetrically early/late; never wrap a whole beat. */
export const timingPhaseLimit = (beatMs: number, spacingMs = beatMs): number => Math.min(200, beatMs * 0.3, spacingMs * 0.45);

export type ScatterBand = "tight" | "human" | "loose" | "gross" | "unmeasured";

export interface TimingAssessOptions {
  /** Audited measurement noise floor (ms RMS) for the active hardware setup. */
  noiseFloorMs?: number;
  /** True when the active pipeline is trusted (AudioWorklet or tight self-test). Defaults to true. */
  trusted?: boolean;
}

export interface TimingAssessment {
  fit: TimingFit | null;
  /** Strict steady-timing pass (scatter, drift, and phase all within tolerance). */
  ready: boolean;
  /** True once enough middle attacks were caught to evaluate timing. */
  measured: boolean;
  /**
   * True only for gross timing breakdown (lost the beat, phase out of bounds, catastrophic scatter,
   * or severe sustained drift). When timing is untrusted, sessions steer only on `grossError` and
   * keep fine scatter informational.
   */
  grossError: boolean;
  /** Convenience gate for session tempo steering: `ready` when trusted, `!grossError` when untrusted. */
  steeringPass: boolean;
  trusted: boolean;
  scatterBand: ScatterBand;
  limitMs: number;
}

/**
 * Edge notes stay forgiving. A constant alignment is separate from unevenness and tempo drift.
 * An attack the onset detector missed (a slur, a ringing repeat) is a detection gap, not a timing
 * error, so 60% of the middle attacks suffice. Drift counts only beyond its own measurement noise.
 */
export function assessTiming(
  offsets: readonly (number | null)[],
  bpm: number,
  spacingMs = 60000 / bpm,
  opts: TimingAssessOptions = {},
): TimingAssessment {
  const trusted = opts.trusted ?? true;
  const noiseFloorMs = Math.max(0, opts.noiseFloorMs ?? 0);
  const middle = offsets.length >= 5 ? offsets.slice(1, -1) : offsets;
  const fit = fitTiming(middle);
  if (!fit || !Number.isFinite(bpm) || bpm <= 0 || !Number.isFinite(spacingMs) || spacingMs <= 0) {
    return { fit, ready: false, measured: false, grossError: false, steeringPass: false, trusted, scatterBand: "unmeasured", limitMs: 0 };
  }
  const beatMs = 60000 / bpm;
  const limit = timingTolerance(beatMs, spacingMs, noiseFloorMs);
  // A very short card can retain its centred timing policy, but cannot establish an offset.
  const phase = fit.n >= 3 ? timingPhaseLimit(beatMs, spacingMs) : Math.min(limit, timingPhaseLimit(beatMs, spacingMs));
  const enough = fit.n >= Math.min(3, middle.length) && fit.n >= middle.length * 0.6;
  const spreadOk = fit.spread <= limit;
  const driftOk = Math.abs(fit.drift) <= Math.max(limit, 2 * fit.driftError);
  const phaseOk = Math.abs(fit.offset) <= phase;
  const ready = enough && spreadOk && driftOk && phaseOk;

  const baseGross = Math.max(85, Math.min(110, limit * 1.8));
  const grossScatterLimit = noiseFloorMs > 0 ? Math.hypot(baseGross, noiseFloorMs) : baseGross;
  const grossDriftLimit = Math.max(85, limit * 1.6, 2.5 * fit.driftError);
  const grossError = enough && (
    !phaseOk ||
    fit.spread > grossScatterLimit ||
    Math.abs(fit.drift) > grossDriftLimit
  );

  let scatterBand: ScatterBand = "unmeasured";
  if (enough) {
    if (grossError) scatterBand = "gross";
    else if (fit.spread <= limit * 0.6 && driftOk) scatterBand = "tight";
    else if (ready) scatterBand = "human";
    else scatterBand = "loose";
  }

  return {
    fit,
    ready,
    measured: enough,
    grossError,
    steeringPass: enough && (trusted ? ready : !grossError),
    trusted,
    scatterBand,
    limitMs: Math.round(limit * 10) / 10,
  };
}

/** The legacy measured flag does not turn observed alignment into a player-timing verdict. */
export function timingReady(offsets: readonly (number | null)[], bpm: number, _measured?: boolean, spacingMs?: number): boolean {
  return assessTiming(offsets, bpm, spacingMs).ready;
}

export type TimingPatternKind = "early-after-rest" | "rushed-subdivision" | "rushing-drift" | "dragging-drift";

export interface TimingPattern {
  kind: TimingPatternKind;
  magnitudeMs: number;
  count: number;
}

export interface TimedNoteContext {
  offsetMs: number | null;
  /** True when a rest preceded this note. */
  afterRest?: boolean;
  /** Inter-onset duration to the next note, in ms. */
  spacingMs?: number;
}

/**
 * Detects structured, repeatable timing patterns (early entries after rests, rushed subdivisions,
 * or sustained rushing/dragging drift) so rhythm drills are prescribed ONLY for real patterns —
 * never for random scatter.
 */
export function detectTimingPatterns(notes: readonly TimedNoteContext[], beatMs: number, fit?: TimingFit | null): TimingPattern[] {
  const valid = notes.filter((n): n is TimedNoteContext & { offsetMs: number } => n.offsetMs !== null && Number.isFinite(n.offsetMs));
  if (valid.length < 4 || !Number.isFinite(beatMs) || beatMs <= 0) return [];
  const f = fit ?? fitTiming(notes.map((n) => n.offsetMs));
  if (!f) return [];
  const out: TimingPattern[] = [];

  // 1. Sustained rushing or dragging drift well beyond measurement error
  const driftFloor = Math.max(55, beatMs * 0.12, 2.5 * f.driftError);
  if (Math.abs(f.drift) > driftFloor) {
    out.push({
      kind: f.drift < 0 ? "rushing-drift" : "dragging-drift",
      magnitudeMs: Math.round(Math.abs(f.drift)),
      count: f.n,
    });
  }

  // 2. Repeated early entries immediately after rests
  const postRest = valid.filter((n) => n.afterRest);
  const nonRest = valid.filter((n) => !n.afterRest);
  if (postRest.length >= 2 && nonRest.length >= 2) {
    const meanRest = postRest.reduce((s, n) => s + n.offsetMs, 0) / postRest.length;
    const meanOther = nonRest.reduce((s, n) => s + n.offsetMs, 0) / nonRest.length;
    const delta = meanRest - meanOther;
    if (delta <= -30) {
      out.push({ kind: "early-after-rest", magnitudeMs: Math.round(Math.abs(delta)), count: postRest.length });
    }
  }

  // 3. Rushed fast subdivisions (notes shorter than half a beat consistently ahead of slower notes)
  const fast = valid.filter((n) => n.spacingMs !== undefined && n.spacingMs < beatMs * 0.55);
  const slow = valid.filter((n) => n.spacingMs !== undefined && n.spacingMs >= beatMs * 0.75);
  if (fast.length >= 3 && slow.length >= 2) {
    const meanFast = fast.reduce((s, n) => s + n.offsetMs, 0) / fast.length;
    const meanSlow = slow.reduce((s, n) => s + n.offsetMs, 0) / slow.length;
    const delta = meanFast - meanSlow;
    if (delta <= -25) {
      out.push({ kind: "rushed-subdivision", magnitudeMs: Math.round(Math.abs(delta)), count: fast.length });
    }
  }

  return out;
}
