// Browser-native Guitar Pro 7/8 (.gp / Content/score.gpif XML) to part-wise MusicXML 3.1 converter.
// Keeps the rest of the app (parsing, IndexedDB, sync journal, backups, fingerprints) unified on MusicXML.

import { mod } from "../musicTheory";
import { inferKeyFromNotes, parseChord, scaleFromKeySignature, spellInChord, type Chord } from "../song/harmony";
import { nameVoicing } from "./chordName";

const DIV = 96; // quarter note divisions: exact for 16ths, 32nds, dots, triplets (3/2) and sextuplets (6/4)

const VALUE_DIVS: Record<string, { divs: number; type: string }> = {
  Whole: { divs: DIV * 4, type: "whole" },
  Half: { divs: DIV * 2, type: "half" },
  Quarter: { divs: DIV, type: "quarter" },
  Eighth: { divs: DIV / 2, type: "eighth" },
  "16th": { divs: DIV / 4, type: "16th" },
  "32nd": { divs: DIV / 8, type: "32nd" },
  "64th": { divs: DIV / 16, type: "64th" },
};

const SHARP_SPELL: [string, number][] = [
  ["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0],
  ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0],
];
const FLAT_SPELL: [string, number][] = [
  ["C", 0], ["D", -1], ["D", 0], ["E", -1], ["E", 0], ["F", 0],
  ["G", -1], ["G", 0], ["A", -1], ["A", 0], ["B", -1], ["B", 0],
];

const TUNING_PC_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

const COMMON_TUNINGS: ReadonlyMap<string, { name: string; standard?: boolean; flat?: boolean }> = new Map([
  ["40,45,50,55,59,64", { name: "Standard", standard: true }],
  ["38,45,50,55,59,64", { name: "Drop D" }],
  ["39,44,49,54,58,63", { name: "Eb Standard", flat: true }],
  ["38,43,48,53,57,62", { name: "D Standard" }],
  ["36,41,46,51,55,60", { name: "C Standard", flat: true }],
  ["37,44,49,54,58,63", { name: "Drop Db", flat: true }],
  ["36,43,48,53,57,62", { name: "Drop C" }],
  ["38,43,50,55,59,62", { name: "Open G" }],
  ["38,45,50,54,57,62", { name: "Open D" }],
  ["38,45,50,55,57,62", { name: "DADGAD" }],
]);

/** Describe a guitar tuning from low-to-high MIDI pitches (and optional pre-spelled pitch names). */
export function describeGuitarTuning(
  pitches: number[],
  spelledNames?: string[],
): { tuning: string; isStandardTuning: boolean } | null {
  if (!pitches.length) return null;
  const known = COMMON_TUNINGS.get(pitches.join(","));
  if (known) return { tuning: known.name, isStandardTuning: Boolean(known.standard) };
  const names = pitches.map((midi, idx) => spelledNames?.[idx] ?? TUNING_PC_NAMES[((midi % 12) + 12) % 12]);
  return { tuning: names.join(" "), isStandardTuning: false };
}

const GUITAR_TYPES = new Set(["steelGuitar", "nylonGuitar", "electricGuitar", "acousticGuitar", "twelveStringGuitar"]);
const VOCAL_TYPES = new Set(["voice", "vocal", "choir"]);
const VOCAL_NAME = /\b(vocal|vocals|voice|sing|singer|lyric|lyrics|vox|voz|coro|canto|gesang|stimme|chant)\b/i;
const LEAD_NAME = /\b(lead|solo|melody|lider|líder)\b/i;
const BACKING_VOCAL_NAME = /\b(backing|coro|harmony|choir)\b/i;
const BASS_NAME = /\b(bass|bajo)\b/i;

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

const kids = (el: Element | null, tag: string) => (el ? [...el.children].filter((c) => c.tagName === tag) : []);
const child = (el: Element | null, tag: string) => (el ? [...el.children].find((c) => c.tagName === tag) ?? null : null);
const childText = (el: Element | null, tag: string) => clean(child(el, tag)?.textContent);

function propOf(el: Element, name: string): Element | null {
  const props = child(el, "Properties");
  if (!props) return null;
  return kids(props, "Property").find((p) => p.getAttribute("name") === name) ?? null;
}

