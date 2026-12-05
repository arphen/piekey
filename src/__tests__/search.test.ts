import { describe, expect, it } from "vitest";
import { distance, initSearch, searchSummary, stepSearch, type SearchOptions, type SearchState } from "../follow/search";
import { ECHO_LEVELS, intervalKey, recordCall, START_LEVEL, validEcho, weakInterval, type EchoStats } from "../song/echoStats";
import { recordSet, slowFrets, validNeck } from "../song/neckStats";

const anyOctave = (targets: number[]): SearchOptions => ({ anyOctave: true, accept: (p, i) => p % 12 === targets[i] % 12 });

/** Play notes into a search: each held for `frames` frames, picked afresh, with gaps between. */
function play(targets: number[], notes: number[], opts = anyOctave(targets), frames = 8) {
  let s: SearchState = initSearch(targets.length);
  let now = 0;
  for (const midi of notes) {
    for (let k = 0; k < 3; k++) s = stepSearch(s, targets, { midi: null, rms: 0, now: (now += 25) }, opts);
    for (let k = 0; k < frames; k++) s = stepSearch(s, targets, { midi, rms: k === 0 ? 0.05 : 0.03, now: (now += 25) }, opts);
  }
  return s;
}

describe("searching for notes", () => {
  it("waits on each note, counts wrong ones with a distance hint, and never moves on for them", () => {
    const targets = [60, 64, 67];
    const s = play(targets, [62, 60, 65, 63, 64, 67]);
    expect(s.index).toBe(3);
    expect(s.tries).toEqual([1, 2, 0]);
    expect(s.path).toEqual([62, 60, 65, 63, 64, 67]);
    const mid = play(targets, [62, 60, 65]);
    expect(mid.index).toBe(1);
    expect(mid.hint).toBe(-1); // E is a semitone below the F just played
    expect(searchSummary(s)).toMatchObject({ notes: 3, wrong: 3, clean: true });
    expect(searchSummary({ ...s, tries: [3, 2, 1] }).clean).toBe(false);
  });

  it("measures distance in the octave nearest the note played, or exactly on a string", () => {
    expect(distance(62, 60, true)).toBe(-2);
    expect(distance(71, 60, true)).toBe(1);
    expect(distance(55, 60, true)).toBe(5);
    expect(distance(40, 52, false)).toBe(12);
  });

  it("does not count a found note's ringing octave or overtones as a wrong try, unless picked afresh", () => {
    const targets = [45, 50];
    let s = play(targets, [45], { anyOctave: false, accept: (p, i) => p === targets[i] });
    let now = 10_000;
    s = { ...s, ringing: { midi: 45, until: Number.POSITIVE_INFINITY } };
    for (let k = 0; k < 10; k++) s = stepSearch(s, targets, { midi: 57, rms: 0.02, now: (now += 25) }, { anyOctave: false, accept: (p, i) => p === targets[i] });
    expect(s.tries[1]).toBe(0);
  });
});

describe("echo progress, measured with intent", () => {
  const empty: EchoStats = { v: 1, level: START_LEVEL, calls: 0, notes: 0, wrong: 0, ms: 0, first: [0, 0], intervals: {} };

  it("keeps first-note accuracy and every interval by direction and size, and adapts the level", () => {
    const quick = recordCall(empty, { targets: [60, 64, 62, 67], tries: [0, 0, 0, 0], found: [900, 1200, 800, 1000] });
    expect(quick.level).toBe(START_LEVEL + 1);
    expect(quick.first).toEqual([1, 1]);
    expect(quick.intervals).toEqual({ "+4": [1, 1], "-2": [1, 1], "+5": [1, 1] });
    const hard = recordCall(quick, { targets: [60, 55, 60], tries: [2, 3, 2], found: [9000, 12000, 8000] });
    expect(hard.level).toBe(START_LEVEL);
    expect(hard.first).toEqual([2, 1]);
    expect(validEcho(hard)).toBe(true);
    expect(intervalKey(-17)).toBe("-12");
    expect(ECHO_LEVELS[START_LEVEL - 1].notes).toBeGreaterThan(2);
  });

  it("names a weak interval only once it has been heard often enough and found first time under half the time", () => {
    let stats = empty;
    for (let i = 0; i < 3; i++) stats = recordCall(stats, { targets: [60, 65], tries: [0, 2], found: [1000, 3000] });
    expect(weakInterval(stats)).toBeNull();
    stats = recordCall(stats, { targets: [60, 65], tries: [0, 1], found: [1000, 3000] });
    expect(weakInterval(stats)).toBe(5);
  });
});

describe("the neck, measured", () => {
  it("keeps every fret's time to find and brings the slow ones back first", () => {
    const stats = recordSet({ v: 1, frets: {} }, [
      { string: 5, fret: 3, ms: 1200, wrong: 0 },
      { string: 5, fret: 8, ms: 5200, wrong: 1 },
      { string: 5, fret: 1, ms: null, wrong: 0 },
    ]);
    expect(stats.frets).toEqual({ "5:3": [1, 1200, 0], "5:8": [1, 5200, 1] });
    expect(slowFrets(stats, 5)).toEqual([8, 3]);
    expect(validNeck(stats)).toBe(true);
    expect(validNeck({ v: 1, frets: { "9:1": [1, 1, 1] } })).toBe(false);
  });
});
