import type { SwitchSensitivity } from "./switchDetector";

export type LayerTone = "warm" | "clean" | "lead" | "bass" | "ambient";
export type GrooveStyle = "off" | "click" | "drums" | "swing";
export type BarChoice = number | "free";
export type StartMode = "count-in" | "on-strum";
export type DelayDivision = "1/8" | "1/8." | "1/4";

export const MIN_LOOP_BARS = 1;
export const MAX_LOOP_BARS = 64;
export const DEFAULT_BAR_SNAP_BEATS = 0.5;

export function clampLoopBars(bars: number): number {
  if (!Number.isFinite(bars)) return 4;
  return Math.max(MIN_LOOP_BARS, Math.min(MAX_LOOP_BARS, Math.round(bars)));
}

/**
 * Determine how many full bars to keep when the player flips the switch to end a dynamic recording.
 * - If flipped within `snapBeats` (~1/2 beat) BEFORE an upcoming bar line, snaps forward to finish that bar
 *   so flipping a hair early never chops off the bar you just played.
 * - Otherwise cuts back cleanly to the most recent completed full bar (minimum 1 bar).
 */
export function resolveDynamicBarCut(
  elapsedBeats: number,
  beatsPerBar: number,
  snapBeats = DEFAULT_BAR_SNAP_BEATS,
): number {
  const bpb = Math.max(1, beatsPerBar);
  const safeElapsed = Math.max(0, elapsedBeats);
  const floored = Math.floor(safeElapsed / bpb);
  if (floored < 1) return 1;
  const beatsIntoNext = safeElapsed - floored * bpb;
  const beatsToNext = bpb - beatsIntoNext;
  const bars = beatsToNext <= snapBeats ? floored + 1 : floored;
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
  drive: number; // 0..100 warm tube overdrive
  chorus: number; // 0..100 modulated stereo chorus
  delay: number; // 0..100 tempo-synced tape echo wet mix
  delayDiv: DelayDivision;
  reverb: number; // 0..100 studio wooden room send
  comp: number; // 0..100 gentle dynamics glue / sustain
}

export interface FxPreset {
  id: string;
  label: string;
  fx: LayerFx;
}

export const FX_PRESETS: readonly FxPreset[] = [
  { id: "dry", label: "Dry", fx: { drive: 0, chorus: 0, delay: 0, delayDiv: "1/8.", reverb: 8, comp: 15 } },
  { id: "studio", label: "Studio", fx: { drive: 10, chorus: 0, delay: 0, delayDiv: "1/8.", reverb: 24, comp: 30 } },
  { id: "crunch", label: "Crunch", fx: { drive: 58, chorus: 0, delay: 14, delayDiv: "1/8", reverb: 22, comp: 45 } },
  { id: "chorus", label: "Lush", fx: { drive: 8, chorus: 58, delay: 18, delayDiv: "1/8.", reverb: 36, comp: 25 } },
  { id: "echo", label: "Tape Echo", fx: { drive: 16, chorus: 14, delay: 46, delayDiv: "1/8.", reverb: 34, comp: 30 } },
  { id: "dreamy", label: "Dreamy", fx: { drive: 6, chorus: 48, delay: 42, delayDiv: "1/4", reverb: 72, comp: 35 } },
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
};

export function defaultLayerFx(tone: LayerTone): LayerFx {
  if (tone === "ambient") {
    return { drive: 0, chorus: 38, delay: 28, delayDiv: "1/8.", reverb: 62, comp: 25 };
  }
  if (tone === "lead") {
    return { drive: 18, chorus: 0, delay: 14, delayDiv: "1/8.", reverb: 28, comp: 30 };
  }
  if (tone === "bass") {
    return { drive: 6, chorus: 0, delay: 0, delayDiv: "1/8.", reverb: 6, comp: 45 };
  }
  return {
    drive: 0,
    chorus: 0,
    delay: 0,
    delayDiv: "1/8.",
    reverb: Math.round(TONE_PRESETS[tone].room * 100),
    comp: 20,
  };
}

export const TONE_ORDER: LayerTone[] = ["warm", "clean", "lead", "bass", "ambient"];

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
    { name: "Rhythm", tone: "warm", pan: 0, volume: 0.86 },
    { name: "Layer 2", tone: "clean", pan: -0.22, volume: 0.82 },
    { name: "Lead", tone: "lead", pan: 0.22, volume: 0.84 },
    { name: "Texture", tone: "ambient", pan: -0.34, volume: 0.76 },
    { name: "Counter", tone: "clean", pan: 0.34, volume: 0.78 },
    { name: "Low end", tone: "bass", pan: 0, volume: 0.84 },
  ];
  const base = presets[index % presets.length];
  return { ...base, fx: defaultLayerFx(base.tone) };
}

const OFFSET_KEY = "guitar-looper-offset-ms";
const TIGHTEN_KEY = "guitar-looper-tighten";
const SWITCH_ENABLED_KEY = "guitar-looper-switch-trigger";
const SWITCH_SENS_KEY = "guitar-looper-switch-sensitivity";

/** Device-local round-trip trim added on top of automatic Web Audio + Piekey latency estimate. */
export function loadLooperOffsetTrim(): number {
  try {
    const raw = localStorage.getItem(OFFSET_KEY);
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(-180, Math.min(260, Math.round(n))) : 0;
  } catch {
    return 0;
  }
}

export function saveLooperOffsetTrim(ms: number): void {
  try {
    localStorage.setItem(OFFSET_KEY, String(Math.max(-180, Math.min(260, Math.round(ms)))));
  } catch {
    // preference only
  }
}

export function loadDefaultTighten(): number {
  try {
    const raw = localStorage.getItem(TIGHTEN_KEY);
    if (raw === null) return 45;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 45;
  } catch {
    return 45;
  }
}

export function saveDefaultTighten(percent: number): void {
  try {
    localStorage.setItem(TIGHTEN_KEY, String(Math.max(0, Math.min(100, Math.round(percent)))));
  } catch {
    // preference only
  }
}

export function loadSwitchTriggerEnabled(): boolean {
  try {
    const raw = localStorage.getItem(SWITCH_ENABLED_KEY);
    if (raw === null) return true;
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export function saveSwitchTriggerEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SWITCH_ENABLED_KEY, enabled ? "1" : "0");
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
