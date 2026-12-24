import type { Target } from "../tunes/order";
import type { VocalPhrase } from "./phrases";
import type { VocalSample } from "./vocalPitch";

export type SingTolerance = "relaxed" | "standard" | "strict";
export type HitTier = "perfect" | "great" | "good" | "miss";
export type PhraseVerdict = "perfect" | "great" | "good" | "miss";
export type SingRank = "S" | "A" | "B" | "C" | "D";

export interface ToleranceBounds {
  label: string;
  perfectCents: number;
  greatCents: number;
  goodCents: number;
}

export const TOLERANCE_PRESETS: Record<SingTolerance, ToleranceBounds> = {
  relaxed: { label: "Relaxed", perfectCents: 32, greatCents: 55, goodCents: 95 },
  standard: { label: "Standard", perfectCents: 24, greatCents: 44, goodCents: 75 },
  strict: { label: "Strict", perfectCents: 15, greatCents: 28, goodCents: 48 },
};

/** A stretch of a note that was sung on pitch, in beats from the note's start. */
export interface SungSpan {
  from: number;
  to: number;
  tier: Exclude<HitTier, "miss">;
}

export interface NoteProgress {
  accuracy: number; // 0..1 weighted accuracy over the judged part of the note
  quality: HitTier | "idle";
  spans: SungSpan[]; // where in the note the pitch was right, for painting the bar
  judged: number; // beats judged so far; attacks, breaths and consonants are left out
  weighted: number;
  perfect: number;
  earned: number; // beats' worth of points so far, never more than the note is long
}

export interface PhraseScore {
  phraseIndex: number;
  accuracy: number;
  verdict: PhraseVerdict;
  points: number;
  multiplier: number;
  finished: boolean;
}

export interface WeakPhraseReport {
  phraseIndex: number;
  text: string;
  barStart: number;
  barEnd: number;
  startBeat: number;
  endBeat: number;
  accuracyPct: number;
}

export interface SingSummary {
  score: number;
  rank: SingRank;
  accuracyPct: number;
  perfectPct: number;
  maxStreak: number;
  avgCents: number | null;
  stabilityCents: number | null;
  completedPhrases: number;
  totalPhrases: number;
  weakestPhrases: WeakPhraseReport[];
  heard: boolean; // a voice was heard at all
}

export interface FrameEval {
  activeTargetIndex: number | null;
  targetMidi: number | null;
  centsError: number | null;
  tier: HitTier | "free";
  phraseEvent: PhraseScore | null;
}

const MAX_NOTE_POINTS = 8000;
const MAX_PHRASE_POINTS = 2000;
/** A voice slides into a note. Misses this early in it are ignored; hits still count. */
const ATTACK_GRACE_S = 0.12;
/** And lets go of it a little early, to breathe or to reach the next one. */
const RELEASE_GRACE_S = 0.07;
/** Consonants close the voice for a moment: only a longer silence is a missed note. */
const CONSONANT_S = 0.15;
/** A note this short can pass between two looks at the voice; a longer one that was never judged was not sung. */
const UNJUDGED_S = 0.2;
/** Vibrato swings around the note at 5–7 Hz, so its centre over about one swing is judged, not its edges. */
const VIBRATO_WINDOW_S = 0.2;
const VIBRATO_MAX_CENTS = 150;

/** Signed pitch error in cents (sung - target). In octave-free mode, folds to the nearest octave (-600..+600c). */
export function pitchErrorCents(sungMidiFloat: number, targetMidi: number, octaveFree: boolean): number {
  let diffSemitones = sungMidiFloat - targetMidi;
  if (octaveFree) {
    diffSemitones = ((((diffSemitones + 6) % 12) + 12) % 12) - 6;
  }
  return diffSemitones * 100;
}

export function classifyCents(absCents: number, tolerance: SingTolerance): HitTier {
  const b = TOLERANCE_PRESETS[tolerance];
  if (absCents <= b.perfectCents) return "perfect";
  if (absCents <= b.greatCents) return "great";
  if (absCents <= b.goodCents) return "good";
  return "miss";
}

export function rankForScore(score: number): SingRank {
  if (score >= 9000) return "S";
  if (score >= 7800) return "A";
  if (score >= 6500) return "B";
  if (score >= 5000) return "C";
  return "D";
}

