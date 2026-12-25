import { ctxToPerf, heardPerf, inputLag, PAINT_LEAD_S } from "../audio/latency";
import { createAttacks } from "../listen/attacks";
import { getStoredItem, setStoredItem } from "../storage";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { clickBuffer, keysBuffer, OneShots } from "../audio/samples";
import { playBass, playDrum } from "../audio/voices";
import { categoryRoomScale, createBus } from "../audio/volume";
import { playWhisper, warmWhispers } from "../audio/whisper";
import { pitchOf } from "../listen/pitch";
import { createStringTracker, getActiveStringModel } from "../listen/stringDetect";
import { detectNotes, strongPitchClasses } from "../listen/spectrum";
import type { InputApi } from "../listen/useInput";
import { midiOfFrequency } from "../pitchDetection";
import { mod } from "../musicTheory";
import { shimmer } from "./cues";
import {
  CLICK_MAX,
  CLICK_MIN,
  clickFor,
  createOnsets,
  fitsClick,
  freeRecord,
  guessKey,
  guessPattern,
  held,
  loadFreePlay,
  readGrid,
  restingLock,
  steadyGap,
  stepLock,
  toRise,
  vamp,
  type Division,
  type FreeEntry,
  type KeyGuess,
  type Lock,
  type Mood,
  type Onset,
  type Pattern,
  type VampChord,
} from "./freeplay";
import {
  classifyFreePlay,
  createDisplayStabilizer,
  createEpisodeTracker,
  readCustomExercisesSafe,
  recordFreeEpisode,
  type DisplayStabilizer,
  type EpisodeTrackerApi,
  type FreeClassification,
  type FreeEpisode,
} from "./freeSession";
import {
  initialLiveBoard,
  pinLiveWindow,
  refineLiveSpot,
  stepLiveBoard,
  type LiveBoardState,
} from "./liveFretboard";
import {
  checkPhraseWhisper,
  checkPocketReward,
  createRewardState,
  rewardOnNote,
  type MicroReward,
  type RewardState,
} from "./reward";
import type { Chord } from "./harmony";
import { today } from "./leitner";
import { addChord, findLoop, nameChord } from "./progression";
import { IDLE_BEAT, type BeatSignal } from "./pulse";

// Free play ("Drift"): nobody tells you what to play or how fast. You pick up the guitar and
// ride your own routine. The app catches what you're doing (scales, thirds, triads, 7ths,
// spiders, string-skipping, enclosures, chord loops, custom exercises, or free improvisation),
// tracks your hand on the exact strings in real time, runs a toggleable metronome (follows /
// steady / off), gently seals every exercise chapter into your practice log & skill tree, and
// weaves subtle variable-ratio micro-rewards (velvet Kokoro note whispers & key-aware shimmers)
// into the flow to wire mind, hand, fretboard, and ear together.

export type ClickMode = "follows" | "steady" | "off";
type Pace = { bpm: number; division: Division };

export interface FreeView {
  count: number; // notes heard since free play began
  written: { count: number; midis: number[] }; // what is on the page: it follows at its own, slower pace
  key: KeyGuess | null;
  pattern: Pattern | null;
  division: Division; // notes to the click
  on: boolean; // the click is sounding
  bpm: number;
  mood: Mood | null;
  beat: number; // the beat sounding now, 0..3; −1 while the click is off
  n: number; // beats scheduled so far; use beatSignal.serial for the heard pulse
  beatSignal: BeatSignal; // the output clock; n also includes lookahead-scheduled beats
  change: "on" | "moved" | "up" | "down" | "off" | "rest" | null; // what the click did last
  mode: ClickMode;
  held: boolean; // the tempo stays where the player put it until the playing is very clean
  rise: { have: number; need: number }; // clean readings towards the next step up
  bars: number; // bars in a row on the click
  onGrid: number | null; // share of the last two bars' notes that sat on the grid
  timing: number[]; // where the last notes sat against the grid, in grid cells: − ahead, + behind
  alignment: number | null; // last reading's raw within-cell phase, ms; separate from steadiness
  spread: number | null; // scatter around that phase, ms
  trace: number[]; // the click's tempo, two bars at a time
  best: Pace | null; // the fastest click played to cleanly, this visit
  record: Pace | null; // and before it, for this key and pattern
  beaten: boolean;
  secs: number; // spent playing
  band: boolean; // the band is in
  bandOn: boolean; // and allowed to be
  chords: string[]; // its four bars
  bar: number; // the one sounding
  loop: string[] | null; // a progression the player is strumming round, once heard twice
  /** Current recognized exercise/scale/technique/loop attribution. */
  classification?: FreeClassification | null;
  /** Live fretboard position, string/fret trail, active spot, and hit map. */
  board?: LiveBoardState;
  /** Exercise chapters automatically sealed & saved during this visit. */
  episodes?: FreeEpisode[];
  /** Live snapshot of the chapter currently in progress. */
  currentEpisode?: FreeEpisode | null;
  /** Latest variable-ratio micro-reward (whispered note or pocket bloom). */
  reward?: MicroReward | null;
  /** Whether Kokoro phrase-landing whispers are enabled. */
  whispersOn?: boolean;
}

