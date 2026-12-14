// Pickup-switch electrical impulse detector & de-clicker for the guitar looper.
//
// Magnetic guitar pickups are inductive low-pass filters (~3–5 kHz roll-off), so plucked strings,
// muted strums, palm mutes and body knocks drop off sharply above 12 kHz. A mechanical pickup
// selector sits *after* the pickup coils, injecting a short (<12 ms) flat electrical impulse
// extending above 15 kHz. Comparing 4th-order 15 kHz vs 12 kHz energy and 15 kHz vs local RMS
// separates switch throws cleanly from loud playing — even mid-chord.

export type SwitchSensitivity = "sensitive" | "balanced" | "strict";
export type SwitchInputKind = "interface" | "mic" | "unknown";

const MIC_OR_BUILTIN_RE =
  /macbook|built-?in|imac|internal|microphone|\bmic\b|airpods|earpods|bluetooth|iphone|ipad|webcam|facetime|continuity|headset|hands-?free|array|realtek|yeti|snowball|hyperx|fifine|elgato|wireless|phone/i;

const AUDIO_INTERFACE_RE =
  /scarlett|focusrite|2i2|2i4|4i4|8i6|18i|solo|clarett|interface|usb audio|audio codec|volt\s*\d|audient|\bid(4|14|22|44)\b|motu|\bm[24]\b|ssl\s*2|steinberg|ur\d{2}|behringer|umc\d|presonus|audiobox|apollo|universal audio|uad|rme|babyface|roland|rubix|boss|katana|line 6|helix|pod\b|kemper|quad cortex|fender|mustang|spark|irig|rocksmith|guitar|apogee|komplete|m-audio|m-track|tascam|zoom|evo\s*\d|minifuse|arturia|ag0[36]|yamaha|mackie|onyx|ai-1|line in|instrument/i;

/**
 * Classify an audio input device label for automatic pickup-switch triggering.
 * Built-in laptop/room/phone microphones pick up >15 kHz clicks from typing and room noise,
 * so pickup-switch detection should auto-pause on mics and auto-enable on direct audio interfaces.
 */
export function classifyInputForSwitch(deviceLabel: string | null | undefined): SwitchInputKind {
  const label = (deviceLabel ?? "").trim();
  if (!label) return "unknown";
  if (MIC_OR_BUILTIN_RE.test(label)) return "mic";
  if (AUDIO_INTERFACE_RE.test(label)) return "interface";
  return "unknown";
}

export interface SwitchFlipEvent {
  /** Sample frame on the AudioContext capture clock where the switch impulse occurred. */
  frame: number;
  /** Peak >15 kHz impulse level in dBFS. */
  hp15Db: number;
  /** Flatness ratio `peak(|hp15|) / peak(|hp12|)` — ~0.60–0.85 for switch clicks, ~0.25–0.48 for strings. */
  ratio15To12: number;
  /** Impulse-to-signal margin `20 * log10(peak(|hp15|) / localRms)` in dB. */
  hp15ToRmsDb: number;
}

export interface SwitchDetectorThresholds {
  minHp15Db: number;
  minRatio15To12: number;
  minHp15ToRmsDb: number;
  refractoryMs: number;
}

export const SWITCH_THRESHOLDS: Record<SwitchSensitivity, SwitchDetectorThresholds> = {
  sensitive: { minHp15Db: -69, minRatio15To12: 0.52, minHp15ToRmsDb: -31, refractoryMs: 140 },
  balanced: { minHp15Db: -65, minRatio15To12: 0.55, minHp15ToRmsDb: -28, refractoryMs: 150 },
  strict: { minHp15Db: -60, minRatio15To12: 0.59, minHp15ToRmsDb: -25, refractoryMs: 170 },
};

