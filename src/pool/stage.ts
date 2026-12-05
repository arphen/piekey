// Perceptual OKLCH color trajectories, data-driven stage profiles, and one-way visual contract
// shared by PracticeAtmosphere, AbyssalWater, PoolBus, and PoolHost.
//
// Strictly decorative: rooms publish stage, intensity, and moments one way; nothing here is ever
// read back into practice logic, scoring, tempo, or scheduling.

export type RoomStage =
  | "idle"       // ready / resting / between exercises
  | "settling"   // orientation passes (first ~3 passes) or returning from pause
  | "climbing"   // active work, building tempo or fluency toward the player's edge
  | "struggling" // stepping down, breaking down a weak bar, or recovering from misses
  | "cleared"    // day's target reached — calm oceanic exhale, clock still running
  | "push"       // 30 s push above stable tempo — electric high-contrast surge
  | "long-fight";// sustained plateau — cool twilight breath

export type RoomMomentKind =
  | "clean-pass"
  | "new-best"
  | "cleared"
  | "push-start"
  | "push-return";

export interface RoomMoment {
  kind: RoomMomentKind;
  serial: number;
  strength?: number;
}

export const ROOM_STAGES: readonly RoomStage[] = [
  "idle",
  "settling",
  "climbing",
  "struggling",
  "cleared",
  "push",
  "long-fight",
] as const;

export interface Oklch {
  l: number; // perceptual lightness 0..1
  c: number; // chroma 0..0.37
  h: number; // hue degrees 0..360
}

export type Rgb3 = [number, number, number];

export interface StageLook {
  /** Deep abyssal water shadow anchor — stays ink-dark at all intensities so contrast grows at peak. */
  abyss: Oklch;
  /** Primary bioluminescent algae vein color at low vs high intensity. */
  veinLow: Oklch;
  veinHigh: Oklch;
  /** Specular ridge / highlight target at low vs high intensity (e.g. white-hot green or warm gold). */
  crestLow: Oklch;
  crestHigh: Oklch;
  /** Downbeat hue excursion (e.g. electric cyan-blue) strictly along raised ridges/veins. */
  accentDownbeat: Oklch;
  /** Off-beat / flow hue excursion (e.g. chartreuse-gold). */
  accentOffbeat: Oklch;
  /** Fluid motion speed multiplier (contour phase, ambient curl, tangent vein crawl). */
  flowSpeedLow: number;
  flowSpeedHigh: number;
  /** 3D relief parallax & recursive micro-octave multiplier. */
  reliefLow: number;
  reliefHigh: number;
  /** Spatial hue spread across the lagoon surface along flow & elevation bands (0..1). */
  hueSpread: number;
  /** Subtle center-calm bias (-0.15 opens center slightly, +0.15 calms center further). */
  calmBias: number;
}

/**
 * Data-driven perceptual stage profiles.
 * Keeps the neon poison-green identity while preventing peak intensity from collapsing into flat
 * glowing green: shadows stay deep navy/abyss, crests climb toward crisp white-hot green, beat
 * accents throw brief cyan/electric-blue and chartreuse-gold glints along liquid ridges, and
 * `cleared` cools toward serene teal with a warm champagne-gold highlight.
 */
