// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InputApi, InputFrame } from "../listen/useInput";
import * as sharedPitch from "../listen/pitch";
import { buildDeck } from "../song/deck";
import { useSession, type SessionApi, type SessionOptions } from "../song/useSession";
import { parseTuneEntry } from "../tunes/library";
import { buildTimeline } from "../tunes/order";
import { STARTER_ENTRY } from "../tunes/starter";
import type { PassScore } from "../tunes/usePlayback";
import { loadStore, today } from "../song/leitner";
import * as followerHook from "../follow/useFollower";
import { GAP_CLEAN, gapStep, stepDown } from "../song/visit";

const playback = vi.hoisted(() => ({
  playing: false, counting: 0, breathing: false, beat: null, activeTarget: -1, activeSlot: -1,
  results: [], wrong: [], lastPass: null as PassScore | null, drift: null,
  play: vi.fn(async () => undefined), stop: vi.fn(),
}));
const playbackMix = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("tone", () => ({ start: async () => undefined }));
vi.mock("../audio/context", () => ({ ensureAudio: () => undefined }));
vi.mock("../tunes/usePlayback", () => ({ usePlayback: (_tl: unknown, mix: Record<string, unknown>) => { playbackMix.current = mix; return playback; } }));
vi.mock("../song/cues", () => ({ bassHint() {}, chime() {}, glint() {}, hintNote() {}, hush() {}, lift() {}, padChord() {}, say() {} }));

