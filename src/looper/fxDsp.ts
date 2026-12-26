import { biquad } from "../audio/dsp";
import { roomIrBuffer } from "../audio/room";
import { bandedTail, minimumPhaseIr, springResponse, type ResponseCurve } from "./irSynth";

// Shared studio-grade deterministic Web Audio DSP primitives for Piekey's looper:
// - Multi-mode stereo convolution reverbs (Room, Plate, Spring, Hall)
// - Synthesized guitar speaker cabinet IRs (1x12 Combo, 4x12 Stack)
// - Waveshaping curves (tube stages, fuzz, vocal preamp, tape saturation, transparent soft limiter)
//
// Pure Web Audio + typed-array math (no React, no DOM); safe on both live AudioContext
// and OfflineAudioContext so live headphone tone matches printed/exported audio 1:1.

export type ReverbType = "room" | "plate" | "spring" | "hall";
export type DriveType = "warm" | "od" | "crunch" | "fuzz";
export type CabType = "combo" | "stack" | "direct";

export const REVERB_TYPES: readonly { id: ReverbType; label: string; hint: string }[] = [
  { id: "room", label: "Room", hint: "Intimate warm wooden studio room (~1.3 s)" },
  { id: "plate", label: "Plate", hint: "Silky dense studio plate reverb — shines on vocals & lead guitar (~2.3 s)" },
  { id: "spring", label: "Spring", hint: "Vintage tube-amp spring tank with classic surf/indie bounce (~2.0 s)" },
  { id: "hall", label: "Hall", hint: "Lush concert hall bloom with wide ambient stereo decay (~3.6 s)" },
];

export const CAB_TYPES: readonly { id: CabType; label: string; hint: string }[] = [
  { id: "combo", label: "1×12", hint: "Open-back combo amp: airy and clear" },
  { id: "stack", label: "4×12", hint: "Closed 4×12 cabinet: tighter lows, more push" },
  { id: "direct", label: "No amp", hint: "Straight signal, for acoustic guitar or a microphone" },
];

export function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * Constant-power trim for a mono signal routed through an explicit-stereo StereoPannerNode.
 * Without it, panning a mono [x, x] signal folds L+R into one ear and boosts peaks up to +6 dB (2×).
 */
export function monoPanTrim(pan: number): number {
  return 1 / Math.sqrt(1 + Math.sin(Math.abs(clamp(pan, -1, 1)) * Math.PI * 0.5));
}

/** Smoothly transition an AudioParam without clicks (safe in mock test contexts too). */
export function smoothParam(param: AudioParam, value: number, now: number, timeConstant = 0.015): void {
  if (!Number.isFinite(value)) return;
  if (typeof param.setTargetAtTime === "function") {
    param.setTargetAtTime(value, now, timeConstant);
  } else {
    param.value = value;
  }
}

// ---------- Multi-mode deterministic stereo reverb IRs ----------

const reverbCache = new Map<string, AudioBuffer>();

function normalizeStereoIr(left: Float32Array, right: Float32Array, targetEnergy: number): void {
  let energy = 0;
  for (let i = 0; i < left.length; i++) {
    energy += left[i] * left[i] + right[i] * right[i];
  }
  const rmsEnergy = Math.sqrt(energy / 2);
  const scale = rmsEnergy > 1e-9 ? targetEnergy / rmsEnergy : 1;
  for (let i = 0; i < left.length; i++) {
    left[i] *= scale;
    right[i] *= scale;
  }
}

type StereoIr = [Float32Array, Float32Array];

function fadeEnd(ch: Float32Array, samples: number): void {
  const fade = Math.min(ch.length, samples);
  for (let i = ch.length - fade; i < ch.length; i++) ch[i] *= (ch.length - i) / fade;
}

