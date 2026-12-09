import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  lerpOklch,
  MOMENT_SPECS,
  oklchToSrgb,
  readStageFxEnabled,
  resolveStageVisual,
  STAGE_FX_EVENT,
  STAGE_FX_KEY,
  STAGE_LOOKS,
  type Oklch,
  type RoomMoment,
  type RoomStage,
} from "../pool/stage";
import swirlUrl from "../assets/pond-swirl.webp";
import abyssUrl from "../assets/pond-abyss.webp";
import currentUrl from "../assets/pond-current.webp";
import bloomUrl from "../assets/pond-bloom.webp";
import neonUrl from "../assets/pond-neon.webp";
import marbleUrl from "../assets/pond-marble.webp";
import bandsUrl from "../assets/pond-bands.webp";

// Seven distinct 960x1280 pond photographs tiled across an isometric hex lattice (Eisenstein 7-coloring).
const POND_URLS = [
  swirlUrl,
  abyssUrl,
  currentUrl,
  bloomUrl,
  neonUrl,
  marbleUrl,
  bandsUrl,
] as const;

export type WaterScene =
  | "home"
  | "library"
  | "song"
  | "progress"
  | "practice"
  | "free"
  | "looper"
  | "studio"
  | "sing"
  | "tuner"
  | "metronome";

/** Decorative playing state published by PracticeAtmosphere so AbyssalWater arouses smoothly with playing. */
export interface WaterDrive {
  playing: boolean;
  level: number;
  heardAt: number;
  flow?: number;
  hitSerial: number;
  onsetSerial?: number;
  noteX: number;
  noteY: number;
  noteHue: number;
  noteAt: number;
  beatSerial: number;
  beatIndex: number;
  beatActive: boolean;
  beatCounting: boolean;
  decay?: number;
  missSerial?: number;
  stage?: RoomStage;
  intensity?: number; // 0..1 closeness to the player's edge + groove
  moment?: RoomMoment | null;
}

const waterDrives: { current: WaterDrive }[] = [];
let labDriveOverride: { current: WaterDrive } | null = null;
const waterDriveWakers = new Set<() => void>();
const liveListeners = new Set<() => void>();
const notifyLive = () => { liveListeners.forEach((fn) => fn()); };
let poolPaceOverride: number | null = null;

/** Dev scrubber hook (.harness/gl.html): overrides the active WaterDrive without playing a guitar. */
export function setWaterLabOverride(drive: { current: WaterDrive } | null): void {
  labDriveOverride = drive;
  waterDriveWakers.forEach((fn) => fn());
}

/** Lets PoolHost share its paced crescendo curve with AbyssalWater so the foreground water and mist veil breathe together. */
export function publishPoolPace(pace: number | null): void {
  poolPaceOverride = pace;
}

/** Kept for PoolHost lifecycle hooks (AbyssalWater remains the primary unbroken foreground surface). */
export function setLivingPoolActive(_active: boolean): void {
  if (!_active) poolPaceOverride = null;
}

function readStillMode(): boolean {
  try { return localStorage.getItem("guitar-room-render") === "still"; }
  catch { return false; }
}

/** Registers the active decorative driver (last mounted wins; nested tools cleanly push/pop). */
export function publishWaterDrive(drive: { current: WaterDrive }): () => void {
  waterDrives.push(drive);
  waterDriveWakers.forEach((fn) => fn());
  return () => {
    const i = waterDrives.lastIndexOf(drive);
    if (i >= 0) waterDrives.splice(i, 1);
    waterDriveWakers.forEach((fn) => fn());
  };
}

/** Wakes AbyssalWater when new decorative playing input, hits, or beats arrive. */
export function wakeWaterDrive(): void {
  waterDriveWakers.forEach((fn) => fn());
}

/** True while AbyssalWater's live WebGL canvas is mounted, so rooms avoid running a duplicate WebGL water pass. */
export function hasLiveAbyssalWater(): boolean {
  return waterDriveWakers.size > 0;
}

const subscribeLive = (listener: () => void) => {
  liveListeners.add(listener);
  return () => { liveListeners.delete(listener); };
};

/** Reactive subscription to whether AbyssalWater's shared WebGL canvas is live. */
export function useLiveAbyssalWater(): boolean {
  return useSyncExternalStore(subscribeLive, hasLiveAbyssalWater, hasLiveAbyssalWater);
}

const activeWaterDrive = (): WaterDrive | null =>
  labDriveOverride?.current ?? (waterDrives.length ? waterDrives[waterDrives.length - 1].current : null);

interface SceneConfig {
  panX: number; // horizontal station along the continuous 7-photo hex-tiled lagoon
  heroTex: number; // index into POND_URLS prioritized first when starting on this scene
  abyssRgb: [number, number, number]; // deep dark-blue water base
  glowRgb: [number, number, number]; // primary bioluminescent chlorophyll hue
  flareRgb: [number, number, number]; // interaction surge hue
  calmCenter: number; // how much to soften the center for text/score legibility
  vortex: number; // centered spiral vortex pull (strongest behind Home's circle-of-fifths tree)
}

