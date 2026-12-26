import type { AutotuneScale } from "./autotune";
import { loopFromSecondPass } from "./dsp";
import { ampLatencySamples, buildSpace, chorusSwingS, type FxStage, type SpaceSettings } from "./fxBlocks";
import {
  clamp,
  dbToGain,
  makeSoftLimiterCurve,
  makeVocalWarmthCurve,
  reverbIrBuffer,
  reverbWetGain,
  smoothParam,
  STAGE_RANGE,
  type ReverbType,
} from "./fxDsp";
import { defaultLayerFx, delayDivisionBeats, TONE_PRESETS, type DelayDivision, type LayerFx } from "./presets";

// Dedicated real-time & offline studio vocal effects rig for Piekey's looper.
// Signal chain:
//   Plosive HPF (95 Hz) -> Noise Gate -> Vocal Sculpt EQ (Warmth / Presence / Air / De-Ess)
//   -> Optical Vocal Comp -> Tube Preamp Warmth / Radio Filter
//   -> Stereo Doubler -> Slap/Ping-Pong Vocal Echo -> Pre-Delayed Studio Plate/Room/Hall Reverb
//   -> Transparent Soft Ceiling Limiter.
//
// Supports smooth, click-free live AudioParam updates (zero graph rebuild while dragging knobs).
// Printing splits the rack as the pedalboard does: the tone is baked into the mono take, while doubler,
// echo and reverb become the track's own effects (`printedVocalFx`) and so stay in stereo.

export type VocalDelayDivision = "slap" | DelayDivision;

export const VOCAL_DELAY_DIVISIONS: readonly { id: VocalDelayDivision; label: string; hint: string }[] = [
  { id: "slap", label: "Slap", hint: "Classic ~92 ms studio slapback depth" },
  { id: "1/8", label: "1/8", hint: "Tempo-synced eighth-note echo" },
  { id: "1/8.", label: "1/8·", hint: "Tempo-synced dotted-eighth echo" },
  { id: "1/4", label: "1/4", hint: "Tempo-synced quarter-note echo" },
];

export function vocalDelaySeconds(div: VocalDelayDivision, bpm: number): number {
  if (div === "slap") return 0.092;
  return clamp((60 / Math.max(40, bpm)) * delayDivisionBeats(div), 0.05, 1.8);
}

export interface VocalBoardState {
  enabled: boolean;
  gate: { on: boolean; threshold: number }; // 0..100 (-60..-26 dB)
  tone: { warmth: number; presence: number; air: number; deEss: number }; // warmth/presence -6..+6 dB, air 0..10 dB, deEss 0..100
  comp: { on: boolean; amount: number }; // 0..100
  pitch: { amount: number; key: number; scale: AutotuneScale };
  doubler: { on: boolean; mix: number; width: number }; // 0..100
  warmthFx: { on: boolean; drive: number; radio: number }; // 0..100
  delay: { on: boolean; mix: number; feedback: number; div: VocalDelayDivision; pingPong: boolean };
  reverb: { on: boolean; mix: number; type: ReverbType; preDelayMs: number }; // preDelayMs 0..80
}

export interface VocalBoardPatch {
  enabled?: boolean;
  gate?: Partial<VocalBoardState["gate"]>;
  tone?: Partial<VocalBoardState["tone"]>;
  comp?: Partial<VocalBoardState["comp"]>;
  pitch?: Partial<VocalBoardState["pitch"]>;
  doubler?: Partial<VocalBoardState["doubler"]>;
  warmthFx?: Partial<VocalBoardState["warmthFx"]>;
  delay?: Partial<VocalBoardState["delay"]>;
  reverb?: Partial<VocalBoardState["reverb"]>;
}

export interface VocalBoardPreset {
  id: string;
  label: string;
  /** One word for the preset key. */
  short: string;
  description: string;
  state: VocalBoardState;
}

