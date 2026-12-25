// What the looper hears: takes, and on the same thread the click a guitar's pickup switch makes when it is flipped.

import type { CaptureKind } from "../audio/capture";

/**
 * The switch: an impulse above 15 kHz, told from picks and sibilants by its crest and by how far it stands out of
 * what was there before. The same rules as `switchDetector.ts`, which hears for browsers without worklets.
 */
const SWITCH_PROCESSOR = `
class Highpass {
  constructor(sr, fc) {
    const f = Math.max(100, Math.min(sr * 0.44, fc));
    const w0 = (2 * Math.PI * f) / sr;
    const alpha = Math.sin(w0) / 1.41421356;
    const cosw = Math.cos(w0);
    const a0 = 1 + alpha;
    this.b0 = (1 + cosw) / 2 / a0;
    this.b1 = -(1 + cosw) / a0;
    this.b2 = (1 + cosw) / 2 / a0;
    this.a1 = (-2 * cosw) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
  step(xi) {
    const yi = this.b0 * xi + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = xi; this.y2 = this.y1; this.y1 = yi;
    return yi;
  }
}

class Processor extends Capture {
  constructor() {
    super();
    const sr = sampleRate || 48000;
    this.sr = sr;
    this.hp12a = new Highpass(sr, Math.min(12000, sr * 0.34));
    this.hp12b = new Highpass(sr, Math.min(12000, sr * 0.34));
    this.hp15a = new Highpass(sr, Math.min(15000, sr * 0.42));
    this.hp15b = new Highpass(sr, Math.min(15000, sr * 0.42));
    this.rmsAlpha = 1 - Math.exp(-1 / (sr * 0.015));
    this.bgAlpha = 1 - Math.exp(-128 / (sr * 0.03));
    this.rmsSq = 1e-10;
    this.bg15Sq = 1e-10;
    this.lastFireFrame = -sr * 10;
    this.minHp15Db = -63;
    this.minRatio15To12 = 0.64;
    this.minHp15ToRmsDb = -25;
    this.minCrest15 = 3.6;
    this.minJumpOverBgDb = 26;
    this.refractoryFrames = Math.round(0.16 * sr);
    this.switchEnabled = false;
  }
  command(m) {
    if (m.cmd === "enabled") this.switchEnabled = Boolean(m.enabled);
    else if (m.cmd === "thresholds") {
      this.minHp15Db = m.minHp15Db;
      this.minRatio15To12 = m.minRatio15To12;
      this.minHp15ToRmsDb = m.minHp15ToRmsDb;
      this.minCrest15 = m.minCrest15 ?? 3.6;
      this.minJumpOverBgDb = m.minJumpOverBgDb ?? 26;
      this.refractoryFrames = Math.round((m.refractoryMs / 1000) * this.sr);
    }
  }
  listen(frame, recorded, ch0) {
    if (!this.switchEnabled || this.sr < 32000) return;
    // With the voice recorded from input 2, the guitar and its switch are still on input 1
    const src = this.picker.mode === "ch2" ? ch0 : recorded;
    const preBg = Math.sqrt(Math.max(this.bg15Sq, 1e-12));
    let p12 = 0, p15 = 0, s15 = 0, peakIdx = 0;
    for (let i = 0; i < src.length; i++) {
      const xi = src[i];
      this.rmsSq += this.rmsAlpha * (xi * xi - this.rmsSq);
      const y12 = this.hp12b.step(this.hp12a.step(xi));
      const y15 = this.hp15b.step(this.hp15a.step(xi));
      s15 += y15 * y15;
      const a12 = Math.abs(y12); if (a12 > p12) p12 = a12;
      const a15 = Math.abs(y15); if (a15 > p15) { p15 = a15; peakIdx = i; }
    }
    const rms15 = Math.sqrt(s15 / src.length);
    this.bg15Sq += this.bgAlpha * (s15 / src.length - this.bg15Sq);
    if (p15 <= 0.00025) return;
    const rms = Math.sqrt(Math.max(this.rmsSq, 1e-12));
    const hp15Db = 20 * Math.log10(p15);
    const ratio15To12 = p15 / Math.max(p12, 1e-9);
    const hp15ToRmsDb = 20 * Math.log10(p15 / Math.max(rms, 1e-9));
    const crest15 = p15 / Math.max(rms15, 1e-9);
    const jumpOverBgDb = 20 * Math.log10(p15 / Math.max(preBg, 1e-9));
    const evFrame = frame + peakIdx;
    if (
      hp15Db > this.minHp15Db &&
      ratio15To12 > this.minRatio15To12 &&
      hp15ToRmsDb > this.minHp15ToRmsDb &&
      crest15 > this.minCrest15 &&
      jumpOverBgDb > this.minJumpOverBgDb &&
      evFrame - this.lastFireFrame >= this.refractoryFrames
    ) {
      this.lastFireFrame = evFrame;
      this.port.postMessage({ type: "switch", frame: evFrame, hp15Db, ratio15To12, hp15ToRmsDb });
    }
  }
}`;

/** ~42 ms at a time keeps the messages few; the switch is found every 128 samples (~2.7 ms) all the same. */
export const LOOPER_CAPTURE: CaptureKind = { name: "piekey-looper-capture-v8", chunk: 2048, smooth: 0.94, ratio: 2.1, processor: SWITCH_PROCESSOR };

/** The last seconds of the input by frame number, and as far back as a take needs. */
export class TakeBuffer {
  private chunks: { startFrame: number; data: Float32Array }[] = [];
  private retainFrom: number | null = null;
  private holds: { fromFrame: number; untilFrame: number }[] = [];
  /** Everything before this frame has arrived. */
  latestFrame = 0;

  push(startFrame: number, data: Float32Array, sampleRate: number): void {
    this.chunks.push({ startFrame, data });
    const end = this.latestFrame = startFrame + data.length;
    // Old chunks go in batches: shifting the list for every new one would cost more than it frees
    this.holds = this.holds.filter((h) => h.untilFrame > end);
    const minKeep = Math.min(end - sampleRate * 2, this.retainFrom ?? Infinity, ...this.holds.map((h) => h.fromFrame));
    let drop = 0;
    while (drop < this.chunks.length - 2 && this.chunks[drop].startFrame + this.chunks[drop].data.length < minKeep) drop++;
    if (drop >= 8 || (this.retainFrom === null && drop > 0 && this.chunks.length > 64)) this.chunks = this.chunks.slice(drop);
  }

  /** Keep everything from this frame on while a take is recorded; null when it is done. */
  retain(fromFrame: number | null): void {
    this.retainFrom = fromFrame;
  }

  /** Keep a finished take's audio for a while longer, whatever is recorded next. */
  hold(fromFrame: number, frames: number): void {
    this.holds.push({ fromFrame, untilFrame: this.latestFrame + frames });
  }

  /** Exactly these frames; silence where nothing was recorded. */
  extract(fromFrame: number, length: number): Float32Array {
    const out = new Float32Array(Math.max(0, Math.round(length)));
    const endFrame = fromFrame + out.length;
    for (const { startFrame, data } of this.chunks) {
      const from = Math.max(fromFrame, startFrame);
      const to = Math.min(endFrame, startFrame + data.length);
      if (from < to) out.set(data.subarray(from - startFrame, to - startFrame), from - fromFrame);
    }
    return out;
  }

  clear(): void {
    this.chunks = [];
    this.holds = [];
  }
}
