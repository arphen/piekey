import type { WhisperKey } from "../audio/whisper";
import type { LiveSpot } from "./liveFretboard";
import type { Scale } from "./harmony";

// Tasteful variable-ratio behavioral reinforcement for Free Play.
//
// Operant conditioning research shows intermittent (variable-ratio) rewards create stronger
// focus, retention, and intrinsic pull than predictable cues on every note — and avoid audio
// fatigue. Nothing here punishes mistakes; rewards are quiet, musical, and anchor the exact
// finger-fret-pitch-name loop right as the player finishes a phrase or locks into the pocket.

export type RewardKind = "whisper-note" | "whisper-milestone" | "harmonic-bloom" | "record-bloom";

export interface MicroReward {
  id: number;
  kind: RewardKind;
  at: number; // performance.now()
  label: string; // ghostly floating word (e.g. "F♯ · 5th", "locked in", "new best")
  whisperKey?: WhisperKey;
  whisperFollow?: WhisperKey; // optional soft degree follow-up ("the fifth")
  spot?: { string: number; fret: number }; // fret to halo-glow when a landing note is whispered
  tonicPc?: number; // for musically pitched harmonic shimmer
  poolBloom?: number; // intensity 0.3..1 for Living Pool bloom
}

export interface RewardState {
  seq: number;
  lastWhisperAt: number;
  lastBloomAt: number;
  phrasesSinceWhisper: number;
  phraseNotes: number;
  lastLandingMidi: number | null;
  lastNoteAt: number;
  phraseEnded: boolean;
  lastMilestoneBars: number;
  seenFrets: Set<string>;
  seed: number;
}

const PHRASE_MIN_NOTES = 4;
const PHRASE_BREATH_MS = 620; // pause after a phrase where the landing note rings in the mind
const WHISPER_COOLDOWN_MS = 6500;
const BLOOM_COOLDOWN_MS = 9000;
const MILESTONE_BARS = [4, 8, 12, 16, 24, 32, 48, 64];