export const VOCAL_MODULE_DESCRIPTIONS = {
  gate: "Cuts room hiss & mic bleed between phrases, plus silky tone & de-esser.",
  comp: "LA-2A style optical vocal leveler for upfront, effortless consistency.",
  pitch: "Formant-preserving scale pitch correction applied cleanly to vocal takes.",
  doubler: "Wide L/R stereo vocal thickener — keeps your center voice clear & huge.",
  warmth: "Analog tube mic-preamp sheen or vintage lo-fi megaphone/radio filter.",
  space: "Studio vocal slapback/ping-pong echo + pre-delayed Plate, Room, or Hall.",
} as const;

export function defaultVocalBoardState(): VocalBoardState {
  return {
    enabled: true,
    gate: { on: false, threshold: 34 },
    tone: { warmth: 0.5, presence: 2.0, air: 2.5, deEss: 28 },
    comp: { on: true, amount: 44 },
    pitch: { amount: 0, key: 0, scale: "chromatic" },
    doubler: { on: false, mix: 42, width: 72 },
    warmthFx: { on: false, drive: 26, radio: 0 },
    delay: { on: false, mix: 22, feedback: 28, div: "slap", pingPong: true },
    reverb: { on: true, mix: 26, type: "plate", preDelayMs: 26 },
  };
}

export const VOCAL_BOARD_PRESETS: readonly VocalBoardPreset[] = [
  {
    id: "vocal-studio",
    label: "Studio Lead",
    short: "Studio",
    description: "Balanced studio vocal: gentle optical leveling, silky air, de-ess & warm plate reverb",
    state: {
      ...defaultVocalBoardState(),
      enabled: true,
      gate: { on: true, threshold: 32 },
      tone: { warmth: 0.5, presence: 2.2, air: 3.0, deEss: 32 },
      comp: { on: true, amount: 48 },
      reverb: { on: true, mix: 26, type: "plate", preDelayMs: 28 },
    },
  },
  {
    id: "vocal-pop",
    label: "Pop Polish",
    short: "Pop",
    description: "Bright upfront pop vocal with tight leveling, subtle slapback, plate & natural pitch tune",
    state: {
      ...defaultVocalBoardState(),
      enabled: true,
      gate: { on: true, threshold: 36 },
      tone: { warmth: -0.5, presence: 3.0, air: 4.5, deEss: 44 },
      comp: { on: true, amount: 62 },
      pitch: { amount: 60, key: 0, scale: "chromatic" },
      delay: { on: true, mix: 18, feedback: 22, div: "1/8", pingPong: true },
      reverb: { on: true, mix: 28, type: "plate", preDelayMs: 32 },
    },
  },
  {
    id: "vocal-doubler",
    label: "Wide Doubler",
    short: "Wide",
    description: "Lush L/R stereo vocal thickener for huge indie & pop hooks",
    state: {
      ...defaultVocalBoardState(),
      enabled: true,
      tone: { warmth: 0.5, presence: 2.0, air: 3.5, deEss: 35 },
      comp: { on: true, amount: 52 },
      doubler: { on: true, mix: 62, width: 84 },
      reverb: { on: true, mix: 34, type: "plate", preDelayMs: 26 },
    },
  },
  {
    id: "vocal-ethereal",
    label: "Ethereal Hall",
    short: "Hall",
    description: "Dreamy wide doubler, quarter-note ping-pong echo & lush concert hall swell",
    state: {
      ...defaultVocalBoardState(),
      enabled: true,
      tone: { warmth: 1.0, presence: 1.2, air: 4.0, deEss: 40 },
      comp: { on: true, amount: 46 },
      doubler: { on: true, mix: 44, width: 78 },
      delay: { on: true, mix: 34, feedback: 44, div: "1/4", pingPong: true },
      reverb: { on: true, mix: 58, type: "hall", preDelayMs: 38 },
    },
  },
  {
    id: "vocal-warm",
    label: "Warm Slap",
    short: "Slap",
    description: "Intimate tube-preamp warmth, classic 92 ms slapback echo & wooden studio room",
    state: {
      ...defaultVocalBoardState(),
      enabled: true,
      tone: { warmth: 2.2, presence: 1.4, air: 1.5, deEss: 24 },
      comp: { on: true, amount: 42 },
      warmthFx: { on: true, drive: 34, radio: 0 },
      delay: { on: true, mix: 26, feedback: 16, div: "slap", pingPong: false },
      reverb: { on: true, mix: 20, type: "room", preDelayMs: 18 },
    },
  },
  {
    id: "vocal-radio",
    label: "Indie Radio",
    short: "Radio",
    description: "Gritty vintage tube saturation & lo-fi telephone bandpass for textured drops",
    state: {
      ...defaultVocalBoardState(),
      enabled: true,
      tone: { warmth: -2.0, presence: 3.5, air: 0, deEss: 20 },
      comp: { on: true, amount: 68 },
      warmthFx: { on: true, drive: 48, radio: 82 },
      delay: { on: true, mix: 16, feedback: 24, div: "1/8", pingPong: false },
      reverb: { on: true, mix: 18, type: "spring", preDelayMs: 12 },
    },
  },
];

