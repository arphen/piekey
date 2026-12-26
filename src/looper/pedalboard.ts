import { directMonitorGain, subscribeAudioVolume } from "../audio/volume";
import {
  ampLatencySamples,
  buildAmp,
  buildCompressor,
  buildPhaser,
  buildSpace,
  buildTremolo,
  buildWah,
  type AmpSettings,
  type FxStage,
  type SpaceSettings,
} from "./fxBlocks";
import { loopFromSecondPass } from "./dsp";
import {
  clamp,
  dbToGain,
  makeSoftLimiterCurve,
  monoPanTrim,
  REVERB_PREDELAY_S,
  reverbIrBuffer,
  reverbWetGain,
  smoothParam,
  type CabType,
  type DriveType,
  type ReverbType,
} from "./fxDsp";
import { DELAY_DIVISIONS, defaultLayerFx, delayDivisionBeats, TONE_PRESETS, type DelayDivision, type InputChannelMode, type LayerFx } from "./presets";
import {
  buildVocalBoardGraph,
  defaultVocalBoardState,
  enterFade,
  releaseFade,
  vocalLatencySamples,
  vocalTopologyKey,
  type BuiltVocalGraph,
  type VocalBoardState,
} from "./vocalboard";

export type { CabType, DriveType, ReverbType } from "./fxDsp";

// Real-time low-latency guitar & vocal headphone monitor + stompbox pedalboard for Piekey's looper.
// Runs on a dedicated `latencyHint: "interactive"` AudioContext (~6–12 ms on an audio interface)
// with synchronous graph initialization (zero race conditions), smooth live AudioParam updates
// (zero audio dropouts when moving sliders), and dedicated Guitar FX & Vocal FX signal chains.
//
// Printing a take splits the board in two. The tone (compressor, wah, amp, EQ, tremolo, phaser) is baked
// into the audio by `renderPedalboardOffline`; the space (chorus, echo, reverb) becomes the track's own
// effects through `printedTrackFx`, so it stays in stereo and can still be changed afterwards.

export type MonitorMode = "off" | "live" | "rec";
export type RigTarget = "auto" | "guitar" | "vocal";
export type DelayMode = "tape" | "pingpong";
export type MonitorRuntimeState = "off" | "standby" | "suspended" | "active";

export interface MonitorSettings {
  mode: MonitorMode;
  /** Headphone monitor output volume (0..1.5) — NEVER printed to recorded tracks! */
  level: number;
  /** Clean preamp input trim (-12..+18 dB) before live effects. */
  inputGainDb: number;
  /** Stereo pan (-1..+1, 0 = centered in both ears). */
  pan: number;
  /** Live Dry / FX blend (0 = pure dry direct monitor, 100 = full FX rig). */
  fxMix: number;
  /** Which FX chain processes live headphones: Auto (Ch 1 Guitar / Ch 2 Vocal), Guitar, or Vocal. */
  rigTarget: RigTarget;
}

export type MonitorSettingsPatch = Partial<MonitorSettings>;

export interface MonitorMeters {
  input: number; // 0..1 pre-FX input level
  output: number; // 0..1 post-FX monitor output level
  clipping: boolean;
  latencyMs: number;
  state: MonitorRuntimeState;
  activeRig: "guitar" | "vocal";
}

export interface PedalboardState {
  enabled: boolean;
  comp: { on: boolean; amount: number }; // 0..100
  drive: { on: boolean; type: DriveType; gain: number; tone: number; cab: CabType };
  wah: { on: boolean; depth: number; sensitivity: number }; // 0..100
  phaser: { on: boolean; rate: number; depth: number }; // 0..100
  chorus: { on: boolean; depth: number; rate: number }; // 0..100
  tremolo: { on: boolean; depth: number; rate: number }; // 0..100
  delay: { on: boolean; mix: number; feedback: number; div: DelayDivision; mode: DelayMode };
  reverb: { on: boolean; mix: number; type: ReverbType }; // 0..100
  eq: { bass: number; mid: number; treble: number }; // -10..+10 dB
  level: number; // 0..1.5 (legacy compat; live monitor uses MonitorSettings.level)
}

export interface PedalboardPatch {
  enabled?: boolean;
  comp?: Partial<PedalboardState["comp"]>;
  drive?: Partial<PedalboardState["drive"]>;
  wah?: Partial<PedalboardState["wah"]>;
  phaser?: Partial<PedalboardState["phaser"]>;
  chorus?: Partial<PedalboardState["chorus"]>;
  tremolo?: Partial<PedalboardState["tremolo"]>;
  delay?: Partial<PedalboardState["delay"]>;
  reverb?: Partial<PedalboardState["reverb"]>;
  eq?: Partial<PedalboardState["eq"]>;
  level?: number;
}

export interface PedalboardPreset {
  id: string;
  label: string;
  /** One word for the preset key. */
  short: string;
  description: string;
  state: PedalboardState;
}

export const PEDAL_DESCRIPTIONS = {
  comp: "Evens out your picking and holds notes longer.",
  drive: "Tube warmth, overdrive, crunch or fuzz, played through the amp's speaker.",
  wah: "A wah driven by your pick: dig in to open it.",
  phaser: "Four-stage sweep, turning between both ears.",
  chorus: "Two gently detuned voices, one per ear.",
  tremolo: "Pulsing amp volume.",
  delay: "Tape echo or stereo ping-pong, locked to the tempo.",
  reverb: "Room, plate, spring tank or concert hall.",
} as const;

export function defaultMonitorSettings(): MonitorSettings {
  return {
    mode: "off",
    level: 0.92,
    inputGainDb: 0,
    pan: 0,
    fxMix: 100,
    rigTarget: "auto",
  };
}

export function mergeMonitorPatch(cur: MonitorSettings, patch: MonitorSettingsPatch): MonitorSettings {
  const mode = patch.mode === "off" || patch.mode === "live" || patch.mode === "rec" ? patch.mode : cur.mode;
  const rigTarget =
    patch.rigTarget === "auto" || patch.rigTarget === "guitar" || patch.rigTarget === "vocal"
      ? patch.rigTarget
      : cur.rigTarget;
  return {
    mode,
    level: clamp(patch.level ?? cur.level, 0, 1.5),
    inputGainDb: clamp(patch.inputGainDb ?? cur.inputGainDb, -12, 18),
    pan: clamp(patch.pan ?? cur.pan, -1, 1),
    fxMix: clamp(Math.round(patch.fxMix ?? cur.fxMix), 0, 100),
    rigTarget,
  };
}

