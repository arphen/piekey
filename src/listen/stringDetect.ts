import { OPEN_MIDI } from "../core/scales";
import { fft } from "./spectrum";

// Acoustic guitar-string identification from a mono microphone or DI signal.
//
// Two strings playing the same pitch (e.g. E4 on open high e, B fret 5, G fret 9, D fret 14)
// differ systematically in two physical ways:
//   1. Inharmonicity (beta): string stiffness sharpens the k-th partial to
//        f_k = k * f_0 * sqrt(1 + beta * k^2)
//      Because beta ~ d_core^4 / (T * L^2), fretting at fret n shortens L by 2^(-n/12), giving
//        beta(s, n) ≈ beta_0(s) * 2^(n * fretSlope / 6)
//      Adjacent strings at a unison differ by ~1.8x–4.5x in beta, largely independent of room EQ,
//      mic distance, or picking strength.
//   2. Harmonic brightness / roll-off (hiLoDb): thicker/wound strings and shorter fretted speaking
//      lengths damp upper harmonics (k = 5..9) faster relative to low harmonics (k = 1..3), which
//      breaks ties between wound and plain strings (e.g. acoustic wound G vs plain B).
//
// Measuring each open string once during guitar calibration fits beta_0(s) and hiLoDb_0(s) to the
// player's exact instrument and gauges. When a note is sustained (~50–200 ms), multiple frames are
// aggregated and turned into a posterior distribution over valid (string, fret) spots.

export const STRING_NAMES = ["e", "B", "G", "D", "A", "E"] as const;
export const MAX_DETECT_FRET = 20;

const MIN_HARMONICS = 4;
const MAX_HARMONICS = 14;
const MAX_ANALYSIS_HZ = 7600;
const MIN_BETA = 3e-6;
const MAX_BETA = 5e-3;
const DEFAULT_FRET_SLOPE = 0.96; // slight fretting tension rise softens pure 1.0 slightly
const FRET_ROLLOFF_DB = 0.45; // upper harmonic attenuation per fret (dB)
const SIGMA_LOG_BETA = 0.30; // ~±35% tolerance in beta around model curve
const SIGMA_HILO_DB = 5.8; // gentle weight on spectral tilt so pick position never overrides beta
const HUBER_CENTS = 3.5;

export interface HarmonicSignature {
  f0: number;
  beta: number | null;
  betaQuality: number; // 0..1
  harmonics: number;
  hiLoDb: number | null;
  centroidK: number | null;
  rms: number;
}

export interface StringBaseline {
  string: number; // 0 = high e .. 5 = low E (matches OPEN_MIDI)
  midi: number;
  beta0: number;
  hiLoDb0: number;
  samples: number; // 0 when using stock physics fallback
}

export interface StringModel {
  v: 1;
  calibrated: boolean;
  fretSlope: number;
  strings: StringBaseline[]; // length 6, indexed 0 = high e .. 5 = low E
}

export interface StringCandidate {
  string: number; // 0 = high e .. 5 = low E
  fret: number;
  prob: number;
  expectedBeta: number;
  score: number;
}

export interface StringEstimate {
  midi: number;
  string: number;
  fret: number;
  confidence: number; // 0..1
  margin: number; // prob[0] - prob[1], or 1 when only one string can play this pitch
  beta: number | null;
  hiLoDb: number | null;
  frames: number;
  calibrated: boolean;
  candidates: StringCandidate[];
}

/** Stock priors for a typical steel-string guitar before per-instrument calibration. */
export const STOCK_STRING_MODEL: StringModel = {
  v: 1,
  calibrated: false,
  fretSlope: DEFAULT_FRET_SLOPE,
  strings: [
    { string: 0, midi: OPEN_MIDI[0], beta0: 2.2e-5, hiLoDb0: -11, samples: 0 },
    { string: 1, midi: OPEN_MIDI[1], beta0: 5.5e-5, hiLoDb0: -13, samples: 0 },
    { string: 2, midi: OPEN_MIDI[2], beta0: 6.5e-5, hiLoDb0: -15, samples: 0 },
    { string: 3, midi: OPEN_MIDI[3], beta0: 6.8e-5, hiLoDb0: -16, samples: 0 },
    { string: 4, midi: OPEN_MIDI[4], beta0: 9.5e-5, hiLoDb0: -17, samples: 0 },
    { string: 5, midi: OPEN_MIDI[5], beta0: 1.45e-4, hiLoDb0: -18, samples: 0 },
  ],
};

