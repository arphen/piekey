import { describe, expect, it } from "vitest";
import { CEILING, CEILING_RANGE, ceilingShape } from "../audio/ceiling";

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
