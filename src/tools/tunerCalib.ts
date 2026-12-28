// Feeds guitar calibration directly from the chromatic tuner: as the player tunes each open string
// into concert pitch (E2 A2 D3 G3 B3 E4), its ring frames and harmonic timbre are captured so
// Practice / Coach already know the guitar without asking to pluck all six strings a second time.

import { fitProfile, loadProfile, saveProfile, soundsLike, type Profile, type StringTake } from "../listen/calibration";
import { createStretch, extractHarmonicSignature, type HarmonicSignature } from "../listen/stringDetect";
import { analysePitch, choosePitch, DEFAULT_TUNING } from "../pitchDetection";

export const OPEN_STRING_MIDIS = [40, 45, 50, 55, 59, 64] as const;
const OPEN_HZ = OPEN_STRING_MIDIS.map((m) => 440 * 2 ** ((m - 69) / 12));

const IN_TUNE_CENTS = 12;
const HOLD_MS = 360;
const MIN_FRAMES = 8;
const MAX_GLITCH_FRAMES = 3;
const MAX_GAP_MS = 120;
const MIN_SIGNAL_RMS = 0.005;
const TIMBRE_FROM_MS = 70;
const TIMBRE_UNTIL_MS = 560;
const TIMBRE_MAX_SAMPLES = 8;

export interface TunerCalibFrame {
  buf: Float32Array;
  sampleRate: number;
  now: number;
  rms: number;
}

export interface TunerCalibSnapshot {
  learned: boolean[];
  count: number;
  calibrated: boolean;
}

interface ActiveCapture {
  index: number;
  startedAt: number;
  lastGoodAt: number;
  glitches: number;
  frames: ReturnType<typeof analysePitch>[];
  timbre: HarmonicSignature[];
  lastTimbreAt: number;
}

function nearestInTuneString(frequency: number): number {
  let best = -1;
  let bestAbs = Infinity;
  for (let i = 0; i < OPEN_HZ.length; i++) {
    const abs = Math.abs(1200 * Math.log2(frequency / OPEN_HZ[i]));
    if (abs < bestAbs) {
      bestAbs = abs;
      best = i;
    }
  }
  return bestAbs <= IN_TUNE_CENTS ? best : -1;
}

/**
 * Pure per-session collector that watches tuner frames, captures each in-tune open string,
 * and commits a full `Profile` via `saveProfile()` once all 6 strings have been tuned cleanly.
 */
export class TunerCalibrationCollector {
  private readonly quiet: number[] = [];
  private readonly takes: (StringTake | null)[] = OPEN_STRING_MIDIS.map(() => null);
  private readonly stretch = createStretch();
  private active: ActiveCapture | null = null;
  private savedProfile: Profile | null = null;
  private alreadyCalibrated = Boolean(loadProfile());

  getSnapshot(): TunerCalibSnapshot {
    const learned = this.takes.map((t) => t !== null);
    const count = learned.filter(Boolean).length;
    return { learned, count, calibrated: this.savedProfile !== null || this.alreadyCalibrated };
  }

  private bumpGlitch(now: number): void {
    if (!this.active) return;
    this.active.glitches += 1;
    if (this.active.glitches > MAX_GLITCH_FRAMES || now - this.active.lastGoodAt > MAX_GAP_MS) {
      this.active = null;
    }
  }

  /** Push one audio frame. Returns a new snapshot only when learned/calibrated state changes. */
  push(frame: TunerCalibFrame): TunerCalibSnapshot | null {
    this.stretch.push(frame.buf);
    if (frame.rms < MIN_SIGNAL_RMS) {
      this.quiet.push(frame.rms);
      if (this.quiet.length > 64) this.quiet.shift();
      this.active = null;
      return null;
    }

    const pa = analysePitch(frame.buf, frame.sampleRate);
    const picked = choosePitch(pa, DEFAULT_TUNING);
    if (picked.frequency === null || picked.clarity < 0.78) {
      this.bumpGlitch(frame.now);
      return null;
    }

    const idx = nearestInTuneString(picked.frequency);
    if (idx < 0) {
      this.bumpGlitch(frame.now);
      return null;
    }

    if (!this.active || this.active.index !== idx || frame.now - this.active.startedAt > 1800) {
      this.active = {
        index: idx,
        startedAt: frame.now,
        lastGoodAt: frame.now,
        glitches: 0,
        frames: [],
        timbre: [],
        lastTimbreAt: 0,
      };
    }

    const cur = this.active;
    cur.lastGoodAt = frame.now;
    cur.glitches = 0;
    cur.frames.push(pa);
    const elapsed = frame.now - cur.startedAt;
    if (
      elapsed >= TIMBRE_FROM_MS &&
      elapsed <= TIMBRE_UNTIL_MS &&
      cur.timbre.length < TIMBRE_MAX_SAMPLES &&
      frame.now - cur.lastTimbreAt >= 45
    ) {
      const rung = this.stretch.newestWhole((elapsed / 1000) * frame.sampleRate);
      const sig = extractHarmonicSignature(
        rung.length > frame.buf.length ? rung : frame.buf,
        frame.sampleRate,
        picked.frequency,
      );
      if (sig.beta !== null || sig.hiLoDb !== null) {
        cur.timbre.push(sig);
        cur.lastTimbreAt = frame.now;
      }
    }

    if (elapsed < HOLD_MS || cur.frames.length < MIN_FRAMES) return null;

    const take: StringTake = {
      midi: OPEN_STRING_MIDIS[idx],
      frames: [...cur.frames],
      timbre: [...cur.timbre],
    };
    if (!soundsLike(take)) return null;

    const wasLearned = this.takes[idx] !== null;
    this.takes[idx] = take;
    // Start a fresh window if the string keeps ringing so we don't re-save on every frame.
    this.active = null;

    let justSaved = false;
    if (this.takes.every((t): t is StringTake => t !== null)) {
      const sortedQuiet = [...this.quiet].sort((a, b) => a - b);
      const noise = sortedQuiet.length ? sortedQuiet[sortedQuiet.length >> 2] : 0.002;
      const profile = fitProfile(noise, this.takes, new Date().toISOString());
      saveProfile(profile);
      this.savedProfile = profile;
      this.alreadyCalibrated = true;
      justSaved = true;
    }

    return !wasLearned || justSaved ? this.getSnapshot() : null;
  }
}
