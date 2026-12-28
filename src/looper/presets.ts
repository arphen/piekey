import { currentAudioSetup, recallPerSetup, rememberPerSetup, sameAudioSetup, type AudioSetup } from "../audio/setup";
import type { DriveType, ReverbType } from "./fxDsp";
import type { SwitchSensitivity } from "./switchDetector";

export type LayerTone = "warm" | "clean" | "lead" | "bass" | "ambient" | "voice";
export type GrooveStyle = "off" | "click" | "drums" | "swing";
export type BarChoice = number | "free";
export type StartMode = "count-in" | "on-strum";
export type DelayDivision = "1/8" | "1/8." | "1/4";
export type InputChannelMode = "auto" | "ch1" | "ch2";
export type SwitchTriggerMode = "auto" | "on" | "off";
export type MicPlacementMode = "auto" | "on-guitar" | "room";

export const MIN_LOOP_BARS = 1;
export const MAX_LOOP_BARS = 64;
/** Clicking Loop during the final beat of a bar finishes that bar (so Beat 1 can be pre-booked in time). */
export const DEFAULT_BAR_SNAP_BEATS = 1.1;

export function clampLoopBars(bars: number): number {
  if (!Number.isFinite(bars)) return 4;
  return Math.max(MIN_LOOP_BARS, Math.min(MAX_LOOP_BARS, Math.round(bars)));
}

/**
 * Determine how many full bars to keep when the player clicks Loop / flips the switch to end a dynamic recording.
 * - If triggered within `snapBeats` (~the final beat, clamped to 40% of a bar for short meters) BEFORE an upcoming
 *   bar line, snaps forward to finish that bar so Beat 1 of the loop is pre-booked cleanly.
 * - Otherwise cuts back cleanly to the most recent completed full bar (minimum 1 bar).
 */
export function resolveDynamicBarCut(
  elapsedBeats: number,
  beatsPerBar: number,
  snapBeats = DEFAULT_BAR_SNAP_BEATS,
): number {
  const bpb = Math.max(1, beatsPerBar);
  const effectiveSnap = Math.min(snapBeats, bpb * 0.4);
  const safeElapsed = Math.max(0, elapsedBeats);
  const floored = Math.floor(safeElapsed / bpb);
  if (floored < 1) return 1;
  const beatsIntoNext = safeElapsed - floored * bpb;
  const beatsToNext = bpb - beatsIntoNext;
  const bars = beatsToNext <= effectiveSnap ? floored + 1 : floored;
  return clampLoopBars(bars);
}

/**
 * Determine how many full loop cycles (1×, 2×, 3×…) to keep when the player ends a dynamic overdub.
 * Uses the same ~1/2-beat forward snap at cycle boundaries so a slightly early flip keeps the cycle you just finished.
 */
export function resolveDynamicCycleCut(
  elapsedBeats: number,
  loopBeats: number,
  maxCycles: number,
  snapBeats = DEFAULT_BAR_SNAP_BEATS,
): number {
  const lb = Math.max(1, loopBeats);
  const cap = Math.max(1, Math.floor(maxCycles));
  const safeElapsed = Math.max(0, elapsedBeats);
  const floored = Math.floor(safeElapsed / lb);
  if (floored < 1) return 1;
  const beatsIntoNext = safeElapsed - floored * lb;
  const beatsToNext = lb - beatsIntoNext;
  const cycles = beatsToNext <= snapBeats ? floored + 1 : floored;
  return Math.max(1, Math.min(cap, cycles));
}

export interface LayerFx {
  drive: number; // 0..100 warm tube overdrive / crunch / fuzz
  driveType?: DriveType; // "warm" | "od" | "crunch" | "fuzz"
  chorus: number; // 0..100 stereo dual-voice chorus
  chorusRate?: number; // 0..100 sweep speed
  doubler?: number; // 0..100 stereo Haas vocal doubler
  delay: number; // 0..100 tempo-synced tape / ping-pong echo wet mix
  delayDiv: DelayDivision;
  delayFeedback?: number; // 0..100; unset = follows the echo amount
  pingPong?: boolean; // stereo L/R ping-pong bounce
  reverb: number; // 0..100 studio stereo reverb send
  reverbType?: ReverbType; // "room" | "plate" | "spring" | "hall"
  comp: number; // 0..100 gentle dynamics glue / vocal leveling
  air?: number; // 0..100 silky studio air / clarity shelf
  deEss?: number; // 0..100 vocal sibilance tamer
  lofi: number; // 0..100 telephone / radio bandpass filter
}

