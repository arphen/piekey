export type LayerTone = "warm" | "clean" | "lead" | "bass" | "ambient";
export type GrooveStyle = "off" | "click" | "drums" | "swing";
export type BarChoice = 2 | 4 | 8 | 12 | 16 | "free";
export type StartMode = "count-in" | "on-strum";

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

export const TONE_ORDER: LayerTone[] = ["warm", "clean", "lead", "bass", "ambient"];

export const BAR_CHOICES: readonly BarChoice[] = [2, 4, 8, 12, 16, "free"];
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
export function defaultLayerMix(index: number): { name: string; tone: LayerTone; pan: number; volume: number } {
  const presets: { name: string; tone: LayerTone; pan: number; volume: number }[] = [
    { name: "Rhythm", tone: "warm", pan: 0, volume: 0.86 },
    { name: "Layer 2", tone: "clean", pan: -0.22, volume: 0.82 },
    { name: "Lead", tone: "lead", pan: 0.22, volume: 0.84 },
    { name: "Texture", tone: "ambient", pan: -0.34, volume: 0.76 },
    { name: "Counter", tone: "clean", pan: 0.34, volume: 0.78 },
    { name: "Low end", tone: "bass", pan: 0, volume: 0.84 },
  ];
  return presets[index % presets.length];
}

const OFFSET_KEY = "guitar-looper-offset-ms";
const TIGHTEN_KEY = "guitar-looper-tighten";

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
