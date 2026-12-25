// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { float32ToInt16, int16ToFloat32 } from "../platform/idb";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InputApi } from "../listen/useInput";
import {
  buildAacAudioSpecificConfig,
  encodeWav,
  muxAacToM4a,
  renderProjectMix,
} from "../studio/encode";
import {
  computePeaks,
  effectiveTrimBounds,
  sanitizeFilename,
  type StudioRecordingMeta,
} from "../studio/model";
import {
  deleteStudioProject,
  listStudioProjects,
  loadStudioProjectAudio,
  resetStudioMemoryCacheForTests,
  saveStudioProject,
  saveStudioTrackAudio,
} from "../studio/storage";
import { StudioRoom } from "../studio/StudioRoom";

const SR = 48000;

function sine(seconds: number, freqHz = 220, amp = 0.25, sr = SR): Float32Array {
  const len = Math.round(seconds * sr);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
  }
  return out;
}

function makeProject(overrides: Partial<StudioRecordingMeta> = {}): StudioRecordingMeta {
  return {
    id: "rec-test-1",
    title: "Late Night Riff",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    sampleRate: SR,
    durationS: 2,
    trimStartS: 0,
    trimEndS: 2,
    normalize: true,
    bpm: null,
    tracks: [
      {
        id: "trk-test-1",
        name: "Guitar",
        createdAt: 1_700_000_000_000,
        sampleRate: SR,
        durationS: 2,
        offsetS: 0,
        volume: 1,
        pan: 0,
        tone: "raw",
        muted: false,
        peaks: [{ min: -0.25, max: 0.25 }],
      },
    ],
    ...overrides,
  };
}

function stubInput(): InputApi {
  return {
    status: "idle",
    error: null,
    devices: [],
    deviceId: null,
    setDeviceId: vi.fn(),
    start: vi.fn(async () => undefined),
    stop: vi.fn(),
    level: { current: 0 },
    subscribe: vi.fn(() => () => undefined),
    paused: false,
    autoStart: vi.fn(),
    stream: () => null,
  };
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function findBox(bytes: Uint8Array, tag: string, start = 0, end = bytes.length): { offset: number; size: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    const size = view.getUint32(pos, false);
    if (size < 8 || pos + size > end) break;
    if (readFourCC(bytes, pos + 4) === tag) return { offset: pos, size };
    pos += size;
  }
  return null;
}

