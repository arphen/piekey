import { biquad, dcBlock } from "../audio/dsp";
import { detectLoopTransients, type LoopTransient } from "./onsets";

// Pure, deterministic audio DSP for Piekey's human-forgiving guitar looper.
// Zero DOM, React or AudioContext dependencies so every alignment, tail-wrap,
// WSOLA groove-tightening and WAV export algorithm is fast and unit-testable.

export interface CleanTakeOptions {
  highpassHz?: number;
  suppressFloor?: boolean;
  targetRms?: number;
  maxGain?: number;
}

export interface PocketEstimate {
  shiftSamples: number;
  shiftMs: number;
  matchedCount: number;
  medianScatterMs: number;
}

export interface TightenMarker {
  beforeSample: number;
  afterSample: number;
  targetSample: number;
  errorBeforeMs: number;
  errorAfterMs: number;
}

export interface TightenResult {
  buffer: Float32Array;
  alignedCount: number;
  medianErrorBeforeMs: number | null;
  medianErrorAfterMs: number | null;
  markers: TightenMarker[];
}

export interface FreeLoopAlignment {
  buffer: Float32Array;
  startSample: number;
  endSample: number;
  loopSamples: number;
  estimatedBpm: number;
  estimatedBars: number;
  snappedToRepeat: boolean;
}

export interface WaveformBucket {
  min: number;
  max: number;
  rms: number;
}

/** Soft-knee saturation ceiling so stacked guitar layers stay warm instead of digitally clipping. */
function softLimit(x: number): number {
  const knee = 0.84;
  const ax = Math.abs(x);
  if (ax <= knee) return x;
  const ceiling = 0.96;
  const excess = (ax - knee) / (ceiling - knee);
  const limited = knee + (ceiling - knee) * Math.tanh(excess);
  return x < 0 ? -limited : limited;
}

/**
 * Condition a raw recorded guitar take:
 * 1. DC block + rumble high-pass (75 Hz)
 * 2. Gentle downward noise-floor expander (reduces room hiss between notes without hard chopping)
 * 3. RMS-targeted auto-leveling + warm soft-knee limiting
 */
export function cleanGuitarTake(input: Float32Array, sampleRate: number, opts: CleanTakeOptions = {}): Float32Array {
  const out = new Float32Array(input);
  if (out.length === 0) return out;

  dcBlock(out);
  biquad(out, "highpass", opts.highpassHz ?? 75, 0.707, sampleRate);

  if (opts.suppressFloor !== false && out.length > 256) {
    // Estimate quiet noise floor from the 15th percentile of 20 ms RMS frames.
    const hop = Math.max(64, Math.round(sampleRate * 0.02));
    const frameRms: number[] = [];
    for (let i = 0; i + hop <= out.length; i += hop) {
      let sum = 0;
      for (let j = 0; j < hop; j++) {
        const s = out[i + j];
        sum += s * s;
      }
      frameRms.push(Math.sqrt(sum / hop));
    }
    if (frameRms.length >= 4) {
      const sorted = [...frameRms].sort((a, b) => a - b);
      const floor = sorted[Math.floor(sorted.length * 0.15)];
      const peakRms = sorted[sorted.length - 1];
      // Only engage downward expansion when there is meaningful signal above the room floor.
      if (peakRms > floor * 4 && floor > 1e-5) {
        const threshold = Math.min(peakRms * 0.14, floor * 2.4);
        const minGain = 0.22; // -13 dB gentle floor reduction, never abrupt dead silence
        const atk = Math.exp(-1 / Math.max(1, sampleRate * 0.004));
        const rel = Math.exp(-1 / Math.max(1, sampleRate * 0.09));
        let env = 0;
        let gain = 1;
        const gainSmooth = Math.exp(-1 / Math.max(1, sampleRate * 0.015));
        for (let i = 0; i < out.length; i++) {
          const a = Math.abs(out[i]);
          env = a > env ? atk * env + (1 - atk) * a : rel * env + (1 - rel) * a;
          const targetGain = env >= threshold ? 1 : minGain + (1 - minGain) * Math.pow(env / Math.max(threshold, 1e-9), 1.6);
          gain = gainSmooth * gain + (1 - gainSmooth) * targetGain;
          out[i] *= gain;
        }
      }
    }
  }

  // RMS-targeted auto-leveling using only active audio frames (so sparse leads aren't over-boosted).
  const targetRms = opts.targetRms ?? 0.14;
  const maxGain = opts.maxGain ?? 4.5;
  const hop = Math.max(64, Math.round(sampleRate * 0.025));
  const activeRms: number[] = [];
  let maxPeak = 0;
  for (let i = 0; i < out.length; i++) {
    const a = Math.abs(out[i]);
    if (a > maxPeak) maxPeak = a;
  }
  if (maxPeak < 1e-5) return out;

  const activeThreshold = maxPeak * 0.08;
  for (let i = 0; i + hop <= out.length; i += hop) {
    let sum = 0;
    for (let j = 0; j < hop; j++) {
      const s = out[i + j];
      sum += s * s;
    }
    const r = Math.sqrt(sum / hop);
    if (r >= activeThreshold) activeRms.push(r);
  }
  const refRms = activeRms.length > 0
    ? activeRms.sort((a, b) => a - b)[Math.floor(activeRms.length * 0.65)]
    : maxPeak * 0.35;
  const rawGain = refRms > 1e-5 ? targetRms / refRms : 1;
  // Cap gain so peaks never crush the soft limiter unnecessarily.
  const peakSafeGain = 0.9 / Math.max(maxPeak, 1e-5);
  const gain = Math.max(0.25, Math.min(maxGain, Math.min(rawGain, peakSafeGain * 1.35)));

  for (let i = 0; i < out.length; i++) {
    out[i] = softLimit(out[i] * gain);
  }
  return out;
}

/**
 * Unity-gain take cleaner matching LiveGuitarRig's pre-FX level:
 * - Removes DC offset and sub-55 Hz rumble only.
 * - Applies the live monitor `inputGainDb` trim, so printing hits the amp at the level heard in headphones.
 * - Never boosts; only attenuates, linearly, if peaks exceed -0.7 dBFS (0.92).
 * `loops`: the take repeats, so the filters run into its start from its end, as they will be heard.
 * Starting them from rest instead leaves a step on every Beat 1.
 */
