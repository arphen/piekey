// Where the loop is in time. All of it is arithmetic on the audio clock: no sound here, and the caller says what
// time it is.

export interface LoopShape {
  bpm: number;
  beatsPerBar: number;
  totalBeats: number;
  loopSamples: number;
}

/** A moment on the audio clock, in seconds and in samples. */
export interface Moment { timeS: number; frame: number }

export interface LoopPosition {
  playing: boolean;
  countingIn: boolean;
  countInBeat: number; // 0..beatsPerBar-1 during count-in
  countInBeats: number;
  cycle: number; // 0, 1, 2...
  phase: number; // 0..1 within loop
  beatInLoop: number; // 0..totalBeats-1
  beatInBar: number; // 0..beatsPerBar-1
  barIndex: number; // 0..bars-1
  heardTimeS: number;
}

const AT_REST: Omit<LoopPosition, "countInBeats"> = { playing: false, countingIn: false, countInBeat: 0, cycle: 0, phase: 0, beatInLoop: 0, beatInBar: 0, barIndex: 0, heardTimeS: 0 };

/** Drum steps are eighths. */
const STEPS_PER_BEAT = 2;

export class LoopClock {
  playing = false;
  /** Only drums, nothing recorded yet. */
  jamOnly = false;
  bpm = 96;
  beatsPerBar = 4;
  totalBeats = 16;
  loopSamples = 0;
  loopS = 0;
  /** Beat 1 of cycle 0. */
  cycleStartS = 0;
  countInStartS = 0;
  countInBeats = 0;
  /** The count runs on top of drums that were already rolling, instead of replacing them. */
  countOverGroove = false;
  /** The take under way ends here; the bar before it is counted. */
  countOutEndS: number | null = null;

  get beatS(): number { return 60 / this.bpm; }
  get barS(): number { return this.beatS * this.beatsPerBar; }

  /**
   * Tempo of the loop as recorded. Displayed tempos are whole numbers; drums run from this one, or they
   * would creep away from a loop whose real tempo lies between two of them.
   */
  shape(loop: LoopShape, sampleRate: number): void {
    this.beatsPerBar = loop.beatsPerBar;
    this.totalBeats = loop.totalBeats;
    this.loopSamples = Math.max(1, Math.round(loop.loopSamples));
    this.loopS = this.loopSamples / sampleRate;
    const exact = (loop.totalBeats * 60 * sampleRate) / this.loopSamples;
    // Only a rounding apart: anything further off is not the same loop
    this.bpm = Math.abs(exact - loop.bpm) < 1 ? exact : loop.bpm;
  }

  /** One bar of drums as the whole loop. */
  private shapeJam(bpm: number, beatsPerBar: number, sampleRate: number): void {
    this.bpm = bpm;
    this.beatsPerBar = beatsPerBar;
    this.totalBeats = beatsPerBar;
    this.loopSamples = Math.max(1, Math.round(this.barS * sampleRate));
    this.loopS = this.loopSamples / sampleRate;
  }

  private noCount(): void {
    this.countInBeats = 0;
    this.countOverGroove = false;
  }

  /** Start from the top, after a count if there is one: at `anchorS`, or as soon as it can sound. */
  start(loop: LoopShape, countInBeats: number, nowS: number, sampleRate: number, anchorS?: number): void {
    this.shape(loop, sampleRate);
    this.countInBeats = countInBeats;
    this.countOverGroove = false;
    this.cycleStartS = onSample(anchorS ?? nowS + 0.08 + countInBeats * this.beatS, sampleRate);
    this.countInStartS = this.cycleStartS - countInBeats * this.beatS;
    this.playing = true;
    this.jamOnly = false;
  }

  /** Drums alone, to play along to before anything is recorded. */
  startJam(bpm: number, beatsPerBar: number, nowS: number, sampleRate: number): void {
    this.shapeJam(bpm, beatsPerBar, sampleRate);
    this.noCount();
    this.countOutEndS = null;
    this.cycleStartS = this.countInStartS = nowS + 0.06;
    this.playing = true;
    this.jamOnly = true;
  }

  /** Another tempo or meter while the drums play, from the same place in the bar. */
  retempoJam(bpm: number, beatsPerBar: number, nowS: number, sampleRate: number): void {
    const bar = Math.max(0.05, this.barS);
    const share = (Math.max(0, nowS - this.cycleStartS) % bar) / bar;
    this.shapeJam(bpm, beatsPerBar, sampleRate);
    this.cycleStartS = this.countInStartS = nowS - share * this.loopS;
  }

  /**
   * The rolling drums become the count-in and the drums of a loop that starts at `startS`. The answer is by how
   * many drum steps the count of steps moves, so the drums carry on without a hitch.
   */
  countOnto(loop: LoopShape, startS: number, sampleRate: number): number {
    const steps = this.stepsUntil(startS, this.bpm);
    this.shape(loop, sampleRate);
    this.countInBeats = loop.beatsPerBar;
    this.countOverGroove = true;
    this.countOutEndS = null;
    this.cycleStartS = onSample(startS, sampleRate);
    this.countInStartS = startS - (loop.beatsPerBar * 60) / loop.bpm;
    this.playing = true;
    this.jamOnly = false;
    return steps;
  }