export function countActiveVocalModules(s: VocalBoardState): number {
  if (!s.enabled) return 0;
  let n = 0;
  if (s.gate.on) n++;
  if (s.comp.on) n++;
  if (s.pitch.amount > 0) n++;
  if (s.doubler.on) n++;
  if (s.warmthFx.on && (s.warmthFx.drive > 1 || s.warmthFx.radio > 1)) n++;
  if (s.delay.on) n++;
  if (s.reverb.on) n++;
  return n;
}

export function hasVocalProcessing(s: VocalBoardState): boolean {
  if (!s.enabled) return false;
  if (s.gate.on || s.comp.on || s.doubler.on || s.delay.on || s.reverb.on) return true;
  if (s.warmthFx.on && (s.warmthFx.drive > 1 || s.warmthFx.radio > 1)) return true;
  return (
    Math.abs(s.tone.warmth) > 0.25 ||
    Math.abs(s.tone.presence) > 0.25 ||
    s.tone.air > 0.25 ||
    s.tone.deEss > 2
  );
}

export function mergeVocalBoardPatch(cur: VocalBoardState, patch: VocalBoardPatch): VocalBoardState {
  const validReverb = (t: unknown): t is ReverbType =>
    t === "room" || t === "plate" || t === "spring" || t === "hall";
  const validDiv = (d: unknown): d is VocalDelayDivision =>
    d === "slap" || d === "1/8" || d === "1/8." || d === "1/4";

  return {
    enabled: patch.enabled ?? cur.enabled,
    gate: {
      on: patch.gate?.on ?? cur.gate.on,
      threshold: clamp(patch.gate?.threshold ?? cur.gate.threshold, 0, 100),
    },
    tone: {
      warmth: clamp(patch.tone?.warmth ?? cur.tone.warmth, -6, 6),
      presence: clamp(patch.tone?.presence ?? cur.tone.presence, -6, 6),
      air: clamp(patch.tone?.air ?? cur.tone.air, 0, 10),
      deEss: clamp(patch.tone?.deEss ?? cur.tone.deEss, 0, 100),
    },
    comp: {
      on: patch.comp?.on ?? cur.comp.on,
      amount: clamp(patch.comp?.amount ?? cur.comp.amount, 0, 100),
    },
    pitch: {
      amount: clamp(patch.pitch?.amount ?? cur.pitch.amount, 0, 100),
      key:
        patch.pitch?.key !== undefined
          ? ((Math.round(patch.pitch.key) % 12) + 12) % 12
          : cur.pitch.key,
      scale: patch.pitch?.scale ?? cur.pitch.scale,
    },
    doubler: {
      on: patch.doubler?.on ?? cur.doubler.on,
      mix: clamp(patch.doubler?.mix ?? cur.doubler.mix, 0, 100),
      width: clamp(patch.doubler?.width ?? cur.doubler.width, 0, 100),
    },
    warmthFx: {
      on: patch.warmthFx?.on ?? cur.warmthFx.on,
      drive: clamp(patch.warmthFx?.drive ?? cur.warmthFx.drive, 0, 100),
      radio: clamp(patch.warmthFx?.radio ?? cur.warmthFx.radio, 0, 100),
    },
    delay: {
      on: patch.delay?.on ?? cur.delay.on,
      mix: clamp(patch.delay?.mix ?? cur.delay.mix, 0, 100),
      feedback: clamp(patch.delay?.feedback ?? cur.delay.feedback, 0, 82),
      div: validDiv(patch.delay?.div) ? patch.delay.div : cur.delay.div,
      pingPong: patch.delay?.pingPong ?? cur.delay.pingPong,
    },
    reverb: {
      on: patch.reverb?.on ?? cur.reverb.on,
      mix: clamp(patch.reverb?.mix ?? cur.reverb.mix, 0, 100),
      type: validReverb(patch.reverb?.type) ? patch.reverb.type : cur.reverb.type,
      preDelayMs: clamp(patch.reverb?.preDelayMs ?? cur.reverb.preDelayMs, 0, 80),
    },
  };
}