export interface FxPreset {
  id: string;
  label: string;
  fx: LayerFx;
  /** Optional suggested autotune strength when clicking a vocal preset (e.g. Vocal Pop). */
  autotuneAmount?: number;
}

export const FX_PRESETS: readonly FxPreset[] = [
  { id: "dry", label: "Dry", fx: { drive: 0, driveType: "od", chorus: 0, chorusRate: 30, doubler: 0, delay: 0, delayDiv: "1/8.", delayFeedback: 35, pingPong: false, reverb: 0, reverbType: "room", comp: 0, air: 0, deEss: 0, lofi: 0 } },
  { id: "studio", label: "Studio Clean", fx: { drive: 0, driveType: "warm", chorus: 0, chorusRate: 30, doubler: 0, delay: 0, delayDiv: "1/8.", delayFeedback: 35, pingPong: false, reverb: 28, reverbType: "plate", comp: 42, air: 0, deEss: 0, lofi: 0 } },
  { id: "crunch", label: "Rock Crunch", fx: { drive: 54, driveType: "crunch", chorus: 0, chorusRate: 30, doubler: 0, delay: 18, delayDiv: "1/8", delayFeedback: 30, pingPong: false, reverb: 20, reverbType: "room", comp: 36, air: 0, deEss: 0, lofi: 0 } },
  { id: "surf", label: "Surf Spring", fx: { drive: 0, driveType: "warm", chorus: 24, chorusRate: 34, doubler: 0, delay: 0, delayDiv: "1/8", delayFeedback: 35, pingPong: false, reverb: 51, reverbType: "spring", comp: 34, air: 0, deEss: 0, lofi: 0 } },
  { id: "chorus", label: "Lush Stereo", fx: { drive: 0, driveType: "warm", chorus: 72, chorusRate: 28, doubler: 0, delay: 28, delayDiv: "1/8.", delayFeedback: 34, pingPong: true, reverb: 34, reverbType: "plate", comp: 32, air: 0, deEss: 0, lofi: 0 } },
  { id: "echo", label: "Tape Echo", fx: { drive: 0, driveType: "od", chorus: 18, chorusRate: 30, doubler: 0, delay: 56, delayDiv: "1/8.", delayFeedback: 44, pingPong: false, reverb: 30, reverbType: "room", comp: 34, air: 0, deEss: 0, lofi: 0 } },
  { id: "dreamy", label: "Dreamy Hall", fx: { drive: 0, driveType: "warm", chorus: 62, chorusRate: 22, doubler: 0, delay: 48, delayDiv: "1/4", delayFeedback: 41, pingPong: true, reverb: 62, reverbType: "hall", comp: 38, air: 0, deEss: 0, lofi: 0 } },
];

export const VOCAL_FX_PRESETS: readonly FxPreset[] = [
  { id: "vocal-studio", label: "Studio Lead", fx: { drive: 0, driveType: "warm", chorus: 0, chorusRate: 30, doubler: 0, delay: 10, delayDiv: "1/8", delayFeedback: 28, pingPong: false, reverb: 21, reverbType: "plate", comp: 48, air: 38, deEss: 34, lofi: 0 } },
  { id: "vocal-pop", label: "Pop Polish", fx: { drive: 0, driveType: "warm", chorus: 0, chorusRate: 30, doubler: 18, delay: 18, delayDiv: "1/8", delayFeedback: 30, pingPong: true, reverb: 23, reverbType: "plate", comp: 60, air: 52, deEss: 44, lofi: 0 }, autotuneAmount: 65 },
  { id: "vocal-double", label: "Wide Doubler", fx: { drive: 0, driveType: "warm", chorus: 0, chorusRate: 30, doubler: 64, delay: 0, delayDiv: "1/8", delayFeedback: 35, pingPong: false, reverb: 26, reverbType: "plate", comp: 52, air: 42, deEss: 36, lofi: 0 } },
  { id: "vocal-air", label: "Ethereal Hall", fx: { drive: 0, driveType: "warm", chorus: 0, chorusRate: 30, doubler: 46, delay: 38, delayDiv: "1/4", delayFeedback: 38, pingPong: true, reverb: 56, reverbType: "hall", comp: 46, air: 48, deEss: 40, lofi: 0 } },
  { id: "vocal-radio", label: "Indie Radio", fx: { drive: 42, driveType: "od", chorus: 0, chorusRate: 30, doubler: 0, delay: 14, delayDiv: "1/8", delayFeedback: 29, pingPong: false, reverb: 15, reverbType: "spring", comp: 65, air: 0, deEss: 20, lofi: 82 } },
];