const LOOKAHEAD_S = 0.2;
const TICK_MS = 25;
const READ_BEATS = 8; // two bars between looks at how the player sits on the click
const KEY_NOTES = 48;
const PATTERN_NOTES = 28;
const HISTORY = 128;
const FRESH_MS = 1500; // a tempo is the player's only while they are playing
const PLAYING_MS = 3000; // notes this close together count as time spent playing
const SHOW_MS = 75; // responsive fretboard & numbers update pace
const WRITE_MS = 300; // score updates at its calmer pace
const START_BPM = 76;
const MOVE_MS = 2500; // a steady tempo that isn't the click's, for this long: the click moves to it
const TIMING_NOTES = 28;
const TRACE = 40;
const BAND_AFTER = 2; // readings on the click before the band comes in
const PREFS = "guitar-freeplay-prefs";
const STRUM_RATIO = 1.7;
const STRUM_SETTLE_MS = 40;
const STRUM_READ_MS = 180;
const STRUM_MIN_PCS = 3;
const REWARD_DISPLAY_MS = 3400;

interface Beat {
  n: number;
  perf: number;
  heard: number;
  ms: number;
}

interface FreePrefs {
  band: boolean;
  whispers: boolean;
  mode: ClickMode;
}

function readPrefs(): FreePrefs {
  try {
    const raw = JSON.parse(getStoredItem(PREFS) ?? "{}") as { band?: boolean; whispers?: boolean; mode?: ClickMode };
    const mode: ClickMode = raw.mode === "steady" || raw.mode === "off" || raw.mode === "follows" ? raw.mode : "follows";
    return { band: raw.band !== false, whispers: raw.whispers !== false, mode };
  } catch {
    return { band: true, whispers: true, mode: "follows" };
  }
}

function writePrefs(prefs: FreePrefs): void {
  try {
    setStoredItem(PREFS, JSON.stringify(prefs));
  } catch {
    // for this visit only
  }
}

interface State {
  onsets: Onset[];
  count: number;
  key: KeyGuess | null;
  pattern: Pattern | null;
  inKeyLast: number | null;
  division: Division;
  lock: Lock;
  mode: ClickMode;
  lastOnMode: "follows" | "steady";
  change: FreeView["change"];
  beats: Beat[];
  nextTime: number;
  n: number;
  readAt: number;
  beat: number;
  beatSignal: BeatSignal;
  steadyFrom: number;
  misfit: number | null;
  heard: boolean;
  dirty: boolean;
  secs: number;
  best: Pace | null;
  record: Pace | null;
  beaten: boolean;
  onGrid: number | null;
  timing: number[];
  alignment: number | null;
  spread: number | null;
  trace: number[];
  band: boolean;
  bandOn: boolean;
  whispersOn: boolean;
  vamp: VampChord[];
  bar: number;
  written: FreeView["written"];
  lastTick: number;
  strums: Chord[];
  maybe: string | null;
  loop: Chord[] | null;
  lastChordAt: number;
  classification: FreeClassification | null;
  board: LiveBoardState;
  reward: MicroReward | null;
  taps: number[];
}

const fresh = (): State => {
  const prefs = readPrefs();
  return {
    onsets: [],
    count: 0,
    key: null,
    pattern: null,
    inKeyLast: null,
    division: 2,
    lock: { ...restingLock(START_BPM), on: prefs.mode === "steady" },
    mode: prefs.mode,
    lastOnMode: prefs.mode === "steady" ? "steady" : "follows",
    change: null,
    beats: [],
    nextTime: 0,
    n: 0,
    readAt: 2 * READ_BEATS,
    beat: -1,
    beatSignal: IDLE_BEAT,
    steadyFrom: 0,
    misfit: null,
    heard: false,
    dirty: true,
    secs: 0,
    best: null,
    record: null,
    beaten: false,
    onGrid: null,
    timing: [],
    alignment: null,
    spread: null,
    trace: [],
    band: false,
    bandOn: prefs.band,
    whispersOn: prefs.whispers,
    vamp: [],
    bar: 0,
    written: { count: 0, midis: [] },
    lastTick: 0,
    strums: [],
    maybe: null,
    loop: null,
    lastChordAt: -Infinity,
    classification: null,
    board: initialLiveBoard(5),
    reward: null,
    taps: [],
  };
};

