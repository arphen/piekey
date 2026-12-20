import { biquad, dcBlock, mulberry32 } from "../audio/dsp";
import { roomIrBuffer } from "../audio/room";

// Shared studio-grade deterministic Web Audio DSP primitives for Piekey's looper:
// - Multi-mode stereo convolution reverbs (Room, Plate, Spring, Hall)
// - Synthesized guitar speaker cabinet IRs (1x12 Combo, 4x12 Stack)
// - High-resolution analog waveshaping curves (Amp Drive, Tube Preamp, Tape Saturation, Transparent Soft Limiter)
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
  { id: "combo", label: "1×12", hint: "Warm open-back 1×12 combo cabinet with close mic presence" },
  { id: "stack", label: "4×12", hint: "Punchy closed-back 4×12 British rock cabinet" },
  { id: "direct", label: "Direct", hint: "No speaker cabinet convolution (for acoustic / direct DI)" },
];

export function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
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

function renderPlateIr(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const seconds = 2.35;
  const len = Math.ceil(sr * seconds);
  const buf = ctx.createBuffer(2, len, sr);
  const left = buf.getChannelData(0);
  const right = buf.getChannelData(1);

  const fillChannel = (ch: Float32Array, seed: number) => {
    const rng = mulberry32(seed);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      // Classic studio plate: almost instantaneous dense metallic-silky buildup (4 ms)
      const attack = t < 0.004 ? t / 0.004 : 1;
      const decay = 0.56 * Math.exp(-t / 0.44) + 0.44 * Math.exp(-t / 1.02);
      // Progressive high-frequency absorption so plate starts airy and finishes silky warm
      const damp = 0.28 + 0.56 * Math.exp(-t / 0.55);
      const w = rng() * 2 - 1;
      lp += damp * (w - lp);
      ch[i] = lp * attack * decay;
    }
    biquad(ch, "highpass", 185, 0.707, sr);
    biquad(ch, "peaking", 2900, 0.85, sr, 1.8);
    biquad(ch, "lowpass", 7600, 0.7, sr);
    const fade = Math.min(len, Math.floor(sr * 0.14));
    for (let i = len - fade; i < len; i++) ch[i] *= (len - i) / fade;
  };

  fillChannel(left, 0x7a1e5c21);
  fillChannel(right, 0xc93b214d);

  // Add subtle cross-channel stereo early plate reflections for luxurious headphone width
  const taps: readonly [number, number, number][] = [
    [6.2, 0.24, -0.18],
    [11.8, -0.2, 0.25],
    [17.4, 0.17, 0.14],
    [24.9, -0.14, -0.17],
    [33.1, 0.12, -0.11],
  ];
  for (const [ms, gl, gr] of taps) {
    const idx = Math.floor((ms / 1000) * sr);
    if (idx > 1 && idx < len - 2) {
      left[idx] += gl * 0.28;
      right[idx] += gr * 0.28;
    }
  }

  normalizeStereoIr(left, right, 0.62);
  return buf;
}

