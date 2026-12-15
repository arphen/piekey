import { biquad, dcBlock } from "../audio/dsp";

// Pure, deterministic audio DSP for Piekey's human-forgiving guitar looper.
// Zero DOM, React or AudioContext dependencies so every alignment, tail-wrap,
// WSOLA groove-tightening and WAV export algorithm is fast and unit-testable.

export interface LoopTransient {
  sample: number;
  timeS: number;
  strength: number;
}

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

/**
 * Offline transient / pick-attack detector tuned for acoustic and electric guitar.
 * Uses high-frequency energy jumps + full-band energy rises over 128-sample blocks (~2.7 ms at 48 kHz),
 * refined backwards to the start of the rising edge.
 */
export function detectLoopTransients(
  samples: Float32Array,
  sampleRate: number,
  opts: { minGapMs?: number; sensitivity?: number } = {},
): LoopTransient[] {
  const block = 128;
  const nBlocks = Math.floor(samples.length / block);
  if (nBlocks < 6) return [];

  const hf = new Float32Array(nBlocks);
  const full = new Float32Array(nBlocks);
  let maxFull = 0;
  let maxHf = 0;

  for (let b = 0; b < nBlocks; b++) {
    const start = b * block;
    let h = 0;
    let f = 0;
    for (let i = start; i < start + block; i++) {
      const x = samples[i];
      const d = i > 0 ? x - samples[i - 1] : 0;
      h += d * d;
      f += x * x;
    }
    hf[b] = h / block;
    full[b] = f / block;
    if (full[b] > maxFull) maxFull = full[b];
    if (hf[b] > maxHf) maxHf = hf[b];
  }

  if (maxFull < 1e-6 || maxHf < 1e-8) return [];

  // Build onset strength curve combining positive log-energy flux in both HF and full-band.
  const flux = new Float32Array(nBlocks);
  const eps = maxFull * 1e-4 + 1e-9;
  const hfEps = maxHf * 1e-4 + 1e-10;
  for (let b = 1; b < nBlocks; b++) {
    const prevFull = b >= 2 ? (full[b - 1] + full[b - 2]) * 0.5 : full[b - 1];
    const prevHf = b >= 2 ? (hf[b - 1] + hf[b - 2]) * 0.5 : hf[b - 1];
    const dFull = Math.max(0, Math.log((full[b] + eps) / (prevFull + eps)));
    const dHf = Math.max(0, Math.log((hf[b] + hfEps) / (prevHf + hfEps)));
    // Weight by audibility so tiny noise-floor blips never register as strums.
    const audibility = full[b] >= maxFull * 0.008 ? 1 : 0;
    flux[b] = (dHf * 0.65 + dFull * 0.35) * audibility;
  }

  // Adaptive local threshold over a ±14-block (~±37 ms) neighborhood.
  const minGapBlocks = Math.max(2, Math.round(((opts.minGapMs ?? 85) / 1000) * sampleRate / block));
  const sens = opts.sensitivity ?? 1;
  const baseThresh = 1.05 / Math.max(0.4, sens);
  const transients: LoopTransient[] = [];
  let lastBlock = -minGapBlocks;

  for (let b = 1; b < nBlocks - 1; b++) {
    const v = flux[b];
    if (v < baseThresh) continue;
    // Local peak within ±1 block.
    if (v < flux[b - 1] || v < flux[b + 1]) continue;

    // Local mean excluding the immediate peak.
    const lo = Math.max(0, b - 14);
    const hi = Math.min(nBlocks - 1, b + 14);
    let sum = 0;
    let count = 0;
    for (let k = lo; k <= hi; k++) {
      if (Math.abs(k - b) <= 1) continue;
      sum += flux[k];
      count++;
    }
    const localMean = count > 0 ? sum / count : 0;
    if (v < localMean * 2.1 + baseThresh * 0.65) continue;

    if (b - lastBlock < minGapBlocks) {
      // Keep the stronger transient if two land within the refractory gap.
      const prev = transients[transients.length - 1];
      if (prev && v > prev.strength) {
        const refined = refineAttackStart(samples, b * block, block);
        transients[transients.length - 1] = { sample: refined, timeS: refined / sampleRate, strength: v };
        lastBlock = b;
      }
      continue;
    }

    const refined = refineAttackStart(samples, b * block, block);
    transients.push({ sample: refined, timeS: refined / sampleRate, strength: v });
    lastBlock = b;
  }

  return transients;
}

