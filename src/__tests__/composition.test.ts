// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { absoluteId, carriedIn, CARRY_KEY, loadCarry, saveCarry, validCarry } from "../song/carry";
import { buildDeck, mixDecks, type Deck } from "../song/deck";
import { createGoal } from "../song/goals";
import { addDays, applyResult, seedUnits, type Store } from "../song/leitner";
import { growthIndex, planCurriculum, SIDE_MAX, SIDE_MIN } from "../song/planner";
import { BLUE_HOUR_ENTRY } from "../tunes/demos";
import { partDensity } from "../tunes/learn";
import { parseTuneEntry } from "../tunes/library";
import { buildTimeline } from "../tunes/order";
import { STARTER_ENTRY } from "../tunes/starter";

const DAY = "2026-12-05";
const FOUNDATIONS = ["tech:spider:1234", "tech:spider:4321", "tech:pyramid:core"];
const blue = parseTuneEntry(BLUE_HOUR_ENTRY);
const first = parseTuneEntry(STARTER_ENTRY);
const deckOf = (sheet: typeof blue) => buildDeck(sheet, buildTimeline(sheet), { round: `${DAY}:1`, seen: {}, foundations: FOUNDATIONS });
const mixed: Deck = mixDecks(deckOf(blue), [{ tuneId: first.id, deck: deckOf(first) }]);
const byId = new Map(mixed.cards.map((c) => [c.id, c]));
const empty = (): Store => ({ v: 1, cards: {}, sessions: [], settings: { newPerSession: 4, guide: false, voice: false, window: null } });
const met = (box = 3, bpm = 80) => ({ box, due: DAY, bpm, seen: 3, clean: 3, last: "clean" as const, bestCleanBpm: bpm });

/** Opening units learnt, side work met and due: a player coming back. */
function returning(): Store {
  const store = empty();
  for (const c of mixed.cards) {
    const opening = c.family === "melody" && c.step && ["new", "join"].includes(c.step.kind) && c.from <= 3;
    const side = ["technique", "ear", "fretboard", "scales"].includes(c.family) && !c.needs;
    if (opening || side) store.cards[c.id] = met(3, c.bpm);
  }
  return store;
}

