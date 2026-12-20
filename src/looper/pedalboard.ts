import {
  clamp,
  dbToGain,
  guitarCabIrBuffer,
  makeAmpDriveCurve,
  makeSoftLimiterCurve,
  makeTapeSatCurve,
  reverbIrBuffer,
  smoothParam,
  type CabType,
  type DriveType,
  type ReverbType,
} from "./fxDsp";
import { delayDivisionBeats, type DelayDivision, type InputChannelMode } from "./presets";
import {
  buildVocalBoardGraph,
  defaultVocalBoardState,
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
// The exact same `buildPedalboardGraph` / `buildVocalBoardGraph` topologies power offline FX printing
// so "Print FX" bakes the exact tone you heard onto your recorded loop tracks.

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
  description: string;
  state: PedalboardState;
}

export const PEDAL_DESCRIPTIONS = {
  comp: "Evens out picking dynamics and adds smooth singing sustain.",
  drive: "Multi-stage tube drive, crunch, or fuzz through a real mic'd speaker cab IR.",
  wah: "Fat pick-reactive envelope filter that keeps guitar body while sweeping.",
  phaser: "Lush 6-stage stereo allpass swirl across both ears.",
  chorus: "True stereo dual-voice shimmer with tight low-end clarity.",
  tremolo: "Deep vintage tube-amp pulsing optical tremolo wave.",
  delay: "Warm saturated tape echo or stereo ping-pong locked to tempo.",
  reverb: "True stereo Room, Plate, vintage Spring tank, or Concert Hall.",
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
    description: "Pure sparkly studio clean with gentle sustain & silky studio plate",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 42 },
      drive: { on: false, type: "warm", gain: 22, tone: 68, cab: "combo" },
      reverb: { on: true, mix: 36, type: "plate" },
      eq: { bass: 1, mid: 0, treble: 2 },
    },
  },
  {
    id: "blues-od",
    label: "Blues OD",
    description: "Touch-sensitive tube overdrive into a 1×12 combo cab & vintage spring tank",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 32 },
      drive: { on: true, type: "od", gain: 48, tone: 58, cab: "combo" },
      reverb: { on: true, mix: 28, type: "spring" },
      eq: { bass: 1, mid: 2.5, treble: 0.5 },
    },
  },
  {
    id: "classic-crunch",
    label: "British Crunch",
    description: "Punchy cascaded British rock crunch through a 4×12 closed-back stack",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      drive: { on: true, type: "crunch", gain: 68, tone: 56, cab: "stack" },
      reverb: { on: true, mix: 20, type: "room" },
      eq: { bass: 1.5, mid: 3, treble: 1 },
    },
  },
  {
    id: "fuzz-lead",
    label: "Fuzz Lead",
    description: "Velvety singing vintage fuzz through a 4×12 cab with tempo-synced tape echo",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 42 },
      drive: { on: true, type: "fuzz", gain: 78, tone: 48, cab: "stack" },
      delay: { on: true, mix: 32, feedback: 40, div: "1/8.", mode: "tape" },
      reverb: { on: true, mix: 28, type: "plate" },
      eq: { bass: 2, mid: 2, treble: -1 },
    },
  },
  {
    id: "funk-wah",
    label: "Funk Auto-Wah",
    description: "Fat pick-reactive Mu-Tron envelope filter + tight compression for groovy rhythm",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 52 },
      wah: { on: true, depth: 74, sensitivity: 68 },
      reverb: { on: true, mix: 18, type: "room" },
      eq: { bass: -0.5, mid: 2, treble: 2 },
    },
  },
  {
    id: "psych-phaser",
    label: "Phaser Swirl",
    description: "Deep 4-stage resonant stereo phaser & dotted-eighth ping-pong echo",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      drive: { on: false, type: "od", gain: 32, tone: 56, cab: "combo" },
      phaser: { on: true, rate: 34, depth: 78 },
      delay: { on: true, mix: 42, feedback: 48, div: "1/8.", mode: "pingpong" },
      reverb: { on: true, mix: 42, type: "plate" },
      eq: { bass: 0.5, mid: 1, treble: 1.5 },
    },
  },
  {
    id: "dreamy-chorus",
    label: "Dreamy Chorus",
    description: "Wide stereo indie chorus, ping-pong echo & lush ambient concert hall",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 34 },
      chorus: { on: true, depth: 64, rate: 32 },
      delay: { on: true, mix: 42, feedback: 50, div: "1/8.", mode: "pingpong" },
      reverb: { on: true, mix: 64, type: "hall" },
      eq: { bass: 0, mid: -1, treble: 2.5 },
    },
  },
  {
    id: "surf-tremolo",
    label: "Surf Spring",
    description: "Sparkly clean amp with deep vintage tremolo & dripping spring reverb tank",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 26 },
      tremolo: { on: true, depth: 72, rate: 52 },
      reverb: { on: true, mix: 58, type: "spring" },
      eq: { bass: 0, mid: -1, treble: 3.5 },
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
  if (countActivePedals(s) > 0) return true;
  return Math.abs(s.eq.bass) > 0.25 || Math.abs(s.eq.mid) > 0.25 || Math.abs(s.eq.treble) > 0.25;
}

