import { useCallback, useSyncExternalStore } from "react";
import * as Tone from "tone";

// Device-local output volume and mix balance. Kept out of the sync journal: laptop speakers,
// studio monitors and headphones each want their own level.
//
// Gain staging:
// - The master bus sits between the gentle bus compressor and the limiter (-1.5 dBFS).
// - At 100%, BASE_MAKEUP_DB (+5 dB) restores the headroom lost to per-voice attenuation, so Piekey sits at
//   a comfortable level alongside other desktop apps. With more, a full band leans on the limiter all the time.
// - Below 100%, a perceptual curve (x^1.8) gives even loudness steps down to silence.
// - Above 100% (101–200%, "Boost"), up to +10 dB of clean drive pushes into the safety limiter
//   without digital clipping.

export type AudioCategory = "band" | "melody" | "click";

export interface AudioVolumeState {
  /** Master output level, 0..200 (%). 100 = nominal app-matched loudness; >100 = peak-limited boost. */
  master: number;
  /** Instant mute without losing the remembered master level. */
  muted: boolean;
  /** Backing band balance (chords, bass, drums/groove, ear chords), 0..150 (%). */
  band: number;
  /** Lead / guide melody balance (plucked melody, guide, horn demos), 0..150 (%). */
  melody: number;
  /** Metronome click, count-in, chimes, hints and pads balance, 0..150 (%). */
  click: number;
}

export const VOLUME_STORAGE_KEY = "guitar-audio-volume";
export const MIN_MASTER = 0;
export const MAX_MASTER = 200;
export const MIN_CATEGORY = 0;
export const MAX_CATEGORY = 150;
export const BASE_MAKEUP_DB = 5;
/** For finished recordings: takes the make-up gain, which is there for quiet synthesised voices, back out. */
export const MAKEUP_TRIM = 10 ** (-BASE_MAKEUP_DB / 20);
export const MASTER_PRESETS = [50, 100, 150, 200] as const;

export const DEFAULT_AUDIO_VOLUME: AudioVolumeState = {
  master: 100,
  muted: false,
  band: 100,
  melody: 100,
  click: 100,
};

const clampInt = (n: unknown, lo: number, hi: number, fallback: number): number => {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, Math.round(v)));
};

export function parseAudioVolume(raw: string | null): AudioVolumeState {
  if (!raw) return DEFAULT_AUDIO_VOLUME;
  try {
    const data = JSON.parse(raw) as Partial<Record<keyof AudioVolumeState, unknown>> | null;
    if (!data || typeof data !== "object") return DEFAULT_AUDIO_VOLUME;
    return {
      master: clampInt(data.master, MIN_MASTER, MAX_MASTER, DEFAULT_AUDIO_VOLUME.master),
      muted: typeof data.muted === "boolean" ? data.muted : DEFAULT_AUDIO_VOLUME.muted,
      band: clampInt(data.band, MIN_CATEGORY, MAX_CATEGORY, DEFAULT_AUDIO_VOLUME.band),
      melody: clampInt(data.melody, MIN_CATEGORY, MAX_CATEGORY, DEFAULT_AUDIO_VOLUME.melody),
      click: clampInt(data.click, MIN_CATEGORY, MAX_CATEGORY, DEFAULT_AUDIO_VOLUME.click),
    };
  } catch {
    return DEFAULT_AUDIO_VOLUME;
  }
}

/** Master bus gain in dB (includes BASE_MAKEUP_DB at 100%, up to +10 dB boost at 200%). */
export function masterGainDb(master: number, muted: boolean): number {
  const m = clampInt(master, MIN_MASTER, MAX_MASTER, DEFAULT_AUDIO_VOLUME.master);
  if (muted || m <= 0) return -Infinity;
  if (m <= 100) return BASE_MAKEUP_DB + 20 * Math.log10(Math.pow(m / 100, 1.8));
  return BASE_MAKEUP_DB + ((m - 100) / 100) * 10;
}

/**
 * Gain for monitoring that goes straight to the output. It skips the master chain, which would delay it by some
 * 12 ms, so it follows the volume here, at the level a take of it plays back at. Never above 1: nothing after
 * it would stop it clipping.
 */