describe("a session of the whole curriculum", () => {
  it("plays every selected song at its frontier, each foundation family, and starts a new tune on its first unit", () => {
    const plan = planCurriculum(mixed, empty(), DAY, { tuneId: blue.id });
    const songs = new Set(plan.ids.filter((id) => byId.get(id)!.family === "melody").map((id) => byId.get(id)!.tuneId));
    expect(songs).toEqual(new Set([blue.id, first.id]));
    expect(byId.get(plan.ids[0])).toMatchObject({ family: "melody", tuneId: blue.id, step: { kind: "new", from: 0, to: 1 } });
    const tech = plan.ids.filter((id) => byId.get(id)!.family === "technique");
    expect(tech).toContain("tech:pyramid:core");
    expect(tech.filter((id) => id.startsWith("tech:spider:"))).toHaveLength(1); // one family, one variant a session
    // a grind sits in the hungry slot right after the first song block
    expect(byId.get(plan.ids[1])?.family).toBe("technique");
  });

  it("rotates spider permutations by the least practised and gives a learnt song maintenance", () => {
    const store = returning();
    store.cards["tech:spider:1234"] = met(3, 120);
    const plan = planCurriculum(mixed, store, DAY, { tuneId: blue.id });
    expect(plan.ids).toContain("tech:spider:4321");
    expect(plan.ids).not.toContain("tech:spider:1234");
    // First Steps: the next unit after the learnt opening, with last time's phrase or a due join
    const own = plan.ids.filter((id) => byId.get(id)!.tuneId === first.id && byId.get(id)!.family === "melody").map((id) => byId.get(id)!.step?.kind);
    expect(own).toContain("new");
  });

  it("keeps side work between 30% and 50% of a returning player's session, round the songs in turn", () => {
    const plan = planCurriculum(mixed, returning(), DAY, { tuneId: blue.id });
    const minutes = (ids: string[]) => ids.reduce((sum, id) => sum + plan.blocks.find((b) => b.cards.includes(id))!.minutes / plan.blocks.find((b) => b.cards.includes(id))!.cards.length, 0);
    const side = plan.ids.filter((id) => byId.get(id)!.family !== "melody");
    const share = minutes(side) / minutes(plan.ids);
    expect(share).toBeGreaterThanOrEqual(SIDE_MIN - 0.05);
    expect(share).toBeLessThanOrEqual(SIDE_MAX + 0.08);
    expect(new Set(side.map((id) => byId.get(id)!.tuneId)).size).toBeGreaterThan(1);
  });

  it("puts what the last session did not reach first, and plays each item briefly when short on time", () => {
    const store = returning();
    const leftOver = mixed.cards.find((c) => c.family === "ear" && store.cards[c.id])!.id;
    const plan = planCurriculum(mixed, store, DAY, { tuneId: blue.id, carry: [leftOver] });
    expect(plan.blocks[0]).toMatchObject({ role: "carry", cards: [leftOver] });
    const short = planCurriculum(mixed, store, DAY, { tuneId: blue.id, short: true });
    const perSong = (tune: string) => short.ids.filter((id) => byId.get(id)!.tuneId === tune && byId.get(id)!.family === "melody").length;
    expect(perSong(blue.id)).toBe(1);
    expect(perSong(first.id)).toBe(1);
    expect(short.ids.length).toBeLessThan(plan.ids.length);
  });

  it("never piles up what was left: a month of sessions stopped early stays one session long, and the songs lead it", () => {
    const store = empty();
    let day = DAY;
    let carry: string[] = [];
    const lengths: number[] = [];
    const played: string[] = [];
    for (let session = 0; session < 24; session++) {
      const plan = planCurriculum(mixed, store, day, { tuneId: blue.id, carry });
      lengths.push(plan.ids.length);
      expect(new Set(plan.ids).size).toBe(plan.ids.length);
      const reached = plan.ids.slice(0, 5); // then the evening is over
      for (const id of reached) store.cards[id] = applyResult(store.cards[id], byId.get(id)!, "clean", byId.get(id)!.goalBpm, day);
      played.push(...reached);
      carry = plan.ids.slice(5);
      if (carry.length) expect(planCurriculum(mixed, store, day, { tuneId: blue.id, carry }).ids[0]).toBe(carry[0]);
      day = addDays(day, 1);
    }
    // two songs of three cards, two foundation families, and side work up to half
    expect(Math.max(...lengths)).toBeLessThanOrEqual(16);
    const melody = played.filter((id) => byId.get(id)!.family === "melody").length;
    expect(melody / played.length).toBeGreaterThan(0.35);
  });

  it("does not owe a passage that was played since and is not due, and keeps a goal inside the song's share", () => {
    const store = returning();
    const own = mixed.cards.filter((c) => c.tuneId === blue.id && c.family === "melody" && store.cards[c.id]);
    store.cards[own[0].id] = { ...met(3, 80), due: addDays(DAY, 6) };
    const plan = planCurriculum(mixed, store, DAY, { tuneId: blue.id, carry: [own[0].id, own[1].id] });
    expect(plan.ids[0]).toBe(own[1].id);
    expect(plan.ids).not.toContain(own[0].id);

    // two leftovers leave one place in the song's three, and the goal takes it
    const deck = deckOf(blue);
    const goal = createGoal(blue, deck, { kind: "melody", minBpm: 50, targetBpm: 80 });
    const left = deck.cards.filter((c) => c.family === "melody" && store.cards[c.id] && c.id !== own[0].id).slice(0, 2).map((c) => c.id);
    expect(left).toHaveLength(2);
    const aimed = planCurriculum(deck, store, DAY, { tuneId: blue.id, carry: left, goal });
    expect(aimed.ids.filter((id) => deck.cards.find((c) => c.id === id)!.family === "melody")).toHaveLength(3);
  });

  it("offers the whole tune as soon as its parts are learnt, even while parts of it are due", () => {
    const store = empty();
    const parts = mixed.cards.filter((c) => c.tuneId === first.id && c.family === "melody" && c.step && !["hear", "tune"].includes(c.step.kind));
    for (const c of parts) store.cards[c.id] = met(3, c.goalBpm);
    const tune = mixed.cards.find((c) => c.tuneId === first.id && c.step?.kind === "tune")!;
    const run = mixed.cards.find((c) => c.tuneId === first.id && c.run)!;
    const plan = planCurriculum(mixed, store, DAY, { tuneId: blue.id });
    expect(plan.ids).toContain(tune.id);
    expect(plan.ids.some((id) => parts.some((c) => c.id === id))).toBe(true);
    expect(planCurriculum(mixed, store, DAY, { tuneId: blue.id, short: true }).ids).toContain(tune.id);
    // and once that is known, the run-through
    store.cards[tune.id] = { ...met(3, tune.goalBpm), due: addDays(DAY, 3) };
    expect(planCurriculum(mixed, store, DAY, { tuneId: blue.id }).ids).toContain(run.id);
  });

  it("grows by the next phrase at once, and by more only after the other songs have had their turn", () => {
    const card = (id: string) => ({ family: id.startsWith("m") ? "melody" as const : "ear" as const, tuneId: id.slice(1, 2) });
    const queue = ["ma1", "ea1", "mb1", "mc1", "ec1"];
    expect(growthIndex(queue, 0, "a", 0, card)).toBe(1);
    expect(growthIndex(queue, 0, "a", 1, card)).toBe(4);
    expect(growthIndex(queue, 3, "c", 1, card)).toBe(4);
  });

  it("keeps unconfirmed thin songs out of the plan while keeping other songs and shared technique", () => {
    const store = returning();
    const skipped = planCurriculum(mixed, store, DAY, { tuneId: blue.id, skipSongs: new Set([first.id]) });
    expect(skipped.ids.some((id) => byId.get(id)!.tuneId === first.id)).toBe(false);
    expect(skipped.ids.some((id) => byId.get(id)!.tuneId === blue.id && byId.get(id)!.family === "melody")).toBe(true);
    expect(skipped.ids.some((id) => byId.get(id)!.family === "technique")).toBe(true);

    // even when the lead song itself is unconfirmed thin, guests and shared foundations still run
    const leadSkipped = planCurriculum(mixed, store, DAY, { tuneId: blue.id, skipSongs: new Set([blue.id]) });
    expect(leadSkipped.ids.some((id) => byId.get(id)!.tuneId === blue.id && byId.get(id)!.family === "melody")).toBe(false);
    expect(leadSkipped.ids.some((id) => byId.get(id)!.tuneId === first.id && byId.get(id)!.family === "melody")).toBe(true);
    expect(leadSkipped.ids.some((id) => byId.get(id)!.family === "technique")).toBe(true);
  });

  it("plans a structured next round avoiding just-played cards instead of repeating them", () => {
    const store = returning();
    const round1 = planCurriculum(mixed, store, DAY, { tuneId: blue.id });
    const round2 = planCurriculum(mixed, store, DAY, { tuneId: blue.id, avoid: new Set(round1.ids) });
    expect(round2.ids.length).toBeGreaterThan(0);
    expect(round2.ids.some((id) => round1.ids.includes(id))).toBe(false);
    expect(round2.blocks.length).toBeGreaterThan(0);
  });

  it("still schedules the next unlocked chunk when a song's opening chunk is already carried over, and rounds out brand-new sessions with side work", () => {
    const plain = buildDeck(blue, buildTimeline(blue), { round: `${DAY}:1`, seen: {}, foundations: [] });
    const firstChunk = plain.cards.find((c) => c.family === "melody" && c.step?.kind === "new")!;
    const plan = planCurriculum(plain, empty(), DAY, { tuneId: blue.id, carry: [firstChunk.id] });
    const melodies = plan.ids.filter((id) => plain.cards.find((c) => c.id === id)?.family === "melody");
    const sides = plan.ids.filter((id) => plain.cards.find((c) => c.id === id)?.family !== "melody");
    expect(melodies[0]).toBe(firstChunk.id);
    expect(melodies.length).toBeGreaterThanOrEqual(2);
    expect(sides.length).toBeGreaterThanOrEqual(1);
  });
});