function renderSpringIr(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const seconds = 2.0;
  const len = Math.ceil(sr * seconds);
  const buf = ctx.createBuffer(2, len, sr);
  const left = buf.getChannelData(0);
  const right = buf.getChannelData(1);

  // Iconic Fender-style dual-spring dispersive chirp cluster + warm bouncy decay
  const springTaps: readonly [number, number, number][] = [
    [14.2, 0.42, -0.28],
    [26.8, -0.38, 0.36],
    [39.5, 0.34, -0.34],
    [53.1, -0.3, 0.32],
    [68.4, 0.25, -0.26],
    [84.9, -0.21, 0.22],
    [102.3, 0.17, -0.18],
  ];

  const fillSpring = (ch: Float32Array, seed: number, isRight: boolean) => {
    const rng = mulberry32(seed);
    // Dispersive spring "boing" reflections
    for (const [ms, gl, gr] of springTaps) {
      const g = isRight ? gr : gl;
      const baseIdx = Math.floor(((ms + (isRight ? 2.4 : 0)) / 1000) * sr);
      const chirpLen = Math.round(sr * 0.008);
      for (let k = 0; k < chirpLen; k++) {
        const idx = baseIdx + k;
        if (idx < 0 || idx >= len) continue;
        const frac = k / chirpLen;
        const env = Math.sin(Math.PI * frac);
        // Downward frequency dispersion characteristic of coiled steel springs
        const f = 2600 - frac * 1700;
        ch[idx] += Math.sin(2 * Math.PI * f * (k / sr)) * env * g * 0.28;
      }
    }

    // Resonant spring tank tail with slight flutter modulation
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      if (t < 0.012) continue;
      const env = 0.6 * Math.exp(-(t - 0.012) / 0.34) + 0.4 * Math.exp(-(t - 0.012) / 0.72);
      const flutter = 1 + 0.14 * Math.sin(2 * Math.PI * (isRight ? 6.3 : 5.7) * t);
      const damp = 0.22 + 0.34 * Math.exp(-t / 0.42);
      const w = rng() * 2 - 1;
      lp += damp * (w - lp);
      ch[i] += lp * env * flutter * 0.42;
    }

    biquad(ch, "highpass", 215, 0.85, sr);
    biquad(ch, "peaking", 1180, 1.35, sr, 3.6);
    biquad(ch, "peaking", 2600, 1.1, sr, 1.8);
    biquad(ch, "lowpass", 4300, 0.78, sr);
    const fade = Math.min(len, Math.floor(sr * 0.12));
    for (let i = len - fade; i < len; i++) ch[i] *= (len - i) / fade;
  };

  fillSpring(left, 0x319a8f07, false);
  fillSpring(right, 0x82e41d55, true);
  normalizeStereoIr(left, right, 0.6);
  return buf;
}

function renderHallIr(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const seconds = 3.65;
  const len = Math.ceil(sr * seconds);
  const buf = ctx.createBuffer(2, len, sr);
  const left = buf.getChannelData(0);
  const right = buf.getChannelData(1);

  // Spacious gallery early reflections
  const hallTaps: readonly [number, number, number][] = [
    [19.5, 0.34, 0.18],
    [29.4, -0.2, 0.32],
    [43.8, 0.27, -0.23],
    [58.1, -0.22, -0.25],
    [74.6, 0.21, 0.19],
    [93.2, -0.17, 0.2],
    [114.5, 0.15, -0.15],
  ];

  for (const [ms, gl, gr] of hallTaps) {
    const idx = Math.floor((ms / 1000) * sr);
    if (idx <= 2 || idx >= len - 3) continue;
    for (let k = -2; k <= 2; k++) {
      const w = 1 - Math.abs(k) / 3;
      left[idx + k] += gl * w * 0.16;
      right[idx + k] += gr * w * 0.16;
    }
  }

  const fillHall = (ch: Float32Array, seed: number) => {
    const rng = mulberry32(seed);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      if (t < 0.016) continue;
      // Soft blooming concert-hall swell so vocals & picked attacks sit cleanly in front
      const bloom = Math.min(1, Math.pow((t - 0.016) / 0.095, 1.15));
      const decay = 0.52 * Math.exp(-(t - 0.016) / 0.88) + 0.48 * Math.exp(-(t - 0.016) / 1.85);
      const damp = 0.14 + 0.42 * Math.exp(-t / 0.72);
      const w = rng() * 2 - 1;
      lp += damp * (w - lp);
      ch[i] += lp * bloom * decay * 0.44;
    }
    biquad(ch, "highpass", 130, 0.707, sr);
    biquad(ch, "lowshelf", 280, 0.7, sr, 1.4);
    biquad(ch, "lowpass", 5400, 0.68, sr);
    const fade = Math.min(len, Math.floor(sr * 0.25));
    for (let i = len - fade; i < len; i++) ch[i] *= (len - i) / fade;
  };

  fillHall(left, 0x4b12f9a3);
  fillHall(right, 0xd804c617);
  normalizeStereoIr(left, right, 0.66);
  return buf;
}

/** Deterministic stereo reverb impulse response cached per `(sampleRate, type)`. */
export function reverbIrBuffer(ctx: BaseAudioContext, type: ReverbType): AudioBuffer {
  if (type === "room") return roomIrBuffer(ctx);
  const key = `${ctx.sampleRate}:${type}`;
  const cached = reverbCache.get(key);
  if (cached) return cached;

  const buf = type === "plate" ? renderPlateIr(ctx) : type === "spring" ? renderSpringIr(ctx) : renderHallIr(ctx);
  reverbCache.set(key, buf);
  return buf;
}

