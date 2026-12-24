import {
  buildAmp,
  buildCompressor,
  buildSpace,
  type AmpSettings,
  type FxStage,
  type SpaceSettings,
} from "./fxBlocks";
import { clamp, REVERB_PREDELAY_S, reverbIrBuffer, reverbWetGain, type ReverbType } from "./fxDsp";
import { delayDivisionBeats, type LayerFx, type LayerTone } from "./presets";

// Effects of one loop track. Live playback and both WAV exports build this same graph, so an exported
// song has every effect that was heard, at the level it was heard.

/** An effect set below this is off and costs nothing. */
const on = (amount: number | undefined): boolean => (amount ?? 0) > 1;

export function layerReverbType(fx: LayerFx, tone: LayerTone): ReverbType {
  return fx.reverbType ?? (tone === "voice" ? "plate" : "room");
}

/** Send level into the reverb bus, or 0 when the track has no reverb. */
export function layerReverbSend(fx: LayerFx): number {
  return on(fx.reverb) ? reverbWetGain(fx.reverb) : 0;
}

/** Changes only when nodes have to be rewired, never while a slider moves within its range. */
export function layerFxKey(fx: LayerFx, tone: LayerTone): string {
  const doubler = on(fx.doubler) && (fx.doubler ?? 0) >= fx.chorus;
  return [
    on(fx.drive) ? `D:${fx.driveType ?? "od"}:${tone === "voice"}` : "",
    on(fx.air) || on(fx.deEss) ? "A" : "",
    on(fx.comp) ? "C" : "",
    on(fx.lofi) ? "L" : "",
    doubler ? "2" : on(fx.chorus) ? "H" : "",
    on(fx.delay) ? (fx.pingPong ? "EP" : "ET") : "",
  ].join("|");
}

function ampSettings(fx: LayerFx, tone: LayerTone): AmpSettings {
  const type = fx.driveType ?? "od";
  return {
    drive: { type, gain: fx.drive, tone: 55 },
    cab: tone === "voice" ? "direct" : type === "crunch" || type === "fuzz" ? "stack" : "combo",
  };
}

function spaceSettings(fx: LayerFx, bpm: number): SpaceSettings {
  return {
    chorus: on(fx.chorus) ? { depth: fx.chorus, rate: fx.chorusRate ?? 30 } : null,
    echo: on(fx.delay)
      ? {
          seconds: (60 / Math.max(40, bpm)) * delayDivisionBeats(fx.delayDiv),
          feedback: fx.delayFeedback ?? 24 + fx.delay * 0.36,
          mix: fx.delay,
          pingPong: Boolean(fx.pingPong),
        }
      : null,
  };
}

export interface LayerFxGraph {
  readonly key: string;
  readonly input: AudioNode;
  readonly output: AudioNode;
  update(fx: LayerFx, bpm: number): void;
  dispose(): void;
}

/** Two short, slowly drifting copies left and right of a voice. */
function buildDoubler(ctx: BaseAudioContext, startAt: number): { input: AudioNode; output: AudioNode; set(amount: number, now: number | null): void; dispose(): void } {
  const input = ctx.createBiquadFilter();
  input.type = "highpass";
  input.frequency.value = 220;
  const output = ctx.createChannelMerger(2);
  const voices = ([[0.013, 0.42, 1], [0.021, 0.57, -1]] as const).map(([delayS, hz, sign], i) => {
    const line = ctx.createDelay(0.05);
    line.delayTime.value = delayS;
    const wet = ctx.createGain();
    wet.gain.value = 0;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = hz;
    const swing = ctx.createGain();
    // 9 cents at most: two takes by one singer, not an effect
    swing.gain.value = (sign * (Math.pow(2, 9 / 1200) - 1)) / (2 * Math.PI * hz);
    lfo.connect(swing);
    swing.connect(line.delayTime);
    lfo.start(startAt);
    input.connect(line);
    line.connect(wet);
    wet.connect(output, 0, i);
    return { line, wet, lfo, swing };
  });
  return {
    input,
    output,
    set(amount, now) {
      for (const v of voices) {
        const g = (clamp(amount, 0, 100) / 100) * 0.85;
        if (now === null) v.wet.gain.value = g;
        else v.wet.gain.setTargetAtTime(g, now, 0.02);
      }
    },
    dispose() {
      for (const v of voices) {
        try { v.lfo.stop(); } catch { /* ignore */ }
        for (const n of [v.line, v.wet, v.lfo, v.swing]) n.disconnect();
      }
      input.disconnect();
      output.disconnect();
    },
  };
}