export function defaultPedalboardState(): PedalboardState {
  return {
    enabled: true,
    comp: { on: false, amount: 35 },
    drive: { on: false, type: "od", gain: 44, tone: 58, cab: "combo" },
    wah: { on: false, depth: 62, sensitivity: 58 },
    phaser: { on: false, rate: 36, depth: 60 },
    chorus: { on: false, depth: 50, rate: 34 },
    tremolo: { on: false, depth: 58, rate: 48 },
    delay: { on: false, mix: 32, feedback: 40, div: "1/8.", mode: "tape" },
    reverb: { on: true, mix: 22, type: "room" },
    eq: { bass: 0, mid: 0, treble: 0 },
    level: 0.92,
  };
}

export const PEDALBOARD_PRESETS: readonly PedalboardPreset[] = [
  {
    id: "clean-studio",
    label: "Clean Studio",
    short: "Clean",
    description: "Open, sparkling clean amp with a touch of sustain and studio plate",
    state: {
      ...defaultPedalboardState(),
      comp: { on: true, amount: 38 },
      drive: { on: false, type: "warm", gain: 22, tone: 62, cab: "combo" },
      reverb: { on: true, mix: 28, type: "plate" },
      eq: { bass: 0.5, mid: 0, treble: 0.5 },
    },
  },
  {
    id: "blues-od",
    label: "Blues OD",
    short: "Blues",
    description: "Overdrive that cleans up when you pick softly, 1×12 combo and spring",
    state: {
      ...defaultPedalboardState(),
      drive: { on: true, type: "od", gain: 42, tone: 55, cab: "combo" },
      reverb: { on: true, mix: 24, type: "spring" },
      eq: { bass: 0.5, mid: 1, treble: 0 },
    },
  },
  {
    id: "classic-crunch",
    label: "British Crunch",
    short: "Crunch",
    description: "Tight, chewy rhythm crunch through a closed 4×12",
    state: {
      ...defaultPedalboardState(),
      drive: { on: true, type: "crunch", gain: 52, tone: 56, cab: "stack" },
      reverb: { on: true, mix: 16, type: "room" },
      eq: { bass: 1, mid: 1, treble: 0.5 },
    },
  },
  {
    id: "fuzz-lead",
    label: "Fuzz Lead",
    short: "Lead",
    description: "Thick singing fuzz through a 4×12 with tape echo behind it",
    state: {
      ...defaultPedalboardState(),
      drive: { on: true, type: "fuzz", gain: 62, tone: 50, cab: "stack" },
      delay: { on: true, mix: 24, feedback: 38, div: "1/8.", mode: "tape" },
      reverb: { on: true, mix: 22, type: "plate" },
      eq: { bass: 0, mid: 2, treble: 0 },
    },
  },
  {
    id: "funk-wah",
    label: "Funk Auto-Wah",
    short: "Funk",
    description: "Pick-driven wah into a clean amp: dig in and it quacks",
    state: {
      ...defaultPedalboardState(),
      comp: { on: true, amount: 34 },
      wah: { on: true, depth: 66, sensitivity: 60 },
      drive: { on: false, type: "warm", gain: 22, tone: 62, cab: "combo" },
      reverb: { on: true, mix: 14, type: "room" },
      eq: { bass: 0, mid: 0, treble: 1 },
    },
  },
  {
    id: "psych-phaser",
    label: "Phaser Swirl",
    short: "Phaser",
    description: "Slow four-stage phaser turning around your head, with ping-pong echo",
    state: {
      ...defaultPedalboardState(),
      drive: { on: false, type: "od", gain: 32, tone: 60, cab: "combo" },
      phaser: { on: true, rate: 30, depth: 72 },
      delay: { on: true, mix: 26, feedback: 40, div: "1/8.", mode: "pingpong" },
      reverb: { on: true, mix: 26, type: "plate" },
      eq: { bass: 0, mid: 0.5, treble: 0 },
    },
  },
  {
    id: "dreamy-chorus",
    label: "Dreamy Chorus",
    short: "Chorus",
    description: "Wide, slow chorus drifting into ping-pong echo and a concert hall",
    state: {
      ...defaultPedalboardState(),
      comp: { on: true, amount: 34 },
      chorus: { on: true, depth: 62, rate: 26 },
      delay: { on: true, mix: 28, feedback: 44, div: "1/8.", mode: "pingpong" },
      reverb: { on: true, mix: 46, type: "hall" },
      eq: { bass: -0.5, mid: -0.5, treble: 0 },
    },
  },
  {
    id: "surf-tremolo",
    label: "Surf Spring",
    short: "Surf",
    description: "Bright clean amp, deep tremolo and a dripping spring tank",
    state: {
      ...defaultPedalboardState(),
      comp: { on: true, amount: 22 },
      drive: { on: false, type: "warm", gain: 22, tone: 64, cab: "combo" },
      tremolo: { on: true, depth: 62, rate: 66 },
      reverb: { on: true, mix: 46, type: "spring" },
      eq: { bass: 0, mid: 0, treble: 0.5 },
    },
  },
];

export function countActivePedals(s: PedalboardState): number {
  if (!s.enabled) return 0;
  let n = 0;
  if (s.comp.on) n++;
  if (s.drive.on) n++;
  if (s.wah.on) n++;
  if (s.phaser.on) n++;
  if (s.chorus.on) n++;
  if (s.tremolo.on) n++;
  if (s.delay.on) n++;
  if (s.reverb.on) n++;
  return n;
}

export function hasPedalProcessing(s: PedalboardState): boolean {
  if (!s.enabled) return false;
  if (countActivePedals(s) > 0 || ampOn(s)) return true;
  return Math.abs(s.eq.bass) > 0.25 || Math.abs(s.eq.mid) > 0.25 || Math.abs(s.eq.treble) > 0.25;
}