// Device-local persistence
const VOCALBOARD_KEY = "guitar-looper-vocalboard-v1";

export function loadVocalBoardState(): VocalBoardState {
  const base = defaultVocalBoardState();
  try {
    const raw = localStorage.getItem(VOCALBOARD_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as VocalBoardPatch | null;
    return parsed && typeof parsed === "object" ? mergeVocalBoardPatch(base, parsed) : base;
  } catch {
    return base;
  }
}

export function saveVocalBoardState(state: VocalBoardState): void {
  try {
    localStorage.setItem(VOCALBOARD_KEY, JSON.stringify(state));
  } catch {
    // preference only
  }
}

/** Structural key: only changes when AudioNodes need to be rewired (never on simple knob drags!). */
export function vocalTopologyKey(s: VocalBoardState): string {
  if (!s.enabled) return "bypass";
  return [
    s.gate.on ? "G" : "",
    s.comp.on ? "C" : "",
    s.warmthFx.on ? "W" : "",
    s.doubler.on ? "D" : "",
    s.delay.on ? (s.delay.pingPong ? "EP" : "EM") : "",
    s.reverb.on ? `R:${s.reverb.type}` : "",
  ].join("|");
}

export interface BuiltVocalGraph {
  update(state: VocalBoardState, bpm: number): void;
  /** Fades in over a graph that is being released, once the first sound is through (`lateS`). */
  enter(lateS: number): void;
  /** Fades out, then lets go of the nodes, so a module can be switched mid-phrase. */
  release(lateS: number): void;
  dispose(): void;
}

const SWITCH_FADE_S = 0.012;

/** Old and new chain overlap while one is swapped for the other; the two fades add up to 1. */
export function enterFade(ctx: BaseAudioContext, gain: AudioParam, lateS: number): void {
  gain.value = 0;
  smoothParam(gain, 1, ctx.currentTime + lateS, SWITCH_FADE_S);
}

export function releaseFade(ctx: BaseAudioContext, gain: AudioParam, lateS: number, done: () => void): void {
  smoothParam(gain, 0, ctx.currentTime + lateS, SWITCH_FADE_S);
  window.setTimeout(done, lateS * 1000 + SWITCH_FADE_S * 8000);
}

/** A dry rack's reverb goes further than a track's reverb slider: 62 % here is 100 % there. */
const VOCAL_REVERB_LIFT = 1.607;
const DOUBLER_LEVEL = 0.85;
/** The browser's compressor lifts what it squeezes by itself; without this normal singing hits the safety ceiling. */
const COMP_TRIM = dbToGain(-5);

/** A slap is one quick answer, so its repeats fade about three times faster. */
const SLAP_FEEDBACK = 0.33;

/** Voice and spaces share the headroom: a deep reverb or echo setting sets the voice itself back. */
function voiceShare(s: VocalBoardState): number {
  const revDip = s.reverb.on ? Math.max(0, s.reverb.mix / 100 - 0.35) * 0.78 : 0;
  const delayDip = s.delay.on ? Math.max(0, s.delay.mix / 100 - 0.55) * 0.45 : 0;
  return clamp(1 - revDip - delayDip, 0.3, 1);
}

/**
 * Reverb amount on the track's scale, which ends at 100: more in the headphones than a track can have would
 * not be in the recording. It also hears the doubles and repeats, so it takes back what they add.
 */
function reverbAmount(s: VocalBoardState): number {
  const doubles = s.doubler.on ? (s.doubler.mix / 100) * DOUBLER_LEVEL : 0;
  const repeats = s.delay.on ? s.delay.mix / 100 : 0;
  return Math.min(100, (s.reverb.mix * VOCAL_REVERB_LIFT) / Math.sqrt(voiceShare(s) ** 2 + doubles ** 2 + repeats ** 2));
}

/** `inMono`: each ping-pong repeat sounds in one ear only; folded to the middle it needs 3 dB to stay as loud. */
function echoSettings(s: VocalBoardState, bpm: number, inMono: boolean): SpaceSettings {
  return {
    chorus: null,
    echo: {
      seconds: vocalDelaySeconds(s.delay.div, bpm),
      feedback: s.delay.feedback * (s.delay.div === "slap" ? SLAP_FEEDBACK : 1),
      mix: (s.delay.mix / voiceShare(s)) * (inMono && s.delay.pingPong ? Math.SQRT2 : 1),
      pingPong: s.delay.pingPong,
    },
  };
}

/**
 * The rack's doubler, echo and reverb as effects of the recorded track (`share` 0..1 = monitor FX mix). The
 * slap has no tempo division, so it is printed into the take instead.
 */
export function printedVocalFx(s: VocalBoardState, share = 1): LayerFx {
  const fx = defaultLayerFx("clean");
  if (!s.enabled) return fx;
  const amount = (pct: number) => Math.min(100, Math.round(pct * clamp(share, 0, 1)));
  if (s.doubler.on) fx.doubler = amount(s.doubler.mix / voiceShare(s));
  if (s.delay.on && s.delay.div !== "slap") {
    fx.delay = amount(s.delay.mix / voiceShare(s));
    fx.delayFeedback = s.delay.feedback;
    fx.delayDiv = s.delay.div;
    fx.pingPong = s.delay.pingPong;
  }
  if (s.reverb.on) {
    fx.reverb = amount(reverbAmount(s));
    fx.reverbType = s.reverb.type;
  }
  return fx;
}

const GATE_FLOOR_DB = -28;
/** Level the gate's fixed curve opens at; the threshold knob brings the voice to it. */
const GATE_REF_DB = -30;

/** Reads the follower as the RMS level of a sung vowel. */
const GATE_LEVEL_SCALE = 1.2;

const curveOf = (n: number, f: (x: number) => number): Float32Array<ArrayBuffer> => {
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) curve[i] = f((i * 2) / (n - 1) - 1);
  return curve;
};
let gateCurves: { level: Float32Array<ArrayBuffer>; positive: Float32Array<ArrayBuffer>; law: Float32Array<ArrayBuffer> } | null = null;

