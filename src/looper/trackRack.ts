// The recorded tracks as they play: one strip of nodes per track, all of them on the loop's clock. Whatever changes
// while it sounds (another version of the audio, an effect, a mute) does so with a short fade and in step.

import { MASTER_BUS_DELAY_S } from "../audio/ceiling";
import { heardTime } from "../audio/latency";
import { MAKEUP_TRIM } from "../audio/volume";
import { monoPanTrim, type ReverbType } from "./fxDsp";
import { ampLatencySamples } from "./fxBlocks";
import type { ArrangementGates } from "./gates";
import { buildLayerFx, buildReverbBus, layerFxKey, layerReverbSend, layerReverbType, type LayerFxGraph } from "./layerFx";
import type { LoopClock } from "./loopClock";
import { defaultLayerFx, TONE_PRESETS, type LayerFx, type LayerTone } from "./presets";

export interface LayerPlaybackConfig {
  id: string;
  samples: Float32Array;
  volume: number;
  pan: number;
  tone: LayerTone;
  muted: boolean;
  fx?: LayerFx;
}

export interface TrackStrip {
  id: string;
  samples: Float32Array;
  audioBuffer: AudioBuffer;
  source: AudioBufferSourceNode | null;
  sourceGain: GainNode | null;
  sourceStartS: number;
  sourceFadesIn: boolean;
  /** Set while only the opening of a take is playing (see `queueOpening`): when it starts and runs out. */
  opening: { startS: number; endS: number } | null;
  xfade: GainNode;
  hpf: BiquadFilterNode;
  lowShelf: BiquadFilterNode;
  midPeak: BiquadFilterNode;
  highFilter: BiquadFilterNode;
  fxIn: GainNode;
  fxOut: GainNode;
  fxGraph: LayerFxGraph | null;
  fxFade: GainNode | null;
  fxFadeStartS: number;
  volumeGain: GainNode;
  arrangeGain: GainNode;
  panner: StereoPannerNode | null;
  roomTap: GainNode | null;
  reverbTapType: ReverbType | null;
  volume: number;
  pan: number;
  tone: LayerTone;
  muted: boolean;
  fx: LayerFx;
}

/** Crossfade between two versions of a playing track, and the fade when a track stops. */
const SWAP_FADE_S = 0.012;
/** Changes to playing audio are booked this far ahead: the audio thread works in bursts of up to ~25 ms. */
const SWAP_LEAD_S = 0.04;

/** A driven track comes out of its effects this many samples late, so its audio has to go in that much early. */
export function fxLeadSamples(fx: LayerFx): number {
  return fx.drive > 1 ? ampLatencySamples({ drive: { type: fx.driveType ?? "od", gain: fx.drive, tone: 55 }, cab: "direct" }) : 0;
}

/** True when a track's FX graph outputs decorrelated stereo rather than mono. */
export function hasStereoLayerFx(fx: LayerFx): boolean {
  return fx.chorus > 1 || (fx.doubler ?? 0) > 1 || (fx.delay > 1 && Boolean(fx.pingPong));
}

/** Where the tracks play: known once the audio has been opened. */
export interface RackOutput { ctx: AudioContext; master: GainNode }

export class TrackRack {
  readonly strips = new Map<string, TrackStrip>();
  soloId: string | null = null;
  private out: RackOutput | null = null;
  private reverbs = new Map<ReverbType, { input: GainNode; output: AudioNode }>();
  private cleanups = new Map<number, () => void>();
  private bookedCycle = -1; // the arrangement's gates are set for it

  constructor(private readonly clock: LoopClock, private readonly gates: ArrangementGates) {}

  connect(out: RackOutput): void {
    this.out = out;
  }

  has(id: string): boolean {
    return this.strips.has(id);
  }

