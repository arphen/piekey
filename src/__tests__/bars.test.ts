// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { NoteResult } from "../core/contract";
import { barKey, barsHeard, createBreakdown, isValidBarBook, passageCeiling, updateBars, weakBars } from "../song/bars";
import { buildDeck } from "../song/deck";
import { parseTuneEntry } from "../tunes/library";
import { buildTimeline } from "../tunes/order";
import { STARTER_ENTRY } from "../tunes/starter";

const sheet = parseTuneEntry(STARTER_ENTRY);
const deck = buildDeck(sheet, buildTimeline(sheet));
const unit = deck.cards.find((c) => c.step?.kind === "new")!;
const join = deck.cards.find((c) => c.step?.kind === "join")!;
/** Results for a unit where the bars in `missing` (slots) miss and the rest land. */
const pass = (card = unit, missing: number[] = []): NoteResult[] =>
  card.tl.targets.map((t, i) => (i < card.first || i > card.last ? null : missing.includes(t.slot) ? "miss" : "hit"));

describe("the bar picture", () => {
  it("weights the latest pass, keeps the tempo a bar held up at, and names weak bars weakest first", () => {
    let book = updateBars({}, barsHeard(unit, pass(unit, [unit.to])), { bpm: 80, day: "2026-12-05" });
    const [a, b] = [unit.tl.slots[unit.from].bar, unit.tl.slots[unit.to].bar];
    expect(book[barKey(a)]).toMatchObject({ land: 1, held: 80, n: 1 });
    expect(book[barKey(b)]).toMatchObject({ land: 0, held: 0 });
    book = updateBars(book, barsHeard(unit, pass(unit)), { bpm: 92, day: "2026-12-06" });
    expect(book[barKey(b)].land).toBeCloseTo(0.3);
    expect(book[barKey(b)].held).toBe(92);
    expect(weakBars(book, unit)).toEqual([b]);
    expect(isValidBarBook(book)).toBe(true);
    expect(isValidBarBook({ x: { land: 2, held: 0, n: 1, day: "" } })).toBe(false);
    // tunes mixed into another's session keep their bars apart
    expect(Object.keys(updateBars({}, barsHeard(unit, pass()), { bpm: null, day: "d", tune: "t2" }))[0]).toBe(`t2::${a}`);
  });

  it("puts a passage's real ceiling at its weakest bar once every bar has held up", () => {
    const bars = [...new Set(join.tl.slots.slice(join.from, join.to + 1).map((s) => s.bar))];
    const book = Object.fromEntries(bars.map((bar, i) => [barKey(bar), { land: 1, held: 100 - i * 8, n: 3, day: "d" }]));
    expect(passageCeiling(book, join)).toBe(100 - (bars.length - 1) * 8);
    delete book[barKey(bars[0])];
    expect(passageCeiling(book, join)).toBeNull();
  });
});

describe("breaking a unit down", () => {
  it("takes out the one bar that keeps failing while the rest of the unit holds", () => {
    const bd = createBreakdown(unit);
    expect(bd.pass(pass(unit, [unit.to]))).toBeNull();
    const spot = bd.pass(pass(unit, [unit.to]));
    expect(spot).toMatchObject({ from: unit.to, to: unit.to });
    // the whole unit falling apart is not one bar's problem
    const all = createBreakdown(unit);
    all.pass(pass(unit, [unit.from, unit.to]));
    expect(all.pass(pass(unit, [unit.from, unit.to]))).toBeNull();
  });

  it("checks first on a new visit: a bar weak last time goes alone only if it is still weak", () => {
    const weak = [unit.tl.slots[unit.to].bar];
    expect(createBreakdown(unit).check(pass(unit), weak)).toBeNull();
    expect(createBreakdown(unit).check(pass(unit, [unit.to]), weak)).toMatchObject({ from: unit.to, to: unit.to });
  });
});