export function mergePedalboardPatch(cur: PedalboardState, patch: PedalboardPatch): PedalboardState {
  const validDrive = (t: unknown): t is DriveType =>
    t === "warm" || t === "od" || t === "crunch" || t === "fuzz";
  const validCab = (c: unknown): c is CabType =>
    c === "combo" || c === "stack" || c === "direct";
  const validDelayMode = (m: unknown): m is DelayMode => m === "tape" || m === "pingpong";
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
      div: patch.delay?.div ?? cur.delay.div,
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
    s.drive.on ? `D:${s.drive.type}:${s.drive.cab}` : "",
    s.phaser.on ? "P" : "",
    s.tremolo.on ? "T" : "",
    s.chorus.on ? "H" : "",
    s.delay.on ? `E:${s.delay.mode}` : "",
    s.reverb.on ? `R:${s.reverb.type}` : "",
  ].join("|");
}

interface BuiltPedalGraph {
  wahFilter: BiquadFilterNode | null;
  update(state: PedalboardState, bpm: number): void;
  dispose(): void;
}

/**
 * Build an upgraded, true-stereo guitar stompbox chain on any BaseAudioContext.
 * Returns a smooth `.update(state, bpm)` handle so dragging sliders never rebuilds AudioNodes
 * or cuts off delay/reverb tails!
 */
