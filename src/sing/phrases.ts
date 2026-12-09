import { mod } from "../musicTheory";
import { windowAt } from "../song/fingering";
import { parseChord } from "../song/harmony";
import { voiceChords } from "../song/voicings";
import type { LeadSheet, MusicXmlPart } from "../tunes/musicxml";
import type { Timeline, Voice } from "../tunes/order";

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

const PHRASE_REST_GAP_BEATS = 1.5;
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
      const spanBeats = cur.t + cur.dur - first.t;
      if (
        gap >= PHRASE_REST_GAP_BEATS ||
        enteredNewSection ||
        group.length >= MAX_PHRASE_NOTES ||
        (spanBeats > MAX_PHRASE_BEATS && gap >= 0.45)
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
export function buildChordMarks(sheet: LeadSheet, tl: Timeline): VocalChordMark[] {
  const marks: VocalChordMark[] = [];
  for (const slot of tl.slots) {
    const bar = sheet.bars[slot.bar];
    if (!bar?.chordSymbols.length) continue;
    bar.chordSymbols.forEach((sym, i) => {
      if (!sym || sym === "N.C.") return;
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
 * - Applies optional semitone transposition across melody, comping, and bass together.
 * - Synthesizes guitar comping voicings & warm root bass from chord symbols whenever the file lacks them,
 *   so every tune has a rich musical backing track to sing over.
 */
export function buildSingTimeline(sheet: LeadSheet, rawTl: Timeline, transposeSemitones = 0): Timeline {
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
    targets: rawTl.targets.map((t) => ({ ...t, midi: t.midi + shift })),
    comp,
    total: rawTl.total,
    ...(bass ? { bass } : {}),
    ...(rawTl.guide ? { guide: rawTl.guide.map((g) => ({ ...g, midi: g.midi + shift })) } : {}),
  };
}
