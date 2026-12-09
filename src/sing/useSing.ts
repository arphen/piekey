import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ensureAudio } from "../audio/context";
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
  type SingSongRecord,
} from "./history";
import {
  buildChordMarks,
  buildSectionMarks,
  buildSingTimeline,
  buildVocalPhrases,
  findVocalPartId,
  type VocalChordMark,
  type VocalPhrase,
  type VocalSectionMark,
} from "./phrases";
import { verdictFromPhraseScore, type PitchHighwayData, type VerdictBanner } from "./PitchHighway";
import {
  VocalScorer,
  type NoteProgress,
  type PhraseScore,
  type SingSummary,
  type SingTolerance,
} from "./scoring";
import {
  detectVocalPitch,
  formatMidiNote,
  VocalPitchTracker,
  type TracePoint,
  type VocalChannel,
  type VocalGate,
  type VocalSample,
} from "./vocalPitch";

export interface SingHudSnapshot {
  score: number;
  streak: number;
  multiplier: number;
  accuracyPct: number;
  liveNote: string | null;
  liveCents: number | null;
  targetNote: string | null;
  centsError: number | null;
  voiced: boolean;
  level: number;
  ch1Level: number;
  ch2Level: number;
  currentPhraseIndex: number;
  phraseResults: Record<number, PhraseScore>;
}

const EMPTY_HUD: SingHudSnapshot = {
  score: 0,
  streak: 0,
  multiplier: 1,
  accuracyPct: 0,
  liveNote: null,
  liveCents: null,
  targetNote: null,
  centsError: null,
  voiced: false,
  level: 0,
  ch1Level: 0,
  ch2Level: 0,
  currentPhraseIndex: 0,
  phraseResults: {},
};

const MAX_TRACE_POINTS = 700;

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
  chords: VocalChordMark[];
  sections: VocalSectionMark[];
  /** Playhead & transport */
  playing: boolean;
  beat: BeatSignal;
  bpm: number;
  baseBpm: number;
  setBpm(bpm: number): void;
  transpose: number;
  setTranspose(semitones: number): void;
  startFromBeat: number;
  firstVocalBeat: number;
  loopRange: { from: number; to: number; label: string } | null;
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
  setChannel(ch: VocalChannel): void;
  setGate(g: VocalGate): void;
  setTolerance(t: SingTolerance): void;
  setOctaveFree(on: boolean): void;
  setGuideVocal(on: boolean): void;
  setBand(on: boolean): void;
  setClick(on: boolean): void;
  setCountIn(on: boolean): void;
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
  summary: (SingSummary & { isNewBest: boolean }) | null;
  dismissSummary(): void;
  practiceWeakPhrase(phraseIndex: number): void;
  history: Record<string, SingSongRecord>;
}

const rmsToMeter = (rms: number) => Math.min(1, Math.sqrt(Math.max(0, rms)) * 2.4);

function slotIndexAtBeat(tl: Timeline, beat: number): number {
  if (!tl.slots.length) return 0;
  for (let i = tl.slots.length - 1; i >= 0; i--) {
    if (tl.slots[i].start <= beat + 1e-6) return i;
  }
  return 0;
}

function endSlotIndexAtBeat(tl: Timeline, beat: number): number {
  if (!tl.slots.length) return 0;
  for (let i = 0; i < tl.slots.length; i++) {
    if (tl.slots[i].start + tl.slots[i].beats >= beat - 1e-6) return i;
  }
  return tl.slots.length - 1;
}