class BiquadHP {
  private b0: number;
  private b1: number;
  private b2: number;
  private a1: number;
  private a2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(sampleRate: number, cutoffHz: number, q = 0.7071) {
    const sr = Math.max(8000, sampleRate);
    const fc = Math.max(100, Math.min(sr * 0.44, cutoffHz));
    const w0 = (2 * Math.PI * fc) / sr;
    const alpha = Math.sin(w0) / (2 * q);
    const cosw = Math.cos(w0);
    const a0 = 1 + alpha;
    this.b0 = (1 + cosw) / 2 / a0;
    this.b1 = -(1 + cosw) / a0;
    this.b2 = (1 + cosw) / 2 / a0;
    this.a1 = (-2 * cosw) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  step(xi: number): number {
    const yi =
      this.b0 * xi +
      this.b1 * this.x1 +
      this.b2 * this.x2 -
      this.a1 * this.y1 -
      this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = xi;
    this.y2 = this.y1;
    this.y1 = yi;
    return yi;
  }

  reset(): void {
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }
}

export interface SwitchDetector {
  process(block: Float32Array, startFrame: number): SwitchFlipEvent | null;
  setSensitivity(sensitivity: SwitchSensitivity): void;
  reset(): void;
}

/**
 * Create a streaming pickup-switch impulse detector for a given sample rate.
 * Evaluates in ~2 ms sub-blocks (~96 samples at 48 kHz) so detection latency stays under 4 ms.
 */
export function createSwitchDetector(
  sampleRate: number,
  sensitivity: SwitchSensitivity = "balanced",
): SwitchDetector {
  const sr = Math.max(16000, sampleRate);
  const fc12 = Math.min(12000, sr * 0.34);
  const fc15 = Math.min(15000, sr * 0.42);
  const hp12a = new BiquadHP(sr, fc12);
  const hp12b = new BiquadHP(sr, fc12);
  const hp15a = new BiquadHP(sr, fc15);
  const hp15b = new BiquadHP(sr, fc15);
  const rmsAlpha = 1 - Math.exp(-1 / (sr * 0.015));
  const subBlock = Math.max(32, Math.round(sr * 0.002));

  let thresholds = SWITCH_THRESHOLDS[sensitivity];
  let rmsSq = 1e-10;
  let lastFireFrame = -sr * 10;

  return {
    setSensitivity(next: SwitchSensitivity) {
      thresholds = SWITCH_THRESHOLDS[next];
    },
    reset() {
      hp12a.reset();
      hp12b.reset();
      hp15a.reset();
      hp15b.reset();
      rmsSq = 1e-10;
      lastFireFrame = -sr * 10;
    },
    process(block: Float32Array, startFrame: number): SwitchFlipEvent | null {
      // Sample rate below 32 kHz cannot reliably observe >15 kHz contact impulses.
      if (sr < 32000 || block.length === 0) return null;
      const refractoryFrames = Math.round((thresholds.refractoryMs / 1000) * sr);
      let fired: SwitchFlipEvent | null = null;

      for (let off = 0; off < block.length; off += subBlock) {
        const end = Math.min(block.length, off + subBlock);
        let p12 = 0;
        let p15 = 0;
        let peakIdx = off;
        for (let i = off; i < end; i++) {
          const xi = block[i];
          rmsSq += rmsAlpha * (xi * xi - rmsSq);
          const y12 = hp12b.step(hp12a.step(xi));
          const y15 = hp15b.step(hp15a.step(xi));
          const a12 = Math.abs(y12);
          if (a12 > p12) p12 = a12;
          const a15 = Math.abs(y15);
          if (a15 > p15) {
            p15 = a15;
            peakIdx = i;
          }
        }
        const rms = Math.sqrt(Math.max(rmsSq, 1e-12));
        const hp15Db = 20 * Math.log10(Math.max(p15, 1e-9));
        const ratio15To12 = p15 / Math.max(p12, 1e-9);
        const hp15ToRmsDb = 20 * Math.log10(Math.max(p15, 1e-9) / Math.max(rms, 1e-9));
        const eventFrame = startFrame + peakIdx;

        if (
          hp15Db > thresholds.minHp15Db &&
          ratio15To12 > thresholds.minRatio15To12 &&
          hp15ToRmsDb > thresholds.minHp15ToRmsDb &&
          eventFrame - lastFireFrame >= refractoryFrames
        ) {
          lastFireFrame = eventFrame;
          if (!fired) {
            fired = { frame: eventFrame, hp15Db, ratio15To12, hp15ToRmsDb };
          }
        }
      }
      return fired;
    },
  };
}

/**
 * Smoothly erase electrical pickup-switch impulses from a captured guitar buffer.
 * Bridges a short (~10 ms) window around each recorded switch sample using a cosine-blended
 * linear interpolation so ringing chords remain seamless while the click disappears.
 */
export function declickSwitchFrames(
  samples: Float32Array,
  sampleRate: number,
  localClickSamples: readonly number[],
  halfWindowMs = 6,
): Float32Array {
  if (localClickSamples.length === 0 || samples.length === 0) return samples;
  const out = new Float32Array(samples);
  const half = Math.max(8, Math.round((halfWindowMs / 1000) * sampleRate));
  const fade = Math.max(4, Math.round(half * 0.45));

  for (const centerRaw of localClickSamples) {
    const center = Math.round(centerRaw);
    if (center + half < 0 || center - half >= out.length) continue;
    const left = Math.max(0, center - half);
    const right = Math.min(out.length - 1, center + half);
    const span = right - left;
    if (span < 2) continue;

    const vL = out[left];
    const vR = out[right];
    for (let i = left; i <= right; i++) {
      const t = (i - left) / span;
      const interp = vL + (vR - vL) * t;
      // Full replacement in the core click region, cosine feather at edges.
      let blend = 1;
      const distEdge = Math.min(i - left, right - i);
      if (distEdge < fade) {
        blend = 0.5 - 0.5 * Math.cos((Math.PI * distEdge) / fade);
      }
      out[i] = out[i] * (1 - blend) + interp * blend;
    }
  }
  return out;
}