  /** Add a track, or give it another version of its audio. In step with the loop if that is playing. */
  upsert(config: LayerPlaybackConfig): void {
    if (!this.out) return;
    let strip = this.strips.get(config.id);
    if (strip) {
      strip.samples = config.samples;
      strip.audioBuffer = this.bufferOf(this.out.ctx, config.samples);
      strip.volume = config.volume;
      strip.pan = config.pan;
      strip.tone = config.tone;
      strip.muted = config.muted;
      strip.fx = { ...(config.fx ?? defaultLayerFx(config.tone)) };
      strip.opening = null;
      this.applyTone(strip);
      this.applyFx(strip);
    } else strip = this.build(this.out, config);
    this.applyGains();
    this.applyGates();
    if (this.clock.playing && !this.clock.jamOnly) this.play(strip);
  }

  /**
   * Book the opening of a take that is still being recorded, so the loop comes round on Beat 1. The end of
   * the take arrives only after the round trip through the hardware, too late for its own first beat; the
   * opening was recorded long before. When the user clicks Loop right on or just past Beat 1, joins
   * immediately in-phase mid-opening instead of waiting a full round-trip + offline render in silence.
   */
  queueOpening(config: LayerPlaybackConfig, startFrame: number): boolean {
    if (!this.out || !this.clock.playing || config.samples.length === 0 || this.strips.has(config.id)) return false;
    const { ctx } = this.out;
    const lead = fxLeadSamples(config.fx ?? defaultLayerFx(config.tone));
    const startS = (startFrame - lead) / ctx.sampleRate;
    const durS = config.samples.length / ctx.sampleRate;
    const endS = startS + durS;
    if (endS < ctx.currentTime + 0.05) return false;
    const strip = this.build(this.out, config);
    const atS = Math.max(startS, ctx.currentTime + 0.008);
    const offsetS = atS - startS;
    if (offsetS >= durS - 0.04) {
      this.remove(config.id);
      return false;
    }
    const source = ctx.createBufferSource();
    source.buffer = strip.audioBuffer;
    const gain = ctx.createGain();
    if (offsetS > 0) {
      gain.gain.setValueAtTime(0, atS);
      gain.gain.linearRampToValueAtTime(1, atS + 0.006);
    }
    source.connect(gain);
    gain.connect(strip.xfade);
    source.start(atS, offsetS);
    strip.source = source;
    strip.sourceGain = gain;
    strip.sourceStartS = atS;
    strip.sourceFadesIn = offsetS > 0;
    strip.opening = { startS: atS, endS };
    this.applyGains(); // another track may be on solo
    this.applyGates();
    return true;
  }

  /** Seconds of a take's opening left to play, or null when the track is not playing just its opening. */
  openingLeftS(id: string): number | null {
    const opening = this.strips.get(id)?.opening;
    return opening && this.out ? opening.endS - this.out.ctx.currentTime : null;
  }

  mix(id: string, patch: { volume?: number; pan?: number; tone?: LayerTone; muted?: boolean; fx?: Partial<LayerFx> }): void {
    const strip = this.strips.get(id);
    if (!strip) return;
    if (patch.volume !== undefined) strip.volume = patch.volume;
    if (patch.pan !== undefined) strip.pan = patch.pan;
    if (patch.tone !== undefined) strip.tone = patch.tone;
    if (patch.muted !== undefined) strip.muted = patch.muted;
    const lead = fxLeadSamples(strip.fx);
    if (patch.fx) strip.fx = { ...strip.fx, ...patch.fx };
    this.applyTone(strip);
    this.applyFx(strip);
    this.applyGains();
    // Drive went on or off while playing: back in step with the others
    if (fxLeadSamples(strip.fx) !== lead && strip.source && !strip.opening) this.play(strip);
  }

  solo(id: string | null): void {
    this.soloId = id;
    this.applyGains();
  }

  remove(id: string): void {
    const strip = this.strips.get(id);
    if (!strip) return;
    this.stop(strip);
    this.later(90, () => release(strip)); // the short fade ends before the wires are pulled
    this.strips.delete(id);
    if (this.soloId === id) this.soloId = null;
    this.applyGains();
  }

