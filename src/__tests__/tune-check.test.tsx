// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as pitch from "../listen/pitch";
import { TuneCheck } from "../tools/TuneCheck";
import { fakeInput } from "./kit/input";

describe("TuneCheck visual up/down pitch cues", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows explicit up/down directional cues when a string is flat or sharp and locks green in tune", async () => {
    const { input, emit: emitNote } = fakeInput();
    let hz: number | null = null;
    vi.spyOn(pitch, "pitchOf").mockImplementation(() => (hz ? { frequency: hz, clarity: 0.96, rms: 0.1 } : { frequency: null, clarity: 0, rms: 0 }));

    await act(async () => root.render(<TuneCheck input={input} onDone={() => undefined} onSkip={() => undefined} />));

    const emit = async (frequency: number) => {
      hz = frequency;
      await act(async () => {
        emitNote(45, performance.now());
        vi.advanceTimersByTime(120);
      });
    };

    // A2 = 110 Hz; 108.4 Hz is ~-25¢ flat -> Tune up
    await emit(108.4);
    const tune = host.querySelector(".ss-tune")!;
    expect(tune.getAttribute("data-dir")).toBe("up");
    expect(host.querySelector(".ss-tune-side.is-up")?.classList.contains("is-active")).toBe(true);
    expect(host.querySelectorAll(".ss-tune-strings li")[1].classList.contains("is-flat")).toBe(true);
    expect(host.querySelector(".ss-tune-say")?.textContent).toContain("Tune up");

    // 111.6 Hz is ~+25¢ sharp -> Tune down
    await emit(111.6);
    expect(tune.getAttribute("data-dir")).toBe("down");
    expect(host.querySelector(".ss-tune-side.is-down")?.classList.contains("is-active")).toBe(true);
    expect(host.querySelectorAll(".ss-tune-strings li")[1].classList.contains("is-sharp")).toBe(true);
    expect(host.querySelector(".ss-tune-say")?.textContent).toContain("Tune down");

    // 110.0 Hz is 0¢ -> In tune lock
    await emit(110.0);
    expect(tune.getAttribute("data-dir")).toBe("lock");
    expect(host.querySelectorAll(".ss-tune-strings li")[1].classList.contains("is-lock")).toBe(true);
    expect(host.querySelector(".ss-tune-say")?.textContent).toContain("In tune");
  });
});