function buildPedalboardGraph(
  ctx: BaseAudioContext,
  inputMono: AudioNode,
  outputDest: AudioNode,
  initialState: PedalboardState,
  initialBpm: number,
  startAt = 0,
): BuiltPedalGraph {
  const nodes: AudioNode[] = [];
  const oscs: OscillatorNode[] = [];
  const track = <T extends AudioNode>(n: T): T => {
    nodes.push(n);
    return n;
  };

  // Sub-bass rumble cut so overdrive/fuzz stays tight and punchy
  const hpf = track(ctx.createBiquadFilter());
  hpf.type = "highpass";
  hpf.frequency.value = 65;
  hpf.Q.value = 0.707;
  inputMono.connect(hpf);
  let cur: AudioNode = hpf;

  let compNode: DynamicsCompressorNode | null = null;
  let compMakeup: GainNode | null = null;
  let wahFilter: BiquadFilterNode | null = null;
  let wahDry: GainNode | null = null;
  let wahWet: GainNode | null = null;
  let drivePre: GainNode | null = null;
  let driveShaper: WaveShaperNode | null = null;
  let driveToneLp: BiquadFilterNode | null = null;
  let drivePost: GainNode | null = null;
  let lastDriveGain = -1;
  let eqLow: BiquadFilterNode | null = null;
  let eqMid: BiquadFilterNode | null = null;
  let eqHi: BiquadFilterNode | null = null;
  let phaserLfo: OscillatorNode | null = null;
  let phaserMods: { gain: GainNode; baseFreq: number }[] = [];
  let phaserFb: GainNode | null = null;
  let phaserWetL: GainNode | null = null;
  let phaserWetR: GainNode | null = null;
  let tremLfo: OscillatorNode | null = null;
  let tremGain: GainNode | null = null;
  let tremDepth: GainNode | null = null;
  let chorusLfoL: OscillatorNode | null = null;
  let chorusLfoR: OscillatorNode | null = null;
  let chorusModL: GainNode | null = null;
  let chorusModR: GainNode | null = null;
  let chorusWetL: GainNode | null = null;
  let chorusWetR: GainNode | null = null;
  let delayL: DelayNode | null = null;
  let delayR: DelayNode | null = null;
  let delayFb: GainNode | null = null;
  let delayWet: GainNode | null = null;
  let revWet: GainNode | null = null;
  let dryBusGain: GainNode | null = null;

  if (initialState.enabled) {
    // 1. Optical / Sustainer Compressor (calibrated for real DI guitar levels)
    if (initialState.comp.on && typeof ctx.createDynamicsCompressor === "function") {
      compNode = track(ctx.createDynamicsCompressor());
      compNode.knee.value = 18;
      compNode.attack.value = 0.006;
      compNode.release.value = 0.14;
      compMakeup = track(ctx.createGain());
      cur.connect(compNode);
      compNode.connect(compMakeup);
      cur = compMakeup;
    }

    // 2. Quacky Mu-Tron Envelope Auto-Wah (resonant bandpass formant + punchy dry body!)
    if (initialState.wah.on) {
      wahDry = track(ctx.createGain());
      wahWet = track(ctx.createGain());
      wahFilter = track(ctx.createBiquadFilter());
      wahFilter.type = "bandpass";
      wahFilter.frequency.value = 420;
      const sum = track(ctx.createGain());
      cur.connect(wahDry);
      wahDry.connect(sum);
      cur.connect(wahFilter);
      wahFilter.connect(wahWet);
      wahWet.connect(sum);
      cur = sum;
    }

    // 3. Unity-Gain Tube Drive / Crunch / Fuzz + Real Speaker Cabinet IR
    if (initialState.drive.on && typeof ctx.createWaveShaper === "function") {
      const preMid = track(ctx.createBiquadFilter());
      preMid.type = "peaking";
      preMid.frequency.value =
        initialState.drive.type === "fuzz" ? 500 : initialState.drive.type === "warm" ? 950 : 760;
      preMid.Q.value = 0.9;
      preMid.gain.value =
        initialState.drive.type === "od"
          ? 2.8
          : initialState.drive.type === "crunch"
            ? 2.2
            : initialState.drive.type === "fuzz"
              ? 1.2
              : 0.8;

      drivePre = track(ctx.createGain());
      driveShaper = track(ctx.createWaveShaper());
      driveShaper.oversample = "4x";

      // DC-blocking filter immediately post-shaper so asymmetric clipping never pumps downstream stages
      const dcHpf = track(ctx.createBiquadFilter());
      dcHpf.type = "highpass";
      dcHpf.frequency.value = 28;

      driveToneLp = track(ctx.createBiquadFilter());
      driveToneLp.type = "lowpass";
      driveToneLp.Q.value = 0.82;

      drivePost = track(ctx.createGain());

      cur.connect(preMid);
      preMid.connect(drivePre);
      drivePre.connect(driveShaper);
      driveShaper.connect(dcHpf);

      if (initialState.drive.cab !== "direct" && typeof ctx.createConvolver === "function") {
        const cabConv = track(ctx.createConvolver());
        cabConv.normalize = false;
        cabConv.buffer = guitarCabIrBuffer(ctx, initialState.drive.cab);
        dcHpf.connect(cabConv);
        cabConv.connect(driveToneLp);
      } else {
        dcHpf.connect(driveToneLp);
      }
      driveToneLp.connect(drivePost);
      cur = drivePost;
    }

    // 4. Always-wired 3-Band Amp Tone Stack (unity at 0 dB -> smooth zero-rebuild EQ!)
    eqLow = track(ctx.createBiquadFilter());
    eqLow.type = "lowshelf";
    eqLow.frequency.value = 165;

    eqMid = track(ctx.createBiquadFilter());
    eqMid.type = "peaking";
    eqMid.frequency.value = 880;
    eqMid.Q.value = 0.9;

    eqHi = track(ctx.createBiquadFilter());
    eqHi.type = "highshelf";
    eqHi.frequency.value = 3500;

    cur.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHi);
    cur = eqHi;

    // 5. Vintage Optical Tremolo (pre-stereo space so reverb/delay trails ring naturally!)
    if (initialState.tremolo.on) {
      tremGain = track(ctx.createGain());
      tremLfo = track(ctx.createOscillator());
      tremLfo.type = "sine";
      tremDepth = track(ctx.createGain());
      tremLfo.connect(tremDepth);
      tremDepth.connect(tremGain.gain);
      tremLfo.start(startAt);
      oscs.push(tremLfo);
      cur.connect(tremGain);
      cur = tremGain;
    }

    // 6. Stereo FX Stage (4-Stage Resonant Phaser + Lush Stereo Chorus + Tape/Ping-Pong Delay + Stereo Reverb)
    const stereoMerger = typeof ctx.createChannelMerger === "function" ? track(ctx.createChannelMerger(2)) : null;
    const sumL = track(ctx.createGain());
    const sumR = track(ctx.createGain());
    const fxOut = track(ctx.createGain());
    dryBusGain = track(ctx.createGain());
    dryBusGain.gain.value = 1;

    // 6a. Unison 4-Stage Resonant Allpass Phaser (classic MXR Phase 90 / Small Stone deep jet notches!)
    if (initialState.phaser.on && typeof ctx.createOscillator === "function") {
      const phaserIn = track(ctx.createGain());
      cur.connect(phaserIn);

      const baseFreq = 920;
      const stages = [0, 1, 2, 3].map(() => {
        const ap = track(ctx.createBiquadFilter());
        ap.type = "allpass";
        ap.frequency.value = baseFreq;
        ap.Q.value = 0.95;
        return ap;
      });
      phaserLfo = track(ctx.createOscillator());
      phaserLfo.type = "sine";
      oscs.push(phaserLfo);
      phaserMods = [];
      for (let i = 0; i < stages.length; i++) {
        if (i === 0) phaserIn.connect(stages[0]);
        else stages[i - 1].connect(stages[i]);
        const mod = track(ctx.createGain());
        phaserLfo.connect(mod);
        mod.connect(stages[i].frequency);
        phaserMods.push({ gain: mod, baseFreq });
      }
      phaserLfo.start(startAt);

      // Regenerative feedback via 1.5 ms DelayNode creates deep, unmistakable sweeping comb notches!
      if (typeof ctx.createDelay === "function") {
        const fbDelay = track(ctx.createDelay(0.02));
        fbDelay.delayTime.value = 0.0015;
        phaserFb = track(ctx.createGain());
        stages[stages.length - 1].connect(fbDelay);
        fbDelay.connect(phaserFb);
        phaserFb.connect(phaserIn);
      }

      const dryG = track(ctx.createGain());
      dryG.gain.value = 0.56;
      phaserWetL = track(ctx.createGain());
      phaserWetR = track(ctx.createGain());
      const phaserOffsetR = typeof ctx.createDelay === "function" ? track(ctx.createDelay(0.05)) : null;
      if (phaserOffsetR) phaserOffsetR.delayTime.value = 0.0038;

      cur.connect(dryG);
      dryG.connect(dryBusGain);
      stages[stages.length - 1].connect(phaserWetL);
      phaserWetL.connect(sumL);
      if (phaserOffsetR) {
        stages[stages.length - 1].connect(phaserOffsetR);
        phaserOffsetR.connect(phaserWetR);
      } else {
        stages[stages.length - 1].connect(phaserWetR);
      }
      phaserWetR.connect(sumR);
      dryBusGain.connect(sumL);
      dryBusGain.connect(sumR);
    } else {
      cur.connect(dryBusGain);
      dryBusGain.connect(sumL);
      dryBusGain.connect(sumR);
    }

    // 6b. Lush Stereo Dual-Voice Chorus (wide CE-2 / JC-120 shimmer)
    if (initialState.chorus.on && typeof ctx.createDelay === "function") {
      const cHp = track(ctx.createBiquadFilter());
      cHp.type = "highpass";
      cHp.frequency.value = 120;
      const dL = track(ctx.createDelay(0.1));
      dL.delayTime.value = 0.015;
      const dR = track(ctx.createDelay(0.1));
      dR.delayTime.value = 0.023;

      if (typeof ctx.createOscillator === "function") {
        chorusLfoL = track(ctx.createOscillator());
        chorusLfoL.type = "sine";
        chorusLfoR = track(ctx.createOscillator());
        chorusLfoR.type = "sine";
        chorusModL = track(ctx.createGain());
        chorusModR = track(ctx.createGain());
        chorusLfoL.connect(chorusModL);
        chorusModL.connect(dL.delayTime);
        chorusLfoR.connect(chorusModR);
        chorusModR.connect(dR.delayTime);
        chorusLfoL.start(startAt);
        chorusLfoR.start(startAt);
        oscs.push(chorusLfoL, chorusLfoR);
      }

      chorusWetL = track(ctx.createGain());
      chorusWetR = track(ctx.createGain());
      cur.connect(cHp);
      cHp.connect(dL);
      cHp.connect(dR);
      dL.connect(chorusWetL);
      dR.connect(chorusWetR);
      chorusWetL.connect(sumL);
      chorusWetR.connect(sumR);
    }

    // 6c. Crisp Tempo-Synced Tape Echo OR Stereo Ping-Pong Delay
    if (initialState.delay.on && typeof ctx.createDelay === "function") {
      const dHp = track(ctx.createBiquadFilter());
      dHp.type = "highpass";
      dHp.frequency.value = 190;
      const dLp = track(ctx.createBiquadFilter());
      dLp.type = "lowpass";
      dLp.frequency.value = 4400;
      const tapeSat = typeof ctx.createWaveShaper === "function" ? track(ctx.createWaveShaper()) : null;
      if (tapeSat) tapeSat.curve = makeTapeSatCurve();
      delayFb = track(ctx.createGain());
      delayWet = track(ctx.createGain());

      cur.connect(dHp);
      dHp.connect(dLp);

      if (initialState.delay.mode === "pingpong" && stereoMerger) {
        delayL = track(ctx.createDelay(2.2));
        delayR = track(ctx.createDelay(2.2));
        const ppMerge = track(ctx.createChannelMerger(2));
        dLp.connect(delayL);
        delayL.connect(delayR);
        if (tapeSat) {
          delayR.connect(tapeSat);
          tapeSat.connect(delayFb);
        } else {
          delayR.connect(delayFb);
        }
        delayFb.connect(delayL);
        delayL.connect(ppMerge, 0, 0);
        delayR.connect(ppMerge, 0, 1);
        ppMerge.connect(delayWet);
        delayWet.connect(fxOut);
      } else {
        delayL = track(ctx.createDelay(2.2));
        if (typeof ctx.createOscillator === "function") {
          const wow = track(ctx.createOscillator());
          wow.type = "sine";
          wow.frequency.value = 0.65;
          const wowAmt = track(ctx.createGain());
          wowAmt.gain.value = 0.0014;
          wow.connect(wowAmt);
          wowAmt.connect(delayL.delayTime);
          wow.start(startAt);
          oscs.push(wow);
        }
        dLp.connect(delayL);
        if (tapeSat) {
          delayL.connect(tapeSat);
          tapeSat.connect(delayFb);
          tapeSat.connect(delayWet);
        } else {
          delayL.connect(delayFb);
          delayL.connect(delayWet);
        }
        delayFb.connect(dLp);
        delayWet.connect(sumL);
        delayWet.connect(sumR);
      }
    }

    // 6d. True Stereo Multi-Mode Convolution Reverb (Room / Plate / Spring / Hall)
    if (initialState.reverb.on && typeof ctx.createConvolver === "function") {
      const preDelay = typeof ctx.createDelay === "function" ? track(ctx.createDelay(0.1)) : null;
      if (preDelay) {
        preDelay.delayTime.value = initialState.reverb.type === "hall" ? 0.024 : initialState.reverb.type === "plate" ? 0.014 : 0.004;
      }
      const conv = track(ctx.createConvolver());
      conv.normalize = false;
      conv.buffer = reverbIrBuffer(ctx, initialState.reverb.type);
      revWet = track(ctx.createGain());
      if (preDelay) {
        cur.connect(preDelay);
        preDelay.connect(conv);
      } else {
        cur.connect(conv);
      }
      conv.connect(revWet);
      revWet.connect(fxOut);
    }

    if (stereoMerger) {
      sumL.connect(stereoMerger, 0, 0);
      sumR.connect(stereoMerger, 0, 1);
      stereoMerger.connect(fxOut);
    } else {
      sumL.connect(fxOut);
    }
    cur = fxOut;
  }

  // Transparent safety ceiling limiter (100% linear below 0.76 — preserves clean dynamics!)
  if (typeof ctx.createWaveShaper === "function") {
    const safety = track(ctx.createWaveShaper());
    safety.curve = makeSoftLimiterCurve();
    cur.connect(safety);
    safety.connect(outputDest);
  } else {
    cur.connect(outputDest);
  }

  const update = (state: PedalboardState, bpm: number) => {
    const now = ctx.currentTime;
    if (compNode && compMakeup) {
      const amt = state.comp.amount / 100;
      smoothParam(compNode.threshold, -14 - amt * 26, now, 0.02);
      smoothParam(compNode.ratio, 2.0 + amt * 6.0, now, 0.02);
      smoothParam(compMakeup.gain, 1 + amt * 0.45, now, 0.02);
    }
    if (wahFilter && wahDry && wahWet) {
      const depth = state.wah.depth / 100;
      smoothParam(wahDry.gain, 0.24 - depth * 0.14, now);
      smoothParam(wahWet.gain, 1.55 + depth * 1.1, now);
      smoothParam(wahFilter.Q, 2.6 + depth * 4.8, now);
    }
    if (drivePre && driveShaper && driveToneLp && drivePost) {
      const gAmt = state.drive.gain / 100;
      const tAmt = state.drive.tone / 100;
      // Calibrated unity-loudness curve handles saturation directly — ZERO +25 dB clipping explosion!
      smoothParam(drivePre.gain, 1.0 + gAmt * 0.35, now);
      const roundedGain = Math.round(state.drive.gain);
      if (lastDriveGain !== roundedGain) {
        lastDriveGain = roundedGain;
        driveShaper.curve = makeAmpDriveCurve(state.drive.type, roundedGain);
      }
      const lpHz = state.drive.cab === "direct" ? 2400 + tAmt * 6600 : 2800 + tAmt * 5600;
      smoothParam(driveToneLp.frequency, lpHz, now, 0.02);
      const postVal =
        state.drive.type === "warm"
          ? 0.94 / (1 + gAmt * 0.18)
          : state.drive.type === "od"
            ? 0.88 / (1 + gAmt * 0.26)
            : state.drive.type === "crunch"
              ? 0.84 / (1 + gAmt * 0.28)
              : 0.8 / (1 + gAmt * 0.3);
      smoothParam(drivePost.gain, postVal, now);
    }
    if (eqLow) smoothParam(eqLow.gain, state.eq.bass, now);
    if (eqMid) smoothParam(eqMid.gain, state.eq.mid, now);
    if (eqHi) smoothParam(eqHi.gain, state.eq.treble, now);
    if (phaserLfo && phaserWetL && phaserWetR) {
      const depth = state.phaser.depth / 100;
      const rateHz = 0.18 + (state.phaser.rate / 100) * 4.4;
      smoothParam(phaserLfo.frequency, rateHz, now, 0.02);
      for (const m of phaserMods) {
        smoothParam(m.gain.gain, 240 + depth * 560, now, 0.02);
      }
      if (phaserFb) smoothParam(phaserFb.gain, 0.22 + depth * 0.44, now, 0.02);
      const wetVal = 0.52 + depth * 0.4;
      smoothParam(phaserWetL.gain, wetVal, now);
      smoothParam(phaserWetR.gain, wetVal * 0.96, now);
    }
    if (tremLfo && tremGain && tremDepth) {
      const depth = (state.tremolo.depth / 100) * 0.49;
      const rateHz = 1.2 + (state.tremolo.rate / 100) * 9.2;
      smoothParam(tremLfo.frequency, rateHz, now, 0.02);
      smoothParam(tremGain.gain, 1 - depth, now, 0.02);
      smoothParam(tremDepth.gain, depth, now, 0.02);
    }
    if (chorusWetL && chorusWetR) {
      const depth = state.chorus.depth / 100;
      const rateHz = 0.3 + (state.chorus.rate / 100) * 2.8;
      if (chorusLfoL) smoothParam(chorusLfoL.frequency, rateHz, now, 0.02);
      if (chorusLfoR) smoothParam(chorusLfoR.frequency, rateHz * 1.14, now, 0.02);
      const modAmt = 0.0024 + depth * 0.0058;
      if (chorusModL) smoothParam(chorusModL.gain, modAmt, now, 0.02);
      if (chorusModR) smoothParam(chorusModR.gain, -modAmt, now, 0.02);
      const wet = 0.46 + depth * 0.56;
      smoothParam(chorusWetL.gain, wet, now);
      smoothParam(chorusWetR.gain, wet, now);
    }
    if (delayL && delayFb && delayWet) {
      const dSec = clamp((60 / Math.max(40, bpm)) * delayDivisionBeats(state.delay.div), 0.05, 1.8);
      const fb = (state.delay.feedback / 100) * 0.8;
      const mix = (state.delay.mix / 100) * 1.12;
      smoothParam(delayL.delayTime, dSec, now, 0.03);
      if (delayR) smoothParam(delayR.delayTime, dSec, now, 0.03);
      smoothParam(delayFb.gain, fb, now, 0.02);
      smoothParam(delayWet.gain, mix, now, 0.02);
    }
    if (revWet) {
      const mix = state.reverb.mix / 100;
      smoothParam(revWet.gain, mix * 2.35, now, 0.02);
    }
    if (dryBusGain) {
      const revDip = state.reverb.on ? Math.max(0, state.reverb.mix / 100 - 0.35) * 0.85 : 0;
      const chorusDip = state.chorus.on ? 0.16 : 0;
      const delayDip = state.delay.on ? Math.max(0, state.delay.mix / 100 - 0.55) * 0.55 : 0;
      smoothParam(dryBusGain.gain, clamp(1 - revDip - chorusDip - delayDip, 0.25, 1), now, 0.02);
    }
  };

  update(initialState, initialBpm);

  return {
    wahFilter,
    update,
    dispose() {
      for (const o of oscs) {
        try { o.stop(); } catch { /* ignore */ }
      }
      for (const n of nodes) {
        try { n.disconnect(); } catch { /* ignore */ }
      }
    },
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
  private wetMonitorGain: GainNode | null = null;
  private levelGain: GainNode | null = null;
  private panNode: StereoPannerNode | null = null;
  private postAnalyser: AnalyserNode | null = null;
  private muteGain: GainNode | null = null;

  private preBuf: Float32Array<ArrayBuffer> | null = null;
  private postBuf: Float32Array<ArrayBuffer> | null = null;
  private ch0Buf: Float32Array<ArrayBuffer> | null = null;
  private ch1Buf: Float32Array<ArrayBuffer> | null = null;

  private guitarGraph: BuiltPedalGraph | null = null;
  private vocalGraph: BuiltVocalGraph | null = null;
  private currentTopologyKey = "";

  private meterRaf: number | null = null;
  private wahEnv = 0;
  private gateEnv = 1;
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
    if (this.ctx && this.ctx.state === "suspended") {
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
    if (this.ctx.state === "suspended") return "suspended";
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
      const wetMonitorGain = ctx.createGain();
      const levelGain = ctx.createGain();
      const panNode = typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
      const postAnalyser = ctx.createAnalyser();
      postAnalyser.fftSize = 256;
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
      fxReturnBus.connect(wetMonitorGain);
      wetMonitorGain.connect(levelGain);

      if (panNode) {
        levelGain.connect(panNode);
        panNode.connect(postAnalyser);
        panNode.connect(muteGain);
      } else {
        levelGain.connect(postAnalyser);
        levelGain.connect(muteGain);
      }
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
      this.wetMonitorGain = wetMonitorGain;
      this.levelGain = levelGain;
      this.panNode = panNode;
      this.postAnalyser = postAnalyser;
      this.muteGain = muteGain;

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
      if (ctx.state === "suspended") {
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
    if (this.ctx && this.ctx.state === "suspended") {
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
      if (ctx.state === "suspended") {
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
    if (this.dryMonitorGain && this.wetMonitorGain) {
      const wetFrac = clamp(this.monitor.fxMix / 100, 0, 1);
      const dryG = Math.cos(wetFrac * Math.PI * 0.5);
      const wetG = Math.sin(wetFrac * Math.PI * 0.5);
      smoothParam(this.dryMonitorGain.gain, dryG, now, 0.015);
      smoothParam(this.wetMonitorGain.gain, wetG, now, 0.015);
    }

    // 4. Headphone Monitor Output Level (independent of printed audio!)
    if (this.levelGain) {
      smoothParam(this.levelGain.gain, this.monitor.level, now, 0.015);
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

    this.guitarGraph?.dispose();
    this.guitarGraph = null;
    this.vocalGraph?.dispose();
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
  }

  private stopMeterLoop(): void {
    if (this.meterRaf !== null) {
      window.cancelAnimationFrame(this.meterRaf);
      this.meterRaf = null;
    }
  }

  /** Lightweight 60 fps loop driving live VU meters, Auto channel-follow, Auto-Wah, and Vocal Noise Gate. */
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
          this.streamChannels = 2;
          this.ch1SilentFrames = 0;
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

      // 4. Guitar Auto-Wah envelope follower (only when Guitar Wah is ON — hybrid peak/RMS so DI guitars quack cleanly!)
      if (this.guitarGraph?.wahFilter && this.guitarState.enabled && this.guitarState.wah.on) {
        const sens = 4.5 + (this.guitarState.wah.sensitivity / 100) * 24;
        const level = Math.max(prePeak, preRms * 2.4);
        const target = Math.min(1, level * sens);
        this.wahEnv = target > this.wahEnv ? this.wahEnv * 0.3 + target * 0.7 : this.wahEnv * 0.84 + target * 0.16;
        const depth = this.guitarState.wah.depth / 100;
        const freq = 260 + this.wahEnv * (1100 + depth * 2200);
        smoothParam(this.guitarGraph.wahFilter.frequency, freq, this.ctx.currentTime, 0.01);
      }

      // 5. Vocal Noise Gate envelope follower (only when Vocal Gate is ON)
      if (this.vocalGraph?.gateGain && this.vocalState.enabled && this.vocalState.gate.on) {
        const threshDb = -60 + (this.vocalState.gate.threshold / 100) * 34;
        const threshLin = dbToGain(threshDb);
        const target = preRms >= threshLin ? 1 : preRms >= threshLin * 0.65 ? 0.35 : 0.035;
        this.gateEnv = target > this.gateEnv ? this.gateEnv * 0.3 + target * 0.7 : this.gateEnv * 0.88 + target * 0.12;
        smoothParam(this.vocalGraph.gateGain.gain, this.gateEnv, this.ctx.currentTime, 0.015);
      }

      this.meterRaf = window.requestAnimationFrame(tick);
    };
    this.meterRaf = window.requestAnimationFrame(tick);
  }

  private teardown(): void {
    this.gen++;
    this.clearWakeRecovery();
    this.stopMeterLoop();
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
      this.wetMonitorGain,
      this.levelGain,
      this.panNode,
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
    this.wetMonitorGain = null;
    this.levelGain = null;
    this.panNode = null;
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
 * Render a recorded mono guitar loop take through the exact same `PedalboardState` chain offline
 * (used when "Print FX" is active). Loops 2 passes internally when time-based FX are active so
 * echoes & reverb wrap seamlessly across Beat 1!
 */
export async function renderPedalboardOffline(
  samples: Float32Array,
  sampleRate: number,
  state: PedalboardState,
  bpm: number,
): Promise<Float32Array> {
  if (samples.length === 0 || !hasPedalProcessing(state) || typeof OfflineAudioContext === "undefined") {
    return samples;
  }
  const needsWrapPass = state.delay.on || state.reverb.on || state.chorus.on || state.phaser.on;
  const totalLen = needsWrapPass ? samples.length * 2 : samples.length;

  try {
    const off = new OfflineAudioContext(1, totalLen, sampleRate);
    const buf = off.createBuffer(1, samples.length, sampleRate);
    buf.getChannelData(0).set(samples);

    const src = off.createBufferSource();
    src.buffer = buf;
    src.loop = needsWrapPass;
    src.loopStart = 0;
    src.loopEnd = buf.duration;

    const graph = buildPedalboardGraph(off, src, off.destination, state, bpm, 0);

    // Pre-schedule Auto-Wah envelope ramps every 12 ms so offline print matches live pick dynamics
    if (graph.wahFilter && state.wah.on) {
      const hop = Math.max(64, Math.round(sampleRate * 0.012));
      const sens = 4.5 + (state.wah.sensitivity / 100) * 24;
      const depth = state.wah.depth / 100;
      let env = 0;
      for (let pos = 0; pos < totalLen; pos += hop) {
        let sq = 0;
        let pk = 0;
        for (let k = 0; k < hop; k++) {
          const x = samples[(pos + k) % samples.length];
          sq += x * x;
          const ax = Math.abs(x);
          if (ax > pk) pk = ax;
        }
        const rms = Math.sqrt(sq / hop);
        const target = Math.min(1, Math.max(pk, rms * 2.4) * sens);
        env = target > env ? env * 0.3 + target * 0.7 : env * 0.84 + target * 0.16;
        const freq = 260 + env * (1100 + depth * 2200);
        graph.wahFilter.frequency.setValueAtTime(freq, pos / sampleRate);
      }
    }

    src.start(0);
    const rendered = await off.startRendering();
    graph.dispose();
    const full = rendered.getChannelData(0);
    const out = new Float32Array(samples.length);
    out.set(needsWrapPass ? full.subarray(samples.length, samples.length * 2) : full.subarray(0, samples.length));
    return out;
  } catch {
    return samples;
  }
}