  /** The count over rolling drums is called off. The answer is the drum steps to add, or null if it is too late. */
  backToJam(nowS: number, sampleRate: number): number | null {
    if (!this.playing || !this.countOverGroove || nowS >= this.cycleStartS) return null;
    const bars = Math.ceil((this.cycleStartS - nowS) / this.barS);
    this.cycleStartS -= bars * this.beatsPerBar * this.beatS;
    this.countInStartS = this.cycleStartS;
    this.noCount();
    this.shapeJam(this.bpm, this.beatsPerBar, sampleRate);
    this.jamOnly = true;
    return bars * this.beatsPerBar * STEPS_PER_BEAT;
  }

  /** Another loop takes over with its Beat 1 at `startS`. The answer is as for `countOnto`. */
  moveTo(loop: LoopShape, startS: number, sampleRate: number): number {
    const steps = this.stepsUntil(startS, this.bpm);
    this.shape(loop, sampleRate);
    this.noCount();
    this.countOutEndS = null;
    this.cycleStartS = onSample(startS, sampleRate);
    this.countInStartS = startS;
    this.playing = true;
    this.jamOnly = false;
    return steps;
  }

  stop(): void {
    this.playing = false;
    this.jamOnly = false;
    this.countOutEndS = null;
  }

  private stepsUntil(startS: number, bpm: number): number {
    return Math.round((startS - this.cycleStartS) / (60 / bpm / STEPS_PER_BEAT));
  }

  /** When a drum step sounds; before Beat 1 they are negative. */
  stepS(step: number): number {
    return this.cycleStartS + (step * this.beatS) / STEPS_PER_BEAT;
  }

  /** The next bar line that leaves at least this many beats to get ready. */
  nextBar(nowS: number, sampleRate: number, minLeadBeats: number): Moment & { beatsUntil: number } {
    const beats = (nowS - this.cycleStartS) / this.beatS;
    const bar = Math.floor(beats / this.beatsPerBar);
    const left = (bar + 1) * this.beatsPerBar - beats;
    const timeS = this.cycleStartS + (left >= minLeadBeats ? bar + 1 : bar + 2) * this.barS;
    return { timeS, frame: Math.round(timeS * sampleRate), beatsUntil: Math.max(0, (timeS - nowS) / this.beatS) };
  }

  /** The next Beat 1 of the loop. */
  nextCycle(nowS: number, sampleRate: number): Moment & { cycleIndex: number } {
    if (this.loopS <= 0) return { timeS: 0, frame: 0, cycleIndex: 0 };
    const elapsed = nowS - this.cycleStartS;
    const cycleIndex = elapsed < -0.065 ? 0 : Math.floor((elapsed + 0.065) / this.loopS) + 1;
    const timeS = this.cycleStartS + cycleIndex * this.loopS;
    return { timeS, frame: Math.round(timeS * sampleRate), cycleIndex };
  }

  /** Where an open take ends: at the coming bar line, or `extraBars` after it. */
  takeEnd(nowS: number, sampleRate: number, extraBars: number, minLeadBeats: number): Moment & { totalBars: number } {
    const beats = Math.max(0, nowS - this.cycleStartS) / this.beatS;
    const bar = Math.floor(beats / this.beatsPerBar);
    const left = (bar + 1) * this.beatsPerBar - beats;
    const wanted = extraBars <= 0
      ? left >= minLeadBeats ? bar + 1 : bar + 2
      : (left < 0.75 ? bar + 2 : bar + 1) + extraBars;
    const totalBars = Math.max(1, wanted);
    const timeS = this.cycleStartS + totalBars * this.barS;
    return { timeS, frame: Math.round(timeS * sampleRate), totalBars };
  }

  /** What is heard at `heardS`: the time that has left the speakers, not the one being computed. */
  at(heardS: number): LoopPosition {
    if (!this.playing) return { ...AT_REST, countInBeats: this.countInBeats };
    const meter = this.beatsPerBar;
    if (heardS < this.cycleStartS) {
      // Drums still finishing their bar: the count has not begun
      const waiting = this.countOverGroove && heardS < this.countInStartS;
      const since = heardS - this.countInStartS;
      const beat = Math.min(Math.max(0, this.countInBeats - 1), Math.floor(Math.max(0, since) / this.beatS));
      return {
        ...AT_REST,
        playing: true,
        countingIn: true,
        countInBeat: waiting ? -1 : beat,
        countInBeats: this.countInBeats,
        cycle: -1,
        beatInBar: waiting ? ((Math.floor(since / this.beatS) % meter) + meter) % meter : beat % meter,
        heardTimeS: heardS,
      };
    }
    const loopS = Math.max(0.05, this.loopS);
    const elapsed = heardS - this.cycleStartS;
    const cycle = Math.floor(elapsed / loopS);
    const phase = Math.max(0, Math.min(1, (elapsed - cycle * loopS) / loopS));
    const beatInLoop = Math.min(this.totalBeats - 1, Math.floor(phase * this.totalBeats));
    return {
      playing: true,
      countingIn: false,
      countInBeat: 0,
      countInBeats: 0,
      cycle,
      phase,
      beatInLoop,
      beatInBar: beatInLoop % meter,
      barIndex: Math.floor(beatInLoop / meter),
      heardTimeS: heardS,
    };
  }
}

/** Audio starts on whole samples: in between, the browser interpolates every sample and dulls the sound. */
export const onSample = (timeS: number, sampleRate: number): number => Math.round(timeS * sampleRate) / sampleRate;
