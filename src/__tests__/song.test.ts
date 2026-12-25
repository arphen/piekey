import { describe, expect, it } from "vitest";
import type { ReadingBar, ReadingNote } from "../core/contract";
import { buildTimeline } from "../tunes/order";
import { buildPlan } from "../tunes/learn";
import type { LeadSheet } from "../tunes/musicxml";
import { buildDeck, rhythmSourceId } from "../song/deck";
import { EAR_TIERS, earPhrase } from "../song/ear";
import { MAX_FRET } from "../song/fingering";
import { analyze, makeKey, makeScale, parseChord, relativeKey, spellForContext, spellIn, spellInChord } from "../song/harmony";
import { applyResult, planSession, type Store } from "../song/leitner";
import { seeded } from "../song/rand";
import { isolateRhythm, rhythmSheet } from "../song/rhythm";
import { entrySubdivision, phraseGrid, slowFillGain } from "../tunes/usePlayback";
import { parsePassageId, passageId, passageLabel, passageOccurrences, passageTimeline } from "../tunes/passage";

const note = (midi: number, startBeat: number): ReadingNote => ({
  rest: false,
  midi,
  vexKey: "a/4",
  accidental: null,
  duration: "q",
  dotted: false,
  startBeat,
  durationBeats: 1,
  string: 0,
  fret: 0,
});

/** Autumn Leaves' A section in A minor: ii–V–I to C, then iiø–V–i to Am. */
function sheet(): LeadSheet {
  const chords = ["Dm7", "G7", "Cmaj7", "Fmaj7", "Bm7b5", "E7", "Am", "Am"];
  const melody = [[60, 62, 64, 65], [71, 69, 67, 65], [64, 64, 64, 64], [69, 67, 65, 64], [62, 64, 65, 62], [68, 68, 71, 71], [69, 69, 69, 69], [69, 69, 69, 69]];
  const bars: ReadingBar[] = chords.map((c, i) => ({
    barIndex: i,
    chordSymbols: [c],
    chordBeats: [0],
    notes: melody[i].map((m, k) => note(m, i * 4 + k)),
    beats: 4,
    section: i === 0 ? "A" : undefined,
  }));
  return { id: "test", title: "Test", composer: "", keySignature: "Am", timeSignature: "4/4", tempo: 100, bars, barNumbers: chords.map((_, i) => String(i + 1)), comp: [], chordsFromVoicings: false };
}

describe("the deck", () => {
  it("gives every stretch of an unmarked tune with a repeat its own exercises", () => {
    const s = sheet();
    s.bars = s.bars.map((bar) => ({ ...bar, section: undefined }));
    s.bars[0].repeatStart = true;
    s.bars[2].repeatEnd = 2;
    const { cards } = buildDeck(s, buildTimeline(s));
    const arps = cards.filter((card) => card.kind === "arps" && card.id.startsWith("sec:"));
    expect(arps.map((card) => card.where)).toEqual(["bars 1–3", "bars 1–8"]);
    expect(new Set(cards.map((card) => card.id)).size).toBe(cards.length);
  });
});