export function mergePedalboardPatch(cur: PedalboardState, patch: PedalboardPatch): PedalboardState {
  const validDrive = (t: unknown): t is DriveType =>
    t === "warm" || t === "od" || t === "crunch" || t === "fuzz";
  const validCab = (c: unknown): c is CabType =>
    c === "combo" || c === "stack" || c === "direct";
  const validDelayMode = (m: unknown): m is DelayMode => m === "tape" || m === "pingpong";
  const validDiv = (d: unknown): d is DelayDivision => DELAY_DIVISIONS.some((x) => x.id === d);
  const validReverb = (r: unknown): r is ReverbType =>
    r === "room" || r === "plate" || r === "spring" || r === "hall";

  return {
    enabled: patch.enabled ?? cur.enabled,
    comp: {
      on: patch.comp?.on ?? cur.comp.on,
      amount: clamp(patch.comp?.amount ?? cur.comp.amount, 0, 100),
    },
    drive: {
      on: patch.drive?.on ?? cur.drive.on,
      type: validDrive(patch.drive?.type) ? patch.drive.type : cur.drive.type,
      gain: clamp(patch.drive?.gain ?? cur.drive.gain, 0, 100),
      tone: clamp(patch.drive?.tone ?? cur.drive.tone, 0, 100),
      cab: validCab(patch.drive?.cab) ? patch.drive.cab : cur.drive.cab,
    },
    wah: {
      on: patch.wah?.on ?? cur.wah.on,
      depth: clamp(patch.wah?.depth ?? cur.wah.depth, 0, 100),
      sensitivity: clamp(patch.wah?.sensitivity ?? cur.wah.sensitivity, 0, 100),
    },
    phaser: {
      on: patch.phaser?.on ?? cur.phaser.on,
      rate: clamp(patch.phaser?.rate ?? cur.phaser.rate, 0, 100),
      depth: clamp(patch.phaser?.depth ?? cur.phaser.depth, 0, 100),
    },
    chorus: {
      on: patch.chorus?.on ?? cur.chorus.on,
      depth: clamp(patch.chorus?.depth ?? cur.chorus.depth, 0, 100),
      rate: clamp(patch.chorus?.rate ?? cur.chorus.rate, 0, 100),
    },
    tremolo: {
      on: patch.tremolo?.on ?? cur.tremolo.on,
      depth: clamp(patch.tremolo?.depth ?? cur.tremolo.depth, 0, 100),
      rate: clamp(patch.tremolo?.rate ?? cur.tremolo.rate, 0, 100),
    },
    delay: {
      on: patch.delay?.on ?? cur.delay.on,
      mix: clamp(patch.delay?.mix ?? cur.delay.mix, 0, 100),
      feedback: clamp(patch.delay?.feedback ?? cur.delay.feedback, 0, 88),
      div: validDiv(patch.delay?.div) ? patch.delay.div : cur.delay.div,
      mode: validDelayMode(patch.delay?.mode) ? patch.delay.mode : cur.delay.mode,
    },
    reverb: {
      on: patch.reverb?.on ?? cur.reverb.on,
      mix: clamp(patch.reverb?.mix ?? cur.reverb.mix, 0, 100),
      type: validReverb(patch.reverb?.type) ? patch.reverb.type : cur.reverb.type,
    },
    eq: {
      bass: clamp(patch.eq?.bass ?? cur.eq.bass, -10, 10),
      mid: clamp(patch.eq?.mid ?? cur.eq.mid, -10, 10),
      treble: clamp(patch.eq?.treble ?? cur.eq.treble, -10, 10),
    },
    level: clamp(patch.level ?? cur.level, 0, 1.5),
  };
}

// Device-local persistence
const PEDALBOARD_KEY = "guitar-looper-pedalboard-v1";
const MONITOR_MODE_KEY = "guitar-looper-monitor-mode";
const MONITOR_SETTINGS_KEY = "guitar-looper-monitor-v1";
const PRINT_PEDALS_KEY = "guitar-looper-print-pedals";