/** The follower works on the square root of loudness, so quiet detail survives the curve lookup. */
function voiceGateCurves() {
  gateCurves ??= {
    level: curveOf(4097, (x) => Math.sqrt(Math.abs(x))),
    positive: curveOf(3, (x) => Math.max(0, x)),
    law: curveOf(4097, (e) => {
      const db = 40 * Math.log10(Math.max(1e-4, e * GATE_LEVEL_SCALE)) - GATE_REF_DB;
      return dbToGain(clamp(db * 2.5, GATE_FLOOR_DB, 0));
    }),
  };
  return gateCurves;
}

/**
 * Build a studio-grade stereo Vocal FX graph on any BaseAudioContext (live interactive monitor
 * or OfflineAudioContext). Returns a smooth `.update(state, bpm)` handle so dragging any slider
 * adjusts AudioParams click-free without tearing down delay lines or reverb tails. `toneOnly` leaves
 * out what `printedVocalFx` hands to the track.
 */
export function buildVocalBoardGraph(
  ctx: BaseAudioContext,
  inputMono: AudioNode,
  outputDest: AudioNode,
  initialState: VocalBoardState,
  initialBpm: number,
  startAt = 0,
  toneOnly = false,
): BuiltVocalGraph {
  const nodes: AudioNode[] = [];
  const oscs: OscillatorNode[] = [];
  const updates: ((state: VocalBoardState, bpm: number) => void)[] = [];
  let echo: FxStage<SpaceSettings> | null = null;
  let settled = false;
  const track = <T extends AudioNode>(n: T): T => {
    nodes.push(n);
    return n;
  };
  const gain = (value = 1): GainNode => {
    const g = track(ctx.createGain());
    g.gain.value = value;
    return g;
  };
  const filter = (type: BiquadFilterType, hz: number, q?: number, db?: number): BiquadFilterNode => {
    const f = track(ctx.createBiquadFilter());
    f.type = type;
    f.frequency.value = hz;
    if (q !== undefined) f.Q.value = q;
    if (db !== undefined) f.gain.value = db;
    return f;
  };
  const shaper = (curve: Float32Array<ArrayBuffer>, oversample: OverSampleType = "none"): WaveShaperNode => {
    const w = track(ctx.createWaveShaper());
    w.curve = curve;
    w.oversample = oversample;
    return w;
  };
  const chain = (...path: AudioNode[]): AudioNode => {
    for (let i = 1; i < path.length; i++) path[i - 1].connect(path[i]);
    return path[path.length - 1];
  };
  /** Jumps to its setting when the graph is built, glides afterwards. */
  const move = (param: AudioParam, value: number, glideS = 0.015) => {
    if (settled) smoothParam(param, value, ctx.currentTime, glideS);
    else param.value = value;
  };

  // Plosive / mic-stand rumble high-pass (always active, transparent 92 Hz)
  const hpf = filter("highpass", 92, -3.01); // Q in dB: flat down to the corner
  inputMono.connect(hpf);
  let cur: AudioNode = hpf;

  if (initialState.enabled) {
    // 1. Noise gate, followed in the audio graph itself: the same live, printed and on any display
    if (initialState.gate.on) {
      const curves = voiceGateCurves();
      const sense = gain();
      const fast = chain(hpf, sense, shaper(curves.level), filter("lowpass", 22, -6), filter("lowpass", 55, -6));
      // Opens with the fast follower, closes with the slow one: word endings are not clipped off
      const slow = filter("lowpass", 3, -6);
      const env = gain();
      const rise = gain();
      const minusSlow = gain(-1);
      chain(fast, slow, env);
      chain(slow, minusSlow, rise);
      chain(fast, rise, shaper(curves.positive), env);
      const gate = gain(0);
      chain(env, shaper(curves.law)).connect(gate.gain);
      cur = chain(cur, gate);
      updates.push((s) => move(sense.gain, dbToGain(GATE_REF_DB - (-60 + (s.gate.threshold / 100) * 34))));
    }

    // 2. Always-wired 4-band Studio Vocal Tone Sculpt (zero rebuild on EQ/de-ess drag!)
    const warmEq = filter("lowshelf", 215);
    const presEq = filter("peaking", 3200, 1.05);
    const airEq = filter("highshelf", 9800);
    const deEssEq = filter("peaking", 6850, 2.6);
    cur = chain(cur, warmEq, presEq, airEq, deEssEq);
    updates.push((s) => {
      move(warmEq.gain, s.tone.warmth);
      move(presEq.gain, s.tone.presence);
      move(airEq.gain, s.tone.air);
      move(deEssEq.gain, -(s.tone.deEss / 100) * 9.5);
    });

    // 3. LA-2A Style Smooth Optical Vocal Compressor
    if (initialState.comp.on && typeof ctx.createDynamicsCompressor === "function") {
      const comp = track(ctx.createDynamicsCompressor());
      comp.knee.value = 18;
      comp.attack.value = 0.012;
      comp.release.value = 0.17;
      const makeup = gain();
      cur = chain(cur, comp, makeup);
      updates.push((s) => {
        const amt = s.comp.amount / 100;
        move(comp.threshold, -14 - amt * 24, 0.02);
        move(comp.ratio, 2.0 + amt * 5.5, 0.02);
        move(makeup.gain, (1 + amt * 0.42) * COMP_TRIM, 0.02);
      });
    }

    // 4. Analog Tube Preamp Warmth + Vintage Radio/Megaphone Bandpass
    if (initialState.warmthFx.on) {
      const pre = gain();
      const post = gain();
      cur = chain(cur, pre, shaper(makeVocalWarmthCurve(), "4x"), filter("highpass", 32), post);
      updates.push(warmthDrive(ctx, pre.gain, post.gain));

      const radioHp = filter("highpass", 25, 0.85);
      const radioLp = filter("lowpass", 19500, 0.95);
      cur = chain(cur, radioHp, radioLp);
      updates.push((s) => {
        const [lowHz, highHz] = radioBand(s.warmthFx.radio);
        move(radioHp.frequency, lowHz, 0.02);
        move(radioLp.frequency, highHz, 0.02);
      });
    }

    const voice = gain();
    cur = chain(cur, voice);
    updates.push((s) => move(voice.gain, voiceShare(s), 0.02));

    // 5. Doubler, echo and reverb, in the order and with the levels a recorded track has them
    if (initialState.doubler.on && !toneOnly) {
      const sum = gain();
      const both = track(ctx.createChannelMerger(2));
      const low = filter("highpass", 220); // the middle keeps the body
      cur.connect(low);
      ([[0.013, 0.42], [0.021, 0.57]] as const).forEach(([delayS, hz], ear) => {
        const line = track(ctx.createDelay(0.1));
        line.delayTime.value = delayS;
        const lfo = track(ctx.createOscillator());
        lfo.frequency.value = hz;
        const swing = gain();
        chain(lfo, swing).connect(line.delayTime);
        lfo.start(startAt);
        oscs.push(lfo);
        const wet = gain();
        chain(low, line, wet).connect(both, 0, ear);
        updates.push((s) => {
          // The same bend in both ears, 9 cents at full width: two takes by one singer
          move(swing.gain, chorusSwingS(3 + (s.doubler.width / 100) * 6, hz));
          move(wet.gain, ((s.doubler.mix / 100) * DOUBLER_LEVEL) / voiceShare(s));
        });
      });
      cur.connect(sum);
      both.connect(sum);
      cur = sum;
    }

    const slap = initialState.delay.div === "slap";
    if (initialState.delay.on && (!toneOnly || slap)) {
      const stage = buildSpace(ctx, echoSettings(initialState, initialBpm, toneOnly), startAt);
      echo = stage;
      cur.connect(stage.input);
      cur = stage.output;
      updates.push((s, bpm) => {
        if (settled) stage.update(echoSettings(s, bpm, toneOnly));
      });
    }

    if (initialState.reverb.on && !toneOnly && typeof ctx.createConvolver === "function") {
      const sum = gain();
      const gap = track(ctx.createDelay(0.15));
      const conv = track(ctx.createConvolver());
      conv.normalize = false;
      conv.buffer = reverbIrBuffer(ctx, initialState.reverb.type);
      const wet = gain();
      chain(cur, gap, conv, wet, sum);
      cur = chain(cur, sum);
      updates.push((s) => {
        move(gap.delayTime, clamp(s.reverb.preDelayMs, 0, 80) / 1000, 0.02);
        move(wet.gain, reverbWetGain(100) * (reverbAmount(s) / 100), 0.02);
      });
    }
  }

  // A printed voice plays through its track's voice tone; take that out here, or the tone is applied twice
  if (toneOnly) {
    const strip = TONE_PRESETS.voice;
    cur = chain(
      cur,
      filter("lowshelf", strip.lowShelfHz, undefined, -strip.lowShelfDb),
      filter("peaking", strip.midHz, strip.midQ, -strip.midDb),
      filter("highshelf", strip.highHz, undefined, -strip.highDb),
    );
  }

  // Transparent safety ceiling limiter (100% linear below 0.76)
  const fade = gain();
  chain(cur, shaper(makeSoftLimiterCurve()), fade, outputDest);

  const update = (state: VocalBoardState, bpm: number) => {
    for (const u of updates) u(state, bpm);
  };
  update(initialState, initialBpm);
  settled = true;

  const dispose = () => {
    for (const o of oscs) {
      try { o.stop(); } catch { /* ignore */ }
    }
    echo?.dispose();
    for (const n of nodes) {
      try { n.disconnect(); } catch { /* ignore */ }
    }
  };
  return {
    update,
    enter: (lateS) => enterFade(ctx, fade.gain, lateS),
    release: (lateS) => releaseFade(ctx, fade.gain, lateS, () => {
      try { inputMono.disconnect(hpf); } catch { /* ignore */ }
      dispose();
    }),
    dispose,
  };
}