export function directMonitorGain(): number {
  const v = readAudioVolume();
  return Math.min(1, MAKEUP_TRIM * 10 ** (masterGainDb(v.master, v.muted) / 20));
}

/** Per-category relative gain offset in dB (0 dB at 100%, up to +6 dB at 150%). */
export function categoryOffsetDb(level: number): number {
  const l = clampInt(level, MIN_CATEGORY, MAX_CATEGORY, 100);
  if (l <= 0) return -Infinity;
  if (l <= 100) return 20 * Math.log10(Math.pow(l / 100, 1.6));
  return ((l - 100) / 50) * 6;
}

/**
 * Scale for a room send. Voices send before their bus, so the send has to follow what the bus does to the dry
 * sound: the balance slider and the bus's own offset (`createBus`). Without the offset the room is that much louder.
 */
export function categoryRoomScale(category: AudioCategory, busOffsetDb = 0): number {
  const l = readAudioVolume()[category];
  if (l <= 0) return 0;
  return 10 ** ((busOffsetDb + categoryOffsetDb(l)) / 20);
}

/** SpeechSynthesis utterance volume (0..1), honoring master volume, mute and cues balance. */
export function speechVolume(): number {
  const s = readAudioVolume();
  if (s.muted || s.master <= 0 || s.click <= 0) return 0;
  const masterLinear = Math.min(1.3, Math.pow(s.master / 100, 1.2));
  const cuesLinear = Math.min(1.2, s.click / 100);
  return Math.max(0, Math.min(1, 0.9 * masterLinear * cuesLinear));
}

export function isDefaultAudioVolume(state: AudioVolumeState): boolean {
  return (
    state.master === DEFAULT_AUDIO_VOLUME.master &&
    state.muted === DEFAULT_AUDIO_VOLUME.muted &&
    state.band === DEFAULT_AUDIO_VOLUME.band &&
    state.melody === DEFAULT_AUDIO_VOLUME.melody &&
    state.click === DEFAULT_AUDIO_VOLUME.click
  );
}

let cached: AudioVolumeState | null = null;
const listeners = new Set<() => void>();

function readStored(): AudioVolumeState {
  try {
    return parseAudioVolume(localStorage.getItem(VOLUME_STORAGE_KEY));
  } catch {
    return DEFAULT_AUDIO_VOLUME;
  }
}

export function readAudioVolume(): AudioVolumeState {
  if (!cached) cached = readStored();
  return cached;
}

function same(a: AudioVolumeState, b: AudioVolumeState): boolean {
  return a.master === b.master && a.muted === b.muted && a.band === b.band && a.melody === b.melody && a.click === b.click;
}

