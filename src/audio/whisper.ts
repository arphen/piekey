import * as Tone from "tone";
import { ensureAudio } from "./context";
import { roomSend } from "./room";
import { sliceSpriteClip } from "./sampleBank";
import { categoryRoomScale, speechVolume } from "./volume";

// Intimate, breathy Kokoro-82M (`af_nicole`) whisper voice sprite for note-landing reinforcement
// and subtle flow cues. Packed in `public/audio/whispers.mp3`, lazy-decoded once per AudioContext,
// and routed through a soft, warm close-mic room bus — zero browser robot speech synthesis.

export type WhisperKey =
  | "C" | "Cs" | "Db" | "D" | "Ds" | "Eb" | "E" | "F" | "Fs" | "Gb" | "G" | "Gs" | "Ab" | "A" | "As" | "Bb" | "B"
  | "root" | "third" | "fifth" | "seventh"
  | "locked" | "clean" | "smooth" | "best" | "breathe";

interface ClipSlice {
  readonly start: number;
  readonly dur: number;
}

export const WHISPER_SPRITE_PATH = "audio/whispers.mp3";

export const WHISPER_MANIFEST: Readonly<Record<WhisperKey, ClipSlice>> = {
  C: { start: 0.0, dur: 0.7566 },
  Cs: { start: 1.0066, dur: 1.165 },
  Db: { start: 2.4216, dur: 1.1395 },
  D: { start: 3.8111, dur: 0.7167 },
  Ds: { start: 4.7778, dur: 1.093 },
  Eb: { start: 6.1208, dur: 1.0817 },
  E: { start: 7.4525, dur: 0.6969 },
  F: { start: 8.3994, dur: 0.786 },
  Fs: { start: 9.4354, dur: 1.1501 },
  Gb: { start: 10.8355, dur: 1.1535 },
  G: { start: 12.239, dur: 0.6917 },
  Gs: { start: 13.1806, dur: 1.1643 },
  Ab: { start: 14.595, dur: 1.0462 },
  A: { start: 15.8911, dur: 0.692 },
  As: { start: 16.8331, dur: 1.062 },
  Bb: { start: 18.1451, dur: 1.1326 },
  B: { start: 19.5277, dur: 1.1675 },
  root: { start: 20.9452, dur: 1.0177 },
  third: { start: 22.2129, dur: 1.0508 },
  fifth: { start: 23.5137, dur: 1.1377 },
  seventh: { start: 24.9013, dur: 1.1344 },
  locked: { start: 26.2857, dur: 1.1467 },
  clean: { start: 27.6824, dur: 1.1634 },
  smooth: { start: 29.0958, dur: 1.0163 },
  best: { start: 30.3621, dur: 1.1735 },
  breathe: { start: 31.7856, dur: 0.8934 },
};

const decodedByCtx = new WeakMap<BaseAudioContext, Map<WhisperKey, AudioBuffer>>();
const inflightByCtx = new WeakMap<BaseAudioContext, Promise<Map<WhisperKey, AudioBuffer> | null>>();
let speaking: { level: GainNode; clips: AudioBufferSourceNode[] } | null = null;
let turn = 0; // a whisper still loading its sound belongs to its number
let panFlip = 1;
const WHISPER_LEVEL = 0.9;

function whisperUrl(): string {
  const base = (import.meta.env.BASE_URL || "/").replace(/\/+$/, "/");
  return `${base}${WHISPER_SPRITE_PATH}`;
}

function rawContext(): AudioContext | null {
  try {
    ensureAudio();
    const ctx = Tone.getContext().rawContext as AudioContext;
    return ctx && ctx.state === "running" ? ctx : null;
  } catch {
    return null;
  }
}

/** Lazily fetch and slice the Kokoro whisper sprite for the shared AudioContext. */
export async function ensureWhisperBank(): Promise<Map<WhisperKey, AudioBuffer> | null> {
  const ctx = rawContext();
  if (!ctx) return null;
  const cached = decodedByCtx.get(ctx);
  if (cached) return cached;
  const pending = inflightByCtx.get(ctx);
  if (pending) return pending;

  const task = (async () => {
    try {
      const res = await fetch(whisperUrl());
      if (!res.ok) return null;
      const bytes = await res.arrayBuffer();
      const sprite = await ctx.decodeAudioData(bytes);
      const map = new Map<WhisperKey, AudioBuffer>();
      for (const [key, slice] of Object.entries(WHISPER_MANIFEST) as [WhisperKey, ClipSlice][]) {
        map.set(key, sliceSpriteClip(ctx, sprite, slice.start, slice.dur));
      }
      decodedByCtx.set(ctx, map);
      return map;
    } catch {
      return null;
    } finally {
      inflightByCtx.delete(ctx);
    }
  })();

  inflightByCtx.set(ctx, task);
  return task;
}