let activeModel: StringModel = STOCK_STRING_MODEL;

export function setActiveStringModel(model: StringModel | null): void {
  activeModel = model && isValidStringModel(model) ? model : STOCK_STRING_MODEL;
}

export function getActiveStringModel(): StringModel {
  return activeModel;
}

export function isValidStringModel(value: unknown): value is StringModel {
  if (!value || typeof value !== "object") return false;
  const m = value as Partial<StringModel>;
  if (m.v !== 1 || typeof m.calibrated !== "boolean" || typeof m.fretSlope !== "number" || !Number.isFinite(m.fretSlope)) return false;
  if (!Array.isArray(m.strings) || m.strings.length !== 6) return false;
  return m.strings.every(
    (s, i) =>
      s &&
      typeof s === "object" &&
      s.string === i &&
      s.midi === OPEN_MIDI[i] &&
      typeof s.beta0 === "number" &&
      Number.isFinite(s.beta0) &&
      s.beta0 >= MIN_BETA &&
      s.beta0 <= MAX_BETA &&
      typeof s.hiLoDb0 === "number" &&
      Number.isFinite(s.hiLoDb0) &&
      typeof s.samples === "number" &&
      s.samples >= 0,
  );
}

// Reusable Blackman windows and zero-padded FFT scratch buffers to avoid per-frame allocations.
const blackmanCache = new Map<number, Float32Array>();
const fftScratch = new Map<number, { re: Float32Array; im: Float32Array; db: Float32Array }>();

