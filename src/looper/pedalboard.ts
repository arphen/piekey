import { roomIrBuffer } from "../audio/room";
import { delayDivisionBeats, type DelayDivision, type InputChannelMode } from "./presets";

// Real-time low-latency guitar monitor & stompbox pedalboard for Piekey's looper.
// Runs on a dedicated `latencyHint: "interactive"` AudioContext (~6–12 ms on an audio interface)
// so live headphone monitoring feels immediate under your fingers while multi-track loop playback
// stays crackle-free on Tone's playback-buffered context.
//
// The exact same `buildPedalboardChain` topology powers `renderPedalboardOffline` so turning on
// "Record FX" prints the exact live pedal tone you heard onto your recorded loop track.

export type DriveType = "od" | "crunch" | "fuzz";
export type MonitorMode = "off" | "live" | "rec";

export interface PedalboardState {
  enabled: boolean;
  comp: { on: boolean; amount: number }; // 0..100
  drive: { on: boolean; type: DriveType; gain: number; tone: number }; // 0..100
  wah: { on: boolean; depth: number; sensitivity: number }; // 0..100
  phaser: { on: boolean; rate: number; depth: number }; // 0..100
  chorus: { on: boolean; depth: number; rate: number }; // 0..100
  tremolo: { on: boolean; depth: number; rate: number }; // 0..100
  delay: { on: boolean; mix: number; feedback: number; div: DelayDivision };
  reverb: { on: boolean; mix: number }; // 0..100
  eq: { bass: number; mid: number; treble: number }; // -10..+10 dB
  level: number; // 0..1.5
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
  comp: "Evens out soft & loud picking and adds smooth sustain.",
  drive: "Warm tube overdrive, rock crunch, or thick vintage fuzz with amp cab warmth.",
  wah: "Funky filter sweep that opens automatically with how hard you pick.",
  phaser: "Swirling 4-stage psychedelic swoosh across the mids.",
  chorus: "Lush, shimmering doubled-guitar width.",
  tremolo: "Classic pulsing vintage tube-amp volume wave.",
  delay: "Warm tape echoes locked to the looper's tempo.",
  reverb: "Natural wooden studio room & hall space.",
} as const;

export function defaultPedalboardState(): PedalboardState {
  return {
    enabled: true,
    comp: { on: false, amount: 35 },
    drive: { on: false, type: "od", gain: 42, tone: 58 },
    wah: { on: false, depth: 62, sensitivity: 58 },
    phaser: { on: false, rate: 36, depth: 58 },
    chorus: { on: false, depth: 48, rate: 34 },
    tremolo: { on: false, depth: 55, rate: 48 },
    delay: { on: false, mix: 32, feedback: 38, div: "1/8." },
    reverb: { on: true, mix: 22 },
    eq: { bass: 0, mid: 0, treble: 0 },
    level: 0.92,
  };
}