export function loadPedalboardState(): PedalboardState {
  const base = defaultPedalboardState();
  try {
    const raw = localStorage.getItem(PEDALBOARD_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as PedalboardPatch | null;
    return parsed && typeof parsed === "object" ? mergePedalboardPatch(base, parsed) : base;
  } catch {
    return base;
  }
}

export function savePedalboardState(state: PedalboardState): void {
  try {
    localStorage.setItem(PEDALBOARD_KEY, JSON.stringify(state));
  } catch {
    // preference only
  }
}

export function loadMonitorMode(): MonitorMode {
  try {
    const raw = localStorage.getItem(MONITOR_MODE_KEY);
    if (raw === "live" || raw === "rec" || raw === "off") return raw;
    return "off";
  } catch {
    return "off";
  }
}

export function saveMonitorMode(mode: MonitorMode): void {
  try {
    localStorage.setItem(MONITOR_MODE_KEY, mode);
  } catch {
    // preference only
  }
}

export function loadMonitorSettings(): MonitorSettings {
  const base = { ...defaultMonitorSettings(), mode: loadMonitorMode() };
  try {
    const raw = localStorage.getItem(MONITOR_SETTINGS_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as MonitorSettingsPatch | null;
    return parsed && typeof parsed === "object" ? mergeMonitorPatch(base, parsed) : base;
  } catch {
    return base;
  }
}

export function saveMonitorSettings(settings: MonitorSettings): void {
  saveMonitorMode(settings.mode);
  try {
    localStorage.setItem(MONITOR_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // preference only
  }
}

export function loadPrintPedals(): boolean {
  try {
    const raw = localStorage.getItem(PRINT_PEDALS_KEY);
    if (raw === null) return true;
    return raw === "1" || raw === "true";
  } catch {
    return true;
  }
}

export function savePrintPedals(enabled: boolean): void {
  try {
    localStorage.setItem(PRINT_PEDALS_KEY, enabled ? "1" : "0");
  } catch {
    // preference only
  }
}

/** Structural key: changes ONLY when nodes must be rewired (never on knob drags!). */
export function pedalTopologyKey(s: PedalboardState): string {
  if (!s.enabled) return "bypass";
  return [
    s.comp.on ? "C" : "",
    s.wah.on ? "W" : "",
    ampOn(s) ? `D:${s.drive.on ? s.drive.type : "clean"}:${s.drive.cab}` : "",
    s.phaser.on ? "P" : "",
    s.tremolo.on ? "T" : "",
    s.chorus.on ? "H" : "",
    s.delay.on ? `E:${s.delay.mode}` : "",
    s.reverb.on ? `R:${s.reverb.type}` : "",
  ].join("|");
}

/** The amp runs whenever a speaker is chosen; "Direct" without drive leaves the guitar untouched. */
function ampOn(s: PedalboardState): boolean {
  return s.drive.on || s.drive.cab !== "direct";
}

function ampSettings(s: PedalboardState): AmpSettings {
  return { drive: s.drive.on ? s.drive : null, cab: s.drive.cab };
}

function boardLatencySamples(s: PedalboardState): number {
  return s.enabled && ampOn(s) ? ampLatencySamples(ampSettings(s)) : 0;
}

function spaceSettings(s: PedalboardState, bpm: number): SpaceSettings {
  return {
    chorus: s.chorus.on ? s.chorus : null,
    echo: s.delay.on
      ? {
          seconds: (60 / Math.max(40, bpm)) * delayDivisionBeats(s.delay.div),
          feedback: s.delay.feedback,
          mix: s.delay.mix,
          pingPong: s.delay.mode === "pingpong",
        }
      : null,
  };
}

/** The board's chorus, echo and reverb as effects of the recorded track (`share` 0..1 = monitor FX mix). */
export function printedTrackFx(s: PedalboardState, share = 1): LayerFx {
  const fx = defaultLayerFx("clean");
  if (!s.enabled) return fx;
  const k = clamp(share, 0, 1);
  if (s.chorus.on) {
    fx.chorus = Math.round(s.chorus.depth * k);
    fx.chorusRate = s.chorus.rate;
  }
  if (s.delay.on) {
    fx.delay = Math.round(s.delay.mix * k);
    fx.delayFeedback = s.delay.feedback;
    fx.delayDiv = s.delay.div;
    fx.pingPong = s.delay.mode === "pingpong";
  }
  if (s.reverb.on) {
    fx.reverb = Math.round(s.reverb.mix * k);
    fx.reverbType = s.reverb.type;
  }
  return fx;
}

interface BuiltPedalGraph {
  update(state: PedalboardState, bpm: number): void;
  /** Fades in over a graph that is being released, once the first sound is through (`lateS`). */
  enter(lateS: number): void;
  /** Fades out, then lets go of the nodes, so a pedal can be switched while a note rings. */
  release(lateS: number): void;
  dispose(): void;
}

/**
 * Build the guitar chain on any BaseAudioContext: compressor, wah, amp, EQ, tremolo, phaser, then chorus,
 * echo and reverb in stereo. `.update(state, bpm)` moves parameters only; rewiring is the caller's choice
 * by `pedalTopologyKey`. `toneOnly` stops before the stereo effects, for printing.
 */
export function buildPedalboardGraph(
  ctx: BaseAudioContext,
  inputMono: AudioNode,
  outputDest: AudioNode,
  initial: PedalboardState,
  initialBpm: number,
  startAt = 0,
  toneOnly = false,
): BuiltPedalGraph {
  const stages: { update(s: PedalboardState, bpm: number): void; dispose(): void }[] = [];
  const nodes: AudioNode[] = [];
  const track = <T extends AudioNode>(n: T): T => {
    nodes.push(n);
    return n;
  };
  // Q of a high-pass counts in dB: -3.01 is flat down to the corner
  const filter = (type: BiquadFilterType, hz: number, q = -3.01) => {
    const f = track(ctx.createBiquadFilter());
    f.type = type;
    f.frequency.value = hz;
    f.Q.value = q;
    return f;
  };

  const input = filter("highpass", 55);
  inputMono.connect(input);
  let cur: AudioNode = input;
  const add = <S,>(stage: FxStage<S>, read: (s: PedalboardState, bpm: number) => S) => {
    cur.connect(stage.input);
    cur = stage.output;
    stages.push({ update: (s, bpm) => stage.update(read(s, bpm)), dispose: () => stage.dispose() });
  };

  let settle: ((s: PedalboardState) => void) | null = null;
  if (initial.enabled) {
    if (initial.comp.on) add(buildCompressor(ctx, initial.comp), (s) => s.comp);
    if (initial.wah.on) add(buildWah(ctx, initial.wah), (s) => s.wah);
    if (ampOn(initial)) add(buildAmp(ctx, ampSettings(initial)), ampSettings);

    // Always wired, so EQ drags never rebuild anything
    const low = filter("lowshelf", 165);
    const mid = filter("peaking", 750, 0.8);
    const high = filter("highshelf", 2800);
    low.gain.value = initial.eq.bass;
    mid.gain.value = initial.eq.mid;
    high.gain.value = initial.eq.treble;
    cur.connect(low);
    low.connect(mid);
    mid.connect(high);
    cur = high;

    if (initial.tremolo.on) add(buildTremolo(ctx, initial.tremolo, startAt), (s) => s.tremolo);
    if (initial.phaser.on) add(buildPhaser(ctx, initial.phaser, startAt, toneOnly), (s) => s.phaser);

    let wet: GainNode | null = null;
    if (!toneOnly) {
      if (initial.chorus.on || initial.delay.on) add(buildSpace(ctx, spaceSettings(initial, initialBpm), startAt), spaceSettings);
      if (initial.reverb.on && typeof ctx.createConvolver === "function") {
        const sum = track(ctx.createGain());
        const gap = track(ctx.createDelay(0.1));
        gap.delayTime.value = REVERB_PREDELAY_S[initial.reverb.type];
        const conv = track(ctx.createConvolver());
        conv.normalize = false;
        conv.buffer = reverbIrBuffer(ctx, initial.reverb.type);
        wet = track(ctx.createGain());
        wet.gain.value = reverbWetGain(initial.reverb.mix);
        cur.connect(sum);
        cur.connect(gap);
        gap.connect(conv);
        conv.connect(wet);
        wet.connect(sum);
        cur = sum;
      }
    }

    settle = (s) => {
      const now = ctx.currentTime;
      smoothParam(low.gain, s.eq.bass, now);
      smoothParam(mid.gain, s.eq.mid, now);
      smoothParam(high.gain, s.eq.treble, now);
      if (wet) smoothParam(wet.gain, reverbWetGain(s.reverb.mix), now, 0.02);
    };
  }

  // A printed guitar plays through its track's "clean" tone strip; invert that gentle EQ here so live
  // headphone tone and printed playback match 1:1 (mirroring buildVocalBoardGraph's voice compensation).
  if (toneOnly) {
    const strip = TONE_PRESETS.clean;
    const invLow = filter("lowshelf", strip.lowShelfHz);
    invLow.gain.value = -strip.lowShelfDb;
    const invMid = filter("peaking", strip.midHz, strip.midQ);
    invMid.gain.value = -strip.midDb;
    const invHigh = filter("highshelf", strip.highHz);
    invHigh.gain.value = -strip.highDb;
    cur.connect(invLow);
    invLow.connect(invMid);
    invMid.connect(invHigh);
    cur = invHigh;
  }

  // Transparent safety ceiling (100% linear below 0.76)
  const safety = track(ctx.createWaveShaper());
  safety.curve = makeSoftLimiterCurve();
  const fade = track(ctx.createGain());
  cur.connect(safety);
  safety.connect(fade);
  fade.connect(outputDest);

  const dispose = () => {
    for (const s of stages) s.dispose();
    for (const n of nodes) {
      try { n.disconnect(); } catch { /* ignore */ }
    }
  };
  return {
    update(state, bpm) {
      for (const s of stages) s.update(state, bpm);
      settle?.(state);
    },
    enter: (lateS) => enterFade(ctx, fade.gain, lateS),
    release: (lateS) => releaseFade(ctx, fade.gain, lateS, () => {
      try { inputMono.disconnect(input); } catch { /* ignore */ }
      dispose();
    }),
    dispose,
  };
}

interface SinkableAudioContext extends AudioContext {
  setSinkId?(id: string): Promise<void>;
}

/**
 * Dedicated ultra-low-latency (`latencyHint: "interactive"`) headphone monitor supporting BOTH
 * the Guitar Effects pedalboard AND the Vocal Effects studio rack!
 *
 * Key reliability fixes:
 * 1. Synchronous AudioGraph setup BEFORE any async `setSinkId`/`resume` so monitor controls
 *    never race or stall with null nodes!
 * 2. Smooth AudioParam updates (`setTargetAtTime`) for all monitor adjustments (Level, Input Gain,
 *    Pan, Dry/FX Blend, Mute) and all Guitar/Vocal knob drags — zero graph teardown or audio dropouts!
 * 3. Mono-safe & 2i2-aware channel routing: never silences a 1-channel mic when Ch 2 is picked,
 *    and automatically follows the louder channel in Auto mode without bleeding an open mic into fuzz!
 * 4. Automatic user-gesture wake recovery + live input/output meters and runtime state reporting.
 */
/** Not running but able to: "suspended", or "interrupted" as iOS leaves it after a call. */
const asleep = (ctx: AudioContext) => ctx.state !== "running" && ctx.state !== "closed";

export class LiveGuitarRig {
  private ctx: SinkableAudioContext | null = null;
  private stream: MediaStream | null = null;
  private streamChannels = 2;
  private confirmedStereo = false;
  private ch1SilentFrames = 0;
  private gen = 0;

  private srcNode: MediaStreamAudioSourceNode | null = null;
  private splitter: ChannelSplitterNode | null = null;
  private ch0Analyser: AnalyserNode | null = null;
  private ch1Analyser: AnalyserNode | null = null;
  private ch0Gain: GainNode | null = null;
  private ch1Gain: GainNode | null = null;
  private inputGainNode: GainNode | null = null;
  private monoBus: GainNode | null = null;
  private preAnalyser: AnalyserNode | null = null;
  private fxReturnBus: GainNode | null = null;
  private dryMonitorGain: GainNode | null = null;
  private dryInStep: DelayNode | null = null;
  private dryInStepGain: GainNode | null = null;
  private wetMonitorGain: GainNode | null = null;
  private levelGain: GainNode | null = null;
  private panNode: StereoPannerNode | null = null;
  private outCeiling: WaveShaperNode | null = null;
  private postAnalyser: AnalyserNode | null = null;
  private muteGain: GainNode | null = null;
  private unfollowVolume: (() => void) | null = null;

  private preBuf: Float32Array<ArrayBuffer> | null = null;
  private postBuf: Float32Array<ArrayBuffer> | null = null;
  private ch0Buf: Float32Array<ArrayBuffer> | null = null;
  private ch1Buf: Float32Array<ArrayBuffer> | null = null;

  private guitarGraph: BuiltPedalGraph | null = null;
  private vocalGraph: BuiltVocalGraph | null = null;
  private currentTopologyKey = "";

  private meterRaf: number | null = null;
  private autoCh0Avg = 0;
  private autoCh1Avg = 0;
  private autoPickedCh: 0 | 1 = 0;

  private meters: MonitorMeters = {
    input: 0,
    output: 0,
    clipping: false,
    latencyMs: 0,
    state: "off",
    activeRig: "guitar",
  };
  private clipHoldUntil = 0;
  private wakeListener: (() => void) | null = null;
  private onStateChangeCb: ((state: MonitorRuntimeState) => void) | null = null;

  private guitarState: PedalboardState = defaultPedalboardState();
  private vocalState: VocalBoardState = defaultVocalBoardState();
  private monitor: MonitorSettings = defaultMonitorSettings();
  private bpm = 92;
  private channelMode: InputChannelMode = "auto";
  private outputId = "";
  private active = false;
  private muted = true;

  setStateListener(cb: ((state: MonitorRuntimeState) => void) | null): void {
    this.onStateChangeCb = cb;
  }

  /** Synchronously resume a suspended AudioContext inside a user click/pointer gesture. */
  wake(): void {
    if (this.ctx && asleep(this.ctx)) {
      void this.ctx.resume().then(() => this.emitRuntimeState()).catch(() => undefined);
    }
  }

  getMeters(): MonitorMeters {
    return this.meters;
  }

  private resolveActiveRig(): "guitar" | "vocal" {
    if (this.monitor.rigTarget === "guitar") return "guitar";
    if (this.monitor.rigTarget === "vocal") return "vocal";
    return this.channelMode === "ch2" ? "vocal" : "guitar";
  }

  private computeRuntimeState(): MonitorRuntimeState {
    if (!this.active || !this.ctx) return "off";
    if (asleep(this.ctx)) return "suspended";
    if (this.muted) return "standby";
    return "active";
  }

  private emitRuntimeState(): void {
    const next = this.computeRuntimeState();
    const prev = this.meters.state;
    const lat = this.ctx ? Math.round(((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)) * 1000) : 0;
    this.meters.state = next;
    this.meters.latencyMs = lat;
    this.meters.activeRig = this.resolveActiveRig();
    if (prev !== next) {
      this.onStateChangeCb?.(next);
    }
  }

  configure(opts: {
    stream: MediaStream | null;
    active: boolean;
    muted: boolean;
    state: PedalboardState;
    vocalState?: VocalBoardState;
    monitor?: MonitorSettings;
    bpm: number;
    channelMode: InputChannelMode;
    outputId: string;
  }): void {
    const prevOutputId = this.outputId;
    const streamChanged = this.stream !== opts.stream;

    this.guitarState = opts.state;
    this.vocalState = opts.vocalState ?? this.vocalState;
    this.monitor = opts.monitor ?? { ...this.monitor, level: opts.state.level };
    this.bpm = opts.bpm;
    this.channelMode = opts.channelMode;
    this.outputId = opts.outputId;
    this.active = opts.active;
    this.muted = opts.muted;

    if (!opts.active || !opts.stream) {
      this.teardown();
      this.emitRuntimeState();
      return;
    }

    const needsCreate = !this.ctx || this.ctx.state === "closed" || streamChanged;
    if (needsCreate) {
      this.teardown();
      const Ctor =
        window.AudioContext ??
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;

      const token = ++this.gen;
      const ctx = new Ctor({ latencyHint: "interactive" }) as SinkableAudioContext;
      this.ctx = ctx;
      this.stream = opts.stream;

      const trackSettings = opts.stream.getAudioTracks?.()[0]?.getSettings?.();
      const reportedCh = Number(trackSettings?.channelCount);
      this.confirmedStereo = Number.isFinite(reportedCh) && reportedCh >= 2;
      this.streamChannels = Number.isFinite(reportedCh) && reportedCh >= 1 ? reportedCh : 2;
      this.ch1SilentFrames = 0;

      // Build the ENTIRE core monitor routing graph SYNCHRONOUSLY before any async calls!
      const src = ctx.createMediaStreamSource(opts.stream);
      const splitter = ctx.createChannelSplitter(2);
      const ch0Analyser = ctx.createAnalyser();
      ch0Analyser.fftSize = 256;
      const ch1Analyser = ctx.createAnalyser();
      ch1Analyser.fftSize = 256;
      const ch0Gain = ctx.createGain();
      const ch1Gain = ctx.createGain();
      const inputGainNode = ctx.createGain();
      const monoBus = ctx.createGain();
      const preAnalyser = ctx.createAnalyser();
      preAnalyser.fftSize = 256;
      const fxReturnBus = ctx.createGain();
      const dryMonitorGain = ctx.createGain();
      const dryInStep = ctx.createDelay(0.05);
      const dryInStepGain = ctx.createGain();
      dryInStepGain.gain.value = 0;
      const wetMonitorGain = ctx.createGain();
      const levelGain = ctx.createGain();
      const panNode = typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
      if (panNode) {
        // As the looper's panners (Tone's context sets this itself): otherwise a sound that is still mono comes
        // out 3 dB quieter, and jumps up when a stereo effect is switched on
        panNode.channelCount = 2;
        panNode.channelCountMode = "explicit";
      }
      const postAnalyser = ctx.createAnalyser();
      postAnalyser.fftSize = 256;
      // Post-gain/post-pan safety ceiling so monitor level > 100%, dry/wet blend, or panning never hard-clips the DAC.
      const outCeiling = ctx.createWaveShaper();
      outCeiling.curve = makeSoftLimiterCurve();
      const muteGain = ctx.createGain();
      muteGain.gain.value = this.muted ? 0 : 1;

      src.connect(splitter);
      splitter.connect(ch0Analyser, 0);
      splitter.connect(ch1Analyser, 1);
      splitter.connect(ch0Gain, 0);
      splitter.connect(ch1Gain, 1);
      ch0Gain.connect(inputGainNode);
      ch1Gain.connect(inputGainNode);
      inputGainNode.connect(monoBus);
      monoBus.connect(preAnalyser);

      // Parallel Dry / FX Monitor Blend
      monoBus.connect(dryMonitorGain);
      dryMonitorGain.connect(levelGain);
      monoBus.connect(dryInStep);
      dryInStep.connect(dryInStepGain);
      dryInStepGain.connect(levelGain);
      fxReturnBus.connect(wetMonitorGain);
      wetMonitorGain.connect(levelGain);

      if (panNode) {
        levelGain.connect(panNode);
        panNode.connect(outCeiling);
      } else {
        levelGain.connect(outCeiling);
      }
      outCeiling.connect(postAnalyser);
      outCeiling.connect(muteGain);
      muteGain.connect(ctx.destination);

      this.srcNode = src;
      this.splitter = splitter;
      this.ch0Analyser = ch0Analyser;
      this.ch1Analyser = ch1Analyser;
      this.ch0Gain = ch0Gain;
      this.ch1Gain = ch1Gain;
      this.inputGainNode = inputGainNode;
      this.monoBus = monoBus;
      this.preAnalyser = preAnalyser;
      this.fxReturnBus = fxReturnBus;
      this.dryMonitorGain = dryMonitorGain;
      this.dryInStep = dryInStep;
      this.dryInStepGain = dryInStepGain;
      this.wetMonitorGain = wetMonitorGain;
      this.levelGain = levelGain;
      this.panNode = panNode;
      this.outCeiling = outCeiling;
      this.postAnalyser = postAnalyser;
      this.muteGain = muteGain;
      this.unfollowVolume = subscribeAudioVolume(() => this.applyMonitorParams());

      this.preBuf = new Float32Array(new ArrayBuffer(preAnalyser.fftSize * 4));
      this.postBuf = new Float32Array(new ArrayBuffer(postAnalyser.fftSize * 4));
      this.ch0Buf = new Float32Array(new ArrayBuffer(ch0Analyser.fftSize * 4));
      this.ch1Buf = new Float32Array(new ArrayBuffer(ch1Analyser.fftSize * 4));

      this.installWakeRecovery(ctx, token);
      ctx.onstatechange = () => {
        if (this.gen === token && this.ctx === ctx) this.emitRuntimeState();
      };

      // Apply sink & resume asynchronously without ever blocking node wiring!
      if (this.outputId && typeof ctx.setSinkId === "function") {
        void ctx.setSinkId(this.outputId).catch(() => undefined);
      }
      if (asleep(ctx)) {
        void ctx.resume().then(() => {
          if (this.gen === token && this.ctx === ctx) this.emitRuntimeState();
        }).catch(() => undefined);
      }

      this.applyMonitorParams();
      this.syncFxGraph(true);
      this.startMeterLoop();
      this.emitRuntimeState();
      return;
    }

    // Existing healthy AudioContext: update seamlessly with ZERO teardown!
    if (this.ctx && asleep(this.ctx)) {
      void this.ctx.resume().then(() => this.emitRuntimeState()).catch(() => undefined);
    }
    if (prevOutputId !== this.outputId && this.ctx && typeof this.ctx.setSinkId === "function") {
      void this.ctx.setSinkId(this.outputId).catch(() => undefined);
    }
    this.applyMonitorParams();
    this.syncFxGraph(false);
    this.emitRuntimeState();
  }

  private installWakeRecovery(ctx: AudioContext, token: number): void {
    this.clearWakeRecovery();
    const wake = () => {
      if (this.gen !== token || this.ctx !== ctx) {
        this.clearWakeRecovery();
        return;
      }
      if (asleep(ctx)) {
        void ctx.resume().then(() => {
          if (this.gen === token && this.ctx === ctx) this.emitRuntimeState();
        }).catch(() => undefined);
      } else if (ctx.state === "running") {
        this.clearWakeRecovery();
      }
    };
    this.wakeListener = wake;
    window.addEventListener("pointerdown", wake, true);
    window.addEventListener("keydown", wake, true);
  }

  private clearWakeRecovery(): void {
    if (this.wakeListener) {
      window.removeEventListener("pointerdown", this.wakeListener, true);
      window.removeEventListener("keydown", this.wakeListener, true);
      this.wakeListener = null;
    }
  }

  /** Processing delay of the running effects chain. */
  private fxLatencyS(): number {
    if (!this.ctx) return 0;
    const sr = this.ctx.sampleRate;
    return (this.resolveActiveRig() === "vocal" ? vocalLatencySamples(this.vocalState, sr) : boardLatencySamples(this.guitarState)) / sr;
  }

  /** True when the live FX return carries stereo widening (so StereoPanner works on decorrelated stereo). */
  private hasStereoFx(): boolean {
    if (this.monitor.fxMix <= 0) return false;
    if (this.resolveActiveRig() === "vocal") {
      const v = this.vocalState;
      return v.enabled && (v.doubler.on || (v.delay.on && v.delay.pingPong) || v.reverb.on);
    }
    const g = this.guitarState;
    return g.enabled && (g.phaser.on || g.chorus.on || (g.delay.on && g.delay.mode === "pingpong") || g.reverb.on);
  }

  /** Smoothly apply all monitor controls (Channel, Input Gain, Dry/FX Mix, Level, Pan, Mute) with ZERO pops. */
  private applyMonitorParams(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    // 1. Channel routing (mono-safe: never silence a 1-channel mic when Ch 2 is selected!)
    if (this.ch0Gain && this.ch1Gain) {
      let g0 = 1;
      let g1 = 0;
      if (this.streamChannels <= 1) {
        g0 = 1;
        g1 = 0;
      } else if (this.channelMode === "ch1") {
        g0 = 1;
        g1 = 0;
      } else if (this.channelMode === "ch2") {
        g0 = 0;
        g1 = 1;
      } else {
        // Stereo Auto: smoothly follow whichever input jack is active (prevents Ch 2 open mic bleeding into Guitar Fuzz!)
        g0 = this.autoPickedCh === 0 ? 1 : 0;
        g1 = this.autoPickedCh === 1 ? 1 : 0;
      }
      smoothParam(this.ch0Gain.gain, g0, now, 0.012);
      smoothParam(this.ch1Gain.gain, g1, now, 0.012);
    }

    // 2. Pre-FX Input Gain Trim (-12..+18 dB)
    if (this.inputGainNode) {
      smoothParam(this.inputGainNode.gain, dbToGain(this.monitor.inputGainDb), now, 0.012);
    }

    // 3. Dry / FX Blend (equal-power crossfade so dry+wet feels smooth and constant-loudness)
    if (this.dryMonitorGain && this.dryInStep && this.dryInStepGain && this.wetMonitorGain) {
      const wetFrac = clamp(this.monitor.fxMix / 100, 0, 1);
      const dryG = Math.cos(wetFrac * Math.PI * 0.5);
      const wetG = Math.sin(wetFrac * Math.PI * 0.5);
      // Blended, the dry side waits for the effects (else the two comb-filter); alone, it stays direct
      const lateS = wetFrac > 0 ? this.fxLatencyS() : 0;
      if (lateS > 0) smoothParam(this.dryInStep.delayTime, lateS, now, 0.005);
      smoothParam(this.dryMonitorGain.gain, lateS > 0 ? 0 : dryG, now, 0.015);
      smoothParam(this.dryInStepGain.gain, lateS > 0 ? dryG : 0, now, 0.015);
      smoothParam(this.wetMonitorGain.gain, wetG, now, 0.015);
    }

    // 4. Headphone Monitor Output Level (follows top-bar master volume & mute; trims mono pan boost)
    if (this.levelGain) {
      const panTrim = this.panNode && !this.hasStereoFx() ? monoPanTrim(this.monitor.pan) : 1;
      smoothParam(this.levelGain.gain, this.monitor.level * directMonitorGain() * panTrim, now, 0.015);
    }

    // 5. Stereo Pan (0 = dead center in both headphones)
    if (this.panNode) {
      smoothParam(this.panNode.pan, this.monitor.pan, now, 0.015);
    }

    // 6. Standby / Active Mute Gate
    if (this.muteGain) {
      smoothParam(this.muteGain.gain, this.muted ? 0 : 1, now, 0.015);
    }
  }

  /** Update FX parameters smoothly in-place, rebuilding ONLY if structural topology actually changed. */
  private syncFxGraph(forceRebuild: boolean): void {
    if (!this.ctx || !this.monoBus || !this.fxReturnBus) return;
    const activeRig = this.resolveActiveRig();
    const nextKey =
      activeRig === "guitar"
        ? `G:${pedalTopologyKey(this.guitarState)}`
        : `V:${vocalTopologyKey(this.vocalState)}`;

    if (!forceRebuild && nextKey === this.currentTopologyKey) {
      // Zero-rebuild smooth live update!
      if (activeRig === "guitar" && this.guitarGraph) {
        this.guitarGraph.update(this.guitarState, this.bpm);
        return;
      }
      if (activeRig === "vocal" && this.vocalGraph) {
        this.vocalGraph.update(this.vocalState, this.bpm);
        return;
      }
    }

    const replacing = Boolean(this.guitarGraph ?? this.vocalGraph);
    const lateS = this.fxLatencyS();
    this.guitarGraph?.release(lateS);
    this.guitarGraph = null;
    this.vocalGraph?.release(lateS);
    this.vocalGraph = null;
    this.currentTopologyKey = nextKey;

    if (activeRig === "guitar") {
      this.guitarGraph = buildPedalboardGraph(
        this.ctx,
        this.monoBus,
        this.fxReturnBus,
        this.guitarState,
        this.bpm,
        this.ctx.currentTime,
      );
    } else {
      this.vocalGraph = buildVocalBoardGraph(
        this.ctx,
        this.monoBus,
        this.fxReturnBus,
        this.vocalState,
        this.bpm,
        this.ctx.currentTime,
      );
    }
    if (replacing) (this.guitarGraph ?? this.vocalGraph)?.enter(lateS);
  }

  private stopMeterLoop(): void {
    if (this.meterRaf !== null) {
      window.cancelAnimationFrame(this.meterRaf);
      this.meterRaf = null;
    }
  }

  /** Lightweight 60 fps loop driving live VU meters and Auto channel-follow. */
  private startMeterLoop(): void {
    this.stopMeterLoop();
    const tick = () => {
      if (!this.active || !this.ctx || !this.preAnalyser || !this.preBuf) return;

      // 1. Live channel presence check & Auto stereo channel follow (mono-safe even if Ch 2 is selected on a 1-ch mic!)
      if (this.ch0Analyser && this.ch1Analyser && this.ch0Buf && this.ch1Buf) {
        this.ch0Analyser.getFloatTimeDomainData(this.ch0Buf);
        this.ch1Analyser.getFloatTimeDomainData(this.ch1Buf);
        let s0 = 0;
        let s1 = 0;
        for (let i = 0; i < this.ch0Buf.length; i += 2) {
          s0 += this.ch0Buf[i] * this.ch0Buf[i];
          s1 += this.ch1Buf[i] * this.ch1Buf[i];
        }
        const n = this.ch0Buf.length / 2;
        const r0 = Math.sqrt(s0 / n);
        const r1 = Math.sqrt(s1 / n);

        if (r1 > 1e-5) {
          this.confirmedStereo = true;
          this.ch1SilentFrames = 0;
          if (this.streamChannels < 2) {
            this.streamChannels = 2;
            this.applyMonitorParams(); // input 2 may be the chosen one
          }
        } else if (!this.confirmedStereo && r0 > 0.002) {
          this.ch1SilentFrames++;
          if (this.ch1SilentFrames > 12 && this.streamChannels !== 1) {
            this.streamChannels = 1;
            this.applyMonitorParams();
          }
        }

        if (this.channelMode === "auto") {
          this.autoCh0Avg = this.autoCh0Avg * 0.86 + r0 * 0.14;
          this.autoCh1Avg = this.autoCh1Avg * 0.86 + r1 * 0.14;
          let nextPick = this.autoPickedCh;
          if (this.streamChannels >= 2) {
            if (this.autoCh1Avg > 0.002 && this.autoCh1Avg > this.autoCh0Avg * 2.1) nextPick = 1;
            else if (this.autoCh0Avg > 0.002 && this.autoCh0Avg > this.autoCh1Avg * 2.1) nextPick = 0;
          } else {
            nextPick = 0;
          }
          if (nextPick !== this.autoPickedCh && this.ch0Gain && this.ch1Gain) {
            this.autoPickedCh = nextPick;
            const now = this.ctx.currentTime;
            smoothParam(this.ch0Gain.gain, nextPick === 0 ? 1 : 0, now, 0.015);
            smoothParam(this.ch1Gain.gain, nextPick === 1 ? 1 : 0, now, 0.015);
          }
        }
      }

      // 2. Pre-FX input RMS & peak metering
      this.preAnalyser.getFloatTimeDomainData(this.preBuf);
      let preSq = 0;
      let prePeak = 0;
      for (let i = 0; i < this.preBuf.length; i++) {
        const v = this.preBuf[i];
        preSq += v * v;
        const a = Math.abs(v);
        if (a > prePeak) prePeak = a;
      }
      const preRms = Math.sqrt(preSq / this.preBuf.length);
      this.meters.input = clamp(Math.sqrt(preRms) * 2.35, 0, 1);

      // 3. Post-FX output RMS & clip hold
      let postPeak = prePeak;
      if (this.postAnalyser && this.postBuf && !this.muted) {
        this.postAnalyser.getFloatTimeDomainData(this.postBuf);
        let postSq = 0;
        for (let i = 0; i < this.postBuf.length; i++) {
          const v = this.postBuf[i];
          postSq += v * v;
          const a = Math.abs(v);
          if (a > postPeak) postPeak = a;
        }
        const postRms = Math.sqrt(postSq / this.postBuf.length);
        this.meters.output = clamp(Math.sqrt(postRms) * 2.35, 0, 1);
      } else {
        this.meters.output = 0;
      }

      const nowMs = performance.now();
      if (postPeak > 0.94) this.clipHoldUntil = nowMs + 650;
      this.meters.clipping = nowMs < this.clipHoldUntil;
      this.meters.state = this.computeRuntimeState();
      this.meters.activeRig = this.resolveActiveRig();

      this.meterRaf = window.requestAnimationFrame(tick);
    };
    this.meterRaf = window.requestAnimationFrame(tick);
  }

  private teardown(): void {
    this.gen++;
    this.clearWakeRecovery();
    this.stopMeterLoop();
    this.unfollowVolume?.();
    this.unfollowVolume = null;
    this.guitarGraph?.dispose();
    this.guitarGraph = null;
    this.vocalGraph?.dispose();
    this.vocalGraph = null;
    this.currentTopologyKey = "";
    for (const n of [
      this.srcNode,
      this.splitter,
      this.ch0Analyser,
      this.ch1Analyser,
      this.ch0Gain,
      this.ch1Gain,
      this.inputGainNode,
      this.monoBus,
      this.preAnalyser,
      this.fxReturnBus,
      this.dryMonitorGain,
      this.dryInStep,
      this.dryInStepGain,
      this.wetMonitorGain,
      this.levelGain,
      this.panNode,
      this.outCeiling,
      this.postAnalyser,
      this.muteGain,
    ]) {
      try { n?.disconnect(); } catch { /* ignore */ }
    }
    this.srcNode = null;
    this.splitter = null;
    this.ch0Analyser = null;
    this.ch1Analyser = null;
    this.ch0Gain = null;
    this.ch1Gain = null;
    this.inputGainNode = null;
    this.monoBus = null;
    this.preAnalyser = null;
    this.fxReturnBus = null;
    this.dryMonitorGain = null;
    this.dryInStep = null;
    this.dryInStepGain = null;
    this.wetMonitorGain = null;
    this.levelGain = null;
    this.panNode = null;
    this.outCeiling = null;
    this.postAnalyser = null;
    this.muteGain = null;
    this.preBuf = null;
    this.postBuf = null;
    this.ch0Buf = null;
    this.ch1Buf = null;
    this.stream = null;
    this.meters = {
      input: 0,
      output: 0,
      clipping: false,
      latencyMs: 0,
      state: "off",
      activeRig: this.resolveActiveRig(),
    };
    if (this.ctx) {
      this.ctx.onstatechange = null;
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
  }

  dispose(): void {
    this.active = false;
    this.teardown();
  }
}

/**
 * Bake the tone half of the board into a recorded mono loop take (used when "Print FX" is active). The
 * loop plays twice and the second pass is kept, so sweeps and envelopes carry across Beat 1; the amp's
 * few milliseconds of processing delay are taken back out, so printed takes stay on the beat.
 */
export async function renderPedalboardOffline(
  samples: Float32Array,
  sampleRate: number,
  state: PedalboardState,
  bpm: number,
  loops = true, // false: a stretch that does not come round, so its end never rings into its start
): Promise<Float32Array> {
  if (samples.length === 0 || !hasPedalProcessing(state) || typeof OfflineAudioContext === "undefined") {
    return samples;
  }
  const n = samples.length;
  const late = boardLatencySamples(state);
  try {
    const off = new OfflineAudioContext(1, (loops ? n * 2 : n) + late, sampleRate);
    const buf = off.createBuffer(1, n, sampleRate);
    buf.getChannelData(0).set(samples);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.loop = loops;
    buildPedalboardGraph(off, src, off.destination, state, bpm, 0, true);
    src.start(0);
    const rendered = await off.startRendering();
    return loops ? loopFromSecondPass(rendered.getChannelData(0), n, late, sampleRate) : rendered.getChannelData(0).slice(late, late + n);
  } catch {
    return samples;
  }
}