function blackmanWindow(n: number): Float32Array {
  let w = blackmanCache.get(n);
  if (!w) {
    w = new Float32Array(n);
    const denom = Math.max(1, n - 1);
    for (let i = 0; i < n; i++) {
      const p = (2 * Math.PI * i) / denom;
      w[i] = 0.42 - 0.5 * Math.cos(p) + 0.08 * Math.cos(2 * p);
    }
    blackmanCache.set(n, w);
  }
  return w;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function paddedSpectrumDb(buf: Float32Array): { db: Float32Array; fftLen: number; rms: number } {
  const n = buf.length;
  // 4x zero-padding for 4096-sample frames (16384-pt FFT -> 2.93 Hz bins at 48 kHz)
  const fftLen = Math.min(16384, Math.max(8192, nextPow2(n * 4)));
  let s = fftScratch.get(fftLen);
  if (!s) {
    s = {
      re: new Float32Array(fftLen),
      im: new Float32Array(fftLen),
      db: new Float32Array(fftLen >> 1),
    };
    fftScratch.set(fftLen, s);
  }
  const { re, im, db } = s;
  const w = blackmanWindow(n);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += buf[i];
  mean /= Math.max(1, n);

  let energy = 0;
  for (let i = 0; i < n; i++) {
    const x = buf[i] - mean;
    energy += x * x;
    re[i] = x * w[i];
    im[i] = 0;
  }
  re.fill(0, n);
  im.fill(0, n);
  fft(re, im);

  const half = fftLen >> 1;
  for (let k = 0; k < half; k++) {
    db[k] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-20);
  }
  return { db, fftLen, rms: Math.sqrt(energy / Math.max(1, n)) };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function median(xs: readonly number[]): number {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function localFloorDb(db: Float32Array, centerBin: number, halfSpanBins: number, excludeBins: number): number {
  const lo = Math.max(2, centerBin - halfSpanBins);
  const hi = Math.min(db.length - 3, centerBin + halfSpanBins);
  const vals: number[] = [];
  for (let b = lo; b <= hi; b++) {
    if (Math.abs(b - centerBin) <= excludeBins) continue;
    vals.push(db[b]);
  }
  if (!vals.length) return -120;
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1];
}

interface MatchedHarmonic {
  k: number;
  freq: number;
  db: number;
  snr: number;
}

function findPeakInRange(
  db: Float32Array,
  binHz: number,
  loHz: number,
  hiHz: number,
  f0Hz: number,
): { freq: number; db: number; snr: number } | null {
  const lo = Math.max(2, Math.floor(loHz / binHz));
  const hi = Math.min(db.length - 3, Math.ceil(hiHz / binHz));
  if (hi <= lo) return null;

  let bestBin = -1;
  let bestVal = -Infinity;
  for (let b = lo; b <= hi; b++) {
    const v = db[b];
    if (v > bestVal && v >= db[b - 1] && v >= db[b + 1]) {
      bestVal = v;
      bestBin = b;
    }
  }
  if (bestBin < 0) return null;

  const halfSpan = Math.max(8, Math.round((0.42 * f0Hz) / binHz));
  const exclude = Math.max(4, Math.round(18 / binHz));
  const floor = localFloorDb(db, bestBin, halfSpan, exclude);
  const snr = bestVal - floor;
  if (snr < 9) return null;

  const a = db[bestBin - 1];
  const v = db[bestBin];
  const c = db[bestBin + 1];
  const den = a - 2 * v + c;
  const shift = den < -1e-9 ? clamp((0.5 * (a - c)) / den, -0.5, 0.5) : 0;
  return { freq: (bestBin + shift) * binHz, db: v, snr };
}

interface RegressionFit {
  f0: number;
  beta: number;
  madCents: number;
}

/**
 * Exact linearized fit of f_k = k * f_0 * sqrt(1 + beta * k^2):
 *   (f_k / k)^2 = a + b * k^2, where a = f_0^2 and beta = b / a.
 * Initialized with Theil-Sen median pairwise slope (immune to single-harmonic body resonances)
 * and refined with 2-pass Huber IRLS.
 */
function fitInharmonicity(peaks: readonly MatchedHarmonic[]): RegressionFit | null {
  if (peaks.length < 3) return null;
  const xs = peaks.map((p) => p.k * p.k);
  const ys = peaks.map((p) => (p.freq / p.k) ** 2);
  const baseWeights = peaks.map((p) => {
    const snrW = clamp((p.snr - 7) / 22, 0.15, 1.0);
    // Slightly de-weight fundamental on acoustic guitars where body coupling pulls f1 by 1-2 Hz
    return p.k === 1 ? snrW * 0.65 : snrW;
  });

  // Robust Theil-Sen seed so a single outlier harmonic cannot hijack IRLS
  const slopes: number[] = [];
  for (let i = 0; i < peaks.length; i++) {
    for (let j = i + 1; j < peaks.length; j++) {
      const dx = xs[j] - xs[i];
      if (dx <= 0) continue;
      slopes.push((ys[j] - ys[i]) / dx);
    }
  }
  if (!slopes.length) return null;
  let b = median(slopes);
  let a = median(peaks.map((_, i) => ys[i] - b * xs[i]));
  if (a <= 100) return null;

  const reweight = (curA: number, curB: number) =>
    peaks.map((p, i) => {
      const predSq = curA + curB * xs[i];
      if (predSq <= 1) return baseWeights[i] * 0.05;
      const predF = p.k * Math.sqrt(predSq);
      const errCents = Math.abs(1200 * Math.log2(p.freq / predF));
      if (errCents > 20) return baseWeights[i] * 0.02;
      const huber = errCents <= HUBER_CENTS ? 1 : HUBER_CENTS / errCents;
      return baseWeights[i] * huber;
    });

  let weights = reweight(a, b);
  for (let iter = 0; iter < 3; iter++) {
    let sw = 0;
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < peaks.length; i++) {
      const w = weights[i];
      sw += w;
      sx += w * xs[i];
      sy += w * ys[i];
    }
    if (sw <= 1e-12) return null;
    const mx = sx / sw;
    const my = sy / sw;

    let num = 0;
    let den = 0;
    for (let i = 0; i < peaks.length; i++) {
      const w = weights[i];
      const dx = xs[i] - mx;
      const dy = ys[i] - my;
      num += w * dx * dy;
      den += w * dx * dx;
    }
    if (den <= 1e-12) return null;
    const nextB = num / den;
    const nextA = my - nextB * mx;
    if (nextA <= 100) break;
    a = nextA;
    b = nextB;
    if (iter < 2) weights = reweight(a, b);
  }

  if (a <= 100) return null;
  const f0 = Math.sqrt(a);
  const beta = b / a;
  const errs = peaks.map((p) => {
    const predSq = Math.max(1, a + b * p.k * p.k);
    return Math.abs(1200 * Math.log2(p.freq / (p.k * Math.sqrt(predSq))));
  });
  return { f0, beta, madCents: median(errs) };
}

