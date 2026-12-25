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
// player's exact instrument and gauges.
//
// How beta is read matters most on the low E. Its first eight or so partials often arrive doubled by
// near-exact harmonics (pickup and preamp distortion, phantom partials), and following partials one
// by one from the bottom locks onto those and reads the string as far too flexible: a low E sounds
// like an A. So nothing is followed. Every spectral peak is collected, and each beta on a grid is
// scored by how many peaks land where it says they should, up to the 26th partial, where a stiff
// string is unmistakable. Each (string, fret) spot is then judged by the evidence near the beta it
// predicts, so exact harmonics, which no real spot predicts, cannot win by themselves.
//
// Low partials lie close together, so the tracker also joins overlapping input frames back into one
// longer stretch of the note: twice the length separates them twice as well.

export const STRING_NAMES = ["e", "B", "G", "D", "A", "E"] as const;
export const MAX_DETECT_FRET = 20;

const MIN_HARMONICS = 4;
const MAX_HARMONICS = 26;
const MAX_ANALYSIS_HZ = 7600;
const MIN_BETA = 3e-6;
const MAX_BETA = 5e-3;
const DEFAULT_FRET_SLOPE = 0.96; // slight fretting tension rise softens pure 1.0 slightly
const FRET_ROLLOFF_DB = 0.45; // upper harmonic attenuation per fret (dB)
const SIGMA_LOG_BETA = 0.3; // a single beta without evidence: ~±35% tolerance around the model curve
const SIGMA_LOG_BETA_STOCK = 0.22; // evidence judged against the stock string sets
const SIGMA_LOG_BETA_FITTED = 0.17; // measured on this guitar's own open strings
const SIGMA_HILO_DB = 5.8; // gentle weight on spectral tilt so pick position never overrides beta
const HUBER_CENTS = 3.5;

// Evidence grid: how well each beta explains the peaks heard (see `gatherEvidence`).
const GRID = 72;
const GRID_LO = Math.log(6e-6);
const GRID_STEP = (Math.log(2.4e-3) - GRID_LO) / (GRID - 1);
const EVIDENCE_WEIGHT = 1; // log-odds one more explained partial is worth
const FIT_WEIGHT = 0.5;
const PEAK_SNR_DB = 8;
const PEAK_RANGE_DB = 64; // weaker than this below the loudest peak is the window, not the string
const PEAK_FULL_DB = 16; // this far above the local floor a peak counts in full
const GHOST_FROM_K = 7; // from here up an exact harmonic and a stiff string's partial can be told apart
const GHOST_WEIGHT = 0.5;
const PEAK_TOL_HZ = 5; // how far from its predicted place a partial may lie
const F0_CENTS_LO = -30; // the periodicity pitch sits a little above the string's own f0
const F0_CENTS_HI = 12;
const F0_CENTS_STEP = 2;

