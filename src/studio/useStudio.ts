import { downloadBlob } from "../platform/download";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { REMOTE_MIC_DEVICE_ID } from "../listen/remoteMic";
import type { InputApi } from "../listen/useInput";
import { clampToolBpm } from "../tools/timing";
import { exportStudioProject, isM4aEncodingSupported } from "./encode";
import { StudioAudioEngine, type LiveInputMeter, type StudioTrackPlayback, clickBeatS } from "./engine";
import {
  computePeaks,
  defaultRecordingTitle,
  effectiveTrimBounds,
  newStudioId,
  projectDurationS,
  sanitizeFilename,
  type InputChannelMode,
  type StudioRecordingMeta,
  type StudioTone,
  type StudioTrackMeta,
  type WaveformPeak,
} from "./model";
import {
  deleteStudioProject,
  deleteStudioTrackAudio,
  listStudioProjects,
  loadStudioProjectAudio,
  saveStudioProject,
  saveStudioTrackAudio,
} from "./storage";

export type StudioPhase = "idle" | "count-in" | "recording" | "playing";

export interface StudioApi {
  loading: boolean;
  phase: StudioPhase;
  countInBeat: number;
  projects: StudioRecordingMeta[];
  activeProject: StudioRecordingMeta | null;
  soloId: string | null;
  playheadS: number;
  clickEnabled: boolean;
  countInEnabled: boolean;
  bpm: number;
  monitor: boolean;
  channelMode: InputChannelMode;
  m4aSupported: boolean;
  canShareFiles: boolean;
  exporting: "m4a" | "wav" | "share" | null;
  statusNote: string;
  error: string;
  getLiveMeter(): LiveInputMeter;
  getLivePeaks(): readonly WaveformPeak[];
  getLiveElapsedS(): number;
  getPlayheadS(): number;
  selectProject(id: string | null): void;
  startNewProject(): void;
  startRecording(mode?: "new" | "overdub"): void;
  stopRecording(): void;
  togglePlayPause(): void;
  stopPlayback(): void;
  seekTo(seconds: number): void;
  renameProject(title: string): void;
  setTrim(trimStartS: number, trimEndS: number): void;
  resetTrim(): void;
  toggleNormalize(): void;
  updateTrack(trackId: string, patch: { name?: string; volume?: number; pan?: number; tone?: StudioTone; muted?: boolean; offsetS?: number }): void;
  toggleSolo(trackId: string): void;
  removeTrack(trackId: string): void;
  deleteProject(id: string): void;
  downloadProject(format: "m4a" | "wav", projectId?: string): Promise<void>;
  shareProject(projectId?: string): Promise<void>;
  importFile(file: File, target?: "new" | "track"): Promise<void>;
  setClickEnabled(on: boolean): void;
  setCountInEnabled(on: boolean): void;
  setBpm(bpm: number): void;
  toggleMonitor(): void;
  setChannelMode(mode: InputChannelMode): void;
}

