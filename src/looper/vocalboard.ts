import type { AutotuneScale } from "./autotune";
import { loopFromSecondPass } from "./dsp";
import {
  clamp,
  makeSoftLimiterCurve,
  makeTapeSatCurve,
  makeVocalWarmthCurve,
  reverbIrBuffer,
  smoothParam,
  type ReverbType,
} from "./fxDsp";
import { delayDivisionBeats, type DelayDivision } from "./presets";

// Dedicated real-time & offline studio vocal effects rig for Piekey's looper.
// Signal chain:
//   Plosive HPF (95 Hz) -> Noise Gate -> Vocal Sculpt EQ (Warmth / Presence / Air / De-Ess)
//   -> Optical Vocal Comp -> Tube Preamp Warmth / Radio Filter
//   -> Parallel Stereo Doubler + Slap/Ping-Pong Vocal Echo + Pre-Delayed Studio Plate/Room/Hall Reverb
//   -> Transparent Soft Ceiling Limiter.
//
// Supports smooth, click-free live AudioParam updates (zero graph rebuild while dragging knobs)
// and identical offline rendering when Print FX is enabled on recorded vocal tracks.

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
  gateGain: GainNode | null;
  update(state: VocalBoardState, bpm: number): void;
  dispose(): void;
}

/**
 * Build a studio-grade stereo Vocal FX graph on any BaseAudioContext (live interactive monitor
 * or OfflineAudioContext). Returns a smooth `.update(state, bpm)` handle so dragging any slider
 * adjusts AudioParams click-free without tearing down delay lines or reverb tails.
 */