export function useSing(input: InputApi, initialTuneId?: string | null): SingApi {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tunes, setTunes] = useState<TuneEntry[]>([]);
  const [selectedTuneId, setSelectedTuneId] = useState<string>(initialTuneId ?? "");
  const [partOverrides, setPartOverrides] = useState<Record<string, string>>({});
  const [prefs, setPrefs] = useState<SingPrefs>(() => loadSingPrefs());
  const [history, setHistory] = useState<Record<string, SingSongRecord>>(() => loadSingHistory());
  const [transpose, setTransposeState] = useState(0);
  const [bpmOverride, setBpmOverride] = useState<number | null>(null);
  const [idleBeat, setIdleBeat] = useState(0);
  const [loopRange, setLoopRange] = useState<{ from: number; to: number; label: string } | null>(null);
  const [hud, setHud] = useState<SingHudSnapshot>(EMPTY_HUD);
  const [summary, setSummary] = useState<(SingSummary & { isNewBest: boolean }) | null>(null);

  // Optional external backing audio
  const [backingAudio, setBackingAudio] = useState<LoadedBackingAudio | null>(null);
  const [backingOffsetMs, setBackingOffsetMs] = useState(0);
  const [backingVolume, setBackingVolumeState] = useState(0.85);
  const backingPlayerRef = useRef<BackingAudioPlayer | null>(null);
  if (!backingPlayerRef.current) backingPlayerRef.current = new BackingAudioPlayer();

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
  const updatePrefs = useCallback((patch: Partial<SingPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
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

  const partId = partOverrides[activeEntry.id] ?? autoVocalPartId;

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
  const timeline = useMemo(() => buildSingTimeline(sheet, rawTimeline, transpose), [sheet, rawTimeline, transpose]);
  const phrases = useMemo(() => buildVocalPhrases(sheet, timeline), [sheet, timeline]);
  const chords = useMemo(() => buildChordMarks(sheet, timeline), [sheet, timeline]);
  const sections = useMemo(() => buildSectionMarks(sheet, timeline), [sheet, timeline]);

  const baseBpm = sheet.tempo ?? 96;
  const bpm = bpmOverride ?? baseBpm;
  const firstVocalBeat = phrases.length ? Math.max(0, Math.floor(phrases[0].startBeat / 4) * 4) : 0;

  // High-frequency mutable refs for 60fps canvas without React re-renders
  const trackerRef = useRef<VocalPitchTracker>(new VocalPitchTracker());
  const scorerRef = useRef<VocalScorer>(new VocalScorer(timeline.targets, phrases, prefs.tolerance, prefs.octaveFree));
  const liveSampleRef = useRef<VocalSample | null>(null);
  const traceRef = useRef<TracePoint[]>([]);
  const noteStatesRef = useRef<NoteProgress[]>(scorerRef.current.noteStates);
  const activeTargetRef = useRef<number | null>(null);
  const liveCentsErrRef = useRef<number | null>(null);
  const verdictRef = useRef<VerdictBanner | null>(null);
  const lastScoredBeatRef = useRef<number | null>(null);
  const wasPlayingRef = useRef(false);
  const sessionCompletedRef = useRef(false);
  const runRangeRef = useRef<{ from: number; to: number; loop: boolean }>({
    from: 0,
    to: timeline.total,
    loop: false,
  });

  // Re-initialize scorer when song/part/transpose changes
  useEffect(() => {
    const sc = new VocalScorer(timeline.targets, phrases, prefs.tolerance, prefs.octaveFree);
    scorerRef.current = sc;
    noteStatesRef.current = sc.noteStates;
    traceRef.current = [];
    activeTargetRef.current = null;
    liveCentsErrRef.current = null;
    verdictRef.current = null;
    lastScoredBeatRef.current = null;
    trackerRef.current.reset();
    setHud(EMPTY_HUD);
    setSummary(null);
    setLoopRange(null);
    setIdleBeat(0);
    setBpmOverride(null);
  }, [timeline, phrases]); // eslint-disable-line react-hooks/exhaustive-deps -- tolerance/octaveFree update live below

  // Keep live tolerance & octave-free flags synced on scorer
  useEffect(() => {
    scorerRef.current.tolerance = prefs.tolerance;
    scorerRef.current.octaveFree = prefs.octaveFree;
  }, [prefs.tolerance, prefs.octaveFree]);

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
      breath: false,
    }),
    [bpm, prefs.guideVocal, prefs.band, prefs.click, prefs.countIn, backingAudio],
  );

  // Listening=false on usePlayback so our continuous vocal scorer owns mic evaluation
  const playback = usePlayback(timeline, mix, input, false, false);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const phrasesRef = useRef(phrases);
  phrasesRef.current = phrases;

  // Stop external backing audio whenever playback stops or unmounts
  useEffect(() => {
    if (!playback.playing) {
      backingPlayerRef.current?.stop();
    }
  }, [playback.playing]);

  useEffect(() => () => { backingPlayerRef.current?.stop(); }, []);

  // Detect natural song completion (when playing transitions from true -> false near end of non-looping run)
  useEffect(() => {
    if (playback.playing) {
      wasPlayingRef.current = true;
      sessionCompletedRef.current = false;
      return;
    }
    if (wasPlayingRef.current && !playback.playing && !sessionCompletedRef.current) {
      wasPlayingRef.current = false;
      const rr = runRangeRef.current;
      const lastBeat = lastScoredBeatRef.current ?? 0;
      const finalVocalEnd = phrasesRef.current.length
        ? phrasesRef.current[phrasesRef.current.length - 1].endBeat
        : timeline.total;
      if (!rr.loop && lastBeat >= Math.min(rr.to, finalVocalEnd) - 2.5) {
        sessionCompletedRef.current = true;
        const result = scorerRef.current.finish(rr.to);
        const { isNewBest } = recordSingAttempt(
          sheetRef.current.id,
          sheetRef.current.title,
          result.score,
          result.accuracyPct,
          result.rank,
        );
        setHistory(loadSingHistory());
        setSummary({ ...result, isNewBest });
      }
    }
  }, [playback.playing, timeline.total]);

  // Subscribe to shared microphone frames (~40 Hz) for vocal pitch detection & SingStar scoring
  useEffect(() => {
    let lastHudPush = 0;

    return input.subscribe((frame) => {
      const p = prefsRef.current;
      const raw = detectVocalPitch(frame, p.channel, p.gate);
      const tracked = trackerRef.current.push(raw);
      liveSampleRef.current = tracked;

      const pb = playbackRef.current;
      const beatNow = pb.playing ? pb.beatAt(true) : null;
      const scorer = scorerRef.current;

      if (pb.playing && beatNow !== null) {
        // Detect loop wrap backwards
        if (lastScoredBeatRef.current !== null && beatNow < lastScoredBeatRef.current - 1.5) {
          scorer.reset(runRangeRef.current.from);
          noteStatesRef.current = scorer.noteStates;
          traceRef.current = [];
          lastScoredBeatRef.current = beatNow;
        }
        const dtBeats =
          lastScoredBeatRef.current !== null ? Math.max(0, Math.min(0.6, beatNow - lastScoredBeatRef.current)) : 0;
        lastScoredBeatRef.current = beatNow;

        const ev = scorer.step(beatNow, dtBeats, tracked);
        activeTargetRef.current = ev.activeTargetIndex;
        liveCentsErrRef.current = ev.centsError;

        if (ev.phraseEvent) {
          verdictRef.current = verdictFromPhraseScore(ev.phraseEvent);
        }

        // Append pitch ribbon trace point
        let traceMidi = tracked.midiFloat;
        if (traceMidi !== null && p.octaveFree && ev.targetMidi !== null) {
          const oct = Math.round((ev.targetMidi - traceMidi) / 12);
          traceMidi += oct * 12;
        }
        traceRef.current.push({
          beat: beatNow,
          midiFloat: tracked.voiced ? traceMidi : null,
          centsErr: ev.centsError,
          quality: ev.tier,
          rms: tracked.rms,
        });
        if (traceRef.current.length > MAX_TRACE_POINTS) {
          traceRef.current.splice(0, traceRef.current.length - MAX_TRACE_POINTS);
        }
      } else {
        activeTargetRef.current = null;
        liveCentsErrRef.current = null;
      }

      // Push throttled HUD snapshot (~15 fps) so meters, note name, and score stay responsive
      if (frame.now - lastHudPush >= 65) {
        lastHudPush = frame.now;
        const targetIdx = activeTargetRef.current;
        const targetObj = targetIdx !== null ? scorer.targets[targetIdx] : null;
        const sum = scorer.summary();

        let curPhraseIdx = 0;
        if (beatNow !== null && phrasesRef.current.length) {
          for (let i = 0; i < phrasesRef.current.length; i++) {
            if (beatNow <= phrasesRef.current[i].endBeat + 0.5) {
              curPhraseIdx = i;
              break;
            }
            curPhraseIdx = i;
          }
        }

        const phraseObj: Record<number, PhraseScore> = {};
        scorer.phraseScores.forEach((v, k) => {
          phraseObj[k] = v;
        });

        setHud({
          score: scorer.score,
          streak: scorer.streak,
          multiplier: scorer.multiplier,
          accuracyPct: sum.accuracyPct,
          liveNote: tracked.voiced && tracked.midi !== null ? formatMidiNote(tracked.midi) : null,
          liveCents: tracked.voiced ? tracked.cents : null,
          targetNote: targetObj ? formatMidiNote(targetObj.midi) : null,
          centsError: liveCentsErrRef.current !== null ? Math.round(liveCentsErrRef.current) : null,
          voiced: tracked.voiced,
          level: rmsToMeter(tracked.rms),
          ch1Level: rmsToMeter(tracked.ch1Rms),
          ch2Level: rmsToMeter(tracked.ch2Rms),
          currentPhraseIndex: curPhraseIdx,
          phraseResults: phraseObj,
        });
      }
    });
  }, [input]);

  const startPlayback = useCallback(
    (fromBeat?: number, overrideLoop?: { from: number; to: number; label: string } | null) => {
      ensureAudio();
      if (input.status === "idle" || input.status === "error") {
        void input.start();
      }
      const activeLoop = overrideLoop !== undefined ? overrideLoop : loopRange;
      const rawFrom = activeLoop ? activeLoop.from : (fromBeat ?? idleBeat);
      const rawTo = activeLoop ? activeLoop.to : timeline.total;
      const loop = Boolean(activeLoop);
      const fromSlot = slotIndexAtBeat(timeline, rawFrom);
      const toSlot = activeLoop ? Math.max(fromSlot, endSlotIndexAtBeat(timeline, rawTo)) : Math.max(0, timeline.slots.length - 1);
      const from = timeline.slots[fromSlot]?.start ?? rawFrom;
      const to = timeline.slots[toSlot] ? timeline.slots[toSlot].start + timeline.slots[toSlot].beats : rawTo;

      runRangeRef.current = { from, to, loop };
      scorerRef.current.reset(from);
      noteStatesRef.current = scorerRef.current.noteStates;
      traceRef.current = [];
      verdictRef.current = null;
      lastScoredBeatRef.current = from;
      sessionCompletedRef.current = false;
      setSummary(null);
      setIdleBeat(from);

      void playback.play(fromSlot, toSlot, loop);

      if (backingAudio) {
        const countInBeats = prefs.countIn ? (timeline.slots[fromSlot]?.beats ?? 4) : 0;
        const delaySec = countInBeats * (60 / Math.max(20, bpm));
        backingPlayerRef.current?.setVolume(backingVolume);
        backingPlayerRef.current?.start(backingAudio.buffer, {
          beatPos: from,
          bpm,
          baseBpm,
          delaySec,
          offsetMs: backingOffsetMs,
        });
      }
    },
    [input, loopRange, idleBeat, timeline, playback, backingAudio, prefs.countIn, bpm, baseBpm, backingVolume, backingOffsetMs],
  );

  const stop = useCallback(() => {
    wasPlayingRef.current = false;
    const currentBeat = playback.beatAt(true);
    playback.stop();
    backingPlayerRef.current?.stop();
    if (currentBeat !== null) setIdleBeat(Math.max(0, Math.min(timeline.total, currentBeat)));
  }, [playback, timeline.total]);

  const restart = useCallback(() => {
    const startAt = loopRange ? loopRange.from : 0;
    startPlayback(startAt);
  }, [loopRange, startPlayback]);

  const jumpToVocals = useCallback(() => {
    setLoopRange(null);
    setIdleBeat(firstVocalBeat);
    startPlayback(firstVocalBeat, null);
  }, [firstVocalBeat, startPlayback]);

  const seekBeat = useCallback(
    (beatPos: number) => {
      const clamped = Math.max(0, Math.min(timeline.total, beatPos));
      setIdleBeat(clamped);
      if (playback.playing) {
        startPlayback(clamped);
      }
    },
    [timeline.total, playback.playing, startPlayback],
  );

  const setLoopPhrase = useCallback(
    (phraseIndex: number | null) => {
      if (phraseIndex === null || !phrases[phraseIndex]) {
        setLoopRange(null);
        return;
      }
      const p = phrases[phraseIndex];
      const barStartBeat = Math.max(0, Math.floor(p.startBeat / 4) * 4);
      const nextRange = {
        from: barStartBeat,
        to: Math.min(timeline.total, Math.ceil((p.endBeat + 0.5) / 4) * 4),
        label: `Phrase ${phraseIndex + 1} (bars ${p.barStart}–${p.barEnd})`,
      };
      setLoopRange(nextRange);
      startPlayback(nextRange.from, nextRange);
    },
    [phrases, timeline.total, startPlayback],
  );

  const setLoopSection = useCallback(
    (sectionIndex: number) => {
      const sec = sections[sectionIndex];
      if (!sec) return;
      const nextSec = sections[sectionIndex + 1];
      const nextRange = {
        from: sec.beat,
        to: nextSec ? nextSec.beat : timeline.total,
        label: sec.label,
      };
      setLoopRange(nextRange);
      startPlayback(nextRange.from, nextRange);
    },
    [sections, timeline.total, startPlayback],
  );

  const clearLoop = useCallback(() => {
    setLoopRange(null);
    if (playback.playing) {
      const cur = playback.beatAt(true) ?? idleBeat;
      startPlayback(cur, null);
    }
  }, [playback, idleBeat, startPlayback]);

  const selectTune = useCallback(
    (id: string) => {
      wasPlayingRef.current = false;
      playback.stop();
      backingPlayerRef.current?.stop();
      setBackingAudio(null);
      setTransposeState(0);
      setSelectedTuneId(id);
      setError(null);
    },
    [playback],
  );

  const selectPart = useCallback(
    (nextPartId: string) => {
      wasPlayingRef.current = false;
      playback.stop();
      setPartOverrides((prev) => ({ ...prev, [activeEntry.id]: nextPartId }));
    },
    [activeEntry.id, playback],
  );

  const importScoreFile = useCallback(
    async (file: File) => {
      setError(null);
      try {
        const { xml, name } = await loadTuneFile(file);
        // Validate by parsing
        const parsed = parseMusicXml(xml, name);
        const existing = await loadLibraryAsync();
        const dup = existing.find((e) => sameTuneContent(e, { xml }));
        if (dup) {
          setTunes(existing);
          selectTune(dup.id);
          return;
        }
        const entry: TuneEntry = { id: newTuneId(), name: parsed.title || name, xml };
        const nextList = [entry, ...existing];
        await saveLibrary(nextList);
        setTunes(nextList);
        selectTune(entry.id);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not import that score file.");
      }
    },
    [selectTune],
  );

  const loadBackingAudio = useCallback(async (file: File) => {
    setError(null);
    try {
      const decoded = await decodeBackingAudioFile(file);
      setBackingAudio(decoded);
      setBackingOffsetMs(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not decode that audio file.");
    }
  }, []);

  const clearBackingAudio = useCallback(() => {
    backingPlayerRef.current?.stop();
    setBackingAudio(null);
  }, []);

  const setBackingVolume = useCallback((vol: number) => {
    setBackingVolumeState(vol);
    backingPlayerRef.current?.setVolume(vol);
  }, []);

  const highwayData = useMemo<PitchHighwayData>(
    () => ({
      timeline,
      phrases,
      chords,
      sections,
      playing: playback.playing,
      beatAt: playback.beatAt,
      idleBeat,
      loopRange,
      octaveFree: prefs.octaveFree,
      liveSampleRef,
      traceRef,
      noteStatesRef,
      activeTargetRef,
      liveCentsErrRef,
      verdictRef,
    }),
    [timeline, phrases, chords, sections, playback.playing, playback.beatAt, idleBeat, loopRange, prefs.octaveFree],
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
    chords,
    sections,
    playing: playback.playing,
    beat: playback.beat,
    bpm,
    baseBpm,
    setBpm: (next) => setBpmOverride(Math.max(40, Math.min(220, Math.round(next)))),
    transpose,
    setTranspose: (st) => setTransposeState(Math.max(-12, Math.min(12, Math.round(st)))),
    startFromBeat: idleBeat,
    firstVocalBeat,
    loopRange,
    setLoopPhrase,
    setLoopSection,
    clearLoop,
    play: (from?: number) => startPlayback(from),
    stop,
    restart,
    jumpToVocals,
    seekBeat,
    prefs,
    setChannel: (channel) => updatePrefs({ channel }),
    setGate: (gate) => updatePrefs({ gate }),
    setTolerance: (tolerance) => updatePrefs({ tolerance }),
    setOctaveFree: (octaveFree) => updatePrefs({ octaveFree }),
    setGuideVocal: (guideVocal) => updatePrefs({ guideVocal }),
    setBand: (band) => updatePrefs({ band }),
    setClick: (click) => updatePrefs({ click }),
    setCountIn: (countIn) => updatePrefs({ countIn }),
    backingAudio,
    backingOffsetMs,
    backingVolume,
    loadBackingAudio,
    clearBackingAudio,
    setBackingOffsetMs,
    setBackingVolume,
    hud,
    highwayData,
    summary,
    dismissSummary: () => setSummary(null),
    practiceWeakPhrase: (phraseIndex) => {
      setSummary(null);
      setLoopPhrase(phraseIndex);
    },
    history,
  };
}