export interface HarmonicSignature {
  f0: number;
  beta: number | null;
  betaQuality: number; // 0..1
  harmonics: number;
  hiLoDb: number | null;
  centroidK: number | null;
  rms: number;
  /** Partials explained by each beta on the shared log grid; null when too few peaks were heard. */
  evidence: Float32Array | null;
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

/**
 * Stock priors for a steel-string guitar before per-instrument calibration, as measured on a
 * solid-body with a plain G. Uncalibrated, `WOUND_G_BETAS` is always considered beside them.
 */
export const STOCK_STRING_MODEL: StringModel = {
  v: 1,
  calibrated: false,
  fretSlope: DEFAULT_FRET_SLOPE,
  strings: [
    { string: 0, midi: OPEN_MIDI[0], beta0: 1.05e-5, hiLoDb0: -11, samples: 0 },
    { string: 1, midi: OPEN_MIDI[1], beta0: 3e-5, hiLoDb0: -13, samples: 0 },
    { string: 2, midi: OPEN_MIDI[2], beta0: 1.03e-4, hiLoDb0: -15, samples: 0 },
    { string: 3, midi: OPEN_MIDI[3], beta0: 7.7e-5, hiLoDb0: -16, samples: 0 },
    { string: 4, midi: OPEN_MIDI[4], beta0: 1.15e-4, hiLoDb0: -17, samples: 0 },
    { string: 5, midi: OPEN_MIDI[5], beta0: 2.1e-4, hiLoDb0: -18, samples: 0 },
  ],
};

/**
 * The other common kind of string set, as measured on an archtop: a wound G, and heavier plain
 * strings. One averaged set would fit neither guitar and take every plain G for a D.
 */
const WOUND_G_BETAS = [2.2e-5, 6.8e-5, 4.3e-5, 4.4e-5, 1.15e-4, 2.1e-4];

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
  if (m.v !== 1 || typeof m.calibrated !== "boolean" || typeof m.fretSlope !== "number" || !(m.fretSlope >= 0 && m.fretSlope <= 3)) return false;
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
      Number.isInteger(s.samples) &&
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
  // At least 2x zero-padding (4096-sample frames: 16384-pt FFT -> 2.93 Hz bins at 48 kHz)
  const fftLen = Math.max(16384, nextPow2(n * 2));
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

interface MatchedHarmonic {
  k: number;
  freq: number;
  db: number;
  snr: number;
}

type Peak = Omit<MatchedHarmonic, "k">;

/** Every spectral peak that stands clear of its surroundings, low to high. */
function findPeaks(db: Float32Array, binHz: number, f0: number, maxHz: number): Peak[] {
  const halfBand = (0.5 * f0) / binHz;
  const floors: number[] = [];
  const floorAt = (bin: number) => {
    const band = Math.round(bin / halfBand);
    if (floors[band] === undefined) {
      const center = band * halfBand;
      const around = db.slice(Math.max(1, Math.floor(center - halfBand)), Math.min(db.length, Math.ceil(center + halfBand))).sort();
      floors[band] = around.length ? around[around.length >> 1] : 0;
    }
    return floors[band];
  };
  let loudest = -Infinity;
  for (let i = 2; i < db.length; i++) if (db[i] > loudest) loudest = db[i];
  const peaks: Peak[] = [];
  const top = Math.min(db.length - 2, Math.floor(maxHz / binHz));
  for (let i = Math.max(2, Math.ceil((0.7 * f0) / binHz)); i < top; i++) {
    const v = db[i];
    if (v <= db[i - 1] || v < db[i + 1]) continue;
    const snr = v - floorAt(i);
    if (snr < PEAK_SNR_DB || v < loudest - PEAK_RANGE_DB) continue;
    const den = db[i - 1] - 2 * v + db[i + 1];
    const shift = den < -1e-9 ? clamp((0.5 * (db[i - 1] - db[i + 1])) / den, -0.5, 0.5) : 0;
    peaks.push({ freq: (i + shift) * binHz, db: v, snr });
  }
  return peaks;
}

const gridBeta = (i: number) => Math.exp(GRID_LO + GRID_STEP * i);

const PLACE_HZ = 0.5; // resolution of the "is there a peak here" map

/** For every beta on the grid, how many partials have a peak where that stiffness puts them. */
function gatherEvidence(peaks: readonly Peak[], f0Hint: number, maxK: number, maxHz: number): { evidence: Float32Array; bestBeta: number; bestF0: number } {
  // How strongly each place in the spectrum is backed by a peak within tolerance
  const places = new Float32Array(Math.ceil(maxHz / PLACE_HZ) + 1);
  const reach = Math.ceil((3.2 * PEAK_TOL_HZ) / PLACE_HZ);
  for (const p of peaks) {
    const full = Math.min(1, (p.snr - PEAK_SNR_DB / 2) / (PEAK_FULL_DB - PEAK_SNR_DB / 2));
    const center = Math.round(p.freq / PLACE_HZ);
    for (let i = Math.max(0, center - reach); i <= Math.min(places.length - 1, center + reach); i++) {
      const d = (i * PLACE_HZ - p.freq) / PEAK_TOL_HZ;
      const v = full * Math.exp(-0.5 * d * d);
      if (v > places[i]) places[i] = v;
    }
  }
  // Upper peaks sitting on exact multiples of the pitch may be distortion rather than the string:
  // find that series from the low partials and let it count for less.
  let pure = f0Hint;
  let pureSum = -1;
  for (let cents = F0_CENTS_LO; cents <= F0_CENTS_HI; cents += F0_CENTS_STEP) {
    const f0 = f0Hint * 2 ** (cents / 1200);
    let sum = 0;
    for (let k = 1; k <= Math.min(maxK, 10); k++) sum += places[Math.round((k * f0) / PLACE_HZ)] ?? 0;
    if (sum > pureSum) {
      pureSum = sum;
      pure = f0;
    }
  }
  for (let k = GHOST_FROM_K; k <= maxK; k++) {
    const center = (k * pure) / PLACE_HZ;
    for (let i = Math.floor(center - reach / 2); i <= Math.min(places.length - 1, center + reach / 2); i++) places[i] *= GHOST_WEIGHT;
  }

  const evidence = new Float32Array(GRID);
  const ratios = new Float64Array(maxK);
  let best = -1;
  let bestBeta = 0;
  let bestF0 = f0Hint;
  for (let b = 0; b < GRID; b++) {
    const beta = gridBeta(b);
    for (let k = 1; k <= maxK; k++) ratios[k - 1] = k * Math.sqrt(1 + beta * k * k);
    for (let cents = F0_CENTS_LO; cents <= F0_CENTS_HI; cents += F0_CENTS_STEP) {
      const f0 = f0Hint * 2 ** (cents / 1200);
      const scale = f0 / PLACE_HZ;
      let sum = 0;
      for (let k = 0; k < maxK; k++) {
        const at = Math.round(ratios[k] * scale);
        if (at < places.length) sum += places[at];
      }
      if (sum > evidence[b]) evidence[b] = sum;
      if (sum > best) {
        best = sum;
        bestBeta = beta;
        bestF0 = f0;
      }
    }
  }
  return { evidence, bestBeta, bestF0 };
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
 * Extract harmonic inharmonicity (beta) and spectral brightness from a stretch of one note around
 * `f0Hint`. Longer stretches (up to ~200 ms) resolve the low strings' partials better.
 */
export function extractHarmonicSignature(buf: Float32Array, sampleRate: number, f0Hint: number): HarmonicSignature {
  const empty: HarmonicSignature = { f0: f0Hint, beta: null, betaQuality: 0, harmonics: 0, hiLoDb: null, centroidK: null, rms: 0, evidence: null };
  if (!Number.isFinite(f0Hint) || f0Hint < 65 || f0Hint > 1400 || buf.length < 512 || !(sampleRate > 0)) return empty;

  const { db, fftLen, rms } = paddedSpectrumDb(buf);
  if (!(rms >= 0.0012)) return { ...empty, rms: rms || 0 }; // silence, or samples that are not numbers

  const binHz = sampleRate / fftLen;
  const maxHz = Math.min(MAX_ANALYSIS_HZ, sampleRate * 0.42);
  const maxK = Math.min(MAX_HARMONICS, Math.floor(maxHz / f0Hint));
  if (maxK < 3) return { ...empty, rms };

  const topHz = Math.min(maxHz * 1.15, sampleRate * 0.45);
  const peaks = findPeaks(db, binHz, f0Hint, topHz);
  const { evidence, bestBeta, bestF0 } = gatherEvidence(peaks, f0Hint, maxK, topHz);

  // The partials the best explanation accounts for: the strongest peak near each predicted place.
  const matched: MatchedHarmonic[] = [];
  let refDb = -Infinity;
  for (let k = 1; k <= maxK; k++) {
    const at = k * bestF0 * Math.sqrt(1 + bestBeta * k * k);
    let found: Peak | null = null;
    for (const p of peaks) if (Math.abs(p.freq - at) <= 2.4 * PEAK_TOL_HZ && (!found || p.db > found.db)) found = p;
    if (!found) continue;
    if (k <= 4 && found.db > refDb) refDb = found.db;
    matched.push({ k, ...found });
  }
  const estF0 = bestF0;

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
    return { f0: estF0, beta: null, betaQuality: 0, harmonics: matched.length, hiLoDb, centroidK, rms, evidence: null };
  }

  const fit = fitInharmonicity(matched);
  if (!fit || !Number.isFinite(fit.beta) || fit.beta < MIN_BETA || fit.beta > MAX_BETA) {
    return { f0: fit?.f0 ?? estF0, beta: null, betaQuality: 0, harmonics: matched.length, hiLoDb, centroidK, rms, evidence };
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
    evidence,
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

/** Log-odds that a string of exactly this beta made the sound, up to a constant. */
function explains(sig: Pick<HarmonicSignature, "beta" | "betaQuality" | "evidence">, logBeta: number, sigma: number): number {
  const at = clamp(Math.round((logBeta - GRID_LO) / GRID_STEP), 0, GRID - 1);
  return EVIDENCE_WEIGHT * (sig.evidence?.[at] ?? 0) - fitPenalty(sig, logBeta, sigma);
}

/**
 * A clean fit places beta finer than the evidence grid's tolerance. Capped, because a fit to the
 * wrong peaks is just as sure of itself.
 */
function fitPenalty(sig: Pick<HarmonicSignature, "beta" | "betaQuality">, logBeta: number, sigma: number): number {
  if (sig.beta === null) return 0;
  const z = (Math.log(sig.beta) - logBeta) / sigma;
  return 0.5 * FIT_WEIGHT * sig.betaQuality * Math.min(4, z * z);
}

const SIGMA_LOG_GAUGE = 0.6; // how far string sets and scale lengths spread around the stock model

/** How many more partials the best beta has to explain than a middling one before it says anything. Noise reaches about 1. */
const CLEAR_EVIDENCE = 1.2;

/**
 * The beta the frames of one known string agree on, or null when they carry no evidence. `clear`: the
 * evidence singles it out; otherwise it is little more than the stock value it started from.
 */
function likelyBeta(signatures: readonly HarmonicSignature[], stockBetas: readonly number[]): { beta: number; clear: boolean } | null {
  const heard = signatures.filter((s) => s.evidence !== null);
  if (heard.length < 2) return null;
  let best = -Infinity;
  let beta = stockBetas[0];
  const explained: number[] = [];
  for (let i = 0; i < GRID; i++) {
    const z = Math.min(...stockBetas.map((b) => Math.abs(Math.log(gridBeta(i) / b)))) / SIGMA_LOG_GAUGE;
    explained.push(heard.reduce((sum, s) => sum + (s.evidence?.[i] ?? 0), 0) / heard.length);
    const score = heard.reduce((sum, s) => sum + explains(s, GRID_LO + GRID_STEP * i, SIGMA_LOG_BETA_FITTED), 0) / heard.length - 0.5 * z * z;
    if (score > best) {
      best = score;
      beta = gridBeta(i);
    }
  }
  const at = clamp(Math.round((Math.log(beta) - GRID_LO) / GRID_STEP), 0, GRID - 1);
  return { beta, clear: explained[at] - median(explained) >= CLEAR_EVIDENCE };
}

/** Fit a per-guitar StringModel from open-string calibration signatures. */
export function fitStringModel(takes: readonly { midi: number; signatures: readonly HarmonicSignature[] }[]): StringModel {
  let calibratedCount = 0;
  const strings: StringBaseline[] = STOCK_STRING_MODEL.strings.map((stock): StringBaseline => {
    const take = takes.find((t) => t.midi === stock.midi);
    if (!take || !take.signatures.length) return { ...stock };

    // Knowing which string this is, look for its beta only where such a string can be; then let the
    // frames that read it there settle the exact value.
    const kinds = [stock.beta0, WOUND_G_BETAS[stock.string]]; // either kind of string set
    const likely = likelyBeta(take.signatures, kinds);
    const center = likely?.clear ? likely.beta : null;
    // Without clear evidence there is no value to hold the frames to, only the range such a string can have
    const fits = (b: number) => center !== null
      ? Math.abs(Math.log(b / center)) < 0.25
      : kinds.some((kind) => Math.abs(Math.log(b / kind)) < 2 * SIGMA_LOG_GAUGE);
    const goodBetas = take.signatures
      .filter((s) => s.beta !== null && s.betaQuality >= 0.2 && fits(s.beta))
      .map((s) => s.beta as number);
    // Too few clean fits: the evidence may stand in for them, but only where it is evidence
    if (center !== null && goodBetas.length < 2) goodBetas.splice(0, goodBetas.length, center, center);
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

/** How badly a spot that should have this beta explains the sound: its best reading of the peaks. */
function spotEnergy(sig: Pick<HarmonicSignature, "beta" | "betaQuality">, evidence: Float32Array, logBeta: number, sigma: number): number {
  let energy = Infinity;
  for (let i = 0; i < GRID; i++) {
    const z = (GRID_LO + GRID_STEP * i - logBeta) / sigma;
    energy = Math.min(energy, 0.5 * z * z - EVIDENCE_WEIGHT * evidence[i]);
  }
  return energy + fitPenalty(sig, logBeta, sigma);
}

/**
 * Score all valid `(string, fret)` candidates for `midi` given an extracted harmonic signature.
 */
export function classifyString(
  sig: Pick<HarmonicSignature, "beta" | "betaQuality" | "hiLoDb"> & { evidence?: Float32Array | null },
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

  const evidence = sig.evidence ?? null;
  const hasBeta = evidence !== null || sig.beta !== null && sig.beta >= MIN_BETA && sig.beta <= MAX_BETA && sig.betaQuality > 0.08;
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

  const logBeta = sig.beta !== null ? Math.log(sig.beta) : 0;
  // A string that calibration could not read is no better known than on any other guitar
  const measured = (string: number) => model.calibrated && model.strings[string].samples >= 2;
  const calibrated = spots.every((sp) => measured(sp.string));
  const raw = spots.map((sp) => {
    const sigma = measured(sp.string) ? SIGMA_LOG_BETA_FITTED : SIGMA_LOG_BETA_STOCK;
    let expectedBeta = predictBeta(sp.string, sp.fret, model);
    let energy = 0;
    if (evidence) {
      energy = spotEnergy(sig, evidence, Math.log(expectedBeta), sigma);
      if (model.strings[sp.string].samples < 2) {
        // Not measured on this guitar: it may as well carry the other kind of string set
        const woundBeta = (expectedBeta * WOUND_G_BETAS[sp.string]) / model.strings[sp.string].beta0;
        const other = spotEnergy(sig, evidence, Math.log(woundBeta), sigma);
        if (other < energy) expectedBeta = woundBeta;
        const least = Math.min(energy, other);
        energy = least - Math.log((Math.exp(least - energy) + Math.exp(least - other)) / 2);
      }
    } else if (wBeta > 0) {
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
  const calibrationCap = calibrated ? 0.98 : 0.72;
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
    calibrated,
    candidates,
  };
}

const CLEAR_CONFIDENCE = 0.42;
const CLEAR_MARGIN_STOCK = 0.75;

/**
 * Is this estimate clear enough to settle the string on its own, whatever the hand position suggests?
 * Uncalibrated, the low E and A qualify like any other: their stiffness hardly varies between
 * guitars. The other strings vary with the string set, so there the runner-up must be far behind.
 */
export function clearlyHeard(est: StringEstimate): boolean {
  return est.confidence >= CLEAR_CONFIDENCE && (est.calibrated || est.string >= 4 || est.margin >= CLEAR_MARGIN_STOCK);
}

function combineSignatures(signatures: readonly HarmonicSignature[]): Pick<HarmonicSignature, "beta" | "betaQuality" | "hiLoDb" | "evidence"> {
  const read = signatures.filter((s) => s.beta !== null);
  const betas = read.map((s) => s.beta as number);
  const qualities = read.map((s) => s.betaQuality);
  const hiLos = signatures.filter((s) => s.hiLoDb !== null).map((s) => s.hiLoDb as number);
  const beta = betas.length ? median(betas) : null;
  // Consistency across looks boosts quality when several agree closely on beta
  let betaQuality = qualities.length ? Math.max(...qualities) : 0;
  if (betas.length >= 2 && beta !== null) {
    const spread = median(betas.map((b) => Math.abs(Math.log(b / beta))));
    const stability = clamp(1 - spread / 0.35, 0.45, 1.0);
    betaQuality = clamp((median(qualities) * 0.65 + Math.max(...qualities) * 0.35) * stability, 0, 1);
  }
  const heard = signatures.filter((s) => s.evidence !== null);
  let evidence: Float32Array | null = null;
  if (heard.length) {
    evidence = new Float32Array(GRID);
    for (const s of heard) for (let i = 0; i < GRID; i++) evidence[i] += s.evidence![i] / heard.length;
  }
  return { beta, betaQuality, hiLoDb: hiLos.length ? median(hiLos) : null, evidence };
}

export interface StringTracker {
  /** Feed one audio frame; returns a fresh/refined StringEstimate when a pitched note is sounding. */
  push(frame: { buf: Float32Array; sampleRate: number; now: number; rms: number }, midi: number | null, frequency: number | null, freshAttack?: boolean): StringEstimate | null;
  /** Latest estimate for the currently ringing note, if any. */
  current(): StringEstimate | null;
  reset(): void;
}

const SETTLE_MS = 24; // skip the noisy pick impact before locking sustain harmonics
const WINDOW_MS = 230; // listen this long: on real strings later looks get worse, as high partials decay
const LOOK_EVERY_MS = 35;
const STRETCH = 8192; // samples of one note analysed together once that many have sounded
const MATCH = 48; // samples that must agree exactly to join two frames

/**
 * Joins the input's overlapping frames (the newest ~85 ms, handed over every ~25 ms) back into one
 * continuous signal. The overlap is found by matching samples, not by the clock, so a late timer
 * cannot misplace it; when nothing matches (a gap, another channel) it starts again from that frame.
 */
export function createStretch(capacity = STRETCH) {
  let held = new Float32Array(0);
  return {
    push(buf: Float32Array): void {
      const n = buf.length;
      let fresh = -1; // new samples in `buf` beyond what is held
      if (held.length >= MATCH && n > MATCH) {
        const end = held.length;
        for (let shift = 0; shift <= n - MATCH; shift++) {
          const from = n - shift - MATCH;
          let i = MATCH - 1;
          while (i >= 0 && buf[from + i] === held[end - MATCH + i]) i--;
          if (i < 0) {
            fresh = shift;
            break;
          }
        }
        // Digital silence matches itself anywhere: nothing worth joining.
        if (fresh >= 0 && held.subarray(end - MATCH).every((x) => x === held[end - 1])) fresh = -1;
      }
      if (fresh === 0) return;
      if (fresh < 0) {
        held = buf.slice(Math.max(0, n - capacity));
        return;
      }
      const keep = Math.min(held.length, capacity - Math.min(fresh, capacity));
      const next = new Float32Array(keep + fresh);
      next.set(held.subarray(held.length - keep));
      next.set(buf.subarray(n - fresh), keep);
      held = next;
    },
    /** The newest `samples` samples, or all that is held. */
    newest: (samples: number): Float32Array => held.subarray(Math.max(0, held.length - Math.max(0, Math.floor(samples)))),
    /** The same in whole steps of 256, so analysis meets only a few lengths and keeps few windows. */
    newestWhole: (samples: number): Float32Array => {
      const n = Math.min(held.length, Math.max(0, Math.floor(samples)));
      return held.subarray(held.length - (n - (n % 256)));
    },
    reset() {
      held = new Float32Array(0);
    },
  };
}

/**
 * Stateful per-note listener. From the onset on it looks again every ~35 ms at a longer stretch of
 * the note and returns the sharpened StringEstimate, until the listening window closes.
 */
export function createStringTracker(getModel: () => StringModel = getActiveStringModel): StringTracker {
  let noteMidi: number | null = null;
  let startedAt = 0;
  let lastHeardAt = 0;
  let lastLookAt = -Infinity;
  let signatures: HarmonicSignature[] = [];
  let latest: StringEstimate | null = null;
  const stretch = createStretch();

  const forget = () => {
    noteMidi = null;
    startedAt = 0;
    lastHeardAt = 0;
    lastLookAt = -Infinity;
    signatures = [];
    latest = null;
  };

  const push: StringTracker["push"] = (frame, midi, frequency, freshAttack = false) => {
    stretch.push(frame.buf);
    if (midi === null || frequency === null || frame.rms < 0.002) {
      if (noteMidi !== null && frame.now - lastHeardAt > 180) forget();
      return null;
    }

    const isNewNote = freshAttack || noteMidi !== midi || frame.now - lastHeardAt > 180;
    if (isNewNote) {
      noteMidi = midi;
      startedAt = frame.now;
      lastLookAt = -Infinity;
      signatures = [];
      latest = null;
    }
    lastHeardAt = frame.now;

    // Only one string can physically play this pitch: instant certainty.
    if (candidatesForMidi(midi).length === 1) {
      latest = classifyString({ beta: null, betaQuality: 0, hiLoDb: null }, midi, getModel(), 1);
      return latest;
    }

    const elapsed = frame.now - startedAt;
    if (elapsed > WINDOW_MS && latest !== null) return latest;
    if (freshAttack && elapsed < SETTLE_MS) return latest;
    if (frame.now - lastLookAt < LOOK_EVERY_MS - 1) return latest;
    lastLookAt = frame.now;

    // Once the note alone fills more than a frame, analyse all of it that has sounded.
    const sounded = stretch.newestWhole((elapsed / 1000) * frame.sampleRate);
    const sig = extractHarmonicSignature(sounded.length > frame.buf.length ? sounded : frame.buf, frame.sampleRate, frequency);
    if (sig.beta !== null || sig.hiLoDb !== null) signatures.push(sig);
    if (!signatures.length) return latest;

    latest = classifyString(combineSignatures(signatures), midi, getModel(), signatures.length);
    return latest;
  };

  return {
    push,
    current: () => latest,
    reset() {
      forget();
      stretch.reset();
    },
  };
}