describe("selected passages", () => {
  it("keeps exact repeated-bar occurrences outside the daily deck, with arrangement-qualified identity", () => {
    const s = sheet();
    s.bars = s.bars.slice(0, 3);
    s.barNumbers = ["1", "2", "3"];
    s.bars[0].repeatStart = true;
    s.bars[1].repeatEnd = 2;
    const tl = buildTimeline(s);
    const range = { start: 1, end: 2 };
    const id = passageId(s, range);
    const normal = buildDeck(s, tl);
    const explicit = buildDeck(s, tl, { passageFrom: id });
    const card = explicit.cards.find((item) => item.id === id)!;
    expect(tl.slots.map((slot) => slot.bar)).toEqual([0, 1, 0, 1, 2]);
    expect(passageOccurrences(s, tl).map((item) => item.occurrence)).toEqual([1, 1, 2, 2, 1]);
    expect(passageLabel(s, tl, range)).toBe("Bar 2 · occurrence 1 → bar 1 · occurrence 2 · playing order 2–3");
    expect(card).toMatchObject({ from: 1, to: 2, memory: false, run: false, family: "melody", view: "score" });
    expect(card.title).toBe("Bar 2 → bar 1 · playing order 2–3");
    expect(card.tl.slots).toBe(tl.slots);
    expect(card.tl.targets.slice(card.first, card.last + 1).map((target) => target.slot)).toEqual([1, 1, 1, 1, 2, 2, 2, 2]);
    expect(explicit.intro).toEqual(normal.intro);
    expect(normal.cards.some((item) => item.id === id)).toBe(false);
    expect(passageId(s, range)).toBe(id);
    const changed = { ...s, bars: s.bars.map((bar, index) => index ? bar : { ...bar, notes: bar.notes.map((n) => ({ ...n, midi: n.midi + 1 })) }) };
    expect(passageId(changed, range)).not.toBe(id);
    expect(buildDeck(changed, buildTimeline(changed), { passageFrom: id }).cards.some((item) => item.id === id)).toBe(false);
    expect(parsePassageId(id)?.start).toBe(1);
    for (const invalid of ["mel:passage:bad:1-2", id.replace(":1-2", ":2-1"), id.replace(":1-2", ":0-4000"), `${id}:extra`]) expect(parsePassageId(invalid)).toBeNull();
  });

  it("rearticulates a held start and clips every voice at the exact end without mutating the source", () => {
    const s = sheet();
    s.bars = s.bars.slice(0, 3);
    s.barNumbers = ["1", "2", "3"];
    s.bars[0].notes = [{ ...note(60, 0), duration: "w", durationBeats: 4, tieToNext: true }];
    s.bars[1].notes = [{ ...note(60, 4), duration: "w", durationBeats: 4, tieToNext: true }];
    s.bars[2].notes = [{ ...note(60, 8), duration: "h", durationBeats: 2 }, { ...note(62, 10), duration: "h", durationBeats: 2 }];
    s.comp = [{ bar: 0, beat: 0, dur: 12, midis: [48, 52, 55] }];
    const tl = { ...buildTimeline(s), bass: [{ t: 0, dur: 12, midi: 36 }], guide: [{ t: 0, dur: 12, midi: 60 }] };
    const before = JSON.stringify(tl);
    const range = { start: 1, end: 1 };
    const selected = passageTimeline(s, tl, range);
    expect(selected.targets[0]).toMatchObject({ slot: 1, bar: 1, t: 4, dur: 4, notes: [1] });
    for (const voice of [selected.comp, selected.bass!, selected.guide!]) expect(voice[0]).toMatchObject({ t: 4, dur: 4 });
    const card = buildDeck(s, tl, { passageFrom: passageId(s, range) }).cards.find((item) => item.id.startsWith("mel:passage:"))!;
    expect(card).toMatchObject({ from: 1, to: 1, first: 0, last: 0 });
    expect(card.tl.targets[0]).toMatchObject({ t: 4, dur: 4 });
    expect(JSON.stringify(tl)).toBe(before);
    expect(() => passageTimeline(s, tl, { start: 2, end: 1 })).toThrow("Choose a passage");
    s.bars[1].notes = [{ ...note(0, 4), rest: true, duration: "w", durationBeats: 4 }];
    s.bars[0].notes[0].tieToNext = false;
    const rests = buildTimeline(s);
    expect(buildDeck(s, rests, { passageFrom: passageId(s, range) }).cards.some((item) => item.id.startsWith("mel:passage:"))).toBe(false);
  });
});

describe("chord symbols", () => {
  it("reads qualities and what must ring", () => {
    expect(parseChord("Bm7b5")).toMatchObject({ kind: "hdim", seventh: 10, fifth: 6 });
    expect(parseChord("Ebmaj7")?.pcs).toEqual([3, 7, 10, 2]);
    expect(parseChord("Dm(maj7)")).toMatchObject({ kind: "min", seventh: 11 });
    expect(parseChord("Bb6")).toMatchObject({ kind: "maj", seventh: 9 });
    expect(parseChord("A7b9")).toMatchObject({ kind: "dom", seventh: 10 });
    expect(parseChord("C7")?.clash).toContain(3); // E♭ would make it minor
    expect(parseChord("N.C.")).toBeNull();
  });
});