// ---------- Deterministic Guitar Speaker Cabinet IRs ----------

const cabCache = new Map<string, AudioBuffer>();

/**
 * Ultra-short (~21 ms) deterministic guitar speaker cabinet + close-mic impulse response.
 * Eliminates harsh direct-in fizz and imparts authentic wooden speaker cone warmth and punch.
 */
export function guitarCabIrBuffer(ctx: BaseAudioContext, cab: "combo" | "stack"): AudioBuffer {
  const sr = ctx.sampleRate;
  const key = `${sr}:${cab}`;
  const cached = cabCache.get(key);
  if (cached) return cached;

  const len = Math.max(512, Math.min(2048, Math.round(sr * 0.022)));
  const buf = ctx.createBuffer(1, len, sr);
  const data = buf.getChannelData(0);

  // Direct cone impulse + tight wooden cabinet internal reflections
  data[2] = 1.0;
  const rng = mulberry32(cab === "combo" ? 0x1122c0b0 : 0x441257ac);
  const boxTaps: readonly [number, number][] =
    cab === "combo"
      ? [
          [1.3, -0.16],
          [2.7, 0.11],
          [4.5, -0.07],
          [6.9, 0.045],
          [9.8, -0.025],
        ]
      : [
          [1.1, 0.18],
          [2.2, -0.13],
          [3.6, 0.09],
          [5.4, -0.055],
          [7.8, 0.03],
        ];

  for (const [ms, g] of boxTaps) {
    const idx = Math.floor((ms / 1000) * sr);
    if (idx > 2 && idx < len - 2) {
      data[idx - 1] += g * 0.25;
      data[idx] += g * 0.5;
      data[idx + 1] += g * 0.25;
    }
  }
  // Tiny damped speaker-box air tail
  for (let i = Math.round(sr * 0.0015); i < len; i++) {
    const t = i / sr;
    data[i] += (rng() * 2 - 1) * Math.exp(-t / 0.0042) * 0.018;
  }

  if (cab === "combo") {
    // Warm open-back 1x12 American combo with close dynamic mic
    biquad(data, "highpass", 82, 0.82, sr);
    biquad(data, "peaking", 118, 1.5, sr, 3.2);
    biquad(data, "peaking", 420, 1.15, sr, -1.8);
    biquad(data, "peaking", 2350, 1.3, sr, 3.8);
    biquad(data, "peaking", 3900, 2.3, sr, -5.5);
    biquad(data, "lowpass", 4950, 0.85, sr);
    biquad(data, "lowpass", 6200, 0.707, sr);
  } else {
    // Closed-back 4x12 British rock cabinet
    biquad(data, "highpass", 76, 0.9, sr);
    biquad(data, "peaking", 104, 1.6, sr, 3.9);
    biquad(data, "peaking", 360, 1.1, sr, -2.6);
    biquad(data, "peaking", 1850, 1.35, sr, 4.5);
    biquad(data, "peaking", 3650, 2.1, sr, -5.2);
    biquad(data, "lowpass", 4550, 0.9, sr);
    biquad(data, "lowpass", 5800, 0.707, sr);
  }

  dcBlock(data);
  const fade = Math.min(len, Math.floor(sr * 0.003));
  for (let i = len - fade; i < len; i++) data[i] *= (len - i) / fade;

  // Normalize L2 energy cleanly to ~1.0 so cab switching stays unity-gain
  let energy = 0;
  for (let i = 0; i < len; i++) energy += data[i] * data[i];
  const rms = Math.sqrt(energy);
  const scale = rms > 1e-9 ? 0.92 / rms : 1;
  for (let i = 0; i < len; i++) data[i] *= scale;

  cabCache.set(key, buf);
  return buf;
}

// ---------- High-Resolution Waveshaper Curves ----------

const ampDriveCurveCache = new Map<string, Float32Array<ArrayBuffer>>();