/** Pre-warm the Kokoro whisper sprite silently once audio is unlocked. */
export function warmWhispers(): void {
  void ensureWhisperBank();
}

/** Stop any currently playing whisper smoothly, and one that is still loading. */
export function hushWhisper(): void {
  turn++;
  const voice = speaking;
  speaking = null;
  if (!voice) return;
  const now = voice.level.context.currentTime;
  voice.level.gain.setTargetAtTime(0, now, 0.015);
  for (const clip of voice.clips) try { clip.stop(now + 0.1); } catch { /* it had ended already */ }
}

export interface WhisperOptions {
  /** Optional second whisper clip softly spoken right after the first (e.g. "F♯" -> "the fifth"). */
  follow?: WhisperKey;
  /** Relative gain scale (0..1), defaults to 0.72 for intimate closeness without startling. */
  gain?: number;
}

/**
 * Play a velvety Kokoro whisper clip through the shared audio context.
 * Returns true if playback was scheduled; no-ops safely when audio is muted or unavailable.
 */
export async function playWhisper(key: WhisperKey, opts: WhisperOptions = {}): Promise<boolean> {
  const ctx = rawContext();
  if (!ctx) return false;
  hushWhisper();
  if (speechVolume() <= 0) return false; // muted: nothing to load either
  const mine = turn;
  const bank = await ensureWhisperBank();
  if (!bank || mine !== turn || speechVolume() <= 0) return false;
  const primary = bank.get(key);
  if (!primary) return false;

  // Gentle alternating close-ear stereo drift (left/right ±0.16) so whispers feel alive and intimate
  panFlip = -panFlip;
  // The master volume comes later in the chain; only the cues balance belongs here.
  const level = ctx.createGain();
  level.gain.value = WHISPER_LEVEL * categoryRoomScale("click") * (opts.gain ?? 0.76);
  const nodes: AudioNode[] = [level];
  let out: AudioNode = level;
  if (typeof ctx.createStereoPanner === "function") {
    const pan = ctx.createStereoPanner();
    pan.pan.value = panFlip * 0.16;
    level.connect(pan);
    nodes.push(pan);
    out = pan;
  }
  Tone.connect(out, Tone.getDestination());
  // Warm airy whisper tail into the shared room reverb
  const send = roomSend(ctx);
  if (send) {
    const tap = ctx.createGain();
    tap.gain.value = 0.24;
    out.connect(tap);
    tap.connect(send);
    nodes.push(tap);
  }

  const voice = { level, clips: [] as AudioBufferSourceNode[] };
  let left = 0;
  const scheduleClip = (buf: AudioBuffer, startAt: number, peak: number) => {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    // Slight subtle pitch warmth (0.97..1.0) so repeated whispers never feel mechanical
    src.playbackRate.value = 0.975 + ((startAt * 1000) % 25) * 0.0008;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startAt);
    env.gain.linearRampToValueAtTime(peak, startAt + 0.035);
    const endAt = startAt + buf.duration / src.playbackRate.value;
    env.gain.setValueAtTime(peak, Math.max(startAt + 0.04, endAt - 0.06));
    env.gain.exponentialRampToValueAtTime(0.0001, endAt + 0.01);
    src.connect(env);
    env.connect(level);
    left++;
    src.onended = () => {
      env.disconnect();
      if (--left > 0) return;
      for (const node of nodes) node.disconnect();
      if (speaking === voice) speaking = null;
    };
    src.start(startAt);
    src.stop(endAt + 0.03);
    voice.clips.push(src);
    return endAt;
  };

  speaking = voice;
  const primaryEnd = scheduleClip(primary, ctx.currentTime + 0.025, 1);
  const second = opts.follow ? bank.get(opts.follow) : undefined;
  if (second) scheduleClip(second, primaryEnd + 0.12, 0.82);
  return true;
}

/** Parse a single note string (like "F♯", "Bb4", "C") into a Kokoro WhisperKey when possible. */
export function parseNoteWhisper(text: string): WhisperKey | null {
  const clean = text.trim().replace("♯", "#").replace("♭", "b").replace(/\d+$/, "");
  switch (clean) {
    case "C": return "C";
    case "C#": return "Cs";
    case "Db": return "Db";
    case "D": return "D";
    case "D#": return "Ds";
    case "Eb": return "Eb";
    case "E": return "E";
    case "F": return "F";
    case "F#": return "Fs";
    case "Gb": return "Gb";
    case "G": return "G";
    case "G#": return "Gs";
    case "Ab": return "Ab";
    case "A": return "A";
    case "A#": return "As";
    case "Bb": return "Bb";
    case "B": return "B";
    default: return null;
  }
}
