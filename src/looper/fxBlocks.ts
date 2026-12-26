import {
  clamp,
  dbToGain,
  guitarCabIrBuffer,
  makeTapeSatCurve,
  STAGE_RANGE,
  stageCurve,
  type CabType,
  type DriveType,
  type StageCurve,
} from "./fxDsp";

// The looper's guitar effects as self-contained stages. The live pedalboard, loop tracks and WAV export
// all build from these, so a setting sounds the same wherever it is used.
//
// Everything is native Web Audio: envelopes are followed in the audio graph itself (rectifier -> lowpass
// -> curve -> AudioParam), so they are sample-accurate, add no lag and render offline exactly as heard.

export interface FxStage<S> {
  input: AudioNode;
  output: AudioNode;
  update(settings: S): void;
  dispose(): void;
}

/** Collects a stage's nodes and moves its parameters: jumps on the first update, glides afterwards. */
class Rack {
  readonly nodes: AudioNode[] = [];
  readonly oscs: OscillatorNode[] = [];
  private settled = false;
  constructor(readonly ctx: BaseAudioContext) {}

  add<T extends AudioNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }
  gain(value = 1): GainNode {
    const g = this.add(this.ctx.createGain());
    g.gain.value = value;
    return g;
  }
  /**
   * Low and high passes read `q` in dB: the default lifts the corner by 1.7 dB, a flat one is -3. The amp
   * voices, speakers and levels were set with that lift; flat corners would thin the low E by 7-10 dB.
   */
  filter(type: BiquadFilterType, hz: number, q = 0.707, db = 0): BiquadFilterNode {
    const f = this.add(this.ctx.createBiquadFilter());
    f.type = type;
    f.frequency.value = hz;
    f.Q.value = q;
    if (db !== 0) f.gain.value = db;
    return f;
  }
  shaper(curve: Float32Array<ArrayBuffer>, oversample: OverSampleType = "none"): WaveShaperNode {
    const w = this.add(this.ctx.createWaveShaper());
    w.curve = curve;
    w.oversample = oversample;
    return w;
  }
  delay(seconds: number, max: number): DelayNode {
    const d = this.add(this.ctx.createDelay(max));
    d.delayTime.value = seconds;
    return d;
  }
  /** Sine LFO; `quarter` starts a quarter turn ahead, which is what spreads a sweep across two ears. */
  lfo(startAt: number, quarter = false): OscillatorNode {
    const o = this.add(this.ctx.createOscillator());
    if (quarter && typeof this.ctx.createPeriodicWave === "function") {
      o.setPeriodicWave(
        this.ctx.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0]), { disableNormalization: true }),
      );
    }
    o.start(startAt);
    this.oscs.push(o);
    return o;
  }
  chain(...nodes: AudioNode[]): AudioNode {
    for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
    return nodes[nodes.length - 1];
  }
  set(param: AudioParam, value: number, glideS = 0.015): void {
    if (!Number.isFinite(value)) return;
    if (this.settled) param.setTargetAtTime(value, this.ctx.currentTime, glideS);
    else param.value = value;
  }
  settle(): void {
    this.settled = true;
  }
  dispose(): void {
    for (const o of this.oscs) {
      try { o.stop(); } catch { /* ignore */ }
    }
    for (const n of this.nodes) {
      try { n.disconnect(); } catch { /* ignore */ }
    }
  }
}

function finish<S>(rack: Rack, input: AudioNode, output: AudioNode, update: (s: S) => void, initial: S): FxStage<S> {
  update(initial);
  rack.settle();
  return { input, output, update, dispose: () => rack.dispose() };
}

// ---------- Level follower ----------

const curveCache = new Map<string, Float32Array<ArrayBuffer>>();

function cachedCurve(key: string, n: number, f: (x: number) => number): Float32Array<ArrayBuffer> {
  let curve = curveCache.get(key);
  if (!curve) {
    curve = new Float32Array(new ArrayBuffer(n * 4));
    for (let i = 0; i < n; i++) curve[i] = f((i * 2) / (n - 1) - 1);
    curveCache.set(key, curve);
  }
  return curve;
}