/**
 * Extract harmonic inharmonicity (beta) and spectral brightness from one audio frame around `f0Hint`.
 */
export function extractHarmonicSignature(buf: Float32Array, sampleRate: number, f0Hint: number): HarmonicSignature {
  const empty: HarmonicSignature = { f0: f0Hint, beta: null, betaQuality: 0, harmonics: 0, hiLoDb: null, centroidK: null, rms: 0 };
  if (!Number.isFinite(f0Hint) || f0Hint < 65 || f0Hint > 1400 || buf.length < 512) return empty;

  const { db, fftLen, rms } = paddedSpectrumDb(buf);
  if (rms < 0.0012) return { ...empty, rms };

  const binHz = sampleRate / fftLen;
  const maxHz = Math.min(MAX_ANALYSIS_HZ, sampleRate * 0.42);
  const maxK = Math.min(MAX_HARMONICS, Math.floor(maxHz / f0Hint));
  if (maxK < 3) return { ...empty, rms };

  const matched: MatchedHarmonic[] = [];
  let estF0 = f0Hint;
  let estBeta = 0;
  let refDb = -Infinity;

  for (let k = 1; k <= maxK; k++) {
    let predHz: number;
    let loCents: number;
    let hiCents: number;

    if (k <= 3) {
      predHz = k * estF0;
      loCents = -38;
      hiCents = 48;
    } else if (matched.length >= 3) {
      const prelim = fitInharmonicity(matched);
      if (prelim && prelim.beta >= 0 && prelim.beta <= MAX_BETA * 1.5 && prelim.madCents < 15) {
        estF0 = prelim.f0;
        estBeta = prelim.beta;
        predHz = k * estF0 * Math.sqrt(1 + estBeta * k * k);
        loCents = -30;
        hiCents = 38;
      } else {
        predHz = k * estF0;
        loCents = -25;
        hiCents = Math.min(140, 35 + k * 9);
      }
    } else {
      predHz = k * estF0;
      loCents = -25;
      hiCents = Math.min(140, 35 + k * 9);
    }

    let loHz = predHz * 2 ** (loCents / 1200);
    if (k <= 7) {
      // Keep the lower bound open down to pure harmonic k*estF0 so an early body-mode outlier never hides later partials
      loHz = Math.min(loHz, k * estF0 * 2 ** (-28 / 1200));
    }
    const hiHz = Math.min(maxHz, predHz * 2 ** (hiCents / 1200));
    const peak = findPeakInRange(db, binHz, loHz, hiHz, estF0);
    if (!peak) continue;
    if (k <= 4 && peak.db > refDb) refDb = peak.db;
    if (refDb > -Infinity && peak.db < refDb - 40) continue;

    matched.push({ k, freq: peak.freq, db: peak.db, snr: peak.snr });
    if (k <= 2) {
      // Gently anchor f0 on the first clean low harmonic
      estF0 = peak.freq / k;
    }
  }

  // Compute harmonic brightness features from matched harmonics
  const lowPeaks = matched.filter((p) => p.k >= 1 && p.k <= 3);
  const hiPeaks = matched.filter((p) => p.k >= 5 && p.k <= 9);
  const hiLoDb =
    lowPeaks.length >= 1 && hiPeaks.length >= 1
      ? hiPeaks.reduce((s, p) => s + p.db, 0) / hiPeaks.length - lowPeaks.reduce((s, p) => s + p.db, 0) / lowPeaks.length
      : null;

  let ampSum = 0;
  let kAmpSum = 0;
  for (const p of matched) {
    if (p.k > 10) continue;
    const amp = 10 ** ((p.db - (refDb > -Infinity ? refDb : p.db)) / 20);
    ampSum += amp;
    kAmpSum += p.k * amp;
  }
  const centroidK = ampSum > 1e-6 && matched.length >= 3 ? kAmpSum / ampSum : null;

  const maxMatchedK = matched.length ? matched[matched.length - 1].k : 0;
  const minNeeded = f0Hint >= 520 ? 3 : MIN_HARMONICS;
  if (matched.length < minNeeded || maxMatchedK < 4) {
    return { f0: estF0, beta: null, betaQuality: 0, harmonics: matched.length, hiLoDb, centroidK, rms };
  }

  const fit = fitInharmonicity(matched);
  if (!fit || !Number.isFinite(fit.beta) || fit.beta < MIN_BETA || fit.beta > MAX_BETA) {
    return { f0: fit?.f0 ?? estF0, beta: null, betaQuality: 0, harmonics: matched.length, hiLoDb, centroidK, rms };
  }

  const fitScore = clamp(1 - fit.madCents / 11, 0, 1);
  const leverageScore = clamp((maxMatchedK - 3) / 5.5, 0, 1);
  const countScore = clamp((matched.length - 2) / 5, 0, 1);
  const betaQuality = fitScore * leverageScore * countScore;

  return {
    f0: fit.f0,
    beta: betaQuality >= 0.08 ? fit.beta : null,
    betaQuality: betaQuality >= 0.08 ? betaQuality : 0,
    harmonics: matched.length,
    hiLoDb,
    centroidK,
    rms,
  };
}

