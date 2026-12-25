import { OPEN_MIDI } from "../core";
import type { JumpKind, ReadingBar, ReadingNote } from "../core/contract";
import { inferKeyFromNotes, parseChord, scaleFromKeySignature, spellInChord, type Chord } from "../song/harmony";
import { nameVoicing } from "./chordName";
import { describeGuitarTuning, gpifToMusicXml, inferKeyFromChords, respellChordFlats } from "./guitarpro";
import { unzip } from "./unzip";

// A lead sheet loaded from MusicXML: the melody (first part) with its chord symbols, key, meter,
// repeats, endings and jumps, plus the voicings of a chords part when the file has one.
// Pitches are drawn as guitar music is written (an octave above sounding); a part already written
// with the guitar's octave-down treble clef is shifted up so it reads the same way.

export interface CompEvent {
  bar: number;
  beat: number; // in the bar
  dur: number; // beats
  midis: number[]; // sounding
}

export interface LeadSheet {
  id: string;
  title: string;
  composer: string;
  keySignature: string; // VexFlow key spec
  timeSignature: string;
  tempo: number | null; // quarter-note bpm from the file
  bars: ReadingBar[];
  barNumbers: string[]; // as printed in the file
  comp: CompEvent[]; // backing voicings from a chords part
  chordsFromVoicings: boolean; // chord symbols were named from the chords part
  source?: MusicXmlSource;
}

export interface MusicXmlOptions {
  partId?: string;
  voice?: string;
  /** Whole-octave transpose applied to melody notes (-2..2, e.g. -1 for octave-high vocal/piano parts). */
  octaveShift?: number;
}

export interface MusicXmlPart {
  id: string;
  name: string;
  voices: string[];
  notes: number;
}

export interface MusicXmlSource {
  parts: MusicXmlPart[];
  partId: string;
  partName: string;
  voice: string;
  range: [number, number]; // sounding MIDI
  hasChords: boolean;
  warnings: string[];
  tuning?: string;
  capo?: number;
  isStandardTuning?: boolean;
  octaveShift?: number;
}

const OPEN_STRINGS = [64, 59, 55, 50, 45, 40]; // high e to low E, sounding, in standard tuning
const STEP_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const TYPE_DUR: Record<string, ReadingNote["duration"]> = {
  whole: "w",
  half: "h",
  quarter: "q",
  eighth: "8",
  "16th": "16",
  "32nd": "32",
  "64th": "64",
};
const BY_BEATS: [number, ReadingNote["duration"], boolean][] = [
  [4, "w", false],
  [3, "h", true],
  [2, "h", false],
  [1.5, "q", true],
  [1, "q", false],
  [0.75, "8", true],
  [0.5, "8", false],
  [0.375, "16", true],
  [0.25, "16", false],
  [0.125, "32", false],
  [0.0625, "64", false],
];
const UNIT_BEATS: Record<string, number> = { whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25 };
const MAJOR_KEYS = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];
const MINOR_KEYS = ["Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#", "G#", "D#", "A#"];
const ACCIDENTAL: Record<string, ReadingNote["accidental"]> = {
  sharp: "#",
  flat: "b",
  natural: "n",
  "double-sharp": "##",
  "sharp-sharp": "##",
  "flat-flat": "bb",
};
const KIND: Record<string, string> = {
  major: "",
  minor: "m",
  augmented: "+",
  diminished: "dim",
  dominant: "7",
  "major-seventh": "maj7",
  "minor-seventh": "m7",
  "diminished-seventh": "dim7",
  "augmented-seventh": "+7",
  "half-diminished": "m7b5",
  "major-minor": "m(maj7)",
  "major-sixth": "6",
  "minor-sixth": "m6",
  "dominant-ninth": "9",
  "major-ninth": "maj9",
  "minor-ninth": "m9",
  "dominant-11th": "11",
  "major-11th": "maj11",
  "minor-11th": "m11",
  "dominant-13th": "13",
  "major-13th": "maj13",
  "minor-13th": "m13",
  "suspended-second": "sus2",
  "suspended-fourth": "sus4",
  power: "5",
  none: "N.C.",
};

const kids = (el: Element, name: string) => [...el.children].filter((c) => c.tagName === name);
const child = (el: Element, name: string) => [...el.children].find((c) => c.tagName === name) ?? null;
const text = (el: Element | null, path: string) => {
  let cur: Element | null = el;
  for (const name of path.split(" ")) cur = cur ? child(cur, name) : null;
  return cur?.textContent?.trim() ?? "";
};
const num = (el: Element | null, path: string) => {
  const t = text(el, path);
  if (t === "") return null;
  const value = Number(t);
  if (!Number.isFinite(value)) throw new Error(`The MusicXML ${path} value is not a number.`);
  return value;
};
const accStr = (alter: number) => {
  if (!Number.isInteger(alter) || Math.abs(alter) > 2) throw new Error("Pitch alterations beyond a double accidental are not supported.");
  return alter > 0 ? "#".repeat(alter) : "b".repeat(-alter);
};
const keySpec = (fifths: number, minor: boolean) => (minor ? MINOR_KEYS : MAJOR_KEYS)[fifths + 7] + (minor ? "m" : "");

/** "120", "c. 120" or a range, "120-132": the middle of what is marked. */
function markedTempo(value: string): number | null {
  const marks = (value.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 2).map(Number).filter((n) => n > 0);
  return marks.length ? marks.reduce((a, b) => a + b, 0) / marks.length : null;
}