/** Follows loudness as the square root of level, which keeps detail at the quiet end of a curve lookup. */
function follower(rack: Rack, source: AudioNode, sensitivity: GainNode, speedHz: number): AudioNode {
  const rectify = rack.shaper(cachedCurve("sqrt-abs", 4097, (x) => Math.sqrt(Math.abs(x))));
  return rack.chain(source, sensitivity, rectify, rack.filter("lowpass", speedHz, -6), rack.filter("lowpass", speedHz * 2.5, -6));
}

/** Level in dB for a follower value (1.31 undoes the averaging of a rectified, square-rooted wave). */
const followerDb = (e: number) => 40 * Math.log10(Math.max(1e-4, e * 1.31));

// ---------- Compressor ----------

export interface CompSettings {
  amount: number; // 0..100
}

const COMP_THRESHOLD_DB = -30;
const COMP_RATIO = 4;
const COMP_KNEE_DB = 12;

/** Below this the compressor eases down instead of up, so rests stay quiet between phrases. */
const COMP_REST_DB = -62;

function compGainDb(levelDb: number): number {
  if (levelDb < COMP_REST_DB) return Math.max(-24, levelDb - COMP_REST_DB);
  const over = levelDb - COMP_THRESHOLD_DB;
  const slope = 1 / COMP_RATIO - 1;
  if (over <= -COMP_KNEE_DB / 2) return 0;
  if (over >= COMP_KNEE_DB / 2) return over * slope;
  return (slope * (over + COMP_KNEE_DB / 2) ** 2) / (2 * COMP_KNEE_DB);
}

/** Where a played note sits on a normal interface input: makeup gain brings this level back to itself. */
const PLAYED_DB = -22;

/** Smooth pedal compressor. The pick still speaks, the note holds on, and hiss is not hauled up with it. */
export function buildCompressor(ctx: BaseAudioContext, initial: CompSettings): FxStage<CompSettings> {
  const rack = new Rack(ctx);
  const input = rack.gain();
  const vca = rack.gain(0);
  const makeup = rack.gain();
  const sense = rack.gain();
  const law = rack.shaper(cachedCurve("comp", 4097, (e) => dbToGain(compGainDb(followerDb(Math.max(0, e))))));
  follower(rack, input, sense, 24).connect(law);
  law.connect(vca.gain);
  // The first instant of a pick gets through before the gain drops; round it off instead of letting it spike
  const round = rack.shaper(cachedCurve("round", 4097, (x) => x / Math.pow(1 + Math.pow(Math.abs(x) / 0.5, 3), 1 / 3)));
  rack.chain(input, vca, makeup, round);
  return finish(rack, input, round, ({ amount }) => {
    // More amount pushes harder into the same curve, like the sustain knob on a pedal
    const push = -4 + (clamp(amount, 0, 100) / 100) * 18;
    rack.set(sense.gain, dbToGain(push), 0.02);
    rack.set(makeup.gain, dbToGain(-compGainDb(PLAYED_DB + push) * 0.85), 0.02);
  }, initial);
}

// ---------- Amp ----------

export interface AmpSettings {
  /** null = clean amp. */
  drive: { type: DriveType; gain: number; tone: number } | null;
  cab: CabType;
}

interface AmpVoice {
  tightHz: number; // lows trimmed before clipping, so chords stay clear
  push: readonly [number, number]; // [Hz, dB] lift that clips first
  topHz: number;
  clip: StageCurve;
  gain: readonly [number, number]; // first stage at knob 0 and 100
  clean: number; // unclipped signal kept alongside, as an overdrive pedal does
  betweenHz: readonly [number, number];
  power: readonly [number, number]; // output stage at knob 0 and 100
  mid: readonly [number, number]; // [Hz, dB] after the clipping
  trebleDb: number;
  gateDb: number | null; // hum and hiss below this are eased down
  levelDb: readonly [number, number, number]; // measured, so every voice at knob 0, 50, 100 is equally loud
}

