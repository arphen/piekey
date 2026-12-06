// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { getKey, getTune, positionsFor } from "../core";
import type { ReadingLevel } from "../core/contract";
import { Score, barBeams } from "../components/Score";
import { StaveNote } from "vexflow";
import { generateReading } from "../reading";

// jsdom has no layout: give VexFlow text measurement and ResizeObserver something to work with.
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(SVGElement.prototype as any).getBBox = () => ({ x: 0, y: 0, width: 10, height: 10 });
(globalThis as any).ResizeObserver = class {
  constructor(private cb: (e: { contentRect: { width: number } }[]) => void) {}
  observe() {
    this.cb([{ contentRect: { width: 900 } }]);
  }
  disconnect() {}
};

for (const tonic of ["A", "G", "Eb", "F#"]) {
  for (const level of [1, 2, 3, 4] as ReadingLevel[]) {
    it(`renders ${tonic} minor level ${level}`, () => {
      const key = getKey(tonic);
      const ex = generateReading({
        tune: getTune(1, key),
        key,
        level,
        loop: { start: 0, end: 7 },
        position: positionsFor(key)[0],
        seed: 3,
      });
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      act(() => root.render(<Score exercise={ex} activeStep={2} results={["hit", "miss"]} showFingering />));
      const notes = host.querySelectorAll(".vf-stavenote");
      expect(notes.length).toBe(ex.bars.flatMap((b) => b.notes).length);
      expect(host.querySelectorAll(".vf-stavenote.is-active").length).toBe(1);
      act(() => root.unmount());
    });
  }
}

it("keeps concealed memory notes and connecting marks hidden after scoring, with optional bar-start landmarks", () => {
  const key = getKey("A");
  const exercise = generateReading({ tune: getTune(1, key), key, level: 2, loop: { start: 0, end: 1 }, position: positionsFor(key)[0], seed: 3 });
  exercise.bars[0].notes.find((note) => !note.rest)!.tieToNext = true;
  const hideBars = exercise.bars.map((_, index) => index);
  const count = exercise.bars.flatMap((bar) => bar.notes.filter((note) => !note.rest)).length;
  const results = Array.from({ length: count }, () => "hit" as const);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (noteVisibility: "played" | "landmarks" | "hidden") => act(() => root.render(<Score exercise={exercise} activeStep={1} results={results} showFingering={false} hideBars={hideBars} noteVisibility={noteVisibility} />));
  render("hidden");
  expect(host.querySelectorAll("[data-note].is-hidden")).toHaveLength(count);
  const links = [...host.querySelectorAll(".vf-score-note-links")];
  expect(links.length).toBeGreaterThan(0);
  expect(links.some((element) => element.children.length > 0)).toBe(true);
  expect(links.every((element) => element.getAttribute("opacity") === "0")).toBe(true);
  render("landmarks");
  expect(host.querySelectorAll("[data-note]:not(.is-hidden)")).toHaveLength(exercise.bars.length);
  render("played");
  expect(host.querySelectorAll("[data-note].is-hidden")).toHaveLength(0);
  expect(links.every((element) => element.getAttribute("opacity") === "1")).toBe(true);
  act(() => root.unmount());
  host.remove();
});

it("draws the flowing score with one marked note per flow note, the repeat on new paper", async () => {
  const { ScoreFlow } = await import("../components/ScoreFlow");
  const { flowOf } = await import("../tunes/flow");
  const { buildTimeline } = await import("../tunes/order");
  const key = getKey("A");
  const ex = generateReading({ tune: getTune(1, key), key, level: 2, loop: { start: 0, end: 3 }, position: positionsFor(key)[0], seed: 3 });
  ex.bars[0] = { ...ex.bars[0], repeatStart: true };
  ex.bars[1] = { ...ex.bars[1], repeatEnd: 2 };
  const sheet = { bars: ex.bars, barNumbers: ex.bars.map((_, i) => String(i + 1)), keySignature: ex.keySignature, timeSignature: "4/4", comp: [] };
  const tl = buildTimeline(sheet);
  const flow = flowOf(sheet, tl, 0, tl.slots.length - 1, 0, tl.targets.length - 1);
  const results = flow.printed.map((_, i) => (i === 0 ? "hit" : null)) as ("hit" | null)[];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<ScoreFlow flow={flow} results={results} active={flow.notesOf[1]} follow={null} lookahead={11} />));
  const marked = host.querySelectorAll(".vf-stavenote[data-note]");
  expect(flow.bars.map((b) => b.bar)).toEqual([0, 1, 0, 1, 2, 3]);
  expect(marked.length).toBe(flow.printed.length);
  expect(host.querySelectorAll(".vf-stavenote.is-hit")[0]?.getAttribute("data-note")).toBe("0");
  expect(host.querySelector(".vf-stavenote.is-active")?.getAttribute("data-note")).toBe(String(flow.notesOf[1][0]));
  act(() => root.unmount());
});