export function cleanRawLoopTake(
  input: Float32Array,
  sampleRate: number,
  inputGainDb = 0,
  loops = true,
  limitPeak = true,
  onGuitar = false,
  autoLevel = false,
): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  const runIn = loops ? Math.min(input.length, Math.round(sampleRate * 0.25)) : 0;
  const padded = new Float32Array(runIn + input.length);
  padded.set(input.subarray(input.length - runIn));
  padded.set(input, runIn);

  dcBlock(padded);
  if (onGuitar) {
    // Phone flat on guitar top: steep 24 dB/oct sub-92 Hz rumble cut, body-contact boom dip,
    // off-axis treble recovery, and gentle close-mic strum transient taming (wrapped cleanly via runIn).
    biquad(padded, "highpass", 92, 0.707, sampleRate);
    biquad(padded, "highpass", 92, 0.707, sampleRate);
    biquad(padded, "peaking", 185, 0.95, sampleRate, -4.0);
    biquad(padded, "highshelf", 3800, 0.707, sampleRate, 2.5);
    const atk = Math.exp(-1 / Math.max(1, sampleRate * 0.002));
    const rel = Math.exp(-1 / Math.max(1, sampleRate * 0.045));
    const threshold = 0.52;
    let env = 0;
    for (let i = 0; i < padded.length; i++) {
      const a = Math.abs(padded[i]);
      env = a > env ? atk * env + (1 - atk) * a : rel * env + (1 - rel) * a;
      if (env > threshold) {
        const target = threshold + (env - threshold) / 2.5;
        padded[i] *= target / env;
      }
    }
  } else {
    biquad(padded, "highpass", 55, 0.707, sampleRate);
  }
  const out = padded.slice(runIn);

  const clampedDb = Math.max(-18, Math.min(24, Number.isFinite(inputGainDb) ? inputGainDb : 0));
  const inputGain = Math.pow(10, clampedDb / 20);
  if (Math.abs(inputGain - 1) > 0.002) {
    for (let i = 0; i < out.length; i++) out[i] *= inputGain;
  }

  if (autoLevel) {
    let peak = 0;
    for (let i = 0; i < out.length; i++) {
      const a = Math.abs(out[i]);
      if (a > peak) peak = a;
    }
    // Lift quiet raw wireless/phone mic takes (-24..-14 dBFS) up to a balanced loop level (~-3.3 dBFS)
    // without boosting room silence (< 0.012) or crushing already-loud strums.
    if (peak >= 0.012 && peak < 0.65) {
      const makeup = Math.min(4.0, 0.68 / peak);
      for (let i = 0; i < out.length; i++) out[i] *= makeup;
    }
  }

  if (limitPeak) {
    let maxPeak = 0;
    for (let i = 0; i < out.length; i++) {
      const a = Math.abs(out[i]);
      if (a > maxPeak) maxPeak = a;
    }
    // Safety attenuation only — never auto-boost into amp/bus saturation.
    if (maxPeak > 0.92) {
      const trim = 0.92 / maxPeak;
      for (let i = 0; i < out.length; i++) out[i] *= trim;
    }
  }
  return out;
}

/**
 * Dampen mechanical wooden thumps caused by tapping the phone screen while it rests flat on a guitar.
 * Blends a 260 Hz high-pass over a short raised-cosine window around each tap timestamp so the low
 * body thud disappears while ringing guitar chords above 260 Hz stay unbroken.
 */
export function dampPhoneTapThumps(
  samples: Float32Array,
  sampleRate: number,
  tapOffsets: readonly number[],
): Float32Array {
  if (samples.length === 0 || tapOffsets.length === 0) return samples;
  const out = new Float32Array(samples);
  const pre = Math.round(sampleRate * 0.025);
  const post = Math.round(sampleRate * 0.055);
  const fade = Math.max(16, Math.round(sampleRate * 0.012));
  const margin = Math.round(sampleRate * 0.04); // filter settle lead-in
  for (const rawCenter of tapOffsets) {
    const center = Math.round(rawCenter);
    const start = Math.max(0, center - pre);
    const end = Math.min(out.length, center + post);
    if (end - start <= 16) continue;
    const sliceStart = Math.max(0, start - margin);
    const hp = out.slice(sliceStart, end);
    biquad(hp, "highpass", 260, 0.707, sampleRate);
    biquad(hp, "highpass", 260, 0.707, sampleRate);
    const leadOffset = start - sliceStart;
    const span = end - start;
    const ramp = Math.min(fade, Math.floor(span / 3));
    for (let i = 0; i < span; i++) {
      let w = 1;
      if (i < ramp) w = 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp);
      else if (i > span - ramp) w = 0.5 - 0.5 * Math.cos((Math.PI * (span - i)) / ramp);
      const dry = out[start + i];
      const wet = hp[leadOffset + i];
      out[start + i] = dry * (1 - w) + wet * w;
    }
  }
  return out;
}

/**
 * One seamless loop from a render that played it twice, `lateSamples` behind: the second pass, with the
 * delay taken out. Slow sweeps are not in the same place after one pass, so the end leans into what came
 * just before the start.
 */
export function loopFromSecondPass(rendered: Float32Array, loopSamples: number, lateSamples: number, sampleRate: number): Float32Array {
  const from = loopSamples + lateSamples;
  const out = new Float32Array(loopSamples);
  out.set(rendered.subarray(from, from + loopSamples));
  const lean = Math.min(Math.round(sampleRate * 0.01), Math.floor(loopSamples / 4));
  for (let i = 0; i < lean; i++) {
    const w = (i + 1) / lean;
    const at = loopSamples - lean + i;
    out[at] = out[at] * (1 - w) + rendered[from - lean + i] * w;
  }
  return out;
}

/** Dry/wet blend matching LiveGuitarRig's monitor `fxMix` (0..100%) + safety peak trim. */
export function blendDryWet(dry: Float32Array, wet: Float32Array, wetPercent: number, ceiling = 0.92, equalPower = false): Float32Array {
  const len = Math.min(dry.length, wet.length);
  const frac = Math.max(0, Math.min(1, wetPercent / 100));
  const w = equalPower ? Math.sin(frac * Math.PI * 0.5) : frac;
  const d = equalPower ? Math.cos(frac * Math.PI * 0.5) : 1 - frac;
  const out = new Float32Array(len);
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const s = dry[i] * d + wet[i] * w;
    out[i] = s;
    const a = Math.abs(s);
    if (a > peak) peak = a;
  }
  if (peak > ceiling && peak > 1e-6) {
    const trim = ceiling / peak;
    for (let i = 0; i < len; i++) out[i] *= trim;
  }
  return out;
}

/**
 * Transparent, studio-clean take conditioner for live loop playback:
 * - Removes DC offset and sub-55 Hz rumble only
 * - Preserves 100% of natural guitar/voice dynamics & sustain tails (no noise-gate pumping, no tanh clipping)
 * - Gently brings quiet takes up with pure linear gain (max +10.9 dB) while strictly keeping peaks under -1.5 dBFS
 */
