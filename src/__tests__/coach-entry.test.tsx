// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setInputSetup } from "../audio/setup";
import { SongCoach, type RoomHandle, type RoomRequest } from "../components/SongCoach";
import { TunePicker } from "../components/TunePicker";
import { GoalChooser } from "../components/GoalChooser";
import * as freeRoom from "../components/FreePlay";
import type { InputApi, InputFrame } from "../listen/useInput";
import * as pitch from "../listen/pitch";
import { keepPracticeWrite } from "../platform/practiceWindow";
import { buildDeck } from "../song/deck";
import { createGoal, getGoals, GOALS_KEY } from "../song/goals";
import { loadStore } from "../song/leitner";
import { APP_STATE_KEY, loadAppState, loadPartialSession, PARTIAL_SESSION_KEY, resolvePartialSession, saveAppState, savePartialSession, type PartialSession } from "../song/resume";
import { syncableStorageKey } from "../sync/model";
import { IDLE_BEAT } from "../song/pulse";
import * as cues from "../song/cues";
import type { SessionApi } from "../song/useSession";
import { parseTuneEntry } from "../tunes/library";
import { buildTimeline } from "../tunes/order";
import { STARTER_ENTRY } from "../tunes/starter";
import { passageId } from "../tunes/passage";
import type { ReactNode } from "react";

const mocked = vi.hoisted(() => ({ session: undefined as unknown as SessionApi, calibrated: false, suspended: false, free: 0, initialQueue: undefined as readonly string[] | undefined }));

