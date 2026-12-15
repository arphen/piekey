import { useEffect, useMemo } from "react";
import { OPEN_MIDI } from "../core/scales";
import type { Attack } from "./attacks";
import { predictBeta, predictHiLoDb } from "./stringDetect";
import type { InputApi, InputFrame } from "./useInput";

// A stand-in for a guitar on the development server, so agents and developers can drive the app
// without one. Off unless the dev server is opened with ?virtual-guitar (or localStorage
// "guitar-virtual-guitar" is "1"); production builds never enable it. It replaces the shared input
// with plucked-string audio frames at the real input's size and rate, so pitch detection, attacks,
// silence and the played navigation all run through the real pipeline. Drive it from the console
// or from browser automation:
//
//   __virtualGuitar.play(64)                                   E4 for 600 ms
//   __virtualGuitar.play([52, 56, 59], 1200)                   a chord
//   __virtualGuitar.sequence([[64, 400], [null, 200], [67, 400]])   notes (or null rests), ms each
//   __virtualGuitar.hold(64); __virtualGuitar.release()

const STORAGE = "guitar-virtual-guitar";
const SAMPLE_RATE = 48000;
const DECAY_MS = 1400; // a plucked string fades; long enough for held prompts
const ATTACK_MS = 3;

export interface VirtualVoice { midi: number; startedAt: number; string?: number }

export interface VirtualGuitarControl {
  play(midis: number | readonly number[], ms?: number): void;
  playOnString(midi: number, string: number, ms?: number): void;
  hold(midis: number | readonly number[]): void;
  release(): void;
  sequence(steps: readonly (readonly [number | readonly number[] | null, number])[]): Promise<void>;
}

declare global {
  interface Window { __virtualGuitar?: VirtualGuitarControl }
}

export function virtualGuitarRequested(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return new URLSearchParams(window.location.search).has("virtual-guitar") || localStorage.getItem(STORAGE) === "1";
  } catch {
    return false;
  }
}

const frequencyOf = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** The newest `size` samples ending at `now`: each voice a decaying string with harmonics (and physical inharmonicity when `string` is specified). */
export function renderFrame(voices: readonly VirtualVoice[], now: number, size: number, sampleRate = SAMPLE_RATE): { buf: Float32Array; rms: number } {
  const buf = new Float32Array(size);
  const gain = voices.length ? 0.3 / Math.sqrt(voices.length) : 0;
  for (const voice of voices) {
    const f = frequencyOf(voice.midi);
    const hasString = typeof voice.string === "number" && voice.string >= 0 && voice.string < 6;
    const fret = hasString ? Math.max(0, voice.midi - OPEN_MIDI[voice.string!]) : 0;
    const beta = hasString ? predictBeta(voice.string!, fret) : 0;
    const hiLoDb = hasString ? predictHiLoDb(voice.string!, fret) : -14;
    const hiScale = hasString ? 10 ** (hiLoDb / 20) : 0;
    for (let i = 0; i < size; i++) {
      const ms = now - ((size - 1 - i) * 1000) / sampleRate - voice.startedAt;
      if (ms < 0) continue;
      const t = ms / 1000;
      const envelope = Math.min(1, ms / ATTACK_MS) * Math.exp(-ms / DECAY_MS);
      if (hasString) {
        let sample = 0;
        for (let k = 1; k <= 10; k++) {
          const fk = k * f * Math.sqrt(1 + beta * k * k);
          if (fk >= sampleRate * 0.44) break;
          const amp = k <= 3 ? 1 / (k ** 0.7) : (hiScale * 1.4) / ((k - 3) ** 0.45);
          sample += amp * Math.sin(2 * Math.PI * fk * t + k * 0.37);
        }
        buf[i] += gain * 0.55 * envelope * sample;
      } else {
        const w = 2 * Math.PI * f * t;
        buf[i] += gain * envelope * (Math.sin(w) + 0.45 * Math.sin(2 * w) + 0.2 * Math.sin(3 * w));
      }
    }
  }
  let sum = 0;
  for (let i = 0; i < size; i++) sum += buf[i] * buf[i];
  return { buf, rms: Math.sqrt(sum / size) };
}