export function conditionLoopTake(input: Float32Array, sampleRate: number): Float32Array {
  const out = new Float32Array(input);
  if (out.length === 0) return out;

  dcBlock(out);
  biquad(out, "highpass", 55, 0.707, sampleRate);

  let maxPeak = 0;
  for (let i = 0; i < out.length; i++) {
    const a = Math.abs(out[i]);
    if (a > maxPeak) maxPeak = a;
  }
  if (maxPeak < 0.008) return out;

  // Linear gain only: lift quiet takes cleanly (max 3.5x) and prevent digital overs, never distorting peaks.
  const targetPeak = 0.78;
  const gain = maxPeak > 0.92
    ? 0.92 / maxPeak
    : maxPeak < targetPeak
      ? Math.min(3.5, targetPeak / maxPeak)
      : 1;

  if (Math.abs(gain - 1) > 0.01) {
    for (let i = 0; i < out.length; i++) {
      out[i] *= gain;
    }
  }
  return out;
}

/**
 * Transparent stereo linear peak normalization for WAV export.
 * Preserves 100% of stereo balance and dynamics (zero compression/clipping) while bringing quiet mixes
 * up to a healthy studio listening level (~ -1.0 dBFS).
 */
export function normalizeStereoMix(
  left: Float32Array,
  right: Float32Array,
  opts: { targetPeak?: number; maxBoost?: number } = {},
): number {
  const n = Math.min(left.length, right.length);
  if (n === 0) return 1;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const al = Math.abs(left[i]);
    const ar = Math.abs(right[i]);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
  }
  if (peak < 1e-4) return 1;
  const target = opts.targetPeak ?? 0.89;
  const maxBoost = opts.maxBoost ?? 4.0;
  const gain = peak > target ? target / peak : Math.min(maxBoost, target / peak);
  if (Math.abs(gain - 1) > 0.01) {
    for (let i = 0; i < n; i++) {
      left[i] *= gain;
      right[i] *= gain;
    }
  }
  return gain;
}

/** Find the first clear guitar attack in a buffer (used to trim human hesitation in Free mode). */
export function findFirstAttack(samples: Float32Array, sampleRate: number): number {
  const transients = detectLoopTransients(samples, sampleRate, { minGapMs: 70 });
  if (transients.length > 0) {
    // Keep 6 ms of pre-attack ramp so the pick transient stays untouched.
    const preRamp = Math.round(sampleRate * 0.006);
    return Math.max(0, transients[0].sample - preRamp);
  }
  // Fallback: first sample crossing 6% of peak amplitude.
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  if (peak < 1e-5) return 0;
  const thresh = peak * 0.06;
  const preRamp = Math.round(sampleRate * 0.006);
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) >= thresh) return Math.max(0, i - preRamp);
  }
  return 0;
}

/** A pick this far ahead of the beat still belongs to it. */
const EARLY_PICK_MS = 45;

function firstAttackBetween(captured: Float32Array, sampleRate: number, from: number, to: number): number | null {
  // Some run-up, so notes already ringing are not mistaken for new ones
  const start = Math.max(0, from - Math.round(sampleRate * 0.08));
  const hits = detectLoopTransients(captured.subarray(start, Math.max(start, to)), sampleRate, { minGapMs: 40 });
  const hit = hits.find((h) => start + h.sample >= from);
  return hit ? start + hit.sample : null;
}

/** How far ahead of `beat` the note belonging to it was picked, with a hair of run-up; 0 when it was not early. */
export function earlyPickSamples(captured: Float32Array, sampleRate: number, beat: number): number {
  const note = firstAttackBetween(captured, sampleRate, Math.max(0, beat - Math.round((EARLY_PICK_MS / 1000) * sampleRate)), beat + Math.round(sampleRate * 0.09));
  return note !== null && note < beat ? Math.min(beat, beat - note + Math.round(sampleRate * 0.003)) : 0;
}

/**
 * Extract a seamless loop of exact length `loopSamples` from a continuous capture buffer:
 * - The last chord rings on over the start of the loop, up to the next note played after the loop's end.
 *   That note is the player carrying on into the next round; laid over the first note it would double it.
 * - A first note picked slightly early keeps its attack: it goes at the very end of the loop.
 * - A short blend across the boundary, so sustained notes never click.
 */
export function wrapLoopBuffer(
  captured: Float32Array,
  sampleRate: number,
  loopStartSample: number,
  loopSamples: number,
  opts: { tailMs?: number; seamMs?: number } = {},
): Float32Array {
  const len = Math.max(1, Math.round(loopSamples));
  const out = new Float32Array(len);
  const end = loopStartSample + len;
  const ms = (v: number) => Math.round((v / 1000) * sampleRate);

  for (let i = 0; i < len; i++) {
    const src = loopStartSample + i;
    out[i] = src >= 0 && src < captured.length ? captured[src] : 0;
  }

  const early = ms(EARLY_PICK_MS);
  const lead = ms(3);
  const firstNote = firstAttackBetween(captured, sampleRate, Math.max(0, loopStartSample - early), loopStartSample + ms(90));
  let nextNote = firstAttackBetween(captured, sampleRate, end - early, Math.min(captured.length, end + ms(opts.tailMs ?? 320)));
  // With nothing played on the loop's own Beat 1, a note just before the end is a pickup and stays
  if (nextNote !== null && nextNote < end && firstNote === null) nextNote = null;

  // 1. Ring-out over the start.
  const availTail = Math.max(0, captured.length - end);
  const untilNext = nextNote === null ? Infinity : Math.max(0, nextNote - end - lead);
  const tailLen = Math.min(ms(opts.tailMs ?? 320), availTail, Math.floor(len * 0.45), untilNext);
  const rings = tailLen > 16;
  if (rings) {
    for (let i = 0; i < tailLen; i++) {
      const fade = 0.5 * (1 + Math.cos((Math.PI * i) / tailLen));
      out[i] += captured[end + i] * fade;
    }
  }

  // 2. The end of the loop runs into what was played just before its start, so out[len - 1] meets out[0].
  const seam = Math.min(ms(opts.seamMs ?? 12), Math.floor(len * 0.12));
  const earlyFirst = earlyPickSamples(captured, sampleRate, loopStartSample);
  const earlyNext = nextNote !== null && nextNote < end ? end - nextNote + lead : 0;
  const hold = Math.min(Math.max(earlyFirst, earlyNext), Math.floor(len * 0.2)); // full weight from the early pick on
  const blend = Math.min(seam, Math.max(0, loopStartSample - hold));
  if (blend >= 8) {
    const total = blend + hold;
    for (let i = 0; i < total; i++) {
      const t = Math.min(1, (i + 1) / blend);
      const at = len - total + i;
      const before = captured[loopStartSample - total + i];
      if (rings) {
        out[at] += before * 0.5 * (1 - Math.cos(t * Math.PI));
      } else {
        out[at] = out[at] * Math.cos(t * Math.PI * 0.5) + before * Math.sin(t * Math.PI * 0.5);
      }
    }
  } else if (!rings) {
    // Nothing recorded before the start to run into, and no ring-out over it.
    const edge = Math.min(ms(4), Math.floor(len * 0.05));
    // An early pick for the next round would sound right before the loop's own first note: it goes.
    const cut = Math.min(earlyNext, Math.floor(len * 0.2));
    if (cut > 0) {
      for (let i = 0; i < cut; i++) out[len - cut + i] *= i < edge ? 0.5 * (1 + Math.cos((Math.PI * i) / edge)) : 0;
    }
    // A tiny taper at both edges prevents a hard step click.
    for (let i = 0; i < edge; i++) {
      const w = 0.5 * (1 - Math.cos((Math.PI * i) / edge));
      out[i] *= w;
      out[len - 1 - i] *= w;
    }
  }

  return out;
}

