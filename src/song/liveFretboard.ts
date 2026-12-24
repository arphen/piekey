import type { FretNote, NoteRole, Position } from "../core/contract";
import { OPEN_MIDI } from "../core/scales";
import { clearlyHeard, type StringEstimate } from "../listen/stringDetect";
import { mod, pitchClassToName } from "../musicTheory";
import { fingerLine, windowAt, type Fingered } from "./fingering";
import { spellIn, type Scale } from "./harmony";
import { cagedShapes, type ShapeLetter } from "./scaleShapes";

// Live guitar fretboard state & intelligent string/position tracking for Free Play.
//
// Because a standard microphone hears pitch rather than which string was plucked, showing the
// *right* string and fret in real time requires modelling how a guitarist's hand actually moves:
//   1. Smooth hand-window tracking (hysteresis so the box stays calm instead of jumping).
//   2. Full-phrase Viterbi fingering (`fingerLine`) blended with immediate continuity from the last
//      2-3 played spots so ascending lines stay on ascending strings, chromatic spiders stay 4 notes
//      per string, and open strings resolve naturally in open position.
//   3. One-tap manual pin (clicking any fret or CAGED shape locks the window there immediately).

export interface LiveSpot {
  midi: number;
  string: number; // 0 = high e .. 5 = low E
  fret: number; // 0..22
  name: string; // spelled in the active key ("F♯", "B♭", etc.)
  degree: string; // "1", "♭3", "5", or "" outside key
  at: number; // performance.now() timestamp
  inKey: boolean;
  isChordTone: boolean; // root, 3rd, 5th, or 7th of active scale
  source?: "acoustic" | "inferred"; // whether acoustic string detection guided placement
  confidence?: number; // 0..1 acoustic string confidence when available
}

export interface LiveBoardState {
  windowP: number; // active 4-fret core start (0..15)
  pinnedP: number | null; // non-null when the player manually pinned a fret/shape
  shape: ShapeLetter | null; // matching CAGED shape if a scale is active
  trail: LiveSpot[]; // newest last, up to TRAIL_MAX
  active: LiveSpot | null; // the latest note
  fretSpan: number; // horizontal fret span over the recent trail
  fretHits: Record<string, number>; // "string:fret" -> hit count this visit (for neck map)
}

export const FREE_FRET_COUNT = 15;
const TRAIL_MAX = 12;
const DEGREE_LABELS_MAJOR = ["1", "2", "3", "4", "5", "6", "7"];
const DEGREE_LABELS_MINOR = ["1", "2", "♭3", "4", "5", "♭6", "♭7"];
const DEGREE_LABELS_HARM = ["1", "2", "♭3", "4", "5", "♭6", "7"];
const DEGREE_LABELS_MEL = ["1", "2", "♭3", "4", "5", "6", "7"];

export function degreeLabelIn(scale: Scale | null, midi: number): { degree: string; idx: number; isChordTone: boolean } {
  if (!scale) return { degree: "", idx: -1, isChordTone: false };
  const pc = mod(midi);
  const idx = scale.pcs.indexOf(pc);
  if (idx < 0) return { degree: "", idx: -1, isChordTone: false };
  const labels =
    scale.kind === "major"
      ? DEGREE_LABELS_MAJOR
      : scale.kind === "harmonicMinor"
        ? DEGREE_LABELS_HARM
        : scale.kind === "melodicMinor"
          ? DEGREE_LABELS_MEL
          : DEGREE_LABELS_MINOR;
  return { degree: labels[idx] ?? String(idx + 1), idx, isChordTone: idx === 0 || idx === 2 || idx === 4 || idx === 6 };
}

export function spellLiveNote(scale: Scale | null, midi: number): string {
  if (scale) return spellIn(scale, midi);
  return pitchClassToName(mod(midi)).replace("#", "♯").replace("b", "♭");
}

