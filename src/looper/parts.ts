// Pure multi-section Song Parts model for live multi-part guitar looping.
//
// Each Song Part (Part A "Verse", Part B "Chorus", Part C "Bridge"...) owns its own
// independent chord progression, recorded layers, and bar length while staying locked
// to the session's BPM and drum groove. Players can jump cleanly between parts on Beat 1,
// start recording a brand new part on the fly while playing, or chain recorded parts
// (A -> B -> A) into a full continuous song loop and WAV export.

import type { WaveformBucket } from "./dsp";

export type PartPlayMode = "loop-part" | "chain";

export interface SongPartSummary {
  id: string;
  label: string; // "A", "B", "C"...
  name: string; // "Verse", "Chorus", "Bridge"...
  bars: number; // independent bar count per part
  repeats: number; // 1..8 repeats in Chain mode
  groove: boolean; // drums on/off for this part in Chain mode
  layerCount: number;
  layerNames: string[];
  hasAudio: boolean;
  /** Combined downsampled waveform envelope across this part's audible tracks for the horizontal Song Strip. */
  peaks?: WaveformBucket[];
}

export interface ChainPartRef {
  id: string;
  bars: number;
  repeats: number;
  hasAudio: boolean;
}

export interface ChainTarget {
  partId: string;
  repeatIndex: number;
  wrapped: boolean;
}

export const MIN_PART_REPEATS = 1;
export const MAX_PART_REPEATS = 8;
export const MAX_SONG_PARTS = 8;

export const PART_DEFAULT_NAMES = [
  "Verse",
  "Chorus",
  "Bridge",
  "Outro",
  "Intro",
  "Solo",
  "Break",
  "Tag",
] as const;

export function partLetter(index: number): string {
  const clamped = Math.max(0, Math.min(25, Math.floor(index)));
  return String.fromCharCode(65 + clamped);
}

export function defaultPartName(index: number): string {
  if (index >= 0 && index < PART_DEFAULT_NAMES.length) return PART_DEFAULT_NAMES[index];
  return `Part ${partLetter(index)}`;
}

export function clampPartRepeats(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(MIN_PART_REPEATS, Math.min(MAX_PART_REPEATS, Math.round(n)));
}

/**
 * Compute the next Song Part & repeat index at the end of a completed loop cycle in Chain mode.
 * Skips empty parts cleanly so players can add an empty Part C without breaking an active A -> B chain.
 */
export function nextChainTarget(
  parts: readonly ChainPartRef[],
  currentPartId: string,
  currentRepeatIndex: number,
): ChainTarget | null {
  const playable = parts.filter((p) => p.hasAudio);
  if (playable.length === 0) return null;

  const curIdx = playable.findIndex((p) => p.id === currentPartId);
  if (curIdx < 0) {
    return { partId: playable[0].id, repeatIndex: 0, wrapped: false };
  }

  const cur = playable[curIdx];
  const reps = clampPartRepeats(cur.repeats);
  if (currentRepeatIndex + 1 < reps) {
    return { partId: cur.id, repeatIndex: currentRepeatIndex + 1, wrapped: false };
  }

  const nextIdx = (curIdx + 1) % playable.length;
  return {
    partId: playable[nextIdx].id,
    repeatIndex: 0,
    wrapped: nextIdx === 0,
  };
}

/** Total bars played across one full pass of the recorded song chain (A x rep + B x rep + ...). */
export function totalChainBars(parts: readonly ChainPartRef[]): number {
  return parts
    .filter((p) => p.hasAudio)
    .reduce((sum, p) => sum + Math.max(1, p.bars) * clampPartRepeats(p.repeats), 0);
}

/** Combine audible layer peak envelopes into one compact waveform for a Song Part strip block. */
export function combinePartPeaks(
  layers: readonly { peaks: readonly WaveformBucket[]; volume: number; muted: boolean }[],
  buckets = 64,
): WaveformBucket[] {
  if (layers.length === 0) return [];
  const audible = layers.filter((l) => !l.muted && l.peaks.length > 0);
  const sources = audible.length > 0 ? audible : layers.filter((l) => l.peaks.length > 0);
  if (sources.length === 0) return [];
  const count = Math.max(8, buckets);
  const out: WaveformBucket[] = new Array(count);
  for (let i = 0; i < count; i++) {
    let min = 0;
    let max = 0;
    let rmsSq = 0;
    for (const src of sources) {
      const p = src.peaks;
      const from = Math.floor((i * p.length) / count);
      const to = Math.max(from + 1, Math.floor(((i + 1) * p.length) / count));
      let sMin = 0;
      let sMax = 0;
      let sRms = 0;
      for (let j = from; j < to; j++) {
        const b = p[j];
        if (b.min < sMin) sMin = b.min;
        if (b.max > sMax) sMax = b.max;
        if (b.rms > sRms) sRms = b.rms;
      }
      const gain = Math.max(0, src.volume);
      min = Math.max(-1, Math.min(min, sMin * gain));
      max = Math.min(1, Math.max(max, sMax * gain));
      rmsSq += (sRms * gain) ** 2;
    }
    out[i] = {
      min: Math.round(min * 1000) / 1000,
      max: Math.round(max * 1000) / 1000,
      rms: Math.min(1, Math.round(Math.sqrt(rmsSq) * 1000) / 1000),
    };
  }
  return out;
}

/** Compact summary label for Chain mode, e.g. "A -> B" or "A -> B -> C". */
export function formatChainLabel(parts: readonly { label: string; hasAudio: boolean }[]): string {
  const active = parts.filter((p) => p.hasAudio);
  if (active.length < 2) return "Chain";
  return `Chain ${active.map((p) => p.label).join("→")}`;
}

/**
 * Repeat a track's retained native base audio block cleanly across `targetBars`.
 * When `targetBars <= nativeBars`, returns the exact original `nativeBuffer` untouched (zero copies, zero loss).
 */
export function tileNativeBlock(
  nativeBuffer: Float32Array,
  nativeBars: number,
  targetBars: number,
): Float32Array {
  const nb = Math.max(1, Math.round(nativeBars));
  const tb = Math.max(nb, Math.round(targetBars));
  const reps = Math.max(1, Math.round(tb / nb));
  if (reps <= 1) return nativeBuffer;
  const out = new Float32Array(nativeBuffer.length * reps);
  for (let i = 0; i < reps; i++) {
    out.set(nativeBuffer, i * nativeBuffer.length);
  }
  return out;
}

/** Minimum bar length needed to hold every remaining track at its native recorded duration without truncation. */
export function requiredPartBars(
  layers: readonly { nativeBars: number }[],
  fallbackBars = 4,
): number {
  if (layers.length === 0) return Math.max(1, Math.round(fallbackBars));
  let maxBars = 1;
  for (const layer of layers) {
    const nb = Math.max(1, Math.round(layer.nativeBars));
    if (nb > maxBars) maxBars = nb;
  }
  return maxBars;
}

/**
 * Shortest loop length (from `currentBars` up) that repeats every track a whole number of times,
 * or null when none fits: used when a removed track returns to a part that has changed since.
 */
export function restoredPartBars(
  layers: readonly { nativeBars: number }[],
  currentBars: number,
  maxBars: number,
): number | null {
  const start = requiredPartBars(layers, currentBars);
  for (let bars = Math.max(start, Math.round(currentBars)); bars <= maxBars; bars++) {
    if (layers.every((l) => bars % Math.max(1, Math.round(l.nativeBars)) === 0)) return bars;
  }
  return null;
}