function chordSymbol(h: Element): string {
  const root = child(h, "root");
  if (!root) return "";
  const kindEl = child(h, "kind");
  const kind = kindEl?.textContent?.trim() ?? "major";
  let sym = text(root, "root-step") + accStr(Math.round(num(root, "root-alter") ?? 0));
  sym += KIND[kind] ?? kindEl?.getAttribute("text") ?? "";
  for (const d of kids(h, "degree")) {
    if (text(d, "degree-type") === "subtract") continue;
    const degree = accStr(Math.round(num(d, "degree-alter") ?? 0)) + text(d, "degree-value");
    // An added natural note is Cadd9 or C7add13: "C9" would be another chord, "C713" none at all
    sym += text(d, "degree-type") === "add" && /^\d/.test(degree) ? `add${degree}` : degree;
  }
  const bass = child(h, "bass");
  if (bass) sym += `/${text(bass, "bass-step")}${accStr(Math.round(num(bass, "bass-alter") ?? 0))}`;
  return sym;
}

function signature(fifths: number): Record<string, string> {
  const sig: Record<string, string> = {};
  for (let i = 0; i < Math.abs(fifths); i++) sig[(fifths > 0 ? "FCGDAEB" : "BEADGCF")[i]] = fifths > 0 ? "#" : "b";
  return sig;
}

function jumpOf(words: string): JumpKind | null {
  const w = words.toLowerCase().replace(/\s+/g, " ").trim();
  if (/to coda/.test(w)) return "toCoda";
  if (/^d\.? ?s\.?\b|dal segno/.test(w)) return "ds";
  if (/^d\.? ?c\.?\b|da capo/.test(w)) return "dc";
  if (/^fine$/.test(w)) return "fine";
  return null;
}

/** One note or rest of the first voice, with any stacked chord notes. */
interface RawNote {
  el: Element;
  pos: number; // quarter-note beats into the bar (normalised while walking the XML)
  dur: number;
  rest: boolean;
  pitches: { el: Element; step: string; alter: number; octave: number; written: number }[]; // `el`: the pitch's own <note>, which carries its string, fret and tie
}

interface RawBar {
  m: Element;
  notes: RawNote[];
  divisions: number;
  length: number; // quarter-note beats
  harmony: { symbol: string; pos: number }[];
  directions: { el: Element; pos: number }[];
  attributes: Element[];
  barlines: Element[];
}

/** Walk a part's measures, keeping the first voice of the first staff. */
function readPart(part: Element, selectedVoice?: string): RawBar[] {
  let divisions = 1;
  const voiceOne = selectedVoice ?? [...part.getElementsByTagName("note")]
    .find((note) => (text(note, "staff") || "1") === "1" && child(note, "pitch") && !child(note, "cue"))
    ?.querySelector("voice")?.textContent?.trim() ?? "1";
  return kids(part, "measure").map((m) => {
    const bar: RawBar = { m, notes: [], divisions: 1, length: 0, harmony: [], directions: [], attributes: [], barlines: [] };
    let pos = 0;
    let previous: RawNote | null = null;
    for (const el of [...m.children]) {
      switch (el.tagName) {
        case "attributes":
          divisions = num(el, "divisions") ?? divisions;
          if (divisions <= 0) throw new Error("MusicXML divisions must be positive.");
          bar.attributes.push(el);
          break;
        case "harmony": {
          const symbol = chordSymbol(el);
          if (symbol) bar.harmony.push({ symbol, pos: pos + (num(el, "offset") ?? 0) / divisions });
          break;
        }
        case "direction":
          bar.directions.push({ el, pos: pos + (num(el, "offset") ?? 0) / divisions });
          break;
        case "barline":
          bar.barlines.push(el);
          break;
        case "backup": {
          const movement = (num(el, "duration") ?? 0) / divisions;
          if (movement < 0 || movement > pos + 1e-6) throw new Error("A MusicXML backup moves outside its measure.");
          pos = Math.max(0, pos - movement);
          previous = null;
          break;
        }
        case "forward": {
          const movement = (num(el, "duration") ?? 0) / divisions;
          if (movement < 0) throw new Error("A MusicXML forward duration cannot be negative.");
          pos += movement;
          previous = null;
          break;
        }
        case "note": {
          if (child(el, "grace") || child(el, "cue")) break;
          const voice = text(el, "voice") || "1";
          const selected = voice === voiceOne && (text(el, "staff") || "1") === "1";
          const stacked = child(el, "chord") !== null;
          const dur = (num(el, "duration") ?? 0) / divisions;
          if (!Number.isFinite(dur) || dur < 0 || divisions <= 0) throw new Error("A note has an invalid duration.");
          if (!selected) {
            if (!stacked) pos += dur;
            previous = null;
            break;
          }
          const p = child(el, "pitch");
          const pitch = p
            ? (() => {
                const step = text(p, "step");
                const alter = Math.round(num(p, "alter") ?? 0);
                const octave = num(p, "octave") ?? 4;
                if (STEP_PC[step] === undefined || !Number.isInteger(octave) || octave < -1 || octave > 9)
                  throw new Error("A melody pitch has an invalid note name or octave.");
                return { el, step, alter, octave, written: (octave + 1) * 12 + (STEP_PC[step] ?? 0) + alter };
              })()
            : null;
          if (stacked) {
            if (previous && pitch) previous.pitches.push(pitch);
            break;
          }
          previous = { el, pos, dur, rest: child(el, "rest") !== null || !pitch, pitches: pitch ? [pitch] : [] };
          bar.notes.push(previous);
          pos += dur;
          break;
        }
      }
      bar.length = Math.max(bar.length, pos);
    }
    // <forward> and a shorter selected voice leave genuine silence. Materialise those gaps so
    // notation, playback and the follower all agree, including a rest before the first note.
    const ordered = [...bar.notes].sort((a, b) => a.pos - b.pos);
    const filled: RawNote[] = [];
    let until = 0;
    const REST_VALS = [4, 2, 1, 0.5, 0.25, 0.125];
    const rest = (from: number, dur: number) => {
      let t = from;
      let rem = dur;
      while (rem > 1e-4) {
        const step = REST_VALS.find((v) => v <= rem + 1e-4) ?? rem;
        const take = Math.min(rem, step);
        const el = part.ownerDocument.createElement("note");
        el.appendChild(part.ownerDocument.createElement("rest"));
        filled.push({ el, pos: t, dur: take, rest: true, pitches: [] });
        t += take;
        rem -= take;
      }
    };
    for (const note of ordered) {
      if (note.pos > until) rest(until, note.pos - until);
      filled.push(note);
      until = Math.max(until, note.pos + note.dur);
    }
    if (ordered.length && until < bar.length) rest(until, bar.length - until);
    bar.notes = filled;
    return bar;
  });
}

