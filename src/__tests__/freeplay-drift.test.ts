// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseNoteWhisper, WHISPER_MANIFEST } from "../audio/whisper";
import { buildFreePlayInsights } from "../song/freeAnalysis";
import { guessKey, guessPattern } from "../song/freeplay";
import {
  classifyFreePlay,
  createDisplayStabilizer,
  createEpisodeTracker,
  detectEnclosures,
  detectSpider,
  detectStringSkipping,
  FREE_LOG_KEY,
  freeTreeAttribution,
  validFreeSessionBook,
  type FreeEpisode,
} from "../song/freeSession";
import { makeScale } from "../song/harmony";
import { initialLiveBoard, pinLiveWindow, stepLiveBoard } from "../song/liveFretboard";
import { planBlocks } from "../song/planner";
import { checkPhraseWhisper, checkPocketReward, createRewardState, noteToWhisperKey, rewardOnNote } from "../song/reward";
import { buildDeck } from "../song/deck";
import { loadStore } from "../song/leitner";
import { projectTransactions } from "../sync/merge";
import { parseSyncSnapshot, syncableStorageKey, type SyncTransaction } from "../sync/model";
import { parseMusicXml } from "../tunes/musicxml";
import { buildTimeline } from "../tunes/order";
import { STARTER_ENTRY } from "../tunes/starter";

