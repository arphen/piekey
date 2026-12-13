// Non-destructive, formant-preserving TD-PSOLA vocal pitch correction ("Autotune").
//
// Runs offline on a recorded vocal loop buffer only when `amount > 0`, so playback uses
// zero extra audio-thread CPU and turning `amount` back to 0 restores the exact raw take.
//
// Key design choices for clean, musical vocals:
// 1. YIN-style normalized difference pitch tracker (75–950 Hz) + 3-frame median smoothing
//    prevents octave jumps.
// 2. Unvoiced frames (consonants s/t/f/k/sh, breaths, silence) are passed 100% untouched.
// 3. Pitch-synchronous overlap-add (TD-PSOLA) shifts pitch by re-spacing Hann-windowed
//    glottal periods without shifting vocal formants or changing loop duration.

export type AutotuneScale = "chromatic" | "major" | "minor" | "major-pent" | "minor-pent";

export interface AutotuneSettings {
  /** Correction strength 0..100 (0 = bypassed, 40–65 = natural studio tuning, 90–100 = tight pop snap). */
  amount: number;
  /** Root pitch class 0..11 (0 = C, 1 = C#, ..., 11 = B). Ignored when scale is "chromatic". */
  key: number;
  scale: AutotuneScale;
}

export const AUTOTUNE_KEYS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"] as const;

export const AUTOTUNE_SCALES: readonly { id: AutotuneScale; label: string; intervals: readonly number[] }[] = [
  { id: "chromatic", label: "Chromatic", intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { id: "major", label: "Major", intervals: [0, 2, 4, 5, 7, 9, 11] },
  { id: "minor", label: "Minor", intervals: [0, 2, 3, 5, 7, 8, 10] },
  { id: "major-pent", label: "Maj Pent", intervals: [0, 2, 4, 7, 9] },
  { id: "minor-pent", label: "Min Pent", intervals: [0, 3, 5, 7, 10] },
];

export function defaultAutotuneSettings(): AutotuneSettings {
  return { amount: 0, key: 0, scale: "chromatic" };
}

/** Snap a continuous MIDI pitch to the nearest allowed note in `(key, scale)`. */
export function snapMidiToScale(midi: number, key: number, scale: AutotuneScale): number {
  if (scale === "chromatic") return Math.round(midi);
  const spec = AUTOTUNE_SCALES.find((s) => s.id === scale) ?? AUTOTUNE_SCALES[0];
  const root = ((Math.round(key) % 12) + 12) % 12;
  const baseOctave = Math.floor(midi / 12) * 12;
  let best = Math.round(midi);
  let bestDist = Infinity;

  for (let oct = -1; oct <= 1; oct++) {
    for (const iv of spec.intervals) {
      const cand = baseOctave + oct * 12 + ((root + iv) % 12);
      const dist = Math.abs(cand - midi);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
  }
  return best;
}

function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

/**
 * YIN-based monophonic vocal pitch estimator for a single analysis frame.
 * Returns `{ hz, confidence }` or `null` if the frame is unvoiced (silence, breath, consonant).
 */
export function detectVocalPitchFrame(
  samples: Float32Array,
  start: number,
  winLen: number,
  sampleRate: number,
): { hz: number; period: number; confidence: number } | null {
  if (start < 0 || start + winLen > samples.length) return null;

  // 1. RMS gate + zero-crossing rate check to reject silence and sibilant consonants (s/f/sh/t).
  let energy = 0;
  let zcr = 0;
  let prev = samples[start];
  for (let i = 0; i < winLen; i++) {
    const s = samples[start + i];
    energy += s * s;
    if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) zcr++;
    prev = s;
  }
  const rms = Math.sqrt(energy / winLen);
  if (rms < 0.008) return null;
  // Unvoiced fricatives/sibilants have very high zero-crossing rates (> ~3200 Hz equivalent).
  if ((zcr / winLen) * sampleRate > 4200) return null;

  // Vocal fundamental range: ~75 Hz .. 950 Hz
  const minLag = Math.max(12, Math.floor(sampleRate / 950));
  const maxLag = Math.min(Math.floor(winLen / 2) - 1, Math.ceil(sampleRate / 75));
  if (maxLag <= minLag + 4) return null;

  const half = Math.floor(winLen / 2);
  const diff = new Float32Array(maxLag + 1);
  // Downsample inner sum stride slightly for 48 kHz speed while preserving full lag accuracy.
  const stride = sampleRate >= 44100 ? 2 : 1;

  for (let tau = minLag; tau <= maxLag; tau++) {
    let sum = 0;
    for (let j = 0; j < half; j += stride) {
      const d = samples[start + j] - samples[start + j + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  // Cumulative mean normalized difference function (YIN CMNDF)
  const cmndf = new Float32Array(maxLag + 1);
  cmndf[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    // Approximate low-tau energy cleanly using first computed tau when tau < minLag
    const val = tau < minLag ? diff[minLag] : diff[tau];
    running += val;
    cmndf[tau] = running > 1e-12 ? (val * tau) / running : 1;
  }

  // Find first local minimum below the YIN voicing threshold (0.18).
  const threshold = 0.18;
  let bestTau = -1;
  for (let tau = minLag + 1; tau < maxLag; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 < maxLag && cmndf[tau + 1] < cmndf[tau]) tau++;
      bestTau = tau;
      break;
    }
  }
  if (bestTau < 0) {
    // Fall back to global minimum only if strongly periodic (< 0.24).
    let minVal = 0.24;
    for (let tau = minLag + 1; tau < maxLag; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau];
        bestTau = tau;
      }
    }
  }
  if (bestTau < 0) return null;

  // Parabolic interpolation around bestTau for sub-sample period accuracy.
  const y0 = cmndf[bestTau - 1];
  const y1 = cmndf[bestTau];
  const y2 = cmndf[bestTau + 1];
  const denom = 2 * (y0 - 2 * y1 + y2);
  const shift = Math.abs(denom) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (y0 - y2) / denom)) : 0;
  const period = bestTau + shift;
  const hz = sampleRate / period;
  if (hz < 75 || hz > 950) return null;

  return { hz, period, confidence: Math.max(0, Math.min(1, 1 - y1)) };
}