  clear(): void {
    for (const id of [...this.strips.keys()]) this.remove(id);
    this.soloId = null;
  }

  /** The loop starts, or has changed its length or tempo: effects that follow the beat, and the arrangement. */
  followClock(): void {
    this.recount();
    for (const strip of this.strips.values()) this.applyFx(strip);
    this.applyGates();
  }

  playAll(): void {
    for (const strip of this.strips.values()) this.play(strip);
  }

  stopAll(): void {
    this.recount();
    for (const strip of this.strips.values()) this.stop(strip);
  }

  /**
   * These tracks instead, from the clock's Beat 1 on. What was playing goes on up to `atS` and fades out there:
   * the last beat of the old part is heard to its end.
   */
  replaceAt(atS: number, configs: readonly LayerPlaybackConfig[]): void {
    if (!this.out) return;
    const { ctx } = this.out;
    const now = ctx.currentTime;
    const old = [...this.strips.values()];
    this.strips.clear();
    this.soloId = null;
    for (const strip of old) {
      try {
        strip.xfade.gain.cancelScheduledValues(now);
        strip.xfade.gain.setValueAtTime(1, Math.max(now, atS - 0.002));
        strip.xfade.gain.linearRampToValueAtTime(0.0001, atS + 0.01);
        strip.source?.stop(atS + 0.015);
      } catch { /* it had stopped already */ }
    }
    if (old.length) this.later(Math.max(120, Math.round((atS - now) * 1000) + 220), () => old.forEach(release));
    this.recount();
    for (const config of configs) this.play(this.build(this.out, config));
    this.applyGains(atS);
    this.applyGates();
  }

  dispose(): void {
    this.clear();
    for (const [timer, run] of this.cleanups) {
      window.clearTimeout(timer);
      run();
    }
    this.cleanups.clear();
    for (const { output } of this.reverbs.values()) disconnect(output);
    this.reverbs.clear();
    this.out = null;
  }

  private later(ms: number, run: () => void): void {
    const timer = window.setTimeout(() => {
      this.cleanups.delete(timer);
      run();
    }, ms);
    this.cleanups.set(timer, run);
  }

  private bufferOf(ctx: AudioContext, samples: Float32Array): AudioBuffer {
    const buffer = ctx.createBuffer(1, Math.max(1, samples.length), ctx.sampleRate);
    buffer.getChannelData(0).set(samples);
    return buffer;
  }

  /** source → xfade → tone (four filters) → effects → volume → arrangement gate → pan → master */
  private build({ ctx, master }: RackOutput, config: LayerPlaybackConfig): TrackStrip {
    const strip: TrackStrip = {
      id: config.id,
      samples: config.samples,
      audioBuffer: this.bufferOf(ctx, config.samples),
      source: null,
      sourceGain: null,
      sourceStartS: 0,
      sourceFadesIn: false,
      opening: null,
      xfade: ctx.createGain(),
      hpf: ctx.createBiquadFilter(),
      lowShelf: ctx.createBiquadFilter(),
      midPeak: ctx.createBiquadFilter(),
      highFilter: ctx.createBiquadFilter(),
      fxIn: ctx.createGain(),
      fxOut: ctx.createGain(),
      fxGraph: null,
      fxFade: null,
      fxFadeStartS: -1,
      volumeGain: ctx.createGain(),
      arrangeGain: ctx.createGain(),
      panner: typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null,
      roomTap: null,
      reverbTapType: null,
      volume: config.volume,
      pan: config.pan,
      tone: config.tone,
      muted: config.muted,
      fx: { ...(config.fx ?? defaultLayerFx(config.tone)) },
    };
    strip.xfade.gain.value = 1;
    strip.arrangeGain.gain.value = 1;
    strip.volumeGain.gain.value = config.muted ? 0 : config.volume * TONE_PRESETS[config.tone].gainTrim;
    const { xfade, hpf, lowShelf, midPeak, highFilter, fxIn, fxOut, volumeGain, arrangeGain, panner } = strip;
    chain(xfade, hpf, lowShelf, midPeak, highFilter, fxIn);
    chain(fxOut, volumeGain, arrangeGain, ...(panner ? [panner] : []), master);
    this.applyTone(strip);
    this.applyFx(strip);
    this.strips.set(config.id, strip);
    return strip;
  }