describe("Free Play recognition, attribution, and episode recording", () => {
  it("detects chromatic spider 1-2-3-4 and 1-3-2-4 across adjacent strings", () => {
    // Low E fret 5..8, A fret 5..8, D fret 5..8
    const spider1234 = [45, 46, 47, 48, 50, 51, 52, 53, 55, 56, 57, 58];
    expect(detectSpider(spider1234)?.pattern).toBe("1234");
    const cls = classifyFreePlay({
      midis: spider1234,
      key: null,
      pattern: null,
      inKey: null,
      division: 2,
      windowP: 5,
      chordLoop: null,
    });
    expect(cls?.kind).toBe("technique");
    expect(cls?.cardId).toBe("tech:spider:1234");

    const spider1324 = [45, 47, 46, 48, 50, 52, 51, 53, 55, 57, 56, 58];
    expect(detectSpider(spider1324)?.pattern).toBe("1324");
  });

  it("detects wide alternating string skipping and true chromatic enclosures", () => {
    const skipping = [45, 57, 47, 59, 48, 60, 50, 62, 52, 64, 53, 65];
    expect(detectStringSkipping(skipping)?.id).toBe("tech:skip:octave");

    // 3 genuine chromatic enclosures into C major chord tones (C, E, G) with wide leaps between targets
    const enclosures = [59, 62, 60, 63, 65, 64, 66, 69, 67, 71, 74, 72];
    expect(detectEnclosures(enclosures, makeScale(0, "major").pcs)).toBeGreaterThan(0.5);
  });

  it("stays calmly locked on D harmonic minor during a 2-octave fret-5-to-D-shape climb with mistakes", () => {
    // D3 (5th string fret 5) climbing through G string into D shape on high E, with two slips (60=C, 66=F#)
    const dHarmonic = [50, 52, 53, 55, 57, 58, 61, 62, 64, 65, 66, 67, 69, 70, 73, 74, 73, 70, 69, 67, 65, 64, 62];
    const key = guessKey(dHarmonic);
    expect(key?.scale.id).toBe("D-harmonicMinor");
    const pat = guessPattern(dHarmonic, key!.scale);
    expect(pat?.pattern).toBe("run");

    // Must NEVER false-trigger Enclosures or hijack into Position shifting
    expect(detectEnclosures(dHarmonic, key!.scale.pcs)).toBeNull();
    const cls = classifyFreePlay({
      midis: dHarmonic,
      key,
      pattern: pat?.pattern ?? null,
      inKey: pat?.inKey ?? null,
      division: 2,
      windowP: 10,
      fretSpan: 8,
      chordLoop: null,
    });
    expect(cls?.kind).toBe("scale");
    expect(cls?.cardId).toBe("scale:D-harmonicMinor:run");

    // Display stabilizer stays calm through a couple of wrong notes without flashing
    const stab = createDisplayStabilizer();
    let out = stab.step({ now: 1000, rawKey: key, rawPattern: "run", rawClass: cls, midi: 62 });
    expect(out.key?.scale.id).toBe("D-harmonicMinor");
    const wrongCls = classifyFreePlay({
      midis: [60, 66, 68],
      key: { tonic: 5, mode: "major", fit: 0.6, scale: makeScale(5, "major") },
      pattern: "melody",
      inKey: 0.5,
      division: 2,
      windowP: 5,
      chordLoop: null,
    });
    out = stab.step({ now: 1300, rawKey: { tonic: 5, mode: "major", fit: 0.6, scale: makeScale(5, "major") }, rawPattern: "melody", rawClass: wrongCls, midi: 66 });
    expect(out.key?.scale.id).toBe("D-harmonicMinor");
    expect(out.classification?.cardId).toBe("scale:D-harmonicMinor:run");

    // Live fretboard starts on A string fret 5 (not open D string!) and glides up cleanly without yanking to fret 0
    let board = initialLiveBoard(5);
    const played: number[] = [];
    for (let i = 0; i < dHarmonic.length; i++) {
      played.push(dHarmonic[i]);
      board = stepLiveBoard(board, dHarmonic[i], played.slice(-10), key!.scale, i * 250);
    }
    expect(board.windowP).toBeGreaterThanOrEqual(5);
    // Starting note D3 (MIDI 50) in initial window p=5 resolves to A string (string 4), fret 5 — never open D!
    const firstBoard = stepLiveBoard(initialLiveBoard(5), 50, [50], key!.scale, 0);
    expect(firstBoard.active?.string).toBe(4);
    expect(firstBoard.active?.fret).toBe(5);
  });

  it("attributes scales with CAGED shape and rhythm branch IDs", () => {
    const cMajor = [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60];
    const key = guessKey(cMajor);
    expect(key?.scale.id).toBe("C-major");
    const pat = guessPattern(cMajor, key!.scale);
    const cls = classifyFreePlay({
      midis: cMajor,
      key,
      pattern: pat?.pattern ?? null,
      inKey: pat?.inKey ?? null,
      division: 3,
      windowP: 7,
      chordLoop: null,
    });
    expect(cls?.kind).toBe("scale");
    expect(cls?.cardId).toBe("scale:C-major:run:triplets");
    expect(cls?.shape).toBe("E");
  });

  it("segments distinct exercises into separate chapters without losing earlier work", () => {
    const sealed: FreeEpisode[] = [];
    const tracker = createEpisodeTracker((ep) => sealed.push(ep));
    const spiderCls = classifyFreePlay({
      midis: [45, 46, 47, 48, 50, 51, 52, 53, 55, 56, 57, 58],
      key: null,
      pattern: null,
      inKey: null,
      division: 2,
      windowP: 5,
      chordLoop: null,
    })!;
    const scaleCls = classifyFreePlay({
      midis: [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65],
      key: { tonic: 0, mode: "major", fit: 0.9, scale: makeScale(0, "major") },
      pattern: "run",
      inKey: 1,
      division: 2,
      windowP: 7,
      chordLoop: null,
    })!;

    // Play 16 notes of spider over ~12s
    for (let i = 0; i < 16; i++) {
      tracker.onNote({ now: i * 500, day: "2026-12-13", classification: spiderCls, fret: 5 + (i % 4), windowP: 5 });
      tracker.onTick(0.6, i * 500, true);
    }
    tracker.onReading({ bpm: 84, division: 2, onGrid: 0.92, spreadMs: 18, alignmentMs: -4, inKey: 1, locked: true });

    // Switch smoothly into C major scale
    for (let i = 0; i < 16; i++) {
      tracker.onNote({ now: 10000 + i * 500, day: "2026-12-13", classification: scaleCls, fret: 8, windowP: 7 });
      tracker.onTick(0.6, 10000 + i * 500, true);
    }
    tracker.onReading({ bpm: 96, division: 2, onGrid: 0.88, spreadMs: 22, alignmentMs: 2, inKey: 0.96, locked: true });
    tracker.flush();

    expect(sealed).toHaveLength(2);
    expect(sealed[0].cardId).toBe("tech:spider:1234");
    expect(sealed[0].bpm).toBe(84);
    expect(sealed[1].cardId).toBe("scale:C-major:run");
    expect(sealed[1].bpm).toBe(96);

    const attr = freeTreeAttribution(sealed);
    expect(attr.foundationFill.get("tech:spider:1234")).toBeGreaterThan(0.14);
    expect(attr.skillFill.get("M0/run")).toBeGreaterThan(0.14);
  });
});

