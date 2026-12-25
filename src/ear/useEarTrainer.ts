import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getStoredItem, setStoredItem } from "../storage";
import {
  buildEvents,
  buildIntervalContrastEvents,
  buildIntervalEvents,
  EarEngine,
  type Instrument,
  type NoteEvent,
  type Phrase,
} from "./engine";
import {
  generateInterval,
  INTERVAL_DEFS,
  INTERVAL_STAGES,
  intervalMasteryKey,
  intervalVocab,
  readyToAdvanceIntervals,
  type IntervalDir,
  type IntervalId,
  type PlayedDir,
} from "./intervals";
import { songsFor, type MySong } from "./library";
import {
  cadence,
  FAMOUS,
  famousChoices,
  famousPool,
  generateProgression,
  makeRng,
  readyToAdvance,
  tonicId,
  TRACKS,
  updateMastery,
  vocabulary,
  type Famous,
  type Mastery,
  type TrackId,
} from "./theory";

export type EarMode = "intervals" | "chords" | "names";
export type ProgressTrack = TrackId | "intervals";

export interface TrackProgress {
  stage: number;
  mastery: Record<string, Mastery>;
  /** "actual>guess" -> count */
  confusion: Record<string, number>;
  /** per-round accuracy at the current stage */
  recent: number[];
}

export interface Settings {
  instrument: Instrument;
  /** seconds per chord (intervals scale proportionally) */
  pace: number;
  length: number;
  randomKey: boolean;
  fixedKey: number;
  intervalDir: IntervalDir;
}

interface Stats {
  rounds: number;
  streak: number;
  best: number;
  names: { right: number; total: number };
}

interface Saved {
  track: TrackId;
  mode: EarMode;
  settings: Settings;
  progress: Record<ProgressTrack, TrackProgress>;
  stats: Stats;
}

export interface IntervalQuestion {
  kind: "intervals";
  serial: number;
  interval: IntervalId;
  dir: PlayedDir;
  rootMidi: number;
  targetMidi: number;
  picked: IntervalId | null;
}

export interface ChordQuestion {
  kind: "chords";
  serial: number;
  ids: string[];
  keyPc: number;
  answers: (string | null)[];
  /** slots given for free (not scored) */
  given: boolean[];
  revealed: boolean;
}

export interface NameQuestion {
  kind: "names";
  serial: number;
  answer: Famous;
  choices: Famous[];
  keyPc: number;
  picked: string | null;
}

export type Question = IntervalQuestion | ChordQuestion | NameQuestion;

const STORE = "guitar-ear-v1";
const emptyProgress = (): TrackProgress => ({ stage: 0, mastery: {}, confusion: {}, recent: [] });
const DEFAULTS: Saved = {
  track: "pop",
  mode: "intervals",
  settings: { instrument: "piano", pace: 1.3, length: 4, randomKey: true, fixedKey: 0, intervalDir: "both" },
  progress: { intervals: emptyProgress(), pop: emptyProgress(), jazz: emptyProgress() },
  stats: { rounds: 0, streak: 0, best: 0, names: { right: 0, total: 0 } },
};

function load(): Saved {
  try {
    const raw = getStoredItem(STORE);
    if (!raw) return DEFAULTS;
    const s = JSON.parse(raw) as Partial<Saved>;
    const mode: EarMode = s.mode === "intervals" || s.mode === "chords" || s.mode === "names" ? s.mode : DEFAULTS.mode;
    const track: TrackId = s.track === "jazz" ? "jazz" : "pop";
    return {
      ...DEFAULTS,
      ...s,
      mode,
      track,
      settings: { ...DEFAULTS.settings, ...s.settings },
      progress: {
        intervals: { ...emptyProgress(), ...s.progress?.intervals },
        pop: { ...emptyProgress(), ...s.progress?.pop },
        jazz: { ...emptyProgress(), ...s.progress?.jazz },
      },
      stats: { ...DEFAULTS.stats, ...s.stats },
    };
  } catch {
    return DEFAULTS;
  }
}