/** Studio plate: dense from the first millisecond, bright, with highs that fade well before the body. */
function plateIr(sr: number): StereoIr {
  const len = Math.ceil(sr * 2.35);
  const side = (seed: number) => {
    const ch = bandedTail(
      len,
      sr,
      [
        { toHz: 250, t60: 1.5, db: -9 },
        { toHz: 1000, t60: 2.2, db: -3 },
        { toHz: 3200, t60: 2.0, db: 0 },
        { toHz: 7000, t60: 1.25, db: -2 },
        { toHz: sr / 2, t60: 0.6, db: -9 },
      ],
      0,
      0.003,
      seed,
    );
    biquad(ch, "highpass", 190, 0.707, sr);
    biquad(ch, "lowpass", 9500, 0.707, sr);
    fadeEnd(ch, Math.floor(sr * 0.3));
    return ch;
  };
  return [side(0x7a1e5c21), side(0xc93b214d)];
}

/** Two-spring amp tank, heard from both ends, with a little diffuse wash to bind the drips together. */
function springIr(sr: number): StereoIr {
  const len = Math.ceil(sr * 2.0);
  const a = springResponse(len, sr, { delayS: 0.0332, t60: 2.1, cutoffHz: 4300, dispersion: 0.82, seed: 0x319a8f07 });
  const b = springResponse(len, sr, { delayS: 0.0411, t60: 1.9, cutoffHz: 3900, dispersion: 0.94, seed: 0x82e41d55 });
  const side = (ga: number, gb: number, seed: number) => {
    const ch = new Float32Array(len);
    for (let i = 0; i < len; i++) ch[i] = a[i] * ga + b[i] * gb;
    let e = 0;
    for (let i = 0; i < len; i++) e += ch[i] * ch[i];
    const wash = bandedTail(
      len,
      sr,
      [
        { toHz: 400, t60: 1.1, db: -6 },
        { toHz: 2200, t60: 1.5, db: 0 },
        { toHz: sr / 2, t60: 0.8, db: -8 },
      ],
      0.03,
      0.03,
      seed,
    );
    let w = 0;
    for (let i = 0; i < len; i++) w += wash[i] * wash[i];
    const g = 0.3 * Math.sqrt(e / Math.max(1e-12, w));
    for (let i = 0; i < len; i++) ch[i] += wash[i] * g;
    biquad(ch, "highpass", 170, 0.707, sr);
    biquad(ch, "highpass", 120, 0.707, sr);
    biquad(ch, "highshelf", 1800, 0.7, sr, 2.5);
    fadeEnd(ch, Math.floor(sr * 0.2));
    return ch;
  };
  return [side(1, 0.55, 0x5b7a11c3), side(0.55, -1, 0x1c4de297)];
}

/** Concert hall: a few early walls, then a tail that swells in behind the note and darkens as it goes. */
function hallIr(sr: number): StereoIr {
  const len = Math.ceil(sr * 3.65);
  const side = (seed: number, walls: readonly (readonly [number, number])[]) => {
    const ch = bandedTail(
      len,
      sr,
      [
        { toHz: 250, t60: 2.7, db: -6 },
        { toHz: 1000, t60: 2.9, db: 0 },
        { toHz: 3000, t60: 2.2, db: -2 },
        { toHz: 6500, t60: 1.2, db: -8 },
        { toHz: sr / 2, t60: 0.5, db: -18 },
      ],
      0.014,
      0.075,
      seed,
    );
    let peak = 0;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(ch[i]));
    // Each wall answers as a 4 ms cluster, never a single click
    walls.forEach(([ms, gain], index) => {
      const cluster = bandedTail(Math.floor(sr * 0.004), sr, [{ toHz: 4500, t60: 0.02, db: 0 }, { toHz: sr / 2, t60: 0.01, db: -12 }], 0, 0.0004, seed + 77 * (index + 1));
      const at = Math.floor((ms / 1000) * sr);
      for (let i = 0; i < cluster.length; i++) ch[at + i] += cluster[i] * gain * peak * 0.3;
    });
    biquad(ch, "highpass", 140, 0.707, sr);
    biquad(ch, "lowpass", 7000, 0.707, sr);
    fadeEnd(ch, Math.floor(sr * 0.5));
    return ch;
  };
  return [
    side(0x4b12f9a3, [[17.3, 0.8], [31.9, 0.55], [47.2, 0.6], [69.8, 0.4]]),
    side(0xd804c617, [[21.6, 0.7], [27.4, 0.6], [53.9, 0.5], [76.1, 0.4]]),
  ];
}

