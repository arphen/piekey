import { describe, expect, it } from "vitest";
import { captureWorklet, ChannelPicker, type CaptureChannel, type CaptureKind } from "../audio/capture";

type Processor = { process(inputs: Float32Array[][]): boolean; port: { onmessage: ((e: { data: unknown }) => void) | null } };

/** The worklet's processor, run on the page. */
function onPage(kind: CaptureKind) {
  const sent: { type: string; startFrame: number; data: Float32Array }[] = [];
  const scope: { currentFrame: number; made: (new () => Processor) | null } = { currentFrame: 0, made: null };
  class Base { port = { onmessage: null, postMessage: (m: (typeof sent)[number]) => sent.push(m) }; }
  new Function("scope", "AudioWorkletProcessor", "registerProcessor", `with (scope) { ${captureWorklet(kind)} }`)(scope, Base, (_: string, made: new () => Processor) => { scope.made = made; });
  const processor = new scope.made!();
  return { sent, scope, processor };
}

describe("recording an input", () => {
  const kind: CaptureKind = { name: "test", chunk: 512, smooth: 0.9, ratio: 1.8 };

  it("chooses the same input on the audio thread as in browsers without one", () => {
    const { sent, scope, processor } = onPage(kind);
    const picker = new ChannelPicker(kind.smooth, kind.ratio);
    const expected: number[] = [];
    const modes: CaptureChannel[] = ["auto", "ch2", "auto", "sum", "ch1", "auto"];
    let block = 0;
    for (const mode of modes) {
      processor.port.onmessage!({ data: { cmd: "channel", mode } });
      picker.mode = mode;
      for (let b = 0; b < 32; b++, block++) {
        scope.currentFrame = block * 128;
        const level = (ch: number) => (Math.floor(block / 11) % 2 === ch ? 0.4 : 0.01);
        const [a, z] = [0, 1].map((ch) => Float32Array.from({ length: 128 }, (_, i) => level(ch) * Math.sin(block * 128 + i * (ch + 2))));
        processor.process([[a, z]]);
        expected.push(...picker.read(a, z));
      }
    }
    const recorded = sent.flatMap((m) => [...m.data]);
    expect(recorded).toHaveLength(expected.length);
    expect(recorded.every((v, i) => Math.abs(v - expected[i]) < 1e-7)).toBe(true);
    expect(new Set(recorded.map((v) => Math.sign(v))).size).toBeGreaterThan(1);
  });

  it("records a single input as it is, and stops when told", () => {
    const { sent, processor } = onPage(kind);
    const block = new Float32Array(128).fill(0.25);
    for (let b = 0; b < 4; b++) processor.process([[block]]);
    expect(sent[0]).toMatchObject({ type: "chunk", startFrame: 0 });
    expect(sent[0].data).toEqual(new Float32Array(512).fill(0.25));
    processor.port.onmessage!({ data: { cmd: "close" } });
    expect(processor.process([[block]])).toBe(false);
  });

  it("flushes partial chunks on mid-chunk dropouts so post-gap samples keep their true frame", () => {
    const { sent, scope, processor } = onPage(kind);
    for (let b = 0; b < 2; b++) {
      scope.currentFrame = b * 128;
      processor.process([[new Float32Array(128).fill(0.1)]]);
    }
    // Simulate a 256-frame audio-thread dropout mid-chunk (256 -> 512)
    for (let b = 4; b < 8; b++) {
      scope.currentFrame = b * 128;
      processor.process([[new Float32Array(128).fill(0.5)]]);
    }
    expect(sent[0]).toMatchObject({ startFrame: 0 });
    expect(sent[0].data.length).toBe(256);
    expect(sent[1]).toMatchObject({ startFrame: 512 });
    expect(sent[1].data.length).toBe(512);
    expect(sent[1].data[0]).toBeCloseTo(0.5);
  });

  it("switches immediately on a clear attack in auto mode without losing the transient", () => {
    const picker = new ChannelPicker(0.94, 2.1);
    const silent = new Float32Array(128);
    const hit = new Float32Array(128).fill(0.2);
    const first = picker.read(silent, hit);
    // Switches on the very first 128-sample block with a 1-block crossfade ending at ch1's full level.
    expect(first[first.length - 1]).toBeCloseTo(0.2, 5);
  });
});