/** Predict expected inharmonicity beta for `(string, fret)` under `model`. */
export function predictBeta(string: number, fret: number, model: StringModel = activeModel): number {
  const base = model.strings[string] ?? STOCK_STRING_MODEL.strings[string];
  return base.beta0 * 2 ** ((fret * model.fretSlope) / 6);
}

/** Predict expected upper-vs-lower harmonic dB ratio for `(string, fret)`. */
export function predictHiLoDb(string: number, fret: number, model: StringModel = activeModel): number {
  const base = model.strings[string] ?? STOCK_STRING_MODEL.strings[string];
  return base.hiLoDb0 - FRET_ROLLOFF_DB * fret;
}

/** Fit a per-guitar StringModel from open-string calibration signatures. */
export function fitStringModel(takes: readonly { midi: number; signatures: readonly HarmonicSignature[] }[]): StringModel {
  let calibratedCount = 0;
  const strings: StringBaseline[] = STOCK_STRING_MODEL.strings.map((stock) => {
    const take = takes.find((t) => t.midi === stock.midi);
    if (!take || !take.signatures.length) return { ...stock };

    const goodBetas = take.signatures
      .filter((s) => s.beta !== null && s.betaQuality >= 0.2)
      .map((s) => s.beta as number);
    const goodHiLo = take.signatures
      .filter((s) => s.hiLoDb !== null)
      .map((s) => s.hiLoDb as number);

    if (goodBetas.length < 2) {
      return {
        ...stock,
        hiLoDb0: goodHiLo.length >= 2 ? median(goodHiLo) : stock.hiLoDb0,
        samples: goodBetas.length,
      };
    }

    calibratedCount++;
    return {
      string: stock.string,
      midi: stock.midi,
      beta0: clamp(median(goodBetas), MIN_BETA, MAX_BETA),
      hiLoDb0: goodHiLo.length >= 2 ? median(goodHiLo) : stock.hiLoDb0,
      samples: goodBetas.length,
    };
  });

  return {
    v: 1,
    calibrated: calibratedCount >= 4,
    fretSlope: DEFAULT_FRET_SLOPE,
    strings,
  };
}

/** Valid `(string, fret)` spots on a standard 6-string neck for a MIDI note. */
export function candidatesForMidi(midi: number, maxFret = MAX_DETECT_FRET): { string: number; fret: number }[] {
  const out: { string: number; fret: number }[] = [];
  for (let s = 0; s < 6; s++) {
    const fret = midi - OPEN_MIDI[s];
    if (fret >= 0 && fret <= maxFret) out.push({ string: s, fret });
  }
  return out;
}