function parseChordName(raw: string): { rootStep: string; rootAlter: number; kind: string; add?: number; bassStep?: string; bassAlter?: number } | null {
  const s = clean(raw).replace(/♯/g, "#").replace(/♭/g, "b");
  const m = s.match(/^([A-G])([#b]?)(.*?)(?:\/([A-G])([#b]?))?$/);
  if (!m) return null;
  const [, rootStep, rootAcc, qualRaw, bassStep, bassAcc] = m;
  const alterOf = (acc: string | undefined) => (acc === "#" ? 1 : acc === "b" ? -1 : 0);
  const q = qualRaw
    .replace(/[()\s]/g, "")
    .replace(/^(?:Maj|MAJ|Ma(?!j)|M(?!in|IN))/, "maj") // capital M is major: CM9, CM13
    .replace(/^(?:Min|MIN|mi(?!n)|−)/, "m");
  const kindMap: Record<string, string> = {
    "": "major",
    maj: "major",
    M: "major",
    m: "minor",
    min: "minor",
    "-": "minor",
    "5": "power",
    "7": "dominant",
    maj7: "major-seventh",
    M7: "major-seventh",
    "Δ7": "major-seventh",
    m7: "minor-seventh",
    min7: "minor-seventh",
    "-7": "minor-seventh",
    dim: "diminished",
    o: "diminished",
    dim7: "diminished-seventh",
    o7: "diminished-seventh",
    m7b5: "half-diminished",
    "ø": "half-diminished",
    "ø7": "half-diminished",
    aug: "augmented",
    "+": "augmented",
    "+7": "augmented-seventh",
    "6": "major-sixth",
    m6: "minor-sixth",
    "9": "dominant-ninth",
    maj9: "major-ninth",
    m9: "minor-ninth",
    "11": "dominant-11th",
    maj11: "major-11th",
    m11: "minor-11th",
    "13": "dominant-13th",
    maj13: "major-13th",
    m13: "minor-13th",
    sus2: "suspended-second",
    sus4: "suspended-fourth",
    sus: "suspended-fourth",
    mmaj7: "major-minor",
    mM7: "major-minor",
    minmaj7: "major-minor",
    maj6: "major-sixth",
    min6: "minor-sixth",
    min9: "minor-ninth",
    min11: "minor-11th",
    min13: "minor-13th",
    min7b5: "half-diminished",
    "-7b5": "half-diminished",
    "m7-5": "half-diminished",
  };
  const add = /add(2|4|9|11|13)$/.exec(q)?.[1];
  let kind = kindMap[add ? q.replace(/add\d+$/, "") : q];
  if (!kind) {
    const rest = q.replace(/^(?:maj|min|m|-)/, "");
    if (/^(?:m(?!aj)|-)/.test(q)) kind = /^7.*[b♭-]5/.test(rest) ? "half-diminished" : rest.startsWith("13") ? "minor-13th" : rest.startsWith("11") ? "minor-11th" : rest.startsWith("9") ? "minor-ninth" : rest.startsWith("7") ? "minor-seventh" : rest.startsWith("6") ? "minor-sixth" : "minor";
    else if (q.startsWith("maj")) kind = rest.startsWith("13") ? "major-13th" : rest.startsWith("11") ? "major-11th" : rest.startsWith("9") ? "major-ninth" : rest.startsWith("7") ? "major-seventh" : rest.startsWith("6") ? "major-sixth" : "major";
    else if (q.includes("maj7") || q.includes("M7")) kind = "major-seventh";
    else if (q.includes("sus4")) kind = "suspended-fourth";
    else if (q.includes("sus2")) kind = "suspended-second";
    else if (q.includes("dim")) kind = "diminished";
    else if (q.includes("aug") || q.includes("+")) kind = "augmented";
    else if (q.includes("7")) kind = "dominant";
    else if (q.includes("6")) kind = "major-sixth";
    else kind = "major";
  }
  return {
    rootStep,
    rootAlter: alterOf(rootAcc),
    kind,
    ...(add ? { add: Number(add) } : {}),
    ...(bassStep ? { bassStep, bassAlter: alterOf(bassAcc) } : {}),
  };
}

function harmonyXml(name: string, offsetDivs = 0): string {
  const parsed = parseChordName(name);
  if (!parsed) return "";
  const rootAlter = parsed.rootAlter ? `<root-alter>${parsed.rootAlter}</root-alter>` : "";
  const bass = parsed.bassStep
    ? `<bass><bass-step>${parsed.bassStep}</bass-step>${parsed.bassAlter ? `<bass-alter>${parsed.bassAlter}</bass-alter>` : ""}</bass>`
    : "";
  const added = parsed.add ? `<degree><degree-value>${parsed.add}</degree-value><degree-alter>0</degree-alter><degree-type>add</degree-type></degree>` : "";
  const offset = offsetDivs > 0 ? `<offset>${Math.round(offsetDivs)}</offset>` : "";
  return `<harmony><root><root-step>${parsed.rootStep}</root-step>${rootAlter}</root><kind>${parsed.kind}</kind>${bass}${added}${offset}</harmony>`;
}

interface RhythmInfo {
  divs: number;
  type: string;
  dots: number;
  tuplet?: { actual: number; normal: number };
}

function parseRhythm(el: Element): RhythmInfo {
  const noteValue = childText(el, "NoteValue") || "Quarter";
  const base = VALUE_DIVS[noteValue] ?? VALUE_DIVS.Quarter;
  const dotEl = child(el, "AugmentationDot");
  const dotCount = Number(dotEl?.getAttribute("count") ?? "1");
  const dots = dotEl ? (Number.isFinite(dotCount) ? Math.max(0, Math.min(2, Math.round(dotCount))) : 1) : 0;
  let divs = base.divs;
  if (dots === 1) divs = Math.round(divs * 1.5);
  else if (dots === 2) divs = Math.round(divs * 1.75);
  const tupEl = child(el, "PrimaryTuplet");
  let tuplet: { actual: number; normal: number } | undefined;
  if (tupEl) {
    const actual = Number(tupEl.getAttribute("num") ?? "0");
    const normal = Number(tupEl.getAttribute("den") ?? "0");
    if (actual > 0 && normal > 0 && actual !== normal) {
      tuplet = { actual, normal };
      divs = Math.max(1, Math.round((divs * normal) / actual));
    }
  }
  return { divs, type: base.type, dots, tuplet };
}

/** Tokenize a GP Lyrics <Line><Text> string into syllables aligned with sounding vocal beats. */
function tokenizeLyrics(raw: string): string[] {
  const trimmed = raw.replace(/\r\n?/g, "\n").trim();
  if (!trimmed) return [];
  const tokens: string[] = [];
  // In Guitar Pro lyrics, each space or newline advances by one non-tied sounding beat
  // (consecutive spaces encode empty melisma beats). Hyphens split syllables across beats;
  // '+' joins multiple words onto a single beat.
  const segments = trimmed.split(/[ \n]/);
  for (const seg of segments) {
    if (!seg) {
      tokens.push("");
      continue;
    }
    const parts = seg.split("-");
    parts.forEach((part, idx) => {
      const cleanPart = part.replace(/\+/g, " ");
      if (!cleanPart) {
        if (idx > 0 && idx < parts.length - 1) tokens.push("");
        return;
      }
      tokens.push(idx < parts.length - 1 ? `${cleanPart}-` : cleanPart);
    });
  }
  return tokens;
}

interface ParsedTrack {
  index: number;
  id: string;
  name: string;
  instType: string;
  isGuitar: boolean;
  isVocal: boolean;
  isDrum: boolean;
  stringCount: number;
  tuningPitches: number[];
  capo: number;
  /** Octave adjustment (-12) applied to non-guitar tracks tabbed way above normal guitar/vocal range. */
  octaveShift: number;
  diagrams: Map<string, string>;
  noteBeats: number;
  polyBeats: number;
  firstBar: number;
  lyricOffset: number;
  lyricTokens: string[];
}

function extractCapo(trackEl: Element): number {
  for (const prop of [...trackEl.getElementsByTagName("Property")]) {
    const pname = prop.getAttribute("name");
    if (pname !== "CapoFret" && pname !== "Capo") continue;
    const raw = childText(prop, "Fret") || childText(prop, "Number") || clean(prop.textContent);
    if (!raw) continue;
    const val = Number(raw);
    if (Number.isFinite(val) && val > 0) return Math.round(val);
  }
  for (const capoEl of [...trackEl.getElementsByTagName("Capo")]) {
    const raw = childText(capoEl, "Fret") || clean(capoEl.textContent);
    if (!raw) continue;
    const val = Number(raw);
    if (Number.isFinite(val) && val > 0) return Math.round(val);
  }
  return 0;
}

const STANDARD_GUITAR_TUNING = [40, 45, 50, 55, 59, 64];

function resolveGpNote(
  n: Element,
  track: Pick<ParsedTrack, "tuningPitches" | "capo" | "isGuitar">,
): { midi: number; gpStr: number; gpFret: number; tieStart: boolean; tieStop: boolean } | null {
  const midiProp = propOf(n, "Midi");
  const midiText = childText(midiProp, "Number");
  let midi = midiText !== "" ? Number(midiText) : NaN;
  const strProp = propOf(n, "String");
  const fretProp = propOf(n, "Fret");
  const strText = childText(strProp, "String");
  const fretText = childText(fretProp, "Fret");
  const gpStr = strText !== "" ? Number(strText) : NaN;
  const gpFret = fretText !== "" ? Number(fretText) : NaN;
  if (!Number.isFinite(midi) && Number.isFinite(gpStr) && Number.isFinite(gpFret) && gpStr >= 0 && gpFret >= 0) {
    const openPitches = track.tuningPitches.length
      ? track.tuningPitches
      : track.isGuitar
        ? STANDARD_GUITAR_TUNING
        : [];
    if (gpStr < openPitches.length) {
      midi = openPitches[gpStr] + gpFret + track.capo;
    }
  }
  if (!Number.isFinite(midi)) return null;
  const tieEl = child(n, "Tie");
  const tieStart = tieEl?.getAttribute("origin") === "true";
  const tieStop = tieEl?.getAttribute("destination") === "true";
  return { midi, gpStr, gpFret, tieStart, tieStop };
}

const MAJOR_FIFTHS: Record<number, number> = {
  0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6,
  5: -1, 10: -2, 3: -3, 8: -4, 1: -5,
};
const MAJOR_DIATONIC = new Set([0, 2, 4, 5, 7, 9, 11]);
const MINOR_DIATONIC = new Set([0, 2, 3, 5, 7, 8, 10]);

/**
 * Infer a song's key signature from its chord progression when a Guitar Pro file leaves every
 * measure at the default unset 0-accidental C major header.
 */
export function inferKeyFromChords(chordNames: readonly string[]): { fifths: number; mode: "major" | "minor" } | null {
  const chords = chordNames
    .map((name) => parseChord(name))
    .filter((c): c is NonNullable<typeof c> => c !== null);
  if (chords.length < 2) return null;

  const first = chords[0];
  const last = chords[chords.length - 1];
  let best: { tonic: number; mode: "major" | "minor"; fifths: number; score: number } | null = null;

  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ["major", "minor"] as const) {
      const scale = mode === "major" ? MAJOR_DIATONIC : MINOR_DIATONIC;
      const tonicKind = mode === "major" ? "maj" : "min";
      const relMajor = mode === "minor" ? mod(tonic + 3) : tonic;
      const fifths = MAJOR_FIFTHS[relMajor] ?? 0;
      let score = 0;

      for (let i = 0; i < chords.length; i++) {
        const c = chords[i];
        const relRoot = mod(c.root - tonic);
        const relPcs = c.pcs.map((pc) => mod(pc - tonic));
        const isDiatonic = relPcs.every((pc) => scale.has(pc));
        const isHarmonicMinorV = mode === "minor" && relRoot === 7 && (c.kind === "maj" || c.kind === "dom");
        const isHarmonicMinorVii = mode === "minor" && relRoot === 11 && c.kind === "dim";
        const isDorianIV = mode === "minor" && relRoot === 5 && c.kind === "maj";

        if (isDiatonic || isHarmonicMinorV || isHarmonicMinorVii) {
          score += 2;
        } else if (isDorianIV) {
          score += 0.5;
        } else {
          score -= 1.5;
        }

        if (relRoot === 0 && c.kind === tonicKind) {
          score += 1.5;
        }

        // V -> I / i resolution separates relative major & minor cleanly (e.g. A -> Dm, E -> Am, G7 -> C)
        if (relRoot === 7 && (c.kind === "maj" || c.kind === "dom")) {
          const next = chords[i + 1];
          if (next && mod(next.root - tonic) === 0 && next.kind === tonicKind) {
            score += 2.2;
          }
        }
      }

      if (mod(first.root - tonic) === 0 && first.kind === tonicKind) score += 3.5;
      if (mod(last.root - tonic) === 0 && last.kind === tonicKind) score += 3.0;
      // Mild tie-breaker toward simpler key signatures when two keys tie
      score -= Math.abs(fifths) * 0.05;

      if (!best || score > best.score) {
        best = { tonic, mode, fifths, score };
      }
    }
  }

  return best && best.score > 0 ? { fifths: best.fifths, mode: best.mode } : null;
}

/** Re-spell a sharp root/bass chord symbol with flats when a flat key is inferred (e.g. A# -> Bb in Dm). */
const SHARP_TO_FLAT_ROOT: Record<string, string> = {
  "C#": "Db",
  "D#": "Eb",
  "F#": "Gb",
  "G#": "Ab",
  "A#": "Bb",
};
const MAJOR_KEYS_BY_FIFTHS = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];
const MINOR_KEYS_BY_FIFTHS = ["Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "F#m", "C#m", "G#m", "D#m", "A#m"];
const GP_STEP_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function keySpecOf(fifths: number, mode: "major" | "minor"): string {
  const idx = Math.max(0, Math.min(14, fifths + 7));
  return (mode === "minor" ? MINOR_KEYS_BY_FIFTHS : MAJOR_KEYS_BY_FIFTHS)[idx];
}

function spellWrittenMidi(name: string, writtenMidi: number): { step: string; alter: number; octave: number } {
  const step = name[0].toUpperCase();
  let alter = 0;
  for (const ch of name.slice(1)) {
    if (ch === "#" || ch === "♯") alter++;
    else if (ch === "b" || ch === "♭") alter--;
  }
  const octave = Math.round((writtenMidi - (GP_STEP_PC[step] ?? 0) - alter) / 12) - 1;
  return { step, alter, octave };
}

export function respellChordFlats(name: string): string {
  return name.replace(/(^|\/)([ACDFG]#)/g, (_, pre: string, sharp: string) => `${pre}${SHARP_TO_FLAT_ROOT[sharp] ?? sharp}`);
}

/** Shift non-guitar tracks down 1 octave when tabbed far above guitar/vocal range (e.g. G4-G5 vocals). */
function computeNonGuitarOctaveShift(midis: number[]): number {
  if (!midis.length) return 0;
  const sorted = [...midis].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const median = sorted[Math.floor(sorted.length / 2)];
  if ((min >= 64 && max >= 76) || (median >= 72 && min - 12 >= 40)) {
    return -12;
  }
  return 0;
}

/** Convert Guitar Pro 7/8 Content/score.gpif XML into part-wise MusicXML 3.1. */
export function gpifToMusicXml(gpifXml: string, fallbackTitle = "Untitled"): string {
  const doc = new DOMParser().parseFromString(gpifXml, "application/xml");
  const root = doc.documentElement;
  if (doc.getElementsByTagName("parsererror").length || !root || root.tagName !== "GPIF") {
    throw new Error("That Guitar Pro file does not contain a readable GP7/8 score.");
  }

  const scoreEl = child(root, "Score");
  const title = childText(scoreEl, "Title") || fallbackTitle;
  const artist = childText(scoreEl, "Artist");

  const barsById = new Map<string, Element>();
  for (const b of kids(child(root, "Bars"), "Bar")) {
    const id = b.getAttribute("id");
    if (id) barsById.set(id, b);
  }
  const voicesById = new Map<string, Element>();
  for (const v of kids(child(root, "Voices"), "Voice")) {
    const id = v.getAttribute("id");
    if (id) voicesById.set(id, v);
  }
  const beatsById = new Map<string, Element>();
  for (const b of kids(child(root, "Beats"), "Beat")) {
    const id = b.getAttribute("id");
    if (id) beatsById.set(id, b);
  }
  const notesById = new Map<string, Element>();
  for (const n of kids(child(root, "Notes"), "Note")) {
    const id = n.getAttribute("id");
    if (id) notesById.set(id, n);
  }
  const rhythmsById = new Map<string, RhythmInfo>();
  for (const r of kids(child(root, "Rhythms"), "Rhythm")) {
    const id = r.getAttribute("id");
    if (id) rhythmsById.set(id, parseRhythm(r));
  }

  const masterBars = kids(child(root, "MasterBars"), "MasterBar");
  if (!masterBars.length) throw new Error("The Guitar Pro file has no measures.");

  // Tempo automations by 0-based bar index
  const tempoByBar = new Map<number, number>();
  const autos = kids(child(child(root, "MasterTrack"), "Automations"), "Automation");
  for (const auto of autos) {
    if (childText(auto, "Type") !== "Tempo") continue;
    const barIdx = Number(childText(auto, "Bar"));
    const parts = childText(auto, "Value").split(/\s+/);
    const rawBpm = Number(parts[0]);
    const unit = Number(parts[1] ?? "2");
    if (!Number.isFinite(barIdx) || !Number.isFinite(rawBpm) || rawBpm <= 0) continue;
    const mult = unit === 1 ? 0.5 : unit === 3 ? 1.5 : unit === 4 ? 2 : unit === 5 ? 3 : 1;
    if (!tempoByBar.has(barIdx)) tempoByBar.set(barIdx, Math.round(rawBpm * mult));
  }

  // Parse tracks metadata and collect song-wide chords
  const rawTracks = kids(child(root, "Tracks"), "Track");
  const allTracks: ParsedTrack[] = rawTracks.map((t, index) => {
    const name = childText(t, "Name") || `Track ${index + 1}`;
    const instType = childText(child(t, "InstrumentSet"), "Type");
    const tuningEl = [...t.getElementsByTagName("Property")].find((p) => p.getAttribute("name") === "Tuning");
    const tuningPitches = clean(child(tuningEl ?? null, "Pitches")?.textContent)
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    const capo = extractCapo(t);
    const isDrum = instType === "drumKit" || (tuningPitches.length > 0 && tuningPitches.every((p) => p === 0));
    const isGuitar = !isDrum && (GUITAR_TYPES.has(instType) || (/\b(guitar|guitarra)\b/i.test(name) && !BASS_NAME.test(name)));
    const isVocalByMeta = !isDrum && !isGuitar && (VOCAL_TYPES.has(instType) || VOCAL_NAME.test(name));

    const diagrams = new Map<string, string>();
    for (const p of [...t.getElementsByTagName("Property")]) {
      if (p.getAttribute("name") !== "DiagramCollection") continue;
      for (const item of [...p.getElementsByTagName("Item")]) {
        const id = item.getAttribute("id");
        const cname = clean(item.getAttribute("name"));
        if (id && cname) diagrams.set(id, cname);
      }
    }

    // Track-level lyrics (preserve raw spacing so consecutive spaces keep melisma beats aligned)
    let lyricOffset = 0;
    let lyricTokens: string[] = [];
    const lyricsEl = child(t, "Lyrics");
    if (lyricsEl) {
      for (const line of kids(lyricsEl, "Line")) {
        const rawTxt = child(line, "Text")?.textContent ?? "";
        if (rawTxt.trim()) {
          lyricOffset = Number(childText(line, "Offset") || "0") || 0;
          lyricTokens = tokenizeLyrics(rawTxt);
          break;
        }
      }
    }

    let noteBeats = 0;
    let polyBeats = 0;
    let firstBar = Number.POSITIVE_INFINITY;
    const trackMidis: number[] = [];
    const trackHint = { tuningPitches, capo, isGuitar };
    masterBars.forEach((mb, mi) => {
      const barIds = clean(childText(mb, "Bars")).split(/\s+/);
      const bar = barsById.get(barIds[index]);
      if (!bar) return;
      const vid = clean(childText(bar, "Voices")).split(/\s+/).find((v) => v && v !== "-1");
      const voice = vid ? voicesById.get(vid) : undefined;
      if (!voice) return;
      for (const bid of clean(childText(voice, "Beats")).split(/\s+/)) {
        const beat = beatsById.get(bid);
        const notesStr = clean(childText(beat ?? null, "Notes"));
        if (!notesStr) continue;
        const nlist = notesStr.split(/\s+/);
        noteBeats++;
        if (mi < firstBar) firstBar = mi;
        if (nlist.length > 1) polyBeats++;
        if (!isDrum && !isGuitar) {
          for (const nid of nlist) {
            const noteEl = notesById.get(nid);
            if (!noteEl) continue;
            const resolved = resolveGpNote(noteEl, trackHint);
            if (resolved) trackMidis.push(resolved.midi);
          }
        }
      }
    });

    const isVocal = isVocalByMeta || (!isDrum && !isGuitar && lyricTokens.length > 0);
    const octaveShift = !isDrum && !isGuitar ? computeNonGuitarOctaveShift(trackMidis) : 0;

    return {
      index,
      id: `P${index + 1}`,
      name,
      instType,
      isGuitar,
      isVocal,
      isDrum,
      stringCount: tuningPitches.length || 6,
      tuningPitches,
      capo,
      octaveShift,
      diagrams,
      noteBeats,
      polyBeats,
      firstBar,
      lyricOffset,
      lyricTokens,
    };
  });

  // Song-wide chords by barIndex -> posDivs -> chordName (merged across all tracks so every part sees the changes)
  const songChords = new Map<number, Map<number, string>>();
  for (const track of allTracks) {
    if (!track.diagrams.size) continue;
    masterBars.forEach((mb, mi) => {
      const barIds = clean(childText(mb, "Bars")).split(/\s+/);
      const bar = barsById.get(barIds[track.index]);
      if (!bar) return;
      const vid = clean(childText(bar, "Voices")).split(/\s+/).find((v) => v && v !== "-1");
      const voice = vid ? voicesById.get(vid) : undefined;
      if (!voice) return;
      let pos = 0;
      for (const bid of clean(childText(voice, "Beats")).split(/\s+/)) {
        const beat = beatsById.get(bid);
        if (!beat) continue;
        const rRef = child(beat, "Rhythm")?.getAttribute("ref") ?? "";
        const r = rhythmsById.get(rRef) ?? { divs: DIV, type: "quarter", dots: 0 };
        const chordRef = childText(beat, "Chord");
        if (chordRef) {
          const cname = track.diagrams.get(chordRef);
          if (cname) {
            let atBar = songChords.get(mi);
            if (!atBar) songChords.set(mi, (atBar = new Map()));
            if (!atBar.has(pos)) atBar.set(pos, cname);
          }
        }
        pos += r.divs;
      }
    });
  }

  // Fallback chord inference from polyphonic guitar tracks when no explicit chord diagrams exist
  let inferredChords = false;
  if (songChords.size === 0) {
    inferredChords = true;
    const chordTracks = allTracks
      .filter((t) => t.isGuitar && !t.isDrum && t.polyBeats > 0)
      .sort((a, b) => b.polyBeats - a.polyBeats);
    if (chordTracks.length > 0) {
      let currentFifths = 0;
      let lastInferred = "";
      masterBars.forEach((mb, mi) => {
        const keyEl = child(mb, "Key");
        if (keyEl) {
          const accText = childText(keyEl, "AccidentalCount");
          if (accText !== "") currentFifths = Number(accText) || 0;
        }
        const barIds = clean(childText(mb, "Bars")).split(/\s+/);
        for (const track of chordTracks) {
          const bar = barsById.get(barIds[track.index]);
          if (!bar) continue;
          const vid = clean(childText(bar, "Voices")).split(/\s+/).find((v) => v && v !== "-1");
          const voice = vid ? voicesById.get(vid) : undefined;
          if (!voice) continue;
          let pos = 0;
          let trackPlayedPoly = false;
          for (const bid of clean(childText(voice, "Beats")).split(/\s+/)) {
            const beat = beatsById.get(bid);
            if (!beat) continue;
            const rRef = child(beat, "Rhythm")?.getAttribute("ref") ?? "";
            const r = rhythmsById.get(rRef) ?? { divs: DIV, type: "quarter", dots: 0 };
            const noteIds = clean(childText(beat, "Notes")).split(/\s+/).filter(Boolean);
            if (noteIds.length >= 3) {
              const midis = noteIds
                .map((nid) => notesById.get(nid))
                .filter((n): n is Element => Boolean(n))
                .map((n) => resolveGpNote(n, track)?.midi)
                .filter((m): m is number => m !== undefined);
              const distinctMidis = [...new Set(midis)];
              if (distinctMidis.length >= 3) {
                trackPlayedPoly = true;
                const cname = nameVoicing(distinctMidis, currentFifths < 0);
                if (cname && cname !== lastInferred) {
                  lastInferred = cname;
                  let atBar = songChords.get(mi);
                  if (!atBar) songChords.set(mi, (atBar = new Map()));
                  if (!atBar.has(pos)) atBar.set(pos, cname);
                }
              }
            }
            pos += r.divs;
          }
          if (trackPlayedPoly) break;
        }
      });
    }
  }

  // Most Songsterr GP files leave every measure at the default 0-accidental Major key signature.
  // When that happens and chords exist, infer the real key signature so Library, Home, and flat
  // spellings (e.g. Bb instead of A# in Dm) match the music.
  const allDefaultKey = masterBars.every((mb) => {
    const keyEl = child(mb, "Key");
    const acc = Number(childText(keyEl, "AccidentalCount") || "0") || 0;
    const mode = childText(keyEl, "Mode").toLowerCase();
    return acc === 0 && mode !== "minor";
  });
  let inferredKey: { fifths: number; mode: "major" | "minor" } | null = null;
  if (allDefaultKey && songChords.size > 0) {
    const orderedChords: string[] = [];
    for (let mi = 0; mi < masterBars.length; mi++) {
      const barChords = songChords.get(mi);
      if (!barChords) continue;
      for (const [, cname] of [...barChords.entries()].sort((a, b) => a[0] - b[0])) {
        orderedChords.push(cname);
      }
    }
    inferredKey = inferKeyFromChords(orderedChords);
    if (inferredKey && inferredKey.fifths < 0) {
      for (const [, barChords] of songChords) {
        for (const [pos, cname] of [...barChords.entries()]) {
          if (inferredChords || /(^|\/)[ACDFG]#/.test(cname)) {
            barChords.set(pos, respellChordFlats(cname));
          }
        }
      }
    }
  } else if (allDefaultKey) {
    // Chordless GP files also leave key at default C major; infer from pitched tracks when unambiguously non-C.
    const songMidis: number[] = [];
    for (const track of allTracks) {
      if (track.isDrum || !track.noteBeats) continue;
      const hint = { tuningPitches: track.tuningPitches, capo: track.capo, isGuitar: track.isGuitar };
      masterBars.forEach((mb) => {
        const barIds = clean(childText(mb, "Bars")).split(/\s+/);
        const bar = barsById.get(barIds[track.index]);
        if (!bar) return;
        const vid = clean(childText(bar, "Voices")).split(/\s+/).find((v) => v && v !== "-1");
        const voice = vid ? voicesById.get(vid) : undefined;
        if (!voice) return;
        for (const bid of clean(childText(voice, "Beats")).split(/\s+/)) {
          const beat = beatsById.get(bid);
          const notesStr = clean(childText(beat ?? null, "Notes"));
          if (!notesStr) continue;
          for (const nid of notesStr.split(/\s+/)) {
            const noteEl = notesById.get(nid);
            if (!noteEl) continue;
            const resolved = resolveGpNote(noteEl, hint);
            if (resolved) songMidis.push(resolved.midi);
          }
        }
      });
    }
    const guess = inferKeyFromNotes(songMidis);
    if (songMidis.length >= 6 && guess.fifths !== 0 && guess.fit >= 0.85 && guess.fit - guess.cFit >= 0.18) {
      inferredKey = { fifths: guess.fifths, mode: guess.key.mode };
    }
  }

  // Keep pitched, non-empty tracks; sort Lead/Solo Guitars -> Other Guitars -> Lead Vocals -> Backing Vocals -> Other -> Bass
  const pitched = allTracks
    .filter((t) => !t.isDrum && t.noteBeats > 0)
    .sort((a, b) => {
      const rank = (t: ParsedTrack) => {
        if (t.isGuitar) return LEAD_NAME.test(t.name) ? 0 : 1;
        if (t.isVocal) return BACKING_VOCAL_NAME.test(t.name) ? 3 : 2;
        if (BASS_NAME.test(t.name) || t.instType.toLowerCase().includes("bass")) return 5;
        return 4;
      };
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (a.firstBar !== b.firstBar) return a.firstBar - b.firstBar;
      return b.noteBeats - a.noteBeats;
    });

  if (!pitched.length) throw new Error("No pitched instrument or vocal tracks were found in that Guitar Pro file.");

  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<score-partwise version="3.1">');
  out.push(`<work><work-title>${esc(title)}</work-title></work>`);
  if (artist) out.push(`<identification><creator type="composer">${esc(artist)}</creator></identification>`);
  out.push("<part-list>");
  for (const t of pitched) {
    out.push(`<score-part id="${t.id}"><part-name>${esc(t.name)}</part-name></score-part>`);
  }
  out.push("</part-list>");

  // Render each pitched track as a MusicXML <part>
  for (const track of pitched) {
    out.push(`<part id="${track.id}">`);
    let prevKey = "";
    let prevTime = "";
    let lyricCursor = 0;
    let activeChord: Chord | null = null;

    masterBars.forEach((mb, mi) => {
      out.push(`<measure number="${mi + 1}">`);

      // Left barline: forward repeat / volta start
      const repeatEl = child(mb, "Repeat");
      const repStart = repeatEl?.getAttribute("start") === "true";
      const altEnd = clean(childText(mb, "AlternateEndings"));
      // Each bar of an ending names it: the bracket opens at the first and closes at the last
      const endingOf = (bar: Element | undefined) => bar ? clean(childText(bar, "AlternateEndings")) : "";
      const closes = (bar: Element | undefined) => bar !== undefined && child(bar, "Repeat")?.getAttribute("end") === "true";
      const altStarts = Boolean(altEnd) && (endingOf(masterBars[mi - 1]) !== altEnd || closes(masterBars[mi - 1]));
      const altStops = Boolean(altEnd) && (endingOf(masterBars[mi + 1]) !== altEnd || closes(mb));
      if (repStart || altStarts) {
        out.push('<barline location="left">');
        if (repStart) out.push('<repeat direction="forward"/>');
        if (altStarts) {
          const nums = altEnd.split(/\s+/).join(",");
          out.push(`<ending number="${esc(nums)}" type="start">${esc(nums)}.</ending>`);
        }
        out.push("</barline>");
      }

      // Attributes: divisions, key, time, clef
      const keyEl = child(mb, "Key");
      const rawFifths = Number(childText(keyEl, "AccidentalCount") || "0") || 0;
      const rawMode = childText(keyEl, "Mode").toLowerCase() === "minor" ? "minor" : "major";
      const fifths = inferredKey ? inferredKey.fifths : rawFifths;
      const mode = inferredKey ? inferredKey.mode : rawMode;
      const keySig = `${fifths}:${mode}`;
      const timeStr = childText(mb, "Time") || prevTime || "4/4";
      const [beatsNum, beatType] = timeStr.split("/").map((x) => Number(x) || 4);

      if (mi === 0 || keySig !== prevKey || timeStr !== prevTime) {
        out.push("<attributes>");
        if (mi === 0) out.push(`<divisions>${DIV}</divisions>`);
        if (mi === 0 || keySig !== prevKey) {
          out.push(`<key><fifths>${fifths}</fifths><mode>${mode}</mode></key>`);
          prevKey = keySig;
        }
        if (mi === 0 || timeStr !== prevTime) {
          out.push(`<time><beats>${beatsNum}</beats><beat-type>${beatType}</beat-type></time>`);
          prevTime = timeStr;
        }
        if (mi === 0) out.push("<clef><sign>G</sign><line>2</line></clef>");
        if (mi === 0 && (track.tuningPitches.length > 0 || track.capo > 0)) {
          const tuningInfo = COMMON_TUNINGS.get(track.tuningPitches.join(","));
          const tuningSpell = tuningInfo?.flat || fifths < 0 ? FLAT_SPELL : SHARP_SPELL;
          out.push("<staff-details>");
          if (track.tuningPitches.length > 0) {
            out.push(`<staff-lines>${track.tuningPitches.length}</staff-lines>`);
            track.tuningPitches.forEach((midi, lineIdx) => {
              const [step, alter] = tuningSpell[((midi % 12) + 12) % 12];
              const octave = Math.floor(midi / 12) - 1;
              const alterTag = alter ? `<tuning-alter>${alter}</tuning-alter>` : "";
              out.push(
                `<staff-tuning line="${lineIdx + 1}"><tuning-step>${step}</tuning-step>${alterTag}<tuning-octave>${octave}</tuning-octave></staff-tuning>`,
              );
            });
          }
          if (track.capo > 0) out.push(`<capo>${track.capo}</capo>`);
          out.push("</staff-details>");
        }
        out.push("</attributes>");
      }

      // Section marker & tempo direction
      const sectionEl = child(mb, "Section");
      const sectionLabel = clean(childText(sectionEl, "Text") || childText(sectionEl, "Letter"));
      const barTempo = tempoByBar.get(mi);
      if (sectionLabel || barTempo) {
        out.push("<direction>");
        if (sectionLabel) out.push(`<direction-type><rehearsal>${esc(sectionLabel)}</rehearsal></direction-type>`);
        if (barTempo) out.push(`<sound tempo="${barTempo}"/>`);
        out.push("</direction>");
      }

      const measureScale = scaleFromKeySignature(keySpecOf(fifths, mode));
      const barChords = songChords.get(mi);
      const emittedChords = new Set<number>();

      // Emit voice 1 beats
      const barIds = clean(childText(mb, "Bars")).split(/\s+/);
      const bar = barsById.get(barIds[track.index]);
      const vid = bar ? clean(childText(bar, "Voices")).split(/\s+/).find((v) => v && v !== "-1") : undefined;
      const voice = vid ? voicesById.get(vid) : undefined;
      const beatIds = voice ? clean(childText(voice, "Beats")).split(/\s+/).filter(Boolean) : [];

      if (!beatIds.length) {
        if (barChords) {
          for (const [cpos, cname] of [...barChords.entries()].sort((a, b) => a[0] - b[0])) {
            out.push(harmonyXml(cname, cpos));
          }
        }
        const barDivs = Math.round((beatsNum * 4 * DIV) / beatType);
        out.push(`<note><rest measure="yes"/><duration>${barDivs}</duration><voice>1</voice></note>`);
      } else {
        let pos = 0;
        for (const bid of beatIds) {
          const beat = beatsById.get(bid);
          if (!beat) continue;
          const rRef = child(beat, "Rhythm")?.getAttribute("ref") ?? "";
          const r = rhythmsById.get(rRef) ?? { divs: DIV, type: "quarter", dots: 0 };

          // Emit any chord falling before or within this beat's span (using <offset> for mid-note changes)
          if (barChords) {
            for (const [cpos, cname] of [...barChords.entries()].sort((a, b) => a[0] - b[0])) {
              if (cpos < pos + r.divs && !emittedChords.has(cpos)) {
                emittedChords.add(cpos);
                activeChord = parseChord(cname);
                out.push(harmonyXml(cname, Math.max(0, cpos - pos)));
              }
            }
          }

          const noteIds = clean(childText(beat, "Notes")).split(/\s+/).filter(Boolean);
          const resolvedNotes = noteIds
            .map((nid) => notesById.get(nid))
            .filter((n): n is Element => Boolean(n))
            .map((n) => resolveGpNote(n, track))
            .filter((n): n is NonNullable<typeof n> => n !== null);

          const dotsXml = "<dot/>".repeat(r.dots);
          const tupXml = r.tuplet
            ? `<time-modification><actual-notes>${r.tuplet.actual}</actual-notes><normal-notes>${r.tuplet.normal}</normal-notes></time-modification>`
            : "";

          if (!resolvedNotes.length) {
            out.push(`<note><rest/><duration>${r.divs}</duration><voice>1</voice><type>${r.type}</type>${dotsXml}${tupXml}</note>`);
          } else {
            // Attach vocal lyric token on the first note of a non-tied-in vocal beat
            let beatLyric = "";
            if (track.lyricTokens.length && mi >= track.lyricOffset && lyricCursor < track.lyricTokens.length) {
              const allTiedIn = resolvedNotes.every((n) => n.tieStop);
              if (!allTiedIn) beatLyric = track.lyricTokens[lyricCursor++];
            }

            resolvedNotes.forEach((n, ni) => {
              // Written pitch is +12 above sounding MIDI to match ordinary treble-clef guitar MusicXML convention
              const writtenMidi = n.midi + track.octaveShift + 12;
              const spelled = spellInChord(activeChord, measureScale, writtenMidi, fifths < 0);
              const { step, alter, octave } = spellWrittenMidi(spelled, writtenMidi);
              const chordTag = ni > 0 ? "<chord/>" : "";
              const alterTag = alter ? `<alter>${alter}</alter>` : "";
              const ties = `${n.tieStop ? '<tie type="stop"/>' : ""}${n.tieStart ? '<tie type="start"/>' : ""}`;
              const tech =
                track.isGuitar && track.stringCount === 6 && Number.isFinite(n.gpStr) && Number.isFinite(n.gpFret) && n.gpStr >= 0 && n.gpStr < 6 && n.gpFret >= 0
                  ? `<notations><technical><string>${6 - n.gpStr}</string><fret>${n.gpFret}</fret></technical></notations>`
                  : "";
              const lyricTag = ni === 0 && beatLyric ? `<lyric number="1"><text>${esc(beatLyric)}</text></lyric>` : "";
              out.push(
                `<note>${chordTag}<pitch><step>${step}</step>${alterTag}<octave>${octave}</octave></pitch><duration>${r.divs}</duration>${ties}<voice>1</voice><type>${r.type}</type>${dotsXml}${tupXml}${tech}${lyricTag}</note>`,
              );
            });
          }
          pos += r.divs;
        }
        // This track stops early in the bar, but another one changes chord after that: a rest carries it.
        const barDivs = Math.round((beatsNum * 4 * DIV) / beatType);
        const later = barChords ? [...barChords.entries()].filter(([cpos]) => !emittedChords.has(cpos) && cpos < barDivs).sort((a, b) => a[0] - b[0]) : [];
        if (later.length && pos < barDivs) {
          for (const [cpos, cname] of later) {
            activeChord = parseChord(cname);
            out.push(harmonyXml(cname, Math.max(0, cpos - pos)));
          }
          out.push(`<note><rest/><duration>${barDivs - pos}</duration><voice>1</voice></note>`);
        }
      }

      // Right barline: backward repeat / volta stop
      const repEnd = repeatEl?.getAttribute("end") === "true";
      const repCount = Number(repeatEl?.getAttribute("count") ?? "2") || 2;
      if (repEnd || altStops) {
        out.push('<barline location="right">');
        if (repEnd) out.push(`<repeat direction="backward" times="${repCount}"/>`);
        if (altStops) {
          const nums = altEnd.split(/\s+/).join(",");
          out.push(`<ending number="${esc(nums)}" type="stop"/>`);
        }
        out.push("</barline>");
      }

      out.push("</measure>");
    });

    out.push("</part>");
  }

  out.push("</score-partwise>");
  return out.join("\n");
}
