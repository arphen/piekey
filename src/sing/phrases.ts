import { mod } from "../musicTheory";
import { windowAt } from "../song/fingering";
import { parseChord } from "../song/harmony";
import { voiceChords } from "../song/voicings";
import type { LeadSheet, MusicXmlPart } from "../tunes/musicxml";
import type { Timeline, Voice } from "../tunes/order";
import { transposeKey, transposeChord } from "../tunes/campfire";

export interface VocalPhrase {
  index: number;
  startBeat: number;
  endBeat: number;
  firstTarget: number;
  lastTarget: number;
  barStart: number; // 1-based display bar index
  barEnd: number;
  section: string | null;
  text: string;
  noteIndices: number[];
}

export interface VocalChordMark {
  beat: number;
  symbol: string;
}

export interface VocalSectionMark {
  beat: number;
  barIndex: number;
  label: string;
}

const VOCAL_NAME_RE = /\b(vocal|vocals|voice|sing|singer|lyric|lyrics|vox|voz|canto|gesang|stimme|chant|melody)\b/i;
/** Of those names, the ones that say voice: a guitar part is often called Melody too. */
const VOICE_NAME_RE = /\b(vocal|vocals|voice|sing|singer|lyric|lyrics|vox|voz|canto|gesang|stimme|chant)\b/i;
const BACKING_VOCAL_RE = /\b(backing|coro|harmony|choir|bgv|bv)\b/i;

/**
 * Pick the best vocal part ID from a MusicXML score:
 * 1. A part that actually carries <lyric> tags (preferring non-backing vocals).
 * 2. A part whose name indicates vocals (preferring lead vocals over backing).
 * 3. Null to fall back to the default melody part.
 */
export function findVocalPartId(xml: string, parts: readonly MusicXmlPart[]): string | null {
  if (!parts.length) return null;

  // Quick check for <lyric> tags inside each <part id="...">
  const partsWithLyrics = new Set<string>();
  try {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    for (const partEl of [...doc.getElementsByTagName("part")]) {
      const id = partEl.getAttribute("id");
      if (id && partEl.getElementsByTagName("lyric").length > 0) {
        partsWithLyrics.add(id);
      }
    }
  } catch {
    // fallback to name heuristics
  }

  const lyricParts = parts.filter((p) => partsWithLyrics.has(p.id) && p.notes > 0);
  if (lyricParts.length) {
    const leadLyric = lyricParts.find((p) => !BACKING_VOCAL_RE.test(p.name));
    return (leadLyric ?? lyricParts[0]).id;
  }

  const namedVocals = parts.filter((p) => VOCAL_NAME_RE.test(p.name) && p.notes > 0);
  if (namedVocals.length) {
    const leadVocal = namedVocals.find((p) => !BACKING_VOCAL_RE.test(p.name));
    return (leadVocal ?? namedVocals[0]).id;
  }

  return null;
}

/**
 * How far a vocal part's notes have to be raised to sound as sung. The importer reads every part as
 * guitar music, which sounds an octave below where it is written; Piekey's own Guitar Pro conversion
 * and hand-made guitar scores are written that way too. A notation program writes a voice where it
 * sounds, unless its clef or transposition says otherwise.
 */
export function vocalOctaveShift(xml: string, partId: string, parts: readonly MusicXmlPart[]): number {
  if (!/<software>/i.test(xml)) return 0;
  try {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const part = [...doc.getElementsByTagName("part")].find((el) => el.getAttribute("id") === partId);
    if (!part) return 0;
    const sung = part.getElementsByTagName("lyric").length > 0 || VOICE_NAME_RE.test(parts.find((p) => p.id === partId)?.name ?? "");
    // Some programs write these out even when they change nothing
    const written = ["chromatic", "octave-change", "clef-octave-change"].some((tag) => [...part.getElementsByTagName(tag)].some((el) => Number(el.textContent) !== 0));
    return sung && !written ? 12 : 0;
  } catch {
    return 0;
  }
}

/** Join per-note lyric tokens into a readable phrase line ("Hel-" + "lo" -> "Hello"). */
export function joinSyllables(tokens: readonly (string | undefined)[]): string {
  let out = "";
  for (const raw of tokens) {
    const tok = raw?.trim();
    if (!tok) continue;
    if (!out) out = tok;
    else if (out.endsWith("-")) out = `${out.slice(0, -1)}${tok}`;
    else out = `${out} ${tok}`;
  }
  return out.replace(/-$/, "");
}