export function buildLayerFx(ctx: BaseAudioContext, initial: LayerFx, tone: LayerTone, initialBpm: number, startAt = 0): LayerFxGraph {
  const key = layerFxKey(initial, tone);
  const parts = key.split("|");
  const nodes: AudioNode[] = [];
  const updates: ((fx: LayerFx, bpm: number, now: number | null) => void)[] = [];
  const disposers: (() => void)[] = [];
  const gain = () => {
    const g = ctx.createGain();
    nodes.push(g);
    return g;
  };
  const filter = (type: BiquadFilterType, hz: number, q: number) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = hz;
    f.Q.value = q;
    nodes.push(f);
    return f;
  };
  const move = (param: AudioParam, value: number, now: number | null) => {
    if (now === null) param.value = value;
    else param.setTargetAtTime(value, now, 0.02);
  };

  const input = gain();
  let cur: AudioNode = input;
  const add = <S,>(stage: FxStage<S>, read: (fx: LayerFx, bpm: number) => S) => {
    cur.connect(stage.input);
    cur = stage.output;
    updates.push((fx, bpm, now) => {
      if (now !== null) stage.update(read(fx, bpm));
    });
    disposers.push(() => stage.dispose());
  };

  if (parts[0]) add(buildAmp(ctx, ampSettings(initial, tone)), (fx) => ampSettings(fx, tone));
  if (parts[1]) {
    const air = filter("highshelf", 9800, 0.707);
    const deEss = filter("peaking", 6850, 2.6);
    cur.connect(air);
    air.connect(deEss);
    cur = deEss;
    updates.push((fx, _bpm, now) => {
      move(air.gain, ((fx.air ?? 0) / 100) * 8.5, now);
      move(deEss.gain, -((fx.deEss ?? 0) / 100) * 9, now);
    });
  }
  if (parts[2]) add(buildCompressor(ctx, { amount: initial.comp }), (fx) => ({ amount: fx.comp }));
  if (parts[3]) {
    const hp = filter("highpass", 140, 0.9);
    const lp = filter("lowpass", 10500, 1.05);
    cur.connect(hp);
    hp.connect(lp);
    cur = lp;
    updates.push((fx, _bpm, now) => {
      move(hp.frequency, 140 + (fx.lofi / 100) * 360, now);
      move(lp.frequency, 10500 - (fx.lofi / 100) * 7700, now);
    });
  }
  if (parts[4] === "2") {
    const doubler = buildDoubler(ctx, startAt);
    const sum = gain();
    cur.connect(sum);
    cur.connect(doubler.input);
    doubler.output.connect(sum);
    cur = sum;
    updates.push((fx, _bpm, now) => doubler.set(fx.doubler ?? 0, now));
    disposers.push(() => doubler.dispose());
  }
  if (parts[4] === "H" || parts[5]) {
    const read = (fx: LayerFx, bpm: number) => {
      const s = spaceSettings(fx, bpm);
      return parts[4] === "H" ? s : { ...s, chorus: null };
    };
    add(buildSpace(ctx, read(initial, initialBpm), startAt), read);
  }
  for (const u of updates) u(initial, initialBpm, null);

  return {
    key,
    input,
    output: cur,
    update(fx, bpm) {
      const now = ctx.currentTime;
      for (const u of updates) u(fx, bpm, now);
    },
    dispose() {
      for (const d of disposers) d();
      for (const n of nodes) {
        try { n.disconnect(); } catch { /* ignore */ }
      }
    },
  };
}

/** Reverb bus: gap, then the room itself. */
export function buildReverbBus(ctx: BaseAudioContext, type: ReverbType): { input: GainNode; output: AudioNode } {
  const input = ctx.createGain();
  const gap = ctx.createDelay(0.1);
  gap.delayTime.value = REVERB_PREDELAY_S[type];
  const conv = ctx.createConvolver();
  conv.normalize = false;
  conv.buffer = reverbIrBuffer(ctx, type);
  input.connect(gap);
  gap.connect(conv);
  return { input, output: conv };
}