/** Deterministic stereo reverb impulse response cached per `(sampleRate, type)`. */
export function reverbIrBuffer(ctx: BaseAudioContext, type: ReverbType): AudioBuffer {
  if (type === "room") return roomIrBuffer(ctx);
  const key = `${ctx.sampleRate}:${type}`;
  const cached = reverbCache.get(key);
  if (cached) return cached;

  const [left, right] = type === "plate" ? plateIr(ctx.sampleRate) : type === "spring" ? springIr(ctx.sampleRate) : hallIr(ctx.sampleRate);
  // The hall holds its energy where music has most of its own, so it needs less to be as loud as the others
  normalizeStereoIr(left, right, type === "hall" ? 0.42 : 0.62);
  const buf = ctx.createBuffer(2, left.length, ctx.sampleRate);
  buf.getChannelData(0).set(left);
  buf.getChannelData(1).set(right);
  reverbCache.set(key, buf);
  return buf;
}

/** Gap before each space answers: keeps the pick attack clear of the tail. */
export const REVERB_PREDELAY_S: Record<ReverbType, number> = { room: 0.004, plate: 0.016, spring: 0.004, hall: 0.026 };

/** Wet gain for a 0..100 reverb setting: the one law shared by the pedalboard, loop tracks and WAV export. */
export function reverbWetGain(mixPct: number): number {
  return (clamp(mixPct, 0, 100) / 100) * 1.4;
}

// ---------- Deterministic Guitar Speaker Cabinet IRs ----------

const cabCache = new Map<string, AudioBuffer>();

// Close-miked guitar speakers. A guitar speaker is a filter first: thump near 100 Hz, a scoop in the
// low mids, a vocal peak around 2-3 kHz, and almost nothing above 5-6 kHz. That steep top is what turns
// clipping from fizz into tone.
const CAB_RESPONSE: Record<"combo" | "stack", ResponseCurve> = {
  combo: [
    [45, -16], [75, -5], [105, 1.5], [160, 1.5], [260, 0], [420, -2.5], [650, -2], [950, -0.5], [1400, 0.8],
    [1900, 1.8], [2500, 2.8], [3100, 2.4], [3700, 0], [4200, 0.4], [4900, -4.5], [5700, -11], [7200, -21],
    [9500, -36], [13000, -55], [20000, -75],
  ],
  stack: [
    [40, -16], [65, -5], [92, 3.2], [135, 3], [200, 0.5], [330, -2.8], [520, -3.2], [820, -1.2], [1250, 1.2],
    [1700, 2.4], [2300, 3.8], [2900, 2.6], [3400, -0.6], [3900, 0], [4600, -5], [5400, -12], [6800, -25],
    [9000, -40], [13000, -60], [20000, -78],
  ],
};

/** Short (~21 ms) deterministic speaker + close-mic impulse response, minimum phase so it adds no lag. */
export function guitarCabIrBuffer(ctx: BaseAudioContext, cab: "combo" | "stack"): AudioBuffer {
  const sr = ctx.sampleRate;
  const key = `${sr}:${cab}`;
  const cached = cabCache.get(key);
  if (cached) return cached;

  const len = Math.max(512, Math.min(2048, Math.round(sr * 0.022)));
  const data = minimumPhaseIr(CAB_RESPONSE[cab], sr, len);
  let energy = 0;
  for (let i = 0; i < len; i++) energy += data[i] * data[i];
  const scale = 0.92 / Math.sqrt(Math.max(1e-12, energy));
  const buf = ctx.createBuffer(1, len, sr);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) ch[i] = data[i] * scale;
  cabCache.set(key, buf);
  return buf;
}

