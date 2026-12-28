import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ensureAudio } from "../audio/context";
import { inputLag, PAINT_LEAD_S } from "../audio/latency";
import type { InputApi } from "../listen/useInput";
import type { BeatSignal } from "../song/pulse";
import { BLUE_HOUR_ENTRY } from "../tunes/demos";
import {
  loadCurrentTuneId,
  loadLibraryAsync,
  newTuneId,
  parseTuneEntry,
  sameTuneContent,
  saveLibrary,
  type TuneEntry,
  withLibraryOperation,
} from "../tunes/library";
import { loadTuneFile, parseMusicXml, type LeadSheet, type MusicXmlPart } from "../tunes/musicxml";
import { buildTimeline, type Timeline } from "../tunes/order";
import { STARTER_ENTRY } from "../tunes/starter";
import { usePlayback, type PlaybackMix } from "../tunes/usePlayback";
import { BackingAudioPlayer, decodeBackingAudioFile, type LoadedBackingAudio } from "./backingAudio";
import {
  loadSingHistory,
  loadSingPrefs,
  recordSingAttempt,
  saveSingPrefs,
  type SingPrefs,
  type SingSongSetup,
  type SingSongRecord,
} from "./history";
import {
  buildChordMarks,
  buildSectionMarks,
  buildSingTimeline,
  buildVocalPhrases,
  findVocalPartId,
  vocalOctaveShift,
  type VocalPhrase,
  type VocalSectionMark,
} from "./phrases";
import { verdictFromPhraseScore, type PitchHighwayData, type VerdictBanner } from "./PitchHighway";
import {
  VocalScorer,
  type NoteProgress,
  type PhraseScore,
  type SingSummary,
} from "./scoring";
import {
  detectVocalPitch,
  pitchAgeMs,
  VocalPitchTracker,
  type TracePoint,
  type VocalSample,
} from "./vocalPitch";

export interface SingHudSnapshot {
  score: number;
  streak: number;
  multiplier: number;
  accuracyPct: number;
  currentPhraseIndex: number;
  phraseResults: Record<number, PhraseScore>;
  beforeVocals: boolean; // the first line's bar has not come yet
}

const EMPTY_HUD: SingHudSnapshot = { score: 0, streak: 0, multiplier: 1, accuracyPct: 0, currentPhraseIndex: 0, phraseResults: {}, beforeVocals: true };

const MAX_TRACE_POINTS = 700;
const HUD_MS = 65;
const MAX_PASSES = 24;
const MAX_FRAME_S = 0.1; // frames come every 25 ms or so

/** A stretch being sung round and round, in beats. */
export interface SingLoop {
  from: number;
  to: number;
  label: string;
  phrase: number | null;
}

export type SingResult = SingSummary & {
  isNewBest: boolean;
  whole: boolean; // sung from the first line to the last, so it counts as a take of the song
  fromBar: number;
  phrases: Record<number, PhraseScore>;
};

export interface SingApi {
  loading: boolean;
  error: string | null;
  tunes: TuneEntry[];
  selectedTuneId: string;
  selectTune(id: string): void;
  importScoreFile(file: File): Promise<void>;
  parts: MusicXmlPart[];
  partId: string;
  selectPart(id: string): void;
  sheet: LeadSheet;
  timeline: Timeline;
  phrases: VocalPhrase[];
  sections: VocalSectionMark[];
  /** Playhead & transport */
  playing: boolean;
  beat: BeatSignal;
  /** Beats left of the count-in, 0 when the music is running */
  counting: number;
  /** The beat being heard, or where the song waits while stopped or counted in */
  beatNow(): number;
  bpm: number;
  baseBpm: number;
  setBpm(bpm: number | null): void;
  transpose: number;
  setTranspose(semitones: number): void;
  startFromBeat: number;
  /** An intro worth skipping lies between here and the first line */
  inIntro: boolean;
  loopRange: SingLoop | null;
  /** Accuracy of each finished pass of the current loop, oldest first */
  passes: number[];
  setLoopPhrase(phraseIndex: number | null): void;
  setLoopSection(sectionIndex: number): void;
  clearLoop(): void;
  play(fromBeat?: number): void;
  stop(): void;
  restart(): void;
  jumpToVocals(): void;
  seekBeat(beat: number): void;
  /** Preferences & mix */
  prefs: SingPrefs;
  setPref<K extends Exclude<keyof SingPrefs, "songs">>(key: K, value: SingPrefs[K]): void;
  /** Optional external backing audio track */
  backingAudio: LoadedBackingAudio | null;
  backingOffsetMs: number;
  backingVolume: number;
  loadBackingAudio(file: File): Promise<void>;
  clearBackingAudio(): void;
  setBackingOffsetMs(ms: number): void;
  setBackingVolume(vol: number): void;
  /** Live HUD & Canvas refs */
  hud: SingHudSnapshot;
  highwayData: PitchHighwayData;
  /** Summary & history */
  summary: SingResult | null;
  dismissSummary(): void;
  history: Record<string, SingSongRecord>;
}