function writeState(next: AudioVolumeState): AudioVolumeState {
  const prev = readAudioVolume();
  if (same(prev, next)) return prev;
  cached = next;
  try {
    localStorage.setItem(VOLUME_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // device preference only
  }
  for (const fn of listeners) fn();
  return next;
}

export function setAudioVolume(patch: Partial<AudioVolumeState>): AudioVolumeState {
  const cur = readAudioVolume();
  const nextMaster = patch.master !== undefined ? clampInt(patch.master, MIN_MASTER, MAX_MASTER, cur.master) : cur.master;
  // Moving the master slider above 0 automatically unmutes unless the caller explicitly asked to mute.
  const nextMuted =
    patch.muted !== undefined
      ? Boolean(patch.muted)
      : patch.master !== undefined && nextMaster > 0 && cur.muted
        ? false
        : cur.muted;
  return writeState({
    master: nextMaster,
    muted: nextMuted,
    band: patch.band !== undefined ? clampInt(patch.band, MIN_CATEGORY, MAX_CATEGORY, cur.band) : cur.band,
    melody: patch.melody !== undefined ? clampInt(patch.melody, MIN_CATEGORY, MAX_CATEGORY, cur.melody) : cur.melody,
    click: patch.click !== undefined ? clampInt(patch.click, MIN_CATEGORY, MAX_CATEGORY, cur.click) : cur.click,
  });
}

export function toggleAudioMute(): AudioVolumeState {
  const cur = readAudioVolume();
  if (cur.muted || cur.master === 0) {
    return setAudioVolume({ muted: false, master: cur.master === 0 ? DEFAULT_AUDIO_VOLUME.master : cur.master });
  }
  return setAudioVolume({ muted: true });
}

export function resetAudioVolume(): AudioVolumeState {
  return writeState(DEFAULT_AUDIO_VOLUME);
}

export function subscribeAudioVolume(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Moves a fader without a click. It approaches the level (setTarget) instead of ramping to it: Chrome forgets
 * a ramp that ends while nothing sounds through the node and keeps the old gain, so a bus brought back up
 * just as the music stopped stayed silent.
 */
export function applyVolumeDb(vol: Tone.Volume, db: number, immediate = false): void {
  try {
    const param = vol.volume as unknown as {
      value?: number;
      setRampPoint?: (t: number) => void;
      setTargetAtTime?: (v: number, t: number, constant: number) => void;
      linearRampTo?: (v: number, t: number) => void;
      rampTo?: (v: number, t: number) => void;
    };
    if (!param) return;
    if (!immediate && typeof param.setTargetAtTime === "function" && typeof param.setRampPoint === "function") {
      const now = vol.immediate();
      param.setRampPoint(now);
      param.setTargetAtTime(db, now, 0.01);
    } else if (!immediate && typeof param.linearRampTo === "function") {
      param.linearRampTo(db, 0.025);
    } else if (!immediate && Number.isFinite(db) && typeof param.rampTo === "function") {
      param.rampTo(db, 0.025);
    } else {
      param.value = db;
    }
  } catch {
    /* ignore disposed or mocked audio nodes */
  }
}

/** Wire the master output volume node (inside ensureAudio's master chain) to live state updates. */
export function attachMasterVolume(masterNode: Tone.Volume): () => void {
  const sync = (immediate: boolean) => {
    const s = readAudioVolume();
    applyVolumeDb(masterNode, masterGainDb(s.master, s.muted), immediate);
  };
  sync(true);
  return subscribeAudioVolume(() => sync(false));
}

export interface ManagedBus {
  node: Tone.Volume;
  dispose(fadeOutS?: number): void;
}

/**
 * Create a destination-bound Tone.Volume bus for an audio category that stays live-synced
 * with the user's balance slider. Safe with minimal test mocks of Tone.Volume.
 */
export function createBus(category: AudioCategory, baseOffsetDb = 0): ManagedBus {
  const targetDb = () => {
    const off = categoryOffsetDb(readAudioVolume()[category]);
    return Number.isFinite(off) ? baseOffsetDb + off : -Infinity;
  };
  const node = new Tone.Volume(targetDb()).toDestination();
  let disposed = false;
  const unsub = subscribeAudioVolume(() => {
    if (!disposed) applyVolumeDb(node, targetDb(), false);
  });
  return {
    node,
    dispose(fadeOutS?: number) {
      if (disposed) return;
      disposed = true;
      unsub();
      if (fadeOutS && fadeOutS > 0) {
        try {
          node.volume.rampTo(-60, fadeOutS);
        } catch {
          /* ignore */
        }
        window.setTimeout(() => {
          try {
            node.dispose();
          } catch {
            /* ignore */
          }
        }, Math.max(80, Math.round(fadeOutS * 1000) + 150));
      } else {
        try {
          node.dispose();
        } catch {
          /* ignore */
        }
      }
    },
  };
}

/** React hook for reading and updating device-local output volume and mix balance. */
export function useAudioVolume() {
  const state = useSyncExternalStore(subscribeAudioVolume, readAudioVolume, readAudioVolume);
  const set = useCallback((patch: Partial<AudioVolumeState>) => {
    setAudioVolume(patch);
  }, []);
  const toggleMute = useCallback(() => {
    toggleAudioMute();
  }, []);
  const reset = useCallback(() => {
    resetAudioVolume();
  }, []);
  return {
    ...state,
    set,
    toggleMute,
    reset,
    isDefault: isDefaultAudioVolume(state),
  };
}

export function resetAudioVolumeForTests(): void {
  cached = null;
}
