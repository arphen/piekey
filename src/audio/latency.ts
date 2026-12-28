// How late the app hears a note after the string sounds: the input's buffers. Notes are timed at
// their attack (listen/attacks.ts), so the pitch detector's window no longer adds to it. Playback
// subtracts it before judging whether a note sat on the beat. Without a measurement it is a guess
// (30 ms); calibration measures it by having the player play along to a few clicks
// (`fitLatency`). The click's own output delay is accounted for by `ctxToPerf`, read from the
// output device's own clock. Measurements made before attacks were timed (no `method`) included
// the pitch window and a 50 ms output guess, so they no longer apply.
import { currentAudioSetup, sameAudioSetup, type AudioSetup, recallPerSetup, rememberPerSetup } from "./setup";

const STORAGE = "guitar-latency";
const GUESS_MS = 30;
const REMOTE_MIC_GUESS_MS = 180;
const MAX_LATENCY_MS = 650;
const METHOD = 2; // attack-timed notes, output read from the device
const MIN_PAIRS = 5;
const MAX_SCATTER_MS = 55; // notes this scattered around the clicks say nothing about the lag
const EARLY_MS = 150; // a note this far before a click still belongs to it
const LATE_MS = 620;

export const LATENCY_CHANGE_EVENT = "piekey-latency-change";

interface Measurement { ms: number; at: string; setup?: AudioSetup; method?: number }
let visit: Measurement | null = null;
let cached: { key: string; ms: number | null } | null = null;

function storedMeasurement(): string | null {
  try {
    return visit ? JSON.stringify(visit) : localStorage.getItem(STORAGE);
  } catch {
    return null;
  }
}

function valueForSetup(raw: string | null): number | null {
  try {
    const fits = (v: Measurement) => v.method === METHOD && Number.isFinite(v.ms) && v.ms >= 0 && v.ms <= MAX_LATENCY_MS && sameAudioSetup(v.setup, currentAudioSetup());
    const last = JSON.parse(raw ?? "null") as Measurement | null;
    return (last && fits(last) ? last : recallPerSetup(STORAGE, fits))?.ms ?? null;
  } catch {
    return null;
  }
}

export function loadLatency(): number | null {
  return valueForSetup(storedMeasurement());
}

export function saveLatency(ms: number) {
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_LATENCY_MS) return;
  visit = { ms, at: new Date().toISOString(), setup: currentAudioSetup() ?? undefined, method: METHOD };
  cached = null;
  try {
    rememberPerSetup(STORAGE, visit, (a, b) => sameAudioSetup(a.setup, b.setup ?? null));
    visit = null;
  } catch {
    // applies for this visit
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(LATENCY_CHANGE_EVENT));
}

/** The lag to subtract from a heard note's time, in ms. */
export function inputLag(): number {
  const raw = storedMeasurement();
  const setup = currentAudioSetup();
  const key = `${JSON.stringify(setup)}:${raw}`;
  if (!cached || cached.key !== key) cached = { key, ms: valueForSetup(raw) };
  if (cached.ms !== null) return cached.ms;
  return setup?.deviceId === "remote-mic" ? REMOTE_MIC_GUESS_MS : GUESS_MS;
}

/** True once the lag has been measured rather than guessed: only then are small offsets meaningful. */
export const latencyMeasured = (): boolean => loadLatency() !== null;

/**
 * The lag from a play-along: the click times (when they left the speakers, perf ms) and the times a
 * note was first heard. Each click takes the first note near it; the first two clicks are the
 * player finding the beat. Null when there were too few notes or they were too scattered.
 */
export function fitLatency(clicks: number[], heard: number[]): number | null {
  const diffs: number[] = [];
  for (const c of clicks.slice(2)) {
    const h = heard.find((t) => t >= c - EARLY_MS && t <= c + LATE_MS);
    if (h !== undefined) diffs.push(h - c);
  }
  if (diffs.length < MIN_PAIRS) return null;
  const s = [...diffs].sort((a, b) => a - b);
  const mid = s[s.length >> 1];
  const scatter = [...s.map((d) => Math.abs(d - mid))].sort((a, b) => a - b)[s.length >> 1];
  if (scatter > MAX_SCATTER_MS) return null;
  return Math.max(0, Math.min(MAX_LATENCY_MS, Math.round(mid)));
}