describe("Live fretboard string & position tracking", () => {
  it("places spider notes consecutively on the same string and respects manual fret pins", () => {
    let board = initialLiveBoard(5);
    const spider = [45, 46, 47, 48, 50, 51, 52, 53];
    const recent: number[] = [];
    for (let i = 0; i < spider.length; i++) {
      recent.push(spider[i]);
      board = stepLiveBoard(board, spider[i], recent, null, i * 250);
    }
    // First 4 notes on low E (string 5, frets 5..8), next 4 on A (string 4, frets 5..8)
    expect(board.trail.slice(0, 4).map((s) => [s.string, s.fret])).toEqual([
      [5, 5],
      [5, 6],
      [5, 7],
      [5, 8],
    ]);
    expect(board.trail.slice(4, 8).map((s) => [s.string, s.fret])).toEqual([
      [4, 5],
      [4, 6],
      [4, 7],
      [4, 8],
    ]);

    // Pinning to fret 10 shifts the active trail into the upper neck window
    const pinned = pinLiveWindow(board, 10, makeScale(9, "naturalMinor"));
    expect(pinned.pinnedP).toBe(10);
    expect(pinned.windowP).toBe(10);
  });
});

describe("Kokoro whisper manifest and variable-ratio micro-rewards", () => {
  it("maps all 17 chromatic note spellings to valid Kokoro sprite slices", () => {
    const names = ["C", "C♯", "D♭", "D", "D♯", "E♭", "E", "F", "F♯", "G♭", "G", "G♯", "A♭", "A", "A♯", "B♭", "B"];
    for (const n of names) {
      const k1 = noteToWhisperKey(n);
      const k2 = parseNoteWhisper(n);
      expect(k1).not.toBeNull();
      expect(k1).toBe(k2);
      expect(WHISPER_MANIFEST[k1!].dur).toBeGreaterThan(0.4);
    }
  });

  it("triggers phrase-landing whispers intermittently after a natural breath and respects cooldown", () => {
    const state = createRewardState(42);
    const scale = makeScale(0, "major");
    let fired = 0;
    for (let p = 0; p < 8; p++) {
      const base = p * 9000;
      const spot = { midi: 60 + (p % 2) * 7, string: 3, fret: 10, name: p % 2 ? "G" : "C", degree: p % 2 ? "5" : "1", at: base + 1200, inKey: true, isChordTone: true };
      for (let n = 0; n < 6; n++) rewardOnNote(state, { ...spot, at: base + n * 200 });
      const reward = checkPhraseWhisper(state, base + 2000, spot, scale, true);
      if (reward) {
        fired++;
        expect(reward.kind).toBe("whisper-note");
        expect(reward.whisperKey).toBeTruthy();
        // Immediate second check during cooldown must return null
        expect(checkPhraseWhisper(state, base + 2400, spot, scale, true)).toBeNull();
      }
    }
    expect(fired).toBeGreaterThan(0);
    expect(fired).toBeLessThan(8); // variable-ratio: not every single phrase

    const rec = checkPocketReward(state, { now: 90000, bars: 8, locked: true, beaten: true, scale, whispersEnabled: true });
    expect(rec?.kind).toBe("record-bloom");
    expect(rec?.whisperKey).toBe("best");
  });
});