function slotIndexAtBeat(tl: Timeline, beat: number): number {
  for (let i = tl.slots.length - 1; i >= 0; i--) {
    if (tl.slots[i].start <= beat + 1e-6) return i;
  }
  return 0;
}

/** The slot sounding just before `beat`: where a stretch that ends there ends. */
function endSlotIndexAtBeat(tl: Timeline, beat: number): number {
  for (let i = 0; i < tl.slots.length; i++) {
    if (tl.slots[i].start + tl.slots[i].beats >= beat - 1e-6) return i;
  }
  return Math.max(0, tl.slots.length - 1);
}

/** The line on screen at `beat`: it changes half a beat after a line ends, so the next can be read ahead. */
export function phraseIndexAt(phrases: readonly VocalPhrase[], beat: number): number {
  const i = phrases.findIndex((p) => beat <= p.endBeat + 0.5);
  return i < 0 ? Math.max(0, phrases.length - 1) : i;
}

/** The whole bars a line sits in, whatever the meter. */
export function phraseBars(tl: Timeline, phrase: VocalPhrase): { from: number; to: number } {
  const first = tl.slots[slotIndexAtBeat(tl, phrase.startBeat)];
  const last = tl.slots[endSlotIndexAtBeat(tl, phrase.endBeat)];
  return first && last ? { from: first.start, to: last.start + last.beats } : { from: phrase.startBeat, to: phrase.endBeat };
}

