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
import { LagoonRenderer, lagoonContext, type Splat, type Stroke } from "./abyssal/renderer";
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
  vortex: number; // slow eddy around the centre (strongest behind Home's circle-of-fifths tree)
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
    const gpu = lagoonContext(el);
    if (!gpu) {
      setFallback(true);
      return;
    }
    let lagoon: LagoonRenderer;
    try {
      lagoon = new LagoonRenderer(gpu);
    } catch {
      setFallback(true);
      return;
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

    // Hands in the water: pushes gathered since the last step of the current, then handed to it once.
    let splats: Splat[] = [];
    let stroke: Stroke | null = null;
    let lastPtr: { x: number; y: number; at: number } | null = null;
    let handsAt = -Infinity;
    let splashes = 0;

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

    // All seven pond photographs go to the GPU once, the initial scene's hero first.
    const loadAllPonds = (heroIdx: number) => {
      const order = [heroIdx, ...POND_URLS.map((_, i) => i).filter((i) => i !== heroIdx)];
      for (const idx of order) {
        void loadImg(POND_URLS[idx]).then((img) => {
          if (disposed) return;
          if (gpu.isContextLost()) return;
          lagoon.setPhoto(idx, img);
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
      const from = lastPtr;
      lastPtr = { x, y, at: now };
      if (!from || now - from.at > 160) return; // came back from elsewhere: nothing was dragged through
      const dist = Math.hypot(x - from.x, y - from.y);
      if (dist < 1e-4) return;
      // Water follows the hand at a fraction of its pace and never faster than it can look calm.
      const pace = dist / Math.max(0.008, (now - from.at) / 1000);
      const speed = Math.min(0.34, pace * 0.26);
      const next: Stroke = {
        fromX: stroke?.fromX ?? from.x, fromY: stroke?.fromY ?? from.y, toX: x, toY: y,
        vx: ((x - from.x) / dist) * speed, vy: ((y - from.y) / dist) * speed,
        radius: 0.085, stir: Math.min(0.42, 0.05 + pace * 0.22),
      };
      stroke = next;
      handsAt = now;
      start();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (suspendedRef.current) return;
      const [x, y] = toAspectPos(event.clientX, event.clientY);
      // A drop: it turns the water where it lands, one way and then the other.
      const turn = ++splashes % 2 ? 1 : -1;
      splats.push({ x, y, radius: 0.13, swirl: 0.20 * turn, outward: 0.10, stir: 0.55 });
      surge = Math.min(0.45, surge + 0.06);
      handsAt = performance.now();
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
    // Slow water glides at 30 fps; a hand in it, or a change of place, gets the display's own pace.
    const QUALITY = [
      { maxEdge: 480, pond: 1, handsFps: 24, flowFps: 20 },
      { maxEdge: 760, pond: 1, handsFps: 30, flowFps: 30 },
      { maxEdge: 1120, pond: 0.85, handsFps: 60, flowFps: 30 },
      { maxEdge: 1600, pond: 0.75, handsFps: 60, flowFps: 30 },
    ] as const;
    let tier = 2; // the sharpest picture is earned, once the GPU has shown there is room for it
    let struggled = false;
    let govWindowAt = 0;
    let slowWindows = 0;
    let lateWindows = 0;
    const workSamples: number[] = [];
    const gapSamples: number[] = []; // in frames: 1 is on time
    const gpuSamples: number[] = [];

    const degradeToFallback = () => {
      failed = true;
      cancelAnimationFrame(frame);
      frame = 0;
      waterDriveWakers.delete(wakeFromDrive);
      if (waterDriveWakers.size === 0) notifyLive();
      lagoon.dispose();
      gpu.getExtension("WEBGL_lose_context")?.loseContext();
      setFallback(true);
    };

    const paint = (now: number) => {
      frame = 0;
      if (disposed || failed || document.hidden || gpu.isContextLost() || suspendedRef.current) return;
      const moving = isMoving();
      const q = QUALITY[tier];
      const hands =
        now - handsAt < 1600 ||
        Math.abs(panVel) > 0.015 ||
        Math.abs(scrollVel) > 0.015 ||
        surge > 0.14;
      const targetFps = hands ? q.handsFps : q.flowFps;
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
        const scale = Math.min(1, q.maxEdge / longEdge);
        el.width = Math.max(1, Math.round(rect.width * scale));
        el.height = Math.max(1, Math.round(rect.height * scale));
        try {
          lagoon.resize(el.width, el.height, q.pond);
        } catch {
          degradeToFallback();
          return;
        }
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
            splats.push({ x: target.x, y: target.y, radius: 0.16, swirl: 0.05, outward: 0, stir: 0.22 });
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
        // Notes turn the water softly where they bloom; heard beats only ever touch the light.
        splats.push({ x: next.x, y: next.y, radius: 0.24, swirl: 0.045 * next.strength * (++splashes % 2 ? 1 : -1), outward: 0, stir: 0.10 * next.strength });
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

      const drift: [number, number] = [
        curPanX * 0.54 + Math.sin(elapsed * 0.028) * 0.09 + elapsed * 0.0045,
        -curScrollY * 0.16 + Math.cos(elapsed * 0.023) * 0.07 - elapsed * 0.0025,
      ];
      const pace = lerp(1, smoothMotion, smoothStageMix);
      if (moving) {
        const taken = lagoon.advance(dt, {
          flow: (0.021 + 0.015 * bloom + 0.012 * zone) * pace,
          vein: (0.0056 + 0.0042 * bloom) * pace,
          thickness: 2.6,
          eddy: { spin: 0.034 * curVortex * pace, radius: 0.52 },
          calm: curCalm,
          // Changing place drags the whole lagoon along, and it keeps rolling a moment after.
          push: [-panVel * 0.020, scrollVel * 0.016],
          splats,
          stroke,
          period: 46 / (0.75 + 0.35 * pace + 0.35 * bloom),
        });
        if (taken) { splats = []; stroke = null; }
      }
      const edge = smoothStageMix * smoothStageIntensity;
      lagoon.grow({
        time: elapsed,
        drift,
        depth: Math.min(1, 0.16 + bloom * 0.58 + zone * 0.44 + edge * 0.34),
        contour: contourPhase,
      });
      lagoon.light({
        uTime: elapsed,
        uFlowPhase: flowPhase,
        uContour: contourPhase,
        abyssColor: curAbyss,
        glowColor: curGlow,
        flareColor: curFlare,
        calmCenter: curCalm,
        surge: moving ? surge : 0,
        panVel: moving ? panVel : 0,
        scrollVel: moving ? scrollVel : 0,
        playEnergy: moving ? smoothEnergy : 0,
        bloom,
        zone,
        decay: smoothDecay,
        miss: moving ? missPulse : 0,
        sway: moving ? beatSway * (0.42 + 0.58 * bloom) : 0,
        downbeat: beatDownbeat,
        notePos: [smoothNoteX, smoothNoteY],
        noteWarmth: moving ? smoothNoteWarmth : 0,
        noteHue: smoothNoteHue,
        swells: swellBuf,
        wounds: woundBuf,
        healWave: [healWave.x, healWave.y, healWave.age, moving ? healWave.strength : 0],
        stageMix: smoothStageMix,
        stageIntensity: smoothStageIntensity,
        stageRelief: smoothRelief,
        stageHueSpread: smoothHueSpread,
        stageAbyss: stageAbyssRgb,
        stageVein: stageVeinRgb,
        stageCrest: stageCrestRgb,
        stageAccent: stageAccentRgb,
        momentWave: [momentWave.age, moving && stageFxEnabled ? momentWave.strength : 0, momentWave.speed, momentWave.duration],
        momentColor: momentWave.rgb,
      });
      painted = true;

      if (moving && gapMs > 0) {
        const workMs = performance.now() - workStart;
        workSamples.push(workMs);
        gapSamples.push(gapMs / targetMs);
        if (lagoon.gpuMs !== null) gpuSamples.push(lagoon.gpuMs);
        if (!govWindowAt) govWindowAt = now;
        if (now - govWindowAt >= 3000 && workSamples.length >= 6) {
          const p90 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.9)] ?? 0;
          const pWork = p90(workSamples);
          const pGap = p90(gapSamples);
          workSamples.length = 0;
          gapSamples.length = 0;
          govWindowAt = now;
          const pGpu = gpuSamples.length >= 6 ? p90(gpuSamples) : null;
          gpuSamples.length = 0;
          const late = pGap > 1.7;
          lateWindows = late ? lateWindows + 1 : 0; // one hitch while something loads is not a slow machine
          const slow = pWork > 16 || lateWindows >= 2 || (pGpu !== null && pGpu > 11);
          if (slow) {
            if (tier > 0) {
              tier -= 1;
              struggled = true;
              changedSize = true;
              slowWindows = 0;
              lateWindows = 0;
            } else if ((pWork > 26 || pGap > 4.2) && ++slowWindows >= 2) {
              degradeToFallback();
              return;
            }
          } else {
            slowWindows = 0;
            if (!struggled && !late && pGpu !== null && pGpu < 4.5 && tier < QUALITY.length - 1) {
              tier += 1;
              changedSize = true;
            }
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
      lagoon.dispose();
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