const SCENES: Record<WaterScene, SceneConfig> = {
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

const VERTEX = `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }
`;

// Living 3D photographic algae surface over an abyssal harbor lagoon.
// Couples musical excitement directly to how the 7 real pond photographs themselves breathe and unfold:
//   1. Counter-breathing isometric hex lattice with dynamic contour-modulated height emergence
//   2. Photo-derived algae gradient & self-driven tangent vein flow (filaments crawl along their own curves)
//   3. Steep 3D relief parallax & grazing normal lighting (beats rock the virtual light and relief depth)
//   4. Recursive 2.28x micro-octave detail unfolding strictly inside bright algae mats during deep groove
//   5. Breathing topographic isoline shimmer & cool aquatic micro-ridge dispersion (zero overlapping wave bands)
const FRAGMENT = `
precision highp float;
uniform vec2 resolution;
uniform float time;
uniform float flowPhase;
uniform float contourPhase;
uniform float panX;
uniform float panVel;
uniform float scrollY;
uniform float scrollVel;
uniform float hasTex;
uniform vec3 abyssColor;
uniform vec3 glowColor;
uniform vec3 flareColor;
uniform float calmCenter;
uniform float vortex;
uniform float surge;
uniform vec2 wake0;
uniform vec2 wake1;
uniform vec2 wake2;
uniform vec2 wake3;
uniform vec4 wakeSpin;
uniform vec4 wakeEnergy;
uniform vec2 burstPos;
uniform float burstAge;
uniform float burstPower;
uniform float playEnergy;
uniform float bloom;
uniform float zone;
uniform float decay;
uniform float miss;
uniform float sway;
uniform float downbeat;
uniform vec2 notePos;
uniform float noteWarmth;
uniform float noteHue;
uniform vec4 swells[3]; // xy origin, z age (s), w strength: local harmonic relief blooms
uniform vec4 wounds[4]; // xy pos, z radius, w severity: localized 2D-flattened stillness pockets
uniform vec4 healWave; // xy pos, z age (s), w strength: 3D relief restoration wave
uniform float hasWakes;
uniform float hasSwells;
uniform float hasWounds;
uniform float stageMix;        // 0 = legacy look, 1 = OKLCH stage/intensity look
uniform float stageIntensity;  // 0..1 player edge + groove
uniform float stageRelief;     // 3D relief parallax & micro-octave depth multiplier
uniform float stageHueSpread;  // spatial hue gradient across the flow surface
uniform vec3 stageAbyss;       // OKLCH-resolved deep shadow water anchor
uniform vec3 stageVein;        // OKLCH-resolved primary algae vein hue
uniform vec3 stageCrest;       // OKLCH-resolved peak specular crest (e.g. white-hot green or warm gold)
uniform vec3 stageAccent;      // OKLCH-resolved beat-accent excursion (cyan/blue or chartreuse/gold)
uniform vec4 momentWave;       // x age (s), y strength, z speed, w duration
uniform vec3 momentColor;      // OKLCH-resolved liquid gesture tint
uniform sampler2D tex0;
uniform sampler2D tex1;
uniform sampler2D tex2;
uniform sampler2D tex3;
uniform sampler2D tex4;
uniform sampler2D tex5;
uniform sampler2D tex6;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.03 + vec2(3.7, 2.3);
    a *= 0.5;
  }
  return v;
}

vec2 spiralEddy(vec2 p, vec2 c, float radius, float spin) {
  vec2 d = p - c;
  float r2 = dot(d, d);
  float w = exp(-r2 / (radius * radius));
  float a = spin * w;
  float cs = cos(a);
  float sn = sin(a);
  return vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs) - d;
}

float algaeHeight(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return luma + 0.92 * max(0.0, c.g - max(c.r * 0.90, c.b * 0.95));
}

vec3 sampleTexById(int id, vec2 uv) {
  if (id == 0) return texture2D(tex0, uv).rgb;
  if (id == 1) return texture2D(tex1, uv).rgb;
  if (id == 2) return texture2D(tex2, uv).rgb;
  if (id == 3) return texture2D(tex3, uv).rgb;
  if (id == 4) return texture2D(tex4, uv).rgb;
  if (id == 5) return texture2D(tex5, uv).rgb;
  return texture2D(tex6, uv).rgb;
}

// Samples one isometric patch of an equilateral hex lattice with subtle counter-breathing micro-rotation.
// Every active vertex has length(d) <= 1.0, so UV stays strictly inside [0.08, 0.92] with exact 1:1
// square photo pixels (960x1280 portrait -> 0.42 : 0.315 = 4:3) — zero edges, mirroring, or stretch.
vec3 sampleCell(vec2 P, vec2 v, float depth, float t) {
  vec2 center = vec2(v.x + 0.5 * v.y, 0.8660254 * v.y);
  vec2 d = P - center;
  vec2 h = hash22(v + vec2(17.3, 31.7));
  float spinDir = h.y > 0.5 ? 1.0 : -1.0;
  float cellPhase = h.x * 6.2831853 + h.y * 3.1415926;
  float ang = h.x * 6.2831853 + spinDir * sin(t * 0.065 + cellPhase) * (0.012 + 0.036 * depth);
  float cs = cos(ang);
  float sn = sin(ang);
  vec2 dr = vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs);
  vec2 uv = clamp(vec2(0.5, 0.5 + (h.y - 0.5) * 0.20) + dr * vec2(0.42, 0.315), vec2(0.01), vec2(0.99));
  // Eisenstein 7-coloring: every triangle blends 3 distinct photographs; repeats are sqrt(7) cells away.
  float idf = mod(floor(v.x + 0.5) + 3.0 * floor(v.y + 0.5), 7.0);
  int id = int(idf + 0.5);
  return sampleTexById(id, uv);
}

// Samples the 7-photograph lagoon with contour-modulated height emergence and optional smooth
// macro-scale elevation & gradient (central difference at eps=0.052 so fine photo grain never
// turns parallax or vein flow into frosted-glass blur).
vec3 sampleLagoon(
  vec2 coord,
  float scale,
  float depth,
  float cPhase,
  float t,
  bool wantMacro,
  out float outMacroH,
  out vec2 outGrad
) {
  vec2 P = coord * scale;
  vec2 g = vec2(P.x - P.y * 0.57735027, P.y * 1.15470054);
  vec2 i0 = floor(g);
  vec2 f = fract(g);

  vec2 vA;
  vec2 vB = i0 + vec2(1.0, 0.0);
  vec2 vC = i0 + vec2(0.0, 1.0);
  vec3 w;
  if (f.x + f.y <= 1.0) {
    vA = i0;
    w = vec3(1.0 - f.x - f.y, f.x, f.y);
  } else {
    vA = i0 + vec2(1.0, 1.0);
    w = vec3(f.x + f.y - 1.0, 1.0 - f.y, 1.0 - f.x);
  }

  vec3 cA = w.x > 0.02 ? sampleCell(P, vA, depth, t) : vec3(0.0);
  vec3 cB = w.y > 0.02 ? sampleCell(P, vB, depth, t) : vec3(0.0);
  vec3 cC = w.z > 0.02 ? sampleCell(P, vC, depth, t) : vec3(0.0);

  vec3 h = vec3(algaeHeight(cA), algaeHeight(cB), algaeHeight(cC));

  // Contour-harmonic height emergence: fixed spatial frequency + monotonically integrated cPhase
  // so elevation bands glide continuously and never reverse or snap between overlapping photos.
  float contourFreq = 8.0;
  vec3 hMod = h + (0.024 + 0.055 * depth) * sin(h * contourFreq - cPhase);
  vec3 cellSeeds = vec3(
    hash12(vA + vec2(5.1, 9.7)),
    hash12(vB + vec2(5.1, 9.7)),
    hash12(vC + vec2(5.1, 9.7))
  ) * 6.2831853;
  vec3 cellOsc = sin(vec3(t * 0.11) + cellSeeds);

  vec3 fade = smoothstep(0.02, 0.26, w);
  float hGain = 0.20 + 0.12 * depth;
  vec3 score = w
    + hGain * hMod * smoothstep(0.05, 0.34, w)
    + (0.016 + 0.042 * depth) * cellOsc * smoothstep(0.06, 0.36, w);
  float top = max(score.x, max(score.y, score.z));
  float sharp = 8.5 + 3.5 * depth;
  vec3 bw = exp((score - top) * sharp) * fade;
  float sum = bw.x + bw.y + bw.z;
  bw = sum > 1e-5 ? bw / sum : w;

  vec3 col = cA * bw.x + cB * bw.y + cC * bw.z;
  outMacroH = dot(h, bw);
  outGrad = vec2(0.0);

  if (wantMacro) {
    // Broad central-difference macro kernel (eps=0.052): captures real ribbon/mat topography
    // while keeping individual photographic grains razor-sharp and wet.
    float eps = 0.052;
    vec2 Pxp = P + vec2(eps, 0.0);
    vec2 Pxm = P - vec2(eps, 0.0);
    vec2 Pyp = P + vec2(0.0, eps);
    vec2 Pym = P - vec2(0.0, eps);
    float gx = 0.0;
    float gy = 0.0;
    float hm = 0.0;
    float wSum = 0.0;
    if (bw.x > 0.06) {
      float xp = algaeHeight(sampleCell(Pxp, vA, depth, t));
      float xm = algaeHeight(sampleCell(Pxm, vA, depth, t));
      float yp = algaeHeight(sampleCell(Pyp, vA, depth, t));
      float ym = algaeHeight(sampleCell(Pym, vA, depth, t));
      gx += bw.x * (xp - xm);
      gy += bw.x * (yp - ym);
      hm += bw.x * 0.25 * (xp + xm + yp + ym);
      wSum += bw.x;
    }
    if (bw.y > 0.06) {
      float xp = algaeHeight(sampleCell(Pxp, vB, depth, t));
      float xm = algaeHeight(sampleCell(Pxm, vB, depth, t));
      float yp = algaeHeight(sampleCell(Pyp, vB, depth, t));
      float ym = algaeHeight(sampleCell(Pym, vB, depth, t));
      gx += bw.y * (xp - xm);
      gy += bw.y * (yp - ym);
      hm += bw.y * 0.25 * (xp + xm + yp + ym);
      wSum += bw.y;
    }
    if (bw.z > 0.06) {
      float xp = algaeHeight(sampleCell(Pxp, vC, depth, t));
      float xm = algaeHeight(sampleCell(Pxm, vC, depth, t));
      float yp = algaeHeight(sampleCell(Pyp, vC, depth, t));
      float ym = algaeHeight(sampleCell(Pym, vC, depth, t));
      gx += bw.z * (xp - xm);
      gy += bw.z * (yp - ym);
      hm += bw.z * 0.25 * (xp + xm + yp + ym);
      wSum += bw.z;
    }
    if (wSum > 0.01) {
      outGrad = vec2(gx, gy) / (2.0 * eps * wSum);
      outMacroH = hm / wSum;
    }
  }

  return col;
}

void main() {
  vec2 uv = gl_FragCoord.xy / resolution;
  float aspect = resolution.x / max(resolution.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  float t = time;
  float speed = abs(panVel);
  float agitation = clamp(
    surge * 0.36 + speed * 0.20 + abs(scrollVel) * 0.14,
    0.0,
    0.65
  );

  // Serene continuous harbor drift + horizontal lagoon pan + vertical scroll drag.
  vec2 drift = vec2(
    panX * 0.54 + sin(t * 0.028) * 0.09 + t * 0.0045,
    -scrollY * 0.16 + cos(t * 0.023) * 0.07 - t * 0.0025
  );

  // Ultra-broad, purely C^infinity macro current (zero singularities or tight whirlpools).
  float shear = panVel * 0.08 * sin(p.y * 2.2 + t * 0.4);
  vec2 swirl = vec2(shear, scrollVel * 0.04 * cos(p.x * 2.0));
  if (vortex > 0.5) {
    swirl += spiralEddy(p, vec2(0.0, 0.0), 1.15, (0.28 + 0.06 * sin(t * 0.07)) * (vortex - 0.5));
  }

  // Subtle ambient ocean surface breath (drives gentle organic water depth, never wave overlays).
  float phaseA = p.x * 1.85 + p.y * 0.78 - t * 0.24;
  float phaseB = -p.x * 1.18 + p.y * 1.65 - t * 0.18 + 1.2;
  float oceanSheen = 0.5 + 0.5 * (sin(phaseA) * 0.62 + sin(phaseB) * 0.38);

  // Localized spatial envelopes computed first so they directly modulate 3D relief & detail unfolding.
  float centerDist = length((uv - vec2(0.5, 0.48)) * vec2(1.06, 0.96));
  float rim = smoothstep(mix(0.12, 0.04, zone), 0.86, centerDist);

  float woundMask = 0.0;
  if (hasWounds > 0.5) {
    for (int i = 0; i < 4; i++) {
      vec4 wd = wounds[i];
      if (wd.w <= 0.005) continue;
      float d = length(p - wd.xy);
      float core = (1.0 - smoothstep(wd.z * 0.25, wd.z * 1.25, d)) * wd.w;
      woundMask = max(woundMask, core);
    }
  }
  float dimVeil = clamp(woundMask * 0.65 + decay * 0.12 + miss * 0.05, 0.0, 0.72);
  float alive = 1.0 - dimVeil * 0.65;

  float swellLocal = 0.0;
  if (hasSwells > 0.5) {
    for (int i = 0; i < 3; i++) {
      vec4 sw = swells[i];
      if (sw.w <= 0.001) continue;
      vec2 d = p - sw.xy;
      float spread = 0.24 + sw.z * 0.14;
      float env = exp(-dot(d, d) / (spread * spread)) * exp(-sw.z * 0.78) * sw.w;
      swellLocal += env * 0.65;
    }
  }

  float noteNear = noteWarmth > 0.001 ? exp(-dot(p - notePos, p - notePos) / 0.46) * noteWarmth : 0.0;

  float ptrNear = 0.0;
  if (hasWakes > 0.5) {
    ptrNear = clamp(
      exp(-dot(p - wake0, p - wake0) / 0.16) * (0.45 + 0.75 * wakeEnergy.x) +
      exp(-dot(p - wake1, p - wake1) / 0.22) * wakeEnergy.y * 0.55 +
      exp(-dot(p - wake2, p - wake2) / 0.28) * wakeEnergy.z * 0.30,
      0.0,
      1.0
    );
  }
  float burstLocal = 0.0;
  if (burstPower > 0.002 && burstAge < 3.5) {
    float bEnv = smoothstep(0.0, 0.26, burstAge) * exp(-burstAge * 1.25) * burstPower;
    burstLocal = exp(-dot(p - burstPos, p - burstPos) / (0.18 + burstAge * 0.09)) * bEnv;
  }

  float healLocal = 0.0;
  if (healWave.w > 0.005 && healWave.z < 3.6) {
    float hd = length(p - healWave.xy);
    float spread = 0.26 + healWave.z * 0.16;
    healLocal = exp(-(hd * hd) / (spread * spread)) * exp(-healWave.z * 1.1) * healWave.w;
  }

  // Calm center keeps scores/dials flatter and crisp; mistakes locally flatten 3D relief back to still 2D.
  float reliefMask = mix(1.0 - calmCenter * (0.52 - zone * 0.22), 1.0, rim) * (1.0 - woundMask * 0.85);

  // Separate smooth topography depth (never yanked by per-beat sway) from luminous light breathing.
  float grooveAxis = bloom * 0.58 + zone * 0.44 + playEnergy * bloom * 0.10;
  float edgeBoost = stageMix * stageIntensity * 0.34;
  float beatBreath = sway * (0.10 + 0.14 * bloom + 0.10 * downbeat + stageMix * stageIntensity * 0.08);
  float localDepth = ptrNear * 0.36 + burstLocal * 0.30 + noteNear * (0.20 + 0.22 * bloom) + swellLocal * 0.22 + healLocal * 0.28;
  float reliefScale = mix(1.0, stageRelief, stageMix);
  float geoDepth = clamp((0.16 + grooveAxis + edgeBoost + localDepth) * alive * reliefMask * mix(1.0, 0.88 + 0.22 * stageRelief, stageMix), 0.0, 1.0);
  float depth = clamp((0.18 + grooveAxis + edgeBoost + beatBreath + localDepth) * alive * reliefMask * reliefScale, 0.0, 1.0);

  // Smooth low-frequency ambient curl driven by monotonically integrated flowPhase (never t * varyingSpeed).
  vec2 q = p * 1.25 + drift * 0.45;
  float f0 = fbm(q + vec2(flowPhase * 0.014, -flowPhase * 0.011));
  float fx = fbm(q + vec2(0.06 + flowPhase * 0.014, -flowPhase * 0.011));
  float fy = fbm(q + vec2(flowPhase * 0.014, 0.06 - flowPhase * 0.011));
  vec2 curl = vec2(fy - f0, -(fx - f0)) * (0.22 + agitation * 0.12 + bloom * 0.14 + stageMix * stageIntensity * 0.12);

  vec2 coord = p + drift + swirl * 0.26 + curl * (0.11 + stageMix * stageIntensity * 0.04);
  float cPhase = contourPhase;

  vec3 raw = abyssColor;
  vec2 grad = vec2(0.0);
  float hLive = 0.0;
  float hMacro = 0.0;

  if (hasTex > 0.5) {
    // Pass 1: Read smooth macro algae topography & tangent field (zero grain noise -> zero frost).
    vec2 grad0;
    sampleLagoon(coord, 1.05, geoDepth, cPhase, t, true, hMacro, grad0);
    vec2 tangent = vec2(-grad0.y, grad0.x);
    vec2 flowDir = tangent / (length(tangent) + 1.1);

    // Pass 2: Unhurried 3D relief parallax + gentle vein flow (no per-beat geometry twisting).
    vec2 viewTilt = vec2(sin(t * 0.14 + p.y * 0.55), cos(t * 0.11 - p.x * 0.55)) * (0.55 + 0.30 * geoDepth);
    if (hasWakes > 0.5 && ptrNear > 0.01) {
      viewTilt += clamp((wake0 - p) * 2.0, vec2(-1.0), vec2(1.0)) * ptrNear * 0.75;
    }
    vec2 parallax = (hMacro - 0.34) * viewTilt * (0.008 + 0.022 * geoDepth) * mix(1.0, 0.88 + 0.20 * stageRelief, stageMix);
    float crawlWave = 0.58 * sin(flowPhase * 0.22 + hMacro * 3.6 + f0 * 1.8) + 0.42 * sin(flowPhase * 0.13 - hMacro * 2.4 + p.x * 0.8);
    vec2 veinCrawl = flowDir * (0.004 + 0.016 * geoDepth) * crawlWave;

    vec2 liveCoord = coord + parallax + veinCrawl;
    float dummyH;
    vec2 dummyG;
    raw = sampleLagoon(liveCoord, 1.05, geoDepth, cPhase, t, false, dummyH, dummyG);
    grad = grad0;
    hLive = algaeHeight(raw);

    // Pass 3: Crisp multiplicative 2.28x micro-octave unfolding strictly inside bright algae mats
    // (carves darker wet crevices and finer fractal tendrils without ever lifting blacks into fog).
    float detailAmp = smoothstep(0.24, 0.88, geoDepth) * smoothstep(0.20, 0.60, hLive);
    if (detailAmp > 0.015) {
      vec2 microCoord = liveCoord * 2.28 + vec2(3.7, -2.1)
        + flowDir * (0.022 * sin(flowPhase * 0.16 + hMacro * 2.6))
        + vec2(flowPhase * 0.006, -flowPhase * 0.0045);
      vec3 micro = sampleLagoon(microCoord, 1.05, geoDepth * 0.75, cPhase * 1.25 + 1.4, t * 0.85, false, dummyH, dummyG);
      float microH = algaeHeight(micro);
      raw = raw * mix(vec3(1.0), 0.50 + 1.18 * micro, detailAmp * 0.62);
      hLive = mix(hLive, hLive * (0.68 + 0.62 * microH), detailAmp * 0.55);
    }

    // Pass 4: Subtle deep-liquid chromatic refraction strictly along smooth macro ribbon slopes.
    float ridgeSlope = clamp(length(grad) * 0.58, 0.0, 1.0);
    if (geoDepth > 0.28 && ridgeSlope > 0.12) {
      vec2 ridgeDir = grad / (length(grad) + 1e-4);
      float disp = (0.002 + 0.0045 * zone) * smoothstep(0.28, 0.95, geoDepth) * ridgeSlope;
      vec3 dispFwd = sampleLagoon(liveCoord + ridgeDir * disp, 1.05, geoDepth, cPhase, t, false, dummyH, dummyG);
      vec3 dispBack = max(2.0 * raw - dispFwd, 0.0);
      raw = vec3(mix(raw.r, dispBack.r, 0.18), raw.g, mix(raw.b, dispFwd.b, 0.44));
    }
  } else {
    float w = smoothstep(0.32, 0.78, f0);
    raw = mix(abyssColor, glowColor * 0.32, w * 0.50);
    hLive = algaeHeight(raw);
    hMacro = hLive;
  }

  // Isolate bright algae veins and floating mats from darker water channels.
  float luma = dot(raw, vec3(0.2126, 0.7152, 0.0722));
  float greenness = max(0.0, raw.g - max(raw.r * 0.90, raw.b * 0.95));
  float matMask = smoothstep(0.04, 0.19, greenness) * smoothstep(0.18, 0.55, luma);
  float veinMask = smoothstep(0.10, 0.26, greenness) * smoothstep(0.30, 0.66, luma);

  // Deep glossy nocturnal Prussian-blue abyssal water — shadows stay ink-deep even at peak intensity.
  vec3 effectiveAbyss = mix(abyssColor, stageAbyss, stageMix * 0.85);
  float shadowDeepen = 1.0 - stageMix * stageIntensity * 0.22;
  vec3 deepOcean = effectiveAbyss * (0.82 + 0.88 * smoothstep(0.08, 0.84, f0)) * shadowDeepen;
  vec3 waterSheen = vec3(0.006, 0.036, 0.115) * smoothstep(0.30, 0.88, f0) * (0.68 + 0.32 * oceanSheen);
  vec3 baseWater = deepOcean + waterSheen;

  // Smooth macro 3D normal with slow gliding light (beats breathe light intensity, never whip angle).
  float slope = clamp(length(grad) * 0.58, 0.0, 1.0);
  float contourCos = cos(hMacro * 10.0 - cPhase);
  float contourTerrace = 1.0 + geoDepth * (0.18 + 0.26 * zone) * contourCos;
  vec3 N = normalize(vec3(-grad * (0.62 + 1.15 * geoDepth) * contourTerrace, 1.0));
  float lAng = t * 0.10 + noteHue * 0.35;
  vec3 L = normalize(vec3(cos(lAng) * 0.72, sin(lAng) * 0.72, 0.66));
  float ndl = dot(N, L);

  // Wet chiaroscuro 3D relief: deep wet obsidian crevices & richly saturated raised algae ridges.
  float reliefShade = mix(1.0, clamp(0.56 + 0.84 * ndl, 0.38, 1.46), 0.24 + 0.56 * depth);

  vec3 coolMat = mix(
    vec3(0.005, 0.036, 0.084),
    vec3(0.018, 0.148, 0.118),
    smoothstep(0.16, 0.72, luma)
  );
  vec3 mutedMat = mix(
    vec3(0.008, 0.018, 0.038),
    vec3(0.024, 0.052, 0.072),
    smoothstep(0.16, 0.72, luma)
  );
  vec3 darkMat = mix(coolMat, mutedMat, dimVeil * 0.75);
  // Deep saturated wet jewel emerald/jade (never pale chalky mint), steered smoothly by OKLCH stageVein.
  vec3 legacyPhotoTint = mix(vec3(0.18, 0.72, 0.58), vec3(0.14, 0.88, 0.54), bloom * 0.55 + zone * 0.35);
  vec3 photoTint = mix(legacyPhotoTint, mix(stageVein, stageCrest, 0.22 * stageIntensity), stageMix * 0.78);
  float gammaContrast = 2.55 - bloom * 0.24 - zone * 0.18 + stageMix * stageIntensity * 0.26;
  vec3 photoDetail = pow(max(raw, 0.0), vec3(gammaContrast)) * photoTint;
  vec3 algaeBody = mix(darkMat, photoDetail, 0.52 + bloom * 0.22 + zone * 0.18) * reliefShade;

  float matVis = mix(0.40 * (1.0 - calmCenter * (0.50 - zone * 0.20)) + bloom * 0.09 + zone * 0.14, 0.76 + bloom * 0.08 + zone * 0.10, rim);
  vec3 color = mix(baseWater, algaeBody, clamp(matMask * matVis, 0.0, 0.88));
  color *= (1.0 - woundMask * 0.24);

  // Perceptual OKLCH color trajectory:
  //   - Hue varies organically across the surface along the flow (flowBand) instead of flattening
  //   - High intensity lifts glossy liquid crests toward white-hot green (stageCrest) while
  //     keeping dark abyssal voids deep
  //   - Beat accents flash brief cyan/blue or chartreuse-gold (stageAccent) strictly along steep ridges
  vec3 deepTeal = vec3(0.03, 0.46, 0.54);
  vec3 emerald = vec3(0.06, 0.78, 0.42);
  vec3 liquidJade = vec3(0.10, 0.86, 0.62);
  vec3 legacyAxis = mix(
    mix(deepTeal, emerald, noteHue * 0.75 + 0.15),
    liquidJade,
    clamp(zone * 0.55 + depth * 0.22, 0.0, 0.82)
  );
  float flowBand = 0.5 + 0.5 * sin(f0 * 5.2 + hMacro * 4.4 - cPhase * 0.55 + p.x * 1.4);
  float beatAccentAmp = clamp(sway * (0.35 + 0.85 * stageIntensity + 0.35 * downbeat), 0.0, 1.0);
  vec3 okFlowCol = mix(stageVein, stageCrest, smoothstep(0.32, 0.92, hLive) * (0.28 + 0.58 * stageIntensity));
  okFlowCol = mix(okFlowCol, stageAccent, stageHueSpread * (0.14 + 0.42 * flowBand) * (0.35 + 0.65 * stageIntensity));
  vec3 axisCol = mix(legacyAxis, okFlowCol, stageMix);

  // Tight glossy wet specular glint strictly on the steepest curved liquid crests (white-hot green at peak, warm gold on cleared).
  vec3 specCol = mix(liquidJade, mix(stageCrest, stageAccent, beatAccentAmp * 0.42), stageMix);
  float wetSpec = pow(max(ndl, 0.0), mix(18.0, 22.0, stageMix * stageIntensity)) * slope * matMask * (0.18 + 0.78 * depth);
  color += specCol * wetSpec * (0.42 + stageMix * stageIntensity * 0.32) * alive;

  // Sharp, liquid-oil topographic contour iridescence gliding through macro elevation bands.
  float iso = pow(0.5 + 0.5 * sin(hMacro * 11.5 - cPhase), 10.0);
  float isoIridescence = iso * veinMask * (0.35 + 0.65 * slope) * (0.04 + 0.40 * smoothstep(0.16, 0.95, depth));
  vec3 legacyIso = mix(emerald, deepTeal, 0.35 + 0.35 * sin(cPhase * 0.7));
  vec3 okIso = mix(stageCrest, stageAccent, 0.38 + 0.42 * sin(cPhase * 0.7 + flowBand * 2.4));
  color += mix(legacyIso, okIso, stageMix) * isoIridescence * (0.36 + stageMix * beatAccentAmp * 0.34) * alive;

  // Languid ambient vein bioluminescence & harmonic resonance strictly inside real algae veins.
  float breath = 0.5 + 0.5 * sin(t * 0.32 + hMacro * 4.5 + p.x * 1.1);
  float ambientGlow = veinMask * (0.07 + 0.09 * breath) * (0.48 + 0.62 * rim);
  color += mix(glowColor, stageVein, stageMix * 0.85) * ambientGlow * alive;

  float harmonicGlow = bloom * 0.18 + zone * 0.44 + stageMix * stageIntensity * 0.24 + swellLocal * (0.14 + 0.22 * bloom) + noteNear * (0.12 + 0.18 * bloom + 0.12 * zone) + playEnergy * bloom * 0.08;
  // Keep peak veins sculptural rather than flat neon: modulate by wet slope + high-vein core.
  float veinSculpt = mix(1.0, 0.62 + 0.68 * smoothstep(0.28, 0.88, hLive) + 0.36 * slope, stageMix * stageIntensity);
  color += axisCol * veinMask * raw.g * harmonicGlow * veinSculpt * alive * (0.36 + 0.72 * rim);

  // Expanding medium gesture for moments (clean pass, new best, cleared exhale, push start/return).
  if (momentWave.y > 0.005 && momentWave.x < momentWave.w) {
    float mRad = momentWave.x * momentWave.z;
    float mBand = exp(-pow((centerDist - mRad) / 0.26, 2.0));
    float mEnv = smoothstep(0.0, 0.28, momentWave.x) * (1.0 - smoothstep(momentWave.w * 0.45, momentWave.w, momentWave.x)) * momentWave.y;
    float mMask = mBand * mEnv * (0.14 + 0.64 * veinMask + 0.48 * slope);
    color += momentColor * mMask * 0.44 * alive;
  }

  // Subtle wet ridge luminescence for heal/pointer/click (tightly bound to real veins & glossy slopes).
  if (healLocal > 0.005) {
    color += emerald * healLocal * (0.15 + 0.60 * slope + 0.50 * veinMask) * 0.32;
  }
  if (ptrNear > 0.005) {
    color += mix(emerald, liquidJade, 0.4) * ptrNear * (0.06 + 0.55 * slope + 0.48 * veinMask) * 0.14;
  }
  if (burstLocal > 0.005) {
    color += mix(emerald, liquidJade, 0.45) * burstLocal * (0.08 + 0.60 * slope + 0.45 * veinMask) * 0.20;
  }

  // Directional transition sheen while panning between tabs.
  float sweepGlow = (surge * 0.10 + speed * 0.10 + abs(scrollVel) * 0.04) * (0.12 + 0.75 * veinMask);
  color += mix(glowColor, flareColor, clamp(surge, 0.0, 1.0) * 0.35) * sweepGlow * (0.40 + 0.60 * rim);

  // Subtle dark-blue vignette + glossy soft knee (allows crisp white-hot crests while keeping shadows deep).
  float vig = smoothstep(1.32, 0.22, centerDist);
  color *= mix(0.62, 1.02, vig);
  float knee = mix(0.40, 0.54, zone) + stageMix * stageIntensity * 0.14;
  vec3 over = max(color - knee, 0.0);
  color = min(color, knee) + over / (1.0 + over / (0.22 + stageMix * 0.16));

  // Subtle dither against dark-blue banding.
  float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(max(color + dither, 0.0), 1.0);
}
`;

function makeTexture(gl: WebGLRenderingContext): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([4, 10, 20, 255]));
  return tex;
}