const AMP_VOICES: Record<DriveType | "clean", AmpVoice> = {
  clean: { tightHz: 65, push: [900, 0], topHz: 9000, clip: "triode", gain: [0.12, 0.12], clean: 0, betweenHz: [60, 9000], power: [1, 1], mid: [430, -2.5], trebleDb: -1.5, gateDb: null, levelDb: [15.1, 15.1, 15.1] },
  warm: { tightHz: 80, push: [900, 1.5], topHz: 7000, clip: "triode", gain: [3, 15], clean: 0, betweenHz: [70, 7500], power: [1, 1.7], mid: [450, -2], trebleDb: 0.5, gateDb: null, levelDb: [-14.3, -22, -27.1] },
  od: { tightHz: 90, push: [780, 6], topHz: 5200, clip: "diode", gain: [6, 60], clean: 1.1, betweenHz: [90, 6500], power: [1.1, 1.5], mid: [800, 1], trebleDb: 1.5, gateDb: -67, levelDb: [-22.9, -27.9, -30.5] },
  crunch: { tightHz: 130, push: [1100, 5], topHz: 6500, clip: "triode", gain: [7, 55], clean: 0, betweenHz: [150, 5200], power: [1.2, 1.7], mid: [650, 1.5], trebleDb: 2, gateDb: -65, levelDb: [-25, -29.7, -31.7] },
  fuzz: { tightHz: 60, push: [500, 2], topHz: 3000, clip: "fuzz", gain: [25, 190], clean: 0, betweenHz: [75, 5200], power: [1.2, 1.5], mid: [900, -2.5], trebleDb: 0, gateDb: -62, levelDb: [-26.3, -28.4, -29.3] },
};

/**
 * Samples the oversampled drive stage takes, at any sample rate (the clean amp takes none); printing shifts takes
 * back by this. Chrome's and Safari's figure, until `measureDriveLatency` has asked this browser: a wrong one
 * combs the dry sound blended in beside the drive.
 */
let driveLatencySamples = 192;
let measuring: Promise<void> | null = null;

export function measureDriveLatency(): Promise<void> {
  measuring ??= (async () => {
    if (typeof OfflineAudioContext === "undefined") return;
    const off = new OfflineAudioContext(1, 4096, 48000);
    const click = off.createBuffer(1, 64, 48000);
    click.getChannelData(0)[0] = 1;
    const src = off.createBufferSource();
    src.buffer = click;
    const shaper = off.createWaveShaper();
    shaper.curve = new Float32Array([-1, 0, 1]);
    shaper.oversample = "4x";
    src.connect(shaper);
    shaper.connect(off.destination);
    src.start();
    const heard = (await off.startRendering()).getChannelData(0);
    let at = 0;
    for (let i = 1; i < heard.length; i++) if (Math.abs(heard[i]) > Math.abs(heard[at])) at = i;
    if (heard[at] !== 0 && at < 2048) driveLatencySamples = at;
  })().catch(() => undefined);
  return measuring;
}

export function ampLatencySamples(s: AmpSettings): number {
  return s.drive ? driveLatencySamples : 0;
}

const between = (range: readonly [number, number], t: number) => range[0] * Math.pow(range[1] / range[0], t);

function levelAt(db: readonly [number, number, number], t: number): number {
  return t < 0.5 ? db[0] + (db[1] - db[0]) * t * 2 : db[1] + (db[2] - db[1]) * (t - 0.5) * 2;
}

/**
 * Guitar amp: input stage, coupling filters, output stage, speaker. Two stages with filters between them
 * are what make distortion follow the hand: the first adds colour, the second squeezes and holds.
 */
