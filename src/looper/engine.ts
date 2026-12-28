// The looper's sound: one input being recorded, the tracks and the drums, all on the audio clock, accurate to the
// sample. The parts do the work: `loopClock` (when), `trackRack` (the tracks), `drummer` (drums and count),
// `loopCapture` with `audio/capture` (recording), `mixdown` (export). Here they are wired together.

import * as Tone from "tone";
import { MicCapture } from "../audio/capture";
import { MASTER_BUS_DELAY_S } from "../audio/ceiling";
import { ensureAudio } from "../audio/context";
import { heardTime, inputLag, latencyMeasured, nativeContext, PAINT_LEAD_S } from "../audio/latency";
import { MAKEUP_TRIM } from "../audio/volume";
import type { ArrangementBlock } from "./arrangement";
import { Drummer, type BeatInfo } from "./drummer";
import { measureDriveLatency } from "./fxBlocks";
import { ArrangementGates } from "./gates";
import { LOOPER_CAPTURE, TakeBuffer } from "./loopCapture";
import { LoopClock, type LoopPosition, type LoopShape, type Moment } from "./loopClock";
import { renderLoopWav, renderPartsWav, type ExportPartSection } from "./mixdown";
import { loadLooperRoundTripMs, type GrooveStyle, type InputChannelMode, type LayerFx, type LayerTone } from "./presets";
import { createSwitchDetector, SWITCH_THRESHOLDS, type SwitchDetector, type SwitchFlipEvent, type SwitchSensitivity } from "./switchDetector";
import { TrackRack, type LayerPlaybackConfig } from "./trackRack";

export class LooperAudioEngine {
  private rawCtx: AudioContext | null = null;
  private nativeCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private readonly clock = new LoopClock();
  private readonly gates = new ArrangementGates();
  private readonly rack = new TrackRack(this.clock, this.gates);
  private readonly drummer = new Drummer(this.clock, this.gates, (cycle, atS) => this.rack.bookGates(cycle, atS));

  // Recording runs on nativeCtx, so the worklet and the stream share the hardware's clock
  private readonly take = new TakeBuffer();
  private readonly capture = new MicCapture(LOOPER_CAPTURE, async () => { await this.init(); return this.nativeCtx; }, {
    chunk: (startFrame, data, onThread) => this.ingestChunk(startFrame, data, onThread),
    message: (message) => { if (message.type === "switch") this.hearSwitch(message as unknown as SwitchFlipEvent); },
    settings: () => [{ cmd: "thresholds", ...SWITCH_THRESHOLDS[this.switchSensitivity] }, { cmd: "enabled", enabled: this.switchDetectionEnabled }],
    closed: () => {
      this.take.clear();
      this.inputPeak = 0;
      this.pageDetector = null;
    },
  });
  private inputPeak = 0;
  private outputDelays: number[] = []; // recent readings, for a steady median
  private wirelessInput = false;
  private onInputRms: ((rms: number, endFrame: number) => void) | null = null;
  private beatListener: ((info: BeatInfo) => void) | null = null;
  private beatTimers = new Set<number>();

  private switchSensitivity: SwitchSensitivity = "balanced";
  private switchDetectionEnabled = false;
  private pageDetector: SwitchDetector | null = null; // only where there is no worklet to listen
  private onSwitchFlip: ((ev: SwitchFlipEvent) => void) | null = null;
  private recentSwitchFrames: number[] = [];

  async init(): Promise<number> {
    void measureDriveLatency();
    ensureAudio();
    await Tone.start();
    const raw = Tone.getContext().rawContext as AudioContext;
    // Not only "suspended": iOS leaves it "interrupted" after a call. While that lasts it refuses, no reason to give up
    if (raw.state !== "running") await raw.resume().catch(() => undefined);
    this.rawCtx = raw;
    this.nativeCtx = nativeContext(raw);
    if (!this.masterGain) {
      this.masterGain = raw.createGain();
      this.masterGain.gain.value = MAKEUP_TRIM; // one recorded track plays back as loud as the live rig
      Tone.connect(this.masterGain, Tone.getDestination());
    }
    this.rack.connect({ ctx: raw, master: this.masterGain });
    this.drummer.connect(raw);
    return raw.sampleRate;
  }