/** Where each ear track stands, read from storage (the keystone on Home). */
export function earSummary(): {
  tracks: { id: ProgressTrack; label: string; stage: number; stages: number }[];
  rounds: number;
  fill: number;
} {
  const saved = load();
  const tracks: { id: ProgressTrack; label: string; stage: number; stages: number }[] = [
    {
      id: "intervals",
      label: "Intervals",
      stage: saved.progress.intervals?.stage ?? 0,
      stages: INTERVAL_STAGES.length,
    },
    ...(Object.keys(TRACKS) as TrackId[]).map((id) => ({
      id,
      label: TRACKS[id].label,
      stage: saved.progress[id]?.stage ?? 0,
      stages: TRACKS[id].stages.length,
    })),
  ];
  const fill = saved.stats.rounds > 0 ? Math.max(...tracks.map((t) => (t.stage + 1) / t.stages)) : 0;
  return { tracks, rounds: saved.stats.rounds, fill };
}

let serial = 0;

function pickWeighted<T>(items: T[], weights: number[], rng: () => number): T {
  let r = rng() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) if ((r -= weights[i]) <= 0) return items[i];
  return items[items.length - 1];
}

/** Early stages give you the first chord (always home) so you can find your footing. */
const anchored = (stage: number) => stage < 2;

function clampRootForInterval(rootMidi: number, st: number, dir: PlayedDir): number {
  const lo = dir === "down" ? 48 + st : 48;
  const hi = dir === "down" ? 76 : 76 - st;
  return Math.max(lo, Math.min(hi, rootMidi));
}

