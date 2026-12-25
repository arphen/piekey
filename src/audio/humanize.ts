import type { GuitarTone } from "./tone";

// Pure, deterministic musical expression helpers.
// Important invariant: these shape velocity, timbre, round-robin micro-detune, and guitar strum
// roll — they NEVER add timing jitter to the beat clock or scoring targets.

// Both seven long, so they never settle into step with the two takes of a drum: with eight, one take was
// always sharp and louder and the other always flat and softer.
const DETUNE_PATTERN = [0, -1.6, 1.4, -0.9, 1.9, -1.3, 0.7] as const;
const VEL_NUDGE = [0.0, -0.025, 0.02, -0.015, 0.03, -0.02, 0.01] as const;

/** Deterministic micro-detune in cents so repeated notes never phase-lock like a machine gun. */
export function roundRobinDetune(hitIndex: number, scale = 1): number {
  const idx = ((hitIndex % DETUNE_PATTERN.length) + DETUNE_PATTERN.length) % DETUNE_PATTERN.length;
  return DETUNE_PATTERN[idx] * scale;
}

/** Natural metric contour inside a bar (gentle downbeat anchor, breathing off-beats). */
export function beatAccent(beatInBar: number, barBeats = 4): number {
  const b = ((beatInBar % Math.max(1, barBeats)) + Math.max(1, barBeats)) % Math.max(1, barBeats);
  if (b < 0.08 || Math.abs(b - barBeats) < 0.08) return 1.05; // beat 1
  if (barBeats >= 4 && Math.abs(b - 2) < 0.08) return 0.98; // beat 3 in 4/4
  if (Math.abs(b - Math.round(b)) < 0.08) return 0.94; // other on-beats
  if (Math.abs(b * 2 - Math.round(b * 2)) < 0.08) return 0.89; // 8th off-beats
  return 0.85; // 16th / triplet subdivisions
}

/** Musical velocity scaling for melodic single-note phrasing (bounded to keep audibility steady). */
export function melodyVelocity(
  baseVol: number,
  beatInBar: number,
  barBeats: number,
  durBeats: number,
  hitIndex: number,
): number {
  const metric = beatAccent(beatInBar, barBeats);
  // Longer notes (half/dotted quarter) sing slightly fuller; very fast 16ths stay crisp & nimble
  const durFactor = durBeats >= 1.5 ? 1.04 : durBeats <= 0.35 ? 0.94 : 1.0;
  const nudge = VEL_NUDGE[((hitIndex % VEL_NUDGE.length) + VEL_NUDGE.length) % VEL_NUDGE.length];
  return Math.max(0.18, Math.min(1.12, baseVol * (metric * durFactor + nudge)));
}

export interface StrumNote {
  readonly midi: number;
  /** Offset in seconds from the chord onset (accelerating natural wrist arc). */
  readonly offsetS: number;
  /** Per-string velocity multiplier (warm bass anchor, balanced inner voices, clear melody top). */
  readonly velocity: number;
  /** Subtle stereo string spread (-0.22..+0.22). */
  readonly pan: number;
}

/**
 * Shape a guitar chord strum with natural wrist acceleration, alternating down/up stroke
 * weighting, and subtle stereo string imaging.
 */
export function strumChord(
  midis: readonly number[],
  opts?: {
    direction?: "down" | "up";
    /** Total wrist sweep duration across all strings (seconds, default ~0.042–0.075 s). */
    spanS?: number;
    /** Base velocity (0..1). */
    baseVel?: number;
    /** Stereo pan spread across strings (default 0.16). */
    panSpread?: number;
  },
): StrumNote[] {
  const sorted = [...midis].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return [];
  const dir = opts?.direction ?? "down";
  const ordered = dir === "up" ? [...sorted].reverse() : sorted;
  const defaultSpan = Math.min(0.082, Math.max(0.022, (n - 1) * (dir === "up" ? 0.015 : 0.021)));
  const spanS = opts?.spanS ?? defaultSpan;
  const baseVel = opts?.baseVel ?? 0.6;
  const spread = opts?.panSpread ?? 0.16;
  const mid = (n - 1) / 2;

  return ordered.map((midi, i) => {
    const u = n > 1 ? i / (n - 1) : 0;
    // Accelerating wrist arc (slightly wider across initial bass strings, tighter across trebles)
    const offsetS = spanS * Math.pow(u, 0.84);
    // Bass string anchors firmly, inner strings blend smoothly, top voice rings clearly
    const voiceWeight = n <= 2 ? 1 : i === 0 ? 1.04 : i === n - 1 ? 1.02 : 0.91;
    const dirWeight = dir === "up" ? 0.88 : 1.0;
    const pitchIdx = dir === "up" ? n - 1 - i : i;
    const pan = n > 1 ? ((pitchIdx - mid) / Math.max(1, mid)) * spread : 0;
    return {
      midi,
      offsetS,
      velocity: baseVel * voiceWeight * dirWeight,
      pan,
    };
  });
}

/**
 * Dynamic low-pass cutoff (Hz) modeling pick/finger velocity brightness, guitar tone character,
 * and string/fret neck position (higher frets on lower wound strings sound rounder and warmer).
 */
export function guitarFilterHz(
  midi: number,
  velocity: number,
  tone: GuitarTone,
  pos?: { string?: number; fret?: number },
): { filterHz: number; filterQ: number } {
  const v = Math.max(0.15, Math.min(1.15, velocity));
  // Fret warmth: higher up the neck (> fret 5) and thicker wound strings (strings 4..6) roll off
  // high overtones naturally — the acoustic timbre shift captured by string-aware representations.
  const fret = pos?.fret !== undefined && pos.fret > 0 ? Math.min(17, pos.fret) : 0;
  const str = pos?.string !== undefined && pos.string >= 1 && pos.string <= 6 ? pos.string : 0;
  const woundBias = str >= 4 ? (str - 3) * 0.06 : 0; // strings 4, 5, 6
  const fretWarmth = fret > 0 ? Math.min(0.28, (fret / 15) * (0.14 + woundBias)) : 0;
  const reg = Math.max(0, Math.min(1, (midi - 40) / 40));

  if (tone === "jazz") {
    // Warm hollow-body archtop neck humbucker: silky roll-off around 1.8–2.9 kHz with subtle body Q
    const base = 1750 + v * 1050 + reg * 320;
    return { filterHz: Math.round(base * (1 - fretWarmth * 0.65)), filterQ: 0.92 };
  }
  if (tone === "nylon") {
    // Classical nylon: smooth warm top around 3.2–6.2 kHz
    const base = 3100 + v * 2800 + reg * 650;
    return { filterHz: Math.round(base * (1 - fretWarmth * 0.8)), filterQ: 0.68 };
  }
  // Steel acoustic & synth: crisp shimmer when played firmly, mellow warmth when played softly
  const base = 4200 + v * 5200 + reg * 900;
  return { filterHz: Math.round(base * (1 - fretWarmth)), filterQ: 0.65 };
}