const snapshot = (s: State, tracker: EpisodeTrackerApi): FreeView => ({
  count: s.count,
  written: s.written,
  key: s.key,
  pattern: s.pattern,
  division: s.division,
  on: s.lock.on && s.beatSignal.active,
  bpm: s.lock.bpm,
  mood: s.lock.on ? s.lock.mood : null,
  beat: s.beat,
  n: s.n,
  beatSignal: s.beatSignal,
  change: s.change,
  mode: s.mode,
  held: s.mode === "steady" || held(s.lock),
  rise: toRise(s.lock),
  bars: s.lock.on ? s.lock.streak * 2 : 0,
  onGrid: s.lock.on ? s.onGrid : null,
  timing: s.timing,
  alignment: s.lock.on ? s.alignment : null,
  spread: s.lock.on ? s.spread : null,
  trace: s.trace,
  best: s.best,
  record: s.record,
  beaten: s.beaten,
  secs: Math.round(s.secs),
  band: s.band && s.beatSignal.active,
  bandOn: s.bandOn,
  chords: s.vamp.map((c) => c.name),
  bar: s.bar,
  loop: s.loop?.map((c) => c.symbol) ?? null,
  classification: s.classification,
  board: s.board,
  episodes: [...tracker.committed()],
  currentEpisode: tracker.current(),
  reward: s.reward,
  whispersOn: s.whispersOn,
});

const faster = (a: Pace, b: Pace | null) => !b || a.bpm * a.division > b.bpm * b.division;

function quietClock(s: State) {
  s.beats = [];
  s.nextTime = 0;
  s.beat = -1;
  s.beatSignal = { ...IDLE_BEAT, serial: s.beatSignal.serial };
  s.band = false;
  s.alignment = null;
  s.spread = null;
  s.timing = [];
}

function fireMicroReward(reward: MicroReward): void {
  if (reward.kind === "record-bloom") {
    shimmer(reward.tonicPc, true);
  } else if (reward.kind === "harmonic-bloom" || reward.kind === "whisper-milestone") {
    shimmer(reward.tonicPc, false);
  }
  if (reward.whisperKey) {
    void playWhisper(reward.whisperKey, {
      follow: reward.whisperFollow,
      gain: reward.kind === "whisper-note" ? 0.72 : 0.78,
    });
  }
}