/** Deterministic pseudo-random float in [0, 1) so tests stay reproducible while live play feels organic. */
function nextRand(state: RewardState): number {
  state.seed = (state.seed + 0x6d2b79f5) | 0;
  let t = Math.imul(state.seed ^ (state.seed >>> 15), 1 | state.seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Map a spelled note name like "F♯", "B♭", "C" to a Kokoro whisper clip key. */
export function noteToWhisperKey(name: string): WhisperKey | null {
  const clean = name.trim().replace("♯", "#").replace("♭", "b").replace(/\d+$/, "");
  switch (clean) {
    case "C": return "C";
    case "C#": return "Cs";
    case "Db": return "Db";
    case "D": return "D";
    case "D#": return "Ds";
    case "Eb": return "Eb";
    case "E": return "E";
    case "F": return "F";
    case "F#": return "Fs";
    case "Gb": return "Gb";
    case "G": return "G";
    case "G#": return "Gs";
    case "Ab": return "Ab";
    case "A": return "A";
    case "A#": return "As";
    case "Bb": return "Bb";
    case "B": return "B";
    default: return null;
  }
}

function degreeToWhisperKey(degree: string): WhisperKey | undefined {
  if (degree === "1") return "root";
  if (degree === "3" || degree === "♭3") return "third";
  if (degree === "5") return "fifth";
  if (degree === "7" || degree === "♭7") return "seventh";
  return undefined;
}

export function createRewardState(seed = 0x51e7a1): RewardState {
  return {
    seq: 0,
    lastWhisperAt: -Infinity,
    lastBloomAt: -Infinity,
    phrasesSinceWhisper: 0,
    phraseNotes: 0,
    lastLandingMidi: null,
    lastNoteAt: -Infinity,
    phraseEnded: true,
    lastMilestoneBars: 0,
    seenFrets: new Set(),
    seed,
  };
}

/** Notify the reward engine that a new note onset was heard. */
export function rewardOnNote(state: RewardState, spot: LiveSpot): void {
  state.phraseNotes++;
  state.lastNoteAt = spot.at;
  state.phraseEnded = false;
  state.seenFrets.add(`${spot.string}:${spot.fret}`);
}

/**
 * Evaluate on a periodic tick whether the player just finished a phrase with a natural breath.
 * Uses variable-ratio probability biased upward for chord-tone resolutions, newly reached frets,
 * and longer phrases — so the whispered note lands when the brain is most receptive.
 */
export function checkPhraseWhisper(
  state: RewardState,
  now: number,
  activeSpot: LiveSpot | null,
  scale: Scale | null,
  whispersEnabled: boolean,
): MicroReward | null {
  if (!whispersEnabled || !activeSpot || state.phraseEnded) return null;
  if (state.phraseNotes < PHRASE_MIN_NOTES) return null;
  if (now - state.lastNoteAt < PHRASE_BREATH_MS) return null;

  // Phrase breath arrived
  state.phraseEnded = true;
  const phraseLen = state.phraseNotes;
  state.phraseNotes = 0;

  if (now - state.lastWhisperAt < WHISPER_COOLDOWN_MS) {
    state.phrasesSinceWhisper++;
    return null;
  }

  const key = noteToWhisperKey(activeSpot.name);
  if (!key) return null;

  // Variable-ratio probability: base ~32%, rises with phrases waited, resolution tones, and fresh landings
  let prob = 0.32 + Math.min(0.42, state.phrasesSinceWhisper * 0.16);
  if (activeSpot.isChordTone) prob += 0.14;
  if (phraseLen >= 8) prob += 0.1;
  if (activeSpot.midi === state.lastLandingMidi) prob *= 0.45; // avoid repeating the same note twice in a row
  prob = Math.min(0.88, prob);

  if (nextRand(state) > prob) {
    state.phrasesSinceWhisper++;
    return null;
  }

  state.lastWhisperAt = now;
  state.phrasesSinceWhisper = 0;
  state.lastLandingMidi = activeSpot.midi;

  const degWhisper = activeSpot.isChordTone && nextRand(state) < 0.32 ? degreeToWhisperKey(activeSpot.degree) : undefined;
  const degLabel = activeSpot.degree ? ` · ${activeSpot.degree}` : "";

  return {
    id: ++state.seq,
    kind: "whisper-note",
    at: now,
    label: `${activeSpot.name}${degLabel}`,
    whisperKey: key,
    whisperFollow: degWhisper,
    spot: { string: activeSpot.string, fret: activeSpot.fret },
    tonicPc: scale?.root,
    poolBloom: activeSpot.isChordTone ? 0.48 : 0.32,
  };
}

/**
 * Evaluate milestone rewards on a 2-bar timing reading (pocket streaks & personal bests).
 * Returns at most one subtle, musically pitched reward.
 */
export function checkPocketReward(
  state: RewardState,
  args: {
    now: number;
    bars: number;
    locked: boolean;
    beaten: boolean;
    scale: Scale | null;
    whispersEnabled: boolean;
  },
): MicroReward | null {
  const { now, bars, locked, beaten, scale, whispersEnabled } = args;
  if (!locked) {
    if (bars === 0) state.lastMilestoneBars = 0;
    return null;
  }

  // Personal best tempo — rare, resonant reward
  if (beaten && now - state.lastBloomAt > 2500) {
    state.lastBloomAt = now;
    if (whispersEnabled) state.lastWhisperAt = now;
    return {
      id: ++state.seq,
      kind: "record-bloom",
      at: now,
      label: "new personal best",
      whisperKey: whispersEnabled ? "best" : undefined,
      tonicPc: scale?.root,
      poolBloom: 0.92,
    };
  }

  // Pocket streak milestones (4, 8, 12, 16, 24... bars)
  const hit = MILESTONE_BARS.find((m) => bars >= m && m > state.lastMilestoneBars);
  if (!hit || now - state.lastBloomAt < BLOOM_COOLDOWN_MS) return null;
  state.lastMilestoneBars = hit;
  state.lastBloomAt = now;

  // Intermittent soft whisper on bigger milestones (8+ bars, ~45% chance)
  const roll = nextRand(state);
  const whisperMilestones: WhisperKey[] = ["locked", "clean", "smooth"];
  const shouldWhisper = whispersEnabled && hit >= 8 && now - state.lastWhisperAt >= WHISPER_COOLDOWN_MS && roll < 0.55;
  const chosenWhisper = shouldWhisper ? whisperMilestones[Math.floor(nextRand(state) * whisperMilestones.length)] : undefined;
  if (chosenWhisper) state.lastWhisperAt = now;

  return {
    id: ++state.seq,
    kind: chosenWhisper ? "whisper-milestone" : "harmonic-bloom",
    at: now,
    label: chosenWhisper === "locked" ? `${hit} bars · locked in` : chosenWhisper === "clean" ? `${hit} bars · clean` : `${hit} bars in the pocket`,
    whisperKey: chosenWhisper,
    tonicPc: scale?.root,
    poolBloom: Math.min(0.85, 0.4 + hit * 0.02),
  };
}