/**
 * High-resolution (2049-point) unity-loudness analog amp saturation curves.
 *
 * Calibrated for real DI guitar/mic signal levels (~0.05–0.28 peak):
 * - Saturation knee sits at realistic guitar headroom (~0.24–0.36), NOT full-scale 1.0,
 *   so turning Drive ON adds rich tube harmonics & sustain WITHOUT a +20 dB loudness explosion
 *   or harsh full-scale clipping!
 * - Always zero-centered (`curve(0) === 0`) so asymmetric tube warmth never injects DC offset.
 */
export function makeAmpDriveCurve(type: DriveType, gainPct: number): Float32Array<ArrayBuffer> {
  const g = Math.max(0, Math.min(100, Math.round(gainPct)));
  const key = `${type}:${g}`;
  const cached = ampDriveCurveCache.get(key);
  if (cached) return cached;

  const n = 2049;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const amt = g / 100;

  if (type === "warm") {
    // Edge-of-breakup Class-A triode warmth (silky 2nd harmonics, unity loudness)
    const drive = 1.05 + amt * 2.4;
    const ceiling = 0.38;
    const asym = 0.05 + amt * 0.08;
    const zeroOff = Math.tanh(asym);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const y = ceiling * (Math.tanh((drive * x) / ceiling + asym) - zeroOff);
      curve[i] = clamp(y, -0.96, 0.96);
    }
  } else if (type === "od") {
    // Touch-sensitive asymmetric diode tube overdrive (Tube Screamer / Bluesbreaker)
    const drive = 1.35 + amt * 6.4;
    const ceiling = 0.28;
    const asym = 0.09 + amt * 0.12;
    const zeroOff = Math.tanh(asym);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const y = ceiling * (Math.tanh((drive * x) / ceiling + asym) - zeroOff);
      curve[i] = clamp(y, -0.96, 0.96);
    }
  } else if (type === "crunch") {
    // Punchy cascaded British rock crunch with tight power-tube compression
    const drive = 2.0 + amt * 10.5;
    const ceiling = 0.27;
    const asym = 0.12;
    const zeroOff = Math.tanh(asym);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const s1 = Math.tanh((drive * x) / ceiling + asym) - zeroOff;
      const s2 = Math.tanh(s1 * (1.25 + amt * 0.65)) / Math.tanh(1.25 + amt * 0.65);
      curve[i] = clamp(ceiling * s2, -0.96, 0.96);
    }
  } else {
    // Thick, singing vintage Fuzz with velvety octave-harmonic sustain (never ear-splitting!)
    const drive = 3.8 + amt * 21.0;
    const ceiling = 0.25;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const s1 = Math.tanh((drive * x) / ceiling);
      const asym = x >= 0 ? s1 : s1 * 0.88 - 0.08 * s1 * s1;
      const s2 = Math.tanh(asym * 1.35) / Math.tanh(1.35);
      curve[i] = clamp(ceiling * s2, -0.96, 0.96);
    }
  }

  ampDriveCurveCache.set(key, curve);
  return curve;
}

const vocalWarmthCache = new Map<number, Float32Array<ArrayBuffer>>();

/** Smooth unity-gain analog Neve/tube mic preamp saturation for vocals (never clips or jumps louder). */
export function makeVocalWarmthCurve(amountPct: number): Float32Array<ArrayBuffer> {
  const key = Math.max(0, Math.min(100, Math.round(amountPct)));
  const cached = vocalWarmthCache.get(key);
  if (cached) return cached;

  const n = 1025;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const amt = key / 100;
  if (amt < 0.01) {
    for (let i = 0; i < n; i++) curve[i] = (i * 2) / (n - 1) - 1;
  } else {
    const drive = 1.05 + amt * 3.0;
    const ceiling = 0.34;
    const bias = 0.04 + amt * 0.08;
    const zeroOff = Math.tanh(bias);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const y = ceiling * (Math.tanh((drive * x) / ceiling + bias) - zeroOff);
      curve[i] = clamp(y, -0.96, 0.96);
    }
  }
  vocalWarmthCache.set(key, curve);
  return curve;
}

let cachedTapeSat: Float32Array<ArrayBuffer> | null = null;
/** Gentle magnetic-tape compression curve for organic tape-echo feedback repeats. */
export function makeTapeSatCurve(): Float32Array<ArrayBuffer> {
  if (cachedTapeSat) return cachedTapeSat;
  const n = 513;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const norm = Math.tanh(1.65);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * 1.65) / norm;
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