  private applyTone(strip: TrackStrip): void {
    if (!this.out) return;
    const now = this.out.ctx.currentTime;
    const p = TONE_PRESETS[strip.tone];
    const glide = (param: AudioParam, value: number) => param.setTargetAtTime(value, now, 0.015);

    strip.hpf.type = "highpass";
    glide(strip.hpf.frequency, p.hpfHz);
    strip.hpf.Q.value = -3.01; // Q in dB for highpass/lowpass: -3.01 is Butterworth flat

    strip.lowShelf.type = "lowshelf";
    glide(strip.lowShelf.frequency, p.lowShelfHz);
    glide(strip.lowShelf.gain, p.lowShelfDb);

    strip.midPeak.type = "peaking";
    glide(strip.midPeak.frequency, p.midHz);
    strip.midPeak.Q.value = p.midQ;
    glide(strip.midPeak.gain, p.midDb);

    strip.highFilter.type = p.highFilterType;
    glide(strip.highFilter.frequency, p.highHz);
    if (p.highFilterType === "highshelf") glide(strip.highFilter.gain, p.highDb);
    else strip.highFilter.Q.value = -3.01;

    if (strip.panner) glide(strip.panner.pan, Math.max(-1, Math.min(1, strip.pan)));
  }

  /** Move the track's effects to their settings; rewire, with a short crossfade, only when one goes on or off. */
  private applyFx(strip: TrackStrip): void {
    if (!this.out) return;
    const { ctx } = this.out;
    const now = ctx.currentTime;
    const { bpm } = this.clock;
    if (strip.fxGraph?.key === layerFxKey(strip.fx, strip.tone)) strip.fxGraph.update(strip.fx, bpm);
    else {
      const old = strip.fxGraph;
      const oldFade = strip.fxFade;
      const next = buildLayerFx(ctx, strip.fx, strip.tone, bpm, now);
      const fade = ctx.createGain();
      strip.fxIn.connect(next.input);
      next.output.connect(fade);
      fade.connect(strip.fxOut);
      strip.fxGraph = next;
      strip.fxFade = fade;
      if (old && oldFade) {
        fade.gain.setValueAtTime(0, now);
        fade.gain.linearRampToValueAtTime(1, now + 0.02);
        // The old graph may itself still be fading in: go on from where it is
        oldFade.gain.cancelScheduledValues(now);
        oldFade.gain.setValueAtTime(Math.max(0, Math.min(1, (now - strip.fxFadeStartS) / 0.02)), now);
        oldFade.gain.linearRampToValueAtTime(0, now + 0.02);
        this.later(80, () => {
          try { strip.fxIn.disconnect(old.input); } catch { /* it was not connected */ }
          old.dispose();
          oldFade.disconnect();
        });
      }
      strip.fxFadeStartS = old ? now : -1;
    }
    this.applyReverb(strip, this.out);
  }

  private applyReverb(strip: TrackStrip, out: RackOutput): void {
    const now = out.ctx.currentTime;
    const send = layerReverbSend(strip.fx);
    const type = layerReverbType(strip.fx, strip.tone);
    if (send > 0 && (!strip.roomTap || strip.reverbTapType !== type)) {
      const bus = this.reverbInput(type, out);
      const from = strip.panner ?? strip.arrangeGain;
      const old = strip.roomTap;
      if (old) {
        // The other room fades in as this one fades out
        old.gain.cancelScheduledValues(now);
        old.gain.setTargetAtTime(0, now, 0.02);
        strip.roomTap = null;
        this.later(140, () => {
          try { from.disconnect(old); } catch { /* it was not connected */ }
          old.disconnect();
        });
      }
      if (bus) {
        strip.roomTap = out.ctx.createGain();
        strip.roomTap.gain.value = 0;
        chain(from, strip.roomTap, bus);
        strip.reverbTapType = type;
      }
    }
    strip.roomTap?.gain.setTargetAtTime(send, now, 0.02);
  }