it("does not beam across silent gaps, rests, or beat boundaries in sparse bars", () => {
  const mk = (startBeat: number, duration: "8" | "q" | "h", durationBeats: number, rest = false, dotted = false) => ({
    rest, midi: rest ? 0 : 60, vexKey: rest ? "b/4" : "c/5", accidental: null, duration, dotted, startBeat, durationBeats, string: 0, fret: 0,
  });
  const toSn = (notes: ReturnType<typeof mk>[]) =>
    notes.map((n) => new StaveNote({ keys: [n.rest ? "b/4" : n.vexKey], duration: n.dotted ? `${n.duration}d` : n.duration, type: n.rest ? "r" : undefined, auto_stem: !n.rest }));

  // Two 8ths separated by a gap (even without an explicit rest) must never beam across the bar
  const gapped = [mk(0, "8", 0.5), mk(3.5, "8", 0.5)];
  expect(barBeams({ barIndex: 0, chordSymbols: [], notes: gapped }, toSn(gapped), "4/4")).toHaveLength(0);

  // Two 8ths with a rest between them must not beam across the rest
  const withRest = [mk(0, "8", 0.5), mk(0.5, "h", 2, true), mk(2.5, "q", 1, true), mk(3.5, "8", 0.5)];
  expect(barBeams({ barIndex: 0, chordSymbols: [], notes: withRest }, toSn(withRest), "4/4")).toHaveLength(0);

  // Dotted quarter (1.5 beats) + three 8ths: beat-2.5 8th stands alone, beats 3 & 3.5 beam together
  const dotted = [mk(0, "q", 1.5, false, true), mk(1.5, "8", 0.5), mk(2, "8", 0.5), mk(2.5, "8", 0.5)];
  const beams = barBeams({ barIndex: 0, chordSymbols: [], notes: dotted }, toSn(dotted), "4/4");
  expect(beams).toHaveLength(1);
  expect(beams[0].getNotes()).toHaveLength(2);
});

it("engraves readable ledger lines and staff bands instead of VexFlow's dark #444 default", async () => {
  const { ScoreFlow } = await import("../components/ScoreFlow");
  const { flowOf } = await import("../tunes/flow");
  const { buildTimeline } = await import("../tunes/order");
  const bar = {
    barIndex: 0,
    chordSymbols: [],
    notes: [
      { rest: false, midi: 45, vexKey: "a/3", accidental: null, duration: "h" as const, dotted: false, startBeat: 0, durationBeats: 2, string: 4, fret: 0 },
      { rest: false, midi: 48, vexKey: "c/4", accidental: null, duration: "h" as const, dotted: false, startBeat: 2, durationBeats: 2, string: 4, fret: 3 },
    ],
  };
  const exercise = { bars: [bar], keySignature: "C", timeSignature: "4/4" };

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<Score exercise={exercise} activeStep={-1} results={[]} showFingering={false} zoom={1.5} />));
  const ledgers = [...host.querySelectorAll('.vf-stavenote > path[fill="none"]')];
  expect(ledgers.length).toBeGreaterThanOrEqual(3); // a/3 has 2 ledgers, c/4 has 1
  expect(ledgers.every((p) => p.getAttribute("stroke") !== "#444")).toBe(true);
  expect(host.querySelectorAll(".score-staff-band")).toHaveLength(1);

  const sheet = { bars: [bar], barNumbers: ["1"], keySignature: "C", timeSignature: "4/4", comp: [] };
  const tl = buildTimeline(sheet);
  const flow = flowOf(sheet, tl, 0, 0, 0, tl.targets.length - 1);
  act(() => root.render(<ScoreFlow flow={flow} results={[null, null]} active={[]} follow={null} lookahead={9.5} scale={1.38} />));
  const flowLedgers = [...host.querySelectorAll('.vf-stavenote > path[fill="none"]')];
  expect(flowLedgers.length).toBeGreaterThanOrEqual(3);
  expect(flowLedgers.every((p) => p.getAttribute("stroke") !== "#444")).toBe(true);
  expect(host.querySelectorAll(".flow-staff-band")).toHaveLength(1);

  act(() => root.unmount());
  host.remove();
});

it("renders degree and interval noteLabels with distinct tones for out-of-key degrees and intervals", () => {
  const bar = {
    barIndex: 0,
    chordSymbols: [],
    notes: [
      { rest: false, midi: 72, vexKey: "c/5", accidental: null, duration: "q" as const, dotted: false, startBeat: 0, durationBeats: 1, string: 1, fret: 1 },
      { rest: false, midi: 70, vexKey: "a#/4", accidental: "#" as const, duration: "q" as const, dotted: false, startBeat: 1, durationBeats: 1, string: 2, fret: 3 },
      { rest: false, midi: 69, vexKey: "a/4", accidental: "n" as const, duration: "h" as const, dotted: false, startBeat: 2, durationBeats: 2, string: 2, fret: 2 },
    ],
  };
  const exercise = { bars: [bar], keySignature: "C", timeSignature: "4/4" };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);

  act(() =>
    root.render(
      <Score
        exercise={exercise}
        activeStep={-1}
        results={[]}
        showFingering={false}
        noteLabels={["1", "♭7", "6"]}
        noteLabelTones={["scale", "outside", "scale"]}
      />,
    ),
  );
  const texts = [...host.querySelectorAll("svg text")];
  const labelFor = (t: string) => texts.find((el) => el.textContent === t);
  expect(labelFor("1")).toBeTruthy();
  expect(labelFor("♭7")).toBeTruthy();
  expect(labelFor("6")).toBeTruthy();
  expect(labelFor("♭7")?.getAttribute("fill")).not.toBe(labelFor("1")?.getAttribute("fill"));

  act(() =>
    root.render(
      <Score
        exercise={exercise}
        activeStep={-1}
        results={[]}
        showFingering={false}
        noteLabels={[null, "↓M2", "↓m2"]}
        noteLabelTones={[null, "interval", "interval"]}
      />,
    ),
  );
  const ivTexts = [...host.querySelectorAll("svg text")].map((el) => el.textContent);
  expect(ivTexts).toContain("↓M2");
  expect(ivTexts).toContain("↓m2");

  act(() => root.unmount());
  host.remove();
});