describe("session assessment trust", () => {
  let root: Root;
  let host: HTMLDivElement;
  let session: SessionApi;
  let input: InputApi;
  let options: SessionOptions;
  const listeners = new Set<(frame: InputFrame) => void>();
  const sheet = parseTuneEntry(STARTER_ENTRY);
  const tl = buildTimeline(sheet);
  const deck = buildDeck(sheet, tl);
  const card = deck.cards.find((candidate) => candidate.family === "scales" && !candidate.run)!;
  const run = deck.cards.find((candidate) => candidate.run)!;
  const memory = deck.cards.find((candidate) => candidate.memory && candidate.family === "melody")!;
  function Harness() {
    session = useSession(deck, [sheet.id], input, options);
    return null;
  }
  const render = async () => { await act(async () => root.render(<Harness />)); };
  const pass = async (selected = card, details: Partial<PassScore> = {}) => {
    playback.lastPass = {
      hit: selected.last - selected.first + 1, total: selected.last - selected.first + 1, heard: 20, offset: 0,
      results: selected.tl.targets.map(() => "hit"), wrong: selected.tl.targets.map(() => null), at: selected.tl.targets.map(() => 0),
      bpm: session.bpm, tempoStable: true, ...details,
    };
    await render();
  };
  const dueMemory = async (rehearsed = false) => {
    const day = today();
    const earlier = today(new Date(Date.now() - 2 * 86400000));
    const store = loadStore(sheet.id);
    store.cards[memory.id] = { box: 2, due: day, bpm: memory.bpm, seen: 1, clean: 1, last: "clean" };
    const previous = { id: memory.id, day: earlier, result: "clean" as const, bpm: memory.bpm, share: 1, secs: 60, from: 0, to: 2, arrangementFingerprint: "memory-score" };
    store.history = rehearsed ? [previous, { ...previous, id: "mel:section:0-7", day }] : [previous];
    localStorage.setItem(`guitar-song-deck:${sheet.id}`, JSON.stringify(store));
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    input.status = "listening";
    await act(async () => session.begin([memory.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
      key: (index: number) => [...saved.keys()][index] ?? null,
      get length() { return saved.size; },
    });
    playback.lastPass = null;
    playback.playing = false;
    playback.play.mockClear();
    playback.stop.mockClear();
    listeners.clear();
    options = { arrangementFingerprint: "memory-score" };
    input = {
      status: "idle", deviceId: null, error: null, devices: [], paused: false,
      level: { current: 0 }, subscribe: (receive) => { listeners.add(receive); return () => { listeners.delete(receive); }; },
      setDeviceId() {}, start: vi.fn(async () => undefined), stop() {}, autoStart() {},
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await render();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("records self-guided activity without opening a mic, scoring or changing the card box", async () => {
    await act(async () => session.begin([card.id], true));
    expect(session.selfGuided).toBe(true);
    expect(session.paused).toBe(false);
    expect(input.start).not.toHaveBeenCalled();
    await act(async () => session.next());
    expect(session.store.cards[card.id]).toBeUndefined();
    expect(session.store.credit).toEqual({});
    expect(session.store.history).toHaveLength(1);
    expect(session.store.history![0]).toMatchObject({ conditions: { source: "self", confidence: "unknown" }, share: null, from: 0, to: 0 });
    expect(session.store.history![0].ev).toBeUndefined();
  });

  it("hears every note when direct shortcuts are disabled for either whole-tune form or improvisation", async () => {
    const whole = deck.cards.find((candidate) => candidate.step?.kind === "tune")!;
    const improv = deck.cards.find((candidate) => candidate.kind === "improv")!;
    expect(whole.run).not.toBe(true);
    let heard: number | null = null;
    let now = 0;
    vi.spyOn(sharedPitch, "midiOf").mockImplementation(() => heard);
    const feed = async (midi: number | null, frames: number) => {
      heard = midi;
      await act(async () => {
        for (let i = 0; i < frames; i++) for (const receive of [...listeners]) receive({ buf: new Float32Array(0), sampleRate: 48000, now: (now += 25), rms: midi === null ? 0 : 0.02 });
      });
    };
    input.status = "listening";
    for (const selected of [whole, run, improv, card]) {
      await act(async () => session.begin([selected.id]));
      await act(async () => session.go("pace"));
      const command = Object.values(session.keys).find((midi): midi is number => midi !== null);
      expect(command, selected.title).toBeDefined();
      await feed(null, 6);
      await feed(command!, 8);
      // Ordinary exercises still reserve shown command notes; whole tunes and improv hear them.
      expect(session.follow.heard, selected.title).toBe(selected === card ? null : command);
    }
  });

  it("keeps an away session asleep while a modal owns input, including already queued note callbacks", async () => {
    let practiceNow = 0;
    vi.spyOn(performance, "now").mockImplementation(() => practiceNow);
    input.status = "listening";
    await act(async () => session.begin([run.id]));
    await act(async () => session.go("time"));
    await act(async () => { practiceNow += 77000; vi.advanceTimersByTime(77000); });
    expect(session.away).toBe(true);
    expect(session.paused).toBe(true);
    const queued = [...listeners];
    const pitch = vi.spyOn(sharedPitch, "midiOf").mockReturnValue(60);
    options = { ...options, suspended: true };
    await render();
    const elapsed = session.elapsed();
    playback.play.mockClear();
    await act(async () => {
      for (let i = 0; i < 6; i++) {
        const frame = { buf: new Float32Array(0), sampleRate: 48000, now: performance.now() + i * 25, rms: 0.02 };
        for (const receive of [...queued, ...listeners]) receive(frame);
      }
      practiceNow += 3000;
      vi.advanceTimersByTime(3000);
    });
    expect(pitch).not.toHaveBeenCalled();
    expect(session.away).toBe(true);
    expect(session.paused).toBe(true);
    expect(session.elapsed()).toBe(elapsed);
    expect(playback.play).not.toHaveBeenCalled();
    options = { ...options, suspended: false };
    await render();
    await act(async () => {
      for (let i = 0; i < 4; i++) for (const receive of [...listeners]) receive({ buf: new Float32Array(0), sampleRate: 48000, now: performance.now() + i * 25, rms: 0.02 });
    });
    expect(session.away).toBe(false);
    expect(session.paused).toBe(false);
  });

  it("defers reconnect recovery until the modal closes and preserves an explicit pause", async () => {
    input.status = "listening";
    await act(async () => session.begin([run.id]));
    await act(async () => session.go("time"));
    input.status = "error";
    await render();
    expect(session.paused).toBe(true);
    options = { ...options, suspended: true };
    await render();
    input.status = "listening";
    await render();
    expect(session.paused).toBe(true);
    options = { ...options, suspended: false };
    await render();
    expect(session.paused).toBe(false);
    await act(async () => session.togglePause());
    options = { ...options, suspended: true };
    input.status = "error";
    await render();
    input.status = "listening";
    await render();
    options = { ...options, suspended: false };
    await render();
    expect(session.paused).toBe(true);
  });

  it("defers a completed own-pace take's transition without counting it twice", async () => {
    const results = card.tl.targets.slice(card.first, card.last + 1).map(() => "hit" as const);
    const follower = { ...session.follow, done: false, results, wrongAt: results.map(() => null), total: results.length, takeStart: 0, take: 1, restart() {} };
    await act(async () => root.unmount());
    vi.spyOn(followerHook, "useFollower").mockReturnValue(follower);
    root = createRoot(host);
    await render();
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("pace"));
    follower.done = true;
    await render();
    expect(session.takes.clean).toBe(1);
    options = { ...options, suspended: true };
    await render();
    await act(async () => vi.advanceTimersByTime(2000));
    expect(session.phase).toBe("pace");
    expect(session.takes.clean).toBe(1);
    options = { ...options, suspended: false };
    await render();
    await act(async () => vi.advanceTimersByTime(1200));
    expect(session.phase).toBe("time");
  });

  it("records measured conditions conservatively and keeps pauses distinct from an uninterrupted pass", async () => {
    options = { arrangementFingerprint: "main-score", arrangementFingerprints: new Map([[card.tuneId, "assessed-score"]]) };
    input.status = "listening";
    await render();
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    await act(async () => session.togglePause());
    await act(async () => session.togglePause());
    await pass();
    // The loop keeps climbing; tapping Next banks the clean pass with its exact measured conditions.
    expect(session.phase).toBe("time");
    await act(async () => session.next());
    expect(session.store.history![0].conditions).toMatchObject({
      v: 1, source: "measured", confidence: "unknown", support: "adaptive", tempo: "adaptive", uninterrupted: false,
    });
    expect(session.store.history![0].arrangementFingerprint).toBe("assessed-score");
  });

  it("queues a finish until the current measured pass completes", async () => {
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    await act(async () => session.finishAfterPass());
    expect(session.ending).toBe(true);
    expect(session.finished).toBe(false);
    await pass();
    expect(session.phase).toBe("result");
    expect(session.outcome?.result).toBe("ok");
    await act(async () => vi.advanceTimersByTime(2700));
    expect(session.finished).toBe(true);
  });

  it("counts playing a finished exercise again as a second attempt on top of the first", async () => {
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    await act(async () => session.finishAfterPass());
    await pass();
    expect(session.phase).toBe("result");
    expect(session.store.cards[card.id].seen).toBe(1);
    await act(async () => session.again());
    await act(async () => session.go("time"));
    await act(async () => session.finishAfterPass());
    await pass(card, { at: card.tl.targets.map(() => 1) });
    expect(session.store.cards[card.id].seen).toBe(2);
    expect(session.store.history).toHaveLength(2);
  });

  it("counts a visit once when the session is ended on it and carried on, and the next exercise on its own", async () => {
    input.status = "listening";
    const cards = deck.cards.filter((c) => c.family === "melody" && c.view === "score" && !c.once && !c.run && !c.memory).slice(0, 2);
    const seen = (at: number) => loadStore(sheet.id).cards[cards[at].id]?.seen ?? 0;
    const bank = async (at: number) => {
      await act(async () => session.go("time"));
      await act(async () => vi.advanceTimersByTime(950));
      await pass(cards[at]);
      expect(session.bankedBpm).not.toBeNull();
    };
    await act(async () => session.begin(cards.map((c) => c.id)));
    await bank(0);
    await act(async () => session.finish());
    await act(async () => { expect(session.resume()).toBe(true); });
    await act(async () => session.next());
    expect(session.outcome).toMatchObject({ id: cards[0].id, result: "clean" });
    await act(async () => session.next());
    expect(session.card?.id).toBe(cards[1].id);
    await bank(1);
    await act(async () => { session.exit(); });
    expect([seen(0), seen(1)]).toEqual([1, 1]);
  });

  it("uses the learner's tempo range when restoring and adjusting an exercise", async () => {
    options = { tempoBounds: { minBpm: 30, targetBpm: 35 } };
    input.status = "listening";
    await render();
    await act(async () => session.begin([card.id]));
    expect(session.bpm).toBe(35);
    await act(async () => session.tempo(-100));
    expect(session.bpm).toBe(30);
    await act(async () => session.go("time"));
    expect(session.bpm).toBe(30);
    await act(async () => session.tempo(100));
    expect(session.bpm).toBe(35);
  });

  it("cannot turn a slow run into a clean target-tempo proof with a final tempo nudge", async () => {
    input.status = "listening";
    await act(async () => session.begin([run.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    const playedBpm = session.bpm;
    await act(async () => session.tempo(40));
    expect(session.bpm).toBeGreaterThan(playedBpm);
    // The last UI change can even arrive before the transport has scheduled a new tempo.
    await pass(run, { bpm: playedBpm, tempoStable: true });
    expect(session.outcome).toMatchObject({ result: "ok", bpm: playedBpm, conditions: { tempo: "adaptive", uninterrupted: false } });
    expect(session.store.history!.at(-1)).toMatchObject({ result: "ok", bpm: playedBpm });
    expect(session.store.cards[run.id].bestCleanBpm).toBeUndefined();
  });

  it("requires a fresh complete pass after a live lesson tempo change", async () => {
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    const before = session.bpm;
    await act(async () => session.tempo(4));
    await pass(card, { bpm: before, tempoStable: false });
    expect(session.phase).toBe("time");
    expect(session.store.history ?? []).toHaveLength(0);
    await pass(card, { bpm: before + 4, tempoStable: true });
    expect(session.bankedBpm).toBe(before + 4);
    expect(session.bpm).toBe(gapStep(before + 4, card.goalBpm, GAP_CLEAN, 240)); // closes part of the gap instead of kicking the player out
    await act(async () => session.next());
    expect(session.outcome).toMatchObject({ result: "clean", bpm: before + 4 });
    expect(session.store.cards[card.id].bestCleanBpm).toBe(before + 4);
  });

  it("plays a new melody in time straight after hearing it", async () => {
    const melody = deck.cards.find((candidate) => candidate.family === "melody" && candidate.step?.kind === "new")!;
    input.status = "listening";
    await act(async () => session.begin([melody.id]));
    await act(async () => vi.advanceTimersByTime(1600));
    expect(session.phase).toBe("listen");
    playback.playing = true;
    await render();
    playback.playing = false;
    await render();
    expect(session.phase).toBe("time");
  });

  it("forgives rough orientation passes without blocking clean, slowing, or polluting evidence", async () => {
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    const start = session.bpm;
    // The first passes of a visit are orientation: forgiven, not counted
    await pass(card, { hit: 4, total: 10 });
    expect(session.settling).toBe(true);
    expect(session.passes).toHaveLength(0);
    expect(session.passLog).toEqual([{ share: 0.4, settle: true, reason: "settle", bpm: start }]);
    expect(session.bpm).toBe(start);
    // A clean one still counts: it banks and climbs; tapping Next concludes "clean"
    await pass(card);
    expect(session.settling).toBe(false);
    expect(session.bankedBpm).toBe(start);
    await act(async () => session.next());
    expect(session.outcome).toMatchObject({ result: "clean", bpm: start });
  });

  it("warms in below prior best, re-climbs fast to it, adds 2 above it, and never lets misses cost the banked peak", async () => {
    const store = loadStore(sheet.id);
    store.cards[card.id] = { box: 2, due: today(), bpm: 104, bestCleanBpm: 100, seen: 2, clean: 2, last: "clean" };
    localStorage.setItem(`guitar-song-deck:${sheet.id}`, JSON.stringify(store));
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    expect(session.priorBest).toBe(100);
    expect(session.bpm).toBe(92); // ~8% warm-in under prior best 100
    expect(session.target).toBe(100);
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(500));
    await pass(card, { bpm: 92 });
    expect(session.phase).toBe("time");
    expect(session.bankedBpm).toBe(92);
    expect(session.bpm).toBe(94);
    // Steps shrink near the ceiling; above it a clean pass adds 2, and the room shifts at the day's target
    const tempos = [94];
    while ((session.bankedBpm ?? 0) <= 100 && tempos.length < 10) {
      await pass(card, { bpm: session.bpm });
      tempos.push(session.bpm);
    }
    expect(tempos).toEqual([94, 96, 98, 100, 102, 104]);
    expect(session.bankedBpm).toBe(102);
    expect(session.freeRide).toBe(true);
    // Missing at the faster tempo never ends the visit and never costs the banked peak
    for (let i = 0; i < 4; i++) await pass(card, { hit: 4, total: 10, bpm: 104 });
    expect(session.phase).toBe("time");
    expect(session.outcome).toBeFalsy();
    await act(async () => session.next());
    expect(session.outcome).toMatchObject({ result: "clean", bpm: 102, priorBest: 100, newBest: true });
  });

  it("keeps a banked visit through silent passes until the player leaves, and lets a fresh note dismiss intro", async () => {
    let heard: number | null = null;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(sharedPitch, "midiOf").mockImplementation(() => heard);
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    expect(session.phase).toBe("intro");
    // Feed quiet, advance past wake guard, then play a fresh steady note -> immediately leaves intro
    const send = async (midi: number | null, dt = 40) => {
      heard = midi;
      now += dt;
      await act(async () => {
        for (const receive of [...listeners]) receive({ buf: new Float32Array(0), sampleRate: 48000, now, rms: midi === null ? 0 : 0.04 });
      });
    };
    await send(null, 300);
    await send(60, 30);
    await send(60, 30);
    await send(60, 30);
    expect(session.phase).not.toBe("intro");
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(500));
    const start = session.bpm;
    await pass(card, { bpm: start });
    expect(session.bankedBpm).toBe(start);
    // Putting the guitar down is not leaving: the band waits after a few silent passes
    for (let i = 0; i < 3; i++) await pass(card, { heard: 0 });
    expect(session.phase).toBe("time");
    expect(session.waiting).toBe(true);
    await act(async () => session.next());
    expect(session.outcome).toMatchObject({ result: "clean", bpm: start });
    // Real exercise results stay visible (no 1.5 s auto-vanish or stray-note dismissal) until the player advances.
    await act(async () => vi.advanceTimersByTime(10000));
    await send(null, 400);
    await send(64, 30);
    await send(64, 30);
    await send(64, 30);
    expect(session.phase).toBe("result");
    expect(session.finished).toBe(false);
    await act(async () => session.next());
    expect(session.finished).toBe(true);
  });

  it("keeps the full band on for scale drills by default and only enables band dropouts when opted in", async () => {
    const store = loadStore(sheet.id);
    store.cards[card.id] = { box: 5, due: today(), bpm: card.goalBpm, bestCleanBpm: card.goalBpm, seen: 6, clean: 6, last: "clean" };
    localStorage.setItem(`guitar-song-deck:${sheet.id}`, JSON.stringify(store));
    options = { ...options, gap: new Set([card.id]) };
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    expect(session.gapped).toBe(false);
    expect(playbackMix.current.gap).toBeNull();

    await act(async () => session.updateSettings({ gapClick: true }));
    expect(session.gapped).toBe(true);
    expect(playbackMix.current.gap).toMatchObject({ on: 8, off: 16 });
  });

  it("accepts and excludes a blocking piece without fabricating measured attempts, and restores it cleanly", async () => {
    const blocked = deck.cards.find((c) => c.family === "melody" && c.needs)!;
    const blocker = deck.cards.find((c) => c.id === blocked.needs)!;
    input.status = "listening";
    await act(async () => session.begin([blocker.id, card.id]));
    await act(async () => session.accept());
    expect(session.phase).toBe("result");
    expect(session.outcome?.excluded).toBe(true);
    expect(session.outcome?.unlocked).toContain(blocked.title);
    expect(session.store.cards[blocker.id]).toMatchObject({ excluded: true, due: "9999-12-31", seen: 0, clean: 0 });
    expect(session.store.history ?? []).toHaveLength(0);
    // Stays on Result so the player sees what was accepted and unlocked
    await act(async () => vi.advanceTimersByTime(5000));
    expect(session.phase).toBe("result");
    await act(async () => session.next());
    expect(session.card?.id).toBe(card.id);

    await act(async () => session.restoreExcluded(blocker.id));
    expect(session.store.cards[blocker.id].excluded).toBeUndefined();
    expect(session.store.cards[blocker.id].due).toBe(today());
  });

  it("finds more exercises on keepGoing instead of saying nothing more for today when the opening is still below Box 2", async () => {
    const opening = deck.cards.find((c) => c.family === "melody" && !c.once && !c.needs)!;
    input.status = "listening";
    await act(async () => session.begin([opening.id]));
    await act(async () => session.go("time"));
    await pass(opening);
    await act(async () => session.next());
    // a phrase cleared while being learnt: the next frontier unit follows in the same session
    expect(session.queue).toHaveLength(2);
    expect(deck.cards.find((c) => c.id === session.queue[1])?.family).toBe("melody");
    await act(async () => session.finish());
    expect(session.finished).toBe(true);
    let kept = false;
    await act(async () => { kept = session.keepGoing(); });
    expect(kept).toBe(true);
    expect(session.finished).toBe(false);
    expect(session.queue.length).toBeGreaterThan(2);
    expect(session.card?.id).not.toBe(opening.id);
  });

  it("tightens adaptive loop turnaround to continuous once a clean pass lands and supports loop override", async () => {
    const melody = deck.cards.find((candidate) => candidate.family === "melody" && !candidate.memory && !candidate.run)!;
    input.status = "listening";
    await act(async () => session.begin([melody.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    expect(session.loopMode).toBe("adaptive");
    expect(playbackMix.current.breath).toBe(true); // Box 0 starts with live-band turnaround
    await act(async () => session.setLoopMode("continuous"));
    expect(playbackMix.current.breath).toBe(false);
    await act(async () => session.setLoopMode("turnaround"));
    expect(playbackMix.current.breath).toBe(true);
    await act(async () => session.setLoopMode("adaptive"));
    // Lower bpm below target; first pass after manual tempo change establishes the new tempo,
    // then the next clean pass locks adaptive loop into continuous mode while climbing.
    await act(async () => session.tempo(-8));
    await pass(melody, { bpm: session.bpm, tempoStable: false });
    await pass(melody, { bpm: session.bpm, tempoStable: true });
    expect(session.loopLocked).toBe(true);
    expect(playbackMix.current.breath).toBe(false);
  });

  it("steps down after falling apart twice without lowering the ceiling, and holds when the timing was not caught", async () => {
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    const start = session.bpm;
    const goal = session.target;
    for (let i = 0; i < 3; i++) await pass(card, { hit: 5, total: 10 }); // orientation (forgiven)
    await pass(card, { hit: 35, total: 100 }); // falling apart
    expect(session.bpm).toBe(start);
    await pass(card, { hit: 35, total: 100 }); // twice → a step down
    const slower = stepDown(start, 40);
    expect(session.bpm).toBe(slower);
    expect(session.target).toBe(goal); // the ceiling stays: two clean passes rebuild stability and climb again
    await pass(card, { bpm: slower });
    expect(session.bpm).toBe(slower);
    await pass(card, { bpm: slower });
    expect(session.bpm).toBe(gapStep(slower, goal, GAP_CLEAN, 240));
    const untimed = { at: card.tl.targets.map(() => null), bpm: session.bpm };
    const held = session.bpm;
    for (let i = 0; i < 4; i++) await pass(card, untimed);
    expect(session.bpm).toBe(held); // right notes, too few attacks caught: neither up nor down
    expect(session.outcome).toBeFalsy(); // and nothing ends by itself
  });

  it("holds a tune's tempo when its notes are right but the time is uneven, and records a real visit when left", async () => {
    const tune = deck.cards.find((candidate) => candidate.step?.kind === "tune")!;
    const uneven = (c: typeof card) => ({ at: c.tl.targets.map((_, i) => (i % 2 ? 140 : -140)) });
    input.status = "listening";
    await act(async () => session.begin([tune.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    const start = session.bpm;
    for (let i = 0; i < 6; i++) await pass(tune, uneven(tune));
    expect(session.bpm).toBe(start); // the notes are there: neither slower nor faster
    expect(session.outcome).toBeFalsy();
    await act(async () => session.next());
    expect(session.outcome).toMatchObject({ result: "ok" }); // kept in its box, never a failure
  });

  it("slows a drill whose notes are right but whose time keeps breaking", async () => {
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    const start = session.bpm;
    const uneven = { at: card.tl.targets.map((_, i) => (i % 2 ? 140 : -140)) };
    for (let i = 0; i < 3; i++) await pass(card, uneven); // orientation
    await pass(card, uneven);
    expect(session.bpm).toBe(start);
    await pass(card, uneven);
    expect(session.bpm).toBe(stepDown(start, 40));
  });

  it("starts a brand-new phrase slow in time and moves on once it holds up for today, unless the player stays", async () => {
    const chunk = deck.cards.find((c) => c.family === "melody" && c.step?.kind === "new")!;
    input.status = "listening";
    await act(async () => session.begin([chunk.id, card.id]));
    expect(session.learning).toBe(true);
    expect(session.bpm).toBe(40);
    await act(async () => session.go("time"));
    let guard = 0;
    while (!session.wrapUp && guard++ < 20) await pass(chunk, { bpm: session.bpm });
    expect(session.wrapUp).toBe(true);
    expect(session.actKind).toBe("stay");
    expect(session.bankedBpm).toBeGreaterThanOrEqual(Math.round((chunk.goalBpm * 0.7) / 2) * 2 - 2);
    await pass(chunk, { hit: 1, total: 10, bpm: session.bpm }); // whatever the pass after it, the phrase has had enough
    expect(session.outcome).toMatchObject({ result: "clean" });
  });

  it("lets the player stay on a new phrase past 'enough', and goes back to their own pace when mostly wrong twice", async () => {
    const chunk = deck.cards.find((c) => c.family === "melody" && c.step?.kind === "new")!;
    input.status = "listening";
    await act(async () => session.begin([chunk.id, card.id, card.id]));
    await act(async () => session.go("time"));
    let guard = 0;
    while (!session.wrapUp && guard++ < 20) await pass(chunk, { bpm: session.bpm });
    await act(async () => session.act());
    expect(session.wrapUp).toBe(false);
    expect(session.learning).toBe(false);
    await pass(chunk, { bpm: session.bpm });
    expect(session.phase).toBe("time");
    const fell = session.bpm;
    await pass(chunk, { hit: 2, total: 10, bpm: fell });
    await pass(chunk, { hit: 2, total: 10, bpm: fell });
    expect(session.phase).toBe("pace");
    expect(session.backed).toBe(1);
  });

  it("breaks a failing bar out of a unit to work alone with the band, then rejoins just under the unit's tempo", async () => {
    const chunk = deck.cards.find((c) => c.family === "melody" && c.step?.kind === "new")!;
    const store = loadStore(sheet.id);
    store.cards[chunk.id] = { box: 2, due: today(), bpm: 80, bestCleanBpm: 80, seen: 2, clean: 1, last: "clean" };
    localStorage.setItem(`guitar-song-deck:${sheet.id}`, JSON.stringify(store));
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    input.status = "listening";
    await act(async () => session.begin([chunk.id]));
    await act(async () => session.go("time"));
    const range = chunk.tl.targets.map((t, i) => (i >= chunk.first && i <= chunk.last ? t : null));
    const lastBar = (bpm: number) => {
      const results = range.map((t) => (t ? (t.slot === chunk.to ? "miss" : "hit") : null));
      return { results, hit: results.filter((r) => r === "hit").length, total: chunk.last - chunk.first + 1, bpm };
    };
    for (let i = 0; i < 3; i++) await pass(chunk, { hit: 3, total: 10, bpm: session.bpm }); // orientation
    const unitBpm = session.bpm;
    await pass(chunk, lastBar(unitBpm));
    await pass(chunk, lastBar(unitBpm));
    expect(session.spot).toMatchObject({ band: true, from: chunk.to, to: chunk.to });
    expect(session.phase).toBe("time");
    expect(session.bpm).toBeLessThan(unitBpm);
    const bar = session.card!;
    let guard = 0;
    while (session.spot && guard++ < 12) await pass(bar, { bpm: session.bpm });
    expect(session.spot).toBeNull();
    expect(session.bpm).toBe(Math.round((unitBpm * 0.95) / 2) * 2);
    await act(async () => session.next());
    // the bar picture travels with the attempt
    expect(Object.keys(loadStore(sheet.id).bars ?? {}).length).toBeGreaterThan(0);
  });

  it("finds an echo by ear note by note, counts wrong notes with a distance hint, and keeps its stats", async () => {
    const { loadEcho, START_LEVEL } = await import("../song/echoStats");
    const echo = deck.cards.find((c) => c.id === "ear:call")!;
    let heard: number | null = null;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(sharedPitch, "midiOf").mockImplementation(() => heard);
    const feed = async (midi: number) => {
      await act(async () => {
        heard = null;
        for (let k = 0; k < 3; k++) for (const receive of [...listeners]) receive({ buf: new Float32Array(0), sampleRate: 48000, now: (now += 25), rms: 0 });
        heard = midi;
        for (let k = 0; k < 8; k++) for (const receive of [...listeners]) receive({ buf: new Float32Array(0), sampleRate: 48000, now: (now += 25), rms: k === 0 ? 0.05 : 0.03 });
      });
    };
    input.status = "listening";
    await act(async () => session.begin([echo.id]));
    await act(async () => vi.advanceTimersByTime(1600));
    expect(session.phase).toBe("listen");
    playback.playing = true;
    await render();
    playback.playing = false;
    await render();
    expect(session.phase).toBe("pace");
    expect(session.searching).toBe(true);
    const targets = echo.tl.targets.slice(echo.first, echo.last + 1).map((t) => t.midi);
    const keys = new Set(Object.values(session.keys));
    const wrong = [targets[0] - 2, targets[0] + 2, targets[0] - 3].find((m) => !keys.has(m) && m % 12 !== targets[0] % 12)!;
    await feed(wrong);
    expect(session.search.index).toBe(0); // a wrong note never moves the search on
    expect(Math.sign(session.search.hint ?? 0)).toBe(Math.sign(targets[0] - wrong));
    expect(session.shadows.filter((m) => m != null)).toHaveLength(0); // and never shows which note it stood for
    for (const m of targets) await feed(m);
    expect(session.search.done).toBe(true);
    await act(async () => vi.advanceTimersByTime(800));
    expect(session.phase).toBe("result");
    expect(session.outcome?.result).toBe("clean"); // one wrong try in a whole call: counted, not punished
    const stats = loadEcho();
    expect(stats).toMatchObject({ calls: 1, wrong: 1, first: [1, 0] });
    expect(stats.level).toBe(START_LEVEL); // a wrong note: the level holds
  });

  it("searches a string's notes: exact, or an octave up only on the E and A strings, and keeps each fret's time", async () => {
    const { loadNeck } = await import("../song/neckStats");
    let heard: number | null = null;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(sharedPitch, "midiOf").mockImplementation(() => heard);
    const feed = async (midi: number) => {
      await act(async () => {
        heard = null;
        for (let k = 0; k < 3; k++) for (const receive of [...listeners]) receive({ buf: new Float32Array(0), sampleRate: 48000, now: (now += 25), rms: 0 });
        heard = midi;
        for (let k = 0; k < 8; k++) for (const receive of [...listeners]) receive({ buf: new Float32Array(0), sampleRate: 48000, now: (now += 25), rms: k === 0 ? 0.05 : 0.03 });
      });
    };
    input.status = "listening";
    for (const [id, octaveCounts] of [["fb:string:5", true], ["fb:string:2", false]] as const) {
      const strings = deck.cards.find((c) => c.id === id)!;
      await act(async () => session.begin([strings.id]));
      await act(async () => vi.advanceTimersByTime(1600));
      expect(session.phase).toBe("pace");
      expect(session.searching).toBe(true);
      const targets = strings.tl.targets.slice(strings.first, strings.last + 1).map((t) => t.midi);
      await feed(targets[0] + 12);
      expect(session.search.index).toBe(octaveCounts ? 1 : 0);
      for (const m of targets.slice(session.search.index)) await feed(m);
      expect(session.search.done).toBe(true);
      await act(async () => vi.advanceTimersByTime(800));
      expect(session.outcome?.result).toBe("clean");
    }
    const frets = loadNeck().frets;
    expect(Object.keys(frets).some((key) => key.startsWith("5:"))).toBe(true);
    expect(Object.keys(frets).some((key) => key.startsWith("2:"))).toBe(true);
  });

  it("weaves an organic 2-pass stretch once cruising above ceiling, returning safely on misses, and respects manual slow-downs", async () => {
    const store = loadStore(sheet.id);
    store.cards[card.id] = { box: 3, due: today(), bpm: 100, bestCleanBpm: 100, seen: 4, clean: 4, last: "clean" };
    localStorage.setItem(`guitar-song-deck:${sheet.id}`, JSON.stringify(store));
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    input.status = "listening";
    await act(async () => session.begin([card.id]));
    await act(async () => session.go("time"));
    let guard = 0;
    while (!session.pushing && guard++ < 14) await pass(card, { bpm: session.bpm });
    expect(session.pushing).not.toBeNull();
    const stable = session.pushing!.from;
    const banked = session.bankedBpm;
    expect(session.bpm).toBeGreaterThan(stable);
    await pass(card, { hit: 3, total: 10, bpm: session.bpm }); // mistakes during the stretch never penalize
    await pass(card, { bpm: session.bpm }); // 2nd pass completes burst and returns safely
    expect(session.pushing).toBeNull();
    expect(session.bpm).toBe(stable);
    expect(session.bankedBpm).toBe(banked);

    // Manually slowing down anchors the visit ceiling so one clean pass doesn't snap back up
    await act(async () => session.tempo(-12));
    const chosen = session.bpm;
    await pass(card, { bpm: chosen, tempoStable: false });
    await pass(card, { bpm: chosen, tempoStable: true });
    expect(session.bpm).toBe(chosen); // holds on first clean pass
    await pass(card, { bpm: chosen, tempoStable: true });
    expect(session.bpm).toBe(chosen); // holds on second clean pass
    await pass(card, { bpm: chosen, tempoStable: true });
    expect(session.bpm).toBe(chosen + 2); // gentle +2 nudge on third clean pass
  });

  it("fades new memory work only after full steady passes and schedules its later review", async () => {
    input.status = "listening";
    await act(async () => session.updateSettings({ guide: true }));
    await act(async () => session.begin([memory.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    expect(session.memoryStage).toBe("page");
    expect(playbackMix.current).toMatchObject({ melody: false, shadow: null, guide: false });
    await pass(memory, { at: memory.tl.targets.map(() => null) });
    expect(session.memoryStage).toBe("page");
    await pass(memory);
    expect(session.memoryStage).toBe("landmarks");
    expect(session.store.history ?? []).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(300));
    await pass(memory);
    expect(session.memoryStage).toBe("hidden");
    expect(session.store.history ?? []).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(300));
    await pass(memory);
    expect(session.outcome?.conditions).toMatchObject({ notation: "faded", exposure: "repeated", support: "none" });
    expect(session.store.cards[memory.id]).toMatchObject({ box: 2, due: today(new Date(Date.now() + 86400000)) });
  });

  for (const rehearsed of [false, true]) {
    it(`starts a due memory review hidden and records ${rehearsed ? "same-day rehearsal" : "its first attempt"}`, async () => {
      await dueMemory(rehearsed);
      expect(session.memoryReview).toBe(true);
      expect(session.memoryStage).toBe("hidden");
      await pass(memory);
      expect(session.outcome?.conditions).toMatchObject({ notation: "hidden", exposure: rehearsed ? "repeated" : "first", support: "none" });
    });
  }

  for (const arrangementFingerprint of [undefined, "changed-arrangement"]) {
    it(`starts with the page when the current arrangement is ${arrangementFingerprint ? "changed" : "unknown"}`, async () => {
      options = { arrangementFingerprint };
      await dueMemory();
      expect(session.memoryReview).toBe(false);
      expect(session.memoryStage).toBe("page");
    });
  }

  it("counts a heard then skipped card as rehearsal before a later review", async () => {
    await dueMemory();
    await act(async () => session.exit());
    const source = deck.cards.find((candidate) => candidate.family === "melody" && !candidate.memory)!;
    await act(async () => session.begin([source.id, memory.id]));
    await act(async () => session.hear());
    await act(async () => session.next());
    await act(async () => session.next());
    expect(session.card?.id).toBe(memory.id);
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    await pass(memory);
    expect(session.outcome?.conditions).toMatchObject({ notation: "hidden", exposure: "repeated" });
  });

  it("keeps a revealed memory review assisted even after the page is hidden again", async () => {
    await dueMemory();
    await act(async () => session.toggleMemoryPage());
    expect(session.memoryStage).toBe("page");
    await act(async () => session.toggleMemoryPage());
    expect(session.memoryStage).toBe("landmarks");
    await act(async () => vi.advanceTimersByTime(300));
    await pass(memory);
    expect(session.memoryStage).toBe("hidden");
    await act(async () => vi.advanceTimersByTime(300));
    await pass(memory);
    expect(session.outcome?.conditions).toMatchObject({ notation: "faded", exposure: "repeated", uninterrupted: false });
  });

  it("does not schedule a new memory card when finishing after its visible pass", async () => {
    input.status = "listening";
    await act(async () => session.begin([memory.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    await act(async () => session.finishAfterPass());
    await pass(memory);
    expect(session.outcome?.result).toBe("skip");
    expect(session.store.cards[memory.id]).toBeUndefined();
    expect(session.store.history ?? []).toHaveLength(0);
  });

  it("keeps a due memory review due when finishing after a revealed pass", async () => {
    await dueMemory();
    const before = { ...session.store.cards[memory.id] };
    const history = session.store.history;
    await act(async () => session.toggleMemoryPage());
    await act(async () => vi.advanceTimersByTime(300));
    await act(async () => session.finishAfterPass());
    await pass(memory);
    expect(session.outcome?.result).toBe("skip");
    expect(session.store.cards[memory.id]).toEqual(before);
    expect(session.store.history).toEqual(history);
  });

  it("does not reschedule memory when finishing an own-pace take", async () => {
    await dueMemory();
    const before = { ...session.store.cards[memory.id] };
    const follower = { ...session.follow, done: false, results: memory.tl.targets.slice(memory.first, memory.last + 1).map(() => "hit" as const), restart() {} };
    await act(async () => root.unmount());
    vi.spyOn(followerHook, "useFollower").mockReturnValue(follower);
    root = createRoot(host);
    await render();
    await act(async () => session.begin([memory.id]));
    await act(async () => session.go("pace"));
    await act(async () => session.finishAfterPass());
    follower.done = true;
    await render();
    await act(async () => vi.advanceTimersByTime(1200));
    expect(session.outcome?.result).toBe("skip");
    expect(session.store.cards[memory.id]).toEqual(before);
  });

  for (const leave of ["next", "finish"] as const) {
    it(`does not certify a hidden review when using ${leave} before completing it`, async () => {
      await dueMemory();
      const before = { ...session.store.cards[memory.id] };
      const history = session.store.history;
      await act(async () => session[leave]());
      expect(session.store.cards[memory.id]).toEqual(before);
      expect(session.store.history).toEqual(history);
    });
  }

  it("steps back between exercises with prev() and resumes partial sessions without double-counting", async () => {
    input.status = "listening";
    const cards = deck.cards.filter((c) => !c.memory && !c.run && c.family !== "ear").slice(0, 3);
    expect(cards).toHaveLength(3);
    await act(async () => session.begin(cards.map((c) => c.id)));
    expect(session.pos).toBe(0);
    expect(session.keys.prev).toBeUndefined();
    // prev at pos 0 is a no-op
    await act(async () => session.prev());
    expect(session.pos).toBe(0);

    // Move to exercise 2 via next() (conclude skip -> advance)
    await act(async () => session.next());
    await act(async () => session.next());
    expect(session.pos).toBe(1);
    expect(session.card?.id).toBe(cards[1].id);
    expect(session.keys.prev).toBeTypeOf("number");

    // Step back to exercise 1 cleanly
    await act(async () => session.prev());
    expect(session.pos).toBe(0);
    expect(session.card?.id).toBe(cards[0].id);

    // Complete exercise 1 cleanly (banks in Free Ride), bank & advance to exercise 2
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    await pass(cards[0]);
    await act(async () => session.next());
    await act(async () => session.next());
    expect(session.pos).toBe(1);
    expect(session.remaining).toBe(2);

    // Stop early on exercise 2 -> summary shows 2 remaining, resume() picks up at exercise 2
    await act(async () => session.finish());
    expect(session.finished).toBe(true);
    expect(session.remaining).toBe(2);
    expect(session.store.sessions).toHaveLength(1);
    await act(async () => { expect(session.resume()).toBe(true); });
    expect(session.finished).toBe(false);
    expect(session.pos).toBe(1);
    expect(session.card?.id).toBe(cards[1].id);

    // Exit mid-session -> returns resumable snapshot with recordedOutcomes=2 (skip + clean)
    let saved: ReturnType<typeof session.exit> = null;
    await act(async () => { saved = session.exit(); });
    expect(saved).not.toBeNull();
    expect(saved!.pos).toBe(1);
    expect(saved!.queue).toEqual(cards.map((c) => c.id));
    expect(saved!.recordedOutcomes).toBe(saved!.log.length);

    // Restoring the snapshot resumes at exercise 2 and finishing without new cards doesn't double-record
    await act(async () => session.resumeFrom(saved!));
    expect(session.running).toBe(true);
    expect(session.pos).toBe(1);
    expect(session.card?.id).toBe(cards[1].id);
    await act(async () => session.finish());
    expect(session.store.sessions).toHaveLength(1);
  });

  it("carries on with the bar that was taken out, and puts it back when the exercise ends", async () => {
    const [melody] = deck.cards.filter((c) => c.family === "melody" && c.view === "score" && !c.once && !c.run && !c.memory && c.last - c.first > 8);
    await act(async () => session.begin([melody.id]));
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    const whole = session.bpm;
    await act(async () => session.spotAt(melody.from, melody.from + 4));
    expect(session.spot?.band).toBe(true);
    const saved = session.snapshot()!;
    expect(saved.visit).toMatchObject({ spot: { from: session.spot!.from, band: true }, unit: { bpm: whole } });
    await act(async () => session.exit());
    await act(async () => session.resumeFrom(JSON.parse(JSON.stringify(saved)), { paused: true }));
    expect(session.spot).toMatchObject({ from: saved.visit!.spot!.from, band: true });
    // An older save has no tempo to go back to: then the whole exercise comes back
    await act(async () => session.exit());
    await act(async () => session.resumeFrom({ ...saved, visit: { ...saved.visit!, unit: null } }, { paused: true }));
    expect(session.spot).toBeNull();
    await act(async () => session.spotAt(melody.from, melody.from + 4));
    await act(async () => session.next());
    expect(session.phase).toBe("result");
    expect(session.spot).toBeNull();
  });

  it("persists bars and clean tempo mid-exercise, restores Exercise 1 operational state paused, and commits banked progress on exit without double-counting", async () => {
    const cards = deck.cards.filter((c) => c.family === "melody" && c.view === "score" && !c.once && !c.run && !c.memory).slice(0, 2);
    expect(cards).toHaveLength(2);
    await act(async () => session.begin(cards.map((c) => c.id)));
    expect(session.pos).toBe(0);
    await act(async () => session.go("time"));
    await act(async () => vi.advanceTimersByTime(950));
    const startBpm = session.bpm;

    // Land two clean passes (climbing tempo) without clicking Next or finishing the card
    await pass(cards[0], { bpm: startBpm });
    const climbedBpm = session.bpm;
    expect(climbedBpm).toBeGreaterThan(startBpm);
    await pass(cards[0], { bpm: climbedBpm });
    expect(session.bankedBpm).toBe(climbedBpm);

    // Permanent store ALREADY retains bar mastery and the live clean tempo peak mid-visit
    const midStore = loadStore(sheet.id);
    expect(Object.keys(midStore.bars ?? {}).length).toBeGreaterThan(0);
    expect(midStore.cards[cards[0].id]?.bestCleanBpm).toBe(climbedBpm);
    expect(midStore.cards[cards[0].id]?.seen).toBe(0); // not double-counted before visit commits

    // Operational snapshot works even on Exercise 1 (pos === 0, log === []) and captures full visit state
    const snap = session.snapshot();
    expect(snap).not.toBeNull();
    expect(snap!.pos).toBe(0);
    expect(snap!.visit?.cardId).toBe(cards[0].id);
    expect(snap!.visit?.phase).toBe("time");
    expect(snap!.visit?.banked?.bpm).toBe(climbedBpm);
    expect(snap!.visit?.passLog.length).toBeGreaterThanOrEqual(2);

    // Restoring paused (simulating reload/reopen) keeps Exercise 1 open, paused, at the climbed tempo & banked peak
    const bpmBeforeReload = session.bpm;
    await act(async () => session.resumeFrom(snap!, { paused: true }));
    expect(session.running).toBe(true);
    expect(session.paused).toBe(true);
    expect(session.pos).toBe(0);
    expect(session.phase).toBe("time");
    expect(session.bpm).toBe(bpmBeforeReload);
    expect(session.bankedBpm).toBe(climbedBpm);
    expect(session.passLog.length).toBeGreaterThanOrEqual(2);

    // Exiting mid-exercise (e.g. Devices/Triads/Stop) commits the banked clean pass permanently once
    let exitSnap: ReturnType<typeof session.exit> = null;
    await act(async () => { exitSnap = session.exit(); });
    const afterExit = loadStore(sheet.id);
    expect(afterExit.cards[cards[0].id]?.bestCleanBpm).toBe(climbedBpm);
    expect(afterExit.cards[cards[0].id]?.seen).toBe(1);
    expect(afterExit.cards[cards[0].id]?.clean).toBe(1);
    expect(afterExit.cards[cards[0].id]?.box).toBeGreaterThanOrEqual(2);
    expect((afterExit.history ?? []).filter((a) => a.id === cards[0].id && a.result === "clean")).toHaveLength(1);
    expect(afterExit.sessions).toHaveLength(1);
    expect(exitSnap).not.toBeNull();
    expect(exitSnap!.pos).toBe(0);
    expect(exitSnap!.visit?.committed).toBe(true);
    expect(exitSnap!.visit?.banked).toBeNull();

    // Resuming after exit keeps the exercise open at the climbed tempo and moving on never logs a duplicate attempt
    await act(async () => session.resumeFrom(exitSnap!, { paused: true }));
    expect(session.bpm).toBe(bpmBeforeReload);
    await act(async () => session.next());
    const afterNext = loadStore(sheet.id);
    expect(afterNext.cards[cards[0].id]?.seen).toBe(1);
    expect((afterNext.history ?? []).filter((a) => a.id === cards[0].id)).toHaveLength(1);
  });
});