export const DELAY_DIVISIONS: readonly { id: DelayDivision; label: string; beats: number }[] = [
  { id: "1/8", label: "1/8", beats: 0.5 },
  { id: "1/8.", label: "1/8·", beats: 0.75 },
  { id: "1/4", label: "1/4", beats: 1.0 },
];

export function delayDivisionBeats(div: DelayDivision): number {
  return DELAY_DIVISIONS.find((d) => d.id === div)?.beats ?? 0.75;
}

export interface TonePreset {
  id: LayerTone;
  label: string;
  shortLabel: string;
  hint: string;
  hpfHz: number;
  lowShelfHz: number;
  lowShelfDb: number;
  midHz: number;
  midDb: number;
  midQ: number;
  highFilterType: "highshelf" | "lowpass";
  highHz: number;
  highDb: number;
  room: number;
  gainTrim: number;
}

export const TONE_PRESETS: Record<LayerTone, TonePreset> = {
  warm: {
    id: "warm",
    label: "Warm rhythm",
    shortLabel: "Warm",
    hint: "Silky top roll-off & woody body so chords sit nicely underneath",
    hpfHz: 80,
    lowShelfHz: 210,
    lowShelfDb: 2.0,
    midHz: 1100,
    midDb: -1.0,
    midQ: 0.9,
    highFilterType: "highshelf",
    highHz: 3400,
    highDb: -3.5,
    room: 0.22,
    gainTrim: 0.92,
  },
  clean: {
    id: "clean",
    label: "Clean guitar",
    shortLabel: "Clean",
    hint: "Open, balanced guitar with subtle studio room air",
    hpfHz: 85,
    lowShelfHz: 180,
    lowShelfDb: 0.5,
    midHz: 1800,
    midDb: 0.5,
    midQ: 0.8,
    highFilterType: "highshelf",
    highHz: 4200,
    highDb: 1.0,
    room: 0.18,
    gainTrim: 0.95,
  },
  lead: {
    id: "lead",
    label: "Bright lead",
    shortLabel: "Lead",
    hint: "Clears low-end mud and adds upper-mid presence to cut through",
    hpfHz: 185,
    lowShelfHz: 240,
    lowShelfDb: -1.5,
    midHz: 2500,
    midDb: 3.4,
    midQ: 1.1,
    highFilterType: "highshelf",
    highHz: 5200,
    highDb: 1.2,
    room: 0.28,
    gainTrim: 1.0,
  },
  bass: {
    id: "bass",
    label: "Warm bass",
    shortLabel: "Bass",
    hint: "Rolls off string clack and boosts low warmth for basslines",
    hpfHz: 45,
    lowShelfHz: 120,
    lowShelfDb: 4.2,
    midHz: 420,
    midDb: -1.5,
    midQ: 0.9,
    highFilterType: "lowpass",
    highHz: 720,
    highDb: 0,
    room: 0.06,
    gainTrim: 1.08,
  },
  ambient: {
    id: "ambient",
    label: "Ambient pad",
    shortLabel: "Ambient",
    hint: "Soft high-cut & lush wooden studio bloom for dreamy chord beds",
    hpfHz: 110,
    lowShelfHz: 200,
    lowShelfDb: 1.0,
    midHz: 680,
    midDb: -2.0,
    midQ: 0.85,
    highFilterType: "highshelf",
    highHz: 3200,
    highDb: -4.5,
    room: 0.58,
    gainTrim: 0.88,
  },
  voice: {
    id: "voice",
    label: "Studio voice",
    shortLabel: "Voice",
    hint: "Plosive cut, mud trim, vocal presence (3.2 kHz) and silky studio air so voice floats over guitars",
    hpfHz: 95,
    lowShelfHz: 220,
    lowShelfDb: -1.8,
    midHz: 3200,
    midDb: 2.6,
    midQ: 1.0,
    highFilterType: "highshelf",
    highHz: 8500,
    highDb: 2.2,
    room: 0.24,
    gainTrim: 1.02,
  },
};

