import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Glyph } from "../components/Glyph";
import { InputBar } from "../components/InputBar";
import { claimSpace, isSpaceKey, isTextEntryTarget } from "../components/keyboard";
import { PracticeAtmosphere } from "../components/PracticeAtmosphere";
import type { InputApi } from "../listen/useInput";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { PoolRoom } from "../pool/PoolRoom";
import { useRoomRender } from "../pool/mode";
import { MAX_TOOL_BPM, MIN_TOOL_BPM } from "../tools/timing";
import {
  effectiveTrimBounds,
  estimateExportBytes,
  formatByteSize,
  formatRelativeDate,
  formatStudioTime,
  needsStereoExport,
  sanitizeFilename,
  STUDIO_TONE_ORDER,
  STUDIO_TONES,
  type InputChannelMode,
  type StudioTone,
  type StudioTrackMeta,
  type WaveformPeak,
} from "./model";
import { useStudio } from "./useStudio";
import "../song/song.css";
import "../tools/tools.css";
import "./studio.css";

interface StudioRoomProps {
  input: InputApi;
  onClose(): void;
  initialBpm?: number;
}

/** Standalone Recording Studio wrapped in Piekey's exclusive practice window & pool boundary. */
export function StudioView(props: StudioRoomProps) {
  return (
    <PracticeWindowBoundary onExit={props.onClose}>
      <PoolRoom input={props.input}>
        <StudioRoom {...props} />
      </PoolRoom>
    </PracticeWindowBoundary>
  );
}