function loadImg(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function AbyssalWater({ scene, suspended = false }: { scene: WaterScene; suspended?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<WaterScene>(scene);
  const suspendedRef = useRef(suspended);
  const wakeRef = useRef<(gentleSurge?: boolean) => void>(() => undefined);
  const transitionRef = useRef<((next: WaterScene) => void) | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const wasSuspended = suspendedRef.current;
    suspendedRef.current = suspended;
    if (!suspended) wakeRef.current(wasSuspended);
  }, [suspended]);

  useEffect(() => {
    if (sceneRef.current !== scene) {
      sceneRef.current = scene;
      transitionRef.current?.(scene);
      wakeRef.current();
    }
  }, [scene]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    let gl: WebGLRenderingContext | null = null;
    if (typeof WebGLRenderingContext !== "undefined") {
      try {
        gl = el.getContext("webgl", {
          alpha: false,
          antialias: false,
          depth: false,
          stencil: false,
          powerPreference: "low-power",
          preserveDrawingBuffer: false,
          failIfMajorPerformanceCaveat: true,
        });
      } catch {
        gl = null;
      }
    }
    if (!gl) {
      setFallback(true);
      return;
    }
    const gpu = gl;

    const shaders: WebGLShader[] = [];
    const compile = (type: number, source: string) => {
      const shader = gpu.createShader(type);
      if (!shader) return null;
      shaders.push(shader);
      gpu.shaderSource(shader, source);
      gpu.compileShader(shader);
      return gpu.getShaderParameter(shader, gpu.COMPILE_STATUS) ? shader : null;
    };
    const vertex = compile(gpu.VERTEX_SHADER, VERTEX);
    const fragment = compile(gpu.FRAGMENT_SHADER, FRAGMENT);
    const program = gpu.createProgram();
    const buffer = gpu.createBuffer();
    const textures = POND_URLS.map(() => makeTexture(gpu));
    const release = () => {
      textures.forEach((t) => { if (t) gpu.deleteTexture(t); });
      gpu.deleteBuffer(buffer);
      if (program) gpu.deleteProgram(program);
      shaders.forEach((s) => gpu.deleteShader(s));
    };
    if (!vertex || !fragment || !program || !buffer || textures.some((t) => !t)) {
      release();
      setFallback(true);
      return;
    }
    const gpuTextures = textures as WebGLTexture[];

    gpu.attachShader(program, vertex);
    gpu.attachShader(program, fragment);
    gpu.linkProgram(program);
    if (!gpu.getProgramParameter(program, gpu.LINK_STATUS)) {
      release();
      setFallback(true);
      return;
    }
    gpu.useProgram(program);
    gpu.bindBuffer(gpu.ARRAY_BUFFER, buffer);
    gpu.bufferData(gpu.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gpu.STATIC_DRAW);
    const position = gpu.getAttribLocation(program, "position");
    gpu.enableVertexAttribArray(position);
    gpu.vertexAttribPointer(position, 2, gpu.FLOAT, false, 0, 0);

    const names = [
      "resolution", "time", "flowPhase", "contourPhase", "panX", "panVel", "scrollY", "scrollVel",
      "hasTex", "abyssColor", "glowColor", "flareColor",
      "calmCenter", "vortex", "surge", "wake0", "wake1", "wake2", "wake3",
      "wakeSpin", "wakeEnergy", "burstPos", "burstAge", "burstPower",
      "playEnergy", "bloom", "zone", "decay", "miss", "sway", "downbeat", "notePos", "noteWarmth", "noteHue", "swells", "wounds", "healWave",
      "hasWakes", "hasSwells", "hasWounds",
      "stageMix", "stageIntensity", "stageRelief", "stageHueSpread",
      "stageAbyss", "stageVein", "stageCrest", "stageAccent", "momentWave", "momentColor",
      "tex0", "tex1", "tex2", "tex3", "tex4", "tex5", "tex6",
    ];
    const u = Object.fromEntries(names.map((name) => [name, gpu.getUniformLocation(program, name)]));
    if (!u.swells) u.swells = gpu.getUniformLocation(program, "swells[0]");
    if (!u.wounds) u.wounds = gpu.getUniformLocation(program, "wounds[0]");
    for (let i = 0; i < POND_URLS.length; i++) {
      gpu.uniform1i(u[`tex${i}`], i);
    }

    let disposed = false;
    let failed = false;
    let frame = 0;
    let previous = 0;
    let elapsed = 0;
    let flowPhase = 0;
    let contourPhase = 0;
    let changedSize = true;
    let painted = false;

    const initCfg = SCENES[sceneRef.current];
    let curPanX = initCfg.panX;
    let panVel = 0;
    let curAbyss: [number, number, number] = [...initCfg.abyssRgb];
    let curGlow: [number, number, number] = [...initCfg.glowRgb];
    let curFlare: [number, number, number] = [...initCfg.flareRgb];
    let curCalm = initCfg.calmCenter;
    let curVortex = initCfg.vortex;
    let surge = 0.12;
    let curScrollY = typeof window !== "undefined" ? window.scrollY / 900 : 0;
    let targetScrollY = curScrollY;
    let scrollVel = 0;

    // 4-node viscous spring-followed pointer wake in normalized aspect space (never snaps discretely)
    const wakes = Array.from({ length: 4 }, () => ({ x: 9, y: 9, spin: 0, energy: 0 }));
    let ptrTarget = { x: 9, y: 9, initialized: false };
    let ptrEnergyTarget = 0;
    let ptrSpinTarget = 0;
    let lastPtr = { x: 0, y: 0, at: 0 };
    let burst = { x: 0, y: 0, age: 10, power: 0 };

    // Responsive flywheel + localized dying wounds + active healing waves + rhythmic beat tide (decorative only).
    let engineMs = 0;
    let bloom = 0;
    let smoothDecay = 0;
    let prevTargetDecay = 0;
    let missPulse = 0;
    let lastMissSerial = -1;
    let woundCounter = 0;
    const wounds: { x: number; y: number; radius: number; severity: number }[] = [];
    const woundBuf = new Float32Array(16);
    let healWave = { x: 0, y: 0, age: 10, strength: 0 };
    let smoothEnergy = 0;
    let beatTarget = 0;
    let beatSway = 0;
    let beatDownbeat = 0;
    let lastBeatSerial = -1;
    let lastHitSerial = -1;
    let lastOnsetSerial = -1;
    let lastSwellQueuedAt = -Infinity;
    let smoothNoteX = 0;
    let smoothNoteY = 0;
    let smoothNoteHue = 0.5;
    let smoothNoteWarmth = 0;
    let swellCounter = 0;
    const pendingSwells: { due: number; x: number; y: number; strength: number }[] = [];
    const activeSwells: { x: number; y: number; age: number; strength: number }[] = [];
    const swellBuf = new Float32Array(12);

    // Perceptual OKLCH stage & moment state (interpolated smoothly in OKLCH on CPU: zero per-pixel cost).
    let stageFxEnabled = readStageFxEnabled();
    let smoothStageMix = 0;
    let smoothStageIntensity = 0;
    let smoothMotion = 1;
    let smoothRelief = 1;
    let smoothHueSpread = 0.25;
    let curStageAbyssLch: Oklch = { ...STAGE_LOOKS.idle.abyss };
    let curStageVeinLch: Oklch = { ...STAGE_LOOKS.idle.veinLow };
    let curStageCrestLch: Oklch = { ...STAGE_LOOKS.idle.crestLow };
    let curStageAccentLch: Oklch = { ...STAGE_LOOKS.idle.accentDownbeat };
    let lastMomentSerial = -1;
    let momentWave = { age: 10, strength: 0, speed: 0.6, duration: 2.8, rgb: [0.16, 0.88, 0.62] as [number, number, number] };

    // Upload all seven pond photographs once to GPU slots 0..6, prioritizing the initial scene's hero.
    const texReady = POND_URLS.map(() => false);
    let firstLoadedTex: WebGLTexture | null = null;

    const upload = (slot: number, tex: WebGLTexture, img: HTMLImageElement) => {
      if (disposed || gpu.isContextLost()) return;
      gpu.activeTexture(gpu.TEXTURE0 + slot);
      gpu.bindTexture(gpu.TEXTURE_2D, tex);
      gpu.texImage2D(gpu.TEXTURE_2D, 0, gpu.RGBA, gpu.RGBA, gpu.UNSIGNED_BYTE, img);
    };

    const loadAllPonds = (heroIdx: number) => {
      const order = [heroIdx, ...POND_URLS.map((_, i) => i).filter((i) => i !== heroIdx)];
      for (const idx of order) {
        void loadImg(POND_URLS[idx]).then((img) => {
          if (disposed) return;
          upload(idx, gpuTextures[idx], img);
          texReady[idx] = true;
          if (!firstLoadedTex) firstLoadedTex = gpuTextures[idx];
          painted = false;
          start();
        }).catch(() => undefined);
      }
    };

    const onSceneTransition = () => {
      surge = Math.min(0.65, surge + 0.30);
      painted = false;
      start();
    };

    const toAspectPos = (clientX: number, clientY: number): [number, number] => {
      const w = Math.max(window.innerWidth, 1);
      const h = Math.max(window.innerHeight, 1);
      const aspect = w / h;
      const nx = (clientX / w - 0.5) * aspect;
      const ny = -(clientY / h - 0.5);
      return [nx, ny];
    };

    const onPointerMove = (event: PointerEvent) => {
      if (suspendedRef.current) return;
      const now = performance.now();
      const [x, y] = toAspectPos(event.clientX, event.clientY);
      if (!ptrTarget.initialized) {
        ptrTarget = { x, y, initialized: true };
        for (const w of wakes) { w.x = x; w.y = y; }
        lastPtr = { x, y, at: now };
        return;
      }
      const dx = x - lastPtr.x;
      const dy = y - lastPtr.y;
      const dist = Math.hypot(dx, dy);
      ptrTarget.x = x;
      ptrTarget.y = y;
      // Smoothly accumulate gentle spin & energy proportional to pointer travel (no abrupt sign flips)
      ptrEnergyTarget = Math.min(0.75, ptrEnergyTarget + dist * 1.15);
      ptrSpinTarget = Math.max(-0.55, Math.min(0.55, ptrSpinTarget + (dx - dy * 0.55) * 0.9));
      lastPtr = { x, y, at: now };
      start();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (suspendedRef.current) return;
      const [x, y] = toAspectPos(event.clientX, event.clientY);
      // Only start a fresh ripple if the prior one has mostly settled, avoiding abrupt glow jumps
      if (burst.age > 0.35 || burst.power < 0.05) {
        burst = { x, y, age: 0, power: 0.32 };
      }
      surge = Math.min(0.45, surge + 0.06);
      start();
    };

    const onScroll = () => {
      if (suspendedRef.current) return;
      targetScrollY = window.scrollY / Math.max(window.innerHeight, 600);
      start();
    };

    const onKeyDown = () => {
      if (suspendedRef.current) return;
      surge = Math.min(0.5, surge + 0.04);
      start();
    };

    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let stillPref = readStillMode();
    const isMoving = () => !motion?.matches && !stillPref;

    // Adaptive resolution & frame-rate tiers with a self-throttling governor so slow GPUs/browsers stay smooth.
    const QUALITY = [
      { maxScale: 0.28, maxEdge: 360, activeFps: 18, idleFps: 8 },
      { maxScale: 0.38, maxEdge: 520, activeFps: 24, idleFps: 12 },
      { maxScale: 0.50, maxEdge: 720, activeFps: 32, idleFps: 16 },
    ] as const;
    let tier = 2;
    let govWindowAt = 0;
    let slowWindows = 0;
    const workSamples: number[] = [];
    const gapSamples: number[] = [];

    const degradeToFallback = () => {
      failed = true;
      cancelAnimationFrame(frame);
      frame = 0;
      waterDriveWakers.delete(wakeFromDrive);
      if (waterDriveWakers.size === 0) notifyLive();
      release();
      gpu.getExtension("WEBGL_lose_context")?.loseContext();
      setFallback(true);
    };

    const paint = (now: number) => {
      frame = 0;
      if (disposed || failed || document.hidden || gpu.isContextLost() || suspendedRef.current) return;
      const moving = isMoving();
      const q = QUALITY[tier];
      const drivePeek = activeWaterDrive();
      const driveActive = Boolean(
        drivePeek &&
          (drivePeek.beatActive ||
            (drivePeek.playing && now - drivePeek.heardAt < 2500) ||
            (drivePeek.stage && drivePeek.stage !== "idle")),
      );
      const interactive =
        driveActive ||
        Math.abs(panVel) > 0.015 ||
        Math.abs(scrollVel) > 0.015 ||
        surge > 0.03 ||
        ptrEnergyTarget > 0.02 ||
        wakes[0].energy > 0.02 ||
        (burst.power > 0.01 && burst.age < 3.5) ||
        beatSway > 0.02 ||
        activeSwells.length > 0 ||
        healWave.age < 3.6 ||
        momentWave.age < momentWave.duration;
      const targetFps = interactive ? q.activeFps : q.idleFps;
      const targetMs = 1000 / targetFps;
      if (moving && previous && now - previous < targetMs - 2) {
        frame = requestAnimationFrame(paint);
        return;
      }
      const gapMs = previous ? now - previous : 0;
      const dtMs = previous ? Math.min(180, gapMs) : 33;
      const dt = dtMs / 1000;
      previous = now;
      if (moving) elapsed += dt;
      const workStart = performance.now();

      if (changedSize) {
        const rect = el.getBoundingClientRect();
        const longEdge = Math.max(rect.width, rect.height, 1);
        const scale = Math.min(q.maxScale, q.maxEdge / longEdge);
        el.width = Math.max(1, Math.round(rect.width * scale));
        el.height = Math.max(1, Math.round(rect.height * scale));
        gpu.viewport(0, 0, el.width, el.height);
        changedSize = false;
      }

      const cfg = SCENES[sceneRef.current];
      const spring = 1 - Math.exp(-dt * 2.4);
      const nextPan = lerp(curPanX, cfg.panX, spring);
      const instantVel = (nextPan - curPanX) / Math.max(dt, 0.016);
      panVel = lerp(panVel, Math.max(-1.2, Math.min(1.2, instantVel)), 1 - Math.exp(-dt * 5.0));
      curPanX = nextPan;

      // Smooth inertial vertical scroll drag
      const nextScroll = lerp(curScrollY, targetScrollY, 1 - Math.exp(-dt * 4.5));
      const instantScrollVel = (nextScroll - curScrollY) / Math.max(dt, 0.016);
      scrollVel = lerp(scrollVel, Math.max(-0.7, Math.min(0.7, instantScrollVel)), 1 - Math.exp(-dt * 5.0));
      curScrollY = nextScroll;

      const colorEase = 1 - Math.exp(-dt * 1.8);
      for (let i = 0; i < 3; i++) {
        curAbyss[i] = lerp(curAbyss[i], cfg.abyssRgb[i], colorEase);
        curGlow[i] = lerp(curGlow[i], cfg.glowRgb[i], colorEase);
        curFlare[i] = lerp(curFlare[i], cfg.flareRgb[i], colorEase);
      }
      curCalm = lerp(curCalm, cfg.calmCenter, colorEase);
      curVortex = lerp(curVortex, cfg.vortex, colorEase);

      surge *= Math.exp(-dt * 1.15);
      burst.age += dt;

      // Paced marine flywheel: stays calmly near still water at cruise, with rare ~36s crescendo swells & ~55s afterglow.
      const drive = activeWaterDrive();
      const heard = Boolean(drive && drive.playing && now - drive.heardAt < 2200);
      if (heard) engineMs = Math.min(30000, engineMs + dtMs);
      else engineMs = Math.max(0, engineMs - dtMs * 0.25);

      smoothEnergy += ((heard ? drive?.level ?? 0 : 0) - smoothEnergy) * (1 - Math.exp(-dtMs / 650));
      const spunUp = Math.pow(Math.max(0, Math.min(1, engineMs / 26000)), 1.25);
      const quality = drive
        ? drive.flow === undefined
          ? 1
          : 0.52 + 0.48 * Math.max(0, Math.min(1, (drive.flow - 0.25) / 0.65))
        : 0.52;
      const rawGroove = heard ? Math.max(0, Math.min(1, spunUp * quality)) : 0;
      // Gentle ~95s crescendo-and-afterglow cadence while playing steadily: cruise ~0.46, rare peak ~0.88.
      const cycle = Math.sin(elapsed * (Math.PI * 2 / 95) - Math.PI / 2);
      const peakLift = Math.pow(Math.max(0, (cycle - 0.35) / 0.65), 2.0) * 0.42;
      const ownBloom = rawGroove > 0 ? Math.min(0.92, rawGroove * 0.48 + rawGroove * peakLift) : 0;
      const targetBloom = poolPaceOverride !== null ? Math.max(ownBloom * 0.4, poolPaceOverride) : ownBloom;
      bloom += (targetBloom - bloom) * (1 - Math.exp(-dtMs / (targetBloom > bloom ? 4200 : 12000)));
      const zone = Math.pow(Math.max(0, Math.min(1, bloom)), 1.65);

      // Localized dying wounds + active healing waves (mistakes scar discrete spots instead of browning the whole lagoon).
      const targetDecay = drive && drive.playing ? Math.max(0, Math.min(1, drive.decay ?? 0)) : 0;
      if (prevTargetDecay > 0.12 && targetDecay === 0 && wounds.length) {
        const w = wounds[0];
        healWave = { x: w.x, y: w.y, age: 0, strength: 1.0 };
        wounds.length = 0;
      }
      prevTargetDecay = targetDecay;
      smoothDecay += (targetDecay - smoothDecay) * (1 - Math.exp(-dtMs / (targetDecay > smoothDecay ? 550 : 2800)));
      if (!drive) {
        lastMissSerial = -1;
      } else {
        const curMissSerial = drive.missSerial ?? 0;
        if (curMissSerial !== lastMissSerial) {
          if (lastMissSerial >= 0 && drive.playing && curMissSerial > lastMissSerial) {
            missPulse = Math.min(1, missPulse * 0.35 + 0.72);
            // Spawn a localized dying algae wound outside the calm center.
            const angle = (++woundCounter * 2.39996 + 0.7) % (Math.PI * 2);
            const dist = 0.38 + 0.24 * ((woundCounter * 0.6180339) % 1);
            const wx = Math.cos(angle) * dist * 1.15;
            const wy = Math.sin(angle) * dist * 0.72;
            const radius = 0.20 + 0.08 * ((woundCounter * 0.381966) % 1);
            if (wounds.length < 4) {
              wounds.push({ x: wx, y: wy, radius, severity: 0.85 });
            } else {
              const oldest = wounds.shift()!;
              wounds.push({ x: wx, y: wy, radius: Math.max(oldest.radius, radius), severity: 1.0 });
            }
          }
          lastMissSerial = curMissSerial;
        }
      }
      missPulse *= Math.exp(-dtMs / 1500);
      for (let i = wounds.length - 1; i >= 0; i--) {
        wounds[i].severity *= Math.exp(-dt / 26);
        if (wounds[i].severity <= 0.04) wounds.splice(i, 1);
      }
      healWave.age += dt;

      // Heard beats rock the 3D relief light & heightfield breathing (no overlapping wave bands).
      if (drive && drive.beatActive && drive.beatIndex >= 0 && drive.beatSerial !== lastBeatSerial) {
        lastBeatSerial = drive.beatSerial;
        const isDownbeat = !drive.beatCounting && drive.beatIndex === 0;
        const amp = drive.beatCounting ? 0.28 : isDownbeat ? 0.68 : 0.40;
        beatTarget = Math.max(beatTarget, amp);
      }
      beatTarget *= Math.exp(-dt / 0.85);
      beatSway += (beatTarget - beatSway) * (1 - Math.exp(-dt / 0.30));
      const wantDownbeat = drive && drive.beatActive && drive.beatIndex === 0 ? 1 : 0;
      beatDownbeat += (wantDownbeat - beatDownbeat) * (1 - Math.exp(-dt / 0.34));

      const queueSwell = (x: number, y: number, strength: number, delayMs: number) => {
        pendingSwells.push({ due: now + delayMs, x, y, strength });
        if (pendingSwells.length > 6) pendingSwells.shift();
        lastSwellQueuedAt = now;
      };

      // Clean hits actively HEAL localized wounds and send responsive luminous swells across the lagoon.
      if (drive && drive.hitSerial !== lastHitSerial) {
        if (lastHitSerial >= 0 && drive.playing) {
          if (wounds.length) {
            const target = wounds[0];
            target.severity = Math.max(0, target.severity - 0.30);
            const healed = target.severity <= 0.05;
            healWave = { x: target.x, y: target.y, age: 0, strength: healed ? 1.0 : 0.68 };
            if (healed) wounds.shift();
            bloom = Math.min(1, bloom + (healed ? 0.04 : 0.02));
          }
          const delayMs = 180 - 130 * bloom;
          const angle = (++swellCounter * 2.39996) % (Math.PI * 2);
          const dist = 0.46 - 0.18 * bloom;
          queueSwell(Math.cos(angle) * dist, Math.sin(angle) * dist * 0.65, 0.36 + 0.74 * bloom, delayMs);
        }
        lastHitSerial = drive.hitSerial;
      }
      // Pitched guitar note attacks send occasional broad swells without stacking waves on fast passages.
      if (drive && drive.onsetSerial !== undefined && drive.onsetSerial !== lastOnsetSerial) {
        if (lastOnsetSerial >= 0 && drive.playing && now - lastSwellQueuedAt > 340) {
          const delayMs = 220 - 110 * bloom;
          queueSwell(drive.noteX * 0.72, drive.noteY * 0.72, 0.22 + 0.42 * bloom, delayMs);
        }
        lastOnsetSerial = drive.onsetSerial;
      }
      while (pendingSwells.length && pendingSwells[0].due <= now) {
        const next = pendingSwells.shift()!;
        activeSwells.push({ x: next.x, y: next.y, age: 0, strength: next.strength });
        if (activeSwells.length > 3) activeSwells.shift();
      }
      for (let i = activeSwells.length - 1; i >= 0; i--) {
        activeSwells[i].age += dt;
        if (activeSwells[i].age > 6.0) activeSwells.splice(i, 1);
      }

      // Smoothly drift harmonic centre instead of snapping on every note.
      const noteEase = 1 - Math.exp(-dtMs / 950);
      if (drive) {
        smoothNoteX = lerp(smoothNoteX, drive.noteX, noteEase);
        smoothNoteY = lerp(smoothNoteY, drive.noteY, noteEase);
        smoothNoteHue = lerp(smoothNoteHue, drive.noteHue, noteEase);
      }
      const noteAge = drive ? Math.max(0, (now - drive.noteAt) / 1000) : 99;
      const wantWarmth = !moving || !heard ? 0 : Math.exp(-noteAge / 2.6) * (0.35 + 0.65 * bloom);
      smoothNoteWarmth += (wantWarmth - smoothNoteWarmth) * (1 - Math.exp(-dtMs / 420));

      // Smooth perceptual OKLCH stage atmosphere, intensity, and medium-gesture moments.
      const wantStage = drive?.stage;
      const stageActive = Boolean(stageFxEnabled && wantStage && wantStage !== "idle");
      const targetStageMix = stageActive ? 1 : 0;
      smoothStageMix += (targetStageMix - smoothStageMix) * (1 - Math.exp(-dt / (stageActive ? 1.4 : 1.8)));
      const rawIntensity = drive?.intensity !== undefined
        ? Math.max(0, Math.min(1, drive.intensity))
        : bloom;
      smoothStageIntensity += (rawIntensity - smoothStageIntensity) * (1 - Math.exp(-dt / (rawIntensity > smoothStageIntensity ? 0.85 : 1.8)));
      const targetVis = resolveStageVisual(wantStage ?? "idle", smoothStageIntensity, beatDownbeat);
      const stageColorEase = 1 - Math.exp(-dt / 1.9);
      curStageAbyssLch = lerpOklch(curStageAbyssLch, targetVis.abyssLch, stageColorEase);
      curStageVeinLch = lerpOklch(curStageVeinLch, targetVis.veinLch, stageColorEase);
      curStageCrestLch = lerpOklch(curStageCrestLch, targetVis.crestLch, stageColorEase);
      curStageAccentLch = lerpOklch(curStageAccentLch, targetVis.accentLch, 1 - Math.exp(-dt / 0.45));
      const stageAbyssRgb = oklchToSrgb(curStageAbyssLch);
      const stageVeinRgb = oklchToSrgb(curStageVeinLch);
      const stageCrestRgb = oklchToSrgb(curStageCrestLch);
      const stageAccentRgb = oklchToSrgb(curStageAccentLch);
      smoothMotion += (targetVis.flowSpeed - smoothMotion) * (1 - Math.exp(-dt / 1.8));
      smoothRelief += (targetVis.reliefDepth - smoothRelief) * (1 - Math.exp(-dt / 1.6));
      smoothHueSpread += (targetVis.hueSpread - smoothHueSpread) * (1 - Math.exp(-dt / 1.8));
      curCalm = Math.max(0.06, Math.min(0.82, curCalm + targetVis.calmBias * smoothStageMix * (1 - Math.exp(-dt * 2))));
      if (moving) {
        const effMotion = lerp(1, smoothMotion, smoothStageMix);
        flowPhase += dt * effMotion;
        contourPhase = (contourPhase + dt * (0.28 + 0.20 * bloom + 0.14 * zone) * effMotion) % (Math.PI * 200);
      }

      if (drive?.moment && drive.moment.serial !== lastMomentSerial) {
        if (lastMomentSerial >= 0 || drive.moment.serial > 0) {
          const spec = MOMENT_SPECS[drive.moment.kind];
          momentWave = {
            age: 0,
            strength: (drive.moment.strength ?? 1) * spec.strength,
            speed: spec.speed,
            duration: spec.duration,
            rgb: oklchToSrgb(spec.hueLch),
          };
        }
        lastMomentSerial = drive.moment.serial;
      }
      momentWave.age += dt;

      swellBuf.fill(0);
      for (let i = 0; i < 3 && i < activeSwells.length; i++) {
        const sw = activeSwells[i];
        swellBuf[i * 4] = sw.x;
        swellBuf[i * 4 + 1] = sw.y;
        swellBuf[i * 4 + 2] = sw.age;
        swellBuf[i * 4 + 3] = moving ? sw.strength : 0;
      }
      woundBuf.fill(0);
      for (let i = 0; i < 4 && i < wounds.length; i++) {
        const wd = wounds[i];
        woundBuf[i * 4] = wd.x;
        woundBuf[i * 4 + 1] = wd.y;
        woundBuf[i * 4 + 2] = wd.radius;
        woundBuf[i * 4 + 3] = wd.severity;
      }

      // Viscous spring-integrated pointer wake chain (zero jumps, silky drag)
      ptrEnergyTarget *= Math.exp(-dt * 2.4);
      ptrSpinTarget *= Math.exp(-dt * 1.8);
      if (ptrTarget.initialized) {
        const leadEase = 1 - Math.exp(-dt * 3.8);
        wakes[0].x = lerp(wakes[0].x, ptrTarget.x, leadEase);
        wakes[0].y = lerp(wakes[0].y, ptrTarget.y, leadEase);
        wakes[0].energy = lerp(wakes[0].energy, ptrEnergyTarget, 1 - Math.exp(-dt * 3.2));
        wakes[0].spin = lerp(wakes[0].spin, ptrSpinTarget, 1 - Math.exp(-dt * 2.6));
        for (let i = 1; i < wakes.length; i++) {
          const prev = wakes[i - 1];
          const follow = 1 - Math.exp(-dt * Math.max(1.2, 3.0 - i * 0.55));
          wakes[i].x = lerp(wakes[i].x, prev.x, follow);
          wakes[i].y = lerp(wakes[i].y, prev.y, follow);
          wakes[i].energy = lerp(wakes[i].energy, prev.energy * 0.8, follow);
          wakes[i].spin = lerp(wakes[i].spin, prev.spin * 0.8, follow);
        }
      }

      for (let i = 0; i < POND_URLS.length; i++) {
        gpu.activeTexture(gpu.TEXTURE0 + i);
        gpu.bindTexture(gpu.TEXTURE_2D, texReady[i] ? gpuTextures[i] : (firstLoadedTex ?? gpuTextures[i]));
      }
      gpu.uniform2f(u.resolution, el.width, el.height);
      gpu.uniform1f(u.time, elapsed);
      gpu.uniform1f(u.flowPhase, flowPhase);
      gpu.uniform1f(u.contourPhase, contourPhase);
      gpu.uniform1f(u.panX, curPanX);
      gpu.uniform1f(u.panVel, moving ? panVel : 0);
      gpu.uniform1f(u.scrollY, curScrollY);
      gpu.uniform1f(u.scrollVel, moving ? scrollVel : 0);
      gpu.uniform1f(u.hasTex, firstLoadedTex ? 1 : 0);
      gpu.uniform3f(u.abyssColor, curAbyss[0], curAbyss[1], curAbyss[2]);
      gpu.uniform3f(u.glowColor, curGlow[0], curGlow[1], curGlow[2]);
      gpu.uniform3f(u.flareColor, curFlare[0], curFlare[1], curFlare[2]);
      gpu.uniform1f(u.calmCenter, curCalm);
      gpu.uniform1f(u.vortex, curVortex);
      gpu.uniform1f(u.surge, moving ? surge : 0);
      gpu.uniform2f(u.wake0, wakes[0].x, wakes[0].y);
      gpu.uniform2f(u.wake1, wakes[1].x, wakes[1].y);
      gpu.uniform2f(u.wake2, wakes[2].x, wakes[2].y);
      gpu.uniform2f(u.wake3, wakes[3].x, wakes[3].y);
      gpu.uniform4f(u.wakeSpin, wakes[0].spin, wakes[1].spin, wakes[2].spin, wakes[3].spin);
      gpu.uniform4f(u.wakeEnergy, wakes[0].energy, wakes[1].energy, wakes[2].energy, wakes[3].energy);
      gpu.uniform2f(u.burstPos, burst.x, burst.y);
      gpu.uniform1f(u.burstAge, burst.age);
      gpu.uniform1f(u.burstPower, moving ? burst.power : 0);
      gpu.uniform1f(u.playEnergy, moving ? smoothEnergy : 0);
      gpu.uniform1f(u.bloom, bloom);
      gpu.uniform1f(u.zone, zone);
      gpu.uniform1f(u.decay, smoothDecay);
      gpu.uniform1f(u.miss, moving ? missPulse : 0);
      gpu.uniform1f(u.sway, moving ? beatSway * (0.42 + 0.58 * bloom) : 0);
      gpu.uniform1f(u.downbeat, beatDownbeat);
      gpu.uniform2f(u.notePos, smoothNoteX, smoothNoteY);
      gpu.uniform1f(u.noteWarmth, moving ? smoothNoteWarmth : 0);
      gpu.uniform1f(u.noteHue, smoothNoteHue);
      gpu.uniform4fv(u.swells, swellBuf);
      gpu.uniform4fv(u.wounds, woundBuf);
      const wakeSum =
        wakes[0].energy + wakes[1].energy + wakes[2].energy + wakes[3].energy +
        Math.abs(wakes[0].spin) + Math.abs(wakes[1].spin) + Math.abs(wakes[2].spin) + Math.abs(wakes[3].spin);
      gpu.uniform4f(u.healWave, healWave.x, healWave.y, healWave.age, moving ? healWave.strength : 0);
      gpu.uniform1f(u.hasWakes, moving && wakeSum > 0.002 ? 1 : 0);
      gpu.uniform1f(u.hasSwells, moving && activeSwells.length > 0 ? 1 : 0);
      gpu.uniform1f(u.hasWounds, wounds.length > 0 ? 1 : 0);
      gpu.uniform1f(u.stageMix, smoothStageMix);
      gpu.uniform1f(u.stageIntensity, smoothStageIntensity);
      gpu.uniform1f(u.stageRelief, smoothRelief);
      gpu.uniform1f(u.stageHueSpread, smoothHueSpread);
      gpu.uniform3f(u.stageAbyss, stageAbyssRgb[0], stageAbyssRgb[1], stageAbyssRgb[2]);
      gpu.uniform3f(u.stageVein, stageVeinRgb[0], stageVeinRgb[1], stageVeinRgb[2]);
      gpu.uniform3f(u.stageCrest, stageCrestRgb[0], stageCrestRgb[1], stageCrestRgb[2]);
      gpu.uniform3f(u.stageAccent, stageAccentRgb[0], stageAccentRgb[1], stageAccentRgb[2]);
      gpu.uniform4f(u.momentWave, momentWave.age, moving && stageFxEnabled ? momentWave.strength : 0, momentWave.speed, momentWave.duration);
      gpu.uniform3f(u.momentColor, momentWave.rgb[0], momentWave.rgb[1], momentWave.rgb[2]);
      gpu.drawArrays(gpu.TRIANGLES, 0, 6);
      painted = true;

      if (moving && gapMs > 0) {
        const workMs = performance.now() - workStart;
        workSamples.push(workMs);
        gapSamples.push(gapMs);
        if (!govWindowAt) govWindowAt = now;
        if (now - govWindowAt >= 3000 && workSamples.length >= 6) {
          const p90 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.9)] ?? 0;
          const pWork = p90(workSamples);
          const pGap = p90(gapSamples);
          workSamples.length = 0;
          gapSamples.length = 0;
          govWindowAt = now;
          const slow = pWork > 16 || (pGap > Math.max(70, targetMs * 1.85));
          if (slow) {
            if (tier > 0) {
              tier -= 1;
              changedSize = true;
              slowWindows = 0;
            } else if ((pWork > 26 || pGap > 210) && ++slowWindows >= 2) {
              degradeToFallback();
              return;
            }
          } else {
            slowWindows = 0;
          }
        }
      }

      if (moving) frame = requestAnimationFrame(paint);
    };

    const start = () => {
      if (!isMoving() && painted && !changedSize) return;
      if (!disposed && !failed && !document.hidden && !suspendedRef.current && !frame) {
        previous = 0;
        frame = requestAnimationFrame(paint);
      }
    };

    const onRenderPref = () => {
      const nextStill = readStillMode();
      if (nextStill === stillPref) return;
      stillPref = nextStill;
      painted = false;
      if (stillPref && frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      start();
    };
    const onStageFxPref = () => {
      const nextFx = readStageFxEnabled();
      if (nextFx === stageFxEnabled) return;
      stageFxEnabled = nextFx;
      painted = false;
      start();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === "guitar-room-render" || event.key === null) onRenderPref();
      if (event.key === STAGE_FX_KEY || event.key === null) onStageFxPref();
    };

    wakeRef.current = (gentleSurge) => {
      if (gentleSurge) surge = Math.min(0.45, surge + 0.16);
      start();
    };
    const wakeFromDrive = () => start();
    const wasLive = waterDriveWakers.size > 0;
    waterDriveWakers.add(wakeFromDrive);
    if (!wasLive) notifyLive();
    transitionRef.current = () => onSceneTransition();
    loadAllPonds(initCfg.heroTex);

    const resized = () => { changedSize = true; start(); };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized);
    resize?.observe(el);
    if (!resize) window.addEventListener("resize", resized);
    const visibility = () => {
      if (document.hidden) { cancelAnimationFrame(frame); frame = 0; previous = 0; }
      else start();
    };
    const lost = (event: Event) => {
      event.preventDefault();
      failed = true;
      cancelAnimationFrame(frame);
      frame = 0;
      waterDriveWakers.delete(wakeFromDrive);
      if (waterDriveWakers.size === 0) notifyLive();
      setFallback(true);
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("keydown", onKeyDown, { passive: true });
    window.addEventListener("guitar-room-render-change", onRenderPref);
    window.addEventListener(STAGE_FX_EVENT, onStageFxPref);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", visibility);
    motion?.addEventListener("change", start);
    el.addEventListener("webglcontextlost", lost);

    start();

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      wakeRef.current = () => undefined;
      waterDriveWakers.delete(wakeFromDrive);
      if (waterDriveWakers.size === 0) notifyLive();
      transitionRef.current = null;
      resize?.disconnect();
      if (!resize) window.removeEventListener("resize", resized);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("guitar-room-render-change", onRenderPref);
      window.removeEventListener(STAGE_FX_EVENT, onStageFxPref);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", visibility);
      motion?.removeEventListener("change", start);
      el.removeEventListener("webglcontextlost", lost);
      release();
    };
  }, []);

  if (fallback) {
    return <div className={`abyssal-water-fallback is-${scene}`} aria-hidden="true" />;
  }

  return (
    <canvas
      ref={canvasRef}
      className={`abyssal-water is-${scene} ${suspended ? "is-suspended" : ""}`}
      aria-hidden="true"
    />
  );
}
