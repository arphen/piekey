// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { previewSpy, mockDestination, mockBusRamps } = vi.hoisted(() => ({
  previewSpy: vi.fn(async () => undefined),
  mockDestination: {},
  mockBusRamps: [] as { db: number; ramp: number }[],
}));

vi.mock("tone", () => ({
  getDestination: () => mockDestination,
  getContext: () => ({ rawContext: {} }),
  Volume: class {
    volume = {
      value: 0,
      linearRampTo: (db: number, ramp: number) => {
        this.volume.value = db;
        mockBusRamps.push({ db, ramp });
      },
      rampTo: (db: number, ramp: number) => {
        this.volume.value = db;
        mockBusRamps.push({ db, ramp });
      },
    };
    constructor(v = 0) {
      this.volume.value = v;
    }
    toDestination() {
      return this;
    }
    dispose() {}
  },
}));

vi.mock("../song/cues", () => ({ previewSound: previewSpy }));

import * as Tone from "tone";
import { GUITAR_TONE_KEY, readGuitarTone, resetGuitarToneForTests } from "../audio/tone";
import {
  applyVolumeDb,
  attachMasterVolume,
  BASE_MAKEUP_DB,
  categoryOffsetDb,
  categoryRoomScale,
  createBus,
  DEFAULT_AUDIO_VOLUME,
  masterGainDb,
  parseAudioVolume,
  readAudioVolume,
  resetAudioVolume,
  resetAudioVolumeForTests,
  setAudioVolume,
  speechVolume,
  toggleAudioMute,
  VOLUME_STORAGE_KEY,
} from "../audio/volume";
import { VolumeControl } from "../components/VolumeControl";
import { syncableStorageKey } from "../sync/model";

const saved = new Map<string, string>();
let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  saved.clear();
  mockBusRamps.length = 0;
  previewSpy.mockClear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); },
    removeItem: (key: string) => { saved.delete(key); },
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetAudioVolumeForTests();
  resetGuitarToneForTests();
});

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = undefined;
  host = undefined;
  resetAudioVolumeForTests();
  resetGuitarToneForTests();
  vi.unstubAllGlobals();
});

describe("audio volume model and bus wiring", () => {
  it("computes perceptual gain below 100%, healthy makeup at 100%, and clean boost up to 200%", () => {
    expect(masterGainDb(0, false)).toBe(-Infinity);
    expect(masterGainDb(100, true)).toBe(-Infinity);
    expect(masterGainDb(100, false)).toBeCloseTo(BASE_MAKEUP_DB, 5);
    expect(masterGainDb(50, false)).toBeLessThan(masterGainDb(100, false) - 9);
    expect(masterGainDb(150, false)).toBeCloseTo(BASE_MAKEUP_DB + 5, 5);
    expect(masterGainDb(200, false)).toBeCloseTo(BASE_MAKEUP_DB + 10, 5);

    expect(categoryOffsetDb(0)).toBe(-Infinity);
    expect(categoryOffsetDb(100)).toBeCloseTo(0, 5);
    expect(categoryOffsetDb(50)).toBeLessThan(-8);
    expect(categoryOffsetDb(150)).toBeCloseTo(6, 5);
  });

  it("persists device-local settings, clamps invalid values, and stays out of sync", () => {
    expect(syncableStorageKey(VOLUME_STORAGE_KEY)).toBe(false);
    expect(parseAudioVolume("not-json")).toEqual(DEFAULT_AUDIO_VOLUME);
    expect(parseAudioVolume(JSON.stringify({ master: 999, muted: "no", band: -10, melody: 180, click: 75 }))).toEqual({
      master: 200,
      muted: false,
      band: 0,
      melody: 150,
      click: 75,
    });

    setAudioVolume({ master: 145, band: 80 });
    expect(readAudioVolume()).toMatchObject({ master: 145, muted: false, band: 80 });

    // Muting preserves master level; raising master auto-unmutes
    toggleAudioMute();
    expect(readAudioVolume()).toMatchObject({ master: 145, muted: true });
    expect(speechVolume()).toBe(0);

    setAudioVolume({ master: 120 });
    expect(readAudioVolume()).toMatchObject({ master: 120, muted: false });
    expect(speechVolume()).toBeGreaterThan(0);

    // The room follows the slider all the way: silent with it, and up by as much as the dry sound
    setAudioVolume({ band: 150 });
    expect(20 * Math.log10(categoryRoomScale("band"))).toBeCloseTo(categoryOffsetDb(150), 5);
    setAudioVolume({ band: 0 });
    expect(categoryRoomScale("band")).toBe(0);

    resetAudioVolume();
    expect(readAudioVolume()).toEqual(DEFAULT_AUDIO_VOLUME);
  });

  it("syncs master and category Tone buses live as settings change", () => {
    const masterNode = new Tone.Volume(0);
    const detachMaster = attachMasterVolume(masterNode);
    const bandBus = createBus("band", -2);

    expect(masterNode.volume.value).toBeCloseTo(BASE_MAKEUP_DB, 5);
    expect(bandBus.node.volume.value).toBeCloseTo(-2, 5);

    setAudioVolume({ master: 160 });
    expect(masterNode.volume.value).toBeCloseTo(BASE_MAKEUP_DB + 6, 5);

    toggleAudioMute();
    expect(masterNode.volume.value).toBe(-Infinity);

    setAudioVolume({ band: 150 });
    expect(bandBus.node.volume.value).toBeCloseTo(4, 5);

    detachMaster();
    bandBus.dispose();
  });
});

