// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { midiOf } from "../listen/pitch";
import type { InputFrame } from "../listen/useInput";
import { createVirtualGuitar, renderFrame } from "../listen/virtualGuitar";

const frameAt = (midis: number[], ms: number): InputFrame => {
  const { buf, rms } = renderFrame(midis.map((midi) => ({ midi, startedAt: 0 })), ms, 4096);
  return { buf, sampleRate: 48000, now: ms, rms };
};

describe("the virtual guitar", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("sounds notes the real pitch detector hears, from the low E string up", () => {
    for (const midi of [40, 45, 52, 64, 76]) expect(midiOf(frameAt([midi], 200))).toBe(midi);
    expect(midiOf(frameAt([], 200))).toBeNull();
  });

  it("stamps the attack of each struck note and falls silent when released", () => {
    vi.useFakeTimers();
    const guitar = createVirtualGuitar();
    const frames: InputFrame[] = [];
    const stop = guitar.api.subscribe((frame) => frames.push(frame));
    guitar.control.play(64, 300);
    guitar.emit(performance.now() + 100);
    expect(frames[0].attacks).toHaveLength(1);
    expect(frames[0].rms).toBeGreaterThan(0.05);
    guitar.emit(performance.now() + 150);
    expect(frames[1].attacks).toHaveLength(0);
    vi.advanceTimersByTime(300);
    guitar.emit();
    expect(frames[2].rms).toBe(0);
    stop();
  });

  it("cancels an in-flight sequence when released and ignores empty chords", async () => {
    vi.useFakeTimers();
    const guitar = createVirtualGuitar();
    const frames: InputFrame[] = [];
    const stop = guitar.api.subscribe((frame) => frames.push(frame));
    guitar.control.play([], 100);
    guitar.emit();
    expect(frames[0].attacks).toHaveLength(0);
    expect(frames[0].rms).toBe(0);

    void guitar.control.sequence([[64, 200], [67, 200]]);
    guitar.emit(performance.now() + 50);
    expect(frames[1].rms).toBeGreaterThan(0.05);
    guitar.control.release();
    await vi.advanceTimersByTimeAsync(500);
    guitar.emit(performance.now() + 50);
    expect(frames[2].rms).toBe(0);
    expect(frames[2].attacks).toHaveLength(0);
    stop();
  });
});