export function createVirtualGuitar(opts: { size?: number; intervalMs?: number; sampleRate?: number } = {}) {
  const size = opts.size ?? 4096;
  const intervalMs = opts.intervalMs ?? 25;
  const sampleRate = opts.sampleRate ?? SAMPLE_RATE;
  const listeners = new Set<(frame: InputFrame) => void>();
  const level = { current: 0 };
  let voices: VirtualVoice[] = [];
  let attacks: Attack[] = [];
  let releaseTimer: number | null = null;
  let seqTimer: number | null = null;
  let seqResolve: (() => void) | null = null;
  let seqGen = 0;
  const list = (midis: number | readonly number[]) => (typeof midis === "number" ? [midis] : [...midis]);
  const clearRelease = () => {
    seqGen++;
    if (releaseTimer !== null) window.clearTimeout(releaseTimer);
    releaseTimer = null;
    if (seqTimer !== null) window.clearTimeout(seqTimer);
    seqTimer = null;
    const done = seqResolve;
    seqResolve = null;
    done?.();
  };
  const sound = (midis: number | readonly number[]) => {
    const at = performance.now();
    voices = list(midis).map((midi) => ({ midi, startedAt: at }));
    if (voices.length) attacks.push({ at, strength: 40, rise: 8 });
  };
  const silence = () => { voices = []; };

  const emit = (now = performance.now()) => {
    const { buf, rms } = renderFrame(voices, now, size, sampleRate);
    level.current = Math.min(1, rms * 4);
    const frame: InputFrame = { buf, sampleRate, now, rms, attacks, timingSource: "worklet" };
    attacks = [];
    listeners.forEach((listener) => listener(frame));
  };

  const api: InputApi = {
    status: "listening",
    error: null,
    devices: [{ id: "virtual", label: "Virtual guitar" }],
    deviceId: "virtual",
    setDeviceId() {},
    async start() {},
    stop() {},
    level,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    paused: false,
    autoStart() {},
    stream: () => null,
    timingSource: "worklet",
  };

  const control: VirtualGuitarControl = {
    play(midis, ms = 600) {
      clearRelease();
      sound(midis);
      releaseTimer = window.setTimeout(() => { releaseTimer = null; silence(); }, ms);
    },
    playOnString(midi, string, ms = 700) {
      clearRelease();
      const at = performance.now();
      voices = [{ midi, startedAt: at, string }];
      attacks.push({ at, strength: 40, rise: 8 });
      releaseTimer = window.setTimeout(() => { releaseTimer = null; silence(); }, ms);
    },
    hold(midis) { clearRelease(); sound(midis); },
    release() { clearRelease(); silence(); },
    async sequence(steps) {
      clearRelease();
      const gen = seqGen;
      for (const [midis, ms] of steps) {
        if (gen !== seqGen) return;
        if (midis === null) silence();
        else sound(midis);
        await new Promise<void>((resolve) => {
          seqResolve = resolve;
          seqTimer = window.setTimeout(() => { seqTimer = null; seqResolve = null; resolve(); }, ms);
        });
      }
      if (gen === seqGen) silence();
    },
  };

  /** Start emitting frames and expose the control on window; returns the teardown. */
  const attach = () => {
    const timer = window.setInterval(() => emit(), intervalMs);
    window.__virtualGuitar = control;
    return () => {
      window.clearInterval(timer);
      clearRelease();
      silence();
      if (window.__virtualGuitar === control) delete window.__virtualGuitar;
    };
  };

  return { api, control, attach, emit };
}

/** The shared input, or the virtual guitar in its place when the dev server asks for one. */
export function useVirtualGuitar(real: InputApi): InputApi {
  // Inline import.meta.env.DEV so production builds statically drop createVirtualGuitar.
  const virtual = useMemo(() => (import.meta.env.DEV && virtualGuitarRequested() ? createVirtualGuitar() : null), []);
  useEffect(() => virtual?.attach(), [virtual]);
  return virtual ? virtual.api : real;
}