/** Choose the best 4-fret window [p, p+3] for recent notes with strong hysteresis toward `prevP`. */
export function chooseLiveWindow(midis: readonly number[], prevP: number, scale: Scale | null): number {
  if (!midis.length) return prevP;
  // Use a focused recent hand window (last 8 notes) so diagonal climbs up the neck glide smoothly
  const tail = midis.slice(-8);
  const cagedPs = scale ? new Set(cagedShapes(scale).map((s) => s.p).filter((p): p is number => p !== null)) : null;

  // Only allow open position (p=0) to win if at least 2 recent notes genuinely require frets 0–3
  // on the low E string (MIDI < 45); otherwise prefer closed playable positions so fret 5 isn't
  // yanked down to open D/G/B strings or a stray low-E hum.
  const lowRequired = tail.filter((m) => m < OPEN_MIDI[5] + 4).length;
  const minP = lowRequired >= 2 || prevP === 0 ? 0 : 1;

  // Check whether the current window already comfortably holds almost all recent notes
  const curW = windowAt(Math.max(1, prevP));
  const curLo = prevP === 0 ? OPEN_MIDI[5] : Math.max(OPEN_MIDI[5], curW.low - 1);
  const curHi = curW.high + 1;
  const curOutside = tail.filter((m) => m < curLo || m > curHi).length;
  if (curOutside === 0 && tail.length < 6) return prevP;

  let bestP = prevP;
  let bestScore = Infinity;
  for (let p = minP; p <= 12; p++) {
    const w = windowAt(p === 0 ? 1 : p);
    const lo = p === 0 ? OPEN_MIDI[5] : Math.max(OPEN_MIDI[5], w.low - 1);
    const hi = w.high + 1;
    let out = 0;
    for (const m of tail) {
      if (m < lo || m > hi) out += 10 + Math.min(Math.abs(m - lo), Math.abs(m - hi));
    }
    const fingered = fingerLine([...tail], windowAt(Math.max(1, p)));
    let travel = 0;
    for (let i = 1; i < fingered.length; i++) {
      travel += 0.25 * Math.abs(fingered[i].fret - fingered[i - 1].fret);
    }
    // Strong hysteresis so the hand box glides smoothly instead of jumping on a stray note
    const hysteresis = Math.abs(p - prevP) * 1.55;
    const cagedBonus = cagedPs && cagedPs.has(p) && p > 0 ? -0.9 : 0;
    const openPenalty = p === 0 && lowRequired < 2 ? 4.5 : 0;
    const score = out + travel + hysteresis + cagedBonus + openPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestP = p;
    }
  }
  return bestP;
}

/**
 * Resolve one incoming MIDI pitch to the most physically natural (string, fret) given the active
 * hand window, the immediately preceding played spots, and optional acoustic string evidence (T22).
 */
export function resolveLiveSpot(
  midi: number,
  windowP: number,
  prev: readonly LiveSpot[],
  scale: Scale | null,
  at: number,
  acoustic?: StringEstimate | null,
): LiveSpot {
  const last = prev[prev.length - 1] ?? null;
  const prev2 = prev[prev.length - 2] ?? null;
  const coreLo = windowP === 0 ? 0 : windowP;
  const coreHi = windowP === 0 ? 4 : windowP + 3;
  const useAcoustic = acoustic && acoustic.midi === midi && acoustic.confidence >= 0.25 ? acoustic : null;
  const acousticWeight = useAcoustic ? useAcoustic.confidence * (useAcoustic.calibrated ? 2.8 : 1.9) : 0;
  // A string heard clearly is a fact; where the hand was is a guess, and only ranks what is unclear.
  const heard = useAcoustic && clearlyHeard(useAcoustic) ? useAcoustic.string : null;

  // Off the neck at either end: the nearest string, never a made-up open one
  const low = midi < OPEN_MIDI[5];
  let best: Fingered & { cost: number } = { string: low ? 5 : 0, fret: low ? 0 : Math.max(0, midi - OPEN_MIDI[0]), cost: Infinity };
  for (let s = 0; s < 6; s++) {
    const fret = midi - OPEN_MIDI[s];
    if (fret < 0 || fret > FREE_FRET_COUNT + 5) continue;
    if (heard !== null && s !== heard) continue;

    // 1. Window fit cost
    let cost = 0;
    if (fret >= coreLo && fret <= coreHi) {
      cost += 0;
    } else if (fret === 0 && windowP === 0) {
      cost += 0.25;
    } else if (fret === 0) {
      // Closed position: strongly avoid jumping to an open string when a fretted note fits nearby
      cost += 3.8;
    } else if (fret === coreLo - 1 || fret === coreHi + 1) {
      cost += 1.25; // 1-fret stretch
    } else {
      const dist = fret < coreLo ? coreLo - fret : fret - coreHi;
      cost += 3.2 + dist * 1.3;
    }

    // 2. Physical continuity from previous spot
    if (last) {
      const df = Math.abs(fret - last.fret);
      const ds = s - last.string; // negative = moving toward high e
      const dm = midi - last.midi;
      if (dm === 0) {
        // Same pitch repeated -> stay on the exact same string/fret unless strong acoustics disagree
        cost += ds === 0 && df === 0 ? -3.0 : 4.0;
      } else {
        cost += df * 0.42 + Math.abs(ds) * 0.38;
        // Semitone or whole-tone step: strongly prefer staying on the SAME string inside the window
        if (Math.abs(dm) <= 2 && ds === 0 && fret >= coreLo - 1 && fret <= coreHi + 1) cost -= 0.9;
        // Ascending pitch moving to a thicker string (or descending to thinner) is awkward unless intentional
        if ((dm > 0 && ds > 0) || (dm < 0 && ds < 0)) cost += 1.8;
        // Skipping 2+ strings for a small interval is unlikely
        if (Math.abs(ds) >= 2 && Math.abs(dm) <= 5) cost += 1.6;
        // Chromatic spider continuity: 3rd/4th consecutive semitone on same string stays on that string
        if (prev2 && last.string === prev2.string && Math.abs(last.midi - prev2.midi) <= 2 && Math.abs(dm) <= 2 && ds === 0 && df <= 3) {
          cost -= 0.65;
        }
      }
    } else {
      // No prior note: slight preference for middle strings / comfortable frets
      cost += Math.abs(s - 3) * 0.08;
    }

    // 3. Acoustic string likelihood from inharmonicity + harmonic brightness (T22)
    if (useAcoustic) {
      const cand = useAcoustic.candidates.find((c) => c.string === s && c.fret === fret);
      const prob = Math.max(0.015, cand?.prob ?? 0.015);
      cost += -Math.log(prob) * acousticWeight;
    }

    if (cost < best.cost) best = { string: s, fret, cost };
  }

  const deg = degreeLabelIn(scale, midi);
  const acousticallyLocked = Boolean(useAcoustic && useAcoustic.confidence >= 0.42 && best.string === useAcoustic.string);
  return {
    midi,
    string: best.string,
    fret: best.fret,
    name: spellLiveNote(scale, midi),
    degree: deg.degree,
    at,
    inKey: scale ? deg.idx >= 0 : true,
    isChordTone: deg.isChordTone,
    source: acousticallyLocked ? "acoustic" : "inferred",
    ...(useAcoustic ? { confidence: useAcoustic.confidence } : {}),
  };
}