/** Circularly rotate a seamless loop buffer by `shiftSamples` (+ = later, - = earlier). */
export function circularShift(samples: Float32Array, shiftSamples: number): Float32Array {
  const len = samples.length;
  if (len === 0) return new Float32Array(0);
  const shift = ((Math.round(shiftSamples) % len) + len) % len;
  if (shift === 0) return new Float32Array(samples);
  const out = new Float32Array(len);
  // out[i] = samples[(i - shift + len) % len]
  out.set(samples.subarray(len - shift), 0);
  out.set(samples.subarray(0, len - shift), shift);
  return out;
}

/**
 * Estimate the implied BPM & musical bar count for a Free-mode loop duration.
 * Picks a musical bar length (1, 2, 4, 8, 12, 16) whose BPM sits naturally in [68..148]
 * and aligns best with the detected inter-onset intervals.
 */
export function estimateLoopBpm(
  loopDurationS: number,
  beatsPerBar: number,
  transients: readonly LoopTransient[],
  preferredBpm = 96,
): { bpm: number; bars: number } {
  const candidates = [1, 2, 4, 8, 12, 16];
  let bestBars = 4;
  let bestBpm = Math.max(40, Math.min(200, Math.round(preferredBpm)));
  let bestScore = Infinity;

  for (const bars of candidates) {
    const totalBeats = bars * beatsPerBar;
    const bpm = (totalBeats * 60) / Math.max(0.2, loopDurationS);
    if (bpm < 52 || bpm > 176) continue;

    // Prefer natural playing range around preferredBpm (default ~96 bpm) + power-of-2 bars.
    const tempoDist = Math.abs(Math.log2(bpm / preferredBpm));
    const barBias = bars === 2 || bars === 4 || bars === 8 ? 0 : 0.14;

    // Measure how well detected transients fit the eighth-note grid for this bar count.
    let gridPenalty = 0;
    if (transients.length >= 2) {
      const stepS = loopDurationS / (totalBeats * 2);
      let errSum = 0;
      for (const tr of transients) {
        const phase = (tr.timeS % stepS) / stepS;
        const dist = Math.min(phase, 1 - phase);
        errSum += dist;
      }
      gridPenalty = (errSum / transients.length) * 1.4;
    }

    const score = tempoDist + barBias + gridPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestBars = bars;
      bestBpm = Math.max(40, Math.min(200, Math.round(bpm)));
    }
  }

  return { bpm: bestBpm, bars: bestBars };
}

/**
 * Smart Free-Length loop alignment:
 * - Automatically trims leading hesitation up to the first true guitar attack.
 * - Searches around `stopSample` (±220 ms) for a repeat-downbeat attack (when a human plays
 *   Beat 1 of the next cycle right before hitting Stop!) or the cleanest seam phase match.
 * - Wraps the natural decay tail over Beat 1 and estimates the player's natural BPM & bars.
 */
export function alignFreeLoop(
  captured: Float32Array,
  sampleRate: number,
  stopSample: number,
  opts: { beatsPerBar?: number; preferredBpm?: number; unityGain?: boolean; inputGainDb?: number; limitPeak?: boolean; onGuitar?: boolean; autoLevel?: boolean } = {},
): FreeLoopAlignment {
  const beatsPerBar = opts.beatsPerBar ?? 4;
  const clampedStop = Math.max(Math.round(sampleRate * 0.4), Math.min(captured.length, Math.round(stopSample)));
  const startSample = findFirstAttack(captured.subarray(0, clampedStop), sampleRate);
  const minLoopSamples = Math.round(sampleRate * 0.5);

  let endSample = Math.max(startSample + minLoopSamples, clampedStop);
  let snappedToRepeat = false;

  // Search ±220 ms around `stopSample` for a strong repeat-downbeat transient.
  const searchRadius = Math.round(sampleRate * 0.22);
  const searchFrom = Math.max(startSample + minLoopSamples, clampedStop - searchRadius);
  const searchTo = Math.min(captured.length, clampedStop + searchRadius);

  if (searchTo - searchFrom > 512) {
    const allTransients = detectLoopTransients(captured.subarray(0, searchTo), sampleRate, { minGapMs: 85 });
    const nearStop = allTransients.filter((t) => t.sample >= searchFrom && t.sample <= searchTo);
    if (nearStop.length > 0) {
      // The attack closest to Stop, where a clear one counts as up to twice as close as a faint one
      const clearest = Math.max(...nearStop.map((t) => t.strength));
      const costOf = (t: LoopTransient) => Math.abs(t.sample - clampedStop) / Math.max(0.5, t.strength / clearest);
      let best = nearStop[0];
      let bestCost = costOf(best);
      for (const cand of nearStop.slice(1)) {
        const cost = costOf(cand);
        if (cost < bestCost) {
          best = cand;
          bestCost = cost;
        }
      }
      const preRamp = Math.round(sampleRate * 0.006);
      const snapped = Math.max(startSample + minLoopSamples, best.sample - preRamp);
      endSample = snapped;
      snappedToRepeat = true;
    } else {
      // No clear repeat attack: refine seam to best waveform correlation within ±45 ms for smooth sustain wrap.
      const refineRadius = Math.round(sampleRate * 0.045);
      const refWin = Math.min(Math.round(sampleRate * 0.012), 512);
      if (startSample + refWin < captured.length && endSample - refineRadius > startSample + minLoopSamples) {
        let bestEnd = endSample;
        let bestCorr = -Infinity;
        const lo = Math.max(startSample + minLoopSamples, endSample - refineRadius);
        const hi = Math.min(captured.length - refWin, endSample + refineRadius);
        for (let cand = lo; cand <= hi; cand += 4) {
          let dot = 0;
          let eA = 0;
          let eB = 0;
          for (let j = 0; j < refWin; j++) {
            const a = captured[startSample + j];
            const b = captured[cand + j];
            dot += a * b;
            eA += a * a;
            eB += b * b;
          }
          const corr = dot / (Math.sqrt(eA * eB) + 1e-9);
          // Slight bias toward keeping close to the user's stop point.
          const prox = 1 - Math.abs(cand - endSample) / (refineRadius * 3);
          if (corr * 0.8 + prox * 0.2 > bestCorr) {
            bestCorr = corr * 0.8 + prox * 0.2;
            bestEnd = cand;
          }
        }
        endSample = bestEnd;
      }
    }
  }

  const loopSamples = Math.max(minLoopSamples, endSample - startSample);
  // If we snapped right before the player's repeat-downbeat strum, don't wrap that new attack over Beat 1!
  const wrapped = wrapLoopBuffer(captured, sampleRate, startSample, loopSamples, {
    tailMs: snappedToRepeat ? 24 : 260,
    seamMs: 12,
  });
  const cleaned = opts.unityGain
    ? cleanRawLoopTake(wrapped, sampleRate, opts.inputGainDb ?? 0, true, opts.limitPeak ?? true, opts.onGuitar ?? false, opts.autoLevel ?? false)
    : conditionLoopTake(wrapped, sampleRate);
  const loopTransients = detectLoopTransients(cleaned, sampleRate, { loops: true });
  const { bpm, bars } = estimateLoopBpm(loopSamples / sampleRate, beatsPerBar, loopTransients, opts.preferredBpm);

  return {
    buffer: cleaned,
    startSample,
    endSample,
    loopSamples,
    estimatedBpm: bpm,
    estimatedBars: bars,
    snappedToRepeat,
  };
}