// ---------- High-Resolution Waveshaper Curves ----------

/** Shaper curves cover inputs of ±STAGE_RANGE, so a stage's gain node carries `gain / STAGE_RANGE`. */
export const STAGE_RANGE = 8;

export type StageCurve = "triode" | "power" | "diode" | "fuzz";
const stageCurves = new Map<StageCurve, Float32Array<ArrayBuffer>>();

/**
 * Clipping stages with a slope of 1 for quiet playing and a ceiling near 1. The gain in front of a stage
 * decides how far it is pushed, so turning a knob moves an AudioParam and never swaps a curve mid-note.
 * All are zero at zero.
 */
export function stageCurve(kind: StageCurve): Float32Array<ArrayBuffer> {
  const cached = stageCurves.get(kind);
  if (cached) return cached;
  const n = 8193;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  // Smooth knee: the larger p is, the later and the harder it clips
  const knee = (u: number, p: number, top: number) => u / Math.pow(1 + Math.pow(Math.abs(u) / top, p), 1 / p);
  const bias = 0.32;
  const b0 = Math.tanh(bias);
  const slope = 1 - b0 * b0;
  for (let i = 0; i < n; i++) {
    const u = ((i * 2) / (n - 1) - 1) * STAGE_RANGE;
    curve[i] =
      kind === "triode"
        ? (Math.tanh(u + bias) - b0) / slope // uneven halves: warm even harmonics
        : kind === "power"
          ? knee(u, 2.4, 1) // push-pull output tubes
          : kind === "diode"
            ? knee(u, 1.7, u >= 0 ? 1 : 0.86) // overdrive pedal: soft, slightly lopsided
            : knee(u, 4, u >= 0 ? 1 : 0.7); // fuzz: flat top, lopsided
  }
  stageCurves.set(kind, curve);
  return curve;
}

let cachedVocalWarmth: Float32Array<ArrayBuffer> | null = null;

/**
 * Tube warmth for voice: slope 1 for quiet singing, uneven halves for even harmonics, over ±STAGE_RANGE.
 * One fixed curve: the gain in front decides how warm it gets, so the knob never swaps curves mid-note.
 */
export function makeVocalWarmthCurve(): Float32Array<ArrayBuffer> {
  if (cachedVocalWarmth) return cachedVocalWarmth;
  const n = 8193;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const bias = 0.16;
  const b0 = Math.tanh(bias);
  for (let i = 0; i < n; i++) {
    const u = ((i * 2) / (n - 1) - 1) * STAGE_RANGE;
    curve[i] = (Math.tanh(u + bias) - b0) / (1 - b0 * b0);
  }
  cachedVocalWarmth = curve;
  return curve;
}

let cachedTapeSat: Float32Array<ArrayBuffer> | null = null;
/**
 * Tape saturation for echo repeats. Quiet signals pass at exactly unity: inside a feedback loop any gain
 * here would make repeats grow instead of fade.
 */
export function makeTapeSatCurve(): Float32Array<ArrayBuffer> {
  if (cachedTapeSat) return cachedTapeSat;
  const n = 2049;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * 1.4) / 1.4;
  }
  cachedTapeSat = curve;
  return curve;
}

let cachedLimiter: Float32Array<ArrayBuffer> | null = null;
/**
 * Transparent soft-knee safety ceiling:
 * 100% linear (zero distortion) below 0.76, smoothly rolling off peaks toward ±0.98.
 */
export function makeSoftLimiterCurve(): Float32Array<ArrayBuffer> {
  if (cachedLimiter) return cachedLimiter;
  const n = 2049;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const knee = 0.76;
  const headroom = 0.98 - knee;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    const a = Math.abs(x);
    if (a <= knee) {
      curve[i] = x;
    } else {
      const over = (a - knee) / headroom;
      curve[i] = Math.sign(x) * (knee + headroom * Math.tanh(over));
    }
  }
  cachedLimiter = curve;
  return curve;
}
