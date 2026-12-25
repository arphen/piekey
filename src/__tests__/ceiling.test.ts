import { describe, expect, it } from "vitest";
import { autoMakeupDb, CEILING, CEILING_RANGE, ceilingShape, GLUE, LIMITER } from "../audio/ceiling";

describe("the last stage before the speakers", () => {
  const out = (level: number) => ceilingShape(level / CEILING_RANGE);

  it("leaves normal levels alone and never reaches full scale", () => {
    for (const level of [0, 0.01, 0.4, 0.8, -0.8]) expect(out(level)).toBeCloseTo(level, 6);
    let last = 0;
    for (let level = 0; level <= CEILING_RANGE; level += 0.01) {
      expect(out(level)).toBeGreaterThanOrEqual(last);
      expect(out(level)).toBeLessThanOrEqual(CEILING);
      expect(out(-level)).toBeCloseTo(-out(level), 9);
      last = out(level);
    }
  });
});

it("takes out exactly the gain browsers add to the master's compressor and limiter", () => {
  // Measured in Chromium: a quiet tone through the master bus comes out 5.02 dB louder with BASE_MAKEUP_DB = 5
  expect(autoMakeupDb(GLUE)).toBeCloseTo(1.1, 1);
  expect(autoMakeupDb(LIMITER)).toBeCloseTo(0.855, 3);
});
