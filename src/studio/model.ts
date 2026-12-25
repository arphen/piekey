// Data model & pure audio helpers for Piekey's Recording Studio.
// Designed as a lightweight multi-track project right from day one:
// a quick recording is simply a 1-track project, while overdubbing,
// per-track EQ/volume/pan, and future Audacity-style editing build cleanly on top.

export type StudioTone = "raw" | "clean" | "warm" | "bright" | "room";
export type InputChannelMode = "auto" | "ch1" | "ch2" | "sum";

export interface StudioTonePreset {
  id: StudioTone;
  label: string;
  hint: string;
  hpfHz: number;
  lowGainDb: number;
  midFreqHz: number;
  midGainDb: number;
  highFreqHz: number;
  highGainDb: number;
  roomSend: number;
}

export const STUDIO_TONES: Record<StudioTone, StudioTonePreset> = {
  raw: {
    id: "raw",
    label: "Raw",
    hint: "Uncolored direct capture",
    hpfHz: 35,
    lowGainDb: 0,
    midFreqHz: 1000,
    midGainDb: 0,
    highFreqHz: 5500,
    highGainDb: 0,
    roomSend: 0,
  },
  clean: {
    id: "clean",
    label: "Clean",
    hint: "Removes desk rumble and balances midrange",
    hpfHz: 80,
    lowGainDb: -1.0,
    midFreqHz: 700,
    midGainDb: -0.5,
    highFreqHz: 4800,
    highGainDb: 1.5,
    roomSend: 0.08,
  },
  warm: {
    id: "warm",
    label: "Warm",
    hint: "Round acoustic / jazz body with gentle highs",
    hpfHz: 75,
    lowGainDb: 2.0,
    midFreqHz: 420,
    midGainDb: 1.2,
    highFreqHz: 3600,
    highGainDb: -2.0,
    roomSend: 0.14,
  },
  bright: {
    id: "bright",
    label: "Bright",
    hint: "Crisp acoustic pick sparkle and presence",
    hpfHz: 95,
    lowGainDb: -1.5,
    midFreqHz: 2600,
    midGainDb: 2.4,
    highFreqHz: 6200,
    highGainDb: 3.0,
    roomSend: 0.1,
  },
  room: {
    id: "room",
    label: "Room",
    hint: "Intimate studio ambience around the guitar",
    hpfHz: 85,
    lowGainDb: 0.6,
    midFreqHz: 1400,
    midGainDb: 0.5,
    highFreqHz: 5200,
    highGainDb: 1.2,
    roomSend: 0.34,
  },
};

export const STUDIO_TONE_ORDER: readonly StudioTone[] = ["raw", "clean", "warm", "bright", "room"];

export interface WaveformPeak {
  min: number;
  max: number;
}

export interface StudioTrackMeta {
  id: string;
  name: string;
  createdAt: number;
  sampleRate: number;
  durationS: number;
  /** Start offset on the project timeline in seconds (for future Audacity-style dragging/alignment). */
  offsetS: number;
  /** Linear gain (0..1.5, default 1.0). */
  volume: number;
  /** Stereo pan (-1..1, default 0). */
  pan: number;
  tone: StudioTone;
  muted: boolean;
  /** Downsampled waveform envelope cached in metadata so library/track rendering needs zero audio reads. */
  peaks: WaveformPeak[];
}

export interface StudioRecordingMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  sampleRate: number;
  /** Full timeline span across all tracks before trim. */
  durationS: number;
  /** Non-destructive export & playback trim start in seconds. */
  trimStartS: number;
  /** Non-destructive export & playback trim end in seconds (0 or >= durationS means untrimmed end). */
  trimEndS: number;
  /** Gently normalizes mixdown to -1 dBFS with soft-limiting so phone speakers sound clear. */
  normalize: boolean;
  /** Optional click BPM used during recording. */
  bpm: number | null;
  tracks: StudioTrackMeta[];
}

export function newStudioId(prefix: "rec" | "trk"): string {
  const rand = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function defaultRecordingTitle(at = Date.now()): string {
  const d = new Date(at);
  const mon = d.toLocaleString("en-US", { month: "short" });
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `Recording · ${mon} ${day}, ${hh}:${mm}`;
}

export function sanitizeFilename(title: string, ext: "m4a" | "wav"): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `${slug || "guitar-recording"}.${ext}`;
}

