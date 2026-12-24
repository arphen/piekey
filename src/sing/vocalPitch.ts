import type { InputFrame } from "../listen/useInput";
import { pitchClassToName } from "../musicTheory";
import { analysePitch, choosePitch, type DetectorTuning } from "../pitchDetection";

/**
 * Vocal-tuned pitch detection & contour smoothing on top of Piekey's shared NSDF analyzer.
 * Keeps its own voice-appropriate tuning so guitar calibration never interferes with singing.
 */

export type VocalChannel = "auto" | "ch1" | "ch2";
export type VocalGate = "low" | "normal" | "high";

export const VOCAL_MIN_HZ = 70; // ~C#2 (deep bass)
export const VOCAL_MAX_HZ = 1200; // ~D6 (high soprano)

export const VOCAL_GATE_TUNING: Record<VocalGate, DetectorTuning> = {
  low: { minRms: 0.0025, minClarity: 0.48, prominence: 0.87 },
  normal: { minRms: 0.0045, minClarity: 0.54, prominence: 0.88 },
  high: { minRms: 0.009, minClarity: 0.58, prominence: 0.89 },
};

export interface VocalSample {
  voiced: boolean;
  frequency: number | null;
  /** Continuous MIDI pitch (e.g. 60.25 = C4 +25 cents). */
  midiFloat: number | null;
  midi: number | null;
  cents: number;
  clarity: number;
  rms: number;
  ch1Rms: number;
  ch2Rms: number;
  now: number;
}

export interface TracePoint {
  beat: number;
  midiFloat: number | null;
  quality: "perfect" | "great" | "good" | "miss" | "free";
}

export function formatMidiNote(midi: number): string {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  const octave = Math.floor(rounded / 12) - 1;
  return `${pitchClassToName(pc)}${octave}`;
}

export function selectChannelBuffer(
  frame: InputFrame,
  channel: VocalChannel,
): { buf: Float32Array; rms: number; ch1Rms: number; ch2Rms: number } {
  const ch1Rms = frame.channelRms?.[0] ?? frame.rms;
  const ch2Rms = frame.channelRms?.[1] ?? 0;
  if (channel === "ch1" && frame.channels?.[0]) {
    return { buf: frame.channels[0], rms: ch1Rms, ch1Rms, ch2Rms };
  }
  if (channel === "ch2" && frame.channels?.[1]) {
    return { buf: frame.channels[1], rms: ch2Rms, ch1Rms, ch2Rms };
  }
  return { buf: frame.buf, rms: frame.rms, ch1Rms, ch2Rms };
}

/**
 * How long ago the pitch in a frame was sung, in ms: the input's lag, half the analysis window (its
 * reading is of the middle of it) and the tracker's smoothing. A tenth of a second is a whole
 * short note at speed, so a voice is judged against where the music was then, not where it is now.
 */
export function pitchAgeMs(frame: Pick<InputFrame, "buf" | "sampleRate">, inputLagMs: number): number {
  return inputLagMs + (frame.buf.length / 2 / frame.sampleRate) * 1000 + TRACKER_LAG_MS;
}
const TRACKER_LAG_MS = 25; // the median and the glide hold the contour back about a frame

/** Detect raw vocal pitch for one audio frame using voice-specific thresholds (ignoring guitar calibration). */
export function detectVocalPitch(
  frame: InputFrame,
  channel: VocalChannel = "auto",
  gate: VocalGate = "normal",
): VocalSample {
  const { buf, rms, ch1Rms, ch2Rms } = selectChannelBuffer(frame, channel);
  const tuning = VOCAL_GATE_TUNING[gate];
  if (rms < tuning.minRms) {
    return { voiced: false, frequency: null, midiFloat: null, midi: null, cents: 0, clarity: 0, rms, ch1Rms, ch2Rms, now: frame.now };
  }
  const analysis = analysePitch(buf, frame.sampleRate);
  const res = choosePitch(analysis, tuning);
  if (res.frequency === null || res.frequency < VOCAL_MIN_HZ || res.frequency > VOCAL_MAX_HZ) {
    return { voiced: false, frequency: null, midiFloat: null, midi: null, cents: 0, clarity: res.clarity, rms, ch1Rms, ch2Rms, now: frame.now };
  }
  const midiFloat = 69 + 12 * Math.log2(res.frequency / 440);
  const midi = Math.round(midiFloat);
  const cents = Math.round((midiFloat - midi) * 100);
  return { voiced: true, frequency: res.frequency, midiFloat, midi, cents, clarity: res.clarity, rms, ch1Rms, ch2Rms, now: frame.now };
}

/**
 * Stateful pitch contour tracker for singing:
 * - Guards against single/two-frame octave glitches from vowel formants or breathy attacks.
 * - Applies a 3-point median + light exponential glide so the live pitch ribbon feels smooth yet instant.
 */
export class VocalPitchTracker {
  private recent: number[] = [];
  private smoothed: number | null = null;
  private lastVoicedAt = 0;
  private octaveCandidateCount = 0;
  private unvoicedStreak = 0;

  reset(): void {
    this.recent = [];
    this.smoothed = null;
    this.lastVoicedAt = 0;
    this.octaveCandidateCount = 0;
    this.unvoicedStreak = 0;
  }

  push(raw: VocalSample): VocalSample {
    if (!raw.voiced || raw.midiFloat === null) {
      this.unvoicedStreak += 1;
      if (this.unvoicedStreak >= 3) {
        this.recent = [];
        this.smoothed = null;
        this.octaveCandidateCount = 0;
      }
      return raw;
    }

    this.unvoicedStreak = 0;
    let candidate = raw.midiFloat;

    // Suppress momentary ±12 semitone formant/octave jumps unless sustained for >= 3 consecutive frames
    if (this.smoothed !== null && raw.now - this.lastVoicedAt < 260) {
      const diff = candidate - this.smoothed;
      const absDiff = Math.abs(diff);
      const isOctaveJump = Math.abs(absDiff - 12) <= 1.2 || Math.abs(absDiff - 24) <= 1.5;
      if (isOctaveJump && raw.clarity < 0.84) {
        this.octaveCandidateCount += 1;
        if (this.octaveCandidateCount < 3) {
          // Fold back to the expected octave while the jump is still unconfirmed
          const octaves = Math.round(diff / 12);
          candidate -= octaves * 12;
        } else {
          this.octaveCandidateCount = 0;
        }
      } else {
        this.octaveCandidateCount = 0;
      }
    } else {
      this.octaveCandidateCount = 0;
    }

    this.lastVoicedAt = raw.now;
    this.recent.push(candidate);
    if (this.recent.length > 3) this.recent.shift();

    // 3-point median removes single-frame consonant spikes
    const sorted = [...this.recent].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];

    if (this.smoothed === null || Math.abs(median - this.smoothed) > 2.2) {
      // Snap cleanly on genuine melodic leaps
      this.smoothed = median;
    } else {
      // Light smoothing preserves vibrato while removing micro-jitter
      this.smoothed = this.smoothed * 0.35 + median * 0.65;
    }

    const midiFloat = this.smoothed;
    const midi = Math.round(midiFloat);
    const cents = Math.round((midiFloat - midi) * 100);
    const frequency = 440 * Math.pow(2, (midiFloat - 69) / 12);
    return { ...raw, voiced: true, frequency, midiFloat, midi, cents };
  }
}