export function buildAmp(ctx: BaseAudioContext, initial: AmpSettings): FxStage<AmpSettings> {
  const rack = new Rack(ctx);
  const voice = AMP_VOICES[initial.drive?.type ?? "clean"];
  const input = rack.filter("highpass", 45);

  let head: AudioNode = input;
  if (voice.gateDb !== null) {
    const gateDb = voice.gateDb;
    const gate = rack.gain(0);
    const law = rack.shaper(
      cachedCurve(`gate:${gateDb}`, 4097, (e) => dbToGain(clamp((followerDb(Math.max(0, e)) - gateDb) * 1.6, -36, 0))),
    );
    follower(rack, head, rack.gain(), 22).connect(law);
    law.connect(gate.gain);
    head.connect(gate);
    head = gate;
  }

  const pre = rack.gain();
  // Oversampled where the clipping is hard: without it, bent notes and chords grow out-of-tune overtones
  const clip = rack.shaper(stageCurve(voice.clip), initial.drive ? "4x" : "none");
  rack.chain(head, rack.filter("highpass", voice.tightHz), rack.filter("peaking", voice.push[0], 0.7, voice.push[1]), rack.filter("lowpass", voice.topHz), pre, clip);
  const mixed = rack.gain();
  clip.connect(mixed);
  if (voice.clean > 0) {
    const inStep = rack.delay(driveLatencySamples / ctx.sampleRate, 0.02);
    rack.chain(head, inStep, rack.gain(voice.clean), mixed);
  }

  const drive2 = rack.gain();
  const power = rack.shaper(stageCurve("power"));
  const treble = rack.filter("highshelf", 2400);
  const level = rack.gain();
  let tail = rack.chain(
    mixed,
    rack.filter("highpass", voice.betweenHz[0]),
    rack.filter("lowpass", voice.betweenHz[1]),
    drive2,
    power,
    rack.filter("highpass", 40), // uneven clipping leaves an offset
    rack.filter("peaking", voice.mid[0], 0.7, voice.mid[1]),
    treble,
  );
  if (initial.cab !== "direct" && typeof ctx.createConvolver === "function") {
    const cab = rack.add(ctx.createConvolver());
    cab.normalize = false;
    cab.buffer = guitarCabIrBuffer(ctx, initial.cab);
    tail = rack.chain(tail, cab);
  }
  const toneLp = rack.filter("lowpass", 8000);
  rack.chain(tail, toneLp, level);

  return finish(rack, input, level, (s) => {
    const t = clamp(s.drive?.gain ?? 0, 0, 100) / 100;
    const tone = clamp(s.drive?.tone ?? 55, 0, 100) / 100;
    rack.set(pre.gain, between(voice.gain, t) / STAGE_RANGE);
    rack.set(drive2.gain, between(voice.power, t) / STAGE_RANGE);
    rack.set(treble.gain, voice.trebleDb + (tone - 0.55) * 12, 0.02);
    rack.set(toneLp.frequency, 2600 * Math.pow(3.6, tone), 0.02);
    rack.set(level.gain, dbToGain(levelAt(voice.levelDb, t)), 0.02);
  }, initial);
}

// ---------- Envelope filter (auto-wah) ----------

export interface WahSettings {
  depth: number;
  sensitivity: number;
}

/** Pick-driven wah. The harder you dig in, the further it opens; it closes again as the note fades. */
export function buildWah(ctx: BaseAudioContext, initial: WahSettings): FxStage<WahSettings> {
  const rack = new Rack(ctx);
  const input = rack.gain();
  const out = rack.gain();
  const sense = rack.gain();
  const sweep = rack.gain();
  const low = rack.filter("lowpass", 320, 12);
  const band = rack.filter("bandpass", 320, 3.2);
  const bandMix = rack.gain();
  const env = follower(rack, input, sense, 11);
  // Opens quickly from silence and saturates, so loud chords do not fling it past the top
  const law = rack.shaper(cachedCurve("wah", 4097, (e) => Math.tanh(Math.max(0, e) * 1.5) / Math.tanh(1.5)));
  rack.chain(env, law, sweep);
  sweep.connect(low.detune);
  sweep.connect(band.detune);
  rack.chain(input, low, out);
  rack.chain(input, band, bandMix, out);
  return finish(rack, input, out, ({ depth, sensitivity }) => {
    const d = clamp(depth, 0, 100) / 100;
    rack.set(sense.gain, dbToGain(-6 + (clamp(sensitivity, 0, 100) / 100) * 24));
    rack.set(sweep.gain, 1500 + d * 2900); // cents
    rack.set(low.Q, 5 + d * 9);
    rack.set(bandMix.gain, 0.8 + d * 1.2);
    // A deeper sweep rings louder; measured on played guitar, this keeps the pedal as loud as without it
    rack.set(out.gain, dbToGain(-1.9 - d * 1.8));
  }, initial);
}

// ---------- Phaser ----------

export interface PhaserSettings {
  rate: number;
  depth: number;
}

const sweepHz = (pct: number, lo: number, hi: number) => lo * Math.pow(hi / lo, clamp(pct, 0, 100) / 100);

/**
 * Four-stage phaser. The sweep is even in pitch, not in Hz, so it breathes instead of lurching; the
 * right side runs a quarter turn ahead of the left. `mono` builds one side only, for printing.
 */