function tierWeight(tier: HitTier): number {
  if (tier === "perfect") return 1.0;
  if (tier === "great") return 0.84;
  if (tier === "good") return 0.56;
  return 0;
}

export function verdictForAccuracy(acc: number): PhraseVerdict {
  if (acc >= 0.88) return "perfect";
  if (acc >= 0.72) return "great";
  if (acc >= 0.52) return "good";
  return "miss";
}

const multiplierFor = (streak: number) => Math.min(4, 1 + Math.floor(streak / 2));
const streakBonus = (multiplier: number) => 0.75 + 0.25 * (multiplier / 4);
const noteBeats = (t: Target) => Math.max(0.08, t.dur);

/**
 * SingStar-style continuous pitch scorer.
 * Tracks the sung stretches of each note, phrase verdicts, streak multiplier (x1..x4), a score out of
 * 10,000 for the stretch being sung (the whole song or a loop), and intonation diagnostics.
 */
export class VocalScorer {
  readonly targets: readonly Target[];
  readonly phrases: readonly VocalPhrase[];
  tolerance: SingTolerance;
  octaveFree: boolean;
  /** Seconds per beat right now: grace times are the singer's, not the tempo's. */
  secondsPerBeat = 0.5;

  noteStates: NoteProgress[] = [];
  phraseScores = new Map<number, PhraseScore>();
  score = 0;
  streak = 0;
  maxStreak = 0;
  multiplier = 1;

  private from = 0;
  private to = Infinity;
  private phraseQueue: number[] = []; // phrases of this range still to be judged
  private phraseCount = 0;
  private totalBeats = 0.01;
  private maxBonus = 1;
  private settledBeats = 0; // earned in finished phrases
  private phrasePoints = 0;
  private reached = 0; // the furthest beat heard
  private silent = 0; // beats without a voice, running
  private heard = false;
  private recent: { index: number; beat: number; err: number }[] = [];
  private cents = { n: 0, sum: 0, squares: 0 };

  constructor(
    targets: readonly Target[],
    phrases: readonly VocalPhrase[],
    tolerance: SingTolerance = "standard",
    octaveFree = false,
  ) {
    this.targets = targets;
    this.phrases = phrases;
    this.tolerance = tolerance;
    this.octaveFree = octaveFree;
    this.reset();
  }

  /** Start over on a stretch of the song. Notes outside it neither count nor cost anything. */
  reset(from = 0, to = Infinity): void {
    this.from = from;
    this.to = to;
    this.noteStates = this.targets.map(emptyNoteProgress);
    this.phraseScores = new Map();
    this.score = 0;
    this.streak = 0;
    this.maxStreak = 0;
    this.multiplier = 1;
    this.settledBeats = 0;
    this.phrasePoints = 0;
    this.reached = from;
    this.silent = 0;
    this.heard = false;
    this.recent = [];
    this.cents = { n: 0, sum: 0, squares: 0 };
    this.phraseQueue = this.phrases.filter((p) => p.noteIndices.some((i) => this.inRange(i))).map((p) => p.index);
    this.phraseCount = this.phraseQueue.length;
    this.totalBeats = Math.max(0.01, this.targets.reduce((sum, t, i) => sum + (this.inRange(i) ? noteBeats(t) : 0), 0));
    this.maxBonus = 0;
    for (let k = 1; k <= this.phraseCount; k++) this.maxBonus += streakBonus(multiplierFor(k));
    if (!this.maxBonus) this.maxBonus = 1;
  }

  private inRange(i: number): boolean {
    const t = this.targets[i];
    return t.t >= this.from - 1e-6 && t.t < this.to - 1e-6;
  }