  dispose(): void {
    this.stopTransport();
    this.clearBeatTimers();
    this.rack.dispose();
    this.capture.detach();
    this.drummer.dispose();
    try { this.masterGain?.disconnect(); } catch { /* it was not connected */ }
    this.masterGain = null;
  }

  // ---------- clock ----------

  get sampleRate(): number {
    if (this.rawCtx) return this.rawCtx.sampleRate;
    // Asked before anything has played, when a saved loop is opened: the device decides, not a guess. A loop
    // fitted to the wrong rate plays slow and flat.
    try {
      ensureAudio();
      return Tone.getContext().rawContext.sampleRate || 48000;
    } catch {
      return 48000;
    }
  }

  get currentTime(): number {
    return this.rawCtx?.currentTime ?? 0;
  }

  get currentFrame(): number {
    const ctx = this.nativeCtx ?? this.rawCtx;
    return ctx ? Math.round(ctx.currentTime * ctx.sampleRate) : this.take.latestFrame;
  }

  /** The audio-clock time actually leaving the speakers right now (accounting for buildMaster's look-ahead). */
  get heardTimeS(): number {
    return this.rawCtx ? Math.max(0, heardTime(this.rawCtx) - MASTER_BUS_DELAY_S) : 0;
  }

  /** Sample frame corresponding to `heardTimeS` (matches what the player hears on the drums/tracks). */
  get heardFrame(): number {
    const ctx = this.nativeCtx ?? this.rawCtx;
    return ctx ? Math.round(this.heardTimeS * ctx.sampleRate) : this.take.latestFrame;
  }

  /** The context to play on. The room opens the audio before it lets anything start. */
  private get opened(): AudioContext {
    if (!this.rawCtx) throw new Error("Audio engine not initialized");
    return this.rawCtx;
  }

  setWirelessInput(wireless: boolean): void {
    this.wirelessInput = wireless;
  }

  /** Clean pre-capture boost for quiet raw phone/wireless microphones. */
  setInputBoost(gain: number): void {
    this.capture.setInputBoost(gain);
  }

  /**
   * From a note leaving the speakers to its recording arriving. Measured by the sync check if that was done;
   * otherwise what the browser says about its output plus buildMaster's look-ahead, and a realistic guess for input.
   */
  estimatedRoundTripMs(): number {
    const measured = loadLooperRoundTripMs();
    if (measured !== null) return measured;
    const native = this.nativeCtx;
    let outS = 0.045;
    if (native) {
      const reported = (native.outputLatency || 0) + (native.baseLatency || 0);
      const live = native.currentTime - heardTime(native);
      const plausible = Number.isFinite(live) && live > 0.005 && live < 0.25 ? live : 0;
      // One reading depends on where in its buffer the output happens to be; the median does not
      this.outputDelays.push(Math.max(reported, plausible) || 0.045);
      if (this.outputDelays.length > 41) this.outputDelays.shift();
      const sorted = [...this.outputDelays].sort((a, b) => a - b);
      outS = sorted[sorted.length >> 1];
    }
    // Calibrated inputLag() already absorbed MASTER_BUS_DELAY_S from clicks played through buildMaster.
    const measuredIn = latencyMeasured();
    const rawInMs = measuredIn ? Math.max(0, inputLag() - MASTER_BUS_DELAY_S * 1000) : inputLag();
    // Continuity Camera ("iPhone Microphone") and Bluetooth mics add ~100-250 ms of wireless buffering
    // on top of Chrome's playback-context input FIFO (~35 ms); never override an explicit calibration.
    const inputFloorMs = this.wirelessInput ? 130 : 35;
    return Math.round((outS + MASTER_BUS_DELAY_S) * 1000 + (measuredIn ? rawInMs : Math.max(rawInMs, inputFloorMs)));
  }

  // ---------- recording ----------

  attachInputStream(stream: MediaStream | null): Promise<boolean> {
    return this.capture.attach(stream);
  }

  detachInputStream(): void {
    this.capture.detach();
  }

  setMonitor(enabled: boolean): void {
    this.capture.setMonitor(enabled);
  }