describe("context-aware enharmonic spelling & chordless song key consistency", () => {
  it("spells chord tones, leading tones, and chromatic alterations enharmonically by context", () => {
    const dm = makeScale(2, "naturalMinor", "D");
    const gm = makeScale(7, "naturalMinor", "G");
    const cmaj = makeScale(0, "major", "C");

    // Leading tones in flat minor keys spell as raised 7ths, not ♭1
    expect(spellIn(dm, 1)).toBe("C♯");
    expect(spellIn(gm, 6)).toBe("F♯");

    // Chord tones over secondary/borrowed chords spell from the chord root
    expect(spellInChord(parseChord("A7"), gm, 1)).toBe("C♯");
    expect(spellInChord(parseChord("Fm7"), cmaj, 8)).toBe("A♭");
    expect(spellInChord(parseChord("Fm7"), cmaj, 3)).toBe("E♭");
    expect(spellInChord(parseChord("Bb7"), cmaj, 10)).toBe("B♭");
    expect(spellInChord(parseChord("Bb7"), cmaj, 8)).toBe("A♭");
    expect(spellInChord(parseChord("Cm7b5"), cmaj, 6)).toBe("G♭");
    expect(spellInChord(parseChord("E7"), cmaj, 8)).toBe("G♯");
    expect(spellForContext(null, 10, "Gm")).toBe("B♭");
    expect(spellForContext(null, 8, "Cm")).toBe("A♭");

    // Relative keys stay on the same side of the circle of fifths
    expect(relativeKey(makeKey(3, "minor", "Eb"), false)).toMatchObject({ tonic: 6, mode: "major", tonicName: "Gb" });
    expect(relativeKey(makeKey(6, "major", "F#"), true)).toMatchObject({ tonic: 3, mode: "minor", tonicName: "D#" });
  });

  it("keeps chordless songs' exercises in the song's key instead of falling back to C major", () => {
    const cmMidis = [60, 56, 55, 56, 56, 55, 58, 56]; // C, Ab, G, Ab, Ab, G, Bb, Ab (Cm)
    const bars: ReadingBar[] = [0, 1].map((bi) => ({
      barIndex: bi,
      chordSymbols: [],
      chordBeats: [],
      notes: cmMidis.slice(bi * 4, bi * 4 + 4).map((m, k) => note(m, bi * 4 + k)),
      beats: 4,
    }));
    const s: LeadSheet = { id: "cm-solo", title: "C Minor Solo", composer: "", keySignature: "Cm", timeSignature: "4/4", tempo: 90, bars, barNumbers: ["1", "2"], comp: [], chordsFromVoicings: false };
    const tl = buildTimeline(s);
    const h = analyze(s, tl);
    expect(h.home).toMatchObject({ tonic: 0, mode: "minor", tonicName: "C" });
    expect(h.centres[0]?.key.id).toBe("C-minor");

    const deck = buildDeck(s, tl);
    const mel = deck.cards.find((c) => c.family === "melody")!;
    expect(mel.context.every((ctx) => ctx?.scale.id === "C-naturalMinor")).toBe(true);
    const scaleCard = deck.cards.find((c) => c.family === "scales")!;
    expect(scaleCard.context[0]?.scale.id).toBe("C-naturalMinor");
    const ear = deck.cards.find((c) => c.id === "ear:call")!;
    expect(ear.context[0]?.scale.id).toBe("C-naturalMinor");
    const fb = deck.cards.find((c) => c.id.startsWith("fb:string:"))!;
    expect(fb.context[0]?.scale.id).toBe("C-naturalMinor");
    const known = deck.cards.find((c) => c.id === "read:known:1")!;
    expect(["C-naturalMinor", "Eb-major"]).toContain(known.context[0]?.scale.id);
  });
});

describe("a tune's harmony", () => {
  const s = sheet();
  const tl = buildTimeline(s);
  const h = analyze(s, tl);

  it("finds the key, the scale per chord and the cadences", () => {
    expect(h.home.name).toBe("A minor");
    const scaleOf = (sym: string) => h.events.find((e) => e.chord.symbol === sym)?.scale.name;
    expect(scaleOf("Dm7")).toBe("A natural minor");
    expect(scaleOf("E7")).toBe("A harmonic minor");
    expect(h.cadences.map((c) => c.label)).toEqual(["ii–V–I in C major", "iiø–V–i in A minor"]);
  });

  it("builds playable cards inside the position", () => {
    const deck = buildDeck(s, tl);
    expect(new Set(deck.cards.map((c) => c.id)).size).toBe(deck.cards.length);
    expect(deck.intro).toHaveLength(deck.cards.filter((c) => !c.once).length);
    for (const c of deck.cards) {
      expect(c.last).toBeGreaterThanOrEqual(c.first);
      for (const st of c.steps) if (st) expect(st.fret).toBeLessThanOrEqual(MAX_FRET);
      for (const v of c.voicings) if (v) expect(Math.max(...v.notes.map((n) => n.fret))).toBeLessThanOrEqual(MAX_FRET);
    }
    const run = deck.cards.find((c) => c.id === "scale:A-harmonicMinor:run")!;
    const midis = run.tl.targets.map((t) => t.midi);
    expect(midis[0] % 12).toBe(9);
    expect(midis[midis.length - 1]).toBe(midis[0]);
    expect(midis.map((m) => m % 12)).toContain(8); // G♯
    expect(midis.map((m) => m % 12)).not.toContain(7);
  });
});