/** A note's syllable, with a trailing hyphen while its word goes on ("ri-", "ver"), as Guitar Pro lyrics already have. */
function lyricToken(note: Element): string {
  const lyric = child(note, "lyric");
  const syllable = text(lyric, "text");
  const syllabic = text(lyric, "syllabic");
  return syllable && (syllabic === "begin" || syllabic === "middle") && !syllable.endsWith("-") ? `${syllable}-` : syllable;
}

export function parseMusicXml(xml: string, fallbackTitle = "Untitled", options: MusicXmlOptions = {}): LeadSheet {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const root = doc.documentElement;
  if (doc.getElementsByTagName("parsererror").length || !root) throw new Error("That file isn't readable XML.");
  if (root.tagName !== "score-partwise") throw new Error("Only part-wise MusicXML is supported (the usual export).");
  const parts = kids(root, "part");
  if (!parts.length) throw new Error("The file has no music in it.");

  const title = text(root, "work work-title") || text(root, "movement-title") || fallbackTitle;
  const composer =
    [...root.getElementsByTagName("creator")].find((c) => c.getAttribute("type") === "composer")?.textContent?.trim() ?? "";
  const partList = child(root, "part-list");
  const available: MusicXmlPart[] = parts.map((part, index) => {
    const id = part.getAttribute("id") ?? String(index + 1);
    const listed = partList && kids(partList, "score-part").find((item) => item.getAttribute("id") === id);
    const notes = [...part.getElementsByTagName("note")].filter((note) => (text(note, "staff") || "1") === "1" && child(note, "pitch") && !child(note, "cue"));
    return { id, name: text(listed || null, "part-name") || `Part ${index + 1}`, voices: [...new Set(notes.map((note) => text(note, "voice") || "1"))], notes: notes.length };
  });
  const selected = options.partId ? available.find((part) => part.id === options.partId) : available.find((part) => part.notes > 0);
  if (!selected) throw new Error(options.partId ? "The selected melody part is missing." : "No melody notes found in the score.");
  const melodyPart = parts[available.indexOf(selected)];
  const voice = options.voice ?? selected.voices[0] ?? "1";
  if (!selected.voices.includes(voice)) throw new Error("The selected melody voice has no notes.");
  const explicitAcc = melodyPart.getElementsByTagName("accidental").length > 0;
  const raw = readPart(melodyPart, voice);
  const warnings: string[] = [];
  if (selected.voices.length > 1) warnings.push(`Only voice ${voice} of ${selected.name} is used for the melody.`);
  if (melodyPart.getElementsByTagName("grace").length || melodyPart.getElementsByTagName("cue").length)
    warnings.push("Grace and cue notes are omitted from practice scoring.");
  if (melodyPart.getElementsByTagName("transpose").length)
    warnings.push("This part contains instrument transposition. Check the sounding range before importing; the reader uses guitar octave notation.");

  const { capo: capoFret, open } = extractTuningAndCapo(root, raw[0]?.attributes ?? []);
  const openStrings = open?.length === 6 ? open : OPEN_STRINGS;
  let fifths = 0;
  let minor = false;
  let firstKey: string | null = null;
  let currentKey = "";
  let time = "4/4";
  let firstTime: string | null = null;
  let octaveUp = 0;
  const userOctaveShift =
    typeof options.octaveShift === "number" && Number.isInteger(options.octaveShift)
      ? Math.max(-2, Math.min(2, options.octaveShift))
      : 0;
  let tempo: number | null = null;
  let beatPos = 0;
  let openVolta: { label: string; numbers: number[] } | null = null;
  const bars: ReadingBar[] = [];
  const barNumbers: string[] = [];

  let tiedMidi: number | null = null; // a note held on, also over the bar line
  raw.forEach((rb, mi) => {
    const bar: ReadingBar = { barIndex: mi, chordSymbols: [], chordBeats: [], notes: [] };
    const div = rb.divisions;

    for (const a of rb.attributes) {
      const key = child(a, "key");
      if (key) {
        fifths = Math.max(-7, Math.min(7, Math.round(num(key, "fifths") ?? 0)));
        minor = text(key, "mode") === "minor";
        const spec = keySpec(fifths, minor);
        if (firstKey === null) firstKey = spec;
        else if (spec !== currentKey) bar.keyChange = spec;
        currentKey = spec;
      }
      const t = child(a, "time");
      if (t && num(t, "beats")) {
        const unit = num(t, "beat-type") ?? 4;
        const next = `${num(t, "beats")}/${unit > 0 ? unit : 4}`;
        if (firstTime === null) firstTime = next;
        else if (next !== time) bar.timeChange = next;
        time = next;
      }
      const clef = child(a, "clef");
      if (clef && (!clef.getAttribute("number") || clef.getAttribute("number") === "1"))
        octaveUp = num(clef, "clef-octave-change") === -1 ? 1 : 0;
    }
    const sig = signature(fifths);

    // barlines: repeats, endings, double and final bars
    for (const b of rb.barlines) {
      const loc = b.getAttribute("location") ?? "right";
      const style = text(b, "bar-style");
      const repeat = child(b, "repeat");
      if (repeat?.getAttribute("direction") === "forward") bar.repeatStart = true;
      if (repeat?.getAttribute("direction") === "backward") bar.repeatEnd = Number(repeat.getAttribute("times") ?? 2) || 2;
      if (loc === "right" && !repeat) {
        if (style === "light-light") bar.barline = "double";
        if (style === "light-heavy") bar.barline = "final";
      }
      const ending = child(b, "ending");
      if (ending) {
        const numbers = (ending.getAttribute("number") ?? "1").split(/[ ,]+/).map(Number).filter((n) => n > 0);
        const type = ending.getAttribute("type");
        if (type === "start") {
          openVolta = { label: ending.textContent?.trim() || `${numbers.join(", ")}.`, numbers };
          bar.volta = { ...openVolta, begin: true, end: false, closed: false };
        } else if ((type === "stop" || type === "discontinue") && openVolta) {
          bar.volta = { ...openVolta, begin: bar.volta?.begin ?? false, end: true, closed: type === "stop" };
          openVolta = null;
        }
      }
      if (child(b, "segno")) (bar.jumps ??= []).push({ kind: "segno", text: "" });
      if (child(b, "coda")) (bar.jumps ??= []).push({ kind: "coda", text: "" });
    }
    if (openVolta && !bar.volta) bar.volta = { ...openVolta, begin: false, end: false, closed: false };

    // directions: rehearsal marks, tempo, jumps
    const addJump = (kind: JumpKind, label: string) => {
      bar.jumps ??= [];
      const existing = bar.jumps.find((j) => j.kind === kind);
      if (existing) existing.text ||= label;
      else bar.jumps.push({ kind, text: label });
    };
    let codaSign = false;
    for (const { el } of rb.directions) {
      for (const dt of kids(el, "direction-type")) {
        const reh = text(dt, "rehearsal");
        if (reh) bar.section = reh;
        const words = text(dt, "words");
        const kind = words ? jumpOf(words) : null;
        if (kind) addJump(kind, words);
        if (child(dt, "segno")) addJump("segno", "");
        if (child(dt, "coda")) codaSign = true;
        const met = child(dt, "metronome");
        const perMinute = met ? markedTempo(text(met, "per-minute")) : null;
        if (met && perMinute) bar.tempo = Math.round(perMinute * (UNIT_BEATS[text(met, "beat-unit")] ?? 1) * (child(met, "beat-unit-dot") ? 1.5 : 1));
      }
      const sound = child(el, "sound");
      if (sound) {
        const played = Number(sound.getAttribute("tempo"));
        if (played > 0 && Number.isFinite(played)) bar.tempo ??= Math.round(played);
        if (sound.getAttribute("dacapo") === "yes") addJump("dc", "D.C.");
        if (sound.getAttribute("dalsegno")) addJump("ds", "D.S.");
        if (sound.getAttribute("tocoda")) addJump("toCoda", "To Coda");
        if (sound.getAttribute("fine")) addJump("fine", "Fine");
        if (sound.getAttribute("segno")) addJump("segno", "");
        if (sound.getAttribute("coda")) codaSign = true;
      }
    }
    if (codaSign && !bar.jumps?.some((j) => j.kind === "toCoda")) addJump("coda", "");
    if (bar.tempo !== undefined) tempo ??= bar.tempo;

    // notes
    const state = new Map<string, string>();
    let first = true; // of the bar's notes
    for (const rn of rb.notes) {
      const el = rn.el;
      const beats = rn.dur / div;
      const tm = child(el, "time-modification");
      const notations = kids(el, "notations");
      const inNotations = (name: string) => notations.flatMap((n) => [...n.getElementsByTagName(name)]);
      const tuplet = tm
        ? {
            actual: num(tm, "actual-notes") || 3,
            normal: num(tm, "normal-notes") || 2,
            edge: (inNotations("tuplet")[0]?.getAttribute("type") ?? undefined) as "start" | "stop" | undefined,
          }
        : undefined;
      const type = TYPE_DUR[text(el, "type")];
      const plainBeats = tuplet ? (beats * tuplet.actual) / tuplet.normal : beats;
      const nearest = BY_BEATS.reduce((a, b) => (Math.abs(b[0] - plainBeats) < Math.abs(a[0] - plainBeats) ? b : a));
      const measureRest = rn.rest && child(el, "rest")?.getAttribute("measure") === "yes";
      const top = rn.pitches.reduce<RawNote["pitches"][number] | null>((a, p) => (!a || p.written > a.written ? p : a), null);

      const note: ReadingNote = {
        rest: rn.rest,
        midi: 0,
        vexKey: "b/4",
        accidental: null,
        duration: measureRest ? "w" : type ?? nearest[1],
        dotted: measureRest ? false : type ? kids(el, "dot").length > 0 : nearest[2],
        startBeat: beatPos + rn.pos / div,
        durationBeats: beats,
        string: 0,
        fret: 0,
        tuplet,
      };

      if (rn.rest) tiedMidi = null; // a tie does not reach over a rest
      if (!rn.rest && top) {
        // the practised note is the top of a chord: its own string, fret, tie and accidental, not the lowest note's
        const own = top.el;
        const ownNotations = kids(own, "notations");
        const octave = top.octave + octaveUp + userOctaveShift;
        const acc = accStr(top.alter);
        note.midi = top.written + 12 * (octaveUp + userOctaveShift) - 12;
        note.vexKey = `${top.step.toLowerCase()}${acc}/${octave}`;
        const tieToNext =
          kids(own, "tie").some((c) => c.getAttribute("type") === "start") || ownNotations.flatMap((n) => [...n.getElementsByTagName("tied")]).some((c) => c.getAttribute("type") === "start");
        if (tieToNext) note.tieToNext = true;
        const letterKey = `${top.step}${octave}`;
        if (explicitAcc) note.accidental = ACCIDENTAL[text(own, "accidental")] ?? null;
        else if (tiedMidi !== note.midi) {
          const current = state.get(letterKey) ?? sig[top.step] ?? "";
          if (acc !== current) note.accidental = (acc === "" ? "n" : acc) as ReadingNote["accidental"];
        }
        // Held over the bar line it needs no sign of its own, and gives none to what follows in the new bar
        if (!first || tiedMidi !== note.midi) state.set(letterKey, acc);
        tiedMidi = tieToNext ? note.midi : null;
        first = false;

        const slur: ReadingNote["slur"] = {};
        for (const s of inNotations("slur")) {
          const n = Number(s.getAttribute("number") ?? 1);
          if (s.getAttribute("type") === "start") slur.start = n;
          if (s.getAttribute("type") === "stop") slur.stop = n;
        }
        if (slur.start !== undefined || slur.stop !== undefined) note.slur = slur;

        const wavy = inNotations("wavy-line").map((w) => w.getAttribute("type"));
        const single = wavy.includes("single"); // vibrato on just this note
        const starts = single || wavy.includes("start");
        const stops = single || wavy.includes("stop");
        if (starts || stops) note.vibrato = starts && stops ? "both" : starts ? "start" : "stop";

        const technical = ownNotations.map((n) => child(n, "technical")).find((t) => t && child(t, "string") && child(t, "fret")) ?? null;
        const s = num(technical, "string");
        const f = num(technical, "fret");
        if (userOctaveShift === 0 && s !== null && f !== null && s >= 1 && s <= 6) {
          note.string = s - 1;
          // With a capo the tab counts frets from it; the neck on screen counts them from the nut.
          note.fret = capoFret > 0 && note.midi === openStrings[s - 1] + f + capoFret ? f + capoFret : f;
        } else note.fret = -1; // fingered below

        const noteLyric = lyricToken(el) || lyricToken(own);
        if (noteLyric) note.lyric = noteLyric;
      }
      bar.notes.push(note);
    }

    const length = rb.length / div;
    if (!bar.notes.length) {
      const [b, t] = time.split("/").map(Number);
      const len = length > 0 ? length : (b * 4) / t;
      bar.notes.push({ rest: true, midi: 0, vexKey: "b/4", accidental: null, duration: "w", dotted: false, startBeat: beatPos, durationBeats: len, string: 0, fret: 0 });
      bar.beats = len;
    } else bar.beats = length;
    bar.chordSymbols = rb.harmony.map((h) => h.symbol);
    bar.chordBeats = rb.harmony.map((h) => h.pos / div);
    bars.push(bar);
    barNumbers.push(rb.m.getAttribute("number") ?? String(mi + 1));
    beatPos += bar.beats;
  });

  if (!bars.some((b) => b.notes.some((n) => !n.rest))) throw new Error("No melody notes found in the selected part and voice.");
  finger(bars);

  // A slur joining two notes of the same pitch is a held note: some exports write ties that way.
  const sounding = bars.flatMap((b) => b.notes.filter((n) => !n.rest));
  sounding.forEach((n, k) => {
    const next = sounding[k + 1];
    if (next && n.slur?.start !== undefined && next.slur?.stop === n.slur.start && next.midi === n.midi && Math.abs(n.startBeat + n.durationBeats - next.startBeat) < 1e-6) {
      n.tieToNext = true;
      delete n.slur.start;
      delete next.slur.stop;
    }
  });

  // A chords part: its voicings back the melody, and name the chords when the file has no symbols.
  const comp: CompEvent[] = [];
  const chordPart = parts.find((p) => p !== melodyPart && p.getElementsByTagName("chord").length > 0);
  if (chordPart) {
    const cOctaveUp = [...chordPart.getElementsByTagName("clef-octave-change")].some((c) => c.textContent?.trim() === "-1") ? 1 : 0;
    readPart(chordPart).forEach((rb, mi) => {
      if (mi >= bars.length) return;
      let open: CompEvent | null = null;
      for (const rn of rb.notes) {
        const midis = rn.pitches.map((p) => p.written + 12 * cOctaveUp - 12);
        const tiedOn = kids(rn.el, "tie").some((t) => t.getAttribute("type") === "stop");
        if (rn.rest) open = null;
        else if (tiedOn && open && open.midis.join() === midis.join()) open.dur += rn.dur / rb.divisions;
        else comp.push((open = { bar: mi, beat: rn.pos / rb.divisions, dur: rn.dur / rb.divisions, midis }));
      }
    });
  }
  const hasSymbols = bars.some((b) => b.chordSymbols.length);
  if (!hasSymbols && comp.length) {
    let last = "";
    for (const c of comp) {
      const name = nameVoicing(c.midis, fifths < 0);
      if (!name || name === last) continue;
      last = name;
      bars[c.bar].chordSymbols.push(name);
      bars[c.bar].chordBeats!.push(c.beat);
    }
  }

  // Extract bar-level lyrics from the active melody part or the first part that carries <lyric> tags.
  const lyricPart = melodyPart.getElementsByTagName("lyric").length
    ? melodyPart
    : parts.find((p) => p.getElementsByTagName("lyric").length > 0);
  if (lyricPart) {
    const measures = kids(lyricPart, "measure");
    // one singer's words: the melody's own voice when it has any, else the first voice that does
    const singer = (note: Element) => `${text(note, "staff") || "1"}:${text(note, "voice") || "1"}`;
    const sung = [...lyricPart.getElementsByTagName("note")].filter((note) => child(note, "lyric")).map(singer);
    const line = lyricPart === melodyPart && sung.includes(`1:${voice}`) ? `1:${voice}` : sung[0];
    measures.forEach((m, mi) => {
      if (mi >= bars.length) return;
      const partsText: string[] = [];
      for (const note of kids(m, "note")) {
        if (singer(note) !== line) continue;
        const t = lyricToken(note);
        if (t) partsText.push(t);
      }
      if (partsText.length) {
        // Rejoin hyphenated syllables ("la-" + "dy" -> "lady") cleanly for campfire reading
        const joined = partsText.reduce((acc, tok) => (!acc ? tok : acc.endsWith("-") ? `${acc.slice(0, -1)}${tok}` : `${acc} ${tok}`), "");
        bars[mi].lyrics = joined;
      }
    });
  }

  const pitches = bars.flatMap((bar) => bar.notes.filter((note) => !note.rest).map((note) => note.midi));
  const range = pitches.reduce<[number, number]>(([low, high], midi) => [Math.min(low, midi), Math.max(high, midi)], [Infinity, -Infinity]);
  const hasChords = bars.some((bar) => bar.chordSymbols.some((symbol) => symbol !== "N.C."));

  // Detect scores whose key signature was left at unset default C major (0 accidentals) with
  // naive sharp-only accidentals (common in older GP/MIDI exports) and normalize to the true key.
  if ((firstKey ?? "C") === "C" && !bars.some((b) => b.keyChange) && pitches.length >= 6) {
    const allNotes = bars.flatMap((b) => b.notes.filter((n) => !n.rest));
    const hasFlats = allNotes.some((n) => /^[a-g]b\//.test(n.vexKey));
    const sharpCount = allNotes.filter((n) => /^[a-g]#\//.test(n.vexKey)).length;
    const accBefore = allNotes.filter((n) => n.accidental !== null).length;

    let inferred: { fifths: number; mode: "major" | "minor" } | null = null;
    if (hasChords) {
      const chordList = bars.flatMap((b) => b.chordSymbols.filter((s) => s !== "N.C."));
      const guess = inferKeyFromChords(chordList);
      if (guess && guess.fifths !== 0) {
        const spec = keySpec(guess.fifths, guess.mode === "minor");
        const noteCheck = inferKeyFromNotes(pitches, spec);
        const testAcc = countAccidentalsInKey(bars, spec, guess.fifths);
        const heavyClutter = accBefore >= 4 && accBefore / allNotes.length >= 0.2 && testAcc <= accBefore * 0.45;
        const sharpOnlyFlatKey = guess.fifths < 0 && !hasFlats && sharpCount >= 3 && testAcc < accBefore;
        if (noteCheck.fit > noteCheck.cFit + 0.1 && (heavyClutter || sharpOnlyFlatKey)) {
          inferred = guess;
        }
      }
    } else if (!hasFlats && sharpCount >= 3) {
      const guess = inferKeyFromNotes(pitches);
      if (guess.fifths !== 0 && guess.fit >= 0.85 && guess.fit - guess.cFit >= 0.18) {
        inferred = { fifths: guess.fifths, mode: guess.key.mode };
      }
    }

    if (inferred) {
      const spec = keySpec(inferred.fifths, inferred.mode === "minor");
      firstKey = spec;
      if (inferred.fifths < 0 && hasChords) {
        for (const bar of bars) {
          bar.chordSymbols = bar.chordSymbols.map((sym) => (/(^|\/)[ACDFG]#/.test(sym) ? respellChordFlats(sym) : sym));
        }
      }
      respellBarsInKey(bars, spec, inferred.fifths);
    }
  }

  const { tuning, capo, isStandardTuning } = extractTuningAndCapo(root, raw[0]?.attributes ?? []);
  if (!isStandardTuning || capo > 0) {
    if (!isStandardTuning && tuning) warnings.push(capo > 0 ? `Tuning: ${tuning} (Capo ${capo})` : `Tuning: ${tuning}`);
    else if (capo > 0) warnings.push(tuning ? `Tuning: ${tuning} (Capo ${capo})` : `Capo ${capo}`);
  }
  if (!hasChords) warnings.push("No chord symbols were found. Chord-change exercises will not be generated.");
  if (range[0] < 40 || range[1] > 88) warnings.push("Some melody notes lie outside the usual guitar range; check the selected part and octave.");

  return {
    id: `${title}-${composer}-${bars.length}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    title,
    composer,
    keySignature: firstKey ?? "C",
    timeSignature: firstTime ?? "4/4",
    tempo,
    bars,
    barNumbers,
    comp,
    chordsFromVoicings: !hasSymbols && comp.length > 0,
    source: {
      parts: available,
      partId: selected.id,
      partName: selected.name,
      voice,
      range,
      hasChords,
      warnings,
      ...(tuning !== undefined ? { tuning } : {}),
      ...(capo > 0 ? { capo } : {}),
      isStandardTuning,
      ...(userOctaveShift !== 0 ? { octaveShift: userOctaveShift } : {}),
    },
  };
}

/**
 * In string order, not pitch order: in Nashville tuning the fourth string sounds above the second, and a
 * sixth string can be as high as the first. Line 1 is the lowest line; only strings that fall all the way were numbered from the top.
 */
function topStringFirst(byLine: readonly number[]): number[] {
  const falls = byLine.length > 1 && byLine.every((midi, i) => i === 0 || midi < byLine[i - 1]);
  return falls ? [...byLine] : [...byLine].reverse();
}

function extractTuningAndCapo(
  root: Element,
  firstBarAttrs: Element[],
): { tuning?: string; capo: number; isStandardTuning: boolean; open?: number[] } {
  const tuningMidis: number[] = [];
  const tuningSpelled: string[] = [];
  let capo = 0;

  for (const a of firstBarAttrs) {
    const detailsList = kids(a, "staff-details");
    const sd =
      detailsList.find((d) => !d.getAttribute("number") || d.getAttribute("number") === "1") ?? detailsList[0] ?? null;
    if (sd) {
      if (!tuningMidis.length) {
        const tunings = kids(sd, "staff-tuning")
          .map((st, idx) => ({ st, line: Number(st.getAttribute("line") ?? idx + 1) || idx + 1 }))
          .sort((x, y) => x.line - y.line);
        for (const { st } of tunings) {
          const step = text(st, "tuning-step");
          const alter = Math.round(num(st, "tuning-alter") ?? 0);
          const octave = num(st, "tuning-octave");
          if (STEP_PC[step] === undefined || octave === null || !Number.isInteger(octave)) continue;
          tuningMidis.push((octave + 1) * 12 + STEP_PC[step] + alter);
          tuningSpelled.push(step + accStr(alter));
        }
      }
      if (capo === 0) {
        const sdCapo = num(sd, "capo");
        if (sdCapo !== null && sdCapo > 0) capo = Math.round(sdCapo);
      }
    }
    if (capo === 0) {
      const attrCapo = num(a, "capo");
      if (attrCapo !== null && attrCapo > 0) capo = Math.round(attrCapo);
    }
  }

  let miscTuning: string | undefined;
  const idEl = child(root, "identification");
  const misc = idEl ? child(idEl, "miscellaneous") : null;
  if (misc) {
    for (const field of kids(misc, "miscellaneous-field")) {
      const name = (field.getAttribute("name") ?? "").trim().toLowerCase();
      const value = field.textContent?.trim() ?? "";
      if (!value) continue;
      if ((name === "tuning" || name === "guitar-tuning") && !tuningMidis.length && !miscTuning) {
        const parts = value.split(/\s+/);
        if (parts.length >= 4 && parts.every((p) => /^\d+$/.test(p))) {
          const parsed = describeGuitarTuning(parts.map(Number));
          if (parsed) miscTuning = parsed.tuning;
        } else {
          miscTuning = value;
        }
      } else if ((name === "capo" || name === "capo-fret" || name === "guitar-capo") && capo === 0) {
        const parsedCapo = Number(value);
        if (Number.isFinite(parsedCapo) && parsedCapo > 0) capo = Math.round(parsedCapo);
      }
    }
  }

  if (tuningMidis.length > 0) {
    const described = describeGuitarTuning(tuningMidis, tuningSpelled);
    if (described) return { tuning: described.tuning, capo, isStandardTuning: described.isStandardTuning, open: topStringFirst(tuningMidis) };
  }
  if (miscTuning !== undefined) {
    return {
      tuning: miscTuning,
      capo,
      isStandardTuning: miscTuning.toLowerCase() === "standard",
    };
  }
  return { capo, isStandardTuning: true };
}

/** String and fret for notes the file didn't finger: low on the neck, close to the last one. */
function finger(bars: ReadingBar[]) {
  let prev: { string: number; fret: number } | null = null;
  for (const bar of bars)
    for (const n of bar.notes) {
      if (n.rest) continue;
      if (n.fret >= 0) {
        prev = { string: n.string, fret: n.fret };
        continue;
      }
      let options: { string: number; fret: number }[] = [];
      for (let shift = 0; !options.length && shift <= 24; shift += 12)
        for (const sign of shift ? [1, -1] : [1])
          for (let s = 0; s < 6; s++) {
            const fret = n.midi + sign * shift - OPEN_MIDI[s];
            if (fret >= 0 && fret <= 15) options.push({ string: s, fret });
          }
      if (!options.length) options = [{ string: 0, fret: 0 }];
      const cost = (o: { string: number; fret: number }) =>
        (o.fret > 10 ? 6 : 0) + (prev ? Math.abs(o.fret - prev.fret) + (o.string === prev.string ? 0.5 : 0) + 0.2 * Math.abs(o.string - prev.string) : o.fret * 0.3);
      const best = options.reduce((a, b) => (cost(b) < cost(a) ? b : a));
      n.string = best.string;
      n.fret = best.fret;
      prev = best;
    }
}

function parseSpelledPitch(name: string, writtenMidi: number): { step: string; alter: number; octave: number } {
  const step = name[0].toUpperCase();
  let alter = 0;
  for (const ch of name.slice(1)) {
    if (ch === "#" || ch === "♯") alter++;
    else if (ch === "b" || ch === "♭") alter--;
  }
  const octave = Math.round((writtenMidi - (STEP_PC[step] ?? 0) - alter) / 12) - 1;
  return { step, alter, octave };
}

function activeChordInBar(bar: ReadingBar, relBeat: number, fallback: Chord | null): Chord | null {
  if (!bar.chordSymbols.length) return fallback;
  let current = fallback;
  const beats = bar.beats ?? 4;
  bar.chordSymbols.forEach((sym, i) => {
    const at = bar.chordBeats?.[i] ?? (i * beats) / bar.chordSymbols.length;
    if (at <= relBeat + 1e-6) {
      const parsed = parseChord(sym);
      if (parsed) current = parsed;
    }
  });
  return current;
}

function countAccidentalsInKey(bars: ReadingBar[], keySpec: string, fifths: number): number {
  const scale = scaleFromKeySignature(keySpec);
  const sig = signature(fifths);
  let count = 0;
  let chord: Chord | null = null;
  let tiedMidi: number | null = null;
  for (const bar of bars) {
    const state = new Map<string, string>();
    const barStart = bar.notes[0]?.startBeat ?? 0;
    for (const [at, note] of bar.notes.entries()) {
      if (note.rest) {
        tiedMidi = null;
        continue;
      }
      const tiedIn = tiedMidi === note.midi;
      chord = activeChordInBar(bar, note.startBeat - barStart, chord);
      const written = note.midi + 12;
      const { step, alter, octave } = parseSpelledPitch(spellInChord(chord, scale, note.midi, fifths < 0), written);
      const acc = accStr(alter);
      const key = `${step}${octave}`;
      if (!tiedIn) {
        const current = state.get(key) ?? sig[step] ?? "";
        if (acc !== current) count++;
      }
      if (at > 0 || !tiedIn) state.set(key, acc);
      tiedMidi = note.tieToNext ? note.midi : null;
    }
  }
  return count;
}

function respellBarsInKey(bars: ReadingBar[], keySpec: string, fifths: number): void {
  const scale = scaleFromKeySignature(keySpec);
  const sig = signature(fifths);
  let chord: Chord | null = null;
  let tiedMidi: number | null = null;
  for (const bar of bars) {
    const state = new Map<string, string>();
    const barStart = bar.notes[0]?.startBeat ?? 0;
    for (const [at, note] of bar.notes.entries()) {
      if (note.rest) {
        tiedMidi = null;
        continue;
      }
      const tiedIn = tiedMidi === note.midi;
      chord = activeChordInBar(bar, note.startBeat - barStart, chord);
      const written = note.midi + 12;
      const { step, alter, octave } = parseSpelledPitch(spellInChord(chord, scale, note.midi, fifths < 0), written);
      const acc = accStr(alter);
      const key = `${step}${octave}`;
      note.vexKey = `${step.toLowerCase()}${acc}/${octave}`;
      if (tiedIn) {
        note.accidental = null;
      } else {
        const current = state.get(key) ?? sig[step] ?? "";
        note.accidental = acc !== current ? ((acc === "" ? "n" : acc) as ReadingNote["accidental"]) : null;
      }
      if (at > 0 || !tiedIn) state.set(key, acc);
      tiedMidi = note.tieToNext ? note.midi : null;
    }
  }
}

export async function loadTuneFile(file: File): Promise<{ xml: string; name: string }> {
  if (file.size > 20 * 1024 * 1024) throw new Error("Choose a score file smaller than 20 MB.");
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const name = file.name.replace(/\.(musicxml|xml|mxl|gp)$/i, "");
  if (head[0] === 0x50 && head[1] === 0x4b) {
    const entries = await unzip(buf);
    const gpif = entries.get("Content/score.gpif");
    if (gpif) {
      const gpifXml = new TextDecoder().decode(await gpif());
      return { xml: gpifToMusicXml(gpifXml, name), name };
    }
    const container = entries.get("META-INF/container.xml");
    let path: string | undefined;
    if (container) {
      const xml = new TextDecoder().decode(await container());
      const doc = new DOMParser().parseFromString(xml, "application/xml");
      path = [...doc.getElementsByTagName("rootfile")].map((root) => root.getAttribute("full-path")).find((value): value is string => Boolean(value));
    }
    path ??= [...entries.keys()].find((n) => !n.startsWith("META-INF") && /\.(xml|musicxml)$/i.test(n));
    const entry = path ? entries.get(path) : undefined;
    if (!entry) throw new Error("No score found inside that archive.");
    return { xml: new TextDecoder().decode(await entry()), name };
  }
  if (/\.gp(3|4|5|x)?$/i.test(file.name)) {
    throw new Error("Only Guitar Pro 7/8 (.gp) files are supported directly. Older .gp5/.gpx files can be exported to MusicXML from MuseScore or TuxGuitar.");
  }
  return { xml: new TextDecoder().decode(buf), name };
}