export function defaultLayerFx(tone: LayerTone): LayerFx {
  if (tone === "ambient") {
    return { drive: 0, driveType: "warm", chorus: 0, doubler: 0, delay: 0, delayDiv: "1/8.", pingPong: false, reverb: 32, reverbType: "hall", comp: 0, air: 0, deEss: 0, lofi: 0 };
  }
  if (tone === "voice") {
    return { drive: 0, driveType: "warm", chorus: 0, doubler: 0, delay: 0, delayDiv: "1/8", pingPong: false, reverb: 20, reverbType: "plate", comp: 46, air: 32, deEss: 28, lofi: 0 };
  }
  return { drive: 0, driveType: "od", chorus: 0, doubler: 0, delay: 0, delayDiv: "1/8.", pingPong: false, reverb: 0, reverbType: "room", comp: 0, air: 0, deEss: 0, lofi: 0 };
}

export const TONE_ORDER: LayerTone[] = ["clean", "warm", "lead", "bass", "ambient", "voice"];

export const BAR_CHOICES: readonly BarChoice[] = ["free", 1, 2, 4, 8, 12, 16];
export const GROOVE_STYLES: readonly { id: GrooveStyle; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "click", label: "Click" },
  { id: "drums", label: "Drums" },
  { id: "swing", label: "Swing" },
];

/**
 * Automatic voicing + stereo separation for each stacked layer so 3–6 layers sound
 * wide, clear and musical out of the box without fighting in mono.
 */
export function defaultLayerMix(index: number): { name: string; tone: LayerTone; pan: number; volume: number; fx: LayerFx } {
  const presets: { name: string; tone: LayerTone; pan: number; volume: number }[] = [
    { name: "Rhythm", tone: "clean", pan: 0, volume: 0.9 },
    { name: "Layer 2", tone: "clean", pan: -0.18, volume: 0.86 },
    { name: "Lead", tone: "lead", pan: 0.18, volume: 0.86 },
    { name: "Texture", tone: "ambient", pan: -0.3, volume: 0.8 },
    { name: "Counter", tone: "warm", pan: 0.3, volume: 0.82 },
    { name: "Low end", tone: "bass", pan: 0, volume: 0.86 },
  ];
  const base = presets[index % presets.length];
  return { ...base, fx: defaultLayerFx(base.tone) };
}

const OFFSET_KEY = "guitar-looper-offset-ms";
const ROUNDTRIP_KEY = "guitar-looper-roundtrip-ms";
const TIGHTEN_KEY = "guitar-looper-tighten";
const SWITCH_ENABLED_KEY = "guitar-looper-switch-trigger";
const SWITCH_SENS_KEY = "guitar-looper-switch-sensitivity";
const INPUT_CHANNEL_KEY = "guitar-looper-input-channel";
const GROOVE_GAIN_KEY = "guitar-looper-groove-gain";
const MIC_PLACEMENT_KEY = "guitar-looper-mic-placement";

interface StoredLooperRoundTrip {
  ms: number;
  at: string;
  setup?: AudioSetup;
}

/** Calibrated end-to-end LooperAudioEngine round-trip latency for the current input+output setup. */
export function loadLooperRoundTripMs(): number | null {
  try {
    const active = currentAudioSetup();
    const fits = (parsed: StoredLooperRoundTrip) =>
      Boolean(parsed && Number.isFinite(parsed.ms) && parsed.ms >= 0 && parsed.ms <= 650 && sameAudioSetup(parsed.setup, active));
    const found = recallPerSetup<StoredLooperRoundTrip>(ROUNDTRIP_KEY, fits);
    return found ? Math.round(found.ms) : null;
  } catch {
    return null;
  }
}