  setInputChannelMode(mode: InputChannelMode): void {
    this.capture.setChannel(mode);
  }

  getLiveInputLevel(): number {
    return this.inputPeak;
  }

  /** Everything before this frame has been recorded. */
  get capturedUntil(): number {
    return this.take.latestFrame;
  }

  /** Keep everything from `fromFrame` on while a take is recorded. */
  beginCaptureRetention(fromFrame: number): void {
    this.take.retain(fromFrame);
  }

  endCaptureRetention(): void {
    this.take.retain(null);
  }

  /** Keep a finished take's audio for a while longer, whatever is recorded next. */
  holdCapture(fromFrame: number, forS: number): void {
    this.take.hold(fromFrame, Math.round(forS * this.sampleRate));
  }

  extractFrames(fromFrame: number, length: number): Float32Array {
    return this.take.extract(fromFrame, length);
  }

  private ingestChunk(startFrame: number, data: Float32Array, onThread: boolean): void {
    this.take.push(startFrame, data, this.sampleRate);
    if (!onThread && this.switchDetectionEnabled) {
      this.pageDetector ??= createSwitchDetector(this.sampleRate, this.switchSensitivity);
      const flip = this.pageDetector.process(data, startFrame);
      if (flip) this.hearSwitch(flip);
    }
    // Waiting for the first strum every sample counts; for the meter one in four will do
    const step = this.onInputRms ? 1 : 4;
    let sum = 0;
    for (let i = 0; i < data.length; i += step) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / Math.max(1, Math.ceil(data.length / step)));
    this.inputPeak = Math.min(1, Math.sqrt(rms) * (this.onInputRms ? 2.2 : 1.4));
    this.onInputRms?.(rms, startFrame + data.length);
  }

  setInputRmsListener(fn: ((rms: number, endFrame: number) => void) | null): void {
    this.onInputRms = fn;
  }

  // ---------- pickup switch ----------

  setSwitchFlipListener(fn: ((ev: SwitchFlipEvent) => void) | null): void {
    this.onSwitchFlip = fn;
  }

  setSwitchSensitivity(sensitivity: SwitchSensitivity): void {
    this.switchSensitivity = sensitivity;
    this.pageDetector?.setSensitivity(sensitivity);
    this.capture.post({ cmd: "thresholds", ...SWITCH_THRESHOLDS[sensitivity] });
  }

  setSwitchDetectionEnabled(enabled: boolean): void {
    this.switchDetectionEnabled = enabled;
    if (!enabled) this.pageDetector?.reset();
    this.capture.post({ cmd: "enabled", enabled });
  }

  private hearSwitch(ev: SwitchFlipEvent): void {
    this.recentSwitchFrames.push(ev.frame);
    if (this.recentSwitchFrames.length > 64) this.recentSwitchFrames.shift();
    this.onSwitchFlip?.(ev);
  }

  /** Switch clicks heard within `[fromFrame, fromFrame + length)`, counted from its start. */
  getSwitchFramesInRange(fromFrame: number, length: number): number[] {
    return this.recentSwitchFrames.filter((f) => f >= fromFrame && f < fromFrame + length).map((f) => f - fromFrame);
  }

  // ---------- transport ----------

  private clearBeatTimers(): void {
    for (const id of this.beatTimers) window.clearTimeout(id);
    this.beatTimers.clear();
  }

  setBeatListener(fn: ((info: BeatInfo) => void) | null): void {
    this.beatListener = fn;
    this.clearBeatTimers();
    // Drummer books beats 320 ms ahead; delay the visual pulse until the beat actually leaves the speakers.
    this.drummer.onBeat = fn
      ? (info) => {
          const delayMs = Math.round((info.atS - this.heardTimeS - PAINT_LEAD_S) * 1000);
          if (delayMs <= 4 || typeof window === "undefined") {
            this.beatListener?.(info);
            return;
          }
          const id = window.setTimeout(() => {
            this.beatTimers.delete(id);
            if (this.clock.playing) this.beatListener?.(info);
          }, delayMs);
          this.beatTimers.add(id);
        }
      : null;
  }

  isTransportPlaying(): boolean {
    return this.clock.playing;
  }

  isJamOnly(): boolean {
    return this.clock.playing && this.clock.jamOnly;
  }

  getCycleStartTime(): number {
    return this.clock.cycleStartS;
  }

  /** Where the loop is as it is heard right now. */
  getTransportPhase(): LoopPosition {
    return this.clock.at(this.heardTimeS);
  }

  /** (Re)start tracks and drums together, after a count if there is one. */
  startTransport(opts: LoopShape & { countInBeats?: number; anchorTimeS?: number }): { cycleStartTime: number; cycleStartFrame: number; countInStartTime: number } {
    const { currentTime, sampleRate } = this.opened;
    this.clearBeatTimers();
    this.clock.start(opts, opts.countInBeats ?? 0, currentTime, sampleRate, opts.anchorTimeS);
    this.drummer.partAllows = true;
    this.rack.followClock();
    this.rack.playAll();
    this.drummer.start();
    return {
      cycleStartTime: this.clock.cycleStartS,
      cycleStartFrame: Math.round(this.clock.cycleStartS * sampleRate),
      countInStartTime: this.clock.countInStartS,
    };
  }

  stopTransport(): void {
    this.clearBeatTimers();
    this.clock.stop();
    this.drummer.stop();
    this.rack.stopAll();
  }

  /** Drums alone, to play along to before anything is recorded. */
  startGrooveJam(opts: { bpm: number; beatsPerBar: number; style?: GrooveStyle; gain?: number }): void {
    const { currentTime, sampleRate } = this.opened;
    this.clearBeatTimers();
    this.clock.startJam(opts.bpm, opts.beatsPerBar, currentTime, sampleRate);
    this.drummer.partAllows = true;
    const style = opts.style ?? this.drummer.style;
    this.setGroove(style === "off" ? "drums" : style, false, opts.gain ?? this.drummer.gain);
    this.rack.recount();
    this.drummer.start();
  }

  updateJamTempo(bpm: number, beatsPerBar: number): void {
    if (!this.rawCtx || !this.isJamOnly()) return;
    this.clearBeatTimers();
    this.clock.retempoJam(bpm, beatsPerBar, this.rawCtx.currentTime, this.rawCtx.sampleRate);
    this.drummer.start();
  }

  /**
   * Turn a live drum jam into a recorded loop anchored at `cycleStartTime`. The drums keep playing, and the
   * last bar before it is counted on top of them.
   */
  attachToRunningGroove(opts: LoopShape & { cycleStartTime: number }): void {
    if (!this.rawCtx) return;
    this.drummer.shift(-this.clock.countOnto(opts, opts.cycleStartTime, this.rawCtx.sampleRate));
    this.drummer.partAllows = true;
    this.rack.recount();
    if (this.drummer.running) this.drummer.countOverBooked();
    else this.drummer.start();
  }

  /** Calling off a count over rolling drums: they carry on in time, with nothing being recorded. */
  returnToJam(): boolean {
    const steps = this.rawCtx ? this.clock.backToJam(this.rawCtx.currentTime, this.rawCtx.sampleRate) : null;
    if (steps === null) return false;
    this.drummer.shift(steps);
    this.drummer.silenceCount();
    return true;
  }

  /**
   * Update loop length (e.g. after a dynamic cut or multi-cycle overdub) without stopping the groove. Playing
   * tracks carry on; the caller hands over each one's audio for the new length with `upsertLayer`.
   */
  reanchorLoop(opts: LoopShape & { cycleStartTime: number }): void {
    if (!this.rawCtx) return;
    this.clearBeatTimers();
    this.clock.moveTo(opts, opts.cycleStartTime, this.rawCtx.sampleRate);
    this.rack.followClock();
    this.drummer.start();
  }

  /** Another song part from exactly Beat 1 on, with the drums rolling through. */
  swapToPartAtBoundary(opts: LoopShape & { layers: readonly LayerPlaybackConfig[]; boundaryTimeS: number; grooveAllowed?: boolean }): void {
    if (!this.rawCtx || !this.masterGain) return;
    const { currentTime, sampleRate } = this.rawCtx;
    this.drummer.shift(-this.clock.moveTo(opts, opts.boundaryTimeS, sampleRate));
    this.drummer.partAllows = opts.grooveAllowed ?? true;
    this.rack.replaceAt(Math.max(currentTime + 0.008, opts.boundaryTimeS), opts.layers);
    if (!this.drummer.running) this.drummer.start();
  }

  /** The tracks of a part while nothing plays. */
  loadPartLayers(layers: readonly LayerPlaybackConfig[], opts: LoopShape & { grooveAllowed?: boolean }): void {
    this.rack.clear();
    this.clock.shape(opts, this.sampleRate);
    this.drummer.partAllows = opts.grooveAllowed ?? true;
    for (const layer of layers) this.rack.upsert(layer);
  }

  /** The upcoming bar line, with at least `minLeadBeats` to get ready. */
  nextBarBoundary(minLeadBeats = 1.0): Moment & { beatsUntil: number } {
    return this.rawCtx ? this.clock.nextBar(this.rawCtx.currentTime, this.rawCtx.sampleRate, minLeadBeats) : { timeS: 0, frame: 0, beatsUntil: 0 };
  }

  /** The upcoming Beat 1 of the loop. */
  nextCycleBoundary(): Moment & { cycleIndex: number } {
    return this.rawCtx ? this.clock.nextCycle(this.rawCtx.currentTime, this.rawCtx.sampleRate) : { timeS: 0, frame: 0, cycleIndex: 0 };
  }

  /** Where an open take ends if it is ended now, or `extraBars` later. */
  computeCountOutTarget(extraBars: number, minLeadBeats = 1.6): Moment & { totalBars: number } {
    return this.rawCtx ? this.clock.takeEnd(this.rawCtx.currentTime, this.rawCtx.sampleRate, extraBars, minLeadBeats) : { timeS: 0, frame: 0, totalBars: 1 };
  }

  setCountOutBoundary(endTimeS: number | null): void {
    this.clock.countOutEndS = endTimeS;
  }

  // ---------- drums and arrangement ----------

  setGroove(style: GrooveStyle, muted = false, gain = 0.65): void {
    this.drummer.style = style;
    this.drummer.muted = muted;
    this.drummer.gain = Math.max(0, Math.min(1, gain));
  }

  setPartGrooveAllowed(allowed: boolean): void {
    this.drummer.partAllows = allowed;
  }

  setArrangement(opts: { enabled: boolean; blocks: ArrangementBlock[]; soloBlockId: string | null }): void {
    this.gates.set(opts);
    this.rack.regate();
  }

  // ---------- tracks ----------

  /** Add a track or swap its audio, in step with the loop. */
  upsertLayer(config: LayerPlaybackConfig): void {
    this.rack.upsert(config);
  }

  /** Book the opening of a take that is still being recorded; `upsertLayer` with the same id takes over from it. */
  queueTakeStart(config: LayerPlaybackConfig, startFrame: number): boolean {
    return this.rack.queueOpening(config, startFrame);
  }

  openingLeftS(id: string): number | null {
    return this.rack.openingLeftS(id);
  }

  hasLayer(id: string): boolean {
    return this.rack.has(id);
  }

  updateLayerMix(id: string, patch: { volume?: number; pan?: number; tone?: LayerTone; muted?: boolean; fx?: Partial<LayerFx> }): void {
    this.rack.mix(id, patch);
  }

  setSolo(id: string | null): void {
    this.rack.solo(id);
  }

  removeLayer(id: string): void {
    this.rack.remove(id);
  }

  clearLayers(): void {
    this.rack.clear();
  }

  // ---------- export ----------

  exportMixWavWithFx(repeats = 2, blocks?: readonly ArrangementBlock[]): Promise<Uint8Array | null> {
    const { loopSamples, bpm } = this.clock;
    return renderLoopWav({ tracks: [...this.rack.strips.values()], soloId: this.rack.soloId, loopSamples, bpm, sampleRate: this.sampleRate }, repeats, blocks);
  }

  exportPartsWavWithFx(sections: readonly ExportPartSection[], bpm = this.clock.bpm): Promise<Uint8Array | null> {
    return renderPartsWav(sections, this.sampleRate, bpm);
  }
}