function buildWavePath(peaks: readonly WaveformPeak[], width = 1000, height = 72): string {
  if (peaks.length === 0) return "";
  const mid = height / 2;
  const amp = mid - 4;
  const step = width / peaks.length;
  const upper: string[] = [];
  const lower: string[] = [];
  for (let i = 0; i < peaks.length; i++) {
    const x = (i + 0.5) * step;
    const hi = Math.max(0.025, Math.min(1, peaks[i].max));
    const lo = Math.max(0.025, Math.min(1, Math.abs(peaks[i].min)));
    upper.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${(mid - hi * amp).toFixed(1)}`);
    lower.unshift(`L${x.toFixed(1)},${(mid + lo * amp).toFixed(1)}`);
  }
  return `${upper.join(" ")} ${lower.join(" ")} Z`;
}

function formatPan(pan: number): string {
  if (Math.abs(pan) < 0.04) return "C";
  const pct = Math.round(Math.abs(pan) * 100);
  return pan < 0 ? `${pct}L` : `${pct}R`;
}

function TrackLane({
  track,
  index,
  projectDurationS,
  trimStartS,
  trimEndS,
  soloed,
  canDelete,
  registerCursor,
  onSeek,
  onUpdate,
  onSolo,
  onRemove,
}: {
  track: StudioTrackMeta;
  index: number;
  projectDurationS: number;
  trimStartS: number;
  trimEndS: number;
  soloed: boolean;
  canDelete: boolean;
  registerCursor(id: string, el: HTMLDivElement | null): void;
  onSeek(seconds: number): void;
  onUpdate(patch: { name?: string; volume?: number; pan?: number; tone?: StudioTone; muted?: boolean }): void;
  onSolo(): void;
  onRemove(): void;
}) {
  const wavePath = useMemo(() => buildWavePath(track.peaks), [track.peaks]);
  const safeDur = Math.max(0.01, projectDurationS);
  const clipLeftPct = Math.min(100, (Math.max(0, track.offsetS) / safeDur) * 100);
  const clipWidthPct = Math.max(1, Math.min(100 - clipLeftPct, (track.durationS / safeDur) * 100));
  const trimLeftPct = (trimStartS / safeDur) * 100;
  const trimRightPct = Math.max(0, 100 - (trimEndS / safeDur) * 100);

  const handleWaveClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    onSeek(frac * safeDur);
  };

  return (
    <article className={`st-track ${track.muted ? "is-muted" : ""} ${soloed ? "is-solo" : ""}`} data-pool="calm">
      <div className="st-track-head">
        <div className="st-track-title">
          <span className="st-track-num">{index + 1}</span>
          <strong>{track.name}</strong>
          <span className="st-track-dur">{formatStudioTime(track.durationS, true)}</span>
        </div>
        <div className="st-track-tones" role="group" aria-label={`Tone for ${track.name}`}>
          {STUDIO_TONE_ORDER.map((toneId) => (
            <button
              key={toneId}
              type="button"
              className={`st-tone-btn ${track.tone === toneId ? "is-on" : ""}`}
              aria-pressed={track.tone === toneId}
              title={STUDIO_TONES[toneId].hint}
              onClick={() => onUpdate({ tone: toneId })}
            >
              {STUDIO_TONES[toneId].label}
            </button>
          ))}
        </div>
        <div className="st-track-actions">
          <button
            type="button"
            className={`st-mini-btn ${track.muted ? "is-mute-on" : ""}`}
            aria-pressed={track.muted}
            title={`Mute ${track.name}`}
            onClick={() => onUpdate({ muted: !track.muted })}
          >
            M
          </button>
          <button
            type="button"
            className={`st-mini-btn ${soloed ? "is-solo-on" : ""}`}
            aria-pressed={soloed}
            title={`Solo ${track.name}`}
            onClick={onSolo}
          >
            S
          </button>
          {canDelete ? (
            <button
              type="button"
              className="st-mini-btn st-mini-del"
              aria-label={`Remove ${track.name}`}
              title={`Remove ${track.name}`}
              onClick={onRemove}
            >
              <Glyph name="close" size={12} />
            </button>
          ) : null}
        </div>
      </div>

      <div
        className="st-wave-wrap"
        role="slider"
        tabIndex={0}
        aria-label={`${track.name} timeline`}
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDur * 10) / 10}
        aria-valuenow={Math.round(trimStartS * 10) / 10}
        onClick={handleWaveClick}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") { e.preventDefault(); onSeek(Math.max(0, trimStartS)); }
          if (e.key === "ArrowRight") { e.preventDefault(); onSeek(trimEndS); }
        }}
      >
        <div className="st-wave-clip" style={{ left: `${clipLeftPct}%`, width: `${clipWidthPct}%` }}>
          <svg className="st-wave-svg" viewBox="0 0 1000 72" preserveAspectRatio="none" aria-hidden="true">
            <line className="st-wave-axis" x1="0" y1="36" x2="1000" y2="36" />
            {wavePath ? <path className="st-wave-fill" d={wavePath} /> : null}
          </svg>
        </div>
        {trimLeftPct > 0.2 ? <div className="st-trim-mask is-left" style={{ width: `${trimLeftPct}%` }} aria-hidden="true" /> : null}
        {trimRightPct > 0.2 ? <div className="st-trim-mask is-right" style={{ width: `${trimRightPct}%` }} aria-hidden="true" /> : null}
        <div className="st-playhead" ref={(el) => registerCursor(track.id, el)} aria-hidden="true" />
      </div>

      <div className="st-track-mixer">
        <label className="st-slider">
          <span>Vol</span>
          <input
            type="range"
            min={0}
            max={150}
            value={Math.round(track.volume * 100)}
            aria-label={`${track.name} volume`}
            onChange={(e) => onUpdate({ volume: Number(e.currentTarget.value) / 100 })}
          />
          <em>{Math.round(track.volume * 100)}%</em>
        </label>
        <label className="st-slider">
          <span>Pan</span>
          <input
            type="range"
            min={-100}
            max={100}
            value={Math.round(track.pan * 100)}
            aria-label={`${track.name} stereo pan`}
            onChange={(e) => onUpdate({ pan: Number(e.currentTarget.value) / 100 })}
          />
          <em>{formatPan(track.pan)}</em>
        </label>
      </div>
    </article>
  );
}

/** Recording Studio room — mounts standalone (`StudioView`) or inside `SongCoach`. */
export function StudioRoom({ input, onClose, initialBpm = 96 }: StudioRoomProps) {
  const studio = useStudio(input, initialBpm);
  const render = useRoomRender();
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [liveWavePath, setLiveWavePath] = useState("");
  const importNewInputRef = useRef<HTMLInputElement>(null);
  const importTrackInputRef = useRef<HTMLInputElement>(null);

  // Direct DOM refs for 60 fps level meter, timecode & playhead cursors (zero React re-renders per frame).
  const meterFillRef = useRef<HTMLSpanElement>(null);
  const meterClipRef = useRef<HTMLSpanElement>(null);
  const timecodeRef = useRef<HTMLSpanElement>(null);
  const cursorsRef = useRef(new Map<string, HTMLDivElement>());

  const registerCursor = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) cursorsRef.current.set(id, el);
    else cursorsRef.current.delete(id);
  }, []);

  const active = studio.activeProject;
  const trim = useMemo(
    () => (active ? effectiveTrimBounds(active) : { startS: 0, endS: 0, spanS: 0 }),
    [active],
  );
  const isTrimmed = active ? (trim.startS > 0.05 || trim.endS < active.durationS - 0.05) : false;

  // Reset inline title draft & delete confirmation when switching recordings.
  useEffect(() => {
    setTitleDraft(null);
    setConfirmDeleteId(null);
  }, [active?.id]);

  // Smooth 60 fps animation loop for live input meter, playhead cursors, and live waveform.
  useEffect(() => {
    let raf = 0;
    let lastWavePaint = 0;
    const tick = (now: number) => {
      const m = studio.getLiveMeter();
      if (meterFillRef.current) {
        const scaled = Math.min(1, Math.pow(Math.max(0, m.rms * 3.8), 0.65));
        meterFillRef.current.style.transform = `scaleX(${scaled.toFixed(3)})`;
      }
      if (meterClipRef.current) {
        meterClipRef.current.classList.toggle("is-hot", m.clipped);
      }

      if (studio.phase === "recording") {
        const elapsed = studio.getLiveElapsedS();
        if (timecodeRef.current) timecodeRef.current.textContent = formatStudioTime(elapsed, true);
        if (now - lastWavePaint > 75) {
          lastWavePaint = now;
          const peaks = studio.getLivePeaks();
          setLiveWavePath(buildWavePath(peaks.slice(-220), 1000, 96));
        }
      } else if (studio.phase === "playing" && active) {
        const at = studio.getPlayheadS();
        const frac = active.durationS > 0 ? Math.max(0, Math.min(1, at / active.durationS)) : 0;
        for (const el of cursorsRef.current.values()) {
          el.style.left = `${(frac * 100).toFixed(2)}%`;
          el.style.opacity = "1";
        }
        if (timecodeRef.current) {
          timecodeRef.current.textContent = `${formatStudioTime(at, true)} / ${formatStudioTime(trim.endS, true)}`;
        }
      } else {
        if (active) {
          const frac = active.durationS > 0 ? Math.max(0, Math.min(1, studio.playheadS / active.durationS)) : 0;
          for (const el of cursorsRef.current.values()) {
            el.style.left = `${(frac * 100).toFixed(2)}%`;
            el.style.opacity = "0.75";
          }
          if (timecodeRef.current) {
            timecodeRef.current.textContent = `${formatStudioTime(studio.playheadS, true)} / ${formatStudioTime(trim.endS, true)}`;
          }
        } else if (timecodeRef.current) {
          timecodeRef.current.textContent = "0:00.0";
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [studio, active, trim.endS]);

  // Keyboard shortcuts: R (record/stop), Space (play/pause), Escape (stop/close).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTextEntryTarget(event.target)) return;
      if (isSpaceKey(event)) {
        claimSpace(event);
        if (studio.phase === "recording" || studio.phase === "count-in") studio.stopRecording();
        else studio.togglePlayPause();
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "r") {
        event.preventDefault();
        if (studio.phase === "recording" || studio.phase === "count-in") studio.stopRecording();
        else studio.startRecording("new");
      } else if (key === "escape") {
        event.preventDefault();
        if (studio.phase === "recording" || studio.phase === "count-in") studio.stopRecording();
        else if (studio.phase === "playing") studio.stopPlayback();
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [studio, onClose]);

  const commitTitle = () => {
    if (titleDraft !== null) {
      studio.renameProject(titleDraft);
      setTitleDraft(null);
    }
  };

  const listening = input.status === "listening" && !input.paused;
  const inputText = input.status === "starting"
    ? "Opening input…"
    : input.paused
      ? "Input paused"
      : listening
        ? "Input ready"
        : input.status === "error"
          ? "Reconnect input"
          : "Input off";

  const exportChannels: 1 | 2 = active && needsStereoExport(active, studio.soloId) ? 2 : 1;
  const estM4a = active ? estimateExportBytes(trim.spanS, "m4a", active.sampleRate, exportChannels) : 0;
  const estWav = active ? estimateExportBytes(trim.spanS, "wav", active.sampleRate, exportChannels) : 0;
  const wavLargeForChat = estWav > 9.5 * 1024 * 1024;
  const primaryExt: "m4a" | "wav" = studio.m4aSupported ? "m4a" : "wav";
  const isRecording = studio.phase === "recording" || studio.phase === "count-in";

  return (
    <main
      tabIndex={-1}
      className={`ss guitar-tools instrument-room studio-room phase-${studio.phase}`}
      role="dialog"
      aria-modal="true"
      aria-label="Recording Studio"
    >
      <PracticeAtmosphere
        input={input}
        warmth={studio.phase === "recording" ? 0.85 : studio.phase === "playing" ? 0.72 : 0.34}
        flow={studio.phase === "playing" ? 0.75 : undefined}
        playing={listening}
      />

      <input
        ref={importNewInputRef}
        type="file"
        accept="audio/*"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (f) void studio.importFile(f, "new");
        }}
      />
      <input
        ref={importTrackInputRef}
        type="file"
        accept="audio/*"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (f) void studio.importFile(f, "track");
        }}
      />

      <div className="guitar-tools-flow studio-flow">
        <div className="st-workspace">
          {/* Left Rail: Saved Recordings Library */}
          <aside className="st-library" data-pool="calm" aria-label="Saved recordings">
            <div className="st-lib-head">
              <div className="st-lib-heading">
                <h2>Recordings</h2>
                <span className="st-lib-count">{studio.projects.length}</span>
              </div>
              <div className="st-lib-head-actions">
                <button
                  type="button"
                  className="st-pill"
                  disabled={isRecording}
                  title="Start a blank recording"
                  onClick={studio.startNewProject}
                >
                  <Glyph name="plus" size={13} />
                  <span>New</span>
                </button>
                <button
                  type="button"
                  className="st-pill"
                  disabled={isRecording}
                  title="Import an existing audio file"
                  onClick={() => importNewInputRef.current?.click()}
                >
                  <span>Import</span>
                </button>
              </div>
            </div>

            {studio.loading ? (
              <p className="st-lib-empty">Loading saved recordings…</p>
            ) : studio.projects.length === 0 ? (
              <div className="st-lib-empty">
                <p>No recordings saved yet.</p>
                <span>Record your guitar here — everything stays stored in this browser until you delete it.</span>
              </div>
            ) : (
              <ul className="st-lib-list">
                {studio.projects.map((proj) => {
                  const selected = proj.id === active?.id;
                  const bounds = effectiveTrimBounds(proj);
                  return (
                    <li key={proj.id} className={`st-lib-item ${selected ? "is-on" : ""}`}>
                      <button
                        type="button"
                        className="st-lib-select"
                        disabled={isRecording}
                        aria-current={selected ? "true" : undefined}
                        onClick={() => studio.selectProject(proj.id)}
                      >
                        <strong className="st-lib-title">{proj.title}</strong>
                        <span className="st-lib-meta">
                          <span>{formatRelativeDate(proj.createdAt)}</span>
                          <span>·</span>
                          <span>{formatStudioTime(bounds.spanS)}</span>
                          {proj.tracks.length > 1 ? <span>· {proj.tracks.length} tracks</span> : null}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="st-lib-dl"
                        disabled={isRecording || studio.exporting !== null}
                        aria-label={`Download ${proj.title}`}
                        title={`Quick download ${sanitizeFilename(proj.title, primaryExt)}`}
                        onClick={() => void studio.downloadProject(primaryExt, proj.id)}
                      >
                        <Glyph name="download" size={14} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          {/* Right Main Stage: Transport, Export Bar, Live Capture & Multi-Track Timeline */}
          <section className="st-stage" aria-label="Recording studio stage">
            {/* Capture & Transport Deck */}
            <div className="st-transport" data-pool="calm">
              <div className="st-transport-primary">
                <button
                  type="button"
                  className={`st-rec-btn ${isRecording ? "is-live" : ""}`}
                  onClick={() => (isRecording ? studio.stopRecording() : studio.startRecording("new"))}
                >
                  <span className="st-rec-dot" aria-hidden="true" />
                  <span>{studio.phase === "count-in" ? `Count-in ${studio.countInBeat + 1}` : studio.phase === "recording" ? "Stop recording" : "Record"}</span>
                  <kbd>R</kbd>
                </button>

                <button
                  type="button"
                  className={`st-play-btn ${studio.phase === "playing" ? "is-on" : ""}`}
                  disabled={isRecording || !active || active.tracks.length === 0}
                  onClick={studio.togglePlayPause}
                >
                  <Glyph name="play" size={14} />
                  <span>{studio.phase === "playing" ? "Pause" : "Play"}</span>
                  <kbd>Space</kbd>
                </button>

                <button
                  type="button"
                  className="st-pill"
                  disabled={isRecording || !active}
                  title="Jump to trim start"
                  onClick={() => studio.seekTo(trim.startS)}
                >
                  Start
                </button>

                <span className="st-timecode" ref={timecodeRef} aria-live="off">0:00.0</span>
              </div>

              <div className="st-transport-tools">
                <div className="st-meter-box" title="Live input level">
                  <span className="st-meter-label">In</span>
                  <span className="st-meter-track" aria-hidden="true">
                    <span className="st-meter-fill" ref={meterFillRef} />
                  </span>
                  <span className="st-meter-clip" ref={meterClipRef} title="Clipping indicator" aria-hidden="true" />
                </div>

                <label className="st-select-pill" title="Interface input channel">
                  <select
                    aria-label="Input channel"
                    value={studio.channelMode}
                    onChange={(e) => studio.setChannelMode(e.currentTarget.value as InputChannelMode)}
                  >
                    <option value="auto">Auto ch</option>
                    <option value="ch1">Input 1</option>
                    <option value="ch2">Input 2</option>
                    <option value="sum">Mix 1+2</option>
                  </select>
                </label>

                <button
                  type="button"
                  className={`st-pill ${studio.clickEnabled ? "is-on" : ""}`}
                  aria-pressed={studio.clickEnabled}
                  title="Metronome click in your headphones/speakers only — never mixed into the recording"
                  onClick={() => studio.setClickEnabled(!studio.clickEnabled)}
                >
                  <Glyph name="clock" size={13} />
                  <span>Click</span>
                </button>

                {studio.clickEnabled || studio.countInEnabled ? (
                  <input
                    className="st-bpm-input"
                    type="number"
                    aria-label="Click tempo BPM"
                    min={MIN_TOOL_BPM}
                    max={MAX_TOOL_BPM}
                    value={studio.bpm}
                    onChange={(e) => studio.setBpm(Number(e.currentTarget.value))}
                  />
                ) : null}

                <button
                  type="button"
                  className={`st-pill ${studio.countInEnabled ? "is-on" : ""}`}
                  aria-pressed={studio.countInEnabled}
                  title="4-beat count-in before recording begins"
                  onClick={() => studio.setCountInEnabled(!studio.countInEnabled)}
                >
                  Count-in
                </button>

                <button
                  type="button"
                  className={`st-pill ${studio.monitor ? "is-warn-on" : ""}`}
                  aria-pressed={studio.monitor}
                  title="Hear live input through speakers/headphones (use headphones to avoid feedback)"
                  onClick={studio.toggleMonitor}
                >
                  Monitor
                </button>
              </div>
            </div>

            {/* Live Recording Waveform Card */}
            {isRecording ? (
              <section className="st-live-card" data-pool="calm" aria-label="Live recording capture">
                <div className="st-live-head">
                  <span className="st-live-badge">
                    <i />
                    {studio.phase === "count-in" ? `Count-in · Beat ${studio.countInBeat + 1} of 4` : "Capturing clean PCM…"}
                  </span>
                  <span className="st-live-hint">Press Stop or R to save automatically</span>
                </div>
                <div className="st-live-wave">
                  <svg viewBox="0 0 1000 96" preserveAspectRatio="none" aria-hidden="true">
                    <line className="st-wave-axis" x1="0" y1="48" x2="1000" y2="48" />
                    {liveWavePath ? <path className="st-live-wave-fill" d={liveWavePath} /> : null}
                  </svg>
                </div>
              </section>
            ) : null}

            {/* Active Project Header + Download / Share Bar */}
            {!isRecording && active ? (
              <>
                <div className="st-project-bar" data-pool="calm">
                  <div className="st-title-col">
                    <input
                      className="st-title-input"
                      type="text"
                      aria-label="Recording title"
                      value={titleDraft ?? active.title}
                      onChange={(e) => setTitleDraft(e.currentTarget.value)}
                      onBlur={commitTitle}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                        if (e.key === "Escape") { setTitleDraft(null); e.currentTarget.blur(); }
                      }}
                    />
                    <span className="st-file-preview">
                      {sanitizeFilename(titleDraft ?? active.title, primaryExt)} · {formatStudioTime(trim.spanS, true)}
                      {isTrimmed ? " (trimmed)" : ""}
                    </span>
                  </div>

                  <div className="st-export-actions">
                    {studio.m4aSupported ? (
                      <button
                        type="button"
                        className="st-export-primary"
                        disabled={studio.exporting !== null}
                        title="Compact AAC (.m4a) — plays inline in Discord, iPhone, Android, and macOS"
                        onClick={() => void studio.downloadProject("m4a")}
                      >
                        <Glyph name="download" size={15} />
                        <span>{studio.exporting === "m4a" ? "Encoding M4A…" : `Download M4A · ${formatByteSize(estM4a)}`}</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className={studio.m4aSupported ? "st-export-secondary" : "st-export-primary"}
                      disabled={studio.exporting !== null}
                      title="Lossless 16-bit PCM WAV — great for Audacity, GarageBand, or DAWs"
                      onClick={() => void studio.downloadProject("wav")}
                    >
                      <Glyph name="download" size={14} />
                      <span>{studio.exporting === "wav" ? "Rendering WAV…" : `WAV · ${formatByteSize(estWav)}`}</span>
                    </button>

                    {studio.canShareFiles ? (
                      <button
                        type="button"
                        className="st-export-secondary"
                        disabled={studio.exporting !== null}
                        title="Open system share sheet"
                        onClick={() => void studio.shareProject()}
                      >
                        <span>{studio.exporting === "share" ? "Preparing…" : "Share"}</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className={`st-pill ${active.normalize ? "is-on" : ""}`}
                      aria-pressed={active.normalize}
                      title="Gently levels exported audio to -1 dBFS so it sounds clear on phone speakers"
                      onClick={studio.toggleNormalize}
                    >
                      <Glyph name="spark" size={13} />
                      <span>Level</span>
                    </button>

                    {confirmDeleteId === active.id ? (
                      <button
                        type="button"
                        className="st-pill is-danger-on"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          studio.deleteProject(active.id);
                        }}
                      >
                        Confirm delete
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="st-pill"
                        title="Delete this recording"
                        onClick={() => setConfirmDeleteId(active.id)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>

                {wavLargeForChat && !studio.m4aSupported ? (
                  <p className="st-hint-banner">
                    Tip: this WAV is over 10 MB — trim the ends if you need to stay under Discord's free upload cap.
                  </p>
                ) : null}

                {/* Non-destructive Trim Controls */}
                <div className="st-trim-bar" data-pool="calm" aria-label="Trim recording bounds">
                  <span className="st-trim-label">Trim</span>
                  <label className="st-trim-field">
                    <span>In</span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0.1, active.durationS)}
                      step={0.05}
                      value={trim.startS}
                      aria-label="Trim start"
                      onChange={(e) => studio.setTrim(Number(e.currentTarget.value), trim.endS)}
                    />
                    <em>{formatStudioTime(trim.startS, true)}</em>
                  </label>
                  <label className="st-trim-field">
                    <span>Out</span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0.1, active.durationS)}
                      step={0.05}
                      value={trim.endS}
                      aria-label="Trim end"
                      onChange={(e) => studio.setTrim(trim.startS, Number(e.currentTarget.value))}
                    />
                    <em>{formatStudioTime(trim.endS, true)}</em>
                  </label>
                  {isTrimmed ? (
                    <button type="button" className="st-pill" onClick={studio.resetTrim}>Reset</button>
                  ) : null}
                </div>

                {/* Multi-Track Waveform Lanes */}
                <div className="st-tracks" aria-label="Tracks">
                  {active.tracks.map((track, idx) => (
                    <TrackLane
                      key={track.id}
                      track={track}
                      index={idx}
                      projectDurationS={active.durationS}
                      trimStartS={trim.startS}
                      trimEndS={trim.endS}
                      soloed={studio.soloId === track.id}
                      canDelete={active.tracks.length > 1}
                      registerCursor={registerCursor}
                      onSeek={studio.seekTo}
                      onUpdate={(patch) => studio.updateTrack(track.id, patch)}
                      onSolo={() => studio.toggleSolo(track.id)}
                      onRemove={() => studio.removeTrack(track.id)}
                    />
                  ))}
                </div>

                {/* Multi-Track Studio Expansion Actions */}
                <div className="st-track-footer">
                  <button
                    type="button"
                    className="st-pill"
                    onClick={() => studio.startRecording("overdub")}
                    title="Play existing tracks while recording a new aligned layer on top"
                  >
                    <Glyph name="record" size={13} />
                    <span>Overdub new track</span>
                  </button>
                  <button
                    type="button"
                    className="st-pill"
                    onClick={() => importTrackInputRef.current?.click()}
                    title="Import an audio file as a new track in this project"
                  >
                    <Glyph name="plus" size={13} />
                    <span>Add audio track</span>
                  </button>
                </div>
              </>
            ) : !isRecording ? (
              <section className="st-empty-stage" data-pool="calm">
                <div className="st-empty-hero">
                  <span className="st-empty-mark" aria-hidden="true"><Glyph name="record" size={28} /></span>
                  <h3>Recording Studio</h3>
                  <p>
                    Hit <strong>Record</strong> (or press <kbd>R</kbd>) to capture your guitar directly in clean PCM.
                    Rename, trim the ends, shape the tone, and download a compact <strong>.m4a</strong> ready to drop
                    straight into Discord or play on any phone — or grab a lossless <strong>.wav</strong>.
                  </p>
                </div>
                <div className="st-empty-pillars">
                  <div>
                    <strong>Ready to share</strong>
                    <span>M4A (AAC) plays inline on Discord, iPhone &amp; Android at ~1 MB/min, with gentle auto-leveling for phone speakers.</span>
                  </div>
                  <div>
                    <strong>Stored locally</strong>
                    <span>Every take stays saved in this browser with non-destructive trim, tone &amp; mix controls.</span>
                  </div>
                  <div>
                    <strong>Multi-track ready</strong>
                    <span>Layer overdub tracks or import backing audio anytime — built as a foundation for full mixing later.</span>
                  </div>
                </div>
              </section>
            ) : null}

            <p className={`st-status-line ${studio.error ? "is-error" : ""}`} role="status">
              {studio.error || studio.statusNote}
            </p>
          </section>
        </div>

        {/* Shared Instrument Room Footer */}
        <footer className="guitar-tools-foot" data-pool="calm">
          <div className="guitar-tools-room-options">
            <span className={`guitar-tools-input-state ${listening ? "is-listening" : ""}`}><i />{inputText}</span>
            <button type="button" className="guitar-tools-render" aria-pressed={render.mode !== "still"} onClick={render.cycle}>
              Room<span>{render.value}</span>
            </button>
          </div>
          <div className="guitar-tools-input">
            {input.paused ? (
              <button type="button" className="guitar-tools-resume" onClick={() => void input.start()}>Resume listening</button>
            ) : (
              <InputBar input={input} prominent={!listening} />
            )}
          </div>
        </footer>
      </div>
    </main>
  );
}
