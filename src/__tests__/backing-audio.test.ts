import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAKEUP_TRIM } from "../audio/volume";

const audio = vi.hoisted(() => ({
  now: 0,
  sources: [] as { buffer: unknown; started: [number, number] | null; stopped: number | null; gain: { value: number } | null; throwOnStop?: boolean }[],
}));

vi.mock("tone", () => {
  const rawContext = {
    get currentTime() { return audio.now; },
    createBufferSource() {
      const rec: (typeof audio.sources)[number] = { buffer: null, started: null, stopped: null, gain: null };
      audio.sources.push(rec);
      return {
        set buffer(b: unknown) { rec.buffer = b; },
        playbackRate: { value: 1, setValueAtTime() { /* tempo is not under test */ } },
        connect(node: { gain: { value: number } }) { rec.gain = node.gain; },
        disconnect() { /* nothing to undo */ },
        start(t: number, at: number) { rec.started = [t, at]; },
        stop(t?: number) {
          if (rec.throwOnStop) throw new DOMException("already ended", "InvalidStateError");
          rec.stopped = t ?? audio.now;
        },
      };
    },
    createGain: () => ({ gain: { value: 1 }, connect() { /* output */ }, disconnect() { /* output */ } }),
  };
  return { getContext: () => ({ rawContext }), getDestination: () => ({}), connect() { /* output */ } };
});
vi.mock("../audio/context", () => ({ ensureAudio: vi.fn() }));

import { BackingAudioPlayer } from "../sing/backingAudio";

const song = (duration: number) => ({ duration }) as AudioBuffer;
const last = () => audio.sources[audio.sources.length - 1];

describe("a recording that plays along", () => {
  beforeEach(() => {
    audio.now = 0;
    audio.sources = [];
  });

  // 60 bpm: a beat is a second. Four beats of music, then a bar to breathe.
  const pass = (n: number) => ({ beat: 0, time: 10 + n * 8, spb: 1, pass: n });
  const player = (buffer = song(300)) => {
    const p = new BackingAudioPlayer();
    p.setTrack({ buffer, baseBpm: 60, offsetMs: 0 });
    return p;
  };

  it("is silent in the bar between two passes of a loop", () => {
    const p = player();
    p.follow(pass(0));
    expect(last().started).toEqual([10, 0]);
    p.follow({ ...pass(0), beat: 3.5, time: 13.5, until: 14 });
    expect(last().stopped).toBe(14);

    audio.now = 15; // breathing: a nudge now belongs to the next pass
    p.setTrack({ buffer: song(300), baseBpm: 60, offsetMs: 500 });
    expect(audio.sources).toHaveLength(1);
    p.follow(pass(1));
    expect(audio.sources).toHaveLength(2);
    expect(last()).toMatchObject({ started: [18, 0.5], stopped: null });
  });

  it("moves the start when the tempo changes before the recording's first sample", () => {
    const p = new BackingAudioPlayer();
    p.setTrack({ buffer: song(300), baseBpm: 60, offsetMs: -2000 });
    p.follow(pass(0));
    expect(last().started).toEqual([12, 0]);
    audio.now = 10.9;
    p.follow({ beat: 1, time: 11, spb: 0.5, pass: 0 }); // two beats in is now half a second away
    expect(audio.sources[0].stopped).toBeLessThan(12);
    expect(last().started).toEqual([11.5, 0]);
  });

  it("comes in where the song is when it is chosen halfway, and never past the end of a pass", () => {
    const p = new BackingAudioPlayer();
    p.follow(pass(0));
    expect(audio.sources).toHaveLength(0);
    audio.now = 12;
    p.setTrack({ buffer: song(300), baseBpm: 60, offsetMs: 0 });
    expect(last().started![0]).toBeCloseTo(12.03);
    expect(last().started![1]).toBeCloseTo(2.03);
    p.setTrack(null);
    expect(last().stopped).toBeLessThanOrEqual(12);
    p.follow({ ...pass(0), beat: 3, time: 13, until: 14 });
    p.setTrack({ buffer: song(300), baseBpm: 60, offsetMs: -8000 }); // would only begin at 18
    expect(audio.sources).toHaveLength(1);
  });

  it("goes quiet at once when stopped, also with the next pass already booked", () => {
    const p = player();
    p.follow(pass(0));
    audio.now = 17.8;
    p.follow(pass(1));
    expect(audio.sources.map((s) => s.stopped)).toEqual([18, null]);
    p.stop();
    expect(audio.sources.map((s) => s.stopped)).toEqual([17.8, 17.8]);
  });

  it("does not play on through a short turnaround once the next pass is booked", () => {
    const p = player();
    p.follow({ ...pass(0), until: 14 });
    audio.now = 13.9;
    p.follow({ beat: 0, time: 14.1, spb: 1, pass: 1 });
    expect(audio.sources[0].stopped).toBe(14);
  });

  it("changes to another recording while playing, at the place the music has reached", () => {
    const p = player();
    p.follow(pass(0));
    audio.now = 12;
    const other = song(200);
    p.setTrack({ buffer: other, baseBpm: 60, offsetMs: 0 });
    expect(audio.sources[0].stopped).toBeCloseTo(12.03);
    expect(last().buffer).toBe(other);
    expect(last().started?.[0]).toBeCloseTo(12.03);
    expect(last().started?.[1]).toBeCloseTo(2.03);
  });

  it("starts nothing once the recording is over, and takes the master's make-up gain back out", () => {
    const p = player(song(2));
    p.follow(pass(0));
    expect(last().gain?.value).toBeCloseTo(0.85 * MAKEUP_TRIM, 3);
    audio.sources = [];
    p.follow({ beat: 30, time: 40, spb: 1, pass: 1 });
    p.follow({ beat: 31, time: 41, spb: 1, pass: 1 });
    expect(audio.sources).toHaveLength(0);
    p.stop();
  });

  it("tolerates an already-ended source throwing on stopAt during follow or track change", () => {
    const p = player();
    p.follow(pass(0));
    audio.sources[0].throwOnStop = true;
    expect(() => p.follow({ ...pass(0), until: 14 })).not.toThrow();
    expect(() => p.setTrack(null)).not.toThrow();
  });
});
