import { afterEach, expect, it, vi } from "vitest";
import { applyVocalAutotune, defaultAutotuneSettings } from "../looper/autotune";
import { Tuner } from "../looper/tuner";

vi.mock("../looper/autotune", async (original) => ({ ...await original<typeof import("../looper/autotune")>(), applyVocalAutotune: vi.fn((samples: Float32Array) => samples) }));
afterEach(() => vi.unstubAllGlobals());

it("goes on to the next take when one cannot be tuned, with or without a worker", async () => {
  const settings = defaultAutotuneSettings();
  const take = new Float32Array(4);
  vi.stubGlobal("Worker", class { postMessage() { throw new Error("cannot be sent"); } terminate() { /* gone */ } });
  vi.mocked(applyVocalAutotune).mockImplementationOnce(() => { throw new Error("no pitch"); });
  const tuner = new Tuner();
  const results = await Promise.all([tuner.tune("a", take, 48000, settings), tuner.tune("b", take, 48000, settings)]);
  expect(results).toEqual([null, take]);
});