describe("the card box", () => {
  const s = sheet();
  const deck = buildDeck(s, buildTimeline(s));
  const card = deck.cards[0];

  it("climbs tempo while capping long-term spacing until near goal, and decays gently on a miss", () => {
    const a = applyResult(undefined, card, "clean", card.bpm, "2026-11-13");
    expect(a).toMatchObject({ box: 2, due: "2026-11-14", bpm: card.bpm + 4 });
    // Still well below goalBpm: caps at box 3 (3-day speed-building spacing) and climbs +6 when far below
    const mid = applyResult({ ...a, box: 3 }, card, "clean", card.bpm, "2026-11-13");
    expect(mid.box).toBe(3);
    expect(mid.bpm).toBe(Math.min(card.goalBpm, card.bpm + 6));
    // Once near goalBpm (>= 90%), graduates cleanly into box 4 (7-day spacing)
    const fast = applyResult({ ...a, box: 3 }, card, "clean", card.goalBpm, "2026-11-13");
    expect(fast).toMatchObject({ box: 4, due: "2026-11-20" });
    // Soft decay on fail: steps back 2 boxes instead of wiping to box 1, and trims tempo slightly
    const b = applyResult({ ...a, box: 4, bpm: 80 }, card, "fail", 80, "2026-11-13");
    expect(b).toMatchObject({ box: 2, due: "2026-11-13", bpm: 76 });
    expect(applyResult(a, card, "ok", card.bpm, "2026-11-13").box).toBe(2);
  });

  it("includes holistic shared technique cards (spiders, pyramid, skips, shifting, enclosures) inside playable frets", () => {
    const tech = deck.cards.filter((c) => c.family === "technique");
    expect(tech.map((c) => c.kind)).toEqual(expect.arrayContaining(["spider", "pyramid", "skip", "shift", "enclose"]));
    for (const c of tech) {
      expect(c.id.startsWith("tech:")).toBe(true);
      expect(c.steps.every((st) => st !== null && st.fret <= MAX_FRET)).toBe(true);
    }
  });

  it("plans opening melody chunks first, then due cards, new ones, and a scale card to warm up", () => {
    const store: Store = { v: 1, cards: {}, sessions: [], settings: { newPerSession: 3, guide: false, voice: false, window: null } };
    const opening = planSession(deck, store, "2026-11-13");
    expect(opening.every((id) => deck.cards.find((c) => c.id === id)?.family === "melody")).toBe(true);
    const gate = deck.cards.find((c) => c.after)?.after;
    if (gate) store.cards[gate] = { box: 2, due: "2026-11-20", bpm: 72, seen: 1, clean: 1, last: "clean" };
    const first = planSession(deck, store, "2026-11-13");
    expect(first).toHaveLength(3);
    expect(deck.cards.find((c) => c.id === first[0])?.family).toBe("scales");
    store.cards[deck.intro[5]] = { box: 1, due: "2026-11-13", bpm: 60, seen: 1, clean: 0, last: "fail" };
    store.cards[deck.intro[6]] = { box: 3, due: "2026-11-20", bpm: 60, seen: 2, clean: 2, last: "clean" };
    const next = planSession(deck, store, "2026-11-13");
    expect(next).toContain(deck.intro[5]);
    expect(next).not.toContain(deck.intro[6]);
  });

  it("picks matching count-in subdivision for off-beat phrase entries", () => {
    expect(entrySubdivision(0)).toBe(1);
    expect(entrySubdivision(1)).toBe(1);
    expect(entrySubdivision(0.5)).toBe(2);
    expect(entrySubdivision(1.5)).toBe(2);
    expect(entrySubdivision(0.25)).toBe(4);
    expect(entrySubdivision(0.75)).toBe(4);
    expect(entrySubdivision(1 / 3)).toBe(3);
  });

  it("fills slow beats down to the phrase's own grid: 8ths by default, triplets, or 16ths", () => {
    expect(phraseGrid([{ t: 4, dur: 1 }, { t: 5, dur: 0.5 }, { t: 5.5, dur: 0.5 }], 4)).toBe(2);
    expect(phraseGrid([{ t: 0, dur: 1 / 3 }, { t: 1 / 3, dur: 1 / 3 }, { t: 2 / 3, dur: 1 / 3 }], 0)).toBe(3);
    expect(phraseGrid([{ t: 8, dur: 0.75 }, { t: 8.75, dur: 0.25 }], 8)).toBe(4);
    expect(slowFillGain(60, false)).toBe(1);
    expect(slowFillGain(72, false)).toBeCloseTo(0.5, 4);
    expect(slowFillGain(84, false)).toBe(0);
    expect(slowFillGain(72, true)).toBe(1);
    expect(slowFillGain(88, true)).toBeCloseTo(0.5, 4);
    expect(slowFillGain(104, true)).toBe(0);
  });
});