/**
 * Score all valid `(string, fret)` candidates for `midi` given an extracted harmonic signature.
 */
export function classifyString(
  sig: Pick<HarmonicSignature, "beta" | "betaQuality" | "hiLoDb">,
  midi: number,
  model: StringModel = activeModel,
  frames = 1,
): StringEstimate | null {
  const spots = candidatesForMidi(midi);
  if (!spots.length) return null;

  if (spots.length === 1) {
    const only = spots[0];
    return {
      midi,
      string: only.string,
      fret: only.fret,
      confidence: 0.99,
      margin: 1,
      beta: sig.beta,
      hiLoDb: sig.hiLoDb,
      frames,
      calibrated: model.calibrated,
      candidates: [
        {
          string: only.string,
          fret: only.fret,
          prob: 1,
          expectedBeta: predictBeta(only.string, only.fret, model),
          score: 0,
        },
      ],
    };
  }

  const hasBeta = sig.beta !== null && sig.beta >= MIN_BETA && sig.beta <= MAX_BETA && sig.betaQuality > 0.08;
  const hasHiLo = sig.hiLoDb !== null && Number.isFinite(sig.hiLoDb);
  const wBeta = hasBeta ? clamp(0.45 + 0.75 * sig.betaQuality, 0.45, 1.2) : 0;
  const wHiLo = hasHiLo ? (model.calibrated ? 0.32 : 0.14) : 0;

  if (wBeta === 0 && wHiLo === 0) {
    const uniform = 1 / spots.length;
    return {
      midi,
      string: spots[0].string,
      fret: spots[0].fret,
      confidence: 0,
      margin: 0,
      beta: null,
      hiLoDb: null,
      frames,
      calibrated: model.calibrated,
      candidates: spots.map((sp) => ({
        string: sp.string,
        fret: sp.fret,
        prob: uniform,
        expectedBeta: predictBeta(sp.string, sp.fret, model),
        score: 0,
      })),
    };
  }

  const logBeta = hasBeta ? Math.log(sig.beta as number) : 0;
  const raw = spots.map((sp) => {
    const expectedBeta = predictBeta(sp.string, sp.fret, model);
    let energy = 0;
    if (wBeta > 0) {
      const z = (logBeta - Math.log(expectedBeta)) / SIGMA_LOG_BETA;
      energy += 0.5 * wBeta * z * z;
    }
    if (wHiLo > 0) {
      const zh = ((sig.hiLoDb as number) - predictHiLoDb(sp.string, sp.fret, model)) / SIGMA_HILO_DB;
      energy += 0.5 * wHiLo * zh * zh;
    }
    // Very mild ergonomic prior against extreme upper-neck frets (>15) unless acoustics strongly agree
    if (sp.fret > 15) energy += 0.18 * (sp.fret - 15);
    return { ...sp, expectedBeta, score: energy };
  });

  const minScore = Math.min(...raw.map((r) => r.score));
  const weights = raw.map((r) => Math.exp(-(r.score - minScore)));
  const sumW = weights.reduce((a, b) => a + b, 0) || 1;
  const candidates: StringCandidate[] = raw
    .map((r, i) => ({
      string: r.string,
      fret: r.fret,
      prob: weights[i] / sumW,
      expectedBeta: r.expectedBeta,
      score: r.score,
    }))
    .sort((a, b) => b.prob - a.prob);

  const top = candidates[0];
  const second = candidates[1];
  const margin = top.prob - (second?.prob ?? 0);
  const frameBoost = clamp(0.68 + 0.12 * Math.min(3, frames), 0.68, 1.0);
  const evidenceQuality = hasBeta ? clamp(0.35 + 0.65 * sig.betaQuality, 0, 1) : 0.35;
  const calibrationCap = model.calibrated ? 0.98 : 0.72;
  const confidence = clamp(margin * evidenceQuality * frameBoost * (hasBeta ? 1.15 : 0.7), 0, calibrationCap);

  return {
    midi,
    string: top.string,
    fret: top.fret,
    confidence,
    margin,
    beta: sig.beta,
    hiLoDb: sig.hiLoDb,
    frames,
    calibrated: model.calibrated,
    candidates,
  };
}