export const STAGE_LOOKS: Record<RoomStage, StageLook> = {
  idle: {
    abyss: { l: 0.145, c: 0.042, h: 256 },
    veinLow: { l: 0.56, c: 0.135, h: 156 },
    veinHigh: { l: 0.68, c: 0.165, h: 148 },
    crestLow: { l: 0.68, c: 0.13, h: 162 },
    crestHigh: { l: 0.80, c: 0.125, h: 144 },
    accentDownbeat: { l: 0.72, c: 0.14, h: 205 },
    accentOffbeat: { l: 0.74, c: 0.14, h: 132 },
    flowSpeedLow: 0.85,
    flowSpeedHigh: 1.05,
    reliefLow: 0.85,
    reliefHigh: 1.05,
    hueSpread: 0.25,
    calmBias: 0.04,
  },
  settling: {
    abyss: { l: 0.14, c: 0.04, h: 252 },
    veinLow: { l: 0.52, c: 0.11, h: 168 },
    veinHigh: { l: 0.63, c: 0.145, h: 156 },
    crestLow: { l: 0.64, c: 0.105, h: 174 },
    crestHigh: { l: 0.76, c: 0.115, h: 154 },
    accentDownbeat: { l: 0.68, c: 0.12, h: 202 },
    accentOffbeat: { l: 0.70, c: 0.11, h: 144 },
    flowSpeedLow: 0.72,
    flowSpeedHigh: 0.96,
    reliefLow: 0.76,
    reliefHigh: 0.98,
    hueSpread: 0.30,
    calmBias: 0.08,
  },
  climbing: {
    abyss: { l: 0.132, c: 0.046, h: 260 }, // deeper shadow floor so rising intensity builds real contrast
    veinLow: { l: 0.58, c: 0.145, h: 154 },
    veinHigh: { l: 0.75, c: 0.205, h: 140 }, // vivid neon poison-green veins
    crestLow: { l: 0.72, c: 0.14, h: 150 },
    crestHigh: { l: 0.92, c: 0.105, h: 136 }, // white-hot green liquid crests, never flat mud
    accentDownbeat: { l: 0.79, c: 0.165, h: 218 }, // electric cyan-blue beat accent
    accentOffbeat: { l: 0.84, c: 0.165, h: 112 }, // chartreuse-toward-gold off-beat glint
    flowSpeedLow: 1.0,
    flowSpeedHigh: 1.85,
    reliefLow: 1.0,
    reliefHigh: 1.44,
    hueSpread: 0.68,
    calmBias: -0.06,
  },
  struggling: {
    abyss: { l: 0.138, c: 0.036, h: 248 },
    veinLow: { l: 0.46, c: 0.085, h: 162 },
    veinHigh: { l: 0.56, c: 0.11, h: 152 },
    crestLow: { l: 0.58, c: 0.08, h: 166 },
    crestHigh: { l: 0.68, c: 0.095, h: 142 },
    accentDownbeat: { l: 0.64, c: 0.09, h: 196 },
    accentOffbeat: { l: 0.66, c: 0.10, h: 102 }, // muted warm kelp-amber
    flowSpeedLow: 0.64,
    flowSpeedHigh: 0.86,
    reliefLow: 0.68,
    reliefHigh: 0.92,
    hueSpread: 0.28,
    calmBias: 0.10,
  },
  cleared: {
    abyss: { l: 0.15, c: 0.044, h: 238 }, // open deep sea-teal abyss
    veinLow: { l: 0.60, c: 0.125, h: 188 }, // serene oceanic teal
    veinHigh: { l: 0.70, c: 0.145, h: 182 },
    crestLow: { l: 0.80, c: 0.095, h: 92 }, // warm champagne-gold highlight on liquid crests
    crestHigh: { l: 0.88, c: 0.105, h: 84 },
    accentDownbeat: { l: 0.78, c: 0.12, h: 198 }, // crystalline aqua swell
    accentOffbeat: { l: 0.85, c: 0.11, h: 86 }, // warm sun-on-water highlight
    flowSpeedLow: 0.62,
    flowSpeedHigh: 0.80,
    reliefLow: 0.74,
    reliefHigh: 0.94,
    hueSpread: 0.48,
    calmBias: 0.06,
  },
  push: {
    abyss: { l: 0.122, c: 0.052, h: 266 }, // darkest indigo-abyss for razor-sharp neon contrast
    veinLow: { l: 0.70, c: 0.21, h: 142 },
    veinHigh: { l: 0.80, c: 0.23, h: 134 }, // high-voltage neon chartreuse-green
    crestLow: { l: 0.88, c: 0.12, h: 136 },
    crestHigh: { l: 0.95, c: 0.095, h: 148 }, // incandescent white-hot green-cyan crest
    accentDownbeat: { l: 0.82, c: 0.185, h: 222 }, // electric blue-cyan beat strike
    accentOffbeat: { l: 0.87, c: 0.175, h: 106 }, // gold-chartreuse flash
    flowSpeedLow: 1.55,
    flowSpeedHigh: 2.15,
    reliefLow: 1.28,
    reliefHigh: 1.58,
    hueSpread: 0.85,
    calmBias: -0.10,
  },
  "long-fight": {
    abyss: { l: 0.142, c: 0.036, h: 244 },
    veinLow: { l: 0.48, c: 0.075, h: 192 },
    veinHigh: { l: 0.56, c: 0.09, h: 184 },
    crestLow: { l: 0.62, c: 0.065, h: 198 },
    crestHigh: { l: 0.70, c: 0.075, h: 176 },
    accentDownbeat: { l: 0.64, c: 0.08, h: 212 },
    accentOffbeat: { l: 0.68, c: 0.075, h: 120 },
    flowSpeedLow: 0.54,
    flowSpeedHigh: 0.70,
    reliefLow: 0.62,
    reliefHigh: 0.78,
    hueSpread: 0.24,
    calmBias: 0.12,
  },
};

const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);

/** Shortest-arc interpolation in perceptual OKLCH space. */
export function lerpOklch(a: Oklch, b: Oklch, t: number): Oklch {
  const k = clamp01(t);
  let dh = ((b.h - a.h + 540) % 360) - 180;
  if (dh < -180) dh += 360;
  return {
    l: a.l + (b.l - a.l) * k,
    c: a.c + (b.c - a.c) * k,
    h: (a.h + dh * k + 360) % 360,
  };
}