describe("the selected phrase's rhythm", () => {
  it("preserves source rests, tied chains, fresh repeated attacks and repeated-bar playing order", () => {
    const s = sheet();
    s.bars = s.bars.slice(0, 2);
    s.barNumbers = ["1", "2"];
    s.bars[0].repeatStart = true;
    s.bars[1].repeatEnd = 2;
    s.bars[0].notes = [
      { ...note(0, 0), rest: true, duration: "8", durationBeats: 0.5 },
      { ...note(60, 0.5), duration: "8", durationBeats: 0.5 },
      { ...note(60, 1), tieToNext: true },
      { ...note(60, 2), duration: "8", durationBeats: 0.5 },
      { ...note(60, 2.5), duration: "8", durationBeats: 0.5 },
      note(64, 3),
    ];
    const source = buildTimeline(s);
    const isolated = isolateRhythm(source, 60);
    expect(isolated.slots.map((slot) => slot.bar)).toEqual([0, 1, 0, 1]);
    expect(isolated.targets.map(({ midi: _midi, any: _any, chord: _chord, ...target }) => target)).toEqual(source.targets.map(({ midi: _midi, ...target }) => target));
    expect(isolated.targets[0].t).toBe(0.5); // the opening rest stays a rest
    expect(isolated.targets[1]).toMatchObject({ t: 1, dur: 1.5, notes: [1, 2] });
    expect(isolated.targets[2].t).toBe(2.5); // untied same-pitch note is still a new attack
    expect(isolated.targets.every((target) => target.midi === 60)).toBe(true);
    expect(isolated.comp).toEqual([]);
    const written = rhythmSheet(s, 60);
    expect(written.bars.flatMap((bar) => bar.notes.map(({ rest, durationBeats, tieToNext }) => ({ rest, durationBeats, tieToNext })))).toEqual(s.bars.flatMap((bar) => bar.notes.map(({ rest, durationBeats, tieToNext }) => ({ rest, durationBeats, tieToNext }))));
    expect(buildTimeline(written).targets.map(({ t, dur, notes }) => ({ t, dur, notes }))).toEqual(source.targets.map(({ t, dur, notes }) => ({ t, dur, notes })));
  });

  it("adds only the explicitly requested source/context route with stable IDs", () => {
    const s = sheet();
    const tl = buildTimeline(s);
    const normal = buildDeck(s, tl);
    const phrase = normal.cards.find((card) => card.step?.kind === "new")!;
    const explicit = buildDeck(s, tl, { rhythmFrom: phrase.id });
    expect(normal.cards.some((card) => card.rhythmPitch !== undefined)).toBe(false);
    expect(explicit.cards).toHaveLength(normal.cards.length + 2);
    expect(explicit.intro.slice(0, normal.intro.length)).toEqual(normal.intro);
    const isolated = explicit.cards.find((card) => card.id === `rhythm:${phrase.id}`)!;
    const context = explicit.cards.find((card) => card.id === isolated.followedBy)!;
    expect([isolated.from, isolated.to, isolated.first, isolated.last]).toEqual([phrase.from, phrase.to, phrase.first, phrase.last]);
    expect(isolated.exact).toBe(true); // one detected pitch, never muted-string grading
    expect(context.tl).toEqual(phrase.tl);
    expect(context.tl.targets).toEqual(phrase.tl.targets);
    expect(context.needs).toBe(isolated.id);
    expect(rhythmSourceId(isolated.id)).toBe(phrase.id);
    expect(rhythmSourceId(context.id)).toBe(phrase.id);
    expect(rhythmSourceId(phrase.id)).toBeUndefined();
  });
});

describe("echo phrases", () => {
  it("keeps seeded calls in key with nonuniform rhythms and distinct repeated-note attacks", () => {
    const scale = makeScale(9, "naturalMinor", "A");
    for (const tier of EAR_TIERS) {
      const phrase = earPhrase(scale.pcs, 9, 48, 72, tier, seeded(`ear:${tier.n}`));
      expect(phrase).toEqual(earPhrase(scale.pcs, 9, 48, 72, tier, seeded(`ear:${tier.n}`)));
      expect(phrase).toHaveLength(tier.notes);
      expect(phrase.every((note) => scale.pcs.includes(note.midi % 12))).toBe(true);
      expect(new Set(phrase.map((note) => note.dur)).size).toBeGreaterThan(1);
      for (let i = 1; i < phrase.length; i++) expect(phrase[i].t).toBeCloseTo(phrase[i - 1].t + phrase[i - 1].dur);
      if (tier.n >= 2) expect(phrase.some((note, i) => i > 0 && note.midi === phrase[i - 1].midi && note.t > phrase[i - 1].t)).toBe(true);
      expect(new Set(phrase.map((note) => note.midi)).size).toBeGreaterThan(1);
      expect(phrase[phrase.length - 1].t + phrase[phrase.length - 1].dur).toBe(4);
    }
  });
});