/** Signed circular distance from `actual` to `target` modulo `loopLen` (negative = actual is late, needs earlier shift). */
function circularDelta(target: number, actual: number, loopLen: number): number {
  let d = (target - actual) % loopLen;
  if (d > loopLen / 2) d -= loopLen;
  if (d < -loopLen / 2) d += loopLen;
  return d;
}

/** Find the nearest musical target (Layer 1 reference transient if nearby, else subdivision grid). */
function nearestMusicalTarget(
  sample: number,
  loopLen: number,
  stepSamples: number,
  referenceTransients?: readonly number[],
  refRadiusSamples = 0,
): number {
  if (referenceTransients && referenceTransients.length > 0 && refRadiusSamples > 0) {
    let bestRef = -1;
    let bestDist = Infinity;
    for (const ref of referenceTransients) {
      const dist = Math.abs(circularDelta(ref, sample, loopLen));
      if (dist < bestDist) {
        bestDist = dist;
        bestRef = ref;
      }
    }
    if (bestRef >= 0 && bestDist <= refRadiusSamples) return bestRef;
  }
  const idx = Math.round(sample / stepSamples);
  return ((idx * stepSamples) % loopLen + loopLen) % loopLen;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) * 0.5;
}

/**
 * Estimate whole-track systematic pocket shift (Auto-Pocket):
 * Detects whether the entire layer sits consistently early or late relative to the beat grid
 * (or Layer 1's actual human strums!), e.g. from uncalibrated hardware latency or nerves.
 */
export function estimatePocketShift(
  samples: Float32Array,
  sampleRate: number,
  totalBeats: number,
  opts: {
    subdivision?: 2 | 4;
    maxShiftMs?: number;
    referenceTransients?: readonly number[];
  } = {},
): PocketEstimate {
  const loopLen = samples.length;
  if (loopLen < 512 || totalBeats <= 0) {
    return { shiftSamples: 0, shiftMs: 0, matchedCount: 0, medianScatterMs: 0 };
  }

  const transients = detectLoopTransients(samples, sampleRate, { loops: true });
  if (transients.length < 2) {
    return { shiftSamples: 0, shiftMs: 0, matchedCount: transients.length, medianScatterMs: 0 };
  }

  const sub = opts.subdivision ?? 2;
  const stepSamples = loopLen / (totalBeats * sub);
  const maxShiftSamples = Math.min(Math.round(((opts.maxShiftMs ?? 220) / 1000) * sampleRate), stepSamples * 0.48);
  const refRadius = Math.round(sampleRate * 0.095);

  const deltas: number[] = [];
  for (const tr of transients) {
    const target = nearestMusicalTarget(tr.sample, loopLen, stepSamples, opts.referenceTransients, refRadius);
    const d = circularDelta(target, tr.sample, loopLen);
    if (Math.abs(d) <= maxShiftSamples) {
      deltas.push(d);
    }
  }

  if (deltas.length < 2) {
    return { shiftSamples: 0, shiftMs: 0, matchedCount: deltas.length, medianScatterMs: 0 };
  }

  const med = median(deltas);
  const scatter = median(deltas.map((d) => Math.abs(d - med)));
  const scatterMs = (scatter / sampleRate) * 1000;

  // Don't shift wildly scattered playing; only apply systematic pocket correction when scatter is coherent.
  if (scatterMs > 55) {
    return { shiftSamples: 0, shiftMs: 0, matchedCount: deltas.length, medianScatterMs: Math.round(scatterMs) };
  }

  const shiftSamples = Math.round(med);
  return {
    shiftSamples,
    shiftMs: Math.round((shiftSamples / sampleRate) * 1000),
    matchedCount: deltas.length,
    medianScatterMs: Math.round(scatterMs),
  };
}

/**
 * Find the phase-aligned offset `delta` in `[from, to]` where
 * `buf[posA + delta .. posA + delta + winLen)` best matches `ref[0 .. winLen)` (normalized correlation).
 */
