import { describe, expect, it } from "vitest";
import { LoopClock } from "../looper/loopClock";

const SR = 48000;
const loop = (bpm: number, bars: number, beatsPerBar = 4) => ({ bpm, beatsPerBar, totalBeats: bars * beatsPerBar, loopSamples: (bars * beatsPerBar * 60 * SR) / bpm });

describe("the looper's clock", () => {
  it("counts a loop in over rolling drums, and off again, without moving a beat", () => {
    const clock = new LoopClock();
    clock.startJam(120, 4, 10, SR);
    const beat = clock.stepS(6); // an eighth the drums have booked
    const bar = clock.nextBar(11.2, SR, 1);
    expect(bar.timeS).toBeCloseTo(12.06, 6);
    expect(bar.beatsUntil).toBeCloseTo(1.72, 6);

    const steps = clock.countOnto(loop(120, 2), bar.timeS, SR);
    expect(clock.stepS(6 - steps)).toBeCloseTo(beat, 4);
    expect(clock.at(11.2)).toMatchObject({ countingIn: true, countInBeat: 2, countInBeats: 4, cycle: -1 });

    const back = clock.backToJam(11.3, SR)!;
    expect(clock.stepS(6 - steps + back)).toBeCloseTo(beat, 4);
    expect(clock.at(11.3)).toMatchObject({ playing: true, countingIn: false, beatInBar: 2 });
    expect(clock.backToJam(11.3, SR)).toBeNull();
  });

  it("waits with the count while the drums finish their bar", () => {
    const clock = new LoopClock();
    clock.startJam(120, 4, 0, SR);
    clock.countOnto(loop(120, 1), clock.nextBar(1.9, SR, 1).timeS, SR);
    expect(clock.at(1.95)).toMatchObject({ countingIn: true, countInBeat: -1, beatInBar: 3 });
  });

  it("ends an open take at the coming bar line, or the one after when that is too close", () => {
    const clock = new LoopClock();
    clock.start(loop(60, 4), 0, 0, SR, 1);
    expect(clock.takeEnd(3, SR, 0, 1.6)).toMatchObject({ totalBars: 1, timeS: 5 });
    expect(clock.takeEnd(4, SR, 0, 1.6)).toMatchObject({ totalBars: 2, timeS: 9 });
    expect(clock.takeEnd(4, SR, 2, 1.6)).toMatchObject({ totalBars: 3 });
  });

  it("knows the round, bar and beat that is heard", () => {
    const clock = new LoopClock();
    clock.start(loop(60, 2, 3), 0, 0, SR, 1);
    expect(clock.at(1 + 6 + 4.5)).toMatchObject({ cycle: 1, barIndex: 1, beatInBar: 1, beatInLoop: 4, phase: 0.75 });
    clock.stop();
    expect(clock.at(12)).toMatchObject({ playing: false, phase: 0 });
  });
});