export function initialLiveBoard(defaultP = 5): LiveBoardState {
  return {
    windowP: defaultP,
    pinnedP: null,
    shape: null,
    trail: [],
    active: null,
    fretSpan: 0,
    fretHits: {},
  };
}

function matchCagedShape(scale: Scale | null, windowP: number): ShapeLetter | null {
  if (!scale) return null;
  let shape: ShapeLetter | null = null;
  let bestD = Infinity;
  for (const s of cagedShapes(scale)) {
    if (s.p === null) continue;
    const d = Math.min(Math.abs(s.p - windowP), Math.abs(s.p + 12 - windowP), Math.abs(s.p - 12 - windowP));
    if (d <= 2 && d < bestD) {
      bestD = d;
      shape = s.id as ShapeLetter;
    }
  }
  return shape;
}

function windowForAcousticFret(windowP: number, fret: number): number {
  const coreLo = windowP === 0 ? 0 : windowP;
  const coreHi = windowP === 0 ? 4 : windowP + 3;
  if (fret >= coreLo && fret <= coreHi) return windowP;
  if (fret === 0) return 0;
  return Math.max(1, Math.min(12, fret - 1));
}

/** Advance live fretboard state on a newly heard note onset. */
export function stepLiveBoard(
  prev: LiveBoardState,
  midi: number,
  recentMidis: readonly number[],
  scale: Scale | null,
  at: number,
  acoustic?: StringEstimate | null,
): LiveBoardState {
  let windowP = prev.pinnedP !== null ? prev.pinnedP : chooseLiveWindow(recentMidis, prev.windowP, scale);
  // Keep already-played trail spots in place during automatic sliding so diagonal climbs up the
  // neck read naturally from low frets into high frets instead of scrambling backwards.
  const priorTrail = prev.trail;

  const spot = resolveLiveSpot(midi, windowP, priorTrail, scale, at, acoustic);
  if (prev.pinnedP === null && acoustic && acoustic.midi === midi && acoustic.confidence >= 0.68 && spot.source === "acoustic") {
    windowP = windowForAcousticFret(windowP, spot.fret);
  }
  const trail = [...priorTrail, spot].slice(-TRAIL_MAX);
  const frets = trail.map((t) => t.fret);
  const fretSpan = frets.length >= 2 ? Math.max(...frets) - Math.min(...frets) : 0;
  const shape = matchCagedShape(scale, windowP);

  const hitKey = `${spot.string}:${spot.fret}`;
  const fretHits = { ...prev.fretHits, [hitKey]: (prev.fretHits[hitKey] ?? 0) + 1 };

  return {
    windowP,
    pinnedP: prev.pinnedP,
    shape,
    trail,
    active: spot,
    fretSpan,
    fretHits,
  };
}

/**
 * Refine the active note's `(string, fret)` in place once sustain frames lock onto the real string
 * acoustically (typically 50–180 ms after the initial attack). Returns `prev` unchanged if nothing moved.
 */