/** Step back slightly inside a detected transient block to the true rising onset edge. */
function refineAttackStart(samples: Float32Array, peakBlockStart: number, block: number): number {
  const searchStart = Math.max(0, peakBlockStart - block * 2);
  const searchEnd = Math.min(samples.length, peakBlockStart + block);
  let peak = 0;
  for (let i = searchStart; i < searchEnd; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const thresh = peak * 0.14;
  for (let i = searchStart; i < searchEnd; i++) {
    if (Math.abs(samples[i]) >= thresh) return i;
  }
  return peakBlockStart;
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

/**
 * Extract a seamless loop of exact length `loopSamples` from a continuous capture buffer:
 * - Wraps the natural decay tail after `loopStart + loopSamples` additively over the start
 *   of the loop with a smooth raised-cosine decay, so final chords ring naturally across Beat 1!
 * - Applies a short zero-click seam blend across the boundary so sustained notes never pop.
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

  // Copy core loop body.
  for (let i = 0; i < len; i++) {
    const src = loopStartSample + i;
    out[i] = src >= 0 && src < captured.length ? captured[src] : 0;
  }

  // 1. Additive tail-wrap: let the chord/note ringing past the end of the final bar
  //    decay naturally over the beginning of bar 1!
  const desiredTail = Math.round(((opts.tailMs ?? 320) / 1000) * sampleRate);
  const availTail = Math.max(0, captured.length - (loopStartSample + len));
  const tailLen = Math.min(desiredTail, availTail, Math.floor(len * 0.45));
  if (tailLen > 16) {
    for (let i = 0; i < tailLen; i++) {
      const fade = 0.5 * (1 + Math.cos((Math.PI * i) / tailLen));
      out[i] = softLimit(out[i] + captured[loopStartSample + len + i] * fade);
    }
  }

  // 2. Boundary de-click: keep BOTH terms 100% sample-continuous across the Beat 1 wrap!
  //    - When additive tail-wrap ran (`tailLen > 16`), `out[len - 1]` already continues smoothly into
  //      `captured[loopStart + len]` (added at `out[0]` with weight 1). Adding `preSample * fadeIn`
  //      (0 -> 1) makes `out[len - 1] = tail[-1] + body[-1]` meet `out[0] = tail[0] + body[0]` seamlessly!
  //    - When no post-tail exists (`tailLen <= 16`), use an equal-power crossfade into pre-roll.
  const seamLen = Math.min(Math.round(((opts.seamMs ?? 12) / 1000) * sampleRate), Math.floor(len * 0.12));
  if (seamLen >= 8) {
    const hasPreRoll = loopStartSample >= seamLen;
    if (hasPreRoll && tailLen > 16) {
      for (let i = 0; i < seamLen; i++) {
        const t = (i + 1) / seamLen;
        const fadeIn = 0.5 * (1 - Math.cos(t * Math.PI));
        const tailIdx = len - seamLen + i;
        const preSample = captured[loopStartSample - seamLen + i];
        out[tailIdx] = softLimit(out[tailIdx] + preSample * fadeIn);
      }
    } else if (hasPreRoll) {
      for (let i = 0; i < seamLen; i++) {
        const t = i / seamLen;
        const fadeOut = Math.cos(t * Math.PI * 0.5);
        const fadeIn = Math.sin(t * Math.PI * 0.5);
        const tailIdx = len - seamLen + i;
        const preSample = captured[loopStartSample - seamLen + i];
        out[tailIdx] = out[tailIdx] * fadeOut + preSample * fadeIn;
      }
    } else if (tailLen === 0) {
      // No pre-roll and no post-tail: apply tiny 4 ms edge taper to prevent a hard step click.
      const edge = Math.min(Math.round(sampleRate * 0.004), Math.floor(len * 0.05));
      for (let i = 0; i < edge; i++) {
        const w = 0.5 * (1 - Math.cos((Math.PI * i) / edge));
        out[i] *= w;
        out[len - 1 - i] *= w;
      }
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
  opts: { beatsPerBar?: number; preferredBpm?: number } = {},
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
      // Pick the transient closest to stopSample (preferring stronger attacks when tied).
      let best = nearStop[0];
      let bestCost = Math.abs(best.sample - clampedStop) / Math.max(1, best.strength);
      for (const cand of nearStop.slice(1)) {
        const cost = Math.abs(cand.sample - clampedStop) / Math.max(1, cand.strength);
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
  const cleaned = cleanGuitarTake(wrapped, sampleRate);
  const loopTransients = detectLoopTransients(cleaned, sampleRate);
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

  const transients = detectLoopTransients(samples, sampleRate);
  if (transients.length < 2) {
    return { shiftSamples: 0, shiftMs: 0, matchedCount: transients.length, medianScatterMs: 0 };
  }

  const sub = opts.subdivision ?? 2;
  const stepSamples = loopLen / (totalBeats * sub);
  const maxShiftSamples = Math.min(Math.round(((opts.maxShiftMs ?? 130) / 1000) * sampleRate), stepSamples * 0.45);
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
 * Find the best waveform phase correlation lag in [minLag, maxLag] for glitch-free WSOLA grain splicing.
 */
function findBestCorrelationLag(
  buf: Float32Array,
  anchorPos: number,
  winLen: number,
  minLag: number,
  maxLag: number,
): number {
  const len = buf.length;
  let bestLag = minLag;
  let bestScore = -Infinity;
  const stride = Math.max(1, Math.floor(winLen / 96));

  for (let lag = minLag; lag <= maxLag; lag += 2) {
    let dot = 0;
    let e1 = 0;
    let e2 = 0;
    for (let j = 0; j < winLen; j += stride) {
      const a = buf[(anchorPos + j + len) % len];
      const b = buf[(anchorPos - lag + j + len) % len];
      dot += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const denom = Math.sqrt(e1 * e2) + 1e-9;
    const score = dot / denom;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  return bestLag;
}

/**
 * Non-destructive Elastic Groove Tighten (Beat-Detective + WSOLA sustain splice):
 * 1. Applies circular `pocketShiftMs` first.
 * 2. Detects guitar transients and gently pulls early/late hits toward the musical pocket
 *    (preferring Layer 1's actual human hits if `referenceTransients` is given, else subdivision grid).
 * 3. Preserves every pick attack 100% sample-for-sample untouched, performing all micro-stretches
 *    or trims inside the decaying sustain tail using phase-correlated WSOLA raised-cosine crossfades.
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

  const transients = detectLoopTransients(shifted, sampleRate);
  if (transients.length === 0) {
    return { buffer: shifted, alignedCount: 0, medianErrorBeforeMs: null, medianErrorAfterMs: null, markers: [] };
  }

  const sub = opts.subdivision ?? 2;
  const stepSamples = len / (totalBeats * sub);
  const captureRadius = Math.min(Math.round(sampleRate * 0.095), stepSamples * 0.38);
  const refRadius = Math.round(sampleRate * 0.08);
  const minSegSamples = Math.round(sampleRate * 0.055);

  interface Anchor {
    src: number;
    dst: number;
    target: number;
    beforeErrMs: number;
    afterErrMs: number;
    moved: boolean;
  }

  const anchors: Anchor[] = [];
  for (const tr of transients) {
    const target = nearestMusicalTarget(tr.sample, len, stepSamples, opts.referenceTransients, refRadius);
    const delta = circularDelta(target, tr.sample, len);
    const absErrMs = (Math.abs(delta) / sampleRate) * 1000;
    const withinCapture = Math.abs(delta) <= captureRadius;
    const appliedDelta = withinCapture && strength > 0.01 ? Math.round(delta * strength) : 0;
    const dst = tr.sample + appliedDelta;
    const afterErrMs = (Math.abs(delta - appliedDelta) / sampleRate) * 1000;
    anchors.push({
      src: tr.sample,
      dst,
      target,
      beforeErrMs: absErrMs,
      afterErrMs,
      moved: Math.abs(appliedDelta) >= Math.round(sampleRate * 0.002),
    });
  }

  // Enforce strictly increasing destination anchors so segments never invert or crush attacks.
  for (let i = 1; i < anchors.length; i++) {
    const prev = anchors[i - 1];
    if (anchors[i].dst < prev.dst + minSegSamples) {
      anchors[i].dst = Math.min(anchors[i].src, prev.dst + minSegSamples);
      if (anchors[i].dst < prev.dst + minSegSamples) {
        anchors[i].dst = prev.dst + minSegSamples;
      }
      anchors[i].afterErrMs = (Math.abs(circularDelta(anchors[i].target, anchors[i].dst, len)) / sampleRate) * 1000;
    }
  }
  // Ensure the wrap-around gap from the last anchor to first+len also respects minSegSamples.
  if (anchors.length > 0) {
    const first = anchors[0];
    const last = anchors[anchors.length - 1];
    if (first.dst + len < last.dst + minSegSamples) {
      last.dst = first.dst + len - minSegSamples;
      last.afterErrMs = (Math.abs(circularDelta(last.target, last.dst, len)) / sampleRate) * 1000;
    }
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

    const attackProtect = Math.min(Math.round(sampleRate * 0.022), Math.floor(Math.min(oldLen, newLen) * 0.42));

    if (newLen < oldLen) {
      // Shorten segment by trimming out of the decaying tail before the next attack,
      // with a phase-matched raised-cosine crossfade.
      const xfade = Math.min(Math.round(sampleRate * 0.016), Math.floor((newLen - attackProtect) * 0.5));
      const cutPos = Math.max(attackProtect, newLen - xfade);
      for (let k = 0; k < cutPos; k++) {
        writeWrap(dstStart + k, readWrap(srcStart + k));
      }
      if (xfade > 4) {
        const tailSrcStart = srcStart + oldLen - xfade;
        for (let k = 0; k < xfade; k++) {
          const t = k / xfade;
          const wOut = 0.5 * (1 + Math.cos(Math.PI * t));
          const wIn = 1 - wOut;
          const a = readWrap(srcStart + cutPos + k);
          const b = readWrap(tailSrcStart + k);
          writeWrap(dstStart + cutPos + k, a * wOut + b * wIn);
        }
      }
    } else {
      // Lengthen segment: copy full intact attack + sustain, then WSOLA-extend the decaying tail
      // using a pitch-period correlation-matched grain so there is zero click or pitch wobble.
      const extra = newLen - oldLen;
      const tailGuard = Math.min(Math.round(sampleRate * 0.008), Math.floor(oldLen * 0.15));
      const splicePoint = Math.max(attackProtect, oldLen - tailGuard);

      // Copy up to splicePoint untouched.
      for (let k = 0; k < splicePoint; k++) {
        writeWrap(dstStart + k, readWrap(srcStart + k));
      }

      // WSOLA pitch-period search in sustain region (6 ms .. 38 ms back, covers down to ~26 Hz / E2 = 12.2 ms).
      const availSustain = Math.max(0, splicePoint - attackProtect);
      const minLag = Math.min(Math.round(sampleRate * 0.006), Math.max(8, Math.floor(availSustain * 0.35)));
      const maxLag = Math.min(Math.round(sampleRate * 0.038), Math.max(minLag + 4, Math.floor(availSustain * 0.85)));
      const corrWin = Math.min(Math.round(sampleRate * 0.014), Math.max(16, Math.floor(availSustain * 0.4)));
      const lag = availSustain >= minLag + corrWin
        ? findBestCorrelationLag(shifted, (srcStart + splicePoint - corrWin + len) % len, corrWin, minLag, maxLag)
        : Math.max(16, minLag);

      const xfade = Math.min(Math.round(sampleRate * 0.014), Math.max(8, Math.floor(lag * 0.5)));
      let written = 0;
      let grainCursor = splicePoint - lag;

      while (written < extra) {
        const chunk = Math.min(lag, extra - written);
        for (let k = 0; k < chunk; k++) {
          const outIdx = dstStart + splicePoint + written + k;
          const gSample = readWrap(srcStart + grainCursor + k);
          if (written === 0 && k < xfade) {
            // Smooth entry from original sustain into the repeated pitch-matched grain.
            const t = k / xfade;
            const wIn = 0.5 * (1 - Math.cos(Math.PI * t));
            const orig = readWrap(srcStart + splicePoint + k);
            writeWrap(outIdx, orig * (1 - wIn) + gSample * wIn);
          } else {
            writeWrap(outIdx, gSample);
          }
        }
        written += chunk;
        // Loop gently over the same matched sustain period if extra > lag.
        grainCursor = splicePoint - lag;
      }

      // Smoothly rejoin the pre-next-attack tailGuard!
      const joinFade = Math.min(xfade, tailGuard);
      for (let k = 0; k < tailGuard; k++) {
        const outIdx = dstStart + splicePoint + extra + k;
        const origTail = readWrap(srcStart + splicePoint + k);
        if (k < joinFade) {
          const t = k / joinFade;
          const wIn = 0.5 * (1 - Math.cos(Math.PI * t));
          const extSample = readWrap(srcStart + grainCursor + (extra % Math.max(1, lag)) + k);
          writeWrap(outIdx, extSample * (1 - wIn) + origTail * wIn);
        } else {
          writeWrap(outIdx, origTail);
        }
      }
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
  const lateSamples = Math.round(sampleRate * 0.34);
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
    roundTripMs: Math.max(0, Math.min(340, Math.round(median))),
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