  /** Find the target index covering `beat`, or null if in a rest. */
  findTargetAt(beat: number): number | null {
    let lo = 0;
    let hi = this.targets.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = this.targets[mid];
      if (beat < t.t) hi = mid - 1;
      else if (beat >= t.t + t.dur) lo = mid + 1;
      else return mid;
    }
    return null;
  }

  /** The error to judge: the centre of a vibrato rather than its edge, when that is kinder. */
  private judgedCents(index: number, beat: number, err: number): number {
    const window = VIBRATO_WINDOW_S / this.secondsPerBeat;
    this.recent = this.recent.filter((r) => r.index === index && beat - r.beat <= window);
    this.recent.push({ index, beat, err });
    if (this.recent.length < 4 || this.recent.some((r) => Math.abs(r.err) > VIBRATO_MAX_CENTS)) return err;
    const centre = this.recent.reduce((sum, r) => sum + r.err, 0) / this.recent.length;
    return Math.abs(centre) < Math.abs(err) ? centre : err;
  }

  /** Evaluate one real-time frame at musical position `beat` with elapsed beat delta `dtBeats`. */
  step(beat: number, dtBeats: number, sample: VocalSample): FrameEval {
    this.reached = Math.max(this.reached, beat);
    const found = this.findTargetAt(beat);
    const idx = found !== null && this.inRange(found) ? found : null;
    const voiced = sample.voiced && sample.midiFloat !== null;
    this.silent = voiced ? 0 : this.silent + dtBeats;
    let targetMidi: number | null = null;
    let centsError: number | null = null;
    let tier: HitTier | "free" = "free";

    if (idx !== null) {
      const target = this.targets[idx];
      const state = this.noteStates[idx];
      const spb = this.secondsPerBeat;
      targetMidi = target.midi;
      const into = beat - target.t;
      const attack = Math.min(ATTACK_GRACE_S / spb, target.dur * 0.35);
      const release = Math.min(RELEASE_GRACE_S / spb, target.dur * 0.2);
      const inGrace = into < attack || target.dur - into < release;

      if (voiced) {
        this.heard = true;
        centsError = pitchErrorCents(sample.midiFloat!, target.midi, this.octaveFree);
        tier = classifyCents(Math.abs(this.judgedCents(idx, beat, centsError)), this.tolerance);
        if (tier !== "miss" || !inGrace) this.credit(state, target, tier, into, dtBeats, release);
        // The bias is about held notes: slides in and out, and stray sounds far off, say nothing.
        if (!inGrace && Math.abs(centsError) <= 250) {
          this.cents.n += 1;
          this.cents.sum += centsError;
          this.cents.squares += centsError * centsError;
        }
      } else if (!inGrace && this.silent * spb > CONSONANT_S) {
        tier = "miss";
        this.credit(state, target, "miss", into, dtBeats, release);
      }
    }

    let phraseEvent: PhraseScore | null = null;
    while (this.phraseQueue.length && beat >= this.phrases[this.phraseQueue[0]].endBeat + 0.08) {
      phraseEvent = this.finalizePhrase(this.phraseQueue.shift()!);
    }
    this.tally();
    return { activeTargetIndex: idx, targetMidi, centsError, tier, phraseEvent };
  }

  private credit(state: NoteProgress, target: Target, tier: HitTier, into: number, dt: number, release: number): void {
    if (dt <= 0) return;
    const w = tierWeight(tier);
    const dur = noteBeats(target);
    state.judged += dt;
    state.weighted += w * dt;
    if (tier === "perfect") state.perfect += dt;
    state.accuracy = state.weighted / state.judged;
    // The score only climbs: what the note is worth so far, for as much of it as has gone by.
    state.earned = Math.max(state.earned, dur * state.accuracy * Math.min(1, into / Math.max(0.01, target.dur - release)));
    state.quality = state.accuracy >= 0.85 ? "perfect" : state.accuracy >= 0.68 ? "great" : state.accuracy >= 0.45 ? "good" : "miss";
    if (tier === "miss") return;
    const from = Math.max(0, into - dt);
    const last = state.spans[state.spans.length - 1];
    if (last && last.tier === tier && from - last.to < 0.02) last.to = into;
    else state.spans.push({ from, to: into, tier });
  }

  private tally(): void {
    let live = 0;
    if (this.phraseQueue.length) for (const i of this.phrases[this.phraseQueue[0]].noteIndices) live += this.noteStates[i].earned;
    const notes = Math.min(1, (this.settledBeats + live) / this.totalBeats);
    this.score = Math.min(10000, Math.round(notes * MAX_NOTE_POINTS + this.phrasePoints));
  }

  /** Judge what is left, up to `endBeat` (the song finished, or the loop came round). */
  finish(endBeat = Infinity): SingSummary {
    while (this.phraseQueue.length && this.phrases[this.phraseQueue[0]].startBeat < endBeat) this.finalizePhrase(this.phraseQueue.shift()!);
    this.tally();
    return this.summary();
  }

  private finalizePhrase(phraseIndex: number): PhraseScore {
    const phrase = this.phrases[phraseIndex];
    let weighted = 0;
    let judged = 0;
    let beats = 0;
    let live = 0;
    for (const i of phrase.noteIndices) {
      if (!this.inRange(i)) continue;
      const dur = noteBeats(this.targets[i]);
      const st = this.noteStates[i];
      beats += dur;
      live += st.earned;
      // Gone by too quickly to be judged at all: the rest of the phrase speaks for it.
      if (st.judged <= 0 && dur * this.secondsPerBeat <= UNJUDGED_S && this.targets[i].t + dur <= this.reached + 1e-6) continue;
      judged += dur;
      weighted += dur * st.accuracy;
    }
    const accuracy = judged > 0 ? weighted / judged : 0;
    this.settledBeats += Math.max(live, accuracy * beats);
    const verdict = verdictForAccuracy(accuracy);

    if (verdict === "perfect" || verdict === "great") {
      this.streak += 1;
      if (this.streak > this.maxStreak) this.maxStreak = this.streak;
    } else if (verdict === "miss") {
      this.streak = 0;
    }
    this.multiplier = multiplierFor(this.streak);

    const verdictMult = verdict === "perfect" ? 1 : verdict === "great" ? 0.8 : verdict === "good" ? 0.45 : 0;
    const points = (MAX_PHRASE_POINTS * verdictMult * streakBonus(this.multiplier)) / this.maxBonus;
    this.phrasePoints = Math.min(MAX_PHRASE_POINTS, this.phrasePoints + points);

    const record: PhraseScore = {
      phraseIndex,
      accuracy,
      verdict,
      points: Math.round(points),
      multiplier: this.multiplier,
      finished: true,
    };
    this.phraseScores.set(phraseIndex, record);
    return record;
  }

  /** Share of the judged singing that was on pitch so far, 0..100. */
  accuracyPct(): number {
    let judged = 0;
    let weighted = 0;
    for (const st of this.noteStates) {
      judged += st.judged;
      weighted += st.weighted;
    }
    return judged > 0 ? Math.round((weighted / judged) * 100) : 0;
  }

  summary(): SingSummary {
    let judged = 0;
    let perfect = 0;
    for (const st of this.noteStates) {
      judged += st.judged;
      perfect += st.perfect;
    }
    const { n, sum, squares } = this.cents;
    const mean = n ? sum / n : 0;

    const weakestPhrases: WeakPhraseReport[] = [...this.phraseScores.values()]
      .filter((ps) => ps.accuracy < 0.85)
      .sort((a, b) => a.accuracy - b.accuracy)
      .slice(0, 3)
      .map((ps) => {
        const p = this.phrases[ps.phraseIndex];
        return {
          phraseIndex: ps.phraseIndex,
          text: p.text || `Bars ${p.barStart}–${p.barEnd}`,
          barStart: p.barStart,
          barEnd: p.barEnd,
          startBeat: p.startBeat,
          endBeat: p.endBeat,
          accuracyPct: Math.round(ps.accuracy * 100),
        };
      });

    return {
      score: this.score,
      rank: rankForScore(this.score),
      accuracyPct: this.accuracyPct(),
      perfectPct: judged > 0 ? Math.round((perfect / judged) * 100) : 0,
      maxStreak: this.maxStreak,
      avgCents: n >= 4 ? Math.round(mean) : null,
      stabilityCents: n >= 4 ? Math.round(Math.sqrt(Math.max(0, squares / n - mean * mean))) : null,
      completedPhrases: this.phraseScores.size,
      totalPhrases: this.phraseCount,
      weakestPhrases,
      heard: this.heard,
    };
  }
}

function emptyNoteProgress(): NoteProgress {
  return { accuracy: 0, quality: "idle", spans: [], judged: 0, weighted: 0, perfect: 0, earned: 0 };
}