export function useSing(input: InputApi, initialTuneId?: string | null): SingApi {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tunes, setTunes] = useState<TuneEntry[]>([]);
  const [selectedTuneId, setSelectedTuneId] = useState<string>(initialTuneId ?? "");
  const [prefs, setPrefs] = useState<SingPrefs>(() => loadSingPrefs());
  const [history, setHistory] = useState<Record<string, SingSongRecord>>(() => loadSingHistory());
  const [idleBeat, setIdleBeat] = useState(0);
  const [loopRange, setLoopRange] = useState<SingLoop | null>(null);
  const [passes, setPasses] = useState<number[]>([]);
  const [hud, setHud] = useState<SingHudSnapshot>(EMPTY_HUD);
  const [summary, setSummary] = useState<SingResult | null>(null);

  // Optional external backing audio
  const [backingAudio, setBackingAudio] = useState<LoadedBackingAudio | null>(null);
  const [backingVolume, setBackingVolumeState] = useState(0.85);
  const [backingPlayer] = useState(() => new BackingAudioPlayer());
  const trackLoadRef = useRef(0);

  // Load library on mount (fall back to bundled demos if library is empty)
  useEffect(() => {
    let alive = true;
    void loadLibraryAsync().catch(() => [] as TuneEntry[]).then((loaded) => {
      if (!alive) return;
      const list = loaded.length ? loaded : [BLUE_HOUR_ENTRY, STARTER_ENTRY];
      setTunes(list);
      setSelectedTuneId((prev) => {
        if (prev && list.some((t) => t.id === prev)) return prev;
        const preferred = initialTuneId && list.some((t) => t.id === initialTuneId) ? initialTuneId : null;
        if (preferred) return preferred;
        // Prefer a tune that has a vocal part/lyrics, else current tune, else first tune
        const withVocal = list.find((entry) => {
          try {
            const parsed = parseTuneEntry(entry);
            return Boolean(findVocalPartId(entry.xml, parsed.source?.parts ?? []));
          } catch {
            return false;
          }
        });
        const cur = loadCurrentTuneId();
        if (withVocal) return withVocal.id;
        if (cur && list.some((t) => t.id === cur)) return cur;
        return list[0].id;
      });
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [initialTuneId]);

  // Update persisted prefs helper
  const updatePrefs = useCallback((patch: (prev: SingPrefs) => Partial<SingPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch(prev) };
      saveSingPrefs(next);
      return next;
    });
  }, []);

  const activeEntry = useMemo<TuneEntry>(() => {
    return tunes.find((t) => t.id === selectedTuneId) ?? tunes[0] ?? BLUE_HOUR_ENTRY;
  }, [tunes, selectedTuneId]);

  // Inspect available parts and auto-select vocal part unless user explicitly picked another
  const defaultSheet = useMemo(() => {
    try {
      return parseTuneEntry(activeEntry);
    } catch {
      return parseTuneEntry(BLUE_HOUR_ENTRY);
    }
  }, [activeEntry]);

  const parts = useMemo(() => defaultSheet.source?.parts ?? [], [defaultSheet]);

  const autoVocalPartId = useMemo(
    () => findVocalPartId(activeEntry.xml, parts) ?? defaultSheet.source?.partId ?? parts[0]?.id ?? "",
    [activeEntry.xml, parts, defaultSheet.source?.partId],
  );

  // Each song comes back the way it was last sung.
  const setup = prefs.songs[activeEntry.id];
  const updateSetup = useCallback(
    (patch: SingSongSetup) => updatePrefs((prev) => ({ songs: { ...prev.songs, [activeEntry.id]: { ...prev.songs[activeEntry.id], ...patch } } })),
    [activeEntry.id, updatePrefs],
  );
  const partId = setup?.partId && parts.some((p) => p.id === setup.partId) ? setup.partId : autoVocalPartId;
  const transpose = setup?.transpose ?? 0;
  const backingOffsetMs = setup?.offsetMs ?? 0;

  const sheet = useMemo<LeadSheet>(() => {
    if (!partId || partId === defaultSheet.source?.partId) return defaultSheet;
    try {
      return {
        ...parseMusicXml(activeEntry.xml, activeEntry.name, { partId }),
        id: activeEntry.id,
      };
    } catch {
      return defaultSheet;
    }
  }, [activeEntry, partId, defaultSheet]);

  const rawTimeline = useMemo(() => buildTimeline(sheet), [sheet]);
  const octave = useMemo(() => vocalOctaveShift(activeEntry.xml, partId, parts), [activeEntry.xml, partId, parts]);
  const timeline = useMemo(() => buildSingTimeline(sheet, rawTimeline, transpose, octave), [sheet, rawTimeline, transpose, octave]);
  const phrases = useMemo(() => buildVocalPhrases(sheet, timeline), [sheet, timeline]);
  const chords = useMemo(() => buildChordMarks(sheet, timeline, transpose), [sheet, timeline, transpose]);
  const sections = useMemo(() => buildSectionMarks(sheet, timeline), [sheet, timeline]);

  const baseBpm = sheet.tempo ?? 96;
  const bpm = setup?.bpm ?? baseBpm;
  const firstVocalBeat = phrases.length ? phraseBars(timeline, phrases[0]).from : 0;

  // High-frequency mutable refs for 60fps canvas without React re-renders
  const trackerRef = useRef<VocalPitchTracker>(new VocalPitchTracker());
  const [firstScorer] = useState(() => new VocalScorer(timeline.targets, phrases, prefs.tolerance, prefs.octaveFree));
  const scorerRef = useRef<VocalScorer>(firstScorer);
  const liveSampleRef = useRef<VocalSample | null>(null);
  const traceRef = useRef<TracePoint[]>([]);
  const noteStatesRef = useRef<NoteProgress[]>(firstScorer.noteStates);
  const activeTargetRef = useRef<number | null>(null);
  const liveCentsErrRef = useRef<number | null>(null);
  const verdictRef = useRef<VerdictBanner | null>(null);
  const lastSungBeatRef = useRef<number | null>(null); // null: this pass has not begun to be judged
  const lastHeardBeatRef = useRef<number | null>(null); // the same without the lag of being heard
  const lastHeardAtRef = useRef<number | null>(null); // frame.now (ms) when lastHeardBeatRef was sampled
  const startedAtRef = useRef(0);
  const runningRef = useRef(false); // a run that has not been stopped by hand or judged yet
  const runRangeRef = useRef<{ from: number; to: number; loop: boolean }>({ from: 0, to: timeline.total, loop: false });

  // A new song or part starts from the top. (A new key keeps the place: see setTranspose.)
  useEffect(() => {
    setLoopRange(null);
    setPasses([]);
    setIdleBeat(0);
    setSummary(null);
  }, [sheet]);

  useEffect(() => {
    const sc = new VocalScorer(timeline.targets, phrases, prefs.tolerance, prefs.octaveFree);
    scorerRef.current = sc;
    noteStatesRef.current = sc.noteStates;
    traceRef.current = [];
    activeTargetRef.current = null;
    liveCentsErrRef.current = null;
    verdictRef.current = null;
    lastSungBeatRef.current = null;
    lastHeardBeatRef.current = null;
    lastHeardAtRef.current = null;
    trackerRef.current.reset();
    setHud(EMPTY_HUD);
  }, [timeline, phrases]); // eslint-disable-line react-hooks/exhaustive-deps -- tolerance/octaveFree update live below

  // Keep live tolerance, octave-free flag and tempo synced on scorer
  useEffect(() => {
    scorerRef.current.tolerance = prefs.tolerance;
    scorerRef.current.octaveFree = prefs.octaveFree;
    scorerRef.current.secondsPerBeat = 60 / bpm;
  }, [prefs.tolerance, prefs.octaveFree, bpm, timeline, phrases]);

  // Playback mix for Piekey's shared audio engine
  const mix = useMemo<PlaybackMix>(
    () => ({
      bpm,
      melody: prefs.guideVocal,
      chords: prefs.band && !backingAudio,
      bass: prefs.band && !backingAudio,
      pulse: prefs.band && !backingAudio,
      click: prefs.click,
      countIn: prefs.countIn,
      breath: true, // a loop leaves a bar to breathe and find the first note again
      track: backingAudio ? backingPlayer.follow : null,
    }),
    [bpm, prefs.guideVocal, prefs.band, prefs.click, prefs.countIn, backingAudio, backingPlayer],
  );

  // Listening=false on usePlayback so our continuous vocal scorer owns mic evaluation
  const playback = usePlayback(timeline, mix, input, false, false);
  const { playing, beatAt } = playback;

  const live = useRef({ playing, beatAt, prefs, sheet, phrases, timeline, bpm, idleBeat, firstVocalBeat });
  live.current = { playing, beatAt, prefs, sheet, phrases, timeline, bpm, idleBeat, firstVocalBeat };

  const beatNow = useCallback(() => {
    const l = live.current;
    return (l.playing ? l.beatAt(true) : null) ?? l.idleBeat;
  }, []);

  // The recording follows the band's schedule while it plays, and stops with it
  useEffect(() => {
    backingPlayer.setTrack(backingAudio ? { buffer: backingAudio.buffer, baseBpm, offsetMs: backingOffsetMs } : null);
  }, [backingPlayer, backingAudio, baseBpm, backingOffsetMs]);
  useEffect(() => {
    if (!playing) backingPlayer.stop();
  }, [backingPlayer, playing]);
  useEffect(() => () => backingPlayer.stop(), [backingPlayer]);

  const pushHud = useCallback((sc: VocalScorer, beat: number) => {
    const next: SingHudSnapshot = {
      score: sc.score,
      streak: sc.streak,
      multiplier: sc.multiplier,
      accuracyPct: sc.accuracyPct(),
      currentPhraseIndex: phraseIndexAt(live.current.phrases, beat),
      phraseResults: Object.fromEntries(sc.phraseScores),
      beforeVocals: beat < live.current.firstVocalBeat,
    };
    setHud((prev) =>
      prev.score === next.score && prev.streak === next.streak && prev.accuracyPct === next.accuracyPct &&
      prev.currentPhraseIndex === next.currentPhraseIndex && prev.beforeVocals === next.beforeVocals && Object.keys(prev.phraseResults).length === sc.phraseScores.size
        ? prev
        : next);
  }, []);

  /** A loop came round: judge the pass that ended. Its colours stay until the next one begins. */
  const endPass = useCallback(() => {
    const sc = scorerRef.current;
    const before = sc.phraseScores.size;
    const result = sc.finish(runRangeRef.current.to);
    lastSungBeatRef.current = null;
    lastHeardBeatRef.current = null;
    lastHeardAtRef.current = null;
    if (!result.heard) return; // listening to it once is not a pass
    setPasses((prev) => [...prev, result.accuracyPct].slice(-MAX_PASSES));
    if (sc.phraseScores.size > before) verdictRef.current = verdictFromPhraseScore([...sc.phraseScores.values()].pop()!);
    pushHud(sc, runRangeRef.current.from);
  }, [pushHud]);

  /** The run is over: show it, and keep it as a take when the whole song was sung. */
  const endRun = useCallback(() => {
    const sc = scorerRef.current;
    const { sheet: song, phrases: lines, timeline: tl } = live.current;
    const range = runRangeRef.current;
    const result = sc.finish(range.to);
    if (!result.heard) {
      setError("No voice was heard, so nothing was scored. Check the microphone in Setup.");
      return;
    }
    const whole = lines.length > 0 && range.from <= lines[0].startBeat + 1e-6;
    const isNewBest = whole && recordSingAttempt(song.id, song.title, result.score, result.accuracyPct, result.rank).isNewBest;
    if (whole) setHistory(loadSingHistory());
    pushHud(sc, range.from);
    setSummary({ ...result, isNewBest, whole, fromBar: (tl.slots[slotIndexAtBeat(tl, range.from)]?.bar ?? 0) + 1, phrases: Object.fromEntries(sc.phraseScores) });
  }, [pushHud]);

  /** Whether the last line has been sung: an outro need not be sat through. */
  const allSung = useCallback(() => {
    const { phrases: lines, timeline: tl, bpm: tempo, prefs: p } = live.current;
    const range = runRangeRef.current;
    if (range.loop) return false;
    const end = Math.min(range.to, lines.length ? lines[lines.length - 1].endBeat : tl.total);
    // What is judged trails what sounds by a beat or more at a fast tempo: the end counts from what sounded
    const heard = lastHeardBeatRef.current ?? lastSungBeatRef.current;
    if (heard !== null) return heard >= end - 0.5;
    // Nothing at all came in from the microphone: over if it has played for as long as it lasts (excluding count-in)
    const countInBeats = p.countIn ? (tl.slots[slotIndexAtBeat(tl, range.from)]?.beats ?? 4) : 0;
    return performance.now() - startedAtRef.current >= ((countInBeats + end - range.from) * 60_000) / tempo - 250;
  }, []);

  useEffect(() => {
    if (playing) {
      runningRef.current = true;
      startedAtRef.current = performance.now();
    } else if (runningRef.current) {
      runningRef.current = false;
      if (allSung()) endRun();
    }
  }, [playing, allSung, endRun]);

  // Subscribe to shared microphone frames (~40 Hz) for vocal pitch detection & SingStar scoring
  useEffect(() => {
    let lastHudPush = 0;

    return input.subscribe((frame) => {
      const l = live.current;
      const tracked = trackerRef.current.push(detectVocalPitch(frame, l.prefs.channel, l.prefs.gate));
      liveSampleRef.current = tracked;
      const sc = scorerRef.current;
      const heard = l.playing ? l.beatAt(true) : null;
      const range = runRangeRef.current;

      const scoreAt = (sung: number) => {
        if (lastSungBeatRef.current === null) {
          sc.reset(range.from, range.to);
          noteStatesRef.current = sc.noteStates;
          traceRef.current = [];
          lastSungBeatRef.current = sung;
        }
        // A late frame says what is sung now, not what was sung all the time it was missing
        const dt = Math.max(0, Math.min((MAX_FRAME_S * l.bpm) / 60, sung - lastSungBeatRef.current));
        lastSungBeatRef.current = Math.max(sung, lastSungBeatRef.current);
        const ev = sc.step(sung, dt, tracked);
        activeTargetRef.current = ev.activeTargetIndex;
        liveCentsErrRef.current = ev.centsError;
        if (ev.phraseEvent) verdictRef.current = sc.summary().heard ? verdictFromPhraseScore(ev.phraseEvent) : null;
        traceRef.current.push({ beat: sung, midiFloat: tracked.voiced ? tracked.midiFloat : null, quality: ev.tier });
        if (traceRef.current.length > MAX_TRACE_POINTS) traceRef.current.splice(0, traceRef.current.length - MAX_TRACE_POINTS);
      };

      const lagBeats = ((pitchAgeMs(tracked.frequency, inputLag()) / 1000 + PAINT_LEAD_S) * l.bpm) / 60;

      if (heard === null) {
        // Between passes, counted in, or stopped — in a loop turnaround, let the trailing latency window finish arriving
        if (l.playing && range.loop && lastSungBeatRef.current !== null) {
          const projectedHeard =
            lastHeardBeatRef.current !== null && lastHeardAtRef.current !== null
              ? lastHeardBeatRef.current + ((frame.now - lastHeardAtRef.current) / 1000) * (l.bpm / 60)
              : null;
          const sung = projectedHeard !== null ? projectedHeard - lagBeats : range.to;
          if (sung < range.to) {
            scoreAt(sung);
          } else {
            if (lastSungBeatRef.current < range.to) scoreAt(range.to);
            endPass();
            activeTargetRef.current = null;
            liveCentsErrRef.current = null;
          }
        } else {
          activeTargetRef.current = null;
          liveCentsErrRef.current = null;
        }
      } else {
        // What the frame holds was sung a moment ago: judge it, and draw it, where the music was then.
        const sung = heard - lagBeats;
        const last = lastSungBeatRef.current;
        if (range.loop && last !== null && sung < last - 1.5) endPass();
        if (sung >= range.from) scoreAt(sung);
      }

      if (heard !== null) {
        lastHeardBeatRef.current = heard;
        lastHeardAtRef.current = frame.now;
      }
      if (l.playing && heard !== null && frame.now - lastHudPush >= HUD_MS) {
        lastHudPush = frame.now;
        pushHud(sc, heard);
      }
    });
  }, [input, endPass, pushHud]);

  const startPlayback = useCallback(
    (fromBeat?: number, overrideLoop?: SingLoop | null, enterAt?: number) => {
      ensureAudio();
      if (input.status === "idle" || input.status === "error") void input.start();
      const activeLoop = overrideLoop !== undefined ? overrideLoop : loopRange;
      const fromSlot = slotIndexAtBeat(timeline, activeLoop ? activeLoop.from : (fromBeat ?? idleBeat));
      const toSlot = activeLoop ? Math.max(fromSlot, endSlotIndexAtBeat(timeline, activeLoop.to)) : Math.max(0, timeline.slots.length - 1);
      const from = timeline.slots[fromSlot]?.start ?? 0;
      const last = timeline.slots[toSlot];
      const to = last ? last.start + last.beats : timeline.total;

      runRangeRef.current = { from, to, loop: Boolean(activeLoop) };
      runningRef.current = false;
      scorerRef.current.reset(from, to);
      noteStatesRef.current = scorerRef.current.noteStates;
      traceRef.current = [];
      verdictRef.current = null;
      lastSungBeatRef.current = null;
      lastHeardBeatRef.current = null;
      lastHeardAtRef.current = null;
      setSummary(null);
      setError(null);
      setPasses([]);
      setIdleBeat(from);
      setHud({ ...EMPTY_HUD, currentPhraseIndex: phraseIndexAt(phrases, from), beforeVocals: from < firstVocalBeat });
      backingPlayer.stop();
      void playback.play(fromSlot, toSlot, Boolean(activeLoop), enterAt === undefined ? 0 : enterAt - from);
    },
    [input, loopRange, idleBeat, timeline, phrases, firstVocalBeat, playback, backingPlayer],
  );

  // The band stops when its notes change key: pick the song up again from the same bar.
  const resumeRef = useRef<number | null>(null);
  useEffect(() => {
    const at = resumeRef.current;
    resumeRef.current = null;
    if (at !== null) startPlayback(at, undefined, loopRange ? at : undefined);
  }, [timeline]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new timeline resumes

  const setTranspose = useCallback(
    (semitones: number) => {
      const next = Math.max(-12, Math.min(12, Math.round(semitones)));
      if (next === transpose) return;
      if (playing) {
        resumeRef.current = beatNow();
        runningRef.current = false;
      }
      updateSetup({ transpose: next || undefined });
    },
    [transpose, playing, beatNow, updateSetup],
  );

  const stop = useCallback(() => {
    const at = beatNow();
    const done = playing && allSung();
    runningRef.current = false;
    playback.stop();
    if (done) {
      endRun();
      setIdleBeat(runRangeRef.current.from);
    } else setIdleBeat(Math.max(0, Math.min(timeline.total, at)));
  }, [playback, playing, beatNow, allSung, endRun, timeline.total]);

  const restart = useCallback(() => startPlayback(loopRange ? loopRange.from : 0), [loopRange, startPlayback]);

  const jumpToVocals = useCallback(() => {
    setLoopRange(null);
    startPlayback(firstVocalBeat, null);
  }, [firstVocalBeat, startPlayback]);

  const seekBeat = useCallback(
    (beatPos: number) => {
      const clamped = Math.max(0, Math.min(timeline.total, beatPos));
      const outside = loopRange !== null && (clamped < loopRange.from || clamped >= loopRange.to);
      if (outside) setLoopRange(null);
      if (playing) startPlayback(clamped, outside ? null : undefined, clamped); // inside a loop: from there on, then round
      else {
        setIdleBeat(clamped);
        setHud((prev) => ({ ...prev, currentPhraseIndex: phraseIndexAt(phrases, clamped) }));
      }
    },
    [timeline.total, loopRange, playing, phrases, startPlayback],
  );

  const startLoop = useCallback(
    (loop: SingLoop) => {
      setLoopRange(loop);
      startPlayback(loop.from, loop);
    },
    [startPlayback],
  );

  const clearLoop = useCallback(() => {
    setLoopRange(null);
    setPasses([]);
    if (playing) startPlayback(beatNow(), null);
  }, [playing, beatNow, startPlayback]);

  const setLoopPhrase = useCallback(
    (phraseIndex: number | null) => {
      const p = phraseIndex === null ? undefined : phrases[phraseIndex];
      if (!p) return clearLoop();
      startLoop({ ...phraseBars(timeline, p), label: `Line ${p.index + 1}`, phrase: p.index });
    },
    [phrases, timeline, startLoop, clearLoop],
  );

  const setLoopSection = useCallback(
    (sectionIndex: number) => {
      const sec = sections[sectionIndex];
      if (sec) startLoop({ from: sec.beat, to: sections[sectionIndex + 1]?.beat ?? timeline.total, label: sec.label, phrase: null });
    },
    [sections, timeline.total, startLoop],
  );

  const selectTune = useCallback(
    (id: string) => {
      runningRef.current = false;
      playback.stop();
      trackLoadRef.current++; // a recording still being read belongs to the song before
      setBackingAudio(null);
      setSelectedTuneId(id);
      setError(null);
    },
    [playback],
  );

  const selectPart = useCallback(
    (nextPartId: string) => {
      runningRef.current = false;
      playback.stop();
      updateSetup({ partId: nextPartId });
    },
    [playback, updateSetup],
  );

  const importScoreFile = useCallback(
    async (file: File) => {
      setError(null);
      try {
        const { xml, name } = await loadTuneFile(file);
        // Validate by parsing
        const parsed = parseMusicXml(xml, name);
        const id = await withLibraryOperation(async () => {
          const existing = await loadLibraryAsync();
          const dup = existing.find((e) => sameTuneContent(e, { xml }));
          if (dup) {
            setTunes(existing);
            return dup.id;
          }
          const entry: TuneEntry = { id: newTuneId(), name: parsed.title || name, xml };
          const nextList = [entry, ...existing];
          if (!await saveLibrary(nextList)) throw new Error("The song could not be saved: this browser's storage is full. Make room and try again.");
          setTunes(nextList);
          return entry.id;
        });
        selectTune(id);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not import that score file.");
      }
    },
    [selectTune],
  );

  const loadBackingAudio = useCallback(async (file: File) => {
    setError(null);
    const load = ++trackLoadRef.current;
    try {
      const track = await decodeBackingAudioFile(file);
      if (load === trackLoadRef.current) setBackingAudio(track);
    } catch (e) {
      if (load === trackLoadRef.current) setError(e instanceof Error ? e.message : "Could not decode that audio file.");
    }
  }, []);

  const setBackingVolume = useCallback(
    (vol: number) => {
      setBackingVolumeState(vol);
      backingPlayer.setVolume(vol);
    },
    [backingPlayer],
  );

  const highwayData = useMemo<PitchHighwayData>(
    () => ({
      timeline,
      phrases,
      chords,
      sections,
      playing,
      beatNow,
      counting: playback.counting,
      loopRange,
      octaveFree: prefs.octaveFree,
      tolerance: prefs.tolerance,
      liveSampleRef,
      traceRef,
      noteStatesRef,
      activeTargetRef,
      liveCentsErrRef,
      verdictRef,
    }),
    [timeline, phrases, chords, sections, playing, beatNow, playback.counting, loopRange, prefs.octaveFree, prefs.tolerance],
  );

  return {
    loading,
    error,
    tunes,
    selectedTuneId: activeEntry.id,
    selectTune,
    importScoreFile,
    parts,
    partId,
    selectPart,
    sheet,
    timeline,
    phrases,
    sections,
    playing,
    beat: playback.beat,
    counting: playback.counting,
    beatNow,
    bpm,
    baseBpm,
    setBpm: (next) => updateSetup({ bpm: next === null || Math.round(next) === Math.round(baseBpm) ? undefined : Math.max(40, Math.min(220, Math.round(next))) }),
    transpose,
    setTranspose,
    startFromBeat: idleBeat,
    inIntro: firstVocalBeat >= 8 && (playing ? hud.beforeVocals : idleBeat < firstVocalBeat),
    loopRange,
    passes,
    setLoopPhrase,
    setLoopSection,
    clearLoop,
    play: (from?: number) => startPlayback(from),
    stop,
    restart,
    jumpToVocals,
    seekBeat,
    prefs,
    setPref: (key, value) => updatePrefs(() => ({ [key]: value })),
    backingAudio,
    backingOffsetMs,
    backingVolume,
    loadBackingAudio,
    clearBackingAudio: () => {
      trackLoadRef.current++;
      setBackingAudio(null);
    },
    setBackingOffsetMs: (ms) => updateSetup({ offsetMs: ms || undefined }),
    setBackingVolume,
    hud,
    highwayData,
    summary,
    dismissSummary: () => setSummary(null),
    history,
  };
}