/**
 * Tone hands out a wrapper of the browser's AudioContext that has neither getOutputTimestamp()
 * nor outputLatency; only the native context behind it knows when sound leaves the device.
 */
export function nativeContext(ctx: AudioContext): AudioContext {
  const raw = ctx as unknown as Record<string, unknown>;
  const inner = raw._nativeAudioContext ?? raw._nativeContext;
  return inner && typeof inner === "object" ? (inner as AudioContext) : ctx;
}

const outputDelay = (c: AudioContext) => (c.outputLatency || 0) + (c.baseLatency || 0) || 0.05;

/** Current output hardware delay in ms (matches `heardTime` / `LooperAudioEngine`). */
export function outputDelayMs(ctx: AudioContext): number {
  const native = nativeContext(ctx);
  const reported = (native.outputLatency || 0) + (native.baseLatency || 0);
  const live = native.currentTime - heardTime(native);
  const plausible = Number.isFinite(live) && live > 0.005 && live < 0.25 ? live : 0;
  return Math.round((Math.max(reported, plausible) || 0.045) * 1000);
}

/**
 * What the device says is coming out of it. Nothing while the context is stopped: the last reading stays
 * as it was, and counting on from it would run ahead of the silence.
 */
function outputStamp(c: AudioContext): { contextTime: number; performanceTime: number } | null {
  if (c.state && c.state !== "running") return null;
  const s = c.getOutputTimestamp?.();
  return s?.contextTime && s.performanceTime ? { contextTime: s.contextTime, performanceTime: s.performanceTime } : null;
}

/** The audio-clock time coming out of the device right now: what is being heard, for what is shown. */
export function heardTime(ctx: AudioContext): number {
  const native = nativeContext(ctx);
  const s = outputStamp(native);
  if (s) return s.contextTime + (performance.now() - s.performanceTime) / 1000;
  return native.currentTime - outputDelay(native);
}

/** When an audio-clock time comes out of the device, on the performance.now() clock, for what is shown. */
export function heardPerf(ctx: AudioContext, time: number): number {
  const native = nativeContext(ctx);
  const s = outputStamp(native);
  if (s) return s.performanceTime + (time - s.contextTime) * 1000;
  return performance.now() + (time - native.currentTime + outputDelay(native)) * 1000;
}

/** A beat shown this much before it is heard is painted as it is heard: half a 25 ms tick and a frame. */
export const PAINT_LEAD_S = 0.02;

/** When an audio-clock time comes out of the speakers, on the performance.now() clock: for scoring and calibration. */
export function ctxToPerf(ctx: AudioContext, time: number): number {
  return heardPerf(ctx, time);
}

export interface ClockAnchor {
  /** Refreshes the smoothed offset between `ctx.currentTime` and `performance.now()`. */
  sample(): void;
  /** Converts an audio-context timestamp (seconds) into `performance.now()` milliseconds. */
  toPerf(ctxTimeSec: number): number;
}

/**
 * Smoothed median/EMA bridge between an `AudioContext`'s clock and `performance.now()`.
 * Single `currentTime` reads carry 1–3 ms of OS scheduling jitter,
 * whereas true clock drift is tiny (<0.1 ms/s); filtering the offset locks audio-thread
 * timestamps (e.g. AudioWorklet attacks) onto `performance.now()` to sub-millisecond precision.
 */
export function createClockAnchor(ctx: AudioContext): ClockAnchor {
  const native = nativeContext(ctx);
  const recent: number[] = [];
  let offsetMs: number | null = null;
  const WINDOW = 9;
  const sample = () => {
    const raw = performance.now() - native.currentTime * 1000;
    if (!Number.isFinite(raw)) return;
    recent.push(raw);
    if (recent.length > WINDOW) recent.shift();
    const sorted = [...recent].sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1];
    // Re-lock immediately on large discontinuities (e.g. tab suspend/resume), otherwise smooth gently.
    if (offsetMs === null || Math.abs(med - offsetMs) > 40) offsetMs = med;
    else offsetMs = offsetMs * 0.85 + med * 0.15;
  };
  const toPerf = (ctxTimeSec: number): number => {
    if (offsetMs === null) sample();
    return ctxTimeSec * 1000 + (offsetMs ?? (performance.now() - native.currentTime * 1000));
  };
  return { sample, toPerf };
}