describe("part density check", () => {
  it("flags sparse or mostly-rest parts as thin and accepts normal melodies", () => {
    expect(partDensity(blue).thin).toBe(false);
    expect(partDensity(first).thin).toBe(false);
    const bar = (rest: boolean) => ({
      barIndex: 0,
      chordSymbols: [],
      notes: rest
        ? [{ rest: true, midi: 0, vexKey: "b/4", accidental: null, duration: "w" as const, dotted: false, startBeat: 0, durationBeats: 4, string: 0, fret: 0 }]
        : [{ rest: false, midi: 60, vexKey: "c/5", accidental: null, duration: "q" as const, dotted: false, startBeat: 0, durationBeats: 1, string: 1, fret: 1 },
           { rest: true, midi: 0, vexKey: "b/4", accidental: null, duration: "h" as const, dotted: true, startBeat: 1, durationBeats: 3, string: 0, fret: 0 }],
    });
    const sparse = { bars: [bar(false), bar(true), bar(true), bar(false)] };
    expect(partDensity(sparse)).toMatchObject({ thin: true, notes: 2, bars: 4 });
    // long silent stretch inside an 8-bar piece
    const gappy = { bars: [...blue.bars.slice(0, 4), bar(true), bar(true), bar(true), bar(true)] };
    expect(partDensity(gappy)).toMatchObject({ thin: true, longestGap: 4 });
  });
});