  /**
   * Reverb return for the tracks. It comes back in under the same bus trim as the dry sound, as it does in
   * the live rig and in exports; straight into the master it would get the make-up gain on top, and more with every track.
   */
  private reverbInput(type: ReverbType, { ctx, master }: RackOutput): GainNode | null {
    if (typeof ctx.createConvolver !== "function") return null;
    let bus = this.reverbs.get(type);
    if (!bus) {
      bus = buildReverbBus(ctx, type);
      bus.output.connect(master);
      this.reverbs.set(type, bus);
    }
    return bus.input;
  }

  private applyGains(masterAtS?: number): void {
    if (!this.out) return;
    const { ctx, master } = this.out;
    const now = ctx.currentTime;
    const mixLevel = (count: number) => MAKEUP_TRIM / Math.sqrt(1 + Math.max(0, count - 1) * 0.35);
    let soundingNow = 0;
    let soundingWithOpening = 0;
    let nextOpeningS = Infinity;
    for (const strip of this.strips.values()) {
      const audible = this.soloId ? strip.id === this.soloId : !strip.muted;
      const waiting = strip.opening !== null && strip.opening.startS > now;
      if (audible) {
        soundingWithOpening++;
        if (!waiting) soundingNow++;
        else if (strip.opening && strip.opening.startS < nextOpeningS) nextOpeningS = strip.opening.startS;
      }
      const panTrim = strip.panner && !hasStereoLayerFx(strip.fx) ? monoPanTrim(strip.pan) : 1;
      strip.volumeGain.gain.setTargetAtTime(audible ? strip.volume * TONE_PRESETS[strip.tone].gainTrim * panTrim : 0, now, 0.012);
    }
    // One track plays at its recorded level; more of them come down gently instead of leaning on the limiter.
    // On scheduled part switches (`masterAtS`), hold the outgoing part's level until the Beat 1 boundary.
    master.gain.cancelScheduledValues(now);
    const at = masterAtS !== undefined && masterAtS > now ? masterAtS : now;
    master.gain.setTargetAtTime(mixLevel(soundingNow), at, 0.02);
    if (soundingWithOpening !== soundingNow && Number.isFinite(nextOpeningS)) {
      master.gain.setTargetAtTime(mixLevel(soundingWithOpening), nextOpeningS, 0.02);
    }
  }

  /** Who is in the round that is heard now. */
  private applyGates(): void {
    if (!this.out) return;
    const now = this.out.ctx.currentTime;
    const block = this.gates.block(Math.max(0, this.clock.at(Math.max(0, heardTime(this.out.ctx) - MASTER_BUS_DELAY_S)).cycle));
    for (const strip of this.strips.values()) {
      strip.arrangeGain.gain.cancelScheduledValues(now);
      strip.arrangeGain.gain.setTargetAtTime(!block || block.activeLayerIds.includes(strip.id) ? 1 : 0, now, 0.014);
    }
  }

  /** Rounds are counted anew: the next one to be booked is not the one booked last. */
  recount(): void {
    this.bookedCycle = -1;
  }

  /** The arrangement was changed: now, and for the next round again. */
  regate(): void {
    this.recount();
    this.applyGates();
  }