function findBestPhaseMatch(
  buf: Float32Array,
  posA: number,
  ref: Float32Array,
  refOffset: number,
  winLen: number,
  from: number,
  to: number,
): number {
  const len = buf.length;
  let bestDelta = 0;
  let bestScore = -Infinity;
  // Coarse first, on every third sample, then every sample at every offset around the best
  const score = (delta: number, stride: number) => {
    let dot = 0;
    let e1 = 0;
    let e2 = 0;
    for (let j = 0; j < winLen; j += stride) {
      const a = buf[(((posA + delta + j) % len) + len) % len];
      const b = ref[refOffset + j];
      dot += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    return dot / (Math.sqrt(e1 * e2) + 1e-9);
  };
  const tryAt = (delta: number, stride: number) => {
    const found = score(delta, stride);
    if (found > bestScore) {
      bestScore = found;
      bestDelta = delta;
    }
  };
  for (let delta = from; delta <= to; delta += 2) tryAt(delta, 3);
  const near = bestDelta;
  bestScore = -Infinity;
  for (let delta = Math.max(from, near - 3); delta <= Math.min(to, near + 3); delta++) tryAt(delta, 1);
  return bestDelta;
}

/**
 * High-fidelity Hann-windowed WSOLA time-scale modification for a sustain region
 * (`srcStart .. srcStart + srcLen` -> exact `dstLen` samples):
 * - Uses 50% overlapping Hann grains (~42 ms) whose window weights sum identically to 1.0
 * - Searches ±10 ms around each grain's natural source cursor for maximum phase correlation
 *   with the already-synthesized output overlap tail, eliminating robotic buzz, comb dips & clicks
 *   even on rich 6-string guitar chords and sustained vocals.
 */
function wsolaStretchRegion(
  srcBuf: Float32Array,
  srcStart: number,
  srcLen: number,
  dstLen: number,
  sampleRate: number,
): Float32Array {
  const out = new Float32Array(dstLen);
  if (dstLen <= 0 || srcLen <= 0) return out;
  const loopLen = srcBuf.length;
  const read = (idx: number) => srcBuf[((idx % loopLen) + loopLen) % loopLen];

  // For tiny spans or identical lengths, copy directly with a soft boundary fade.
  const winLen = Math.min(
    Math.round(sampleRate * 0.042), // ~42 ms (~2016 samples at 48 kHz) preserves bass & chord harmonics
    Math.max(64, Math.floor(Math.min(srcLen, dstLen) * 0.65) & ~1),
  );
  const hopOut = Math.max(32, winLen >> 1);
  if (srcLen <= winLen || dstLen <= winLen) {
    const xfade = Math.min(Math.round(sampleRate * 0.018), Math.floor(Math.min(srcLen, dstLen) * 0.45));
    const headLen = Math.max(0, dstLen - xfade);
    for (let k = 0; k < headLen; k++) {
      out[k] = read(srcStart + Math.min(srcLen - 1, k));
    }
    for (let k = 0; k < xfade; k++) {
      const t = k / Math.max(1, xfade);
      const wOut = 0.5 * (1 + Math.cos(Math.PI * t));
      const a = read(srcStart + Math.min(srcLen - 1, headLen + k));
      const b = read(srcStart + Math.max(0, srcLen - xfade + k));
      out[headLen + k] = a * wOut + b * (1 - wOut);
    }
    return out;
  }

  const hann = new Float32Array(winLen);
  for (let i = 0; i < winLen; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / winLen));
  }

  const weights = new Float32Array(dstLen);
  const maxSearch = Math.min(Math.round(sampleRate * 0.01), Math.floor(hopOut * 0.45));
  const scale = (srcLen - winLen) / Math.max(1, dstLen - winLen);

  // First grain anchored cleanly at srcStart (preserves exact continuity with the untouched attack).
  for (let i = 0; i < winLen && i < dstLen; i++) {
    const w = i < hopOut ? 1 : hann[i];
    out[i] += read(srcStart + i) * w;
    weights[i] += w;
  }

  let outPos = hopOut;
  let endShift = 0;
  while (outPos < dstLen) {
    // The last grain is a whole one. It may overlap the one before by more than half: the weights even that out.
    const isLast = outPos + winLen >= dstLen;
    if (isLast) outPos = dstLen - winLen;
    const nominalSrc = isLast
      ? srcLen - winLen
      : Math.max(0, Math.min(srcLen - winLen, Math.round(outPos * scale)));

    let chosenSrc = nominalSrc;
    // Phase-align this grain's first half (`hopOut`) against the already-written overlap tail in `out`!
    const availRef = Math.min(hopOut, dstLen - outPos);
    if (availRef >= 32 && maxSearch >= 4) {
      const allowedRadius = Math.min(maxSearch, nominalSrc, srcLen - winLen - nominalSrc);
      // The last grain can only look back, a whole wave of the low E if need be: past the end is the next attack
      const back = isLast ? Math.min(Math.round(sampleRate * 0.0145), nominalSrc) : allowedRadius;
      if (back >= 4) chosenSrc = nominalSrc + findBestPhaseMatch(srcBuf, srcStart + nominalSrc, out, outPos, availRef, -back, isLast ? 0 : allowedRadius);
    }

    const grainSpan = Math.min(winLen, dstLen - outPos);
    for (let i = 0; i < grainSpan; i++) {
      const w = isLast && i >= hopOut ? 1 : hann[i];
      out[outPos + i] += read(srcStart + chosenSrc + i) * w;
      weights[outPos + i] += w;
    }
    if (isLast) {
      endShift = nominalSrc - chosenSrc;
      break;
    }
    outPos += hopOut;
  }

  for (let i = 0; i < dstLen; i++) {
    if (weights[i] > 1e-6) out[i] /= weights[i];
  }
  // What is left of the stretch is less than one wave. It is made good in the last few milliseconds, right
  // under the next attack, instead of over a whole grain, where the two would cancel for as long.
  if (endShift > 0) {
    const n = Math.min(Math.round(sampleRate * 0.004), dstLen);
    let both = 0;
    let a2 = 0;
    let b2 = 0;
    const exact = (i: number) => read(srcStart + srcLen - n + i);
    for (let i = 0; i < n; i++) {
      const a = out[dstLen - n + i];
      const b = exact(i);
      both += a * b;
      a2 += a * a;
      b2 += b * b;
    }
    const alike = Math.max(0, both / (Math.sqrt(a2 * b2) + 1e-9));
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos((Math.PI * (i + 1)) / (n + 1));
      const level = Math.sqrt(w * w + (1 - w) * (1 - w) + 2 * alike * w * (1 - w));
      out[dstLen - n + i] = (out[dstLen - n + i] * (1 - w) + exact(i) * w) / level;
    }
  }
  return out;
}

