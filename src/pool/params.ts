// How the pool looks at a given groove. Pure. At rest the harbor is deep, dark and nearly still,
// with algae hovering at the far edge; early playing wakes a distant calling, and only genuine
// locked-in mastery opens the full luminous bioluminescent embrace.
import { resolveStageVisual, type RoomStage } from "./stage";

export const GROOVE_ANCHORS = [0, 0.25, 0.5, 0.75, 1] as const;

export const ANCHORS = {
  drift: [0.008, 0.015, 0.025, 0.038, 0.054], // screen widths per minute: serene at rest, slow hypnotic currents
  vorticity: [0.35, 0.8, 1.6, 2.8, 4.4], // gentle broad curling without busy boiling whirlpools
  vortices: [1, 1.2, 1.7, 2.3, 3.0], // a few wide, unhurried harbor eddies
  orbit: [0.007, 0.014, 0.026, 0.042, 0.062], // slow marine inertia, rad/s
  velocityHalfLife: [2.6, 3.4, 4.4, 5.6, 6.8], // s: smooth, calm wakes
  flowPeriod: [34, 30, 26, 22, 18], // s for each flow phase before it restarts unseen
  saturation: [0.78, 0.86, 0.98, 1.12, 1.26], // deep nocturnal jewel chroma, close to still dark pond
  sepia: [0, 0, 0, 0, 0],
  brightness: [0.22, 0.26, 0.33, 0.43, 0.56], // stays dark and moody through normal play, opens gently on rare peaks
  contrast: [1.56, 1.60, 1.66, 1.72, 1.78], // keeps water voids ink-dark while algae veins breathe
  spread: [0.24, 0.36, 0.52, 0.70, 0.88], // framed gently around the room rather than flooding edge-to-edge
  emission: [0, 0.06, 0.26, 0.62, 1.0], // dark still rest -> understated cruise -> rare earned crescendo
  bloom: [0, 0.04, 0.18, 0.50, 1.0], // soft velvety mist-halo (scaled gently in shader)
  rippleHalfLife: [1.5, 1.8, 2.1, 2.4, 2.8], // 2–3 clean long rolling swells without overlapping chop
  lava: [0, 0, 0.16, 0.38, 0.64], // soft nocturnal sea-mist rising gently from mid-groove onward
  floaters: [2, 5, 10, 16, 22], // sparse drifting leaves
} as const satisfies Record<string, readonly number[]>;

export type PoolParams = { -readonly [K in keyof typeof ANCHORS]: number };

const unit = (n: number) => Math.max(0, Math.min(1, n));
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Smoothstep between the anchor columns: anchors are hit exactly and every row stays monotonic. */
export function at(row: readonly number[], groove: number): number {
  const g = unit(groove) * (row.length - 1);
  const i = Math.min(row.length - 2, Math.floor(g));
  return row[i] + (row[i + 1] - row[i]) * smooth(g - i);
}

export function poolParams(groove: number): PoolParams {
  const out = {} as PoolParams;
  for (const key of Object.keys(ANCHORS) as (keyof PoolParams)[]) out[key] = at(ANCHORS[key], groove);
  return out;
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

/** Glow and dye lean warm gold-lime for major, cool jade-cyan for minor; ±15° around the circle of fifths. Never a rainbow. */
export function tintFor(tonic: number | null, mode: "major" | "minor" | null): [number, number, number] {
  const base = mode === "minor" ? 168 : mode === "major" ? 78 : 110;
  const fifths = tonic === null ? 6 : (tonic * 7) % 12;
  return hsl(base + (fifths / 11 - 0.5) * 30, 0.72, 0.56);
}

const DRIFT_AMBER: readonly [number, number, number] = [0.80, 0.62, 0.20]; // yellowing amber tension
const MISS_UMBER: readonly [number, number, number] = [0.54, 0.31, 0.12]; // ochre-rust / warm umber decay

/** Blends a base algae tint toward yellowing amber ("drift") or muted ochre-umber ("miss") as decay rises. */
export function decayTint(
  base: readonly [number, number, number],
  decay: number,
  tone: "drift" | "miss" = "miss",
): [number, number, number] {
  const d = unit(decay);
  if (d === 0) return [base[0], base[1], base[2]];
  const target = tone === "drift" ? DRIFT_AMBER : MISS_UMBER;
  const mix = d * (tone === "miss" ? 0.82 : 0.68);
  return [
    unit(base[0] + (target[0] - base[0]) * mix),
    unit(base[1] + (target[1] - base[1]) * mix),
    unit(base[2] + (target[2] - base[2]) * mix),
  ];
}

/** Subtle global decay veil on top of groove params: mistakes primarily leave localized dying wounds rather than turning the whole pool brown or killing excitement. */
export function applyDecay(params: PoolParams, decay: number): PoolParams {
  const d = unit(decay);
  if (d === 0) return { ...params };
  return {
    ...params,
    sepia: unit(params.sepia + d * 0.16),
    saturation: params.saturation * (1 - d * 0.07),
    brightness: params.brightness * (1 - d * 0.04),
    emission: params.emission * (1 - d * 0.10),
    bloom: params.bloom * (1 - d * 0.12),
    lava: params.lava * (1 - d * 0.10),
  };
}

/**
 * Modulates fluid motion and contrast harmoniously with the practice room's stage & intensity.
 * Pure, monotonic, and strictly decorative: keeps shadows deep at peak, calms motion on `cleared`,
 * and energizes eddies during `push` or high-intensity climbs.
 */
export function applyStage(params: PoolParams, stage?: RoomStage, intensity = 0): PoolParams {
  if (!stage || stage === "idle") return { ...params };
  const vis = resolveStageVisual(stage, intensity);
  const k = unit(intensity);
  const calm = stage === "cleared" ? 0.72 : stage === "long-fight" ? 0.68 : stage === "settling" ? 0.84 : 1;
  return {
    ...params,
    drift: params.drift * vis.flowSpeed,
    vorticity: params.vorticity * (0.78 + 0.35 * vis.reliefDepth) * calm,
    orbit: params.orbit * vis.flowSpeed,
    contrast: params.contrast + (stage === "push" ? 0.14 : stage === "climbing" ? 0.08 * k : 0),
    brightness: stage === "cleared" ? params.brightness * 1.04 : params.brightness * (1 - 0.04 * k),
    bloom: stage === "cleared" ? params.bloom * 0.78 : params.bloom,
    lava: stage === "push" ? Math.min(0.82, params.lava * 1.2 + 0.1) : params.lava * calm,
  };
}