vi.mock("../song/useSession", () => ({
  useSession: (_deck: unknown, _ids: unknown, _input: unknown, options?: { suspended?: boolean; initialQueue?: readonly string[] }) => {
    mocked.suspended = Boolean(options?.suspended);
    if (!mocked.suspended && !mocked.session.paused) mocked.free++; // renders in which it could play
    mocked.initialQueue = options?.initialQueue;
    return mocked.session;
  },
}));
vi.mock("../tools/TuneCheck", () => ({ isTuned: () => true, TuneCheck: () => null }));
vi.mock("../components/Score", () => ({ Score: () => null }));
vi.mock("../platform/PracticeWindowBoundary", () => ({ PracticeWindowBoundary: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("../listen/calibration", () => ({ loadProfile: () => mocked.calibrated ? {} : null }));
vi.mock("../components/Calibrate", () => ({
  Calibrate: ({ onDone }: { onDone(): void }) => (
    <div role="dialog" aria-label="calibration">
      <button type="button" onClick={onDone}>skip calibration</button>
    </div>
  ),
}));

function inputAt(status: InputApi["status"], deviceId: string | null = null): InputApi {
  return {
    status, deviceId, error: null, devices: [], paused: false,
    level: { current: 0 }, subscribe: () => () => undefined,
    setDeviceId() {}, async start() {}, stop() {}, autoStart() {},
  };
}

describe("coach entry", () => {
  let root: Root;
  let host: HTMLDivElement;
  let sheet: ReturnType<typeof parseTuneEntry>;
  let tl: ReturnType<typeof buildTimeline>;

  beforeEach(() => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
      key: (index: number) => [...saved.keys()][index] ?? null,
      get length() { return saved.size; },
    });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    setInputSetup(null);
    mocked.calibrated = false;
    mocked.suspended = false;
    mocked.initialQueue = undefined;
    sheet = parseTuneEntry(STARTER_ENTRY);
    tl = buildTimeline(sheet);
    const store = loadStore(sheet.id);
    const ready: Partial<SessionApi> = {
      store, settings: store.settings, running: false, finished: false, paused: false,
      card: undefined, active: -1, keys: { hear: 76, pace: 41, time: 43, next: 44 },
      setMeta() {}, updateSettings() {}, begin: vi.fn(), exit: vi.fn(), elapsed: () => 0,
    };
    mocked.session = ready as SessionApi;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    setInputSetup(null);
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("plans and begins the exact exercise selected before entering the coach", async () => {
    mocked.calibrated = true;
    const deck = buildDeck(sheet, tl);
    const selected = deck.cards.find((card, index) => index > 0 && card.family === "melody");
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} initialCardId={selected!.id} onClose={() => undefined} />));

    expect(host.querySelectorAll(".ss-ready-queue li")).toHaveLength(1);
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(mocked.session.begin).toHaveBeenCalledTimes(1);
    expect(mocked.session.begin).toHaveBeenCalledWith([selected!.id]);
  });

  it("keeps an unchanged saved goal's identity and frozen route at the local creation limit", async () => {
    const deck = buildDeck(sheet, tl);
    const goal = createGoal(sheet, deck, { kind: "melody", minBpm: 50, targetBpm: 80 });
    const goals = Object.fromEntries([goal, ...Array.from({ length: 11 }, (_, index) => ({ ...goal, id: `${goal.id}-${index}` }))].map((entry) => [entry.id, entry]));
    localStorage.setItem(GOALS_KEY, JSON.stringify({ v: 1, byTune: { [sheet.id]: { activeId: goal.id, goals } } }));
    await act(async () => root.render(<GoalChooser sheet={sheet} deck={deck} />));
    await act(async () => { [...host.querySelectorAll("button")].find((button) => button.textContent === "Change goal")!.click(); });
    const use = [...host.querySelectorAll("button")].find((button) => button.textContent === "Use this goal")!;
    expect(use.disabled).toBe(false);
    await act(async () => { use.click(); });
    expect(getGoals().byTune[sheet.id].activeId).toBe(goal.id);
    expect(getGoals().byTune[sheet.id].goals[goal.id]).toEqual(goal);
    expect(Object.keys(getGoals().byTune[sheet.id].goals)).toHaveLength(12);
  });

  it("can begin self-guided practice without opening or scoring an input", async () => {
    const input = inputAt("error");
    input.start = vi.fn(async () => undefined);
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={input} onClose={() => undefined} />));
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("Practise without scoring"));
    expect(button).toBeDefined();
    await act(async () => button!.click());
    expect(mocked.session.begin).toHaveBeenCalledWith(expect.any(Array), true);
    expect(input.start).not.toHaveBeenCalled();
  });

  it("holds a parked room still and releases only the pause parking took", async () => {
    const togglePause = vi.fn();
    const frames: ((frame: never) => void)[] = [];
    const input = inputAt("listening", "guitar");
    input.subscribe = (fn) => { frames.push(fn as (frame: never) => void); return () => undefined; };
    mocked.calibrated = true;
    mocked.session = { ...mocked.session, running: true, paused: false, togglePause } as SessionApi;
    const render = (parked: boolean) => act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={input} parked={parked} onClose={() => undefined} />));
    await render(true);
    expect(mocked.suspended).toBe(true);
    expect(togglePause).toHaveBeenCalledTimes(1);
    expect(host.querySelector(".ss")?.classList.contains("is-parked")).toBe(true);
    mocked.session = { ...mocked.session, paused: true } as SessionApi;
    await render(false);
    expect(togglePause).toHaveBeenCalledTimes(2); // its own pause, released on return
    expect(mocked.suspended).toBe(false);
  });

  it("neither leaves nor changes to another instrument by way of the session it holds", async () => {
    mocked.calibrated = true;
    const card = buildDeck(sheet, tl).cards[0];
    const heard: boolean[] = []; // whether the session was let go of
    const exit = vi.fn(() => { mocked.session.running = false; return null; });
    Object.assign(mocked.session, {
      running: true, card, whole: card, active: -1, queue: [card.id], pos: 0, box: 2, phase: "time",
      passes: [], passLog: [], settling: false, loopMode: "adaptive", setLoopMode() {}, loopLocked: false, tempoLift: null, breathing: false, reentry: 0,
      priorBest: null, bankedBpm: null, freeRide: false, suggestedSpot: null, acceptSpot() {}, dismissSpot() {}, decay: 0, missSerial: 0,
      log: [], results: [], shadows: [], takes: { clean: 0, unclean: 0 }, flow: 0.5, run: 0, needClean: 0, pulse: null, beat: IDLE_BEAT, bpm: card.bpm, target: card.bpm, click: true,
      playback: { playing: false, counting: 0, breathing: false, reentry: 0, beat: IDLE_BEAT, activeTarget: -1, activeSlot: -1, lastPass: null, drift: null, results: [], wrong: [], async play() {}, stop() {}, beatAt: () => null },
      follow: { take: 1, done: false, results: [], wrongAt: [] } as unknown as SessionApi["follow"],
      exit, togglePause: vi.fn(() => { mocked.session.paused = !mocked.session.paused; heard.push(!mocked.session.paused); }),
    } satisfies Partial<SessionApi>);
    vi.spyOn(freeRoom, "FreePlay").mockImplementation(() => <div className="mock-free-room" />);
    const handle: { current: RoomHandle | null } = { current: null };
    const render = (parked: boolean, request?: RoomRequest) => act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} handle={handle} parked={parked} request={request} onClose={() => undefined} />));
    await render(false);
    await render(true);
    expect(heard).toEqual([false]);
    // from another tab straight to the tuner
    mocked.free = 0;
    await render(false, { serial: 1, kind: "tuner" });
    expect(host.querySelector('[aria-label="chromatic tuner"]')).not.toBeNull();
    expect(mocked.suspended).toBe(true);
    expect(mocked.session.paused).toBe(true);
    expect(mocked.free).toBe(0);
    // to free play, and from there to another tune: closing free play must not start the exercise
    await render(false, { serial: 2, kind: "free" });
    heard.length = 0;
    await act(async () => { await handle.current!.leave(); });
    expect(host.querySelector(".mock-free-room")).toBeNull();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(heard).toEqual([]);
  });

  it("returns from rhythm isolation to its original phrase in the selected route", async () => {
    mocked.calibrated = true;
    const source = buildDeck(sheet, tl).cards.find((card) => card.family === "melody" && card.view === "score" && !card.run)!;
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} initialCardId={`rhythm:${source.id}`} onClose={() => undefined} />));
    expect(host.querySelectorAll(".ss-ready-queue li")).toHaveLength(2);
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(mocked.session.begin).toHaveBeenCalledWith([`rhythm:${source.id}`, `rhythm-context:${source.id}`]);
  });

  it("regenerates an exact custom passage and refuses its stale arrangement instead of planning other work", async () => {
    mocked.calibrated = true;
    const id = passageId(sheet, { start: 2, end: 4 });
    await act(async () => root.render(<SongCoach key="current" sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} initialCardId={id} onClose={() => undefined} />));
    expect(host.querySelectorAll(".ss-ready-queue li")).toHaveLength(1);
    expect(host.querySelector(".ss-ready-queue")?.textContent).toContain("playing order 3–5");
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(mocked.session.begin).toHaveBeenCalledWith([id]);
    vi.mocked(mocked.session.begin).mockClear();
    const changed = { ...sheet, tempo: (sheet.tempo ?? 80) + 1 };
    await act(async () => root.render(<SongCoach key="changed" sheet={changed} tl={tl} input={inputAt("listening", "guitar")} initialCardId={id} onClose={() => undefined} />));
    expect(host.querySelectorAll(".ss-ready-queue li")).toHaveLength(0);
    expect(host.textContent).toContain("This passage is unavailable in the current arrangement");
    expect(host.querySelector<HTMLButtonElement>(".ss-begin")?.disabled).toBe(true);
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(mocked.session.begin).not.toHaveBeenCalled();
  });

  it("offers the same memory reveal on the page and the guitar menu's D row", async () => {
    mocked.calibrated = true;
    const card = buildDeck(sheet, tl).cards.find((candidate) => candidate.memory && candidate.family === "melody")!;
    const reveal = vi.fn();
    Object.assign(mocked.session, {
      running: true, card, whole: card, active: -1, queue: [card.id], pos: 0, box: 2,
      phase: "time", memoryStage: "hidden", memoryReview: true, toggleMemoryPage: reveal,
      passes: [], passLog: [], settling: false, loopMode: "adaptive", setLoopMode() {}, loopLocked: false, tempoLift: null, breathing: false, reentry: 0,
      priorBest: null, bankedBpm: null, freeRide: false, suggestedSpot: null, acceptSpot() {}, dismissSpot() {}, decay: 0, missSerial: 0,
      log: [], results: [], shadows: [], takes: { clean: 0, unclean: 0 }, flow: 0.5, run: 0, needClean: 0, pulse: null, beat: IDLE_BEAT,
      bpm: card.bpm, target: card.bpm, click: true,
      playback: { playing: false, counting: 0, breathing: false, reentry: 0, beat: IDLE_BEAT, activeTarget: -1, activeSlot: -1, lastPass: null, drift: null, results: [], wrong: [], async play() {}, stop() {}, beatAt: () => null },
      togglePause() {}, hear() {}, go() {}, next() {},
    } satisfies Partial<SessionApi>);
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent === "Reveal page")!;
    expect(button).toBeDefined();
    await act(async () => button.click());
    expect(reveal).toHaveBeenCalledTimes(1);
    await act(async () => { [...host.querySelectorAll("button")].find((item) => item.textContent === "Guitar menu")!.click(); });
    const row = [...host.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent?.includes("Reveal page"))!;
    expect(row.querySelector(".ss-pad-note")?.textContent).toBe("D♯3");
    await act(async () => (row as HTMLButtonElement).click());
    expect(reveal).toHaveBeenCalledTimes(2);
  });

  it("honours a calibration skip while opening, then offers calibration for a different device", async () => {
    const render = async (input: InputApi) => {
      await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={input} onClose={() => undefined} />));
    };
    const calibration = () => host.querySelector('[aria-label="calibration"]');
    await render(inputAt("starting"));
    expect(host.querySelectorAll(".ss-ready-queue li").length).toBeGreaterThan(0);
    await act(async () => { calibration()!.querySelector("button")!.click(); });
    expect(calibration()).toBeNull();

    setInputSetup({ deviceId: "guitar", sampleRate: 48000 });
    await render(inputAt("listening", "guitar"));
    expect(calibration()).toBeNull();

    setInputSetup({ deviceId: "another-guitar", sampleRate: 48000 });
    await render(inputAt("listening", "another-guitar"));
    expect(calibration()).not.toBeNull();
  });

  it("requires review and confirmation, drains saves before switching, and retains a failed choice for retry", async () => {
    mocked.calibrated = true;
    const other = { ...sheet, id: "another-tune", title: "Another tune" };
    const onTune = vi.fn().mockRejectedValueOnce(new Error("Save has not completed")).mockResolvedValue(undefined);
    let complete!: () => void;
    keepPracticeWrite(new Promise<void>((resolve) => { complete = resolve; }));
    const click = async (label: string) => {
      const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(label))!;
      expect(button).toBeDefined();
      await act(async () => button.click());
    };
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening")} others={[{ sheet: other, tl }]} onClose={() => undefined} onTune={onTune} />));
    await click("Choose tune");
    expect(host.querySelector('[aria-label="Tune to practise"]')?.textContent).toContain(other.title);
    await act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(mocked.session.begin).not.toHaveBeenCalled();
    expect(onTune).not.toHaveBeenCalled();
    await click("Review choice");
    expect(onTune).not.toHaveBeenCalled();
    await click("Change tune");
    expect(mocked.session.exit).toHaveBeenCalledTimes(1);
    expect(onTune).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Saving practice");
    await act(async () => { complete(); });
    expect(onTune).toHaveBeenCalledWith(other.id);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Save has not completed");
    expect(host.querySelector('[aria-label="Choose tune"]')).not.toBeNull();
    await click("Retry change");
    expect(onTune).toHaveBeenCalledTimes(2);
    expect(mocked.session.exit).toHaveBeenCalledTimes(1);
  });

  it("keeps opening matches as suggestions and requires a newly played confirmation note", async () => {
    const listeners = new Set<(frame: InputFrame) => void>();
    const input = inputAt("listening", "guitar");
    input.subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
    let midi: number | null = null;
    vi.spyOn(pitch, "midiOf").mockImplementation(() => midi);
    let now = 0;
    const frame = (note: number | null, advance = 30) => {
      midi = note; now += advance;
      const value: InputFrame = { now, rms: note === null ? 0 : 0.05, buf: new Float32Array(16), sampleRate: 48000 };
      [...listeners].forEach((listener) => listener(value));
    };
    const quiet = () => { for (let index = 0; index < 6; index++) frame(null); };
    const onChoose = vi.fn();
    const sources = [{ id: sheet.id, title: sheet.title, tl }, { id: "other-opening", title: "Other opening", tl }];
    await act(async () => root.render(<TunePicker input={input} sources={sources} currentTuneId={sheet.id} onCancel={() => undefined} onChoose={onChoose} />));
    const click = async (label: string) => { await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(label))!.click()); };
    await click("Listen to opening");
    await act(async () => {
      quiet();
      tl.targets.slice(0, 8).forEach((target) => { quiet(); for (let index = 0; index < 3; index++) frame(target.midi); });
    });
    expect(host.querySelector(".ss-tune-matches")?.textContent).toContain("Other opening");
    expect(onChoose).not.toHaveBeenCalled();
    await click("Review matches");
    expect(onChoose).not.toHaveBeenCalled();
    await click("Review choice");
    await act(async () => { frame(65); frame(65, 700); });
    expect(onChoose).not.toHaveBeenCalled();
    await act(async () => { quiet(); frame(65); frame(65, 700); });
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(onChoose).toHaveBeenCalledWith("other-opening");
  });

  it("opens the chooser from the summary's F gesture without changing tune", async () => {
    vi.useFakeTimers();
    mocked.calibrated = true;
    const card = buildDeck(sheet, tl).cards[0];
    Object.assign(mocked.session, { running: true, finished: true, log: [{ id: card.id, at: 0, result: "clean", from: 0, to: 1, bpm: 80, share: 1, secs: 20, also: [], spots: 0 }], keepGoing: () => false } satisfies Partial<SessionApi>);
    const interlude = vi.spyOn(cues, "interlude").mockReturnValue(0);
    const listeners = new Set<(frame: InputFrame) => void>();
    const input = inputAt("listening", "guitar");
    input.subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
    let midi: number | null = null;
    vi.spyOn(pitch, "midiOf").mockImplementation(() => midi);
    const onTune = vi.fn();
    const other = { ...sheet, id: "summary-other", title: "Summary other" };
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={input} others={[{ sheet: other, tl }]} onClose={() => undefined} onTune={onTune} />));
    await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("Choose tune"))!.click());
    await act(async () => vi.advanceTimersByTime(700));
    expect(interlude).not.toHaveBeenCalled();
    await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("Return to practice"))!.click());
    await act(async () => vi.advanceTimersByTime(4500));
    expect(interlude).not.toHaveBeenCalled();
    await act(async () => {
      for (const now of [0, 30, 60, 90, 120, 150, 180]) [...listeners].forEach((listener) => listener({ now, rms: 0, buf: new Float32Array(16), sampleRate: 48000 }));
      midi = 53;
      // Short stray tap must not trigger summary navigation
      for (const now of [200, 650]) [...listeners].forEach((listener) => listener({ now, rms: 0.05, buf: new Float32Array(16), sampleRate: 48000 }));
    });
    expect(host.querySelector('[aria-label="Choose tune"]')).toBeNull();
    await act(async () => {
      for (const now of [1250]) [...listeners].forEach((listener) => listener({ now, rms: 0.05, buf: new Float32Array(16), sampleRate: 48000 }));
    });
    expect(host.querySelector('[aria-label="Choose tune"]')).not.toBeNull();
    expect(onTune).not.toHaveBeenCalled();
    expect(mocked.session.exit).not.toHaveBeenCalled();
  });

  it("reserves the actual whole-tune card for music and returns from chooser and instruments to the same card", async () => {
    mocked.calibrated = true;
    const card = buildDeck(sheet, tl).cards.find((candidate) => candidate.step?.kind === "tune" && !candidate.run)!;
    expect(card).toBeDefined();
    const togglePause = vi.fn(() => { mocked.session.paused = !mocked.session.paused; });
    Object.assign(mocked.session, {
      running: true, card, whole: card, active: -1, queue: [card.id], pos: 0, box: 2,
      phase: "time", passes: [], passLog: [], settling: false, loopMode: "adaptive", setLoopMode() {}, loopLocked: false, tempoLift: null, breathing: false, reentry: 0,
      priorBest: null, bankedBpm: null, freeRide: false, suggestedSpot: null, acceptSpot() {}, dismissSpot() {}, decay: 0, missSerial: 0,
      log: [], results: [], shadows: [], takes: { clean: 0, unclean: 0 },
      flow: 0.5, run: 0, needClean: 0, pulse: null, beat: IDLE_BEAT,
      bpm: card.bpm, target: card.bpm, click: true,
      playback: { playing: false, counting: 0, breathing: false, reentry: 0, beat: IDLE_BEAT, activeTarget: -1, activeSlot: -1, lastPass: null, drift: null, results: [], wrong: [], async play() {}, stop() {}, beatAt: () => null },
      togglePause, hear: vi.fn(), go: vi.fn(), next: vi.fn(),
    } satisfies Partial<SessionApi>);
    const listeners = new Set<(frame: InputFrame) => void>();
    const input = inputAt("listening", "guitar");
    input.subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
    let midi: number | null = null;
    vi.spyOn(pitch, "midiOf").mockImplementation(() => midi);
    const other = { ...sheet, id: "run-other", title: "Run other" };
    const onTune = vi.fn();
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={input} others={[{ sheet: other, tl }]} onClose={() => undefined} onTune={onTune} />));
    expect(host.querySelectorAll(".ss-trail .ss-nk")).toHaveLength(0);
    await act(async () => {
      let now = 0;
      for (const note of [null, null, null, null, null, null, 76, 76, null, null, null, null, null, null, 44, 44]) {
        midi = note; now += 600;
        [...listeners].forEach((listener) => listener({ now, rms: note === null ? 0 : 0.05, buf: new Float32Array(16), sampleRate: 48000 }));
      }
    });
    expect(mocked.session.hear).not.toHaveBeenCalled();
    expect(mocked.session.next).not.toHaveBeenCalled();
    expect(togglePause).not.toHaveBeenCalled();
    const click = async (label: string) => { await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(label))!.click()); };
    await click("Guitar menu");
    await click("Session controls");
    await click("Sound & setup");
    await click("Tune & session");
    await click("Choose tune");
    expect(mocked.session.paused).toBe(true);
    expect(togglePause).toHaveBeenCalledTimes(1);
    await click("Return to practice");
    expect(mocked.session.paused).toBe(false);
    expect(togglePause).toHaveBeenCalledTimes(2);
    expect(mocked.session.card).toBe(card);
    expect(mocked.session.exit).not.toHaveBeenCalled();
    expect(onTune).not.toHaveBeenCalled();
    await click("Tuner");
    expect(host.querySelector('[aria-label="chromatic tuner"]')).not.toBeNull();
    expect(mocked.suspended).toBe(true);
    expect(mocked.session.paused).toBe(true);
    await act(async () => {
      for (const key of ["Enter", "h", "n", "s", " "]) document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    expect(mocked.session.hear).not.toHaveBeenCalled();
    expect(mocked.session.next).not.toHaveBeenCalled();
    expect(mocked.session.begin).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(mocked.session.paused).toBe(false);
    expect(mocked.suspended).toBe(false);
    expect(togglePause).toHaveBeenCalledTimes(4);

    await click("Guitar menu");
    await click("Session controls");
    await click("Sound & setup");
    await click("Tune & session");
    const metronomeRow = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent?.includes("Metronome"))!;
    expect(metronomeRow.querySelector(".ss-pad-note")?.textContent).toBe("C4");
    await act(async () => metronomeRow.click());
    expect(host.querySelector('[aria-label="metronome"]')).not.toBeNull();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Tempo in beats per minute"]')?.value).toBe(String(card.bpm));
    expect(togglePause).toHaveBeenCalledTimes(5);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(mocked.session.paused).toBe(false);
    expect(togglePause).toHaveBeenCalledTimes(6);
    mocked.session.paused = true;
    await click("Tuner");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(mocked.session.paused).toBe(true);
    expect(togglePause).toHaveBeenCalledTimes(6);
    expect(mocked.session.card).toBe(card);
    expect(mocked.session.exit).not.toHaveBeenCalled();

    // Free play holds the session until the player leaves it, whatever is opened on top meanwhile
    mocked.session.paused = false;
    vi.spyOn(freeRoom, "FreePlay").mockImplementation(() => <div className="mock-free-room" />);
    const press = (key: string) => act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    await press("f");
    expect(host.querySelector(".mock-free-room")).not.toBeNull();
    expect(mocked.session.paused).toBe(true);
    for (const leave of ["skip calibration", null]) {
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="settings"]')!.click());
      if (leave) {
        await click("Calibrate guitar");
        await click(leave);
      } else await press("Escape"); // the settings first, then free play
      expect(mocked.session.paused).toBe(true);
    }
    if (host.querySelector('[aria-label="calibration"]')) throw new Error("calibration still open");
    await press("Escape");
    expect(host.querySelector(".mock-free-room")).toBeNull();
    expect(mocked.session.paused).toBe(false);
  });

  it("opens instruments from Ready and blocks its held-note start until returning", async () => {
    mocked.calibrated = true;
    const listeners = new Set<(frame: InputFrame) => void>();
    const input = inputAt("listening", "guitar");
    input.subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
    let midi: number | null = null;
    vi.spyOn(pitch, "midiOf").mockImplementation(() => midi);
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={input} onClose={() => undefined} />));
    const metronome = host.querySelector<HTMLButtonElement>('.ss-instruments--ready button[title="Hold C for the instruments, then switch with the guitar menu"]')!;
    await act(async () => metronome.click());
    expect(mocked.suspended).toBe(true);
    await act(async () => {
      for (const now of [0, 30, 60, 90, 120, 150]) [...listeners].forEach((listener) => listener({ now, rms: 0, buf: new Float32Array(16), sampleRate: 48000 }));
      midi = 60;
      for (const now of [200, 1200, 2200]) [...listeners].forEach((listener) => listener({ now, rms: 0.05, buf: new Float32Array(16), sampleRate: 48000 }));
    });
    expect(mocked.session.begin).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(mocked.suspended).toBe(false);
    expect(host.querySelector(".ss-ready")?.closest('[aria-hidden="true"]')).toBeNull();

    vi.spyOn(freeRoom, "FreePlay").mockImplementation(({ onToolsChange }) => <div className="mock-free-room"><button type="button" onClick={() => onToolsChange?.(true)}>Open free instruments</button><button type="button" onClick={() => onToolsChange?.(false)}>Close free instruments</button></div>);
    await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("Free play"))!.click());
    await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent === "Open free instruments")!.click());
    expect(host.querySelector(".ss-chrome")).toBeNull();
    await act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector(".mock-free-room")).not.toBeNull();
    await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent === "Close free instruments")!.click());
    expect(host.querySelector(".ss-chrome")).not.toBeNull();
  });

  it("begins Ready on a 3-note fretted phrase while ignoring open strings and single held notes", async () => {
    mocked.calibrated = true;
    const listeners = new Set<(frame: InputFrame) => void>();
    const input = inputAt("listening", "guitar");
    input.subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
    let midi: number | null = null;
    vi.spyOn(pitch, "midiOf").mockImplementation(() => midi);
    let now = 0;
    const send = (note: number | null, advance = 35) => {
      midi = note; now += advance;
      const frame: InputFrame = { now, rms: note === null ? 0 : 0.05, buf: new Float32Array(16), sampleRate: 48000 };
      [...listeners].forEach((listener) => listener(frame));
    };
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={input} onClose={() => undefined} />));
    // Prime with quiet, then tune open strings (E2, A2, D3): must never begin.
    await act(async () => {
      for (let i = 0; i < 4; i++) send(null);
      for (const open of [40, 45, 50, 55]) { send(open); send(open, 70); send(null, 120); }
    });
    expect(mocked.session.begin).not.toHaveBeenCalled();

    // Holding a single fretted note (even long) must not begin on its own.
    await act(async () => {
      send(57); send(57, 70); send(57, 300); send(57, 500);
      send(null, 2000); // pause resets phrase
    });
    expect(mocked.session.begin).not.toHaveBeenCalled();

    // Play a short 3-note fretted phrase (A3 → C4 → D4): begins cleanly.
    await act(async () => {
      for (const note of [57, 60, 62]) { send(note); send(note, 70); }
    });
    expect(mocked.session.begin).toHaveBeenCalledTimes(1);
  });

  it("lets the player jump straight into the whole tune from Ready", async () => {
    mocked.calibrated = true;
    const deck = buildDeck(sheet, tl);
    const whole = deck.cards.find((c) => c.step?.kind === "tune")!;
    expect(whole).toBeDefined();
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("Play the whole tune"));
    expect(button).toBeDefined();
    await act(async () => button!.click());
    expect(mocked.session.begin).toHaveBeenCalledWith([whole.id]);
  });

  it("starts directly into the requested exercise followed by a planned session when autoStart is set, keeps whole-tune solo, and falls back when missing", async () => {
    mocked.calibrated = true;
    const deck = buildDeck(sheet, tl);
    const selected = deck.cards.find((card) => card.family === "scales")!;
    await act(async () => root.render(<SongCoach key="direct" sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} initialCardId={selected.id} autoStart onClose={() => undefined} />));
    expect(mocked.initialQueue?.[0]).toBe(selected.id);
    expect(mocked.initialQueue!.length).toBeGreaterThan(1);

    const whole = deck.cards.find((card) => card.step?.kind === "tune")!;
    mocked.initialQueue = undefined;
    await act(async () => root.render(<SongCoach key="whole" sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} initialCardId={whole.id} autoStart onClose={() => undefined} />));
    expect(mocked.initialQueue).toEqual([whole.id]);

    mocked.initialQueue = undefined;
    await act(async () => root.render(<SongCoach key="missing" sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} initialCardId="scale:missing:thirds" autoStart onClose={() => undefined} />));
    expect(mocked.initialQueue).toBeUndefined();
    expect(host.querySelector(".ss-ready")).not.toBeNull();
  });

  it("offers inline Accept as done confirmation, Symbols guide, and explicit Next exercise button on Result", async () => {
    mocked.calibrated = true;
    const deck = buildDeck(sheet, tl);
    const melody = deck.cards.find((c) => c.family === "melody" && !c.once && !c.run)!;
    const accept = vi.fn();
    const next = vi.fn();
    Object.assign(mocked.session, {
      running: true, card: melody, whole: melody, active: 0, queue: [melody.id, deck.cards[0].id], pos: 0, box: 1,
      phase: "time", passes: [], passLog: [], settling: false, loopMode: "adaptive", setLoopMode() {}, loopLocked: false, tempoLift: null, breathing: false, reentry: 0,
      priorBest: null, bankedBpm: null, freeRide: false, suggestedSpot: null, acceptSpot() {}, dismissSpot() {}, decay: 0, missSerial: 0,
      log: [], results: [], shadows: [], takes: { clean: 0, unclean: 0 }, flow: 0.5, run: 0, needClean: 0, pulse: null, beat: IDLE_BEAT,
      keys: { hear: 76, pace: 41, time: 43, next: 44 },
      follow: { take: 1, done: false, results: [], wrongAt: [] } as unknown as SessionApi["follow"],
      bpm: melody.bpm, target: melody.bpm, click: true, gapped: false,
      playback: { playing: true, counting: 0, breathing: false, reentry: 0, beat: IDLE_BEAT, activeTarget: 0, activeSlot: 0, lastPass: null, drift: null, results: [], wrong: [], async play() {}, stop() {}, beatAt: () => null },
      togglePause() {}, hear() {}, go() {}, next, accept,
    } satisfies Partial<SessionApi>);
    await act(async () => root.render(<SongCoach key="utils" sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const symBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Symbols ?"))!;
    expect(symBtn).toBeDefined();
    await act(async () => symBtn.click());
    expect(host.querySelector(".ss-symbols")?.textContent).toContain("16th rest");

    const accBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Accept as done"))!;
    await act(async () => accBtn.click());
    expect(accept).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>(".ss-accept-yes")!.click());
    expect(accept).toHaveBeenCalledTimes(1);

    Object.assign(mocked.session, {
      phase: "result",
      outcome: { id: melody.id, at: 0, result: "clean", from: 1, to: 2, bpm: melody.bpm, share: 0.95, secs: 30, also: [], spots: 0 },
    } satisfies Partial<SessionApi>);
    await act(async () => root.render(<SongCoach key="result" sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const nextBtn = host.querySelector<HTMLButtonElement>(".ss-result-next")!;
    expect(nextBtn.textContent).toContain("Next exercise");
    await act(async () => nextBtn.click());
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("starts the full planned queue from a clicked Ready preview card and exposes optional Hear tune & position pill", async () => {
    mocked.calibrated = true;
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const rows = [...host.querySelectorAll<HTMLButtonElement>(".ss-ready-row")];
    expect(rows.length).toBeGreaterThan(0);
    const hearBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Hear the tune"));
    expect(hearBtn).toBeDefined();
    const posBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Frets "));
    expect(posBtn).toBeDefined();
    await act(async () => rows[rows.length - 1].click());
    expect(mocked.session.begin).toHaveBeenCalledTimes(1);
    const started = vi.mocked(mocked.session.begin).mock.calls[0][0] as string[];
    expect(started.length).toBeGreaterThanOrEqual(rows.length);
  });

  it("shows amber pulse-unsteady feedback instead of green when notes land but timing is unsteady", async () => {
    mocked.calibrated = true;
    const card = buildDeck(sheet, tl).cards.find((candidate) => candidate.family === "scales")!;
    Object.assign(mocked.session, {
      running: true, card, whole: card, active: 0, queue: [card.id], pos: 0, box: 2,
      phase: "time", passes: [0.95], passLog: [{ share: 0.95, clean: false, reason: "timing", bpm: card.bpm }],
      settling: false, loopMode: "adaptive", setLoopMode() {}, loopLocked: false, tempoLift: null, breathing: false, reentry: 0,
      priorBest: 96, bankedBpm: null, freeRide: false, suggestedSpot: null, acceptSpot() {}, dismissSpot() {}, decay: 0.42, missSerial: 1,
      log: [], results: [], shadows: [], takes: { clean: 0, unclean: 0 }, flow: 0.5, run: 0, needClean: 0, pulse: null, beat: IDLE_BEAT,
      follow: { take: 1, done: false, results: [], wrongAt: [] } as unknown as SessionApi["follow"],
      bpm: card.bpm, target: 96, click: true,
      playback: { playing: true, counting: 0, breathing: false, reentry: 0, beat: IDLE_BEAT, activeTarget: 0, activeSlot: 0, lastPass: null, drift: null, results: [], wrong: [], async play() {}, stop() {}, beatAt: () => null },
      togglePause() {}, hear() {}, go() {}, next() {},
    } satisfies Partial<SessionApi>);
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const say = host.querySelector(".ss-say");
    expect(say?.textContent).toContain("pulse unsteady");
    expect(say?.classList.contains("is-drift")).toBe(true);
    expect(say?.classList.contains("is-good")).toBe(false);
    expect(host.querySelector(".ss-passes i.is-timing")).not.toBeNull();
    expect(host.querySelector(".ss-tempo-best")?.textContent).toContain("best ♩96");
  });

  it("exposes a Prev button and P shortcut between exercises during a session", async () => {
    mocked.calibrated = true;
    const deck = buildDeck(sheet, tl);
    const cards = deck.cards.filter((candidate) => candidate.family === "scales" || candidate.family === "melody").slice(0, 2);
    const prev = vi.fn();
    Object.assign(mocked.session, {
      running: true, card: cards[1], whole: cards[1], active: 0, queue: [cards[0].id, cards[1].id], pos: 1, box: 1,
      phase: "pace", passes: [], passLog: [], settling: false, loopMode: "adaptive", setLoopMode() {}, loopLocked: false, tempoLift: null, breathing: false, reentry: 0,
      priorBest: null, bankedBpm: null, freeRide: false, suggestedSpot: null, acceptSpot() {}, dismissSpot() {}, decay: 0, missSerial: 0,
      log: [], results: [], shadows: [], takes: { clean: 0, unclean: 0 }, flow: 0.5, run: 0, needClean: 1, pulse: null, beat: IDLE_BEAT,
      keys: { hear: 76, pace: 41, time: 43, next: 44, prev: 42 },
      follow: { take: 1, done: false, results: [], wrongAt: [] } as unknown as SessionApi["follow"],
      bpm: cards[1].bpm, target: cards[1].bpm, click: true,
      playback: { playing: false, counting: 0, breathing: false, reentry: 0, beat: IDLE_BEAT, activeTarget: -1, activeSlot: -1, lastPass: null, drift: null, results: [], wrong: [], async play() {}, stop() {}, beatAt: () => null },
      togglePause() {}, hear() {}, go() {}, next() {}, prev,
    } satisfies Partial<SessionApi>);
    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const prevBtn = host.querySelector<HTMLButtonElement>(".ss-trail-prev button")!;
    expect(prevBtn).not.toBeNull();
    expect(prevBtn.disabled).toBe(false);
    await act(async () => prevBtn.click());
    expect(prev).toHaveBeenCalledTimes(1);
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "p", bubbles: true })); });
    expect(prev).toHaveBeenCalledTimes(2);
  });

  it("offers resuming or discarding a saved partial session on Ready and resuming remaining cards on Summary", async () => {
    mocked.calibrated = true;
    const deck = buildDeck(sheet, tl);
    const cards = deck.cards.slice(0, 3);
    const resumeFrom = vi.fn();
    const resume = vi.fn(() => true);
    Object.assign(mocked.session, { resumeFrom, resume } satisfies Partial<SessionApi>);

    const saved: PartialSession = {
      v: 1,
      tuneId: sheet.id,
      focus: "all",
      savedAt: Date.now(),
      day: "2026-11-26",
      queue: [cards[0].id, "missing:card", cards[1].id, cards[2].id],
      pos: 2,
      log: [{ id: cards[0].id, at: 0, result: "clean", from: 0, to: 1, bpm: 80, share: 1, secs: 25, also: [], spots: 0 }],
      blocks: [{ role: "focus", cards: [cards[0].id, "missing:card", cards[1].id, cards[2].id], minutes: 4 }],
      gapIds: [],
      selfGuided: false,
      activeMs: 120000,
      recordedOutcomes: 1,
      recordedMs: 120000,
    };
    savePartialSession(saved);
    expect(syncableStorageKey(PARTIAL_SESSION_KEY)).toBe(false);
    const reconciled = resolvePartialSession(loadPartialSession(sheet.id, "all"), deck)!;
    expect(reconciled.queue).toEqual([cards[0].id, cards[1].id, cards[2].id]);
    expect(reconciled.pos).toBe(1);

    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    expect(host.querySelector(".ss-resume-banner")?.textContent).toContain("1 of 3 done · 2 left");
    expect(host.querySelector(".ss-begin")?.textContent).toContain("Resume session");
    await act(async () => host.querySelector<HTMLButtonElement>(".ss-resume-go")!.click());
    expect(resumeFrom).toHaveBeenCalledTimes(1);
    expect(resumeFrom.mock.calls[0][0]).toMatchObject({ pos: 1, queue: [cards[0].id, cards[1].id, cards[2].id] });

    // Discarding clears storage and restores normal Begin session
    await act(async () => host.querySelector<HTMLButtonElement>(".ss-resume-discard")!.click());
    expect(loadPartialSession(sheet.id, "all")).toBeNull();
    expect(host.querySelector(".ss-resume-banner")).toBeNull();
    expect(host.querySelector(".ss-begin")?.textContent).toContain("Begin session");

    // Summary with remaining cards offers resume session instead of carry on
    Object.assign(mocked.session, {
      running: true, finished: true, remaining: 2,
      log: [{ id: cards[0].id, at: 0, result: "clean", from: 0, to: 1, bpm: 80, share: 1, secs: 25, also: [], spots: 0 }],
      keepGoing: vi.fn(() => false),
    } satisfies Partial<SessionApi>);
    await act(async () => root.render(<SongCoach key="summary" sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const mainBtn = host.querySelector<HTMLButtonElement>(".sm-foot .is-main button")!;
    expect(mainBtn.textContent).toContain("resume session · 2 left");
    await act(async () => mainBtn.click());
    expect(resume).toHaveBeenCalledTimes(1);

    // Completed summary (remaining === 0) offers a structured next round without legacy "due" wording
    const keepGoing = vi.fn((_planned?: readonly string[]) => true);
    Object.assign(mocked.session, {
      running: true, finished: true, remaining: 0,
      log: [{ id: cards[0].id, at: 0, result: "clean", from: 0, to: 1, bpm: 80, share: 1, secs: 25, also: [], spots: 0 }],
      keepGoing,
    } satisfies Partial<SessionApi>);
    await act(async () => root.render(<SongCoach key="summary-done" sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));
    const nextBtn = host.querySelector<HTMLButtonElement>(".sm-foot .is-main button")!;
    expect(nextBtn.textContent).toMatch(/next round · \d+ exercise/);
    expect(nextBtn.textContent).not.toMatch(/due/i);
    await act(async () => nextBtn.click());
    expect(keepGoing).toHaveBeenCalledTimes(1);
    expect(Array.isArray(keepGoing.mock.calls[0]?.[0])).toBe(true);
  });

  it("forces multi-song mix on curriculum launch, displays song chips instead of a single lead title, and lets sparse skipped songs be included", async () => {
    mocked.calibrated = true;
    const { BLUE_HOUR_ENTRY } = await import("../tunes/demos");
    const blueSheet = parseTuneEntry(BLUE_HOUR_ENTRY);
    const blueTl = buildTimeline(blueSheet);
    // Simulate a prior solo toggle having saved mix: false on the lead tune
    const leadStore = loadStore(sheet.id);
    localStorage.setItem(`guitar-song-v1:${sheet.id}`, JSON.stringify({ ...leadStore, settings: { ...leadStore.settings, mix: false } }));

    const onIncludeSkipped = vi.fn();
    await act(async () =>
      root.render(
        <SongCoach
          sheet={sheet}
          tl={tl}
          others={[{ sheet: blueSheet, tl: blueTl }]}
          curriculum
          skippedTunes={[{ id: "sparse-1", title: "Sparse Ballad" }]}
          onIncludeSkipped={onIncludeSkipped}
          input={inputAt("listening", "guitar")}
          onClose={() => undefined}
        />,
      ),
    );
    expect(host.querySelector(".ss-ready-title")?.textContent).toBe("Today’s session");
    const chips = [...host.querySelectorAll(".ss-ready-songs li")].map((el) => el.textContent);
    expect(chips.some((text) => text?.includes(sheet.title))).toBe(true);
    expect(chips.some((text) => text?.includes(blueSheet.title))).toBe(true);
    expect(host.querySelector(".ss-skipped-notice")?.textContent).toContain("1 sparse song skipped");
    await act(async () => host.querySelector<HTMLButtonElement>(".ss-skipped-btn")!.click());
    expect(onIncludeSkipped).toHaveBeenCalledWith(["sparse-1"]);
  });

  it("respects Space to pause/resume during an exercise regardless of focused button, slider, select or key repeat", async () => {
    mocked.calibrated = true;
    const deck = buildDeck(sheet, tl);
    const card = deck.cards.find((c) => c.family === "melody" && !c.once)!;
    const togglePause = vi.fn(() => { mocked.session.paused = !mocked.session.paused; });
    const next = vi.fn();
    Object.assign(mocked.session, {
      running: true,
      finished: false,
      paused: false,
      phase: "time",
      card,
      whole: card,
      active: 0,
      queue: [card.id],
      pos: 0,
      box: 1,
      togglePause,
      hear: vi.fn(),
      go: vi.fn(),
      next,
      log: [],
      results: [],
      shadows: [],
      passes: [],
      passLog: [],
      settling: false,
      loopMode: "adaptive",
      setLoopMode() {},
      loopLocked: false,
      tempoLift: null,
      breathing: false,
      reentry: 0,
      priorBest: null,
      bankedBpm: null,
      freeRide: false,
      suggestedSpot: null,
      acceptSpot() {},
      dismissSpot() {},
      decay: 0,
      missSerial: 0,
      takes: { clean: 0, unclean: 0 },
      flow: 0.5,
      run: 0,
      needClean: 0,
      pulse: null,
      beat: IDLE_BEAT,
      bpm: card.bpm,
      target: card.bpm,
      click: true,
      gapped: false,
      keys: { hear: 76, pace: 41, prev: 42, time: 43, next: 44 },
      follow: { take: 1, done: false, results: [], wrongAt: [] } as unknown as SessionApi["follow"],
      playback: { playing: true, counting: 0, breathing: false, reentry: 0, beat: IDLE_BEAT, activeTarget: 0, activeSlot: 0, lastPass: null, drift: null, results: [], wrong: [], async play() {}, stop() {}, beatAt: () => null },
    } satisfies Partial<SessionApi>);

    // Include external shell-like controls (range slider, select, text input) to mirror the topbar/popovers.
    const extra = document.createElement("div");
    const slider = document.createElement("input");
    slider.type = "range";
    const picker = document.createElement("select");
    picker.innerHTML = "<option value='a'>A</option><option value='b'>B</option>";
    const textField = document.createElement("input");
    textField.type = "text";
    extra.append(slider, picker, textField);
    document.body.appendChild(extra);

    try {
      await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} onClose={() => undefined} />));

      // Focused exercise button (Next) must NOT steal Space from pause.
      const nextBtn = host.querySelector<HTMLButtonElement>(".ss-trail-next button")!;
      nextBtn.focus();
      expect(document.activeElement).toBe(nextBtn);
      const btnEvent = new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true });
      await act(async () => { nextBtn.dispatchEvent(btnEvent); });
      expect(btnEvent.defaultPrevented).toBe(true);
      expect(togglePause).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(nextBtn);

      // Held Space auto-repeat must be swallowed without toggling back.
      const repeatEvent = new KeyboardEvent("keydown", { key: " ", code: "Space", repeat: true, bubbles: true, cancelable: true });
      await act(async () => { document.body.dispatchEvent(repeatEvent); });
      expect(repeatEvent.defaultPrevented).toBe(true);
      expect(togglePause).toHaveBeenCalledTimes(1);

      // Focused range slider (e.g. topbar Volume slider) must NOT block Space from resuming.
      slider.focus();
      await act(async () => { slider.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true })); });
      expect(togglePause).toHaveBeenCalledTimes(2);
      expect(document.activeElement).not.toBe(slider);

      // Focused select (e.g. output/input device picker) must NOT block Space from pausing.
      picker.focus();
      await act(async () => { picker.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true })); });
      expect(togglePause).toHaveBeenCalledTimes(3);
      expect(document.activeElement).not.toBe(picker);

      // Modifier shortcuts (e.g. Cmd+Space) must NOT toggle pause.
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", metaKey: true, bubbles: true, cancelable: true })); });
      expect(togglePause).toHaveBeenCalledTimes(3);

      // Real text entry fields still keep Space.
      textField.focus();
      const textEvent = new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true });
      await act(async () => { textField.dispatchEvent(textEvent); });
      expect(textEvent.defaultPrevented).toBe(false);
      expect(togglePause).toHaveBeenCalledTimes(3);

      // Settings drawer open: Space does not unpause behind it.
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="settings"]')!.click());
      const callsBeforeMenuSpace = togglePause.mock.calls.length;
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true })); });
      expect(togglePause).toHaveBeenCalledTimes(callsBeforeMenuSpace);
    } finally {
      extra.remove();
    }
  });

  it("persists app state locally and auto-resumes an open Exercise 1 paused when reopening the room", async () => {
    mocked.calibrated = true;
    const deck = buildDeck(sheet, tl);
    const card = deck.cards.find((c) => c.family === "melody" && !c.once)!;
    const resumeFrom = vi.fn();
    Object.assign(mocked.session, { resumeFrom } satisfies Partial<SessionApi>);

    const saved: PartialSession = {
      v: 1,
      tuneId: sheet.id,
      focus: "all",
      savedAt: Date.now(),
      day: "2026-12-06",
      queue: [card.id],
      pos: 0,
      log: [],
      blocks: [{ role: "focus", cards: [card.id], minutes: 2 }],
      gapIds: [],
      selfGuided: false,
      activeMs: 42000,
      recordedOutcomes: 0,
      recordedMs: 0,
      visit: {
        cardId: card.id,
        phase: "time",
        bpm: 64,
        target: 80,
        startBpm: 40,
        handTempo: false,
        heardBpm: 60,
        banked: null,
        passes: [0.95],
        passLog: [{ share: 0.95, clean: true, reason: "clean", bpm: 60 }],
        takes: { clean: 0, unclean: 0 },
        lastTake: null,
        loopLocked: true,
        freeRide: false,
        wrapUp: false,
        slowed: 0,
        backed: 0,
        spotted: 0,
        spot: null,
        memoryStage: "page",
        memorySeen: [],
        exposed: true,
        cardMs: 42000,
        visitState: {
          heard: 1, graceUntil: 3, scored: 1, ceiling: 80, best: 60, streak: 1,
          falling: 0, rough: 0, lost: 0, timing: 0, shares: [0.95], push: null,
          ceilingStreak: 0, burstCooldown: 0, pushes: 0, clean: 1, last: "clean",
          tempoAt: 64, unsettled: false, manualHold: false, cleanRun: 0,
        },
      },
    };
    savePartialSession(saved);
    expect(loadPartialSession(sheet.id, "all")?.visit?.bpm).toBe(64);
    expect(syncableStorageKey(APP_STATE_KEY)).toBe(false);
    saveAppState({ route: { tab: "play", song: null }, room: { tuneId: sheet.id, focus: "all" }, roomLive: true, surface: "tuner" });
    expect(loadAppState()).toMatchObject({ route: { tab: "play", song: null }, room: { tuneId: sheet.id, focus: "all" }, roomLive: true, surface: "tuner" });

    await act(async () => root.render(<SongCoach sheet={sheet} tl={tl} input={inputAt("listening", "guitar")} autoResume onClose={() => undefined} />));
    expect(resumeFrom).toHaveBeenCalledTimes(1);
    expect(resumeFrom.mock.calls[0][0]).toMatchObject({ pos: 0, queue: [card.id] });
    expect(resumeFrom.mock.calls[0][1]).toEqual({ paused: true });
  });
});