export interface LyricSyllable {
  text: string;
  wordEnd: boolean; // a space follows
  from: number; // beats: lights up from here
  to: number; // to here, held through any notes that carry no syllable of their own
}

/** The line's syllables with when each is sung, for lighting them as the music passes. Empty without per-note lyrics. */
export function phraseSyllables(tl: Pick<Timeline, "targets">, phrase: VocalPhrase): LyricSyllable[] {
  const out: LyricSyllable[] = [];
  for (const i of phrase.noteIndices) {
    const t = tl.targets[i];
    const token = t.lyric?.trim();
    const last = out[out.length - 1];
    if (!token) {
      if (last) last.to = t.t + t.dur;
      continue;
    }
    const joins = token.length > 1 && token.endsWith("-");
    out.push({ text: joins ? token.slice(0, -1) : token, wordEnd: !joins, from: t.t, to: t.t + t.dur });
  }
  if (out.length) out[out.length - 1].wordEnd = true;
  return out;
}

const PHRASE_REST_GAP_BEATS = 1.5;
/** A shorter breath also ends a line once the line is long enough to be one. */
const BREATH_GAP_BEATS = 0.45;
const LINE_BEATS = 6;
const LINE_NOTES = 5;
const MAX_PHRASE_NOTES = 18;
const MAX_PHRASE_BEATS = 14;

/** Group timeline targets into singable lyrical phrases (split on rests, section changes, or length). */
export function buildVocalPhrases(sheet: LeadSheet, tl: Timeline): VocalPhrase[] {
  if (!tl.targets.length) return [];

  const barSection = new Map<number, string>();
  sheet.bars.forEach((b, idx) => {
    if (b.section) barSection.set(idx, b.section);
  });

  const phrases: VocalPhrase[] = [];
  let group: number[] = [];

  const flush = () => {
    if (!group.length) return;
    const firstIdx = group[0];
    const lastIdx = group[group.length - 1];
    const first = tl.targets[firstIdx];
    const last = tl.targets[lastIdx];
    const tokens = group.map((idx) => tl.targets[idx].lyric);
    let text = joinSyllables(tokens);
    // Fallback to bar-level lyrics if note-level lyrics weren't attached
    if (!text) {
      const seenBars = new Set<number>();
      const barLyrics: string[] = [];
      for (const idx of group) {
        const bi = tl.targets[idx].bar;
        if (!seenBars.has(bi)) {
          seenBars.add(bi);
          const bl = sheet.bars[bi]?.lyrics?.trim();
          if (bl) barLyrics.push(bl);
        }
      }
      text = barLyrics.join(" ");
    }
    let section: string | null = null;
    for (let bi = first.bar; bi >= 0; bi--) {
      const sec = barSection.get(bi);
      if (sec) {
        section = sec;
        break;
      }
    }
    phrases.push({
      index: phrases.length,
      startBeat: first.t,
      endBeat: last.t + last.dur,
      firstTarget: firstIdx,
      lastTarget: lastIdx,
      barStart: first.bar + 1,
      barEnd: last.bar + 1,
      section,
      text,
      noteIndices: group,
    });
    group = [];
  };

  for (let i = 0; i < tl.targets.length; i++) {
    const cur = tl.targets[i];
    if (group.length > 0) {
      const prev = tl.targets[group[group.length - 1]];
      const first = tl.targets[group[0]];
      const gap = cur.t - (prev.t + prev.dur);
      const enteredNewSection = cur.bar !== prev.bar && barSection.has(cur.bar);
      const sungBeats = prev.t + prev.dur - first.t;
      const midWord = Boolean(prev.lyric?.trim().endsWith("-"));
      if (
        gap >= PHRASE_REST_GAP_BEATS ||
        enteredNewSection ||
        (gap >= BREATH_GAP_BEATS && sungBeats >= LINE_BEATS && group.length >= LINE_NOTES) ||
        ((group.length >= MAX_PHRASE_NOTES || sungBeats >= MAX_PHRASE_BEATS) && !midWord)
      ) {
        flush();
      }
    }
    group.push(i);
  }
  flush();

  return phrases;
}