describe("progress across the change to 2-bar units", () => {
  it("seeds new unit cards wholly covered by old units with the lowest box and slowest clean tempo", () => {
    const store = empty();
    store.cards["mel:new:0-3"] = { box: 4, due: "2026-12-09", bpm: 96, seen: 6, clean: 5, last: "clean", bestCleanBpm: 100 };
    store.cards[`${first.id}::mel:new:0-3`] = { box: 2, due: DAY, bpm: 70, seen: 2, clean: 1, last: "ok", bestCleanBpm: 72 };
    const seeded = seedUnits(mixed, store);
    expect(seeded.cards["mel:new:0-1"]).toMatchObject({ box: 4, bestCleanBpm: 100, due: "2026-12-09" });
    expect(seeded.cards["mel:join:0-3"]).toMatchObject({ box: 4, bestCleanBpm: 100 });
    expect(seeded.cards[`${first.id}::mel:new:2-3`]).toMatchObject({ box: 2, bestCleanBpm: 72 });
    expect(seeded.cards["mel:new:4-5"]).toBeUndefined(); // not covered: new music stays new
    expect(seedUnits(mixed, seeded)).toBe(seeded);
  });
});

describe("the carry-over queue", () => {
  beforeEach(() => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
      key: (index: number) => [...saved.keys()][index] ?? null,
      get length() { return saved.size; },
    });
  });

  it("names exercises absolutely so a session led by another tune still finds them", () => {
    const guest = mixed.cards.find((c) => c.tuneId === first.id && c.family === "melody")!;
    const own = mixed.cards.find((c) => c.tuneId === blue.id && c.family === "melody")!;
    saveCarry([absoluteId(guest), absoluteId(own), "tech:pyramid:core"], DAY);
    expect(validCarry(JSON.parse(localStorage.getItem(CARRY_KEY)!))).toBe(true);
    expect(carriedIn(mixed, loadCarry())).toEqual([guest.id, own.id, "tech:pyramid:core"]);
    // the other tune leading: the same exercises, under that deck's own ids
    const flipped = mixDecks(deckOf(first), [{ tuneId: blue.id, deck: deckOf(blue) }]);
    expect(carriedIn(flipped, loadCarry())).toEqual([guest.id.split("::")[1], `${blue.id}::${own.id}`, "tech:pyramid:core"]);
    saveCarry([], DAY);
    expect(loadCarry()).toBeNull();
  });

  it("does not take a melody of the player's own for one more song", () => {
    const own = { ...mixed.cards.find((c) => c.family === "melody")!, id: "custom:lick", tuneId: "custom:lick", needs: undefined, step: undefined };
    const plan = planCurriculum({ ...mixed, cards: [...mixed.cards, own] }, empty(), DAY, { tuneId: blue.id });
    expect(plan.blocks.filter((b) => b.role === "music" && b.cards.includes(own.id))).toEqual([]);
  });
});