describe("a line written out", () => {
  const s = sheet();
  const deck = buildDeck(s, buildTimeline(s));

  it("reads note for note like the card, in full bars", async () => {
    const { lineSheet } = await import("../song/notation");
    for (const card of deck.cards.filter((c) => c.view === "fretboard")) {
      const written = lineSheet(card, "Am");
      const heads = written.bars.flatMap((b) => b.notes.filter((n) => !n.rest));
      expect(heads.map((n) => n.midi)).toEqual(card.tl.targets.slice(card.first, card.last + 1).map((t) => t.midi));
      for (const b of written.bars) expect(b.notes.reduce((n, x) => n + x.durationBeats, 0)).toBeCloseTo(b.beats ?? 4, 2);
    }
    const run = lineSheet(deck.cards.find((c) => c.id === "scale:A-harmonicMinor:run")!, "Am");
    const heads = run.bars.flatMap((b) => b.notes.filter((n) => !n.rest));
    expect(heads[0].vexKey).toBe("a/3"); // sounding A2, written an octave up
    expect(heads.find((n) => n.vexKey.startsWith("g#"))?.accidental).toBe("#"); // not in the signature: written
  });
});

describe("phrase-aware melody chunking & 3-stage anchored song curriculum", () => {
  const rest = (startBeat: number, durationBeats: number): ReadingNote => ({
    rest: true,
    midi: 0,
    vexKey: "b/4",
    accidental: null,
    duration: durationBeats >= 2 ? "h" : "q",
    dotted: false,
    startBeat,
    durationBeats,
    string: 0,
    fret: 0,
  });

  it("cuts new material into 2-bar units, merges a unit too thin for a card, and gives a thin section none", () => {
    const makeBar = (i: number, notes: ReadingNote[], section?: string): ReadingBar => ({
      barIndex: i,
      chordSymbols: [i % 2 === 0 ? "Am" : "Dm7"],
      chordBeats: [0],
      notes,
      beats: 4,
      section,
    });
    const qBar = (i: number, baseMidi: number, section?: string) =>
      makeBar(i, [0, 1, 2, 3].map((k) => note(baseMidi + k, i * 4 + k)), section);
    const base: LeadSheet = {
      id: "units",
      title: "Units",
      composer: "",
      keySignature: "Am",
      timeSignature: "4/4",
      tempo: 100,
      barNumbers: Array.from({ length: 8 }, (_, i) => String(i + 1)),
      comp: [],
      chordsFromVoicings: false,
      bars: Array.from({ length: 8 }, (_, i) => qBar(i, 57 + i, i === 0 ? "A" : undefined)),
    };
    const plan = buildPlan(base, buildTimeline(base));
    expect(plan[0].kind).toBe("hear"); // kept in buildPlan for optional on-demand listening
    expect(plan.filter((s) => s.kind === "new").map((s) => [s.from, s.to])).toEqual([[0, 1], [2, 3], [4, 5], [6, 7]]);
    expect(plan.find((s) => s.kind === "new")).toMatchObject({ listen: true, read: false }); // slow in time first, own pace when needed

    // bars 3–4 hold a single held note and a rest: too thin for a card, so they join the next unit
    const thin: LeadSheet = {
      ...base,
      id: "thin",
      bars: base.bars.map((b, i) => (i === 2 ? makeBar(2, [{ ...note(64, 8), duration: "w", durationBeats: 4 }]) : i === 3 ? makeBar(3, [rest(12, 4)]) : b)),
    };
    expect(buildPlan(thin, buildTimeline(thin)).filter((s) => s.kind === "new").map((s) => [s.from, s.to])).toEqual([[0, 1], [2, 5], [6, 7]]);

    // a part with only a couple of notes gets no section card of its own
    const sparse: LeadSheet = { ...base, id: "sparse", barNumbers: ["1", "2"], bars: [makeBar(0, [{ ...note(60, 0), duration: "w", durationBeats: 4 }], "A"), makeBar(1, [{ ...note(62, 4), duration: "w", durationBeats: 4 }])] };
    expect(buildPlan(sparse, buildTimeline(sparse)).some((s) => s.kind === "section")).toBe(false);

    // a single-chunk 3-bar section gets one Learn card — never duplicate section-in-time & memory cards of the same 3 bars
    const shortA: LeadSheet = {
      ...base,
      id: "short-a",
      barNumbers: ["1", "2", "3", "4", "5", "6", "7"],
      bars: [
        qBar(0, 60, "A"), qBar(1, 62), qBar(2, 64),
        qBar(3, 65, "B"), qBar(4, 67), qBar(5, 69), qBar(6, 71),
      ],
    };
    const shortPlan = buildPlan(shortA, buildTimeline(shortA));
    expect(shortPlan.filter((s) => s.section === "A").map((s) => [s.kind, s.from, s.to])).toEqual([["new", 0, 2]]);
    // a multi-chunk section still earns its section-in-time and memory cards
    expect(shortPlan.filter((s) => s.section === "B").map((s) => [s.kind, s.from, s.to])).toEqual([
      ["new", 3, 4],
      ["new", 5, 6],
      ["join", 3, 6],
      ["section", 3, 6],
      ["memory", 3, 6],
    ]);

    // a 1-note 2nd ending after a repeat never spawns a standalone 1-note lesson,
    // while still staying inside the A section-in-time pass
    const withOneNoteSecondEnding: LeadSheet = {
      ...base,
      id: "second-ending-thin",
      barNumbers: ["1", "2", "3", "4", "5", "6", "7", "8"],
      bars: [
        { ...qBar(0, 60, "A"), repeatStart: true },
        qBar(1, 62),
        qBar(2, 64),
        { ...qBar(3, 65), volta: { label: "1.", numbers: [1], begin: true, end: true, closed: true }, repeatEnd: 2 },
        { ...makeBar(4, [{ ...note(65, 16), duration: "h", dotted: true, durationBeats: 3 }, rest(19, 1)]), volta: { label: "2.", numbers: [2], begin: true, end: true, closed: false } },
        qBar(5, 67, "B"),
        qBar(6, 69),
        qBar(7, 71),
      ],
    };
    const tlEnd = buildTimeline(withOneNoteSecondEnding);
    const endPlan = buildPlan(withOneNoteSecondEnding, tlEnd);
    const chunkSteps = endPlan.filter((s) => s.kind === "new" || s.kind === "review");
    for (const st of chunkSteps) {
      const count = tlEnd.targets.filter((t) => t.slot >= st.from && t.slot <= st.to).length;
      expect(count).toBeGreaterThanOrEqual(5);
    }
    const aSection = endPlan.find((s) => s.kind === "section" && s.section === "A")!;
    // Playing order: bars 0,1,2,3 (slots 0..3), repeat bars 0,1,2 (slots 4..6), 2nd ending bar 4 (slot 7), B bars 5..7 (slots 8..10)
    expect(aSection).toMatchObject({ from: 0, to: 7 });

    // a 3-note 2nd ending borrows a lead-in bar from A so it practises the transition as a real phrase
    const withThreeNoteSecondEnding: LeadSheet = {
      ...withOneNoteSecondEnding,
      id: "second-ending-phrase",
      bars: withOneNoteSecondEnding.bars.map((b, idx) =>
        idx === 4
          ? { ...makeBar(4, [note(65, 16), note(64, 17), note(62, 18), rest(19, 1)]), volta: b.volta }
          : b,
      ),
    };
    const tlPhrase = buildTimeline(withThreeNoteSecondEnding);
    const phrasePlan = buildPlan(withThreeNoteSecondEnding, tlPhrase);
    const endingCard = phrasePlan.find((s) => s.kind === "new" && s.to === 7)!;
    expect(endingCard).toBeDefined();
    expect(endingCard.from).toBeLessThan(7);
    expect(tlPhrase.targets.filter((t) => t.slot >= endingCard.from && t.slot <= endingCard.to).length).toBeGreaterThanOrEqual(5);
  });

  it("anchors Stage 2 harmony & ear cards to section melodies and unlocks Stage 3 improv proposals", () => {
    const s = sheet();
    const deck = buildDeck(s, buildTimeline(s));
    const secMel = deck.cards.find((c) => c.step?.kind === "section")!;
    expect(secMel.stage).toBe(1);

    // Stage 2 harmony/chords anchored to the section melody
    for (const suffix of [":arps", ":guides", ":voicings", ":comp24"]) {
      const card = deck.cards.find((c) => c.id.startsWith("sec:") && c.id.endsWith(suffix))!;
      expect(card.stage).toBe(2);
      expect(card.anchor).toBe(secMel.id);
      expect(card.why.toLowerCase()).toContain("a section");
    }

    // Stage 2 ear:tune:* is a fragment of its own, never a gate, and carries actual section chord harmony
    const earTune = deck.cards.find((c) => c.id.startsWith("ear:tune:"))!;
    expect(earTune.stage).toBe(2);
    expect(earTune.needs).toBeUndefined();
    expect(earTune.anchor).toBe(secMel.id);
    expect(earTune.context.some((ctx) => ctx?.chord !== null)).toBe(true);
    expect(earTune.tl.comp.length).toBeGreaterThan(0);

    // Fresh sight-reading lines stay intact in active position window
    const readLine = deck.cards.find((c) => c.id.startsWith("read:line:"))!;
    expect(readLine.fresh).toBe(true);
    expect(readLine.p).toBe(deck.window.p);
    expect(deck.cards.some((c) => c.id.startsWith("read:known:"))).toBe(true);
    expect(deck.cards.some((c) => c.id.startsWith("read:var:"))).toBe(true);

    // Stage 3 improv cards unlock from section melody, plus motif proposal card grounded in the chords
    const improv = deck.cards.find((c) => c.id.endsWith(":improv"))!;
    const motif = deck.cards.find((c) => c.id.endsWith(":improv-motif"))!;
    expect(improv.stage).toBe(3);
    expect(improv.needs).toBe(secMel.id);
    expect(improv.anchor).toBe(secMel.id);
    expect(improv.proposal).toContain("Dm7");
    expect(motif.stage).toBe(3);
    expect(motif.kind).toBe("improv");
    expect(motif.view).toBe("improv");
    expect(motif.needs).toBe(improv.id);
    expect(motif.proposal).toContain("Dm7");
    expect(motif.proposal).toContain("G7");
  });
});