export function buildPhaser(ctx: BaseAudioContext, initial: PhaserSettings, startAt: number, mono = false): FxStage<PhaserSettings> {
  const rack = new Rack(ctx);
  const input = rack.gain();
  const sides = (mono ? [false] : [false, true]).map((quarter) => {
    const side = rack.gain(0.72);
    const lfo = rack.lfo(startAt, quarter);
    const swing = rack.gain();
    lfo.connect(swing);
    // An allpass biquad at Q 0.5 is exactly two classic phaser stages
    const a = rack.filter("allpass", 620, 0.5);
    const b = rack.filter("allpass", 620, 0.5);
    swing.connect(a.detune);
    swing.connect(b.detune);
    rack.chain(input, a, b, side);
    input.connect(side);
    return { side, lfo, swing };
  });
  let output: AudioNode = sides[0].side;
  if (sides.length > 1) {
    const merge = rack.add(ctx.createChannelMerger(2));
    sides.forEach(({ side }, i) => side.connect(merge, 0, i));
    output = merge;
  }
  return finish(rack, input, output, ({ rate, depth }) => {
    for (const { lfo, swing } of sides) {
      rack.set(lfo.frequency, sweepHz(rate, 0.12, 5), 0.02);
      rack.set(swing.gain, 500 + clamp(depth, 0, 100) * 17, 0.02);
    }
  }, initial);
}

// ---------- Tremolo ----------

export interface TremoloSettings {
  rate: number;
  depth: number;
}

export function buildTremolo(ctx: BaseAudioContext, initial: TremoloSettings, startAt: number): FxStage<TremoloSettings> {
  const rack = new Rack(ctx);
  const amp = rack.gain();
  const lfo = rack.lfo(startAt);
  const swing = rack.gain();
  lfo.connect(swing);
  swing.connect(amp.gain);
  return finish(rack, amp, amp, ({ rate, depth }) => {
    const d = clamp(depth, 0, 100) / 100;
    rack.set(lfo.frequency, sweepHz(rate, 1.4, 10), 0.02);
    // Swells rise a little above the original level, so switching it on does not sound like turning down
    const centre = 1 - d * 0.3;
    rack.set(amp.gain, centre, 0.02);
    rack.set(swing.gain, centre * d * 0.92, 0.02);
  }, initial);
}

// ---------- Chorus ----------

export interface ChorusSettings {
  depth: number;
  rate: number;
  /** 0..1, for an amount slider that fades the chorus in from nothing. A pedal is simply on. */
  level?: number;
}

/** Widest pitch bend of the chorus voices, in cents. Past about 20 a chorus starts to sound seasick. */
export function chorusCents(depthPct: number): number {
  return 5 + (clamp(depthPct, 0, 100) / 100) * 15;
}

/** Delay swing in seconds that bends a voice by `cents` at `hz`: faster sweeps need a smaller swing. */
export function chorusSwingS(cents: number, hz: number): number {
  return Math.min(0.0065, (Math.pow(2, cents / 1200) - 1) / (2 * Math.PI * hz));
}

/** Wet part only: two gently detuned voices, one per ear, with the lows left to the dry guitar. */
export function buildChorus(ctx: BaseAudioContext, initial: ChorusSettings, startAt: number): FxStage<ChorusSettings> {
  const rack = new Rack(ctx);
  const input = rack.filter("highpass", 160);
  const top = rack.filter("lowpass", 8500);
  input.connect(top);
  const merge = rack.add(ctx.createChannelMerger(2));
  const voices = [false, true].map((quarter, i) => {
    const line = rack.delay(i === 0 ? 0.0095 : 0.0125, 0.05);
    const wet = rack.gain();
    const lfo = rack.lfo(startAt, quarter);
    const swing = rack.gain();
    lfo.connect(swing);
    swing.connect(line.delayTime);
    rack.chain(top, line, wet);
    wet.connect(merge, 0, i);
    return { lfo, swing, wet };
  });
  return finish(rack, input, merge, ({ depth, rate, level = 1 }) => {
    const hz = sweepHz(rate, 0.18, 3.6);
    const swingS = chorusSwingS(chorusCents(depth), hz);
    for (const v of voices) {
      rack.set(v.lfo.frequency, hz, 0.02);
      rack.set(v.swing.gain, swingS, 0.02);
      rack.set(v.wet.gain, level * (0.35 + (clamp(depth, 0, 100) / 100) * 0.5));
    }
  }, initial);
}