/** `active`: false holds everything still (a menu or tool is open). */
export function useFreePlay(input: InputApi, active: boolean) {
  const st = useRef<State>(fresh());
  const log = useRef<FreeEntry[] | null>(null);
  const customRef = useRef(readCustomExercisesSafe());
  const rewardRef = useRef<RewardState>(createRewardState((Date.now() & 0xffffff) || 0x51e7a1));
  const stabilizerRef = useRef<DisplayStabilizer | null>(null);
  if (!stabilizerRef.current) stabilizerRef.current = createDisplayStabilizer();
  const stabilizer = stabilizerRef.current;
  const trackerRef = useRef<EpisodeTrackerApi | null>(null);
  if (!trackerRef.current) {
    trackerRef.current = createEpisodeTracker((episode) => {
      recordFreeEpisode(episode);
    });
  }
  const tracker = trackerRef.current;

  const [view, setView] = useState<FreeView>(() => snapshot(st.current, tracker));
  const listening = input.status === "listening" && !input.paused;
  const listeningRef = useRef(listening);
  listeningRef.current = listening;
  const stopClick = useRef<() => void>(() => undefined);
  const { subscribe } = input;

  // Refresh custom exercise catalogue when returning to active
  useEffect(() => {
    if (active) customRef.current = readCustomExercisesSafe();
  }, [active]);

  // Note stream -> key, pattern, live fretboard string/position, classification, episode, reward tracking
  useEffect(() => {
    if (!active || !listening) return;
    const onset = createOnsets();
    const attacks = createAttacks();
    const stringTracker = createStringTracker(getActiveStringModel);
    return subscribe((f) => {
      const p = pitchOf(f);
      const m = p.frequency !== null ? midiOfFrequency(p.frequency) : null;
      const foundAttacks = attacks(f);
      const o = onset({ midi: m, rms: f.rms, now: f.now, attacks: foundAttacks });
      const acoustic = stringTracker.push(f, m, p.frequency, Boolean(o) || foundAttacks.length > 0);
      if (!o) {
        const s = st.current;
        if (acoustic && s.board.active && acoustic.midi === s.board.active.midi) {
          const refined = refineLiveSpot(s.board, acoustic, s.key?.scale ?? null);
          if (refined !== s.board) {
            s.board = refined;
            s.dirty = true;
          }
        }
        return;
      }
      const s = st.current;
      s.onsets.push(o);
      if (s.onsets.length > HISTORY) s.onsets.shift();
      s.count++;
      const midis = s.onsets.map((x) => x.midi);
      const keyBefore = s.key?.scale.id;
      const before = `${keyBefore}:${s.pattern}`;
      const rawKey = guessKey(midis.slice(-KEY_NOTES));
      const evalKey = rawKey ?? s.key;
      const patGuess = evalKey ? guessPattern(midis.slice(-PATTERN_NOTES), evalKey.scale) : null;
      const rawPattern = patGuess?.pattern ?? (evalKey ? s.pattern : null);
      s.inKeyLast = patGuess?.inKey ?? s.inKeyLast;

      // Update live fretboard position + exact string/fret placement against the calm locked key
      s.board = stepLiveBoard(s.board, o.midi, midis.slice(-10), s.key?.scale ?? rawKey?.scale ?? null, o.at, acoustic);
      if (s.board.active) rewardOnNote(rewardRef.current, s.board.active);

      // Classify raw stream, then pass through the calm display stabilizer so mistakes never cause frantic switching
      const rawCls = classifyFreePlay({
        midis: midis.slice(-28),
        key: evalKey,
        pattern: rawPattern,
        inKey: s.inKeyLast,
        division: s.division,
        windowP: s.board.windowP,
        fretSpan: s.board.fretSpan,
        chordLoop: s.loop?.map((c) => c.symbol) ?? null,
        recentChordMs: f.now - s.lastChordAt,
        customExercises: customRef.current,
      });
      const stable = stabilizer.step({
        now: o.at,
        rawKey,
        rawPattern,
        rawClass: rawCls,
        midi: o.midi,
      });
      s.key = stable.key ?? s.key;
      s.pattern = stable.pattern ?? s.pattern;
      s.classification = stable.classification ?? s.classification;

      if (s.key && s.key.scale.id !== keyBefore) s.vamp = vamp(s.key.scale);
      if (s.key && s.pattern && `${s.key.scale.id}:${s.pattern}` !== before) {
        log.current ??= loadFreePlay();
        s.record = freeRecord(log.current, s.key.scale.id, s.pattern);
        s.best = null;
        s.beaten = false;
      }

      // Estimate own steady BPM even when the metronome is off
      const ownGap = steadyGap(s.onsets.slice(-8).map((x) => x.at));
      const ownBpm = ownGap ? clickFor(ownGap).bpm : null;
      tracker.onNote({
        now: o.at,
        day: today(),
        classification: s.classification,
        fret: s.board.active?.fret ?? null,
        windowP: s.board.windowP,
        inKey: s.board.active?.inKey,
        ownBpm,
      });

      // Where it sat against the grid
      if (s.lock.on && s.beats.length) {
        const t = o.at - inputLag();
        const near = s.beats.reduce((a, b) => (Math.abs(b.perf - t) < Math.abs(a.perf - t) ? b : a));
        const x = ((t - near.perf) / near.ms) * s.division;
        s.timing = [...s.timing, x - Math.round(x)].slice(-TIMING_NOTES);
      }
      s.heard = true;
      s.dirty = true;
    });
  }, [active, listening, subscribe, tracker, stabilizer]);

  // Chords: a strum, then what rings just after it; a chord counts once two strums agree
  useEffect(() => {
    if (!active || !listening) return;
    const levels: number[] = [];
    let read: { from: number; until: number; count: number[]; n: number } | null = null;
    return subscribe((f) => {
      const floor = levels.length ? Math.min(...levels) : Infinity;
      levels.push(f.rms);
      if (levels.length > 4) levels.shift();
      if (!read && f.rms > 0.006 && f.rms > floor * STRUM_RATIO)
        read = { from: f.now + STRUM_SETTLE_MS, until: f.now + STRUM_SETTLE_MS + STRUM_READ_MS, count: Array(12).fill(0), n: 0 };
      if (!read || f.now < read.from) return;
      for (const pc of strongPitchClasses(detectNotes(f.buf, f.sampleRate))) read.count[pc]++;
      read.n++;
      if (f.now < read.until) return;
      const ringing = read.count.flatMap((c, pc) => (c >= read!.n / 2 ? [pc] : []));
      read = null;
      const c = ringing.length >= STRUM_MIN_PCS ? nameChord(ringing) : null;
      const s = st.current;
      if (!c) return;
      if (s.maybe !== c.symbol) {
        s.maybe = c.symbol;
        return;
      }
      const before = s.loop?.map((x) => x.symbol).join(" ");
      s.strums = addChord(s.strums, c);
      s.loop = findLoop(s.strums) ?? s.loop;
      s.lastChordAt = f.now;
      if (s.loop) {
        const cls = classifyFreePlay({
          midis: s.onsets.slice(-24).map((x) => x.midi),
          key: s.key,
          pattern: s.pattern,
          inKey: s.inKeyLast,
          division: s.division,
          windowP: s.board.windowP,
          chordLoop: s.loop.map((x) => x.symbol),
          recentChordMs: 0,
          customExercises: customRef.current,
        });
        if (cls) {
          s.classification = cls;
          tracker.onNote({ now: f.now, day: today(), classification: cls, fret: null, windowP: s.board.windowP });
        }
      }
      if (s.loop?.map((x) => x.symbol).join(" ") !== before) s.dirty = true;
    });
  }, [active, listening, subscribe, tracker, stabilizer]);

  // The click, the band, phrase-landing Kokoro whispers, and episode ticking
  useEffect(() => {
    if (!active) return;
    ensureAudio();
    void Tone.start()
      .then(() => {
        if (st.current.whispersOn) warmWhispers();
      })
      .catch(() => undefined);
    const clickBus = createBus("click", -3);
    const bandBus = createBus("band", -3);
    const shots = new OneShots();
    stopClick.current = () => shots.stopAll();
    const ctx = Tone.getContext().rawContext as AudioContext;
    const perfOf = (time: number) => ctxToPerf(ctx, time);
    const s0 = st.current;
    quietClock(s0);
    s0.readAt = s0.n + 2 * READ_BEATS;
    s0.lastTick = performance.now();
    s0.steadyFrom = s0.lastTick;
    s0.misfit = null;
    s0.band = false;
    let shown = 0;
    let written = 0;
    let lastSounded = -1;
    let suspended = false;

    const seat = (s: State, gap: number, change: FreeView["change"]) => {
      const c = clickFor(gap);
      s.lock = { ...restingLock(c.bpm), on: true };
      s.division = c.division;
      s.change = change;
      shots.stopAll();
      quietClock(s);
      s.n -= s.n % 4;
      s.readAt = s.n + 2 * READ_BEATS;
      s.misfit = null;
      s.band = false;
      s.timing = [];
      s.trace = [...s.trace, c.bpm].slice(-TRACE);
      s.dirty = true;
    };

    const show = (now: number) => {
      const s = st.current;
      if (s.dirty && now - written > WRITE_MS) {
        written = now;
        s.written = { count: s.count, midis: s.onsets.map((o) => o.midi) };
      }
      if (s.dirty && now - shown > SHOW_MS) {
        shown = now;
        s.dirty = s.written.count !== s.count;
        setView(snapshot(s, tracker));
      }
    };
    const id = window.setInterval(() => {
      const s = st.current;
      const now = performance.now();
      const dtSec = Math.min(0.25, Math.max(0, (now - s.lastTick) / 1000));
      const lastOnset = s.onsets[s.onsets.length - 1]?.at ?? -Infinity;
      const isPlaying = listeningRef.current && (now - lastOnset < PLAYING_MS || now - s.lastChordAt < PLAYING_MS);
      if (isPlaying) s.secs += dtSec;
      const sealedOnIdle = tracker.onTick(dtSec, now, isPlaying);
      if (sealedOnIdle) s.dirty = true;
      s.lastTick = now;

      // Clear expired visual micro-reward halo
      if (s.reward && now - s.reward.at > REWARD_DISPLAY_MS) {
        s.reward = null;
        s.dirty = true;
      }

      // Check variable-ratio phrase-landing Kokoro whisper when the player takes a breath
      if (listeningRef.current && ctx.state === "running") {
        const phraseReward = checkPhraseWhisper(rewardRef.current, now, s.board.active, s.key?.scale ?? null, s.whispersOn);
        if (phraseReward) {
          s.reward = phraseReward;
          fireMicroReward(phraseReward);
          s.dirty = true;
        }
      }

      if (ctx.state !== "running") {
        if (!suspended) {
          shots.stopAll();
          quietClock(s);
          setView(snapshot(s, tracker));
        }
        suspended = true;
        show(now); // the guitar has a context of its own and is still heard: only the click is waiting
        return;
      }
      suspended = false;
      const heard = s.heard;
      s.heard = false;
      const own = () => (now - lastOnset < FRESH_MS ? steadyGap(s.onsets.filter((o) => o.at > s.steadyFrom).map((o) => o.at)) : null);

      if (s.lock.on) {
        const spb = 60 / s.lock.bpm;
        if (s.nextTime < ctx.currentTime) s.nextTime = ctx.currentTime + 0.08;
        while (s.nextTime < ctx.currentTime + LOOKAHEAD_S) {
          const inBar = s.n % 4;
          const t = s.nextTime;
          if (inBar === 0 && !s.band && s.bandOn && s.vamp.length && s.lock.streak >= BAND_AFTER && s.lock.mood === "locked") s.band = true;
          const accent = inBar === 0;
          const clickRoom = 0.05 * categoryRoomScale("click", -3);
          shots.play(clickBuffer(accent), clickBus.node, t, s.band ? (accent ? 0.4 : 0.22) : accent ? 0.9 : 0.55, undefined, 0.04, clickRoom > 1e-4 ? { room: clickRoom } : undefined);
          if (s.band) {
            const bandScale = categoryRoomScale("band", -3);
            const chord = s.vamp[Math.floor(s.n / 4) % s.vamp.length];
            if (inBar === 0) {
              const mid = (chord.pad.length - 1) / 2;
              chord.pad.forEach((m, idx) => {
                const pan = chord.pad.length > 1 ? ((idx - mid) / Math.max(1, mid)) * 0.2 : 0;
                shots.play(keysBuffer(m), bandBus.node, t + idx * 0.016, 0.16, spb * 3.8, 0.28, bandScale > 1e-4 ? { pan, room: 0.28 * bandScale } : { pan });
              });
              playDrum(shots, "kick", bandBus.node, t, 0.36, 0.05, bandScale > 1e-4 ? { room: 0.05 * bandScale } : undefined);
            }
            if (inBar === 0 || inBar === 2) playBass(shots, inBar === 0 ? chord.bass : chord.fifth, bandBus.node, t, 0.62, spb * 1.8, 0.12, bandScale > 1e-4 ? { room: 0.06 * bandScale } : undefined);
            else {
              playDrum(shots, "rim", bandBus.node, t, 0.2, 0.05, bandScale > 1e-4 ? { pan: 0.12, room: 0.16 * bandScale } : { pan: 0.12 });
              playDrum(shots, "hatSoft", bandBus.node, t, 0.24, 0.05, bandScale > 1e-4 ? { pan: -0.18, room: 0.14 * bandScale } : { pan: -0.18 });
            }
          }
          s.beats.push({ n: s.n, perf: perfOf(t), heard: heardPerf(ctx, t) - PAINT_LEAD_S * 1000, ms: spb * 1000 });
          if (s.beats.length > 48) s.beats.shift();
          s.nextTime += spb;
          s.n++;
        }
        let sounding: Beat | undefined;
        for (let i = s.beats.length - 1; i >= 0 && !sounding; i--) if (s.beats[i].heard <= now) sounding = s.beats[i];
        const beat = sounding ? sounding.n % 4 : -1;
        if (sounding && (!s.beatSignal.active || sounding.n !== lastSounded)) {
          lastSounded = sounding.n;
          s.beatSignal = { index: beat, serial: s.beatSignal.serial + 1, active: true, beats: 4, counting: false };
          s.beat = beat;
          s.bar = sounding ? Math.floor(sounding.n / 4) % 4 : 0;
          s.dirty = true;
          shown = 0;
        }
        if (sounding && sounding.n >= s.readAt) {
          const to = sounding;
          const from = s.beats.find((b) => b.n === to.n - READ_BEATS);
          s.readAt = to.n + READ_BEATS;
          if (from) {
            const played = s.onsets.filter((o) => o.at - inputLag() >= from.perf - from.ms * 0.3 && o.at - inputLag() < to.perf);
            const grid = readGrid(played.map((o) => o.at - inputLag()), from.perf, from.ms, READ_BEATS);
            const scale = s.key?.scale;
            const inKey = scale && played.length ? played.filter((o) => scale.pcs.includes(mod(o.midi))).length / played.length : 1;
            const r = stepLock(s.lock, { notes: played.length, grid, inKey, beatMs: from.ms });
            if (grid && grid.onGrid >= 0.75) {
              if (s.division !== grid.division) s.timing = [];
              s.division = grid.division;
            }
            const displayGrid = grid?.division === s.division && played.length >= 4 ? grid : null;
            s.onGrid = displayGrid?.onGrid ?? null;
            s.alignment = displayGrid?.offset ?? null;
            s.spread = displayGrid?.spread ?? null;
            const pace = { bpm: s.lock.bpm, division: s.division };
            let newlyBeaten = false;
            if (r.lock.mood === "locked" && r.lock.on && faster(pace, s.best)) {
              s.best = pace;
              if (!s.beaten && s.record && faster(pace, s.record)) {
                s.beaten = true;
                newlyBeaten = true;
              }
            }
            // Feed this 2-bar reading into the active episode tracker
            tracker.onReading({
              bpm: s.lock.bpm,
              division: s.division,
              onGrid: s.onGrid,
              spreadMs: s.spread,
              alignmentMs: s.alignment,
              inKey,
              locked: r.lock.mood === "locked" && r.lock.on,
            });
            if (s.mode === "steady") {
              s.lock = {
                ...s.lock,
                mood: r.change === "off" ? "loose" : r.change === "rest" ? null : r.lock.mood,
                streak: r.lock.on ? r.lock.streak : 0,
                quiet: 0,
                loose: 0,
                alignment: r.lock.alignment,
                division: r.lock.division,
              };
              s.change = null;
            } else {
              s.lock = r.lock;
              s.change = r.change;
              if (!r.lock.on) s.steadyFrom = now;
            }
            // Variable-ratio pocket & record micro-rewards (key-aware shimmer + subtle whisper)
            const pocketReward = checkPocketReward(rewardRef.current, {
              now,
              bars: s.lock.on ? s.lock.streak * 2 : 0,
              locked: s.lock.on && s.lock.mood === "locked",
              beaten: newlyBeaten,
              scale: s.key?.scale ?? null,
              whispersEnabled: s.whispersOn,
            });
            if (pocketReward) {
              s.reward = pocketReward;
              fireMicroReward(pocketReward);
            }
            if (!s.lock.on || s.lock.mood === "loose") s.band = false;
            s.trace = [...s.trace, s.lock.on ? s.lock.bpm : 0].slice(-TRACE);
            s.dirty = true;
          }
        }
        if (heard && s.mode === "follows" && s.lock.on) {
          const gap = own();
          if (gap && !fitsClick(gap, 60000 / s.lock.bpm)) {
            s.misfit ??= now;
            if (now - s.misfit >= MOVE_MS) seat(s, gap, "moved");
          } else if (gap) s.misfit = null;
        }
      } else {
        if (s.beatSignal.active) {
          shots.stopAll();
          quietClock(s);
          s.dirty = true;
        }
        const gap = s.mode === "follows" && heard ? own() : null;
        if (gap) seat(s, gap, "on");
      }

      if (!s.lock.on && s.beatSignal.active) {
        shots.stopAll();
        quietClock(s);
      }

      show(now);
    }, TICK_MS);
    return () => {
      window.clearInterval(id);
      shots.stopAll();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the state as it is when the playing stops, not when it began
      quietClock(st.current);
      stopClick.current = () => undefined;
      clickBus.dispose(0.05);
      bandBus.dispose(0.05);
    };
  }, [active, tracker]);

  // Flush the active episode cleanly on unmount so nothing played is ever lost
  useEffect(
    () => () => {
      tracker.flush();
    },
    [tracker],
  );

  const nudge = useCallback(
    (by: number) => {
      ensureAudio();
      void Tone.start().catch(() => undefined);
      const s = st.current;
      const bpm = Math.max(CLICK_MIN, Math.min(CLICK_MAX, s.lock.bpm + by));
      if (s.mode === "off") {
        s.mode = "steady";
        s.lastOnMode = "steady";
      }
      s.lock = { ...s.lock, on: true, bpm, clean: 0, behind: 0, loose: 0, quiet: 0, rose: null, hold: by < 0 ? bpm : null, alignment: null, division: null };
      s.change = by > 0 ? "up" : "down";
      s.misfit = null;
      s.trace = [...s.trace, bpm].slice(-TRACE);
      setView(snapshot(s, tracker));
    },
    [tracker],
  );

  const setClickMode = useCallback(
    (mode: ClickMode) => {
      ensureAudio();
      void Tone.start().catch(() => undefined);
      const s = st.current;
      s.mode = mode;
      if (mode !== "off") s.lastOnMode = mode;
      if (mode === "steady") {
        s.lock = { ...s.lock, on: true };
      } else if (mode === "off") {
        s.lock = { ...s.lock, on: false, mood: null };
        stopClick.current();
        quietClock(s);
      } else {
        s.steadyFrom = performance.now();
      }
      s.change = null;
      writePrefs({ band: s.bandOn, whispers: s.whispersOn, mode: s.mode });
      setView(snapshot(s, tracker));
    },
    [tracker],
  );

  /** Direct metronome toggle: off <-> steady (or follows if currently running). */
  const toggleClick = useCallback(() => {
    const s = st.current;
    if (s.mode === "off") {
      setClickMode("steady");
    } else if (!s.lock.on) {
      setClickMode("steady");
    } else {
      setClickMode("off");
    }
  }, [setClickMode]);

  /** follows → steady → off → follows. */
  const cycleMode = useCallback(() => {
    const s = st.current;
    const next: ClickMode = s.mode === "follows" ? "steady" : s.mode === "steady" ? "off" : "follows";
    setClickMode(next);
  }, [setClickMode]);

  /** Tap tempo directly on the room: 2+ taps set steady BPM immediately. */
  const tapTempo = useCallback(() => {
    ensureAudio();
    void Tone.start().catch(() => undefined);
    const s = st.current;
    const now = performance.now();
    s.taps = [...s.taps.filter((t) => now - t < 2400), now].slice(-6);
    if (s.taps.length >= 2) {
      const gaps: number[] = [];
      for (let i = 1; i < s.taps.length; i++) gaps.push(s.taps[i] - s.taps[i - 1]);
      const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      const bpm = Math.max(CLICK_MIN, Math.min(CLICK_MAX, Math.round(60000 / avg)));
      s.mode = "steady";
      s.lastOnMode = "steady";
      s.lock = { ...s.lock, on: true, bpm, clean: 0, behind: 0, loose: 0, quiet: 0, rose: null, hold: bpm, alignment: null, division: null };
      s.change = "moved";
      s.trace = [...s.trace, bpm].slice(-TRACE);
      writePrefs({ band: s.bandOn, whispers: s.whispersOn, mode: s.mode });
      setView(snapshot(s, tracker));
    }
  }, [tracker]);

  const toggleBand = useCallback(() => {
    const s = st.current;
    s.bandOn = !s.bandOn;
    if (!s.bandOn) s.band = false;
    writePrefs({ band: s.bandOn, whispers: s.whispersOn, mode: s.mode });
    setView(snapshot(s, tracker));
  }, [tracker]);

  const toggleWhispers = useCallback(() => {
    const s = st.current;
    s.whispersOn = !s.whispersOn;
    if (s.whispersOn) {
      ensureAudio();
      void Tone.start().then(() => warmWhispers()).catch(() => undefined);
    }
    writePrefs({ band: s.bandOn, whispers: s.whispersOn, mode: s.mode });
    setView(snapshot(s, tracker));
  }, [tracker]);

  const pinWindow = useCallback(
    (fret: number | null) => {
      const s = st.current;
      s.board = pinLiveWindow(s.board, fret, s.key?.scale ?? null);
      setView(snapshot(s, tracker));
    },
    [tracker],
  );

  const flushSession = useCallback(() => {
    const sealed = tracker.flush();
    if (sealed) setView(snapshot(st.current, tracker));
    return sealed;
  }, [tracker]);

  const liveView =
    active && st.current.beatSignal.active
      ? view
      : { ...view, on: false, beat: -1, band: false, mood: null, beatSignal: { ...view.beatSignal, index: -1, active: false } };

  return {
    view: liveView,
    nudge,
    cycleMode,
    setClickMode,
    toggleClick,
    tapTempo,
    toggleBand,
    toggleWhispers,
    pinWindow,
    flushSession,
  };
}