describe("studio model, mixdown & encoders", () => {
  it("sanitizes titles into share-friendly filenames and preserves PCM round-trips", () => {
    expect(sanitizeFilename("Idea for Babe!! (Acoustic #2)", "m4a")).toBe("idea-for-babe-acoustic-2.m4a");
    expect(sanitizeFilename("   ", "wav")).toBe("guitar-recording.wav");

    const src = new Float32Array([-1, -0.5, 0, 0.5, 0.99]);
    const restored = int16ToFloat32(float32ToInt16(src));
    for (let i = 0; i < src.length; i++) {
      expect(Math.abs(restored[i] - src[i])).toBeLessThan(0.001);
    }

    const peaks = computePeaks(sine(0.5, 440, 0.6), 40);
    expect(peaks).toHaveLength(40);
    expect(Math.max(...peaks.map((p) => p.max))).toBeGreaterThan(0.55);
  });

  it("renders trimmed, normalized, mute/solo-aware mixes and valid 16-bit WAV headers", async () => {
    const meta = makeProject({
      trimStartS: 0.5,
      trimEndS: 1.5,
      normalize: true,
      tracks: [
        {
          id: "trk-a",
          name: "Rhythm",
          createdAt: 1,
          sampleRate: SR,
          durationS: 2,
          offsetS: 0,
          volume: 1,
          pan: -0.4,
          tone: "clean",
          muted: false,
          peaks: [],
        },
        {
          id: "trk-b",
          name: "Muted track",
          createdAt: 2,
          sampleRate: SR,
          durationS: 2,
          offsetS: 0,
          volume: 1,
          pan: 0.4,
          tone: "raw",
          muted: true,
          peaks: [],
        },
      ],
    });
    const audio = new Map([
      ["trk-a", { sampleRate: SR, samples: sine(2, 220, 0.12) }],
      ["trk-b", { sampleRate: SR, samples: sine(2, 880, 0.8) }],
    ]);

    const mix = await renderProjectMix(meta, audio, null);
    expect(mix.channels).toBe(2);
    expect(mix.left.length).toBe(SR); // 1.0 s trimmed window
    expect(mix.right).not.toBeNull();
    // Panned left -> left channel louder than right, and normalized near -1 dBFS (~0.89).
    let peakL = 0;
    let peakR = 0;
    for (let i = 0; i < mix.left.length; i++) {
      peakL = Math.max(peakL, Math.abs(mix.left[i]));
      peakR = Math.max(peakR, Math.abs(mix.right![i]));
    }
    expect(peakL).toBeGreaterThan(0.8);
    expect(peakL).toBeLessThanOrEqual(0.96);
    expect(peakL).toBeGreaterThan(peakR * 1.4);

    const wav = encodeWav(mix);
    const view = new DataView(wav.buffer);
    expect(readFourCC(wav, 0)).toBe("RIFF");
    expect(readFourCC(wav, 8)).toBe("WAVE");
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(SR);
    expect(wav.byteLength).toBe(44 + SR * 2 * 2);
  });

  it("muxes AAC-LC frames into a fast-start ISO BMFF .m4a with exact mdat chunk offset", () => {
    // 48 kHz stereo AAC-LC AudioSpecificConfig is 0x11 0x90; 48 kHz mono is 0x11 0x88.
    expect([...buildAacAudioSpecificConfig(48000, 2)]).toEqual([0x11, 0x90]);
    expect([...buildAacAudioSpecificConfig(48000, 1)]).toEqual([0x11, 0x88]);
    expect([...buildAacAudioSpecificConfig(44100, 2)]).toEqual([0x12, 0x10]);

    const frames = [new Uint8Array([1, 2, 3, 4]), new Uint8Array([5, 6, 7, 8, 9, 10])];
    const bytes = muxAacToM4a({
      frames,
      sampleRate: 48000,
      channels: 2,
      totalSamples: 2048,
      bitrate: 192_000,
    });
    const view = new DataView(bytes.buffer);

    const ftyp = findBox(bytes, "ftyp");
    const moov = findBox(bytes, "moov");
    const mdat = findBox(bytes, "mdat");
    expect(ftyp).not.toBeNull();
    expect(moov).not.toBeNull();
    expect(mdat).not.toBeNull();
    // Fast-start order: ftyp -> moov -> mdat
    expect(ftyp!.offset).toBe(0);
    expect(moov!.offset).toBe(ftyp!.size);
    expect(mdat!.offset).toBe(moov!.offset + moov!.size);
    expect(readFourCC(bytes, ftyp!.offset + 8)).toBe("M4A ");

    // Locate stco inside moov -> trak -> mdia -> minf -> stbl -> stco and check offset matches mdat payload.
    const trak = findBox(bytes, "trak", moov!.offset + 8, moov!.offset + moov!.size)!;
    const mdia = findBox(bytes, "mdia", trak.offset + 8, trak.offset + trak.size)!;
    const minf = findBox(bytes, "minf", mdia.offset + 8, mdia.offset + mdia.size)!;
    const stbl = findBox(bytes, "stbl", minf.offset + 8, minf.offset + minf.size)!;
    const stco = findBox(bytes, "stco", stbl.offset + 8, stbl.offset + stbl.size)!;
    const stsz = findBox(bytes, "stsz", stbl.offset + 8, stbl.offset + stbl.size)!;
    const chunkOffset = view.getUint32(stco.offset + 16, false);
    expect(chunkOffset).toBe(mdat!.offset + 8);
    expect(view.getUint32(stsz.offset + 16, false)).toBe(2);
    expect(view.getUint32(stsz.offset + 20, false)).toBe(4);
    expect(view.getUint32(stsz.offset + 24, false)).toBe(6);
    expect([...bytes.slice(chunkOffset, chunkOffset + 10)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("clamps trim bounds safely", () => {
    expect(effectiveTrimBounds({ durationS: 10, trimStartS: 0, trimEndS: 0 })).toEqual({ startS: 0, endS: 10, spanS: 10 });
    expect(effectiveTrimBounds({ durationS: 10, trimStartS: 3, trimEndS: 8 })).toEqual({ startS: 3, endS: 8, spanS: 5 });
  });
});

describe("studio IndexedDB storage & room UI", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    resetStudioMemoryCacheForTests();
    const existing = await listStudioProjects();
    for (const p of existing) await deleteStudioProject(p);
  });

  afterEach(() => {
    if (root) {
      act(() => { root!.unmount(); });
      root = null;
    }
    host?.remove();
    host = null;
  });

  it("persists, reloads, and deletes multi-track studio projects in IndexedDB", async () => {
    const project = makeProject({ id: "rec-db-1", title: "Acoustic Sketch" });
    const samples = sine(0.5, 330, 0.4);
    expect(await saveStudioProject(project)).toBe(true);
    expect(await saveStudioTrackAudio(project.id, project.tracks[0].id, SR, samples)).toBe(true);

    // Clear in-memory cache so reload truly exercises IndexedDB.
    resetStudioMemoryCacheForTests();
    const loadedList = await listStudioProjects();
    expect(loadedList.map((p) => p.title)).toEqual(["Acoustic Sketch"]);

    const loadedAudio = await loadStudioProjectAudio(loadedList[0]);
    const track = loadedAudio.get(project.tracks[0].id);
    expect(track).toBeDefined();
    expect(track!.samples.length).toBe(samples.length);

    await deleteStudioProject(loadedList[0]);
    resetStudioMemoryCacheForTests();
    expect(await listStudioProjects()).toHaveLength(0);
  });

  it("renders StudioRoom with saved recordings, inline rename, and WAV download", async () => {
    const project = makeProject({ id: "rec-ui-1", title: "For My GF" });
    await saveStudioProject(project);
    await saveStudioTrackAudio(project.id, project.tracks[0].id, SR, sine(0.4, 261.6, 0.3));

    const createUrl = vi.fn(() => "blob:studio-test");
    const revokeUrl = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL: createUrl, revokeObjectURL: revokeUrl });

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(<StudioRoom input={stubInput()} onClose={vi.fn()} />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(host.textContent).toContain("For My GF");
    const titleInput = host.querySelector<HTMLInputElement>(".st-title-input");
    expect(titleInput?.value).toBe("For My GF");

    // Click WAV export button and confirm a Blob download URL is generated.
    const wavBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("WAV"));
    expect(wavBtn).toBeDefined();
    await act(async () => {
      wavBtn!.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(createUrl).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });
});