export interface StringTracker {
  /** Feed one audio frame; returns a fresh/refined StringEstimate when a pitched note is sounding. */
  push(frame: { buf: Float32Array; sampleRate: number; now: number; rms: number }, midi: number | null, frequency: number | null, freshAttack?: boolean): StringEstimate | null;
  /** Latest estimate for the currently ringing note, if any. */
  current(): StringEstimate | null;
  reset(): void;
}

const SETTLE_MS = 24; // skip the noisy pick impact before locking sustain harmonics
const WINDOW_MS = 260; // collect golden sustain frames before high partials decay away
const MAX_NOTE_SAMPLES = 6;

/**
 * Stateful per-note harmonic aggregator.
 * Accumulates up to 6 clean sustain frames after a note onset and returns a stabilized StringEstimate.
 */
export function createStringTracker(getModel: () => StringModel = getActiveStringModel): StringTracker {
  let noteMidi: number | null = null;
  let startedAt = 0;
  let lastHeardAt = 0;
  let signatures: HarmonicSignature[] = [];
  let latest: StringEstimate | null = null;

  const reset = () => {
    noteMidi = null;
    startedAt = 0;
    lastHeardAt = 0;
    signatures = [];
    latest = null;
  };

  const push: StringTracker["push"] = (frame, midi, frequency, freshAttack = false) => {
    if (midi === null || frequency === null || frame.rms < 0.002) {
      if (noteMidi !== null && frame.now - lastHeardAt > 180) reset();
      return null;
    }

    const isNewNote = freshAttack || noteMidi !== midi || frame.now - lastHeardAt > 180;
    if (isNewNote) {
      noteMidi = midi;
      startedAt = frame.now;
      signatures = [];
      latest = null;
    }
    lastHeardAt = frame.now;

    const elapsed = frame.now - startedAt;
    // Once we have enough clean frames or passed the sustain window, keep returning the locked estimate
    if (signatures.length >= MAX_NOTE_SAMPLES || (elapsed > WINDOW_MS && latest !== null)) {
      return latest;
    }

    // On the very first attack frame (< SETTLE_MS), wait one frame if we can so pick noise clears,
    // unless only one string can physically play this pitch (instant certainty!).
    const possible = candidatesForMidi(midi);
    if (possible.length === 1) {
      latest = classifyString({ beta: null, betaQuality: 0, hiLoDb: null }, midi, getModel(), 1);
      return latest;
    }
    if (elapsed < SETTLE_MS && signatures.length === 0 && !freshAttack) {
      // Allow immediate single-frame check when the note was already ringing; skip only initial pick impact
    } else if (freshAttack && elapsed < SETTLE_MS) {
      return latest;
    }

    const sig = extractHarmonicSignature(frame.buf, frame.sampleRate, frequency);
    if (sig.beta !== null || sig.hiLoDb !== null) {
      signatures.push(sig);
    }
    if (!signatures.length) return latest;

    const betas = signatures.filter((s) => s.beta !== null).map((s) => s.beta as number);
    const qualities = signatures.filter((s) => s.beta !== null).map((s) => s.betaQuality);
    const hiLos = signatures.filter((s) => s.hiLoDb !== null).map((s) => s.hiLoDb as number);
    const aggBeta = betas.length ? median(betas) : null;
    // Consistency across frames boosts quality when multiple frames agree closely on beta
    let aggQuality = qualities.length ? Math.max(...qualities) : 0;
    if (betas.length >= 2 && aggBeta !== null) {
      const spread = median(betas.map((b) => Math.abs(Math.log(b / aggBeta))));
      const stability = clamp(1 - spread / 0.35, 0.45, 1.0);
      aggQuality = clamp((median(qualities) * 0.65 + Math.max(...qualities) * 0.35) * stability, 0, 1);
    }
    const aggHiLo = hiLos.length ? median(hiLos) : null;

    latest = classifyString(
      { beta: aggBeta, betaQuality: aggQuality, hiLoDb: aggHiLo },
      midi,
      getModel(),
      signatures.length,
    );
    return latest;
  };

  return {
    push,
    current: () => latest,
    reset,
  };
}
