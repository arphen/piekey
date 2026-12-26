// The loop being worked on: its parts and tracks with their sound, what was taken out of it, and what a take is
// made into. No React here; useLooper.ts holds the one that is open.

import { type LooperLayer } from "./looperApi";
import { type ArrangementBlock } from "./arrangement";
import { type LayerPlaybackConfig } from "./trackRack";
import { type InputChannelMode, type LayerTone, type LayerFx, defaultLayerMix, defaultLayerFx } from "./presets";
import { type MonitorSettings, type PedalboardState, hasPedalProcessing, printedTrackFx, renderPedalboardOffline } from "./pedalboard";
import { type VocalBoardState, hasVocalProcessing, printedVocalFx, renderVocalBoardOffline } from "./vocalboard";
import { type AutotuneSettings, defaultAutotuneSettings } from "./autotune";
import { blendDryWet } from "./dsp";

export interface InternalLayer extends LooperLayer {
  sampleRate: number;
  nativeRawBuffer: Float32Array; // lossless original base block at `nativeBars`
  rawBuffer: Float32Array; // tiled playback block matching part.bars
  processedBuffer: Float32Array;
  transientSamples: number[];
  printGen?: number;
  tuneGen?: number;
  /** Last autotune result, reused while its source and settings stay the same. */
  tuned?: { source: Float32Array; key: string; samples: Float32Array };
}

/** Tracks and parts taken out of the workspace, newest last, kept in memory until the session changes. */
export type RemovedItem =
  | {
      kind: "track";
      partId: string;
      index: number;
      layer: InternalLayer;
      bars: number;
      barHistory: number[];
      bpm: number;
      beatsPerBar: number;
      blocks: ArrangementBlock[]; // the arrangement it was taken out of
      arranged: boolean;
    }
  | { kind: "part"; index: number; part: InternalPart; bpm: number; beatsPerBar: number };

export const MAX_REMOVED_ITEMS = 8;

export interface InternalPart {
  id: string;
  label: string;
  name: string;
  bars: number;
  repeats: number;
  groove: boolean;
  barHistory: number[]; // previous bar counts before manual x2 expansions (enables clean Undo / Restore!)
  layers: InternalLayer[];
}

export function toPlaybackConfig(layer: InternalLayer): LayerPlaybackConfig {
  return {
    id: layer.id,
    samples: layer.processedBuffer,
    volume: layer.volume,
    pan: layer.pan,
    tone: layer.tone,
    fx: layer.fx,
    muted: layer.muted,
  };
}

export interface RecordingJob {
  kind: "first" | "overdub";
  partId: string;
  /** True when the end is dynamically determined by the player's switch flip / Space press. */
  dynamic: boolean;
  /** True only when started via raw On-Strum in Dynamic mode with groove off (needs BPM auto-detection). */
  unquantizedFree: boolean;
  startFrame: number; // AudioContext frame of Beat 1 of the recorded pass
  endFrame: number | null; // null while open-ended dynamic recording / overdubbing
  /** Capture-timeline stop frame for an unquantized free take waiting for the final worklet chunk. */
  freeStopFrame?: number;
  /** The player has already asked for this take to finish at the next bar line. */
  finishing?: boolean;
  loopSamples: number;
  baseLoopSamples: number; // Existing loop length for overdub cycle multiples
  totalBeats: number;
  bpm: number;
  bars: number;
  layerIndex: number;
  /** The take's first bars, made ready while recording so the loop can come round on Beat 1. */
  opening?: { bars: number; samples: Float32Array | null; lead: number }; // `lead`: samples before the beat
  /** Set once the opening is booked to play; the finished take keeps this track id. */
  openingLayerId?: string;
  reanchorOnFinish?: boolean;
  expandCycles?: number; // >1 when an overdub spanned multiple cycles of the base loop
}

export function nextSerialFromIds(ids: readonly string[], prefix: string, minValue: number): number {
  let max = minValue - 1;
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    const n = Number.parseInt(id.slice(prefix.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max + 1;
}

export type TakeSettings = Pick<{ inputChannel: InputChannelMode; monitorSettings: MonitorSettings; printPedals: boolean; pedalboard: PedalboardState; vocalboard: VocalBoardState }, "inputChannel" | "monitorSettings" | "printPedals" | "pedalboard" | "vocalboard">;

export interface TakeSound {
  prints: boolean;
  name: string;
  tone: LayerTone;
  fx: LayerFx;
  autotune: AutotuneSettings;
  volume: number;
  pan: number;
  print(dry: Float32Array, sr: number, atBpm: number, loops?: boolean): Promise<Float32Array>;
}

/** Name, tone, effects and place in the mix a new take gets from the current input and pedals. */
export function takeSoundFor(snap: TakeSettings, layerIndex: number, part: InternalPart): TakeSound {
  const mix = defaultLayerMix(layerIndex);
  // Matches activeLiveRig / LiveGuitarRig.resolveActiveRig: explicit rigTarget wins over inputChannel.
  const isVoice =
    snap.monitorSettings.rigTarget === "vocal" ||
    (snap.monitorSettings.rigTarget === "auto" && snap.inputChannel === "ch2");
  const baked = snap.printPedals && (isVoice ? hasVocalProcessing(snap.vocalboard) : hasPedalProcessing(snap.pedalboard));
  const prints = baked && snap.monitorSettings.fxMix > 1;
  const wetShare = snap.monitorSettings.fxMix / 100;
  return {
    prints,
    name: isVoice ? (part.layers.some((l) => l.name === "Voice") ? `Voice ${layerIndex + 1}` : "Voice") : mix.name,
    // The tone strip stays transparent ("clean") on a printed guitar, so the track sounds as it did in the headphones.
    tone: isVoice ? "voice" : baked ? "clean" : mix.tone,
    fx: isVoice
      ? baked ? printedVocalFx(snap.vocalboard, wetShare) : defaultLayerFx("voice")
      : baked ? printedTrackFx(snap.pedalboard, wetShare) : { ...mix.fx },
    autotune: isVoice ? { ...snap.vocalboard.pitch } : defaultAutotuneSettings(),
    volume: mix.volume,
    pan: isVoice ? 0 : mix.pan,
    async print(dry, sr, atBpm, loops = true) {
      if (!prints) return dry;
      const wet = isVoice
        ? await renderVocalBoardOffline(dry, sr, snap.vocalboard, atBpm, loops)
        : await renderPedalboardOffline(dry, sr, snap.pedalboard, atBpm, loops);
      return blendDryWet(dry, wet, snap.monitorSettings.fxMix, 0.92, true);
    },
  };
}

/** A track made of a finished take, before anything is tightened or tuned. */
export function newTakeLayer(id: string, sound: TakeSound, raw: Float32Array, sampleRate: number, nativeBars: number, more: { pocketShiftMs?: number; tighten: number; tailWrapped: boolean }): InternalLayer {
  const { name, tone, fx, autotune, volume, pan } = sound;
  const pocketShiftMs = more.pocketShiftMs ?? 0;
  return {
    id, name, tone, fx, autotune, volume, pan,
    muted: false,
    pocketShiftMs,
    autoPocketMs: pocketShiftMs,
    tighten: more.tighten,
    peaks: [],
    markers: [],
    alignedCount: 0,
    medianErrorBeforeMs: null,
    medianErrorAfterMs: null,
    tailWrapped: more.tailWrapped,
    nativeBars,
    sampleRate,
    nativeRawBuffer: raw,
    rawBuffer: raw,
    processedBuffer: raw,
    transientSamples: [],
  };
}
