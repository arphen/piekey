import * as Tone from "tone";
import { biquad, mulberry32 } from "./dsp";

// A small wooden practice room as one convolution, shared by everything that sends to it.
// Deterministic stereo impulse response: distinct first reflections off the near walls, a little apart in the
// two ears and of the same sign, so on one speaker the room is about 3 dB quieter but no more coloured, then a short diffuse tail that is gone after about 0.7 s. Highs die
// first, and lows are kept out so the bass stays tight. No AudioWorklets.

const IR_SECONDS = 0.95;
const TAIL_S = 0.105; // time constant of the tail: 60 dB in 0.72 s
const irCache = new Map<number, AudioBuffer>();
const sends = new WeakMap<AudioContext, GainNode>();

// First reflections: [left ms, right ms, gain]. Each wall is heard by both ears, a little apart.
const EARLY_TAPS: readonly [number, number, number][] = [
  [6.1, 7.3, 0.6],
  [9.8, 8.6, 0.52],
  [12.9, 14.4, 0.43],
  [18.7, 17.2, 0.36],
  [23.3, 24.9, 0.3],
  [30.8, 28.7, 0.24],
  [37.1, 39.4, 0.19],
  [46.6, 44.2, 0.15],
];

/** Deterministic stereo impulse response of the practice room. */
export function roomIrBuffer(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const cached = irCache.get(sr);
  if (cached) return cached;

  const len = Math.ceil(sr * IR_SECONDS);
  const buf = ctx.createBuffer(2, len, sr);
  const left = buf.getChannelData(0);
  const right = buf.getChannelData(1);

  // Smoothed over about 0.1 ms: wood, not a click
  const spread = Math.max(1, Math.round(sr * 0.00006));
  const tap = (ch: Float32Array, ms: number, gain: number) => {
    const at = Math.round((ms / 1000) * sr);
    for (let k = -spread; k <= spread; k++) if (at + k >= 0 && at + k < len) ch[at + k] += (gain * (spread + 1 - Math.abs(k))) / (spread + 1) ** 2;
  };
  for (const [l, r, gain] of EARLY_TAPS) {
    tap(left, l, gain);
    tap(right, r, gain);
  }

  const renderTail = (ch: Float32Array, seed: number) => {
    const rng = mulberry32(seed);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr - 0.01;
      if (t < 0) continue;
      const damp = 0.14 + 0.4 * Math.exp(-t / 0.12);
      lp += damp * (rng() * 2 - 1 - lp);
      ch[i] += lp * Math.min(1, t / 0.02) * Math.exp(-t / TAIL_S) * 0.055;
    }
    biquad(ch, "highpass", 155, 0.707, sr);
    biquad(ch, "lowpass", 4200, 0.68, sr);
    const fade = Math.floor(sr * 0.09);
    for (let i = len - fade; i < len; i++) ch[i] *= (len - i) / fade;
  };

  renderTail(left, 0x51a7c0de);
  renderTail(right, 0x9b3e7f11);

  // The same energy per channel as ever (L2 norm 0.52), so the amounts sent to it keep their meaning
  let energy = 0;
  for (let i = 0; i < len; i++) energy += left[i] * left[i] + right[i] * right[i];
  const rmsEnergy = Math.sqrt(energy / 2);
  const scale = rmsEnergy > 0 ? 0.52 / rmsEnergy : 1;
  for (let i = 0; i < len; i++) {
    left[i] *= scale;
    right[i] *= scale;
  }

  irCache.set(sr, buf);
  return buf;
}

/** Shared studio-room reverb send connected to Tone's master destination, or null if unsupported. */
export function roomSend(ctx: AudioContext): GainNode | null {
  const existing = sends.get(ctx);
  if (existing) return existing;
  if (typeof ctx.createConvolver !== "function" || typeof ctx.createGain !== "function") return null;
  try {
    const input = ctx.createGain();
    input.gain.value = 1;
    const conv = ctx.createConvolver();
    conv.normalize = false;
    conv.buffer = roomIrBuffer(ctx);
    input.connect(conv);
    Tone.connect(conv, Tone.getDestination());
    sends.set(ctx, input);
    return input;
  } catch {
    return null;
  }
}

/** Attach a post-fader room send from a Tone bus (used when per-bus volume sliders mute dry+wet together). */
export function attachRoomBus(source: Tone.ToneAudioNode, amount: number): () => void {
  if (amount <= 0) return () => undefined;
  try {
    const ctx = Tone.getContext().rawContext as AudioContext;
    const send = roomSend(ctx);
    if (!send) return () => undefined;
    const tap = ctx.createGain();
    tap.gain.value = amount;
    Tone.connect(source, tap);
    tap.connect(send);
    return () => {
      try {
        tap.disconnect();
      } catch {
        /* ignore */
      }
    };
  } catch {
    return () => undefined;
  }
}