// ---------- Echo ----------

export interface EchoSettings {
  seconds: number;
  /** 0..100: how much of each repeat feeds the next. */
  feedback: number;
  /** 0..100 */
  mix: number;
}

/** Wet part only. Every trip round the tape loses some top, some bottom and a little level: it always fades. */
export function buildEcho(ctx: BaseAudioContext, initial: EchoSettings, pingPong: boolean, startAt: number): FxStage<EchoSettings> {
  const rack = new Rack(ctx);
  const input = rack.filter("highpass", 130);
  const head = rack.gain();
  input.connect(head);
  const left = rack.delay(0.4, 2.2);
  const wet = rack.gain();
  const wow = rack.lfo(startAt);
  wow.frequency.value = 0.55;
  const wowDepth = rack.gain(0.0009);
  wow.connect(wowDepth);
  wowDepth.connect(left.delayTime);
  // Lossy stage: each repeat is darker, thinner and quieter than the one before.
  const makeLossyStage = () => {
    const fb = rack.gain();
    const nodes = [rack.shaper(makeTapeSatCurve()), rack.filter("lowpass", 3600, -3), rack.filter("highpass", 170, -3), fb];
    return { nodes, fb };
  };
  const stage1 = makeLossyStage();
  const feedbacks = [stage1.fb];
  head.connect(left);
  let right: DelayNode | null = null;
  if (pingPong) {
    right = rack.delay(0.4, 2.2);
    const stage2 = makeLossyStage();
    feedbacks.push(stage2.fb);
    const merge = rack.add(ctx.createChannelMerger(2));
    // One lossy stage between Left -> Right and another between Right -> Left so repeats decay smoothly (1, f, f^2, f^3…)
    // and feedback 0% produces a single repeat instead of two full-volume bounces.
    rack.chain(left, ...stage1.nodes, right, ...stage2.nodes, left);
    left.connect(merge, 0, 0);
    right.connect(merge, 0, 1);
    rack.chain(merge, rack.filter("lowpass", 5200, -3), wet);
  } else {
    rack.chain(left, ...stage1.nodes, left);
    rack.chain(left, rack.filter("lowpass", 5200, -3), wet);
  }
  return finish(rack, input, wet, ({ seconds, feedback: fb, mix }) => {
    const s = clamp(seconds, 0.05, 1.8);
    rack.set(left.delayTime, s, 0.03);
    if (right) rack.set(right.delayTime, s, 0.03);
    const f = Math.min(0.94, (clamp(fb, 0, 100) / 100) * 1.06);
    for (const gain of feedbacks) rack.set(gain.gain, f, 0.02);
    rack.set(wet.gain, (clamp(mix, 0, 100) / 100) * 1.05, 0.02);
  }, initial);
}

// ---------- Space: dry + chorus + echo ----------

export interface SpaceSettings {
  chorus: ChorusSettings | null;
  echo: (EchoSettings & { pingPong: boolean }) | null;
}

/** Dry signal with chorus and echo beside it, in stereo. Reverb follows it, so repeats ring in the same room. */
export function buildSpace(ctx: BaseAudioContext, initial: SpaceSettings, startAt: number): FxStage<SpaceSettings> {
  const rack = new Rack(ctx);
  const input = rack.gain();
  const output = rack.gain();
  const dry = rack.gain();
  rack.chain(input, dry, output);
  const chorus = initial.chorus ? buildChorus(ctx, initial.chorus, startAt) : null;
  const echo = initial.echo ? buildEcho(ctx, initial.echo, initial.echo.pingPong, startAt) : null;
  if (chorus) {
    input.connect(chorus.input);
    chorus.output.connect(output);
  }
  if (echo) {
    input.connect(echo.input);
    echo.output.connect(output);
  }
  const setDry = (s: SpaceSettings) => rack.set(dry.gain, chorus && s.chorus ? 1 - 0.2 * (s.chorus.level ?? 1) : 1);
  setDry(initial);
  rack.settle();
  return {
    input,
    output,
    update(s) {
      setDry(s);
      if (s.chorus) chorus?.update(s.chorus);
      if (s.echo) echo?.update(s.echo);
    },
    dispose() {
      chorus?.dispose();
      echo?.dispose();
      rack.dispose();
    },
  };
}