export function useStudio(input: InputApi, initialBpm = 96): StudioApi {
  const engineRef = useRef<StudioAudioEngine | null>(null);
  if (!engineRef.current) engineRef.current = new StudioAudioEngine();
  const engine = engineRef.current;

  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<StudioRecordingMeta[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [phase, setPhase] = useState<StudioPhase>("idle");
  const [countInBeat, setCountInBeat] = useState(0);
  const [soloId, setSoloId] = useState<string | null>(null);
  const [playheadS, setPlayheadS] = useState(0);
  const [clickEnabled, setClickEnabled] = useState(false);
  const [countInEnabled, setCountInEnabled] = useState(false);
  const [bpm, setBpmState] = useState(() => clampToolBpm(initialBpm));
  const [monitor, setMonitor] = useState(false);
  const [channelMode, setChannelModeState] = useState<InputChannelMode>("auto");
  const [m4aSupported, setM4aSupported] = useState(true);
  const [exporting, setExporting] = useState<"m4a" | "wav" | "share" | null>(null);
  const [statusNote, setStatusNote] = useState("Ready to record. Hit Record or press R.");
  const [error, setError] = useState("");

  const recordModeRef = useRef<"new" | "overdub">("new");
  const overdubStartSRef = useRef(0);
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  const projectsRef = useRef<StudioRecordingMeta[]>([]);
  projectsRef.current = projects;
  const phaseRef = useRef<StudioPhase>("idle");
  phaseRef.current = phase;
  const soloRef = useRef<string | null>(null);
  soloRef.current = soloId;

  const activeProject = useMemo(
    () => (activeId ? projects.find((p) => p.id === activeId) ?? null : null),
    [projects, activeId],
  );

  const canShareFiles = useMemo(() => {
    if (typeof navigator === "undefined" || typeof navigator.share !== "function" || typeof navigator.canShare !== "function") {
      return false;
    }
    try {
      const probe = new File([new Uint8Array(4)], "probe.m4a", { type: "audio/mp4" });
      return navigator.canShare({ files: [probe] });
    } catch {
      return false;
    }
  }, []);

  // Load saved library & probe M4A support on mount.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [list, m4a] = await Promise.all([listStudioProjects(), isM4aEncodingSupported()]);
      if (!alive) return;
      setM4aSupported(m4a);
      setProjects(list);
      if (list.length > 0) {
        setActiveId(list[0].id);
        setPlayheadS(effectiveTrimBounds(list[0]).startS);
        setStatusNote(`${list.length} saved recording${list.length === 1 ? "" : "s"}`);
      }
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Attach Piekey's shared MediaStream whenever listening.
  const listening = input.status === "listening" && !input.paused;
  useEffect(() => {
    engine.setInputBoost(input.deviceId === REMOTE_MIC_DEVICE_ID ? 2.8 : 1);
  }, [engine, input.deviceId]);
  useEffect(() => {
    const stream = listening ? input.stream?.() ?? null : null;
    if (!stream) {
      engine.detachInputStream();
      return;
    }
    void engine.attachInputStream(stream);
  }, [engine, listening, input]);

  // Clean up on unmount.
  const recordGenRef = useRef(0);
  const startingRecordRef = useRef(false);
  useEffect(() => {
    return () => {
      recordGenRef.current++;
      startingRecordRef.current = false;
      engine.dispose();
    };
  }, [engine]);

  // Preload active project's track PCM into memory for instant playback & export.
  useEffect(() => {
    if (!activeProject) return;
    void loadStudioProjectAudio(activeProject);
  }, [activeProject]);

  const persistMeta = useCallback((next: StudioRecordingMeta) => {
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === next.id);
      const updated = exists ? prev.map((p) => (p.id === next.id ? next : p)) : [next, ...prev];
      return updated.sort((a, b) => b.createdAt - a.createdAt);
    });
    void saveStudioProject(next);
  }, []);

  const stopPlayback = useCallback(() => {
    engine.stopPlayback();
    engine.stopClick();
    if (phaseRef.current === "playing") {
      setPlayheadS(engine.getPlayheadS());
      setPhase("idle");
    }
  }, [engine]);

  const playableTracks = useCallback(async (meta: StudioRecordingMeta): Promise<StudioTrackPlayback[]> => {
    const audio = await loadStudioProjectAudio(meta);
    return meta.tracks.flatMap(({ id, offsetS, volume, pan, tone, muted }) => {
      const found = audio.get(id);
      return found ? [{ id, samples: found.samples, sampleRate: found.sampleRate, offsetS, volume, pan, tone, muted }] : [];
    });
  }, []);

  const playFrom = useCallback(async (meta: StudioRecordingMeta, fromS: number) => {
    setError("");
    const playable = await playableTracks(meta);
    const { startS, endS } = effectiveTrimBounds(meta);
    if (endS <= startS) return;
    const clampedFrom = fromS >= endS - 0.05 || fromS < startS ? startS : fromS;
    if (playable.length === 0) {
      setError("Audio data for this recording is unavailable.");
      return;
    }
    setPlayheadS(clampedFrom);
    setPhase("playing");
    await engine.startPlayback(playable, clampedFrom, endS, soloRef.current, () => {
      setPlayheadS(startS);
      setPhase("idle");
    });
  }, [engine, playableTracks]);

  const togglePlayPause = useCallback(() => {
    if (phaseRef.current === "recording" || phaseRef.current === "count-in") return;
    if (phaseRef.current === "playing") {
      const at = engine.getPlayheadS();
      engine.stopPlayback();
      setPlayheadS(at);
      setPhase("idle");
      return;
    }
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current);
    if (!current || current.tracks.length === 0) return;
    void playFrom(current, playheadS);
  }, [engine, playFrom, playheadS]);

  const seekTo = useCallback((seconds: number) => {
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current);
    if (!current) return;
    const clamped = Math.max(0, Math.min(current.durationS, seconds));
    setPlayheadS(clamped);
    if (phaseRef.current === "playing") {
      void playFrom(current, clamped);
    }
  }, [playFrom]);

  /**
   * Everything a take is played to, booked on the audio clock in one go: the tracks so far and the click, whose
   * Beat 1 is theirs. `beatOneAtS` is where the count-in leads to; without one, recording starts at once.
   */
  const bookBacking = useCallback(async (backing: StudioRecordingMeta | null, playable: StudioTrackPlayback[], beatOneAtS: number | null, gen: number) => {
    const beatS = clickBeatS(bpm);
    const { startS, endS } = backing ? effectiveTrimBounds(backing) : { startS: 0, endS: 0 };
    // How far into the music the first beat after the trim lies, and which beat of its bar that is
    const beatsIn = Math.ceil((startS - (backing?.beatOneS ?? startS)) / beatS - 1e-6);
    const untilBeat = Math.max(0, (backing?.beatOneS ?? startS) + beatsIn * beatS - startS);
    const at = beatOneAtS ?? engine.clockS + 0.15 + untilBeat;
    overdubStartSRef.current = startS;
    if (backing && playable.length > 0)
      await engine.startPlayback(playable, startS, Math.max(endS, backing.durationS), soloRef.current, () => {
        // Backing tracks finished while user can keep recording tail freely.
      }, at - untilBeat);
    if (gen !== recordGenRef.current) return;
    if (clickEnabled) engine.startClick(bpm, 4, at, ((beatsIn % 4) + 4) % 4);
  }, [bpm, clickEnabled, engine]);

  const beginLiveCapture = useCallback((mode: "new" | "overdub", tracks: number) => {
    recordModeRef.current = mode;
    setPhase("recording");
    engine.beginCapture();
    setStatusNote(mode === "overdub" && tracks > 0
      ? `Overdubbing Track ${tracks + 1}… press Stop or R when finished.`
      : "Recording… play freely, then press Stop or R.");
  }, [engine]);

  const startRecording = useCallback((mode: "new" | "overdub" = "new") => {
    setError("");
    if (startingRecordRef.current || phaseRef.current === "recording" || phaseRef.current === "count-in") return;
    startingRecordRef.current = true;
    const gen = ++recordGenRef.current;
    engine.stopPlayback();
    engine.stopClick();

    void (async () => {
      try {
        await engine.init();
        if (gen !== recordGenRef.current) return;
        if (input.status !== "listening" || input.paused) {
          await input.start();
          if (gen !== recordGenRef.current) return;
        }
        const stream = input.stream?.() ?? null;
        if (!stream) {
          setError("Enable your microphone or guitar interface first.");
          return;
        }
        const ok = await engine.attachInputStream(stream);
        if (gen !== recordGenRef.current) return;
        if (!ok) {
          setError("Could not connect audio input for recording.");
          return;
        }
        // Loaded before anything is counted: reading long tracks takes longer than a beat
        const current = projectsRef.current.find((p) => p.id === activeIdRef.current) ?? null;
        const backing = mode === "overdub" && current && current.tracks.length > 0 ? current : null;
        const playable = backing ? await playableTracks(backing) : [];
        if (gen !== recordGenRef.current) return;
        const tracks = backing?.tracks.length ?? 0;
        if (countInEnabled) {
          setPhase("count-in");
          setCountInBeat(0);
          setStatusNote("Count-in…");
          const beatOneAtS = engine.startCountIn(bpm, 4, (b) => setCountInBeat(b), () => {
            if (gen === recordGenRef.current) beginLiveCapture(mode, tracks);
          });
          await bookBacking(backing, playable, beatOneAtS, gen);
        } else {
          beginLiveCapture(mode, tracks);
          await bookBacking(backing, playable, null, gen);
        }
      } catch (err) {
        if (gen !== recordGenRef.current) return;
        setPhase("idle");
        setError(err instanceof Error ? err.message : "Could not start recording.");
      } finally {
        if (gen === recordGenRef.current) startingRecordRef.current = false;
      }
    })();
  }, [beginLiveCapture, bookBacking, playableTracks, bpm, countInEnabled, engine, input]);

  const stopRecording = useCallback(() => {
    recordGenRef.current++;
    startingRecordRef.current = false;
    if (phaseRef.current === "count-in") {
      engine.stopPlayback();
      engine.stopClick();
      setPhase("idle");
      setStatusNote("Count-in cancelled.");
      return;
    }
    if (phaseRef.current !== "recording") return;
    engine.stopPlayback();
    engine.stopClick();

    const mode = recordModeRef.current;
    const { sampleRate, samples, beatOneS } = engine.finishCapture(mode === "overdub");
    setPhase("idle");

    if (samples.length < Math.round(sampleRate * 0.15)) {
      setStatusNote("Recording was too short to save.");
      return;
    }

    const now = Date.now();
    const durationS = samples.length / sampleRate;
    const peaks = computePeaks(samples, 260);
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current) ?? null;

    if (mode === "overdub" && current) {
      const trackId = newStudioId("trk");
      const newTrack: StudioTrackMeta = {
        id: trackId,
        name: `Track ${current.tracks.length + 1}`,
        createdAt: now,
        sampleRate,
        durationS,
        offsetS: overdubStartSRef.current,
        volume: 1,
        pan: current.tracks.length === 1 ? 0.18 : current.tracks.length === 2 ? -0.18 : 0,
        tone: "clean",
        muted: false,
        peaks,
      };
      const tracks = [...current.tracks, newTrack];
      const nextDuration = projectDurationS(tracks);
      const nextMeta: StudioRecordingMeta = {
        ...current,
        updatedAt: now,
        durationS: nextDuration,
        trimEndS: current.trimEndS >= current.durationS - 0.05 ? nextDuration : Math.min(current.trimEndS, nextDuration),
        tracks,
      };
      persistMeta(nextMeta);
      void saveStudioTrackAudio(nextMeta.id, trackId, sampleRate, samples);
      setPlayheadS(effectiveTrimBounds(nextMeta).startS);
      setStatusNote(`Saved ${newTrack.name} (${durationS.toFixed(1)}s).`);
      return;
    }

    // Create a brand new saved recording project.
    const projectId = newStudioId("rec");
    const trackId = newStudioId("trk");
    const track: StudioTrackMeta = {
      id: trackId,
      name: "Guitar",
      createdAt: now,
      sampleRate,
      durationS,
      offsetS: 0,
      volume: 1,
      pan: 0,
      tone: "clean",
      muted: false,
      peaks,
    };
    const meta: StudioRecordingMeta = {
      id: projectId,
      title: defaultRecordingTitle(now),
      createdAt: now,
      updatedAt: now,
      sampleRate,
      durationS,
      trimStartS: 0,
      trimEndS: durationS,
      normalize: true,
      bpm: clickEnabled ? bpm : null,
      ...(clickEnabled && beatOneS !== undefined ? { beatOneS } : {}),
      tracks: [track],
    };
    setActiveId(projectId);
    setSoloId(null);
    setPlayheadS(0);
    persistMeta(meta);
    void saveStudioTrackAudio(projectId, trackId, sampleRate, samples);
    setStatusNote(`Saved "${meta.title}" — ready to listen or download.`);
  }, [bpm, clickEnabled, engine, persistMeta]);

  const selectProject = useCallback((id: string | null) => {
    if (phaseRef.current === "recording" || phaseRef.current === "count-in") return;
    stopPlayback();
    setSoloId(null);
    setActiveId(id);
    const target = id ? projectsRef.current.find((p) => p.id === id) ?? null : null;
    setPlayheadS(target ? effectiveTrimBounds(target).startS : 0);
    setError("");
  }, [stopPlayback]);

  const startNewProject = useCallback(() => {
    if (phaseRef.current === "recording" || phaseRef.current === "count-in") return;
    stopPlayback();
    setSoloId(null);
    setActiveId(null);
    setPlayheadS(0);
    setStatusNote("New blank take — hit Record or press R.");
    setError("");
  }, [stopPlayback]);

  const renameProject = useCallback((title: string) => {
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current);
    if (!current) return;
    const clean = title.trim() || defaultRecordingTitle(current.createdAt);
    if (clean === current.title) return;
    persistMeta({ ...current, title: clean, updatedAt: Date.now() });
  }, [persistMeta]);

  const setTrim = useCallback((trimStartS: number, trimEndS: number) => {
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current);
    if (!current) return;
    const dur = current.durationS;
    const minSpan = Math.min(0.25, dur);
    const start = Math.max(0, Math.min(dur - minSpan, trimStartS));
    const end = Math.max(start + minSpan, Math.min(dur, trimEndS));
    const next: StudioRecordingMeta = {
      ...current,
      trimStartS: Math.round(start * 100) / 100,
      trimEndS: Math.round(end * 100) / 100,
      updatedAt: Date.now(),
    };
    persistMeta(next);
    setPlayheadS((prev) => Math.max(next.trimStartS, Math.min(next.trimEndS, prev)));
  }, [persistMeta]);

  const resetTrim = useCallback(() => {
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current);
    if (!current) return;
    persistMeta({ ...current, trimStartS: 0, trimEndS: current.durationS, updatedAt: Date.now() });
  }, [persistMeta]);

  const toggleNormalize = useCallback(() => {
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current);
    if (!current) return;
    persistMeta({ ...current, normalize: !current.normalize, updatedAt: Date.now() });
  }, [persistMeta]);

  const updateTrack = useCallback((
    trackId: string,
    patch: { name?: string; volume?: number; pan?: number; tone?: StudioTone; muted?: boolean; offsetS?: number },
  ) => {
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current);
    if (!current) return;
    const tracks = current.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t));
    const nextDuration = projectDurationS(tracks);
    const untrimmed = !current.trimEndS || current.trimEndS >= current.durationS - 0.05;
    persistMeta({
      ...current,
      durationS: nextDuration,
      trimEndS: untrimmed ? nextDuration : Math.min(current.trimEndS, nextDuration),
      tracks,
      updatedAt: Date.now(),
    });
    engine.updateLiveTrack(trackId, patch);
  }, [engine, persistMeta]);

  const toggleSolo = useCallback((trackId: string) => {
    const next = soloRef.current === trackId ? null : trackId;
    setSoloId(next);
    engine.setLiveSolo(next);
  }, [engine]);

  const removeTrack = useCallback((trackId: string) => {
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current);
    if (!current) return;
    stopPlayback();
    const remaining = current.tracks.filter((t) => t.id !== trackId);
    void deleteStudioTrackAudio(current.id, trackId);
    if (remaining.length === 0) {
      void deleteStudioProject(current);
      setProjects((prev) => prev.filter((p) => p.id !== current.id));
      setActiveId(null);
      setSoloId(null);
      setPlayheadS(0);
      setStatusNote("Recording removed.");
      return;
    }
    const nextDuration = projectDurationS(remaining);
    if (soloRef.current === trackId) setSoloId(null);
    persistMeta({
      ...current,
      durationS: nextDuration,
      trimStartS: Math.min(current.trimStartS, Math.max(0, nextDuration - 0.1)),
      trimEndS: Math.min(current.trimEndS || nextDuration, nextDuration),
      tracks: remaining,
      updatedAt: Date.now(),
    });
  }, [persistMeta, stopPlayback]);

  const deleteProject = useCallback((id: string) => {
    const target = projectsRef.current.find((p) => p.id === id);
    if (!target) return;
    if (activeIdRef.current === id) stopPlayback();
    setProjects((prev) => {
      const next = prev.filter((p) => p.id !== id);
      if (activeIdRef.current === id) {
        const fallback = next[0] ?? null;
        setActiveId(fallback?.id ?? null);
        setPlayheadS(fallback ? effectiveTrimBounds(fallback).startS : 0);
      }
      return next;
    });
    setSoloId(null);
    void deleteStudioProject(target);
    setStatusNote(`Deleted "${target.title}".`);
  }, [stopPlayback]);

  /** The file asked for, or a WAV where this browser turns out not to encode the smaller one. */
  const exportOrWav = useCallback(async (target: StudioRecordingMeta, format: "m4a" | "wav") => {
    const audioMap = await loadStudioProjectAudio(target);
    const solo = target.id === activeIdRef.current ? soloRef.current : null;
    let result;
    try {
      result = await exportStudioProject(target, audioMap, format, solo);
    } catch (err) {
      if (format !== "m4a") throw err;
      result = await exportStudioProject(target, audioMap, "wav", solo);
      setM4aSupported(false);
    }
    return { result, filename: sanitizeFilename(target.title, result.format) };
  }, []);

  const downloadProject = useCallback(async (format: "m4a" | "wav", projectId?: string) => {
    const target = projectsRef.current.find((p) => p.id === (projectId ?? activeIdRef.current));
    if (!target || target.tracks.length === 0) return;
    setError("");
    setExporting(format);
    try {
      const { result, filename } = await exportOrWav(target, format);
      downloadBlob(result.blob, filename);
      setStatusNote(result.format === format
        ? `Downloaded ${filename} (${(result.byteLength / (1024 * 1024)).toFixed(2)} MB)`
        : "M4A encoding unavailable in this browser — downloaded lossless WAV instead.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setExporting(null);
    }
  }, [exportOrWav]);

  const shareProject = useCallback(async (projectId?: string) => {
    const target = projectsRef.current.find((p) => p.id === (projectId ?? activeIdRef.current));
    if (!target || target.tracks.length === 0 || !canShareFiles) return;
    setError("");
    setExporting("share");
    try {
      const { result, filename } = await exportOrWav(target, m4aSupported ? "m4a" : "wav");
      const file = new File([result.blob], filename, { type: result.mimeType });
      await navigator.share({ title: target.title, files: [file] });
      setStatusNote(`Shared ${filename}`);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Could not open share sheet.");
    } finally {
      setExporting(null);
    }
  }, [canShareFiles, exportOrWav, m4aSupported]);

  const importFile = useCallback(async (file: File, target: "new" | "track" = "new") => {
    setError("");
    try {
      const { sampleRate, samples } = await engine.decodeAudioFile(file);
      if (samples.length === 0) throw new Error("Audio file appears empty.");
      const now = Date.now();
      const durationS = samples.length / sampleRate;
      const peaks = computePeaks(samples, 260);
      const cleanName = file.name.replace(/\.[^.]+$/, "").trim() || "Imported audio";
      const current = projectsRef.current.find((p) => p.id === activeIdRef.current) ?? null;

      if (target === "track" && current) {
        const trackId = newStudioId("trk");
        const newTrack: StudioTrackMeta = {
          id: trackId,
          name: cleanName.slice(0, 32),
          createdAt: now,
          sampleRate,
          durationS,
          offsetS: 0,
          volume: 0.9,
          pan: 0,
          tone: "raw",
          muted: false,
          peaks,
        };
        const tracks = [...current.tracks, newTrack];
        const nextDuration = projectDurationS(tracks);
        const nextMeta: StudioRecordingMeta = {
          ...current,
          updatedAt: now,
          durationS: nextDuration,
          trimEndS: Math.max(current.trimEndS, nextDuration),
          tracks,
        };
        persistMeta(nextMeta);
        void saveStudioTrackAudio(nextMeta.id, trackId, sampleRate, samples);
        setStatusNote(`Added track "${newTrack.name}".`);
        return;
      }

      const projectId = newStudioId("rec");
      const trackId = newStudioId("trk");
      const meta: StudioRecordingMeta = {
        id: projectId,
        title: cleanName.slice(0, 64),
        createdAt: now,
        updatedAt: now,
        sampleRate,
        durationS,
        trimStartS: 0,
        trimEndS: durationS,
        normalize: false,
        bpm: null,
        tracks: [{
          id: trackId,
          name: "Track 1",
          createdAt: now,
          sampleRate,
          durationS,
          offsetS: 0,
          volume: 1,
          pan: 0,
          tone: "raw",
          muted: false,
          peaks,
        }],
      };
      setActiveId(projectId);
      setSoloId(null);
      setPlayheadS(0);
      persistMeta(meta);
      void saveStudioTrackAudio(projectId, trackId, sampleRate, samples);
      setStatusNote(`Imported "${meta.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import that audio file.");
    }
  }, [engine, persistMeta]);

  const setBpm = useCallback((next: number) => {
    setBpmState(clampToolBpm(next));
  }, []);

  const toggleMonitor = useCallback(() => {
    setMonitor((prev) => {
      const next = !prev;
      engine.setMonitor(next);
      return next;
    });
  }, [engine]);

  const setChannelMode = useCallback((mode: InputChannelMode) => {
    setChannelModeState(mode);
    engine.setChannelMode(mode);
  }, [engine]);

  return {
    loading,
    phase,
    countInBeat,
    projects,
    activeProject,
    soloId,
    playheadS,
    clickEnabled,
    countInEnabled,
    bpm,
    monitor,
    channelMode,
    m4aSupported,
    canShareFiles,
    exporting,
    statusNote,
    error,
    getLiveMeter: () => engine.getLiveMeter(),
    getLivePeaks: () => engine.getLivePeaks(),
    getLiveElapsedS: () => engine.getCapturedDurationS(),
    getPlayheadS: () => engine.getPlayheadS(),
    selectProject,
    startNewProject,
    startRecording,
    stopRecording,
    togglePlayPause,
    stopPlayback,
    seekTo,
    renameProject,
    setTrim,
    resetTrim,
    toggleNormalize,
    updateTrack,
    toggleSolo,
    removeTrack,
    deleteProject,
    downloadProject,
    shareProject,
    importFile,
    setClickEnabled,
    setCountInEnabled,
    setBpm,
    toggleMonitor,
    setChannelMode,
  };
}