it("moves a fader with an approach, which Chrome keeps even when the sound ends first", () => {
  const calls: unknown[][] = [];
  const vol = {
    immediate: () => 3,
    volume: { setRampPoint: (t: number) => calls.push(["from", t]), setTargetAtTime: (...a: number[]) => calls.push(["to", ...a]), linearRampTo: () => calls.push(["ramp"]) },
  };
  applyVolumeDb(vol as unknown as Tone.Volume, -Infinity);
  expect(calls).toEqual([["from", 3], ["to", -Infinity, 3, 0.01]]);
});

describe("VolumeControl popover", () => {
  it("opens, adjusts presets/mute/reset/test, and traps Escape before outer listeners", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(<VolumeControl />); });

    const trigger = host.querySelector<HTMLButtonElement>(".shell-volume")!;
    expect(trigger.textContent).toContain("100%");

    act(() => { trigger.click(); });
    expect(host.querySelector(".vol-popover")).not.toBeNull();

    // Boost preset updates trigger and shows peak-limited boost caption
    const boostBtn = [...host.querySelectorAll<HTMLButtonElement>(".vol-preset")].find((b) => b.textContent === "150%")!;
    act(() => { boostBtn.click(); });
    expect(readAudioVolume().master).toBe(150);
    expect(trigger.textContent).toContain("150%");
    expect(host.textContent).toContain("Boost active");

    // Test button triggers preview sound
    const testBtn = [...host.querySelectorAll<HTMLButtonElement>(".vol-chip")].find((b) => b.textContent === "Test")!;
    act(() => { testBtn.click(); });
    expect(previewSpy).toHaveBeenCalledTimes(1);

    // Mute toggles cleanly and disables Test
    const muteBtn = host.querySelector<HTMLButtonElement>(".vol-mute")!;
    act(() => { muteBtn.click(); });
    expect(trigger.textContent).toContain("Muted");
    expect(testBtn.disabled).toBe(true);

    // Reset restores defaults
    const resetBtn = [...host.querySelectorAll<HTMLButtonElement>(".vol-chip")].find((b) => b.textContent === "Reset")!;
    act(() => { resetBtn.click(); });
    expect(readAudioVolume()).toEqual(DEFAULT_AUDIO_VOLUME);
    expect(trigger.textContent).toContain("100%");

    // Switching guitar tone persists device-locally and plays a preview chord when unmuted
    expect(syncableStorageKey(GUITAR_TONE_KEY)).toBe(false);
    expect(readGuitarTone()).toBe("steel");
    const nylonBtn = [...host.querySelectorAll<HTMLButtonElement>(".vol-tone-btn")].find((b) => b.textContent === "Nylon")!;
    act(() => { nylonBtn.click(); });
    expect(readGuitarTone()).toBe("nylon");
    expect(saved.get(GUITAR_TONE_KEY)).toBe("nylon");
    expect(previewSpy).toHaveBeenCalledWith("nylon");

    // Escape closes popover without letting a later capture listener (e.g. GuitarTools) close its room
    const outerEscape = vi.fn();
    window.addEventListener("keydown", outerEscape, true);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    window.removeEventListener("keydown", outerEscape, true);
    expect(host.querySelector(".vol-popover")).toBeNull();
    expect(outerEscape).not.toHaveBeenCalled();
  });
});