/** Radio filter band for a 0..100 setting: wide open at 0, then closing in without a jump. */
export function radioBand(radioPct: number): readonly [lowHz: number, highHz: number] {
  const rf = clamp(radioPct, 0, 100) / 100;
  const knee = 0.15;
  const at = Math.max(rf, knee);
  const low = 220 + at * 440;
  const high = 9500 - at * 7200;
  const open = Math.min(1, rf / knee);
  return [25 * Math.pow(low / 25, open), 19500 * Math.pow(high / 19500, open)];
}

/** Gain into and out of the warmth curve: quiet singing keeps its level, loud singing leans into it. */
export function warmthGains(drivePct: number): readonly [pre: number, post: number] {
  const amt = clamp(drivePct, 0, 100) / 100;
  const push = Math.max(0.1, amt * 8);
  return [push / STAGE_RANGE, dbToGain(amt * 6) / push];
}

const DRIVE_GLIDE_S = 0.08;

/**
 * Moves both gains in step along straight lines in dB, so their product never bulges on the way. With the
 * usual glide the voice would shout for a moment when the knob jumps from 0 to 40 %.
 */
function warmthDrive(ctx: BaseAudioContext, pre: AudioParam, post: AudioParam): (s: VocalBoardState) => void {
  let from: readonly [number, number] | null = null;
  let to: readonly [number, number] = [1, 1];
  let startS = 0;
  return (s) => {
    const next = warmthGains(s.warmthFx.drive);
    const now = ctx.currentTime;
    if (!from) {
      from = to = next;
      [pre.value, post.value] = next;
      return;
    }
    if (next[0] === to[0] && next[1] === to[1]) return;
    const along = clamp((now - startS) / DRIVE_GLIDE_S, 0, 1);
    const at = [0, 1].map((i) => from![i] * Math.pow(to[i] / from![i], along)) as [number, number];
    [pre, post].forEach((param, i) => {
      param.cancelScheduledValues(now);
      param.setValueAtTime(at[i], now);
      param.exponentialRampToValueAtTime(next[i], now + DRIVE_GLIDE_S);
    });
    from = at;
    to = next;
    startS = now;
  };
}

