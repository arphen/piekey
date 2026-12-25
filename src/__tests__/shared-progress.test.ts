// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { buildPracticeDashboard } from "../overview/dashboard";
import { foundationProgress } from "../overview/homeTree";
import { loadSharedSkills, loadStore, saveStore, sharedProgress, type CardState } from "../song/leitner";

const state = (box: number, seen: number): CardState => ({ box, seen, clean: seen, due: "2026-12-20", bpm: 80, last: "clean" });
const ID = "tech:spider";

describe("exercises shared by every tune", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the newer plays when a tune opened earlier saves its old copy", () => {
    const a = loadStore("a");
    saveStore("a", { ...a, cards: { [ID]: state(1, 1) } });
    const early = loadStore("a"); // still open, as in another window
    const b = loadStore("b");
    saveStore("b", { ...b, cards: { [ID]: state(3, 4) }, credit: { [ID]: 0.5 } });
    saveStore("a", { ...early, settings: { ...early.settings, voice: true } });
    expect(loadSharedSkills().cards[ID]).toMatchObject({ box: 3, seen: 4 });
    expect(loadSharedSkills().credit[ID]).toBe(0.5);
    expect(sharedProgress().cards[ID].seen).toBe(4);

    // Its own next result does count
    const again = loadStore("a");
    saveStore("a", { ...again, cards: { [ID]: state(4, 5) } });
    expect(loadSharedSkills().cards[ID]).toMatchObject({ box: 4, seen: 5 });
  });

  it("counts a shared exercise once, by its furthest copy, and adds up days without a finished session", () => {
    const empty = loadStore("none");
    const attempt = (secs: number) => ({ id: "mel:new:0-1", day: "2026-12-20", result: "clean" as const, bpm: 80, share: 1, secs, from: 0, to: 1 });
    const board = buildPracticeDashboard([
      { tuneId: "a", store: { ...empty, cards: { [ID]: state(1, 1) }, history: [attempt(200)] } },
      { tuneId: "b", store: { ...empty, cards: { [ID]: state(5, 9) }, history: [attempt(400)] } },
    ], "2026-12-21");
    expect(board.boxCounts).toEqual([0, 0, 0, 0, 1]);
    expect(board).toMatchObject({ totalMinutes: 10, totalSessions: 1 });
  });

  it("reads a foundation the same from its exercise and from free play", () => {
    const track = { id: "b", bpm: 60, needs: "a" };
    const none = { cards: {}, credit: {} };
    expect(foundationProgress(track, {}, none)).toMatchObject({ status: "unexplored", locked: true, bpm: 60 });
    expect(foundationProgress(track, { foundationFill: new Map([["a", 0.4], ["b", 0.85]]), foundationTempo: new Map([["b", 92]]) }, none))
      .toMatchObject({ status: "mastered", locked: false, bpm: 92, box: 0 });
  });
});