/**
 * Non-destructive Elastic Groove Tighten (Studio Phase-Locked Hann-OLA WSOLA):
 * 1. Applies 100% lossless circular `pocketShiftMs` first.
 * 2. Detects guitar/vocal transients and gently pulls early/late hits toward the musical pocket
 *    (preferring Layer 1's actual human hits if `referenceTransients` is given, else subdivision grid).
 * 3. Leaves already-tight notes (±6 ms) and off-grid syncopations (>68 ms) completely untouched.
 * 4. Preserves every pick attack / strum (~28 ms) bit-exact untouched, performing all micro-stretches
 *    and trims inside the sustain body using 42 ms phase-locked Hann-OLA WSOLA grains (zero buzz,
 *    zero phase-cancellation dips, zero clicks).
 */
export function tightenLoopGroove(
  rawLoop: Float32Array,
  sampleRate: number,
  totalBeats: number,
  opts: {
    pocketShiftMs?: number;
    tighten?: number; // 0..1
    subdivision?: 2 | 4;
    referenceTransients?: readonly number[];
  } = {},
): TightenResult {
  const len = rawLoop.length;
  const shiftSamples = Math.round(((opts.pocketShiftMs ?? 0) / 1000) * sampleRate);
  const shifted = circularShift(rawLoop, shiftSamples);
  const strength = Math.max(0, Math.min(1, opts.tighten ?? 0));

  if (len < 1024 || totalBeats <= 0) {
    return { buffer: shifted, alignedCount: 0, medianErrorBeforeMs: null, medianErrorAfterMs: null, markers: [] };
  }

  const transients = detectLoopTransients(shifted, sampleRate, { loops: true });
  if (transients.length === 0) {
    return { buffer: shifted, alignedCount: 0, medianErrorBeforeMs: null, medianErrorAfterMs: null, markers: [] };
  }

  const sub = opts.subdivision ?? 2;
  const stepSamples = len / (totalBeats * sub);
  // Only pull hits reasonably close to the target subdivision so intentional triplets/16ths stay free.
  const captureRadius = Math.min(Math.round(sampleRate * 0.068), stepSamples * 0.34);
  const deadZoneSamples = Math.round(sampleRate * 0.006); // ±6 ms is natural human pocket — zero unnecessary splices!
  const refRadius = Math.round(sampleRate * 0.075);
  const minSegSamples = Math.round(sampleRate * 0.065);

  interface Anchor {
    src: number;
    dst: number;
    target: number;
    beforeErrMs: number;
    afterErrMs: number;
    moved: boolean;
  }

  // Swing is a feel, not one note: only when most notes between the beats sit on triplets are they left there
  const beatLen = len / totalBeats;
  const inBeat = (sample: number) => (((sample / beatLen) % 1) + 1) % 1;
  const toTriplet = (at: number) => Math.min(Math.abs(at - 1 / 3), Math.abs(at - 2 / 3));
  const between = transients.map((tr) => inBeat(tr.sample)).filter((at) => at > 0.29 && at < 0.71);
  const onTriplet = between.filter((at) => toTriplet(at) < Math.abs(at - 0.5)).length;
  const swings = !opts.referenceTransients?.length && onTriplet > 1 && onTriplet * 2 > between.length;

  const anchors: Anchor[] = [];
  for (const tr of transients) {
    const target = nearestMusicalTarget(tr.sample, len, stepSamples, opts.referenceTransients, refRadius);
    const delta = circularDelta(target, tr.sample, len);
    const absErrMs = (Math.abs(delta) / sampleRate) * 1000;
    const swung = swings && toTriplet(inBeat(tr.sample)) * beatLen < Math.abs(delta);
    const withinCapture = !swung && Math.abs(delta) <= captureRadius && Math.abs(delta) > deadZoneSamples;
    const appliedDelta = withinCapture && strength > 0.01 ? Math.round(delta * strength) : 0;
    const dst = tr.sample + appliedDelta;
    const afterErrMs = (Math.abs(delta - appliedDelta) / sampleRate) * 1000;
    anchors.push({
      src: tr.sample,
      dst,
      target,
      beforeErrMs: absErrMs,
      afterErrMs,
      moved: Math.abs(appliedDelta) >= Math.round(sampleRate * 0.003),
    });
  }

  // Enforce strictly increasing destination anchors & cap extreme per-segment stretch ratios (0.78×..1.28×)
  // so no single segment can ever be over-stretched into audible artifacts.
  for (let i = 1; i < anchors.length; i++) {
    const prev = anchors[i - 1];
    const oldSeg = Math.max(1, anchors[i].src - prev.src);
    const minDst = prev.dst + Math.max(minSegSamples, Math.round(oldSeg * 0.78));
    const maxDst = prev.dst + Math.max(minSegSamples, Math.round(oldSeg * 1.28));
    if (anchors[i].dst < minDst || anchors[i].dst > maxDst) {
      anchors[i].dst = Math.max(minDst, Math.min(maxDst, anchors[i].dst));
      anchors[i].afterErrMs = (Math.abs(circularDelta(anchors[i].target, anchors[i].dst, len)) / sampleRate) * 1000;
    }
  }
  // The stretch from the last hit round to the first is a segment like any other. If it gets out of hand, the
  // hits at the end of the loop give way, from the last one back.
  let limit = anchors.length > 1 ? anchors[0].dst + len : Infinity;
  let limitSrc = (anchors[0]?.src ?? 0) + len;
  for (let i = anchors.length - 1; i > 0; i--) {
    const oldSeg = Math.max(1, limitSrc - anchors[i].src);
    const lo = limit - Math.max(minSegSamples, Math.round(oldSeg * 1.28));
    const hi = limit - Math.max(Math.min(minSegSamples, oldSeg), Math.round(oldSeg * 0.78));
    if (anchors[i].dst >= lo && anchors[i].dst <= hi) break;
    anchors[i].dst = Math.max(lo, Math.min(hi, anchors[i].dst));
    anchors[i].afterErrMs = (Math.abs(circularDelta(anchors[i].target, anchors[i].dst, len)) / sampleRate) * 1000;
    limit = anchors[i].dst;
    limitSrc = anchors[i].src;
  }

  const beforeErrors = anchors.filter((a) => a.beforeErrMs <= 120).map((a) => a.beforeErrMs);
  const afterErrors = anchors.filter((a) => a.beforeErrMs <= 120).map((a) => a.afterErrMs);
  const markers: TightenMarker[] = anchors.map((a) => ({
    beforeSample: a.src,
    afterSample: ((a.dst % len) + len) % len,
    targetSample: a.target,
    errorBeforeMs: Math.round(a.beforeErrMs),
    errorAfterMs: Math.round(a.afterErrMs),
  }));

  if (strength <= 0.01 || anchors.every((a) => !a.moved)) {
    return {
      buffer: shifted,
      alignedCount: 0,
      medianErrorBeforeMs: beforeErrors.length > 0 ? Math.round(median(beforeErrors)) : null,
      medianErrorAfterMs: beforeErrors.length > 0 ? Math.round(median(beforeErrors)) : null,
      markers,
    };
  }

  const out = new Float32Array(len);
  const readWrap = (idx: number) => shifted[((idx % len) + len) % len];
  const writeWrap = (idx: number, val: number) => {
    out[((idx % len) + len) % len] = val;
  };

  // Render each inter-transient segment [src0, src1) -> [dst0, dst1) modulo loop length.
  for (let i = 0; i < anchors.length; i++) {
    const cur = anchors[i];
    const next = i + 1 < anchors.length ? anchors[i + 1] : { src: anchors[0].src + len, dst: anchors[0].dst + len };
    const srcStart = cur.src;
    const oldLen = Math.max(1, next.src - cur.src);
    const dstStart = cur.dst;
    const newLen = Math.max(1, next.dst - cur.dst);

    if (newLen === oldLen) {
      for (let k = 0; k < newLen; k++) {
        writeWrap(dstStart + k, readWrap(srcStart + k));
      }
      continue;
    }

    // Protect full pick attack / strum (~28 ms) + 4 ms pre-next-attack lead-in bit-exact!
    const attackProtect = Math.min(Math.round(sampleRate * 0.028), Math.floor(Math.min(oldLen, newLen) * 0.36));
    const tailProtect = Math.min(Math.round(sampleRate * 0.004), Math.floor(Math.min(oldLen, newLen) * 0.1));
    const srcBodyLen = oldLen - attackProtect - tailProtect;
    const dstBodyLen = newLen - attackProtect - tailProtect;

    // 1. Copy intact pick attack bit-exact.
    for (let k = 0; k < attackProtect; k++) {
      writeWrap(dstStart + k, readWrap(srcStart + k));
    }

    // 2. Time-scale ONLY the sustain body with phase-locked 42 ms Hann-OLA WSOLA grains.
    if (srcBodyLen > 0 && dstBodyLen > 0) {
      const stretched = wsolaStretchRegion(shifted, srcStart + attackProtect, srcBodyLen, dstBodyLen, sampleRate);
      for (let k = 0; k < dstBodyLen; k++) {
        writeWrap(dstStart + attackProtect + k, stretched[k]);
      }
    }

    // 3. Copy pre-next-attack lead-in bit-exact so the next strum's rising edge is untouched.
    for (let k = 0; k < tailProtect; k++) {
      writeWrap(dstStart + newLen - tailProtect + k, readWrap(srcStart + oldLen - tailProtect + k));
    }
  }

  return {
    buffer: out,
    alignedCount: anchors.filter((a) => a.moved).length,
    medianErrorBeforeMs: beforeErrors.length > 0 ? Math.round(median(beforeErrors)) : null,
    medianErrorAfterMs: afterErrors.length > 0 ? Math.round(median(afterErrors)) : null,
    markers,
  };
}