export function useEarTrainer() {
  const [saved, setSaved] = useState<Saved>(load);
  const { track, mode, settings, progress, stats } = saved;
  const prog = progress[track];
  const intervalProgress = progress.intervals;
  const vocab = useMemo(() => vocabulary(track, prog.stage), [track, prog.stage]);
  const ivVocab = useMemo(() => intervalVocab(intervalProgress.stage), [intervalProgress.stage]);

  // Opening the room is not an answer: what was only read (or is still the default) is not written back,
  // or every visit would count as a change to exchange with the other devices.
  const stored = useRef(saved);
  useEffect(() => {
    if (stored.current === saved) return;
    stored.current = saved;
    try {
      setStoredItem(STORE, JSON.stringify(saved));
    } catch {
      // progress is a convenience
    }
  }, [saved]);

  const rngRef = useRef(makeRng(Date.now() % 2147483647));
  const engine = useRef<EarEngine | null>(null);
  if (!engine.current) engine.current = new EarEngine();
  engine.current.instrument = settings.instrument;
  useEffect(() => () => engine.current?.dispose(), []);

  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [unlocked, setUnlocked] = useState<{ kind: "intervals" | "chords"; stage: number } | null>(null);
  const prevRootRef = useRef<number | undefined>(undefined);

  const nextKey = useCallback(
    () => (settings.randomKey ? Math.floor(rngRef.current() * 12) : settings.fixedKey),
    [settings.randomKey, settings.fixedKey],
  );

  const makeQuestion = useCallback(
    (
      m: EarMode = mode,
      t: TrackId = track,
      p: TrackProgress = progress[t],
      ivProg: TrackProgress = progress.intervals,
      dirMode: IntervalDir = settings.intervalDir,
    ): Question => {
      const rng = rngRef.current;
      if (m === "intervals") {
        const gen = generateInterval({
          stage: ivProg.stage,
          dirMode,
          mastery: ivProg.mastery,
          prevRootMidi: prevRootRef.current,
          rng,
        });
        prevRootRef.current = gen.rootMidi;
        return { kind: "intervals", serial: ++serial, ...gen, picked: null };
      }
      if (m === "names") {
        let pool = famousPool(t, p.stage);
        if (pool.length < 4) {
          const extra = FAMOUS.filter((f) => f.track === t && !pool.includes(f)).sort((a, b) => a.stage - b.stage);
          pool = [...pool, ...extra.slice(0, 4 - pool.length)];
        }
        const playable = famousPool(t, p.stage);
        const from = playable.length ? playable : pool;
        // progressions behind songs you actually listen to come up three times as often
        const answer = pickWeighted(from, from.map((f) => (songsFor(f.id).length ? 3 : 1)), rng);
        return { kind: "names", serial: ++serial, answer, choices: famousChoices(answer, pool, Math.min(4, pool.length), rng), keyPc: nextKey(), picked: null };
      }
      const v = vocabulary(t, p.stage);
      const anchor = anchored(p.stage);
      const ids = generateProgression({ track: t, vocab: v, length: settings.length, mastery: p.mastery, anchorStart: anchor, rng });
      const given = ids.map((_, i) => anchor && i === 0);
      return { kind: "chords", serial: ++serial, ids, keyPc: nextKey(), answers: ids.map((id, i) => (given[i] ? id : null)), given, revealed: false };
    },
    [mode, track, progress, settings.length, settings.intervalDir, nextKey],
  );

  const [q, setQ] = useState<Question>(() => makeQuestion());

  /* ---------- audio ---------- */

  const intervalStepSec = Math.max(0.38, Math.min(1.05, settings.pace * 0.48));

  const playId = useRef(0); // only the playback started last may say that it has ended
  const run = useCallback(
    async (phrases: Phrase[], keyPc: number, pace = settings.pace) => {
      const id = ++playId.current;
      setPlaying(true);
      try { await engine.current!.play(buildEvents(phrases, keyPc, pace), setCursor); }
      finally { if (playId.current === id) setPlaying(false); }
    },
    [settings.pace],
  );

  const runNotes = useCallback(async (events: NoteEvent[]) => {
    const id = ++playId.current;
    setPlaying(true);
    try { await engine.current!.playNotes(events, setCursor); }
    finally { if (playId.current === id) setPlaying(false); }
  }, []);

  const stop = useCallback(() => {
    playId.current++;
    engine.current?.stop();
    setPlaying(false);
    setCursor(null);
  }, []);

  const homeCadence = useCallback(
    (): Phrase => ({
      ids: cadence(track, q.kind === "names" ? q.answer.mode : "major"),
      slotBase: -1,
      len: 0.5,
      gap: 0.7,
    }),
    [track, q],
  );

  const questionIds = useMemo(() => (q.kind === "chords" ? q.ids : q.kind === "names" ? q.answer.numerals : []), [q]);

  const play = useCallback(
    (withCadence = true) => {
      if (q.kind === "intervals") {
        void runNotes(buildIntervalEvents(q.rootMidi, q.targetMidi, q.dir, intervalStepSec));
        return;
      }
      const phrases: Phrase[] = withCadence ? [homeCadence()] : [];
      // named progressions are loops: hear it twice
      if (q.kind === "names") phrases.push({ ids: questionIds, slotBase: 0, gap: 0.5 });
      phrases.push({ ids: questionIds, slotBase: 0 });
      void run(phrases, q.keyPc);
    },
    [homeCadence, questionIds, q, run, runNotes, intervalStepSec],
  );

  /** Hear the active interval stacked simultaneously as a harmonic dyad (helpful clue!). */
  const playIntervalHarmonic = useCallback(() => {
    if (q.kind !== "intervals") return;
    void runNotes(buildIntervalEvents(q.rootMidi, q.targetMidi, "harmonic", intervalStepSec));
  }, [q, runNotes, intervalStepSec]);

  /** Audition any interval from the current root note (or C4 outside interval mode). */
  const auditionInterval = useCallback(
    (id: IntervalId, dir?: PlayedDir) => {
      const d: PlayedDir = dir ?? (q.kind === "intervals" ? q.dir : "up");
      const st = INTERVAL_DEFS[id].semitones;
      const base = q.kind === "intervals" ? q.rootMidi : d === "down" ? 67 : 60;
      const root = clampRootForInterval(base, st, d);
      const target = d === "down" ? root - st : root + st;
      void runNotes(buildIntervalEvents(root, target, d, intervalStepSec));
    },
    [q, runNotes, intervalStepSec],
  );

  /** Contrast two intervals back-to-back from the same root note. */
  const contrastIntervals = useCallback(
    (actual: IntervalId, guess: IntervalId, dir?: PlayedDir) => {
      const d: PlayedDir = dir ?? (q.kind === "intervals" ? q.dir : "up");
      const maxSt = Math.max(INTERVAL_DEFS[actual].semitones, INTERVAL_DEFS[guess].semitones);
      const base = q.kind === "intervals" ? q.rootMidi : d === "down" ? 67 : 60;
      const root = clampRootForInterval(base, maxSt, d);
      const tA = d === "down" ? root - INTERVAL_DEFS[actual].semitones : root + INTERVAL_DEFS[actual].semitones;
      const tB = d === "down" ? root - INTERVAL_DEFS[guess].semitones : root + INTERVAL_DEFS[guess].semitones;
      void runNotes(buildIntervalContrastEvents(root, tA, tB, d, intervalStepSec * 0.92));
    },
    [q, runNotes, intervalStepSec],
  );

  const playBass = useCallback(() => {
    if (q.kind === "intervals") {
      playIntervalHarmonic();
      return;
    }
    void run([{ ids: [tonicId(track)], slotBase: -1, bassOnly: true, gap: 0.5 }, { ids: questionIds, slotBase: 0, bassOnly: true }], q.keyPc);
  }, [run, track, questionIds, q, playIntervalHarmonic]);

  const playHome = useCallback(() => {
    if (q.kind === "intervals") {
      void runNotes([{ at: 0, dur: 1.1, midis: [q.rootMidi], slot: 0, vel: 0.85 }]);
      return;
    }
    void run([{ ids: [tonicId(track)], slotBase: -1, len: 1.5 }], q.keyPc);
  }, [run, runNotes, track, q]);

  /** Hear a chord against home: I → X → I. The fastest way to learn a chord's "flavour". */
  const audition = useCallback(
    (id: string, keyPc = q.kind === "intervals" ? 0 : q.keyPc) => {
      const home = tonicId(track);
      void run([{ ids: id === home ? [home] : [home, id, home], slotBase: -1 }], keyPc);
    },
    [run, track, q],
  );

  /** Alternate two easily-confused chords, each framed by home. */
  const contrast = useCallback(
    (a: string, b: string) => {
      const home = tonicId(track);
      const keyPc = q.kind === "intervals" ? 0 : q.keyPc;
      void run([{ ids: [home, a, home], slotBase: -1, gap: 0.6 }, { ids: [home, b, home], slotBase: -1 }], keyPc);
    },
    [run, track, q],
  );

  const playAnswer = useCallback(() => {
    if (q.kind !== "chords") return;
    const ids = q.answers.map((a, i) => a ?? q.ids[i]);
    void run([{ ids, slotBase: 0 }], q.keyPc);
  }, [q, run]);

  /** One of your songs' progressions, in the key it's usually played in. */
  const playSong = useCallback(
    (song: MySong) => {
      const f = FAMOUS.find((x) => x.id === song.progression);
      if (!f) return;
      void run([{ ids: cadence(f.track, f.mode), slotBase: -1, len: 0.5, gap: 0.7 }, { ids: f.numerals, slotBase: -1 }], song.keyPc);
    },
    [run],
  );

  const playCorrect = useCallback(() => {
    if (q.kind === "intervals") {
      play(false);
      return;
    }
    void run([{ ids: questionIds, slotBase: 0 }], q.keyPc);
  }, [questionIds, q, run, play]);

  /* ---------- answering ---------- */

  // A question is answered once, and always on top of the progress as it stands now: a second click
  // or key can come before the screen has caught up.
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const answered = useRef(0);

  const activeSlot = q.kind === "chords" && !q.revealed ? q.answers.findIndex((a) => a === null) : -1;

  const pickInterval = useCallback(
    (id: IntervalId) => {
      if (q.kind !== "intervals") return;
      if (q.picked !== null) {
        auditionInterval(id, q.dir);
        return;
      }
      if (answered.current === q.serial) return;
      answered.current = q.serial;
      const ok = id === q.interval;
      const held = savedRef.current.progress.intervals;
      let p = {
        ...held,
        mastery: { ...held.mastery },
        confusion: { ...held.confusion },
      };
      const mKey = intervalMasteryKey(q.interval, q.dir);
      p.mastery[mKey] = updateMastery(p.mastery[mKey], ok);
      if (!ok) {
        const cKey = `${q.interval}:${q.dir}>${id}:${q.dir}`;
        p.confusion[cKey] = (p.confusion[cKey] ?? 0) + 1;
      }
      p.recent = [...p.recent, ok ? 1 : 0].slice(-20);
      if (readyToAdvanceIntervals(p.recent, ivVocab, p.mastery) && p.stage < INTERVAL_STAGES.length - 1) {
        p = { ...p, stage: p.stage + 1, recent: [] };
        setUnlocked({ kind: "intervals", stage: p.stage });
      }
      setSaved((s) => {
        const streak = ok ? s.stats.streak + 1 : 0;
        return {
          ...s,
          progress: { ...s.progress, intervals: p },
          stats: { ...s.stats, rounds: s.stats.rounds + 1, streak, best: Math.max(s.stats.best, streak) },
        };
      });
      setQ({ ...q, picked: id });
    },
    [q, ivVocab, auditionInterval],
  );

  const choose = useCallback(
    (id: string) => {
      if (q.kind !== "chords") return;
      if (q.revealed) return audition(id);
      const i = q.answers.findIndex((a) => a === null);
      if (i < 0) return;
      const answers = [...q.answers];
      answers[i] = id;
      setQ({ ...q, answers });
    },
    [q, audition],
  );

  const setSlot = useCallback(
    (i: number) => {
      if (q.kind !== "chords" || q.revealed || q.given[i]) return;
      const answers = [...q.answers];
      answers[i] = null;
      setQ({ ...q, answers });
    },
    [q],
  );

  const undo = useCallback(() => {
    if (q.kind !== "chords" || q.revealed) return;
    for (let i = q.answers.length - 1; i >= 0; i--) {
      if (q.answers[i] !== null && !q.given[i]) return setSlot(i);
    }
  }, [q, setSlot]);

  const check = useCallback(() => {
    if (q.kind !== "chords" || q.revealed || q.answers.some((a) => a === null)) return;
    if (answered.current === q.serial) return;
    answered.current = q.serial;
    const held = savedRef.current.progress[track];
    let p = { ...held, mastery: { ...held.mastery }, confusion: { ...held.confusion } };
    let right = 0;
    let scored = 0;
    q.ids.forEach((actual, i) => {
      if (q.given[i]) return;
      const guess = q.answers[i]!;
      const ok = guess === actual;
      scored++;
      if (ok) right++;
      else p.confusion[`${actual}>${guess}`] = (p.confusion[`${actual}>${guess}`] ?? 0) + 1;
      p.mastery[actual] = updateMastery(p.mastery[actual], ok);
    });
    const acc = scored ? right / scored : 1;
    p.recent = [...p.recent, acc].slice(-20);
    const perfect = acc === 1;
    if (readyToAdvance(p.recent, vocab, p.mastery) && p.stage < TRACKS[track].stages.length - 1) {
      p = { ...p, stage: p.stage + 1, recent: [] };
      setUnlocked({ kind: "chords", stage: p.stage });
    }
    setSaved((s) => {
      const streak = perfect ? s.stats.streak + 1 : 0;
      return {
        ...s,
        progress: { ...s.progress, [track]: p },
        stats: { ...s.stats, rounds: s.stats.rounds + 1, streak, best: Math.max(s.stats.best, streak) },
      };
    });
    setQ({ ...q, revealed: true });
  }, [q, vocab, track]);

  const pickName = useCallback(
    (id: string) => {
      if (q.kind !== "names" || q.picked || answered.current === q.serial) return;
      answered.current = q.serial;
      const ok = id === q.answer.id;
      setQ({ ...q, picked: id });
      setSaved((s) => {
        const streak = ok ? s.stats.streak + 1 : 0;
        return {
          ...s,
          stats: {
            ...s.stats,
            rounds: s.stats.rounds + 1,
            streak,
            best: Math.max(s.stats.best, streak),
            names: { right: s.stats.names.right + (ok ? 1 : 0), total: s.stats.names.total + 1 },
          },
        };
      });
    },
    [q],
  );

  const next = useCallback(() => {
    stop();
    setQ(makeQuestion());
  }, [makeQuestion, stop]);

  // A fresh question plays itself — fewer clicks, more listening.
  const playRef = useRef(play);
  playRef.current = play;
  const lastSerial = useRef<number | null>(null);
  useEffect(() => {
    if (lastSerial.current !== null && lastSerial.current !== q.serial) playRef.current(true);
    lastSerial.current = q.serial;
  }, [q.serial]);

  /* ---------- settings ---------- */

  const setTrack = useCallback(
    (t: TrackId) => {
      stop();
      setSaved((s) => ({ ...s, track: t }));
      setQ(makeQuestion(mode, t, progress[t], progress.intervals, settings.intervalDir));
    },
    [stop, makeQuestion, mode, progress, settings.intervalDir],
  );

  const setMode = useCallback(
    (m: EarMode) => {
      stop();
      setSaved((s) => ({ ...s, mode: m }));
      setQ(makeQuestion(m, track, progress[track], progress.intervals, settings.intervalDir));
    },
    [stop, makeQuestion, track, progress, settings.intervalDir],
  );

  const setStage = useCallback(
    (stage: number) => {
      stop();
      const held = savedRef.current.progress; // with the answer just given, which the screen may not show yet
      if (mode === "intervals") {
        const p = { ...held.intervals, stage, recent: [] };
        setSaved((s) => ({ ...s, progress: { ...s.progress, intervals: p } }));
        setQ(makeQuestion("intervals", track, held[track], p, settings.intervalDir));
        return;
      }
      const p = { ...held[track], stage, recent: [] };
      setSaved((s) => ({ ...s, progress: { ...s.progress, [track]: p } }));
      setQ(makeQuestion(mode, track, p, held.intervals, settings.intervalDir));
    },
    [stop, track, makeQuestion, mode, settings.intervalDir],
  );

  const setIntervalDir = useCallback(
    (dir: IntervalDir) => {
      stop();
      setSaved((s) => ({ ...s, settings: { ...s.settings, intervalDir: dir } }));
      if (mode === "intervals") {
        setQ(makeQuestion("intervals", track, progress[track], progress.intervals, dir));
      }
    },
    [stop, makeQuestion, mode, track, progress],
  );

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSaved((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
  }, []);

  const reset = useCallback(() => {
    stop();
    // "For this mode": the rounds and the best streak belong to all of them and stay.
    if (mode === "names") {
      setSaved((s) => ({ ...s, stats: { ...s.stats, streak: 0, names: { right: 0, total: 0 } } }));
      setQ(makeQuestion());
      return;
    }
    const target: ProgressTrack = mode === "intervals" ? "intervals" : track;
    const fresh = emptyProgress();
    setSaved((s) => ({ ...s, progress: { ...s.progress, [target]: fresh }, stats: { ...s.stats, streak: 0 } }));
    setQ(
      makeQuestion(
        mode,
        track,
        target === track ? fresh : progress[track],
        target === "intervals" ? fresh : progress.intervals,
        settings.intervalDir,
      ),
    );
  }, [stop, track, makeQuestion, mode, progress, settings.intervalDir]);

  return {
    track, mode, settings, progress: prog, intervalProgress, stats, vocab, ivVocab, q, cursor, playing, activeSlot,
    unlocked, dismissUnlock: () => setUnlocked(null),
    play, playBass, playHome, playSong, audition, contrast, playAnswer, playCorrect, stop,
    playIntervalHarmonic, auditionInterval, contrastIntervals, pickInterval, setIntervalDir,
    choose, setSlot, undo, check, pickName, next,
    setTrack, setMode, setStage, updateSettings, reset,
  };
}

export type EarTrainer = ReturnType<typeof useEarTrainer>;
