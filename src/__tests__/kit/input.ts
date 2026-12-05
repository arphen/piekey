// Shared doubles for the shared mic input (InputApi). Tests choose exact notes without
// synthesizing audio: a frame carries its MIDI note in buf[0] (-1 for silence), and mockPitch()
// makes listen/pitch.midiOf read it back. For the real pitch detector, build frames with
// renderFrame from listen/virtualGuitar.ts instead (see virtual-guitar.test.ts).
import { vi } from "vitest";
import * as pitch from "../../listen/pitch";
import type { InputApi, InputFrame } from "../../listen/useInput";

export function noteFrame(midi: number | null, now: number): InputFrame {
  return { buf: Float32Array.of(midi ?? -1), sampleRate: 48000, rms: midi === null ? 0 : 0.1, now };
}

/** Make midiOf read the note a noteFrame carries. Restore it with the returned spy's mockRestore(). */
export function mockPitch() {
  return vi.spyOn(pitch, "midiOf").mockImplementation((frame) => (frame.buf[0] < 0 ? null : frame.buf[0]));
}

/** A listening input whose frames the test emits by hand. */
export function fakeInput(overrides: Partial<InputApi> = {}) {
  const listeners = new Set<(frame: InputFrame) => void>();
  const input: InputApi = {
    status: "listening", error: null, devices: [], deviceId: null, paused: false,
    level: { current: 0 }, setDeviceId() {}, async start() {}, stop() {}, autoStart() {},
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    ...overrides,
  };
  const emit = (midi: number | null, now: number) => listeners.forEach((hear) => hear(noteFrame(midi, now)));
  return { input, listeners, emit };
}