describe("Free Play insights feeding Practice Mode and sync merge", () => {
  it("skips redundant warm-up already played today and elevates Free Play trouble spots into Focus", () => {
    const sheet = parseMusicXml(STARTER_ENTRY.xml, "First Steps");
    const tl = buildTimeline(sheet);
    const deck = buildDeck(sheet, tl);
    const scaleRun = deck.cards.find((c) => c.family === "scales" && c.kind === "run")!;
    const scaleThirds = deck.cards.find((c) => c.family === "scales" && c.kind === "thirds")!;
    const store = loadStore("test-freeplay-planner");
    store.cards[scaleRun.id] = { box: 2, seen: 3, clean: 2, bpm: 84, due: "2026-12-13", last: "clean" };
    store.cards[scaleThirds.id] = { box: 1, seen: 1, clean: 0, bpm: 72, due: "2026-12-13", last: "ok" };
    // Unlock past opening-only branch so planner builds full blocks
    const melody = deck.cards.find((c) => c.family === "melody" && c.step?.kind === "join") ?? deck.cards.find((c) => c.family === "melody")!;
    store.cards[melody.id] = { box: 3, seen: 4, clean: 3, bpm: 88, due: "2026-12-15", last: "clean" };

    const episodes: FreeEpisode[] = [
      {
        uid: "ep-1",
        day: "2026-12-13",
        at: 1000,
        secs: 90,
        notes: 120,
        kind: "scale",
        label: "C major · scale",
        cardId: scaleRun.id,
        key: "C-major",
        pattern: "run",
        shape: "E",
        windowP: 7,
        bpm: 92,
        division: 2,
        inKey: 0.96,
        onGrid: 0.9,
        spreadMs: 18,
        alignmentMs: 2,
        zones: [10, 20, 90, 0],
      },
      {
        uid: "ep-2",
        day: "2026-12-13",
        at: 2000,
        secs: 60,
        notes: 80,
        kind: "scale",
        label: "C major · thirds",
        cardId: scaleThirds.id,
        key: "C-major",
        pattern: "thirds",
        shape: "E",
        windowP: 7,
        bpm: 88,
        division: 2,
        inKey: 0.88,
        onGrid: 0.62,
        spreadMs: 52,
        alignmentMs: 16,
        zones: [0, 10, 70, 0],
      },
    ];

    const insights = buildFreePlayInsights("2026-12-13", episodes);
    expect(insights.warmedUpToday.has(scaleRun.id)).toBe(true);
    expect(insights.troubleSpots[0]?.cardId).toBe(scaleThirds.id);

    const plan = planBlocks(deck, store, "2026-12-13", {
      minutes: 25,
      tuneId: sheet.id,
      freeInsights: insights,
    });
    // Warm-up on scaleRun was already done cleanly today -> skipped, and thirds trouble spot becomes Focus!
    expect(plan.blocks.find((b) => b.role === "warmup")?.cards ?? []).not.toContain(scaleRun.id);
    expect(plan.blocks.find((b) => b.role === "focus")?.cards).toContain(scaleThirds.id);
    expect(plan.why).toContain("Free Play");
  });

  it("validates and merges concurrent guitar-freeplay-log-v1 episodes across devices", () => {
    expect(syncableStorageKey(FREE_LOG_KEY)).toBe(true);
    const epA: FreeEpisode = {
      uid: "fp-a",
      day: "2026-12-13",
      at: 1000,
      secs: 65,
      notes: 90,
      kind: "technique",
      label: "Spider · 1-2-3-4",
      cardId: "tech:spider:1234",
      key: null,
      pattern: null,
      shape: null,
      windowP: 5,
      bpm: 84,
      division: 2,
      inKey: null,
      onGrid: 0.88,
      spreadMs: 22,
      alignmentMs: -5,
      zones: [0, 90, 0, 0],
    };
    const epB: FreeEpisode = { ...epA, uid: "fp-b", at: 2000, label: "C major · scale", kind: "scale", cardId: "scale:C-major:run", key: "C-major", pattern: "run" };

    expect(validFreeSessionBook({ v: 1, episodes: [epA, epB] })).toBe(true);

    const txs: SyncTransaction[] = [
      { v: 1, id: "devA:1", device: "devA", seq: 1, clock: 1, at: 1000, context: {}, kind: "storage", key: FREE_LOG_KEY, before: null, after: JSON.stringify({ v: 1, episodes: [epA] }) },
      { v: 1, id: "devB:1", device: "devB", seq: 1, clock: 1, at: 2000, context: {}, kind: "storage", key: FREE_LOG_KEY, before: null, after: JSON.stringify({ v: 1, episodes: [epB] }) },
    ];
    const snap = parseSyncSnapshot({ format: "fretboard-focus-sync", version: 1, device: "devA", createdAt: "2026-12-13T12:00:00Z", transactions: txs });
    const projected = projectTransactions(snap.transactions);
    const merged = JSON.parse(projected.storage.get(FREE_LOG_KEY) ?? "null") as { v: number; episodes: FreeEpisode[] };
    expect(merged.episodes.map((e) => e.uid)).toEqual(["fp-a", "fp-b"]);
  });
});