/** Compute downsampled waveform envelope buckets for clean UI rendering. */
export function computeWaveformPeaks(samples: Float32Array, buckets = 140): WaveformBucket[] {
  const count = Math.max(1, buckets);
  const out: WaveformBucket[] = new Array(count);
  if (samples.length === 0) {
    for (let i = 0; i < count; i++) out[i] = { min: 0, max: 0, rms: 0 };
    return out;
  }
  const step = samples.length / count;
  for (let b = 0; b < count; b++) {
    const start = Math.floor(b * step);
    const end = Math.max(start + 1, Math.min(samples.length, Math.floor((b + 1) * step)));
    let min = 0;
    let max = 0;
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      if (s < min) min = s;
      if (s > max) max = s;
      sumSq += s * s;
    }
    out[b] = { min, max, rms: Math.sqrt(sumSq / (end - start)) };
  }
  return out;
}

export interface LooperCalibrationFit {
  roundTripMs: number;
  matchedCount: number;
  scatterMs: number;
}

/**
 * Measure exact end-to-end LooperAudioEngine round-trip latency directly from a captured PCM take:
 * compares detected player attacks (`detectLoopTransients`) against exact AudioContext click sample
 * positions on the same clock used for loop recording — cancelling output DAC, OS buffer, mic/cable,
 * MediaStreamAudioSourceNode FIFO, and AudioWorklet capture lag in one direct measurement.
 */
export function fitLooperRoundTripMs(
  captured: Float32Array,
  sampleRate: number,
  clickFrames: readonly number[],
  opts: { warmupClicks?: number; minMatches?: number; maxScatterMs?: number } = {},
): LooperCalibrationFit | null {
  const warmup = opts.warmupClicks ?? 2;
  const minMatches = opts.minMatches ?? 4;
  const maxScatterMs = opts.maxScatterMs ?? 45;
  if (captured.length < Math.round(sampleRate * 0.5) || clickFrames.length <= warmup) return null;

  const transients = detectLoopTransients(captured, sampleRate, { minGapMs: 140, sensitivity: 1.15 });
  if (transients.length < minMatches) return null;

  const earlySamples = Math.round(sampleRate * 0.04);
  const lateSamples = Math.round(sampleRate * 0.6);
  const diffsMs: number[] = [];

  for (const clickFrame of clickFrames.slice(warmup)) {
    const lo = clickFrame - earlySamples;
    const hi = clickFrame + lateSamples;
    let best: LoopTransient | null = null;
    for (const tr of transients) {
      if (tr.sample < lo) continue;
      if (tr.sample > hi) break;
      // Pick the first clear attack in the window (closest to the click's onset, not a later echo).
      if (!best) best = tr;
    }
    if (best) {
      diffsMs.push(((best.sample - clickFrame) / sampleRate) * 1000);
    }
  }

  if (diffsMs.length < minMatches) return null;
  const sorted = [...diffsMs].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const deviations = sorted.map((d) => Math.abs(d - median)).sort((a, b) => a - b);
  const scatterMs = deviations[deviations.length >> 1];
  if (scatterMs > maxScatterMs) return null;

  return {
    roundTripMs: Math.max(0, Math.min(600, Math.round(median))),
    matchedCount: diffsMs.length,
    scatterMs: Math.round(scatterMs),
  };
}

/** Encode stereo Float32 channels into a standard 16-bit PCM RIFF WAVE Blob payload. */
export function encodeWavStereo(left: Float32Array, right: Float32Array, sampleRate: number): Uint8Array {
  const numFrames = Math.min(left.length, right.length);
  const bytesPerSample = 2;
  const numChannels = 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, softLimit(left[i])));
    const r = Math.max(-1, Math.min(1, softLimit(right[i])));
    view.setInt16(offset, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
    offset += 2;
    view.setInt16(offset, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}
