// @vitest-environment jsdom
import { expect, it } from "vitest";
import { parseBackup } from "../tunes/backup";
import { parseValue, validStoredValue } from "../sync/model";

const backup = (storage: Record<string, unknown>, tunes: unknown[] = []) => JSON.stringify({ format: "fretboard-focus-backup", version: 1, createdAt: "", recordings: "excluded", tunes,
  storage: Object.fromEntries(Object.entries(storage).map(([key, value]) => [key, JSON.stringify(value)])) });

it("refuses practice data the exchange could never carry, before touching anything", () => {
  for (const [key, value] of Object.entries({
    "guitar-freeplay": [{ day: 1 }], "guitar-freeplay-log-v1": { v: 1, episodes: [{}] }, "guitar-ear-v1": { progress: {} }, "guitar-scale-shapes": { v: 1 },
    "guitar-triads-v1": { v: 1, cards: { c: { box: 1, due: "2026-12-20", seen: 1, right: 2 } } }, "guitar-session-set": [1], "guitar-learn:one": { step: -1, done: [] },
  })) expect(() => parseBackup(backup({ [key]: value })), key).toThrow(key);
  const tune = { name: "One", xml: "<score/>" };
  expect(() => parseBackup(backup({}, [{ ...tune, id: "x".repeat(513) }]))).toThrow("invalid tune");
  expect(() => parseBackup(backup({}, [{ ...tune, id: "x", octaveShift: 9 }]))).toThrow("invalid tune");
});

it("gives an old song history without settings the ones the exchange needs", () => {
  const { storage } = parseBackup(backup({ "guitar-song-deck:one": { v: 1, cards: {}, sessions: [] } }));
  expect(parseValue(storage["guitar-song-deck:one"])).toMatchObject({ settings: {} });
  expect(validStoredValue("guitar-song-deck:one", storage["guitar-song-deck:one"])).toBe(true);
});