export function projectDurationS(tracks: readonly Pick<StudioTrackMeta, "offsetS" | "durationS">[]): number {
  let end = 0;
  for (const t of tracks) {
    const e = Math.max(0, t.offsetS) + Math.max(0, t.durationS);
    if (e > end) end = e;
  }
  return end;
}

export function effectiveTrimBounds(meta: Pick<StudioRecordingMeta, "durationS" | "trimStartS" | "trimEndS">): { startS: number; endS: number; spanS: number } {
  const dur = Math.max(0, meta.durationS);
  const startS = Math.max(0, Math.min(dur, meta.trimStartS || 0));
  const rawEnd = meta.trimEndS > 0 ? meta.trimEndS : dur;
  const endS = Math.max(startS, Math.min(dur, rawEnd));
  return { startS, endS, spanS: Math.max(0, endS - startS) };
}

export function formatStudioTime(seconds: number, tenths = false): string {
  if (!Number.isFinite(seconds) || seconds < 0) return tenths ? "0:00.0" : "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  if (tenths) {
    const whole = Math.floor(secs);
    const t = Math.min(9, Math.floor((secs - whole) * 10));
    return `${mins}:${String(whole).padStart(2, "0")}.${t}`;
  }
  const rounded = Math.round(seconds);
  const rMins = Math.floor(rounded / 60);
  const rSecs = rounded % 60;
  return `${rMins}:${String(rSecs).padStart(2, "0")}`;
}

export function formatRelativeDate(at: number, now = Date.now()): string {
  const d = new Date(at);
  const n = new Date(now);
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (sameDay) return `Today · ${hh}:${mm}`;
  const y = new Date(now - 86_400_000);
  const yesterday = d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate();
  if (yesterday) return `Yesterday · ${hh}:${mm}`;
  const mon = d.toLocaleString("en-US", { month: "short" });
  return `${mon} ${d.getDate()} · ${hh}:${mm}`;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function estimateExportBytes(durationS: number, format: "m4a" | "wav", sampleRate: number, channels: 1 | 2): number {
  const dur = Math.max(0.1, durationS);
  if (format === "m4a") {
    const bitrate = channels === 2 ? 192_000 : 128_000;
    return Math.round((dur * bitrate) / 8 + 4096);
  }
  return Math.round(dur * sampleRate * channels * 2 + 44);
}

/** Compute downsampled min/max waveform peaks for fast SVG rendering. */
export function computePeaks(samples: Float32Array, buckets = 240): WaveformPeak[] {
  const count = Math.max(1, buckets);
  const out: WaveformPeak[] = new Array(count);
  if (samples.length === 0) {
    for (let i = 0; i < count; i++) out[i] = { min: 0, max: 0 };
    return out;
  }
  const step = samples.length / count;
  for (let b = 0; b < count; b++) {
    const start = Math.floor(b * step);
    const end = Math.max(start + 1, Math.min(samples.length, Math.floor((b + 1) * step)));
    let min = 0;
    let max = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      if (s < min) min = s;
      if (s > max) max = s;
    }
    out[b] = { min: Math.round(min * 1000) / 1000, max: Math.round(max * 1000) / 1000 };
  }
  return out;
}

/** Convert Float32 PCM (-1..1) to compact 16-bit signed PCM for IndexedDB storage. */
export function float32ToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out;
}

/** Convert stored 16-bit signed PCM back to Float32 (-1..1) for playback/mixing. */
export function int16ToFloat32(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i];
    out[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
  }
  return out;
}

/** Turns the mix down gently as tracks are stacked, in playback and export alike. */
export function mixTrim(audibleTracks: number): number {
  return 1 / Math.sqrt(1 + Math.max(0, audibleTracks - 1) * 0.35);
}

/** Returns true when exporting this project needs stereo (panning, room reverb, or multi-track width). */
export function needsStereoExport(meta: StudioRecordingMeta, soloId: string | null): boolean {
  const active = meta.tracks.filter((t) => (soloId ? t.id === soloId : !t.muted));
  return active.some((t) => Math.abs(t.pan) >= 0.03 || STUDIO_TONES[t.tone].roomSend > 0.01);
}
