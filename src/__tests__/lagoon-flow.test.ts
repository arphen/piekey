import { describe, expect, it } from "vitest";
import { advanceClock, placeOf, startClock, turnOf } from "../components/abyssal/flowClock";

describe("lagoon flow clock", () => {
  it("only ever restarts a pond while the other one hides it, at any frame rate", () => {
    for (const dt of [1 / 60, 1 / 30, 0.13]) {
      let clock = startClock();
      let resets = 0;
      expect(turnOf(clock)).toBe(0);
      for (let t = 0; t < 200; t += dt) {
        const tick = advanceClock(clock, dt, 36 + 8 * Math.sin(t)); // the pace changes as she plays
        clock = tick.clock;
        if (tick.resetA) { resets++; expect(turnOf(clock)).toBeGreaterThan(0.999); }
        if (tick.resetB) { resets++; expect(turnOf(clock)).toBeLessThan(0.001); }
      }
      expect(resets).toBeGreaterThan(8);
    }
  });

  it("grows each new pond from somewhere else, starting at home", () => {
    expect(placeOf(0)).toEqual([0, 0]);
    let clock = startClock();
    const seen = new Set([clock.a, clock.b]);
    for (let i = 0; i < 40; i++) {
      const tick = advanceClock(clock, 10, 40);
      clock = tick.clock;
      if (tick.resetA) { expect(seen.has(clock.a)).toBe(false); seen.add(clock.a); }
      if (tick.resetB) { expect(seen.has(clock.b)).toBe(false); seen.add(clock.b); }
    }
    const places = [...seen].map((g) => placeOf(g).join());
    expect(new Set(places).size).toBe(places.length);
  });
});