/** Extract timeline-aligned chord symbols for the highway ruler. */
export function buildChordMarks(sheet: LeadSheet, tl: Timeline, transpose = 0): VocalChordMark[] {
  const flats = /b|^(F|Dm|Gm|Cm|Fm)$/.test(transposeKey(sheet.keySignature, transpose));
  const marks: VocalChordMark[] = [];
  for (const slot of tl.slots) {
    const bar = sheet.bars[slot.bar];
    if (!bar?.chordSymbols.length) continue;
    bar.chordSymbols.forEach((written, i) => {
      if (!written || written === "N.C.") return;
      const sym = transposeChord(written, transpose, flats);
      const offset =
        bar.chordBeats?.[i] ?? (bar.chordSymbols.length > 1 ? (i * slot.beats) / bar.chordSymbols.length : 0);
      const beat = slot.start + offset;
      const prev = marks[marks.length - 1];
      if (!prev || prev.symbol !== sym || beat - prev.beat >= 3.5) {
        marks.push({ beat, symbol: sym });
      }
    });
  }
  return marks;
}

/** Extract timeline-aligned rehearsal / section labels (Intro, Verse 1, Chorus...). */
export function buildSectionMarks(sheet: LeadSheet, tl: Timeline): VocalSectionMark[] {
  const marks: VocalSectionMark[] = [];
  for (const slot of tl.slots) {
    const sec = sheet.bars[slot.bar]?.section?.trim();
    if (sec) {
      marks.push({ beat: slot.start, barIndex: slot.bar, label: sec });
    }
  }
  return marks;
}

/**
 * Build a sing-ready Timeline from a LeadSheet + raw Timeline:
 * - Raises the melody alone by `melodyShift` (see `vocalOctaveShift`).
 * - Applies optional semitone transposition across melody, comping, and bass together.
 * - Synthesizes guitar comping voicings & warm root bass from chord symbols whenever the file lacks them,
 *   so every tune has a rich musical backing track to sing over.
 */
export function buildSingTimeline(sheet: LeadSheet, rawTl: Timeline, transposeSemitones = 0, melodyShift = 0): Timeline {
  const shift = Math.round(transposeSemitones);

  // Build fallback comping + root bass from chord symbols if needed
  let comp = rawTl.comp.map((c) => ({ ...c, midis: c.midis.map((m) => m + shift) }));
  let bass: Voice[] | undefined = rawTl.bass?.map((b) => ({ ...b, midi: b.midi + shift }));

  const rawChords: { t: number; dur: number; symbol: string }[] = [];
  for (const slot of rawTl.slots) {
    const bar = sheet.bars[slot.bar];
    if (!bar?.chordSymbols.length) continue;
    const count = bar.chordSymbols.length;
    for (let i = 0; i < count; i++) {
      const sym = bar.chordSymbols[i];
      if (!sym || sym === "N.C.") continue;
      const startOff = bar.chordBeats?.[i] ?? (i * slot.beats) / count;
      const nextOff = i + 1 < count ? (bar.chordBeats?.[i + 1] ?? ((i + 1) * slot.beats) / count) : slot.beats;
      rawChords.push({ t: slot.start + startOff, dur: Math.max(0.5, nextOff - startOff), symbol: sym });
    }
  }

  const parsedChords = rawChords
    .map((c) => ({ ...c, parsed: parseChord(c.symbol) }))
    .filter((c): c is { t: number; dur: number; symbol: string; parsed: NonNullable<ReturnType<typeof parseChord>> } => c.parsed !== null);

  if (comp.length === 0 && parsedChords.length > 0) {
    const voicings = voiceChords(parsedChords.map((c) => c.parsed), windowAt(2));
    comp = parsedChords.map((c, idx) => ({
      t: c.t,
      dur: c.dur,
      midis: voicings[idx].midis.map((m) => m + shift),
    }));
  }

  if ((!bass || bass.length === 0) && parsedChords.length > 0) {
    bass = parsedChords.map((c) => {
      const rootPc = mod(c.parsed.root + shift);
      // Place bass note in E1..Eb2 (MIDI 40..51)
      const midi = 40 + mod(rootPc - 4);
      return { t: c.t, dur: c.dur, midi };
    });
  }

  return {
    slots: rawTl.slots,
    targets: rawTl.targets.map((t) => ({ ...t, midi: t.midi + shift + melodyShift })),
    comp,
    total: rawTl.total,
    ...(bass ? { bass } : {}),
    ...(rawTl.guide ? { guide: rawTl.guide.map((g) => ({ ...g, midi: g.midi + shift })) } : {}),
  };
}