describe("chordless melody degrees and melodic intervals", () => {
  it("falls back to key scale degrees with diatonic/outside roles when chords are absent, tracking key changes", async () => {
    const { melodyOverChords, chordLandings } = await import("../tunes/learn");
    const s = sheet();
    s.keySignature = "C";
    s.bars = [
      {
        barIndex: 0,
        chordSymbols: [],
        notes: [
          { ...note(72, 0), vexKey: "c/5" },
          { ...note(70, 1), vexKey: "a#/4", accidental: "#" },
          { ...note(66, 2), vexKey: "f#/4", accidental: "#" },
          { ...note(66, 3), vexKey: "gb/4", accidental: "b" },
        ],
      },
      {
        barIndex: 1,
        keyChange: "G",
        chordSymbols: [],
        notes: [
          { ...note(67, 0), vexKey: "g/4" },
          { ...note(66, 1), vexKey: "f#/4" },
          { ...note(61, 2), vexKey: "c#/4", accidental: "#" },
        ],
      },
      {
        barIndex: 2,
        chordSymbols: ["Dm7", "N.C."],
        chordBeats: [0, 2],
        notes: [
          { ...note(65, 0), vexKey: "f/4" },
          { ...note(67, 2), vexKey: "g/4" },
        ],
      },
    ];
    s.barNumbers = ["1", "2", "3"];
    const over = melodyOverChords(s);
    expect(over.chord).toEqual([null, null, null, null, null, null, null, "Dm7", null]);
    expect(over.degree).toEqual(["1", "♭7", "♯4", "♭5", "1", "7", "♯4", "♭3", "1"]);
    expect(over.source).toEqual(["scale", "outside", "outside", "outside", "scale", "scale", "outside", "chord", "scale"]);

    // chordLandings ignores chordless notes and only reports actual chords
    const tl = buildTimeline(s);
    expect(chordLandings(s, tl, { from: 0, to: 2 }, over)).toEqual([{ chord: "Dm7", note: "F", degree: "♭3" }]);
  });

  it("computes directed melodic intervals across bars while skipping rests and tied continuations", async () => {
    const { melodyIntervals } = await import("../tunes/learn");
    const s = sheet();
    s.bars = [
      {
        barIndex: 0,
        chordSymbols: [],
        notes: [
          { ...note(0, 0), rest: true, duration: "8", durationBeats: 0.5 },
          { ...note(72, 0.5), vexKey: "c/5", duration: "q", durationBeats: 1 },
          { ...note(70, 1.5), vexKey: "bb/4", duration: "8", durationBeats: 0.5, tieToNext: true },
          { ...note(70, 2), vexKey: "bb/4", duration: "8", durationBeats: 0.5 },
          { ...note(69, 2.5), vexKey: "a/4", duration: "8", durationBeats: 0.5 },
          { ...note(69, 3), vexKey: "a/4", duration: "q", durationBeats: 1 },
        ],
      },
      {
        barIndex: 1,
        chordSymbols: [],
        notes: [
          { ...note(72, 0), vexKey: "c/5", duration: "h", durationBeats: 2 },
          { ...note(64, 2), vexKey: "e/4", duration: "h", durationBeats: 2 },
        ],
      },
    ];
    expect(melodyIntervals(s)).toEqual([null, "↓M2", null, "↓m2", "=", "↑m3", "↓m6"]);
  });
});
