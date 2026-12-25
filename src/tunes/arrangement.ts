import type { LeadSheet } from "./musicxml";

/** Identifies one arrangement of a tune's music. Goals and custom passages are bound to it. */
export interface ArrangementIdentity { version: 1; fingerprint: string }

/** Cadd9 used to be read as C9 (and C7add13 as C713). The music is the same, so goals set on it before keep their arrangement. */
const asOnceSpelled = (symbol: string) => symbol.replace(/add(?=\d)/g, "");

/** A versioned musical change detector, independent of display position and chosen fingering. */
export function arrangementIdentity(sheet: LeadSheet): ArrangementIdentity {
  const music = JSON.stringify([
    sheet.keySignature, sheet.timeSignature, sheet.tempo, sheet.source?.partId ?? null, sheet.source?.voice ?? null,
    sheet.barNumbers,
    sheet.bars.map((bar) => [bar.barIndex, bar.beats, bar.chordSymbols.map(asOnceSpelled), bar.chordBeats, bar.repeatStart, bar.repeatEnd,
      bar.volta, bar.section, bar.tempo, bar.keyChange, bar.timeChange, bar.jumps,
      bar.notes.map(({ string: _string, fret: _fret, ...note }) => note)]),
    sheet.comp.map((event) => [event.bar, event.beat, event.dur, event.midis]),
  ]);
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < music.length; i++) {
    a = Math.imul(a ^ music.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ music.charCodeAt(i);
  }
  return { version: 1, fingerprint: `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${music.length}` };
}