/** Processing delay of the browser's compressor (6 ms look-ahead) and of the oversampled preamp, in samples. */
export function vocalLatencySamples(state: VocalBoardState, sampleRate: number): number {
  if (!state.enabled) return 0;
  const warmthLatency = state.warmthFx.on ? ampLatencySamples({ drive: { type: "warm", gain: 50, tone: 55 }, cab: "direct" }) : 0;
  return (state.comp.on ? Math.round(0.006 * sampleRate) : 0) + warmthLatency;
}

/**
 * Bake the tone half of the rack into a recorded mono vocal take (used when "Print FX" is active). The loop
 * plays twice and the second pass is kept, so the slap and the gate carry across Beat 1.
 */
export async function renderVocalBoardOffline(
  samples: Float32Array,
  sampleRate: number,
  state: VocalBoardState,
  bpm: number,
  loops = true, // false: a stretch that does not come round, so its end never rings into its start
): Promise<Float32Array> {
  if (samples.length === 0 || !hasVocalProcessing(state) || typeof OfflineAudioContext === "undefined") {
    return samples;
  }
  const n = samples.length;
  const late = vocalLatencySamples(state, sampleRate);

  try {
    const off = new OfflineAudioContext(1, (loops ? n * 2 : n) + late, sampleRate);
    const buf = off.createBuffer(1, n, sampleRate);
    buf.getChannelData(0).set(samples);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.loop = loops;
    buildVocalBoardGraph(off, src, off.destination, state, bpm, 0, true);
    src.start(0);
    const rendered = await off.startRendering();
    return loops ? loopFromSecondPass(rendered.getChannelData(0), n, late, sampleRate) : rendered.getChannelData(0).slice(late, late + n);
  } catch {
    return samples;
  }
}