  /** Who is in the round that begins at `atS`. Asked for on its Beat 1, some time ahead. */
  bookGates(cycle: number, atS: number): void {
    if (!this.out || cycle === this.bookedCycle || !this.gates.active) return;
    this.bookedCycle = cycle;
    const block = this.gates.block(cycle);
    if (!block) return;
    const t = Math.max(this.out.ctx.currentTime, atS);
    for (const strip of this.strips.values()) strip.arrangeGain.gain.setTargetAtTime(block.activeLayerIds.includes(strip.id) ? 1 : 0, t, 0.008);
  }

  /** Fade a track's current audio out from `atS` and let it go. */
  private retire(strip: TrackStrip, atS: number): void {
    const { source, sourceGain, sourceStartS, sourceFadesIn } = strip;
    strip.source = null;
    strip.sourceGain = null;
    if (!source) return;
    const letGo = () => { disconnect(source); disconnect(sourceGain); };
    try {
      if (sourceStartS >= atS) {
        // Replaced before it was ever heard
        source.stop();
        letGo();
        return;
      }
      const risen = sourceFadesIn ? Math.min(1, (atS - sourceStartS) / SWAP_FADE_S) : 1;
      if (sourceGain && risen < 1) {
        // Still fading in: up to where it gets by then, not a jump to full
        sourceGain.gain.cancelScheduledValues(atS);
        sourceGain.gain.linearRampToValueAtTime(risen, atS);
      } else sourceGain?.gain.setValueAtTime(1, atS);
      sourceGain?.gain.linearRampToValueAtTime(0, atS + SWAP_FADE_S);
      source.onended = letGo;
      source.stop(atS + SWAP_FADE_S + 0.004);
    } catch {
      letGo();
    }
  }

  private stop(strip: TrackStrip): void {
    strip.opening = null;
    if (this.out) this.retire(strip, this.out.ctx.currentTime + 0.003);
  }

  /** Play a track's audio in step with the loop clock, crossfading from whatever it was playing. */
  private play(strip: TrackStrip): void {
    if (!this.out || this.clock.loopSamples <= 0) return;
    const { ctx } = this.out;
    const sr = ctx.sampleRate;
    const cycleFrame = Math.round(this.clock.cycleStartS * sr) - fxLeadSamples(strip.fx);
    const soonest = Math.ceil((ctx.currentTime + SWAP_LEAD_S) * sr);
    // Starting from silence on Beat 1 may cut it closer than a swap: a late start is moved into the loop below
    const frame = Math.max(cycleFrame, cycleFrame >= Math.ceil((ctx.currentTime + 0.006) * sr) ? cycleFrame : soonest);
    const atS = frame / sr;
    const length = Math.min(this.clock.loopSamples, strip.audioBuffer.length);

    const source = ctx.createBufferSource();
    source.buffer = strip.audioBuffer;
    source.loop = true;
    source.loopStart = 0;
    source.loopEnd = length / sr;
    const gain = ctx.createGain();
    if (frame > cycleFrame) {
      gain.gain.setValueAtTime(0, atS);
      gain.gain.linearRampToValueAtTime(1, atS + SWAP_FADE_S);
    }
    source.connect(gain);
    gain.connect(strip.xfade);
    source.start(atS, ((frame - cycleFrame) % length) / sr);

    this.retire(strip, atS);
    strip.source = source;
    strip.sourceGain = gain;
    strip.sourceStartS = atS;
    strip.sourceFadesIn = frame > cycleFrame;
  }
}

function chain(...nodes: AudioNode[]): void {
  for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
}

function disconnect(node: AudioNode | null): void {
  try { node?.disconnect(); } catch { /* it was not connected */ }
}

function release(strip: TrackStrip): void {
  strip.fxGraph?.dispose();
  const { xfade, hpf, lowShelf, midPeak, highFilter, fxIn, fxOut, fxFade, volumeGain, arrangeGain, panner, roomTap, source, sourceGain } = strip;
  for (const node of [xfade, hpf, lowShelf, midPeak, highFilter, fxIn, fxOut, fxFade, volumeGain, arrangeGain, panner, roomTap, source, sourceGain]) disconnect(node);
}
