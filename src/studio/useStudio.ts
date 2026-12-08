import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InputApi } from "../listen/useInput";
import { clampToolBpm } from "../tools/timing";
import { exportStudioProject, isM4aEncodingSupported, triggerAudioDownload } from "./encode";
import { StudioAudioEngine, type LiveInputMeter, type StudioTrackPlayback } from "./engine";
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

  const audioCacheRef = useRef(new Map<string, { sampleRate: number; samples: Float32Array }>());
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
    const stream = listening ? input.stream?.() ?? null : null;
    if (!stream) {
      engine.detachInputStream();
      return;
    }
    void engine.attachInputStream(stream);
  }, [engine, listening, input]);

  // Clean up on unmount.
  useEffect(() => {
    return () => {
      engine.dispose();
    };
  }, [engine]);

  // Preload active project's track PCM into memory for instant playback & export.
  useEffect(() => {
    if (!activeProject) return;
    let alive = true;
    void loadStudioProjectAudio(activeProject).then((loaded) => {
      if (!alive) return;
      for (const [trackId, data] of loaded) audioCacheRef.current.set(trackId, data);
    });
    return () => { alive = false; };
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

  const ensureAudioLoaded = useCallback(async (meta: StudioRecordingMeta) => {
    const missing = meta.tracks.some((t) => !audioCacheRef.current.has(t.id));
    if (missing) {
      const loaded = await loadStudioProjectAudio(meta);
      for (const [k, v] of loaded) audioCacheRef.current.set(k, v);
    }
    const map = new Map<string, { sampleRate: number; samples: Float32Array }>();
    for (const t of meta.tracks) {
      const found = audioCacheRef.current.get(t.id);
      if (found) map.set(t.id, found);
    }
    return map;
  }, []);

  const playFrom = useCallback(async (meta: StudioRecordingMeta, fromS: number) => {
    setError("");
    const audioMap = await ensureAudioLoaded(meta);
    const { startS, endS } = effectiveTrimBounds(meta);
    if (endS <= startS) return;
    const clampedFrom = fromS >= endS - 0.05 || fromS < startS ? startS : fromS;
    const playable: StudioTrackPlayback[] = [];
    for (const t of meta.tracks) {
      const a = audioMap.get(t.id);
      if (!a) continue;
      playable.push({
        id: t.id,
        samples: a.samples,
        sampleRate: a.sampleRate,
        offsetS: t.offsetS,
        volume: t.volume,
        pan: t.pan,
        tone: t.tone,
        muted: t.muted,
      });
    }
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
  }, [engine, ensureAudioLoaded]);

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

  const beginLiveCapture = useCallback(async (mode: "new" | "overdub") => {
    const current = projectsRef.current.find((p) => p.id === activeIdRef.current) ?? null;
    recordModeRef.current = mode;
    setPhase("recording");
    engine.beginCapture();
    if (clickEnabled) engine.startClick(bpm, 4);

    if (mode === "overdub" && current && current.tracks.length > 0) {
      const { startS, endS } = effectiveTrimBounds(current);
      overdubStartSRef.current = startS;
      const audioMap = await ensureAudioLoaded(current);
      const playable: StudioTrackPlayback[] = [];
      for (const t of current.tracks) {
        const a = audioMap.get(t.id);
        if (!a) continue;
        playable.push({
          id: t.id,
          samples: a.samples,
          sampleRate: a.sampleRate,
          offsetS: t.offsetS,
          volume: t.volume,
          pan: t.pan,
          tone: t.tone,
          muted: t.muted,
        });
      }
      if (playable.length > 0) {
        await engine.startPlayback(playable, startS, Math.max(endS, current.durationS), soloRef.current, () => {
          // Backing tracks finished while user can keep recording tail freely.
        });
      }
      setStatusNote(`Overdubbing Track ${current.tracks.length + 1}… press Stop or R when finished.`);
    } else {
      overdubStartSRef.current = 0;
      setStatusNote("Recording… play freely, then press Stop or R.");
    }
  }, [bpm, clickEnabled, engine, ensureAudioLoaded]);

  const startRecording = useCallback((mode: "new" | "overdub" = "new") => {
    setError("");
    if (phaseRef.current === "recording" || phaseRef.current === "count-in") return;
    engine.stopPlayback();
    engine.stopClick();

    void (async () => {
      try {
        await engine.init();
        if (input.status !== "listening" || input.paused) {
          await input.start();
        }
        const stream = input.stream?.() ?? null;
        if (!stream) {
          setError("Enable your microphone or guitar interface first.");
          return;
        }
        const ok = await engine.attachInputStream(stream);
        if (!ok) {
          setError("Could not connect audio input for recording.");
          return;
        }
        if (countInEnabled) {
          setPhase("count-in");
          setCountInBeat(0);
          setStatusNote("Count-in…");
          engine.startCountIn(
            bpm,
            4,
            (b) => setCountInBeat(b),
            () => { void beginLiveCapture(mode); },
          );
        } else {
          await beginLiveCapture(mode);
        }
      } catch (err) {
        setPhase("idle");
        setError(err instanceof Error ? err.message : "Could not start recording.");
      }
    })();
  }, [beginLiveCapture, bpm, countInEnabled, engine, input]);

  const stopRecording = useCallback(() => {
    if (phaseRef.current === "count-in") {
      engine.stopClick();
      setPhase("idle");
      setStatusNote("Count-in cancelled.");
      return;
    }
    if (phaseRef.current !== "recording") return;
    engine.stopPlayback();
    engine.stopClick();

    const mode = recordModeRef.current;
    const compensateSamples = mode === "overdub"
      ? Math.round(engine.estimatedRoundTripS() * engine.sampleRate)
      : 0;
    const { sampleRate, samples } = engine.finishCapture(compensateSamples);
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
      audioCacheRef.current.set(trackId, { sampleRate, samples });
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
      tracks: [track],
    };
    audioCacheRef.current.set(trackId, { sampleRate, samples });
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
    persistMeta({
      ...current,
      durationS: nextDuration,
      trimEndS: Math.min(current.trimEndS || nextDuration, nextDuration),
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
    audioCacheRef.current.delete(trackId);
    void deleteStudioTrackAudio(trackId);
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
    for (const t of target.tracks) audioCacheRef.current.delete(t.id);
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

  const downloadProject = useCallback(async (format: "m4a" | "wav", projectId?: string) => {
    const target = projectsRef.current.find((p) => p.id === (projectId ?? activeIdRef.current));
    if (!target || target.tracks.length === 0) return;
    setError("");
    setExporting(format);
    try {
      const audioMap = await ensureAudioLoaded(target);
      let usedFormat = format;
      let result;
      try {
        result = await exportStudioProject(target, audioMap, format, target.id === activeIdRef.current ? soloRef.current : null);
      } catch (err) {
        if (format === "m4a") {
          usedFormat = "wav";
          result = await exportStudioProject(target, audioMap, "wav", target.id === activeIdRef.current ? soloRef.current : null);
          setM4aSupported(false);
          setStatusNote("M4A encoding unavailable in this browser — downloaded lossless WAV instead.");
        } else {
          throw err;
        }
      }
      const filename = sanitizeFilename(target.title, usedFormat);
      triggerAudioDownload(result.blob, filename);
      if (usedFormat === format) {
        setStatusNote(`Downloaded ${filename} (${(result.byteLength / (1024 * 1024)).toFixed(2)} MB)`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setExporting(null);
    }
  }, [ensureAudioLoaded]);

  const shareProject = useCallback(async (projectId?: string) => {
    const target = projectsRef.current.find((p) => p.id === (projectId ?? activeIdRef.current));
    if (!target || target.tracks.length === 0 || !canShareFiles) return;
    setError("");
    setExporting("share");
    try {
      const audioMap = await ensureAudioLoaded(target);
      const preferred: "m4a" | "wav" = m4aSupported ? "m4a" : "wav";
      const result = await exportStudioProject(target, audioMap, preferred, target.id === activeIdRef.current ? soloRef.current : null);
      const filename = sanitizeFilename(target.title, result.format);
      const file = new File([result.blob], filename, { type: result.mimeType });
      await navigator.share({ title: target.title, files: [file] });
      setStatusNote(`Shared ${filename}`);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Could not open share sheet.");
    } finally {
      setExporting(null);
    }
  }, [canShareFiles, ensureAudioLoaded, m4aSupported]);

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
        audioCacheRef.current.set(trackId, { sampleRate, samples });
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
      audioCacheRef.current.set(trackId, { sampleRate, samples });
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