/**
 * Apply formant-preserving TD-PSOLA pitch correction to a mono vocal buffer.
 * Returns the original buffer untouched when `settings.amount <= 0`.
 */
export function applyVocalAutotune(
  input: Float32Array,
  sampleRate: number,
  settings: AutotuneSettings,
): Float32Array {
  const strength = Math.max(0, Math.min(1, settings.amount / 100));
  if (strength < 0.01 || input.length < 1024 || sampleRate < 16000) {
    return input;
  }

  const len = input.length;
  const winLen = Math.min(len, Math.max(512, Math.round(sampleRate * 0.032))); // ~32 ms window (covers down to ~75 Hz)
  const hop = Math.max(128, Math.round(sampleRate * 0.008)); // 8 ms hop
  const nFrames = Math.max(1, Math.floor((len - winLen) / hop) + 1);

  const rawMidi = new Float32Array(nFrames);
  const rawPeriod = new Float32Array(nFrames);
  const voiced = new Uint8Array(nFrames);

  for (let f = 0; f < nFrames; f++) {
    const res = detectVocalPitchFrame(input, f * hop, winLen, sampleRate);
    if (res) {
      voiced[f] = 1;
      rawMidi[f] = hzToMidi(res.hz);
      rawPeriod[f] = res.period;
    }
  }

  // 3-frame median filter on voiced frames to eliminate single-frame octave glitches & isolated noise spikes.
  const smoothMidi = new Float32Array(nFrames);
  const smoothPeriod = new Float32Array(nFrames);
  const cleanVoiced = new Uint8Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    if (!voiced[f]) continue;
    const prev = f > 0 && voiced[f - 1];
    const next = f + 1 < nFrames && voiced[f + 1];
    if (!prev && !next) continue; // drop isolated 8 ms blip
    cleanVoiced[f] = 1;
    if (prev && next) {
      const a = rawMidi[f - 1];
      const b = rawMidi[f];
      const c = rawMidi[f + 1];
      const med = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);
      smoothMidi[f] = med;
      smoothPeriod[f] = sampleRate / (440 * Math.pow(2, (med - 69) / 12));
    } else {
      smoothMidi[f] = rawMidi[f];
      smoothPeriod[f] = rawPeriod[f];
    }
  }

  // Compute target pitch-shift ratio per frame with gentle temporal smoothing (higher strength = faster retune snap).
  const frameRatio = new Float32Array(nFrames);
  frameRatio.fill(1);
  // Retune smoothing: 100% strength = near-instant pop snap (alpha=0.85), 50% = natural smooth vocal glide (alpha=0.42).
  const ratioAlpha = 0.25 + strength * 0.62;
  let curRatio = 1;
  let anyShifted = false;

  for (let f = 0; f < nFrames; f++) {
    if (!cleanVoiced[f]) {
      curRatio = 1;
      continue;
    }
    const midi = smoothMidi[f];
    const target = snapMidiToScale(midi, settings.key, settings.scale);
    const delta = target - midi;
    // Clamp correction to ±3.5 semitones so tracking glitches never cause wild pitch jumps.
    const clampedDelta = Math.max(-3.5, Math.min(3.5, delta));
    const applied = clampedDelta * strength;
    const desiredRatio = Math.pow(2, applied / 12);
    curRatio = f > 0 && cleanVoiced[f - 1]
      ? curRatio + ratioAlpha * (desiredRatio - curRatio)
      : desiredRatio;
    frameRatio[f] = curRatio;
    if (Math.abs(curRatio - 1) > 0.004) anyShifted = true;
  }

  if (!anyShifted) return input;

  // Start with a copy of the original signal so all unvoiced regions (consonants/breaths) stay 100% untouched.
  const out = new Float32Array(input);
  const xfadeSamples = Math.round(sampleRate * 0.008);

  // Process each contiguous voiced island with phase-locked TD-PSOLA.
  let fStart = 0;
  while (fStart < nFrames) {
    if (!cleanVoiced[fStart]) {
      fStart++;
      continue;
    }
    let fEnd = fStart;
    while (fEnd + 1 < nFrames && cleanVoiced[fEnd + 1]) fEnd++;

    const segStart = Math.max(0, fStart * hop);
    const segEnd = Math.min(len, fEnd * hop + Math.round(winLen * 0.5));
    const segLen = segEnd - segStart;

    if (segLen >= Math.round(sampleRate * 0.024)) {
      const periodAt = (sampleIdx: number): number => {
        const fi = Math.max(fStart, Math.min(fEnd, Math.round((sampleIdx - winLen * 0.25) / hop)));
        return Math.max(sampleRate / 950, Math.min(sampleRate / 75, smoothPeriod[fi] || sampleRate / 220));
      };
      const ratioAt = (sampleIdx: number): number => {
        const fi = Math.max(fStart, Math.min(fEnd, Math.round((sampleIdx - winLen * 0.25) / hop)));
        return Math.max(0.75, Math.min(1.35, frameRatio[fi] || 1));
      };

      // 1. Place analysis pitch marks locked to local waveform maxima across the voiced island.
      const marks: number[] = [];
      const markPeriods: number[] = [];
      let t = segStart;
      const p0 = periodAt(t);
      // Anchor first mark to local positive peak inside first period.
      let firstPeak = t;
      let firstVal = -Infinity;
      const firstLim = Math.min(segEnd - 1, Math.round(t + p0));
      for (let i = t; i <= firstLim; i++) {
        if (input[i] > firstVal) {
          firstVal = input[i];
          firstPeak = i;
        }
      }
      t = firstPeak;

      while (t < segEnd) {
        const per = periodAt(t);
        marks.push(t);
        markPeriods.push(per);
        const nominalNext = t + per;
        if (nominalNext >= segEnd) break;
        // Refine next mark to local waveform peak within ±22% of period for phase coherence.
        const searchR = Math.max(2, Math.round(per * 0.22));
        const lo = Math.max(Math.round(t + per * 0.65), Math.round(nominalNext - searchR));
        const hi = Math.min(segEnd - 1, Math.round(nominalNext + searchR));
        let bestIdx = Math.round(nominalNext);
        let bestVal = -Infinity;
        for (let i = lo; i <= hi; i++) {
          if (input[i] > bestVal) {
            bestVal = input[i];
            bestIdx = i;
          }
        }
        t = bestIdx;
      }

      // 2. Synthesize pitch-shifted island via Hann-windowed overlap-add!
      if (marks.length >= 2) {
        const syn = new Float32Array(segLen);
        const wSum = new Float32Array(segLen);

        let synPos = marks[0];
        let markIdx = 0;

        while (synPos < segEnd) {
          // Advance closest analysis mark to synPos.
          while (markIdx + 1 < marks.length && Math.abs(marks[markIdx + 1] - synPos) <= Math.abs(marks[markIdx] - synPos)) {
            markIdx++;
          }
          const srcMark = marks[markIdx];
          const srcPer = markPeriods[markIdx];
          const ratio = ratioAt(synPos);
          const halfWin = Math.max(12, Math.round(srcPer));
          const fullWin = halfWin * 2;

          for (let k = -halfWin; k <= halfWin; k++) {
            const dstGlobal = Math.round(synPos) + k;
            const dstLocal = dstGlobal - segStart;
            const srcGlobal = srcMark + k;
            if (dstLocal < 0 || dstLocal >= segLen || srcGlobal < 0 || srcGlobal >= len) continue;
            const w = 0.5 * (1 + Math.cos((Math.PI * k) / halfWin));
            syn[dstLocal] += input[srcGlobal] * w;
            wSum[dstLocal] += w;
          }

          // Advance synthesis pitch mark by T_out = T_in / ratio (preserving exact time alignment!).
          const stepOut = Math.max(10, srcPer / ratio);
          if (fullWin <= 0) break;
          synPos += stepOut;
        }

        // Normalize overlap-add weights and blend seamlessly at voiced/unvoiced edges.
        const edge = Math.min(xfadeSamples, Math.floor(segLen * 0.25));
        for (let i = 0; i < segLen; i++) {
          if (wSum[i] < 1e-4) continue;
          const val = syn[i] / wSum[i];
          let blend = 1;
          if (edge > 2) {
            if (i < edge) blend = 0.5 - 0.5 * Math.cos((Math.PI * i) / edge);
            else if (i >= segLen - edge) blend = 0.5 - 0.5 * Math.cos((Math.PI * (segLen - 1 - i)) / edge);
          }
          out[segStart + i] = out[segStart + i] * (1 - blend) + val * blend;
        }
      }
    }

    fStart = fEnd + 1;
  }

  return out;
}