export const PEDALBOARD_PRESETS: readonly PedalboardPreset[] = [
  {
    id: "clean-studio",
    label: "Clean Studio",
    description: "Balanced studio clean with gentle sustain and warm wooden room air",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 28 },
      reverb: { on: true, mix: 24 },
      eq: { bass: 1, mid: 0, treble: 1.5 },
    },
  },
  {
    id: "blues-od",
    label: "Blues OD",
    description: "Touch-sensitive warm tube overdrive that cleans up when you pick softly",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 30 },
      drive: { on: true, type: "od", gain: 44, tone: 58 },
      reverb: { on: true, mix: 26 },
      eq: { bass: 1, mid: 2.5, treble: 0.5 },
    },
  },
  {
    id: "classic-crunch",
    label: "Classic Crunch",
    description: "Punchy British rock rhythm crunch with subtle room depth",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      drive: { on: true, type: "crunch", gain: 68, tone: 54 },
      reverb: { on: true, mix: 20 },
      eq: { bass: 1.5, mid: 3, treble: 1 },
    },
  },
  {
    id: "fuzz-lead",
    label: "Fuzz Lead",
    description: "Thick singing vintage fuzz with tempo-synced tape echo for solos",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 42 },
      drive: { on: true, type: "fuzz", gain: 78, tone: 46 },
      delay: { on: true, mix: 30, feedback: 36, div: "1/8." },
      reverb: { on: true, mix: 28 },
      eq: { bass: 2, mid: 2, treble: -1 },
    },
  },
  {
    id: "funk-wah",
    label: "Funk Auto-Wah",
    description: "Pick-reactive envelope filter + tight compression for groovy rhythm",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 52 },
      wah: { on: true, depth: 74, sensitivity: 68 },
      reverb: { on: true, mix: 16 },
      eq: { bass: -1, mid: 2, treble: 2 },
    },
  },
  {
    id: "psych-phaser",
    label: "Phaser Swirl",
    description: "Warm overdrive into a slow psychedelic 4-stage phaser & dotted-eighth echo",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      drive: { on: true, type: "od", gain: 38, tone: 55 },
      phaser: { on: true, rate: 30, depth: 72 },
      delay: { on: true, mix: 36, feedback: 44, div: "1/8." },
      reverb: { on: true, mix: 38 },
      eq: { bass: 0.5, mid: 1, treble: 1 },
    },
  },
  {
    id: "dreamy-chorus",
    label: "Dreamy Chorus",
    description: "Shimmering indie chorus, tempo-synced echo and lush ambient space",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 34 },
      chorus: { on: true, depth: 62, rate: 32 },
      delay: { on: true, mix: 42, feedback: 48, div: "1/8." },
      reverb: { on: true, mix: 62 },
      eq: { bass: 0, mid: -1, treble: 2.5 },
    },
  },
  {
    id: "surf-tremolo",
    label: "Surf Tremolo",
    description: "Sparkly vintage clean amp with hypnotic tremolo pulse and big room",
    state: {
      ...defaultPedalboardState(),
      enabled: true,
      comp: { on: true, amount: 26 },
      tremolo: { on: true, depth: 68, rate: 54 },
      reverb: { on: true, mix: 54 },
      eq: { bass: 0, mid: -1.5, treble: 3.5 },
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

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

export function mergePedalboardPatch(cur: PedalboardState, patch: PedalboardPatch): PedalboardState {
  return {
    enabled: patch.enabled ?? cur.enabled,
    comp: {
      on: patch.comp?.on ?? cur.comp.on,
      amount: clamp(patch.comp?.amount ?? cur.comp.amount, 0, 100),
    },
    drive: {
      on: patch.drive?.on ?? cur.drive.on,
      type: patch.drive?.type ?? cur.drive.type,
      gain: clamp(patch.drive?.gain ?? cur.drive.gain, 0, 100),
      tone: clamp(patch.drive?.tone ?? cur.drive.tone, 0, 100),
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
    },
    reverb: {
      on: patch.reverb?.on ?? cur.reverb.on,
      mix: clamp(patch.reverb?.mix ?? cur.reverb.mix, 0, 100),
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

export function loadPrintPedals(): boolean {
  try {
    const raw = localStorage.getItem(PRINT_PEDALS_KEY);
    if (raw === null) return true; // default ON when pedals are active so recorded tracks match what you hear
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

// Cached analog-style overdrive / crunch / fuzz waveshaper curves
const shaperCache = new Map<string, Float32Array<ArrayBuffer>>();

function makePedalDriveCurve(type: DriveType, gainPct: number): Float32Array<ArrayBuffer> {
  const g = Math.max(0, Math.min(100, Math.round(gainPct)));
  const key = `${type}:${g}`;
  const cached = shaperCache.get(key);
  if (cached) return cached;

  const n = 1025;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const amt = g / 100;

  if (type === "od") {
    // Smooth asymmetric tube overdrive (Tube Screamer / Bluesbreaker feel)
    const k = 1.6 + amt * 9.5;
    const asym = 0.08 + amt * 0.14;
    const norm = Math.tanh(k + asym);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = (Math.tanh(k * x + asym) - Math.tanh(asym)) / Math.max(0.25, norm);
    }
  } else if (type === "crunch") {
    // Tighter British amp crunch with punchy harmonics
    const k = 3.2 + amt * 18;
    const asym = 0.14;
    const norm = Math.tanh(k + asym);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const shaped = Math.tanh(k * x + asym) - Math.tanh(asym);
      curve[i] = Math.max(-0.96, Math.min(0.96, (shaped / Math.max(0.25, norm)) * 1.06));
    }
  } else {
    // Thick, velvety Big-Muff / Fuzz-Face saturation with slight octave asymmetry
    const k = 8 + amt * 36;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const soft = Math.tanh(k * x);
      const rect = x > 0 ? soft : soft * 0.92 - 0.06 * soft * soft;
      curve[i] = Math.max(-0.95, Math.min(0.95, rect));
    }
  }

  shaperCache.set(key, curve);
  return curve;
}

const limiterCurve = (() => {
  const n = 513;
  const c = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    c[i] = Math.tanh(x * 1.15) / Math.tanh(1.15);
  }
  return c;
})();

interface BuiltPedalGraph {
  wahFilter: BiquadFilterNode | null;
  dispose(): void;
}

/**
 * Build a clean, authentic guitar stompbox chain on any BaseAudioContext (live `AudioContext`
 * or `OfflineAudioContext`), instantiating ONLY active pedals for zero idle CPU overhead.
 */
function buildPedalboardGraph(
  ctx: BaseAudioContext,
  inputMono: AudioNode,
  outputDest: AudioNode,
  state: PedalboardState,
  bpm: number,
  startAt = 0,
): BuiltPedalGraph {
  const nodes: AudioNode[] = [];
  const oscs: OscillatorNode[] = [];
  const track = <T extends AudioNode>(n: T): T => {
    nodes.push(n);
    return n;
  };

  // Sub-bass rumble cut so overdrive/fuzz stays tight and never farts out.
  const hpf = track(ctx.createBiquadFilter());
  hpf.type = "highpass";
  hpf.frequency.value = 65;
  hpf.Q.value = 0.707;
  inputMono.connect(hpf);
  let cur: AudioNode = hpf;
  let wahFilter: BiquadFilterNode | null = null;

  if (state.enabled) {
    // 1. Compressor / Sustainer
    if (state.comp.on && typeof ctx.createDynamicsCompressor === "function") {
      const amt = state.comp.amount / 100;
      const comp = track(ctx.createDynamicsCompressor());
      comp.threshold.value = -8 - amt * 26;
      comp.ratio.value = 1.8 + amt * 6.2;
      comp.knee.value = 12;
      comp.attack.value = 0.006;
      comp.release.value = 0.14;
      const makeup = track(ctx.createGain());
      makeup.gain.value = 1 + amt * 0.65;
      cur.connect(comp);
      comp.connect(makeup);
      cur = makeup;
    }

    // 2. Auto-Wah (envelope-driven peaking/bandpass sweep)
    if (state.wah.on) {
      const depth = state.wah.depth / 100;
      const dry = track(ctx.createGain());
      dry.gain.value = 1 - depth * 0.68;
      const wet = track(ctx.createGain());
      wet.gain.value = 0.45 + depth * 0.95;
      const filter = track(ctx.createBiquadFilter());
      filter.type = "bandpass";
      filter.frequency.value = 360;
      filter.Q.value = 2.6 + depth * 3.8;
      const sum = track(ctx.createGain());
      cur.connect(dry);
      dry.connect(sum);
      cur.connect(filter);
      filter.connect(wet);
      wet.connect(sum);
      wahFilter = filter;
      cur = sum;
    }

    // 3. Tube Overdrive / Crunch / Fuzz + warm guitar speaker cabinet roll-off
    if (state.drive.on && typeof ctx.createWaveShaper === "function") {
      const gAmt = state.drive.gain / 100;
      const tAmt = state.drive.tone / 100;
      // Classic mid-hump pre-EQ (like a Tube Screamer) so drive sings instead of turning muddy
      const preMid = track(ctx.createBiquadFilter());
      preMid.type = "peaking";
      preMid.frequency.value = state.drive.type === "fuzz" ? 520 : 780;
      preMid.Q.value = 0.9;
      preMid.gain.value = state.drive.type === "od" ? 4.5 : state.drive.type === "crunch" ? 3.0 : 1.5;

      const preGain = track(ctx.createGain());
      preGain.gain.value =
        state.drive.type === "od"
          ? 1.8 + gAmt * 5.2
          : state.drive.type === "crunch"
            ? 2.8 + gAmt * 8.5
            : 4.5 + gAmt * 14.0;

      const shaper = track(ctx.createWaveShaper());
      shaper.curve = makePedalDriveCurve(state.drive.type, state.drive.gain);
      shaper.oversample = "2x";

      // Guitar 1x12 speaker cab simulation (dual lowpass + slight presence scoop) kills fizzy direct-in harshness!
      const cab1 = track(ctx.createBiquadFilter());
      cab1.type = "lowpass";
      cab1.frequency.value = 2400 + tAmt * 3800;
      cab1.Q.value = 1.05;

      const cab2 = track(ctx.createBiquadFilter());
      cab2.type = "lowpass";
      cab2.frequency.value = 4600 + tAmt * 2600;
      cab2.Q.value = 0.707;

      const postGain = track(ctx.createGain());
      postGain.gain.value =
        state.drive.type === "od"
          ? 0.72 / (1 + gAmt * 0.35)
          : state.drive.type === "crunch"
            ? 0.58 / (1 + gAmt * 0.32)
            : 0.52 / (1 + gAmt * 0.3);

      cur.connect(preMid);
      preMid.connect(preGain);
      preGain.connect(shaper);
      shaper.connect(cab1);
      cab1.connect(cab2);
      cab2.connect(postGain);
      cur = postGain;
    }

    // 4. 3-Band Amp Tone Stack (only wire non-zero bands)
    if (Math.abs(state.eq.bass) > 0.2) {
      const low = track(ctx.createBiquadFilter());
      low.type = "lowshelf";
      low.frequency.value = 180;
      low.gain.value = state.eq.bass;
      cur.connect(low);
      cur = low;
    }
    if (Math.abs(state.eq.mid) > 0.2) {
      const mid = track(ctx.createBiquadFilter());
      mid.type = "peaking";
      mid.frequency.value = 950;
      mid.Q.value = 0.9;
      mid.gain.value = state.eq.mid;
      cur.connect(mid);
      cur = mid;
    }
    if (Math.abs(state.eq.treble) > 0.2) {
      const hi = track(ctx.createBiquadFilter());
      hi.type = "highshelf";
      hi.frequency.value = 3400;
      hi.gain.value = state.eq.treble;
      cur.connect(hi);
      cur = hi;
    }

    // 5. 4-Stage Allpass Phaser (classic Phase 90 swirl)
    if (state.phaser.on) {
      const depth = state.phaser.depth / 100;
      const rateHz = 0.18 + (state.phaser.rate / 100) * 3.8;
      const stages = [420, 880, 1650, 3100].map((freq) => {
        const ap = track(ctx.createBiquadFilter());
        ap.type = "allpass";
        ap.frequency.value = freq;
        ap.Q.value = 1.6;
        return ap;
      });
      const lfo = track(ctx.createOscillator());
      lfo.type = "sine";
      lfo.frequency.value = rateHz;
      oscs.push(lfo);

      for (let i = 0; i < stages.length; i++) {
        if (i === 0) cur.connect(stages[0]);
        else stages[i - 1].connect(stages[i]);
        const mod = track(ctx.createGain());
        mod.gain.value = stages[i].frequency.value * (0.45 + depth * 0.42);
        lfo.connect(mod);
        mod.connect(stages[i].frequency);
      }
      lfo.start(startAt);

      const sum = track(ctx.createGain());
      const dry = track(ctx.createGain());
      dry.gain.value = 0.72;
      const wet = track(ctx.createGain());
      wet.gain.value = 0.35 + depth * 0.55;
      cur.connect(dry);
      dry.connect(sum);
      stages[stages.length - 1].connect(wet);
      wet.connect(sum);
      cur = sum;
    }

    // 6. Vintage Amp Tremolo
    if (state.tremolo.on) {
      const depth = (state.tremolo.depth / 100) * 0.46;
      const rateHz = 1.4 + (state.tremolo.rate / 100) * 8.2;
      const tremGain = track(ctx.createGain());
      tremGain.gain.value = 1 - depth;
      const lfo = track(ctx.createOscillator());
      lfo.type = "sine";
      lfo.frequency.value = rateHz;
      const lfoDepth = track(ctx.createGain());
      lfoDepth.gain.value = depth;
      lfo.connect(lfoDepth);
      lfoDepth.connect(tremGain.gain);
      lfo.start(startAt);
      oscs.push(lfo);
      cur.connect(tremGain);
      cur = tremGain;
    }

    // 7. Parallel Time/Space FX Sum (Dry + Stereo Chorus + Tempo-Synced Tape Delay + Studio Reverb)
    const fxSum = track(ctx.createGain());
    cur.connect(fxSum);

    if (state.chorus.on && typeof ctx.createDelay === "function") {
      const depth = state.chorus.depth / 100;
      const rateHz = 0.25 + (state.chorus.rate / 100) * 2.1;
      const cDelay = track(ctx.createDelay(0.1));
      cDelay.delayTime.value = 0.016;
      const lfo = track(ctx.createOscillator());
      lfo.type = "sine";
      lfo.frequency.value = rateHz;
      const mod = track(ctx.createGain());
      mod.gain.value = 0.0018 + depth * 0.0042;
      lfo.connect(mod);
      mod.connect(cDelay.delayTime);
      lfo.start(startAt);
      oscs.push(lfo);
      const wet = track(ctx.createGain());
      wet.gain.value = 0.22 + depth * 0.52;
      cur.connect(cDelay);
      cDelay.connect(wet);
      wet.connect(fxSum);
    }

    if (state.delay.on && typeof ctx.createDelay === "function") {
      const mix = state.delay.mix / 100;
      const fbAmt = (state.delay.feedback / 100) * 0.78;
      const dNode = track(ctx.createDelay(2.0));
      dNode.delayTime.value = Math.max(0.05, Math.min(1.8, (60 / Math.max(40, bpm)) * delayDivisionBeats(state.delay.div)));
      const dTone = track(ctx.createBiquadFilter());
      dTone.type = "lowpass";
      dTone.frequency.value = 2500;
      const dFb = track(ctx.createGain());
      dFb.gain.value = fbAmt;
      const dWet = track(ctx.createGain());
      dWet.gain.value = mix * 0.72;
      cur.connect(dNode);
      dNode.connect(dTone);
      dTone.connect(dFb);
      dFb.connect(dNode);
      dTone.connect(dWet);
      dWet.connect(fxSum);
    }

    if (state.reverb.on && typeof ctx.createConvolver === "function") {
      const mix = state.reverb.mix / 100;
      const conv = track(ctx.createConvolver());
      conv.normalize = false;
      conv.buffer = roomIrBuffer(ctx);
      const rWet = track(ctx.createGain());
      rWet.gain.value = mix * 0.95;
      cur.connect(conv);
      conv.connect(rWet);
      rWet.connect(fxSum);
    }

    cur = fxSum;
  }

  // Output volume + gentle safety soft-clipper so hot fuzz/wah peaks never harshly clip headphones.
  const outGain = track(ctx.createGain());
  outGain.gain.value = state.level;
  cur.connect(outGain);

  if (typeof ctx.createWaveShaper === "function") {
    const safety = track(ctx.createWaveShaper());
    safety.curve = limiterCurve;
    outGain.connect(safety);
    safety.connect(outputDest);
  } else {
    outGain.connect(outputDest);
  }

  return {
    wahFilter,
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
 * Dedicated low-latency (`latencyHint: "interactive"`) headphone monitor & live guitar pedalboard.
 * Extracts the active mono channel centered into BOTH ears (so Scarlett 2i2 Ch 1 guitar is never left-ear-only!)
 * and routes directly to the user's selected headphone/interface output device.
 */
export class LiveGuitarRig {
  private ctx: SinkableAudioContext | null = null;
  private stream: MediaStream | null = null;
  private srcNode: MediaStreamAudioSourceNode | null = null;
  private splitter: ChannelSplitterNode | null = null;
  private ch0Gain: GainNode | null = null;
  private ch1Gain: GainNode | null = null;
  private monoBus: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserBuf: Float32Array<ArrayBuffer> | null = null;
  private muteGain: GainNode | null = null;
  private pedalGraph: BuiltPedalGraph | null = null;
  private wahRaf: number | null = null;
  private wahEnv = 0;

  private state: PedalboardState = defaultPedalboardState();
  private bpm = 92;
  private channelMode: InputChannelMode = "auto";
  private outputId = "";
  private active = false;
  private muted = true;

  async configure(opts: {
    stream: MediaStream | null;
    active: boolean;
    muted: boolean;
    state: PedalboardState;
    bpm: number;
    channelMode: InputChannelMode;
    outputId: string;
  }): Promise<void> {
    const prevStateJson = JSON.stringify(this.state);
    const nextStateJson = JSON.stringify(opts.state);
    const topologyChanged = prevStateJson !== nextStateJson || this.bpm !== opts.bpm;
    const streamChanged = this.stream !== opts.stream;
    const outputChanged = this.outputId !== opts.outputId;

    this.state = opts.state;
    this.bpm = opts.bpm;
    this.channelMode = opts.channelMode;
    this.outputId = opts.outputId;
    this.active = opts.active;
    this.muted = opts.muted;

    if (!opts.active || !opts.stream) {
      this.teardown();
      return;
    }

    if (!this.ctx || this.ctx.state === "closed" || streamChanged) {
      this.teardown();
      const Ctor =
        window.AudioContext ??
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor({ latencyHint: "interactive" }) as SinkableAudioContext;
      this.ctx = ctx;
      this.stream = opts.stream;

      if (this.outputId && typeof ctx.setSinkId === "function") {
        await ctx.setSinkId(this.outputId).catch(() => undefined);
      }
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => undefined);
      }

      // Build centered mono input bus from either Ch 1, Ch 2, or Auto (defaults to Ch 1 + gentle Ch 2 sum).
      const src = ctx.createMediaStreamSource(opts.stream);
      const splitter = ctx.createChannelSplitter(2);
      const ch0Gain = ctx.createGain();
      const ch1Gain = ctx.createGain();
      const monoBus = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const muteGain = ctx.createGain();
      muteGain.gain.value = this.muted ? 0 : 1;

      src.connect(splitter);
      splitter.connect(ch0Gain, 0);
      splitter.connect(ch1Gain, 1);
      ch0Gain.connect(monoBus);
      ch1Gain.connect(monoBus);
      monoBus.connect(analyser);
      muteGain.connect(ctx.destination);

      this.srcNode = src;
      this.splitter = splitter;
      this.ch0Gain = ch0Gain;
      this.ch1Gain = ch1Gain;
      this.monoBus = monoBus;
      this.analyser = analyser;
      this.analyserBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.muteGain = muteGain;

      this.applyChannelRouting();
      this.rebuildPedals();
      return;
    }

    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => undefined);
    }
    if (outputChanged && typeof this.ctx.setSinkId === "function") {
      void this.ctx.setSinkId(this.outputId).catch(() => undefined);
    }
    this.applyChannelRouting();
    this.applyMute();
    if (topologyChanged) {
      this.rebuildPedals();
    }
  }

  private applyChannelRouting(): void {
    if (!this.ctx || !this.ch0Gain || !this.ch1Gain) return;
    const now = this.ctx.currentTime;
    // In "ch1" or "auto" (guitar typically on Ch 1), monitor Ch 1 centered (or both gently if stereo mic).
    // In "ch2", monitor Ch 2 centered in both ears.
    const g0 = this.channelMode === "ch2" ? 0 : 1;
    const g1 = this.channelMode === "ch1" ? 0 : this.channelMode === "ch2" ? 1 : 0.7;
    this.ch0Gain.gain.setTargetAtTime(g0, now, 0.012);
    this.ch1Gain.gain.setTargetAtTime(g1, now, 0.012);
  }

  private applyMute(): void {
    if (!this.ctx || !this.muteGain) return;
    const now = this.ctx.currentTime;
    this.muteGain.gain.setTargetAtTime(this.muted ? 0 : 1, now, 0.015);
  }

  private stopWahLoop(): void {
    if (this.wahRaf !== null) {
      window.cancelAnimationFrame(this.wahRaf);
      this.wahRaf = null;
    }
  }

  private rebuildPedals(): void {
    this.stopWahLoop();
    this.pedalGraph?.dispose();
    this.pedalGraph = null;
    if (!this.ctx || !this.monoBus || !this.muteGain) return;

    this.pedalGraph = buildPedalboardGraph(this.ctx, this.monoBus, this.muteGain, this.state, this.bpm, this.ctx.currentTime);

    // Start ultra-lightweight 60 fps envelope follower ONLY when Auto-Wah is switched ON!
    const wahFilter = this.pedalGraph.wahFilter;
    if (wahFilter && this.state.enabled && this.state.wah.on && this.analyser && this.analyserBuf) {
      this.wahEnv = 0;
      const tick = () => {
        if (!this.active || !this.ctx || !this.analyser || !this.analyserBuf || !this.pedalGraph?.wahFilter) return;
        this.analyser.getFloatTimeDomainData(this.analyserBuf);
        let sq = 0;
        for (let i = 0; i < this.analyserBuf.length; i++) sq += this.analyserBuf[i] * this.analyserBuf[i];
        const rms = Math.sqrt(sq / this.analyserBuf.length);
        const sens = 2.5 + (this.state.wah.sensitivity / 100) * 16;
        const target = Math.min(1, rms * sens);
        this.wahEnv = target > this.wahEnv ? this.wahEnv * 0.45 + target * 0.55 : this.wahEnv * 0.86 + target * 0.14;
        const depth = this.state.wah.depth / 100;
        const freq = 310 + this.wahEnv * (900 + depth * 2200);
        wahFilter.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.016);
        this.wahRaf = window.requestAnimationFrame(tick);
      };
      this.wahRaf = window.requestAnimationFrame(tick);
    }
  }

  private teardown(): void {
    this.stopWahLoop();
    this.pedalGraph?.dispose();
    this.pedalGraph = null;
    for (const n of [this.srcNode, this.splitter, this.ch0Gain, this.ch1Gain, this.monoBus, this.analyser, this.muteGain]) {
      try { n?.disconnect(); } catch { /* ignore */ }
    }
    this.srcNode = null;
    this.splitter = null;
    this.ch0Gain = null;
    this.ch1Gain = null;
    this.monoBus = null;
    this.analyser = null;
    this.analyserBuf = null;
    this.muteGain = null;
    this.stream = null;
    if (this.ctx) {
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
 * Render a recorded mono loop take through the exact same `PedalboardState` chain offline
 * (used when "Record FX" is active so your recorded track matches your live headphone tone!).
 * Loops 2 passes internally when time-based FX (delay/reverb) are active and slices the 2nd pass
 * so echoes & reverb wrap seamlessly across Beat 1!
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

    // Pre-schedule Auto-Wah envelope ramps every 12 ms so offline print matches live pick dynamics!
    if (graph.wahFilter && state.wah.on) {
      const hop = Math.max(64, Math.round(sampleRate * 0.012));
      const sens = 2.5 + (state.wah.sensitivity / 100) * 16;
      const depth = state.wah.depth / 100;
      let env = 0;
      for (let pos = 0; pos < totalLen; pos += hop) {
        let sq = 0;
        for (let k = 0; k < hop; k++) {
          const x = samples[(pos + k) % samples.length];
          sq += x * x;
        }
        const rms = Math.sqrt(sq / hop);
        const target = Math.min(1, rms * sens);
        env = target > env ? env * 0.45 + target * 0.55 : env * 0.86 + target * 0.14;
        const freq = 310 + env * (900 + depth * 2200);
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