export function buildVocalBoardGraph(
  ctx: BaseAudioContext,
  inputMono: AudioNode,
  outputDest: AudioNode,
  initialState: VocalBoardState,
  initialBpm: number,
  startAt = 0,
): BuiltVocalGraph {
  const nodes: AudioNode[] = [];
  const oscs: OscillatorNode[] = [];
  const track = <T extends AudioNode>(n: T): T => {
    nodes.push(n);
    return n;
  };

  // Plosive / mic-stand rumble high-pass (always active, transparent 92 Hz)
  const hpf = track(ctx.createBiquadFilter());
  hpf.type = "highpass";
  hpf.frequency.value = 92;
  hpf.Q.value = 0.707;
  inputMono.connect(hpf);
  let cur: AudioNode = hpf;

  // Dynamic pointers updated smoothly in `update()`
  let gateGain: GainNode | null = null;
  let warmEq: BiquadFilterNode | null = null;
  let presEq: BiquadFilterNode | null = null;
  let airEq: BiquadFilterNode | null = null;
  let deEssEq: BiquadFilterNode | null = null;
  let compNode: DynamicsCompressorNode | null = null;
  let compMakeup: GainNode | null = null;
  let drivePre: GainNode | null = null;
  let driveShaper: WaveShaperNode | null = null;
  let drivePost: GainNode | null = null;
  let radioHp: BiquadFilterNode | null = null;
  let radioLp: BiquadFilterNode | null = null;
  let lastDriveCurve = -1;
  let dblWetL: GainNode | null = null;
  let dblWetR: GainNode | null = null;
  let dblModL: GainNode | null = null;
  let dblModR: GainNode | null = null;
  let delayL: DelayNode | null = null;
  let delayR: DelayNode | null = null;
  let delayFb: GainNode | null = null;
  let delayWet: GainNode | null = null;
  let revPreDelay: DelayNode | null = null;
  let revWet: GainNode | null = null;
  let dryVocalGain: GainNode | null = null;

  if (initialState.enabled) {
    // 1. Optional smooth Noise Gate (driven by live envelope follower or offline envelope schedule)
    if (initialState.gate.on) {
      gateGain = track(ctx.createGain());
      gateGain.gain.value = 1;
      cur.connect(gateGain);
      cur = gateGain;
    }

    // 2. Always-wired 4-band Studio Vocal Tone Sculpt (zero rebuild on EQ/de-ess drag!)
    warmEq = track(ctx.createBiquadFilter());
    warmEq.type = "lowshelf";
    warmEq.frequency.value = 215;

    presEq = track(ctx.createBiquadFilter());
    presEq.type = "peaking";
    presEq.frequency.value = 3200;
    presEq.Q.value = 1.05;

    airEq = track(ctx.createBiquadFilter());
    airEq.type = "highshelf";
    airEq.frequency.value = 9800;

    deEssEq = track(ctx.createBiquadFilter());
    deEssEq.type = "peaking";
    deEssEq.frequency.value = 6850;
    deEssEq.Q.value = 2.6;

    cur.connect(warmEq);
    warmEq.connect(presEq);
    presEq.connect(airEq);
    airEq.connect(deEssEq);
    cur = deEssEq;

    // 3. LA-2A Style Smooth Optical Vocal Compressor
    if (initialState.comp.on && typeof ctx.createDynamicsCompressor === "function") {
      compNode = track(ctx.createDynamicsCompressor());
      compNode.knee.value = 18;
      compNode.attack.value = 0.012;
      compNode.release.value = 0.17;
      compMakeup = track(ctx.createGain());
      cur.connect(compNode);
      compNode.connect(compMakeup);
      cur = compMakeup;
    }

    // 4. Analog Tube Preamp Warmth + Vintage Radio/Megaphone Bandpass
    if (initialState.warmthFx.on) {
      if (typeof ctx.createWaveShaper === "function") {
        drivePre = track(ctx.createGain());
        driveShaper = track(ctx.createWaveShaper());
        driveShaper.oversample = "4x";
        const dcHpf = track(ctx.createBiquadFilter());
        dcHpf.type = "highpass";
        dcHpf.frequency.value = 32;
        drivePost = track(ctx.createGain());
        cur.connect(drivePre);
        drivePre.connect(driveShaper);
        driveShaper.connect(dcHpf);
        dcHpf.connect(drivePost);
        cur = drivePost;
      }
      radioHp = track(ctx.createBiquadFilter());
      radioHp.type = "highpass";
      radioHp.Q.value = 0.85;
      radioLp = track(ctx.createBiquadFilter());
      radioLp.type = "lowpass";
      radioLp.Q.value = 0.95;
      cur.connect(radioHp);
      radioHp.connect(radioLp);
      cur = radioLp;
    }

    // 5. Stereo Parallel FX Bus (Dry Center + Wide Stereo Doubler + Ping-Pong/Slap Echo + Pre-Delayed Reverb)
    const stereoMerger = typeof ctx.createChannelMerger === "function" ? track(ctx.createChannelMerger(2)) : null;
    const sumL = track(ctx.createGain());
    const sumR = track(ctx.createGain());
    const fxOut = track(ctx.createGain());
    dryVocalGain = track(ctx.createGain());
    dryVocalGain.gain.value = 1;

    // Center dry vocal feeds both L and R equally
    cur.connect(dryVocalGain);
    dryVocalGain.connect(sumL);
    dryVocalGain.connect(sumR);

    // 5a. True Stereo Haas + Micro-Pitch Vocal Doubler (HPF 240 Hz keeps center body rock-solid!)
    if (initialState.doubler.on && typeof ctx.createDelay === "function") {
      const dblHp = track(ctx.createBiquadFilter());
      dblHp.type = "highpass";
      dblHp.frequency.value = 240;
      const dL = track(ctx.createDelay(0.1));
      dL.delayTime.value = 0.012;
      const dR = track(ctx.createDelay(0.1));
      dR.delayTime.value = 0.021;

      if (typeof ctx.createOscillator === "function") {
        const lfoL = track(ctx.createOscillator());
        lfoL.type = "sine";
        lfoL.frequency.value = 0.42;
        const lfoR = track(ctx.createOscillator());
        lfoR.type = "sine";
        lfoR.frequency.value = 0.57;
        dblModL = track(ctx.createGain());
        dblModR = track(ctx.createGain());
        lfoL.connect(dblModL);
        dblModL.connect(dL.delayTime);
        lfoR.connect(dblModR);
        dblModR.connect(dR.delayTime);
        lfoL.start(startAt);
        lfoR.start(startAt);
        oscs.push(lfoL, lfoR);
      }

      dblWetL = track(ctx.createGain());
      dblWetR = track(ctx.createGain());
      cur.connect(dblHp);
      dblHp.connect(dL);
      dblHp.connect(dR);
      dL.connect(dblWetL);
      dR.connect(dblWetR);
      dblWetL.connect(sumL);
      dblWetR.connect(sumR);
    }

    // 5b. Vocal Slapback / Stereo Ping-Pong Echo (band-limited 320 Hz - 3.3 kHz + tape saturation)
    if (initialState.delay.on && typeof ctx.createDelay === "function") {
      const dHp = track(ctx.createBiquadFilter());
      dHp.type = "highpass";
      dHp.frequency.value = 320;
      const dLp = track(ctx.createBiquadFilter());
      dLp.type = "lowpass";
      dLp.frequency.value = 4600;
      delayFb = track(ctx.createGain());
      delayWet = track(ctx.createGain());

      cur.connect(dHp);
      dHp.connect(dLp);

      if (initialState.delay.pingPong) {
        delayL = track(ctx.createDelay(2.2));
        delayR = track(ctx.createDelay(2.2));
        const fbSat = typeof ctx.createWaveShaper === "function" ? track(ctx.createWaveShaper()) : null;
        if (fbSat) fbSat.curve = makeTapeSatCurve();

        dLp.connect(delayL);
        delayL.connect(delayR);
        if (fbSat) {
          delayR.connect(fbSat);
          fbSat.connect(delayFb);
        } else {
          delayR.connect(delayFb);
        }
        delayFb.connect(delayL);

        const ppMerge = stereoMerger ? track(ctx.createChannelMerger(2)) : null;
        if (ppMerge) {
          delayL.connect(ppMerge, 0, 0);
          delayR.connect(ppMerge, 0, 1);
          ppMerge.connect(delayWet);
          delayWet.connect(fxOut);
        } else {
          delayL.connect(delayWet);
          delayR.connect(delayWet);
          delayWet.connect(sumL);
          delayWet.connect(sumR);
        }
      } else {
        delayL = track(ctx.createDelay(2.2));
        dLp.connect(delayL);
        delayL.connect(delayFb);
        delayFb.connect(dLp);
        delayL.connect(delayWet);
        delayWet.connect(sumL);
        delayWet.connect(sumR);
      }
    }

    // 5c. Pre-Delayed Studio Stereo Reverb (Plate / Room / Spring / Hall)
    if (initialState.reverb.on && typeof ctx.createConvolver === "function") {
      revPreDelay = typeof ctx.createDelay === "function" ? track(ctx.createDelay(0.15)) : null;
      const conv = track(ctx.createConvolver());
      conv.normalize = false;
      conv.buffer = reverbIrBuffer(ctx, initialState.reverb.type);
      revWet = track(ctx.createGain());
      if (revPreDelay) {
        cur.connect(revPreDelay);
        revPreDelay.connect(conv);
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

  // Transparent safety ceiling limiter (100% linear below 0.76)
  if (typeof ctx.createWaveShaper === "function") {
    const safety = track(ctx.createWaveShaper());
    safety.curve = makeSoftLimiterCurve();
    cur.connect(safety);
    safety.connect(outputDest);
  } else {
    cur.connect(outputDest);
  }

  const update = (state: VocalBoardState, bpm: number) => {
    const now = ctx.currentTime;
    if (warmEq) smoothParam(warmEq.gain, state.tone.warmth, now);
    if (presEq) smoothParam(presEq.gain, state.tone.presence, now);
    if (airEq) smoothParam(airEq.gain, state.tone.air, now);
    if (deEssEq) {
      const deEssDb = -(state.tone.deEss / 100) * 9.5;
      smoothParam(deEssEq.gain, deEssDb, now);
    }
    if (compNode && compMakeup) {
      const amt = state.comp.amount / 100;
      smoothParam(compNode.threshold, -14 - amt * 24, now, 0.02);
      smoothParam(compNode.ratio, 2.0 + amt * 5.5, now, 0.02);
      smoothParam(compMakeup.gain, 1 + amt * 0.42, now, 0.02);
    }
    if (drivePre && driveShaper && drivePost) {
      const drv = state.warmthFx.drive;
      const amt = drv / 100;
      // Unity-gain tube warmth curve handles saturation directly — zero gain jump!
      smoothParam(drivePre.gain, 1.0 + amt * 0.25, now);
      if (lastDriveCurve !== Math.round(drv)) {
        lastDriveCurve = Math.round(drv);
        driveShaper.curve = makeVocalWarmthCurve(drv);
      }
      smoothParam(drivePost.gain, 0.96 / (1 + amt * 0.16), now);
    }
    if (radioHp && radioLp) {
      const rf = state.warmthFx.radio / 100;
      smoothParam(radioHp.frequency, rf < 0.02 ? 25 : 220 + rf * 440, now, 0.02);
      smoothParam(radioLp.frequency, rf < 0.02 ? 19500 : 9500 - rf * 7200, now, 0.02);
    }
    if (dblWetL && dblWetR) {
      const mix = (state.doubler.mix / 100) * 0.88;
      const width = state.doubler.width / 100;
      smoothParam(dblWetL.gain, mix, now);
      smoothParam(dblWetR.gain, mix, now);
      if (dblModL) smoothParam(dblModL.gain, 0.0014 + width * 0.0038, now);
      if (dblModR) smoothParam(dblModR.gain, 0.0016 + width * 0.0042, now);
    }
    if (delayL && delayFb && delayWet) {
      const dSec = vocalDelaySeconds(state.delay.div, bpm);
      const fb = (state.delay.feedback / 100) * (state.delay.div === "slap" ? 0.35 : 0.76);
      const wet = (state.delay.mix / 100) * 1.05;
      smoothParam(delayL.delayTime, dSec, now, 0.03);
      if (delayR) smoothParam(delayR.delayTime, dSec, now, 0.03);
      smoothParam(delayFb.gain, fb, now, 0.02);
      smoothParam(delayWet.gain, wet, now, 0.02);
    }
    if (revWet) {
      const mix = state.reverb.mix / 100;
      smoothParam(revWet.gain, mix * 2.25, now, 0.02);
    }
    if (revPreDelay) {
      smoothParam(revPreDelay.delayTime, clamp(state.reverb.preDelayMs, 0, 80) / 1000, now, 0.02);
    }
    if (dryVocalGain) {
      const revDip = state.reverb.on ? Math.max(0, state.reverb.mix / 100 - 0.35) * 0.78 : 0;
      const delayDip = state.delay.on ? Math.max(0, state.delay.mix / 100 - 0.55) * 0.45 : 0;
      smoothParam(dryVocalGain.gain, clamp(1 - revDip - delayDip, 0.3, 1), now, 0.02);
    }
  };

  update(initialState, initialBpm);

  return {
    gateGain,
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

/** Processing delay of the browser's compressor (6 ms look-ahead) and of the oversampled preamp, in samples. */
function vocalLatencySamples(state: VocalBoardState, sampleRate: number): number {
  return (state.comp.on ? Math.round(0.006 * sampleRate) : 0) + (state.warmthFx.on ? 192 : 0);
}

/**
 * Render a recorded mono vocal loop take through the exact same `VocalBoardState` chain offline
 * when "Print FX" is enabled. Wraps 2 passes internally for delay/reverb/doubler so tails carry
 * seamlessly across Beat 1.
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
  const totalLen = (loops ? n * 2 : n) + late;

  try {
    const off = new OfflineAudioContext(1, totalLen, sampleRate);
    const buf = off.createBuffer(1, samples.length, sampleRate);
    buf.getChannelData(0).set(samples);

    const src = off.createBufferSource();
    src.buffer = buf;
    src.loop = loops;
    src.loopStart = 0;
    src.loopEnd = buf.duration;

    const graph = buildVocalBoardGraph(off, src, off.destination, state, bpm, 0);

    // Pre-schedule smooth vocal noise gate envelope when Gate is active
    if (graph.gateGain && state.gate.on) {
      const hop = Math.max(64, Math.round(sampleRate * 0.01));
      const threshDb = -60 + (state.gate.threshold / 100) * 34;
      const threshLin = Math.pow(10, threshDb / 20);
      let gateEnv = 1;
      for (let pos = 0; pos < totalLen; pos += hop) {
        let sq = 0;
        for (let k = 0; k < hop; k++) {
          const x = samples[(pos + k) % samples.length];
          sq += x * x;
        }
        const rms = Math.sqrt(sq / hop);
        const target = rms >= threshLin ? 1 : rms >= threshLin * 0.65 ? 0.35 : 0.04;
        gateEnv = target > gateEnv ? gateEnv * 0.3 + target * 0.7 : gateEnv * 0.88 + target * 0.12;
        graph.gateGain.gain.setValueAtTime(gateEnv, pos / sampleRate);
      }
    }

    src.start(0);
    const rendered = await off.startRendering();
    graph.dispose();
    return loopFromSecondPass(rendered.getChannelData(0), n, late, sampleRate);
  } catch {
    return samples;
  }
}