export function refineLiveSpot(
  prev: LiveBoardState,
  acoustic: StringEstimate | null,
  scale: Scale | null,
): LiveBoardState {
  const cur = prev.active;
  if (!cur || !acoustic || acoustic.midi !== cur.midi || acoustic.confidence < 0.42) return prev;
  const priorTrail = prev.trail.length > 0 ? prev.trail.slice(0, -1) : [];
  const nextSpot = resolveLiveSpot(cur.midi, prev.windowP, priorTrail, scale, cur.at, acoustic);
  const spotChanged = nextSpot.string !== cur.string || nextSpot.fret !== cur.fret;
  const sourceChanged = nextSpot.source !== cur.source;
  const confChanged = Math.abs((nextSpot.confidence ?? 0) - (cur.confidence ?? 0)) >= 0.12;
  if (!spotChanged && !sourceChanged && !confChanged) return prev;

  let windowP = prev.windowP;
  if (prev.pinnedP === null && acoustic.confidence >= 0.68 && nextSpot.source === "acoustic") {
    windowP = windowForAcousticFret(windowP, nextSpot.fret);
  }

  const trail = prev.trail.length > 0 ? [...priorTrail, nextSpot] : [nextSpot];
  const frets = trail.map((t) => t.fret);
  const fretSpan = frets.length >= 2 ? Math.max(...frets) - Math.min(...frets) : 0;
  let fretHits = prev.fretHits;
  if (spotChanged) {
    const oldKey = `${cur.string}:${cur.fret}`;
    const newKey = `${nextSpot.string}:${nextSpot.fret}`;
    fretHits = { ...prev.fretHits };
    if ((fretHits[oldKey] ?? 0) > 1) fretHits[oldKey] -= 1;
    else delete fretHits[oldKey];
    fretHits[newKey] = (fretHits[newKey] ?? 0) + 1;
  }

  return {
    windowP,
    pinnedP: prev.pinnedP,
    shape: windowP === prev.windowP ? prev.shape : matchCagedShape(scale, windowP),
    trail,
    active: nextSpot,
    fretSpan,
    fretHits,
  };
}

/** Pin or unpin the hand window to a specific fret (null returns to automatic tracking). */
export function pinLiveWindow(prev: LiveBoardState, fret: number | null, scale: Scale | null): LiveBoardState {
  if (fret === null) return { ...prev, pinnedP: null };
  const p = Math.max(0, Math.min(12, fret));
  const refingered = prev.trail.length
    ? fingerLine(prev.trail.map((t) => t.midi), windowAt(Math.max(1, p)))
    : [];
  const trail = prev.trail.map((t, i) => ({
    ...t,
    string: refingered[i]?.string ?? t.string,
    fret: refingered[i]?.fret ?? t.fret,
  }));
  let shape: ShapeLetter | null = null;
  if (scale) {
    for (const s of cagedShapes(scale)) {
      if (s.p !== null && Math.abs(s.p - p) <= 1) {
        shape = s.id as ShapeLetter;
        break;
      }
    }
  }
  return {
    ...prev,
    windowP: p,
    pinnedP: p,
    shape,
    trail,
    active: trail[trail.length - 1] ?? prev.active,
  };
}

/** Build the scale constellation (`FretNote[]`) for the live fretboard in the current key and hand window. */
export function buildLiveFretNotes(scale: Scale | null, windowP: number, fretCount = FREE_FRET_COUNT): { notes: FretNote[]; position: Position } {
  const from = windowP === 0 ? 0 : windowP;
  const to = Math.min(fretCount, windowP === 0 ? 4 : windowP + 3);
  const position: Position = {
    id: from <= 3 ? "II" : from <= 6 ? "V" : from <= 8 ? "VII" : from <= 10 ? "IX" : "XII",
    label: from === 0 ? "Open · frets 0–4" : `Frets ${from}–${to}`,
    from,
    to,
  };
  if (!scale) return { notes: [], position };
  const notes: FretNote[] = [];
  for (let s = 0; s < 6; s++) {
    for (let f = 0; f <= fretCount; f++) {
      const midi = OPEN_MIDI[s] + f;
      const deg = degreeLabelIn(scale, midi);
      if (deg.idx < 0) continue;
      const role: NoteRole = deg.idx === 0 ? "root" : deg.idx === 2 || deg.idx === 6 ? "guideTone" : deg.idx === 4 ? "chordTone" : "scale";
      const inWindow = f >= from && f <= to;
      notes.push({
        string: s,
        fret: f,
        pc: mod(midi),
        midi,
        name: spellLiveNote(scale, midi),
        degree: deg.degree,
        role,
        inWindow,
        isNextTarget: false,
      });
    }
  }
  return { notes, position };
}