export function saveLooperRoundTripMs(ms: number): void {
  if (!Number.isFinite(ms) || ms < 0 || ms > 650) return;
  try {
    const record: StoredLooperRoundTrip = {
      ms: Math.round(ms),
      at: new Date().toISOString(),
      setup: currentAudioSetup() ?? undefined,
    };
    rememberPerSetup(ROUNDTRIP_KEY, record, (a, b) => sameAudioSetup(a.setup, b.setup ?? null));
  } catch {
    // preference only
  }
}

/** Device-local round-trip trim added on top of automatic Web Audio + Piekey latency estimate. */
export function loadLooperOffsetTrim(): number {
  try {
    const raw = localStorage.getItem(OFFSET_KEY);
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(-180, Math.min(450, Math.round(n))) : 0;
  } catch {
    return 0;
  }
}

export function saveLooperOffsetTrim(ms: number): void {
  try {
    localStorage.setItem(OFFSET_KEY, String(Math.max(-180, Math.min(450, Math.round(ms)))));
  } catch {
    // preference only
  }
}

export function loadDefaultTighten(): number {
  try {
    const raw = localStorage.getItem(TIGHTEN_KEY);
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
  } catch {
    return 0;
  }
}

export function saveDefaultTighten(percent: number): void {
  try {
    localStorage.setItem(TIGHTEN_KEY, String(Math.max(0, Math.min(100, Math.round(percent)))));
  } catch {
    // preference only
  }
}

export function loadSwitchTriggerMode(): SwitchTriggerMode {
  try {
    const raw = localStorage.getItem(SWITCH_ENABLED_KEY);
    // Migrate legacy "1"/"true" and unset to "auto" (active on audio interfaces, paused on laptop/room mics).
    if (raw === null || raw === "auto" || raw === "1" || raw === "true") return "auto";
    if (raw === "on") return "on";
    if (raw === "off" || raw === "0" || raw === "false") return "off";
    return "auto";
  } catch {
    return "auto";
  }
}

export function saveSwitchTriggerMode(mode: SwitchTriggerMode): void {
  try {
    localStorage.setItem(SWITCH_ENABLED_KEY, mode);
  } catch {
    // preference only
  }
}

export function loadSwitchSensitivity(): SwitchSensitivity {
  try {
    const raw = localStorage.getItem(SWITCH_SENS_KEY);
    if (raw === "sensitive" || raw === "balanced" || raw === "strict") return raw;
    return "balanced";
  } catch {
    return "balanced";
  }
}

export function saveSwitchSensitivity(sens: SwitchSensitivity): void {
  try {
    localStorage.setItem(SWITCH_SENS_KEY, sens);
  } catch {
    // preference only
  }
}

export function loadInputChannelMode(): InputChannelMode {
  try {
    const raw = localStorage.getItem(INPUT_CHANNEL_KEY);
    if (raw === "ch1" || raw === "ch2" || raw === "auto") return raw;
    return "auto";
  } catch {
    return "auto";
  }
}

export function saveInputChannelMode(mode: InputChannelMode): void {
  try {
    localStorage.setItem(INPUT_CHANNEL_KEY, mode);
  } catch {
    // preference only
  }
}

export function loadGrooveGain(): number {
  try {
    const raw = localStorage.getItem(GROOVE_GAIN_KEY);
    if (raw === null) return 0.65;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.65;
  } catch {
    return 0.65;
  }
}

export function saveGrooveGain(gain: number): void {
  try {
    localStorage.setItem(GROOVE_GAIN_KEY, String(Math.max(0, Math.min(1, gain))));
  } catch {
    // preference only
  }
}

export function loadMicPlacementMode(): MicPlacementMode {
  try {
    const raw = localStorage.getItem(MIC_PLACEMENT_KEY);
    if (raw === "on-guitar" || raw === "room" || raw === "auto") return raw;
    return "auto";
  } catch {
    return "auto";
  }
}

export function saveMicPlacementMode(mode: MicPlacementMode): void {
  try {
    localStorage.setItem(MIC_PLACEMENT_KEY, mode);
  } catch {
    // preference only
  }
}
