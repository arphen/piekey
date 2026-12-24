// Where each screen lies in the lagoon, and the photographs it is made of. Shared by both waters.
import type { WaterScene } from "./drive";
import swirlUrl from "../../assets/pond-swirl.webp";
import abyssUrl from "../../assets/pond-abyss.webp";
import currentUrl from "../../assets/pond-current.webp";
import bloomUrl from "../../assets/pond-bloom.webp";
import neonUrl from "../../assets/pond-neon.webp";
import marbleUrl from "../../assets/pond-marble.webp";
import bandsUrl from "../../assets/pond-bands.webp";

// Seven distinct 960x1280 pond photographs tiled across an isometric hex lattice (Eisenstein 7-coloring).
export const POND_URLS = [
  swirlUrl,
  abyssUrl,
  currentUrl,
  bloomUrl,
  neonUrl,
  marbleUrl,
  bandsUrl,
] as const;

export interface SceneConfig {
  panX: number; // horizontal station along the continuous 7-photo hex-tiled lagoon
  heroTex: number; // index into POND_URLS prioritized first when starting on this scene
  abyssRgb: [number, number, number]; // deep dark-blue water base
  glowRgb: [number, number, number]; // primary bioluminescent chlorophyll hue
  flareRgb: [number, number, number]; // interaction surge hue
  calmCenter: number; // how much to soften the center for text/score legibility
  vortex: number; // slow eddy around the centre (strongest behind Home's circle-of-fifths tree)
}

export const SCENES: Record<WaterScene, SceneConfig> = {
  home: {
    panX: 0.0,
    heroTex: 0,
    abyssRgb: [0.008, 0.025, 0.058], // nocturnal harbor deep navy
    glowRgb: [0.14, 0.84, 0.56],
    flareRgb: [0.16, 0.88, 0.78],
    calmCenter: 0.14,
    vortex: 1.0,
  },
  library: {
    panX: 1.05,
    heroTex: 1,
    abyssRgb: [0.008, 0.024, 0.062], // abyssal Prussian dark blue
    glowRgb: [0.10, 0.80, 0.64], // bioluminescent cyan-emerald
    flareRgb: [0.18, 0.90, 0.86], // cool electric aqua surge
    calmCenter: 0.46,
    vortex: 0.28,
  },
  song: {
    panX: 1.65,
    heroTex: 2,
    abyssRgb: [0.007, 0.021, 0.054],
    glowRgb: [0.12, 0.78, 0.60],
    flareRgb: [0.18, 0.88, 0.76],
    calmCenter: 0.62,
    vortex: 0.16,
  },
  progress: {
    panX: 2.45,
    heroTex: 3,
    abyssRgb: [0.009, 0.022, 0.060], // deep abyssal indigo-blue
    glowRgb: [0.14, 0.82, 0.54], // deep emerald-jade
    flareRgb: [0.18, 0.88, 0.78], // cool cyan-jade surge
    calmCenter: 0.44,
    vortex: 0.25,
  },
  practice: {
    panX: 3.30,
    heroTex: 4,
    abyssRgb: [0.007, 0.024, 0.064], // deep nocturnal harbor sapphire
    glowRgb: [0.14, 0.84, 0.56], // luminous chlorophyll-emerald
    flareRgb: [0.18, 0.90, 0.78], // cool bioluminescent jade-aqua
    calmCenter: 0.48,
    vortex: 0.24,
  },
  free: {
    panX: 4.15,
    heroTex: 5,
    abyssRgb: [0.007, 0.025, 0.068], // deep midnight pelagic blue
    glowRgb: [0.10, 0.84, 0.72], // deep bioluminescent cyan-jade
    flareRgb: [0.20, 0.92, 0.88], // cool aqua surge
    calmCenter: 0.40,
    vortex: 0.34,
  },
  looper: {
    panX: 4.55,
    heroTex: 2,
    abyssRgb: [0.006, 0.023, 0.062], // deep studio harbor navy
    glowRgb: [0.14, 0.86, 0.66], // resonant emerald-jade bloom
    flareRgb: [0.24, 0.92, 0.78], // warm turquoise pulse
    calmCenter: 0.42,
    vortex: 0.36,
  },
  studio: {
    panX: 4.75,
    heroTex: 1,
    abyssRgb: [0.007, 0.021, 0.058], // deep midnight recording room navy
    glowRgb: [0.14, 0.80, 0.64], // quiet teal-emerald studio glow
    flareRgb: [0.26, 0.88, 0.76], // clear aqua highlight
    calmCenter: 0.46,
    vortex: 0.26,
  },
  sing: {
    panX: 4.85,
    heroTex: 2,
    abyssRgb: [0.009, 0.020, 0.055], // deep vocal stage twilight indigo
    glowRgb: [0.82, 0.66, 0.28], // warm golden stage spotlight
    flareRgb: [0.26, 0.86, 0.66], // emerald-gold lock aura
    calmCenter: 0.48,
    vortex: 0.30,
  },
  tuner: {
    panX: 4.95,
    heroTex: 6,
    abyssRgb: [0.007, 0.023, 0.068], // deep oceanic cobalt-navy
    glowRgb: [0.12, 0.86, 0.62], // glowing emerald-mint lock hue
    flareRgb: [0.22, 0.92, 0.74], // cool seafoam-emerald lock
    calmCenter: 0.36,
    vortex: 0.46,
  },
  metronome: {
    panX: 5.75,
    heroTex: 3,
    abyssRgb: [0.008, 0.022, 0.064], // deep abyssal indigo-navy
    glowRgb: [0.12, 0.82, 0.64], // bioluminescent seafoam-emerald
    flareRgb: [0.18, 0.90, 0.82], // cool nocturnal cyan-jade swell
    calmCenter: 0.36,
    vortex: 0.38,
  },
};

export function loadImg(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function readStillMode(): boolean {
  try { return localStorage.getItem("guitar-room-render") === "still"; }
  catch { return false; }
}