function linearToSrgb(x: number): number {
  const c = clamp01(x);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/**
 * Björn Ottosson's exact OKLCH -> Oklab -> linear sRGB -> sRGB conversion.
 * Clamps cleanly into sRGB gamut without hue inversion.
 */
export function oklchToSrgb(color: Oklch): Rgb3 {
  const hRad = (color.h * Math.PI) / 180;
  const a = color.c * Math.cos(hRad);
  const b = color.c * Math.sin(hRad);
  const l_ = color.l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = color.l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = color.l - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const rLin = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return [linearToSrgb(rLin), linearToSrgb(gLin), linearToSrgb(bLin)];
}

export interface ResolvedStageVisual {
  abyssLch: Oklch;
  veinLch: Oklch;
  crestLch: Oklch;
  accentLch: Oklch;
  abyssRgb: Rgb3;
  veinRgb: Rgb3;
  crestRgb: Rgb3;
  accentRgb: Rgb3;
  flowSpeed: number;
  reliefDepth: number;
  hueSpread: number;
  calmBias: number;
}

/**
 * Evaluates a stage + intensity (0..1) + downbeat bias (0..1) into smooth perceptual OKLCH
 * colors and motion scalars. Safe to call per frame on CPU (~microseconds) for zero extra per-pixel
 * OKLCH math in WebGL1.
 */
export function resolveStageVisual(stage: RoomStage, intensity: number, downbeatBias = 0.5): ResolvedStageVisual {
  const look = STAGE_LOOKS[stage] ?? STAGE_LOOKS.idle;
  const k = clamp01(intensity);
  const smoothK = k * k * (3 - 2 * k);
  const veinLch = lerpOklch(look.veinLow, look.veinHigh, smoothK);
  const crestLch = lerpOklch(look.crestLow, look.crestHigh, smoothK);
  const accentLch = lerpOklch(look.accentOffbeat, look.accentDownbeat, clamp01(downbeatBias));
  return {
    abyssLch: look.abyss,
    veinLch,
    crestLch,
    accentLch,
    abyssRgb: oklchToSrgb(look.abyss),
    veinRgb: oklchToSrgb(veinLch),
    crestRgb: oklchToSrgb(crestLch),
    accentRgb: oklchToSrgb(accentLch),
    flowSpeed: look.flowSpeedLow + (look.flowSpeedHigh - look.flowSpeedLow) * smoothK,
    reliefDepth: look.reliefLow + (look.reliefHigh - look.reliefLow) * smoothK,
    hueSpread: look.hueSpread,
    calmBias: look.calmBias,
  };
}

/** Moment gesture parameters for the liquid surface medium (zero text/confetti). */
export interface MomentSpec {
  hueLch: Oklch;
  speed: number;    // radial expansion speed in aspect units / s
  duration: number; // seconds before fading out
  strength: number;
}

export const MOMENT_SPECS: Record<RoomMomentKind, MomentSpec> = {
  "clean-pass": { hueLch: { l: 0.84, c: 0.16, h: 146 }, speed: 0.62, duration: 2.6, strength: 0.68 },
  "new-best": { hueLch: { l: 0.93, c: 0.13, h: 138 }, speed: 0.78, duration: 3.4, strength: 1.0 },
  cleared: { hueLch: { l: 0.84, c: 0.11, h: 186 }, speed: 0.48, duration: 4.2, strength: 0.92 },
  "push-start": { hueLch: { l: 0.86, c: 0.19, h: 214 }, speed: 0.92, duration: 2.8, strength: 1.0 },
  "push-return": { hueLch: { l: 0.82, c: 0.10, h: 178 }, speed: 0.52, duration: 3.0, strength: 0.78 },
};

/**
 * Device-local switch for the OKLCH stage/intensity visual layer (`guitar-room-stage-fx`).
 * Defaults to enabled; toggling it lets the owner A/B compare against legacy water live.
 */
export const STAGE_FX_KEY = "guitar-room-stage-fx";
export const STAGE_FX_EVENT = "guitar-room-stage-fx-change";

export function readStageFxEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STAGE_FX_KEY);
    return raw === null ? true : raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export function setStageFxEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STAGE_FX_KEY, enabled ? "1" : "0");
  } catch {
    // device-local preference only
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(STAGE_FX_EVENT, { detail: enabled }));
  }
}

/**
 * Maps a session's current tempo, personal best, and flow into a 0..1 intensity signal
 * ("closeness to the player's edge + groove"). Pure helper for SongCoach and tests.
 */
export function computeRoomIntensity(opts: {
  bpm: number;
  bestBpm?: number | null;
  targetBpm?: number | null;
  flow?: number;
  stage?: RoomStage;
}): number {
  const ref = Math.max(40, opts.bestBpm && opts.bestBpm > 0 ? opts.bestBpm : opts.targetBpm && opts.targetBpm > 0 ? opts.targetBpm : 100);
  // 0.65x reference = calm baseline (0), 1.05x reference = full edge (1)
  const tempoRatio = clamp01((opts.bpm / ref - 0.65) / 0.40);
  const groove = opts.flow === undefined ? 0.5 : clamp01(opts.flow);
  const base = clamp01(tempoRatio * 0.62 + groove * 0.38);
  if (opts.stage === "push") return clamp01(Math.max(0.82, base + 0.18));
  if (opts.stage === "cleared") return clamp01(base * 0.65 + 0.15);
  if (opts.stage === "settling") return clamp01(base * 0.45);
  if (opts.stage === "struggling" || opts.stage === "long-fight") return clamp01(base * 0.55);
  return base;
}
