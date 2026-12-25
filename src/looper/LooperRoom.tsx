import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOutputs } from "../audio/output";
import { Glyph } from "../components/Glyph";
import { GuitarPad, SummonVisual, useSummon, type PadRow } from "../components/GuitarPad";
import { InputBar } from "../components/InputBar";
import { claimSpace, isSpaceKey, isTextEntryTarget } from "../components/keyboard";
import { PracticeAtmosphere } from "../components/PracticeAtmosphere";
import type { InputApi } from "../listen/useInput";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { PoolRoom } from "../pool/PoolRoom";
import { useRoomRender } from "../pool/mode";
import { clampToolBpm, MAX_TOOL_BPM, MIN_TOOL_BPM, tapTempo } from "../tools/timing";
import { EffectsPanel, formatDb, type FxRigTab } from "./EffectsPanel";
import { formatLoopAge, formatLoopBytes, type LoopSessionSummary } from "./library";
import { defaultPartName, formatChainLabel, MAX_SONG_PARTS, totalChainBars, type PartPlayMode, type SongPartSummary } from "./parts";
import { Knob, Lcd, PanelIcon, Pips, type PanelIconName } from "./panel";
import { countActivePedals, PEDALBOARD_PRESETS, type MonitorMode, type RigTarget } from "./pedalboard";
import { BAR_CHOICES, clampLoopBars, GROOVE_STYLES, MAX_LOOP_BARS, MIN_LOOP_BARS, type BarChoice, type InputChannelMode } from "./presets";
import type { SwitchSensitivity } from "./switchDetector";
import { formatPan, TrackLane } from "./TrackLane";
import { useLooper } from "./useLooper";
import { countActiveVocalModules, VOCAL_BOARD_PRESETS } from "./vocalboard";
import { type SessionSaveState } from "./looperApi";
import "../song/song.css";
import "../tools/tools.css";
import "./looper.css";

const METERS = [2, 3, 4, 5, 6, 7].map((id) => ({ id, label: `${id}/4` }));
const SWITCH_SENS_OPTIONS: readonly { id: SwitchSensitivity; label: string }[] = [
  { id: "sensitive", label: "Sens" },
  { id: "balanced", label: "Bal" },
  { id: "strict", label: "Strict" },
];
const INPUT_CHANNEL_OPTIONS: readonly { id: InputChannelMode; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Follow active channel" },
  { id: "ch1", label: "Ch 1", hint: "Input 1 (Guitar)" },
  { id: "ch2", label: "Ch 2", hint: "Input 2 (Mic)" },
];
const MONITOR_MODES: readonly { id: MonitorMode; label: string; hint: string }[] = [
  { id: "off", label: "Off", hint: "Direct monitor off" },
  { id: "live", label: "Live", hint: "Always monitor live input + active FX in headphones" },
  { id: "rec", label: "Rec", hint: "Monitor only during count-in & recording" },
];
const RIG_TARGETS: readonly { id: RigTarget; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Ch 1 → Guitar FX · Ch 2 → Vocal FX" },
  { id: "guitar", label: "Guitar", hint: "Route live monitor through Guitar Effects" },
  { id: "vocal", label: "Vocal", hint: "Route live monitor through Vocal Effects" },
];
const RING_R = 108;
const RING_C = 2 * Math.PI * RING_R;

interface LooperRoomProps {
  input: InputApi;
  onClose(): void;
  initialBpm?: number;
}

/** Standalone Looper wrapped in Piekey's exclusive practice window & pool boundary. */
export function LooperView(props: LooperRoomProps) {
  return (
    <PracticeWindowBoundary onExit={props.onClose}>
      <PoolRoom input={props.input}>
        <LooperRoom {...props} />
      </PoolRoom>
    </PracticeWindowBoundary>
  );
}

function polar(cx: number, cy: number, r: number, frac: number): [number, number] {
  const angle = frac * Math.PI * 2 - Math.PI / 2;
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
}

/** Song Parts bay — multi-section live looper (Verse / Chorus / Bridge + Chain A->B). */
const SongPartsBay = memo(function SongPartsBay({
  parts,
  activePartId,
  queuedPartId,
  queuedRecordNew,
  partPlayMode,
  chainRepeatIndex,
  phase,
  onSelectPart,
  onStartNewPart,
  onUpdatePart,
  onRemovePart,
  onSetPlayMode,
}: {
  parts: SongPartSummary[];
  activePartId: string;
  queuedPartId: string | null;
  queuedRecordNew: boolean;
  partPlayMode: PartPlayMode;
  chainRepeatIndex: number;
  phase: string;
  onSelectPart(partId: string): void;
  onStartNewPart(): void;
  onUpdatePart(partId: string, patch: { name?: string; repeats?: number; groove?: boolean }): void;
  onRemovePart(partId: string): void;
  onSetPlayMode(mode: PartPlayMode): void;
}) {
  const recordedCount = parts.filter((p) => p.hasAudio).length;
  const chainLabel = `${formatChainLabel(parts)}, ${totalChainBars(parts)} bars`;
  const busyRecording =
    phase === "recording" || phase === "overdubbing" || phase === "count-in" || phase === "armed-overdub" || phase === "calibrating";
  const isPlaying = phase === "playing";

  return (
    <section className="lp-bay-card lp-parts-bay" data-pool="calm" aria-label="Song parts">
      <div className="lp-bay-head">
        <div className="lp-keys" role="group" aria-label="Song parts playback mode">
          <button
            type="button"
            className={`lp-key ${partPlayMode === "loop-part" ? "is-on" : ""}`}
            aria-pressed={partPlayMode === "loop-part"}
            aria-label="Loop one part"
            title="Loop the selected part"
            onClick={() => onSetPlayMode("loop-part")}
          >
            <PanelIcon name="loop" />
          </button>
          <button
            type="button"
            className={`lp-key ${partPlayMode === "chain" ? "is-amber" : ""}`}
            aria-pressed={partPlayMode === "chain"}
            aria-label={`Play parts in order: ${chainLabel}`}
            disabled={recordedCount < 2}
            title={recordedCount < 2 ? "Play parts in order (needs two recorded parts)" : `Play in order: ${chainLabel} (X)`}
            onClick={() => onSetPlayMode("chain")}
          >
            <PanelIcon name="chain" />
          </button>
        </div>
        <button
          type="button"
          className={`lp-key lp-new-part-btn ${isPlaying ? "is-rec" : ""}`}
          disabled={busyRecording || parts.length >= MAX_SONG_PARTS}
          aria-label={isPlaying ? "Add a part and record it on the next beat 1" : "Add a part"}
          title={isPlaying ? "Add a part and record it on the next beat 1 (N)" : "Add a part (N)"}
          onClick={onStartNewPart}
        >
          <PanelIcon name="plus" />
        </button>
      </div>

      <div className="lp-parts-list" role="list" aria-label="Recorded song sections">
        {parts.map((part) => {
          const isActive = part.id === activePartId;
          const isQueued = part.id === queuedPartId;
          const isQueuedRec = isQueued && (queuedRecordNew || !part.hasAudio);
          const isLiveNow = isActive && isPlaying;
          const isRec = isActive && (phase === "recording" || phase === "overdubbing");
          const state = isQueued ? (isQueuedRec ? "records next" : "plays next") : isLiveNow ? "playing" : isRec ? "recording" : "";

          return (
            <div
              key={part.id}
              role="listitem"
              className={`lp-part-pad ${isActive ? "is-active" : ""} ${isLiveNow ? "is-live" : ""} ${isRec ? "is-rec" : ""} ${isQueued ? (isQueuedRec ? "is-queued-rec" : "is-queued") : ""}`}
            >
              <button
                type="button"
                className="lp-part-select-btn"
                disabled={busyRecording}
                aria-pressed={isActive}
                aria-label={`Part ${part.label} ${part.name}`}
                title={[part.hasAudio ? `${part.layerCount} ${part.layerCount === 1 ? "track" : "tracks"}` : "Empty", state].filter(Boolean).join(", ")}
                onClick={() => onSelectPart(part.id)}
              >
                <span className="lp-part-letter">{part.label}</span>
                <span className="lp-part-name-text">{part.name}</span>
                {part.hasAudio ? (
                  <span className="lp-part-meta">
                    <Pips count={part.layerCount} />
                    {isLiveNow && partPlayMode === "chain" && part.repeats > 1 ? `${chainRepeatIndex + 1}/${part.repeats}` : `${part.bars}b`}
                  </span>
                ) : null}
              </button>

              {/* Repeats, chain drums and delete only mean something once there is a second part. */}
              {parts.length > 1 ? (
                <div className="lp-part-tools">
                  <div className="lp-part-rep-stepper" role="group" aria-label={`Part ${part.label} chain repeats`}>
                    <button type="button" className="lp-key" aria-label={`Fewer repeats for Part ${part.label}`} disabled={part.repeats <= 1} onClick={() => onUpdatePart(part.id, { repeats: part.repeats - 1 })}>−</button>
                    <span className="lp-part-rep-val" title="Times played in order">×{part.repeats}</span>
                    <button type="button" className="lp-key" aria-label={`More repeats for Part ${part.label}`} disabled={part.repeats >= 8} onClick={() => onUpdatePart(part.id, { repeats: part.repeats + 1 })}>+</button>
                  </div>
                  <button type="button" className={`lp-key ${part.groove ? "is-on" : ""}`} aria-pressed={part.groove} aria-label={`Drums in Part ${part.label}`} title="Drums in this part" onClick={() => onUpdatePart(part.id, { groove: !part.groove })}>
                    <PanelIcon name="drum" size={13} />
                  </button>
                  <button type="button" className="lp-key is-quiet" aria-label={`Delete Part ${part.label}`} title="Delete part (R brings it back)" onClick={() => onRemovePart(part.id)}>
                    <PanelIcon name="close" size={12} />
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
});

/** Hardware Loop Library Drawer — browse, auto-resume, rename, star, duplicate, and manage saved loops. */
const LoopLibraryPanel = memo(function LoopLibraryPanel({
  sessions,
  activeSessionId,
  sessionName,
  sessionStarred,
  sessionSaveState,
  hasAnyLayers,
  busyRecording,
  bpm,
  beatsPerBar,
  partCount,
  layerCount,
  onRenameCurrent,
  onSaveNow,
  onSaveCopy,
  onNewSession,
  onLoadSession,
  onRenameSession,
  onToggleStar,
  onDuplicateSession,
  onDeleteSession,
  onClose,
}: {
  sessions: LoopSessionSummary[];
  activeSessionId: string | null;
  sessionName: string;
  sessionStarred: boolean;
  sessionSaveState: SessionSaveState;
  hasAnyLayers: boolean;
  busyRecording: boolean;
  bpm: number;
  beatsPerBar: number;
  partCount: number;
  layerCount: number;
  onRenameCurrent(name: string): void;
  onSaveNow(): void;
  onSaveCopy(): void;
  onNewSession(): void;
  onLoadSession(sessionId: string): void;
  onRenameSession(sessionId: string, name: string): void;
  onToggleStar(sessionId: string): void;
  onDuplicateSession(sessionId: string): void;
  onDeleteSession(sessionId: string): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const [starredOnly, setStarredOnly] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const totalBytes = useMemo(() => sessions.reduce((sum, s) => sum + s.byteSize, 0), [sessions]);
  const starredCount = useMemo(() => sessions.filter((s) => s.starred).length, [sessions]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (starredOnly && !s.starred) return false;
      if (!q) return true;
      if (s.name.toLowerCase().includes(q)) return true;
      if (`${s.bpm}`.includes(q)) return true;
      if (s.partNames.some((pn) => pn.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [sessions, query, starredOnly]);

  const beginEdit = (item: LoopSessionSummary) => {
    setConfirmDeleteId(null);
    setEditingId(item.id);
    setEditDraft(item.name);
  };

  const commitEdit = () => {
    if (!editingId) return;
    onRenameSession(editingId, editDraft);
    setEditingId(null);
  };

  const saveBadgeLabel =
    sessionSaveState === "saving"
      ? "Saving…"
      : sessionSaveState === "saved"
        ? "Saved"
        : sessionSaveState === "error"
          ? "Storage full"
          : "Unsaved";

  return (
    <section className="lp-library-panel" data-pool="calm" aria-label="Loop library">
      <div className="lp-lib-head">
        <div className="lp-lib-head-left">
          <Glyph name="library" size={15} />
          <span className="lp-count" title={`${sessions.length} saved, ${formatLoopBytes(totalBytes)}`}>{sessions.length}</span>
        </div>

        <div className="lp-lib-head-tools">
          <div className="lp-lib-search-wrap">
            <Glyph name="search" size={12} />
            <input
              type="search"
              className="lp-lib-search"
              aria-label="Search saved loops"
              placeholder="Search…"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          </div>

          <div className="lp-seg-group" role="group" aria-label="Filter saved loops">
            <button
              type="button"
              className={`lp-seg-btn ${!starredOnly ? "is-on" : ""}`}
              aria-pressed={!starredOnly}
              onClick={() => setStarredOnly(false)}
            >
              All
            </button>
            <button
              type="button"
              className={`lp-seg-btn ${starredOnly ? "is-guitar-on" : ""}`}
              aria-pressed={starredOnly}
              title="Show starred loops only"
              onClick={() => setStarredOnly(true)}
            >
              ★{starredCount > 0 ? ` ${starredCount}` : ""}
            </button>
          </div>

          <button
            type="button"
            className="lp-key lp-lib-new-btn"
            aria-label="New loop"
            disabled={busyRecording}
            title="New loop (this one stays saved)"
            onClick={onNewSession}
          >
            <PanelIcon name="plus" />
          </button>

          {hasAnyLayers ? (
            <button
              type="button"
              className="lp-key"
              aria-label="Save a copy"
              disabled={busyRecording}
              title="Save a copy"
              onClick={onSaveCopy}
            >
              <Glyph name="copy" size={13} />
            </button>
          ) : null}

          <button
            type="button"
            className="lp-mini-btn"
            aria-label="Close loop library"
            title="Close Library (Esc)"
            onClick={onClose}
          >
            <Glyph name="close" size={11} />
          </button>
        </div>
      </div>

      {hasAnyLayers || activeSessionId ? (
        <div className="lp-lib-active-bar" aria-label="Active loop session">
          {activeSessionId ? (
            <button
              type="button"
              className={`lp-lib-star-btn ${sessionStarred ? "is-starred" : ""}`}
              aria-pressed={sessionStarred}
              aria-label={sessionStarred ? "Unstar active loop" : "Star active loop"}
              title={sessionStarred ? "Unstar" : "Pin to top"}
              onClick={() => onToggleStar(activeSessionId)}
            >
              {sessionStarred ? "★" : "☆"}
            </button>
          ) : (
            <span className="lp-lib-star-btn" aria-hidden="true">☆</span>
          )}
          <input
            type="text"
            className="lp-lib-title-input"
            aria-label="Current loop session name"
            placeholder="Name"
            maxLength={48}
            value={sessionName}
            onChange={(e) => onRenameCurrent(e.currentTarget.value)}
            onBlur={onSaveNow}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.currentTarget.blur();
              }
            }}
          />
          <span className="lp-lib-active-meta" title={`${partCount} ${partCount === 1 ? "part" : "parts"}, ${layerCount} ${layerCount === 1 ? "track" : "tracks"}`}>
            {bpm} · {beatsPerBar}/4
          </span>
          {sessionSaveState === "error" ? (
            <span className="lp-mon-status-chip lp-save-chip is-error">{saveBadgeLabel}</span>
          ) : (
            <span className={`lp-lib-save-dot is-${sessionSaveState}`} role="img" aria-label={saveBadgeLabel} title={saveBadgeLabel} />
          )}
          {hasAnyLayers && sessionSaveState !== "saved" ? (
            <button type="button" className="lp-mini-btn lp-lib-save-now" title="Save now" onClick={onSaveNow}>
              <Glyph name="check" size={11} />
            </button>
          ) : null}
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <div className="lp-lib-empty" role="status">
          {sessions.length === 0
            ? "No loops yet"
            : "No match"}
        </div>
      ) : (
        <div className="lp-lib-grid" role="list" aria-label="Saved loop sessions">
          {filtered.map((item) => {
            const isLoaded = item.id === activeSessionId;
            const isEditing = editingId === item.id;
            const isConfirmingDel = confirmDeleteId === item.id;

            return (
              <article
                key={item.id}
                role="listitem"
                className={`lp-lib-card ${isLoaded ? "is-loaded" : ""} ${item.starred ? "is-starred" : ""}`}
              >
                <div className="lp-lib-card-top">
                  <button
                    type="button"
                    className={`lp-lib-star-btn ${item.starred ? "is-starred" : ""}`}
                    aria-pressed={item.starred}
                    aria-label={item.starred ? `Unstar ${item.name}` : `Star ${item.name}`}
                    title={item.starred ? "Unstar" : "Pin to top"}
                    onClick={() => onToggleStar(item.id)}
                  >
                    {item.starred ? "★" : "☆"}
                  </button>

                  {isEditing ? (
                    <input
                      type="text"
                      className="lp-lib-card-rename"
                      aria-label={`Rename ${item.name}`}
                      maxLength={48}
                      autoFocus
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.currentTarget.value)}
                      onBlur={commitEdit}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitEdit();
                        else if (e.key === "Escape") {
                          e.stopPropagation();
                          setEditingId(null);
                        }
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="lp-lib-card-title-btn"
                      disabled={busyRecording}
                      aria-label={`Load ${item.name}`}
                      title={isLoaded ? "Currently loaded" : `Load "${item.name}"`}
                      onClick={() => onLoadSession(item.id)}
                    >
                      <span className="lp-lib-card-name">{item.name}</span>
                      {isLoaded ? <span className="lp-bay-led is-lit" aria-hidden="true" /> : null}
                    </button>
                  )}
                </div>

                <div className="lp-lib-card-specs" title={`${item.partCount} ${item.partCount === 1 ? "part" : "parts"}, ${item.layerCount} ${item.layerCount === 1 ? "track" : "tracks"}, ${formatLoopBytes(item.byteSize)}`}>
                  <span>{item.bpm}</span>
                  <span>{item.beatsPerBar}/4</span>
                  <Pips count={item.layerCount} />
                  <span className="lp-lib-card-age">{formatLoopAge(item.updatedAt)}</span>
                </div>

                {item.partNames.length > 1 ? (
                  <div className="lp-lib-part-chips">
                    {item.partNames.slice(0, 4).map((pn, idx) => (
                      <span key={`${item.id}-p-${idx}`} className="lp-lib-part-chip">{pn}</span>
                    ))}
                  </div>
                ) : null}

                <div className="lp-lib-card-actions">
                  {isConfirmingDel ? (
                    <div className="lp-lib-del-confirm" role="group" aria-label={`Confirm delete ${item.name}`}>
                      <span className="lp-lib-del-prompt">Delete?</span>
                      <button
                        type="button"
                        className="lp-lib-act-btn is-danger"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          onDeleteSession(item.id);
                        }}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        className="lp-lib-act-btn"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        No
                      </button>
                    </div>
                  ) : (
                    <>
                      <button type="button" className={`lp-key ${isLoaded ? "is-on" : ""}`} aria-label={isLoaded ? `${item.name} is loaded` : `Load ${item.name}`} title={isLoaded ? "Loaded" : "Load"} disabled={busyRecording || isLoaded} onClick={() => onLoadSession(item.id)}>
                        <PanelIcon name="play" size={13} />
                      </button>
                      <button type="button" className="lp-key" aria-label={`Rename ${item.name}`} title="Rename" onClick={() => beginEdit(item)}>
                        <PanelIcon name="pencil" size={13} />
                      </button>
                      <button type="button" className="lp-key" aria-label={`Duplicate ${item.name}`} title="Duplicate" onClick={() => onDuplicateSession(item.id)}>
                        <Glyph name="copy" size={13} />
                      </button>
                      <button
                        type="button"
                        className="lp-key is-quiet"
                        aria-label={`Delete ${item.name}`}
                        title="Delete"
                        onClick={() => {
                          setEditingId(null);
                          setConfirmDeleteId(item.id);
                        }}
                      >
                        <PanelIcon name="close" size={12} />
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
});

/** Looper instrument room — can mount standalone (`LooperView`) or inside `SongCoach`. */
export function LooperRoom({ input, onClose, initialBpm = 92 }: LooperRoomProps) {
  const looper = useLooper(input, initialBpm, true);
  const outputs = useOutputs();
  const render = useRoomRender();
  const [pad, setPad] = useState<0 | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  // Show Guitar FX rack immediately on entry so players can dial tone + drums before looping!
  const [pedalsOpen, setPedalsOpen] = useState(true);
  const [rigTab, setRigTab] = useState<FxRigTab>("guitar");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [micTipDismissed, setMicTipDismissed] = useState(false);
  const [tempoDraft, setTempoDraft] = useState<string | null>(null);
  const [barsDraft, setBarsDraft] = useState<string | null>(null);
  const [switchLedLit, setSwitchLedLit] = useState(false);
  const taps = useRef<number[]>([]);
  const roomRef = useRef<HTMLElement>(null);

  const selectRigTab = useCallback(
    (tab: FxRigTab) => {
      // Pressing the lit rig key folds the pedals away; the other key swaps rigs
      if (pedalsOpen && rigTab === tab) {
        setPedalsOpen(false); // only the view: the rig stays as it was, "auto" included
        return;
      }
      setPedalsOpen(true);
      setRigTab(tab);
      if (looper.monitorSettings.rigTarget !== tab) {
        looper.updateMonitor({ rigTarget: tab });
      }
    },
    [looper, pedalsOpen, rigTab],
  );

  const arcRef = useRef<SVGCircleElement>(null);
  const needleRef = useRef<SVGGElement>(null);
  const dialReadoutRef = useRef<HTMLDivElement>(null);
  const strumRingRef = useRef<SVGCircleElement>(null);
  const quickMeterRef = useRef<HTMLSpanElement>(null);
  const cursorsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    looper.setMonitorOutputId(outputs.id);
  }, [outputs.id, looper.setMonitorOutputId]); // eslint-disable-line react-hooks/exhaustive-deps -- sync output id only

  const registerCursor = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) cursorsRef.current.set(id, el);
    else cursorsRef.current.delete(id);
  }, []);

  useEffect(() => {
    if (looper.switchFlashSerial === 0) return;
    setSwitchLedLit(true);
    const id = window.setTimeout(() => setSwitchLedLit(false), 420);
    return () => window.clearTimeout(id);
  }, [looper.switchFlashSerial]);

  const ring = useSummon(input, pad === null && looper.phase !== "recording" && looper.phase !== "overdubbing", () => setPad(0));

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const p = looper.getPhase();
      const frac = p.playing && !p.countingIn ? p.phase : 0;
      if (arcRef.current) arcRef.current.style.strokeDashoffset = `${(RING_C * (1 - frac)).toFixed(2)}`;
      if (needleRef.current) needleRef.current.style.transform = `rotate(${(frac * 360).toFixed(2)}deg)`;
      if (quickMeterRef.current) {
        const m = looper.getMonitorMeters();
        const lvl = m.state === "active" ? m.output : m.input;
        quickMeterRef.current.style.transform = `scaleX(${Math.max(0.04, lvl).toFixed(3)})`;
      }
      if (dialReadoutRef.current) {
        const take = looper.getTakeProgress();
        if (looper.phase === "count-in" || p.countingIn) {
          dialReadoutRef.current.textContent = p.countInBeat < 0 ? "…" : `${p.countInBeat + 1}`;
        } else if (looper.pendingCut) {
          dialReadoutRef.current.textContent = `Bar ${looper.pendingCut.targetBars}…`;
        } else if (take && looper.phase === "recording") {
          dialReadoutRef.current.textContent = `${take.bar}.${take.beat}`;
        } else if (take && looper.phase === "overdubbing") {
          dialReadoutRef.current.textContent =
            take.cycle > 1 ? `×${take.cycle} · ${take.bar}.${take.beat}` : `${take.bar}.${take.beat}`;
        } else if (looper.phase === "armed-overdub" && p.playing) {
          const rem = Math.max(1, looper.totalBeats - p.beatInLoop);
          dialReadoutRef.current.textContent = `−${rem}`;
        } else if (looper.drumsPlaying && looper.phase === "empty") {
          dialReadoutRef.current.textContent = `${p.beatInBar + 1}`;
        } else if (p.playing) {
          dialReadoutRef.current.textContent = `${p.barIndex + 1}.${p.beatInBar + 1}`;
        } else if (looper.phase === "armed-strum") {
          dialReadoutRef.current.textContent = "Play…";
        } else if (looper.phase === "calibrating" && looper.calibration) {
          dialReadoutRef.current.textContent = `${looper.calibration.beatsPlayed}/${looper.calibration.totalBeats}`;
        } else if (looper.layers.length > 0) {
          dialReadoutRef.current.textContent = `${looper.activeBars}b`;
        } else {
          dialReadoutRef.current.textContent =
            looper.barChoice === "free" ? "∞" : `${looper.barChoice}b`;
        }
      }
      if (strumRingRef.current) {
        const lvl = looper.phase === "armed-strum" ? looper.getInputLevel() : 0;
        strumRingRef.current.style.opacity = looper.phase === "armed-strum" ? `${0.2 + lvl * 0.7}` : "0";
        strumRingRef.current.setAttribute("r", `${(RING_R - 14 + lvl * 12).toFixed(1)}`);
      }
      for (const el of cursorsRef.current.values()) {
        el.style.left = `${(frac * 100).toFixed(2)}%`;
        el.style.opacity = p.playing && !p.countingIn ? "1" : "0";
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [looper]);

  const chooseOutput = useCallback(
    (id: string) => {
      looper.setMonitorOutputId(id);
      void outputs.choose(id);
    },
    [looper, outputs],
  );

  const keyState = useRef({ pad, syncOpen, pedalsOpen, libraryOpen, rigTab, onClose, looper });
  keyState.current = { pad, syncOpen, pedalsOpen, libraryOpen, rigTab, onClose, looper };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // A slider keeps focus after a drag; it must not swallow the shortcuts the way a text field does.
      const inField = target?.tagName === "SELECT" || isTextEntryTarget(target);
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        if (keyState.current.pad !== null) setPad(null);
        else if (keyState.current.libraryOpen) setLibraryOpen(false);
        else if (keyState.current.syncOpen) setSyncOpen(false);
        else if (keyState.current.looper.phase === "calibrating") keyState.current.looper.cancelCalibration();
        else keyState.current.onClose();
        return;
      }
      if (keyState.current.pad !== null) return;
      if (isSpaceKey(event)) {
        if (claimSpace(event)) keyState.current.looper.pedalPress();
        return;
      }
      if (inField || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "s" || event.key === "S") {
        event.preventDefault();
        keyState.current.looper.togglePlayStop();
      } else if (event.key === "d" || event.key === "D") {
        event.preventDefault();
        keyState.current.looper.toggleDrums();
      } else if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        keyState.current.looper.startNewPart();
      } else if (event.key === "x" || event.key === "X") {
        const recorded = keyState.current.looper.parts.filter((pt) => pt.hasAudio).length;
        if (recorded >= 2) {
          event.preventDefault();
          keyState.current.looper.setPartPlayMode(keyState.current.looper.partPlayMode === "chain" ? "loop-part" : "chain");
        }
      } else if (event.key === "o" || event.key === "O") {
        event.preventDefault();
        keyState.current.looper.endTakeAtBar();
      } else if (event.key === "u" || event.key === "U") {
        event.preventDefault();
        keyState.current.looper.undoLayer();
      } else if (event.key === "r" || event.key === "R") {
        event.preventDefault();
        keyState.current.looper.restoreRemoved();
      } else if (event.key === "l" || event.key === "L") {
        event.preventDefault();
        setLibraryOpen((v) => !v);
      } else if (event.key === "a" || event.key === "A" || event.key === "b" || event.key === "B" || event.key === "c" || event.key === "C") {
        const letter = event.key.toUpperCase();
        const match = keyState.current.looper.parts.find((pt) => pt.label === letter);
        if (match) {
          event.preventDefault();
          keyState.current.looper.selectPart(match.id);
        }
      } else if (event.shiftKey && /^Digit[1-8]$/.test(event.code)) {
        // Shift+number: straight to that preset of the rig on show, whatever the keyboard layout types there
        const { looper: l, rigTab: rig, pedalsOpen: shown } = keyState.current;
        if (!shown) return; // with the rack folded away nothing would show that the sound just changed
        const preset = (rig === "guitar" ? PEDALBOARD_PRESETS : VOCAL_BOARD_PRESETS)[Number(event.code.slice(5)) - 1];
        if (preset) {
          event.preventDefault();
          if (rig === "guitar") l.applyPedalPreset(preset.id);
          else l.applyVocalPreset(preset.id);
        }
      } else if (event.key >= "1" && event.key <= "6") {
        const idx = Number(event.key) - 1;
        const layer = keyState.current.looper.layers[idx];
        if (layer) {
          event.preventDefault();
          keyState.current.looper.updateLayer(layer.id, { muted: !layer.muted });
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const tempoLocked = looper.hasAnyLayers || looper.phase === "recording" || looper.phase === "count-in";
  const barsLocked = looper.layers.length > 0 || looper.phase === "recording" || looper.phase === "count-in";
  const activePart = looper.parts.find((p) => p.id === looper.activePartId) ?? looper.parts[0];
  const drumsActiveNow =
    looper.drumsPlaying || (looper.phase !== "empty" && looper.phase !== "stopped" && looper.phase !== "calibrating" && looper.groove !== "off" && !looper.grooveMuted);
  const drumsButtonLabel =
    looper.phase === "empty"
      ? looper.drumsPlaying ? "Stop Drums" : "Start Drums"
      : looper.grooveMuted || looper.groove === "off" ? "Drums Off" : "Drums On";

  const editTempo = (text: string) => {
    if (tempoLocked) return;
    setTempoDraft(text);
    const val = Number(text);
    if (text.trim() && Number.isInteger(val) && val >= MIN_TOOL_BPM && val <= MAX_TOOL_BPM) {
      looper.setBpm(val);
      taps.current = [];
    }
  };
  const commitTempo = () => {
    if (tempoDraft === null) return;
    if (tempoDraft.trim() && Number.isFinite(Number(tempoDraft))) looper.setBpm(clampToolBpm(Number(tempoDraft)));
    setTempoDraft(null);
  };

  const editCustomBars = (text: string) => {
    if (barsLocked) return;
    setBarsDraft(text);
    const val = Number(text);
    if (text.trim() && Number.isInteger(val) && val >= MIN_LOOP_BARS && val <= MAX_LOOP_BARS) {
      looper.setBarChoice(val);
    }
  };
  const commitCustomBars = () => {
    if (barsDraft === null) return;
    if (barsDraft.trim() && Number.isFinite(Number(barsDraft))) {
      looper.setBarChoice(clampLoopBars(Number(barsDraft)));
    }
    setBarsDraft(null);
  };
  const stepBars = (delta: number) => {
    if (barsLocked) return;
    const base = looper.barChoice === "free" ? looper.activeBars : looper.barChoice;
    looper.setBarChoice(clampLoopBars(base + delta));
  };

  const tap = () => {
    if (tempoLocked) return;
    const res = tapTempo(taps.current, performance.now());
    taps.current = res.taps;
    if (res.bpm !== null) looper.setBpm(res.bpm);
  };

  // An open take is closed by Space; a fixed-length first take closes itself, so there Space cancels it.
  const openTake = looper.phase === "recording" && Boolean(looper.getTakeProgress()?.dynamic);
  const primaryLabel = (() => {
    if (looper.pendingCut) return `Bar ${looper.pendingCut.targetBars}…`;
    switch (looper.phase) {
      case "empty":
        return looper.startMode === "on-strum" ? "Arm" : "Rec";
      case "armed-strum":
        return "Armed…";
      case "count-in":
        return "Count…";
      case "recording":
        return openTake ? "Loop" : "Cancel";
      case "playing":
        return "Overdub";
      case "armed-overdub":
        return "Cancel";
      case "overdubbing":
        return "Lock";
      case "stopped":
        return "Play";
      case "calibrating":
        return "Sync…";
    }
  })();

  /** The dial says what is happening; the key below shows what a press does next. */
  const dialState = looper.pendingCut
    ? "Ending"
    : { empty: looper.drumsPlaying ? "Drums" : "Ready", "armed-strum": "Armed", "count-in": "Count", recording: "Rec", playing: "Play", "armed-overdub": "Next", overdubbing: "Dub", stopped: "Paused", calibrating: "Pluck" }[looper.phase];
  const primaryWord = looper.pendingCut
    ? "Ending"
    : ({ empty: "Record", "armed-strum": "Cancel", "count-in": "Cancel", recording: openTake ? "Loop" : "Cancel", playing: "Overdub", "armed-overdub": "Cancel", overdubbing: "Keep", stopped: "Play", calibrating: "Wait" } as const)[looper.phase];
  const primaryIcon: PanelIconName = looper.pendingCut
    ? "loop"
    : ({ empty: "record", "armed-strum": "close", "count-in": "close", recording: openTake ? "loop" : "close", playing: "dub", "armed-overdub": "close", overdubbing: "check", stopped: "play", calibrating: "record" } as const)[looper.phase];

  const listening = input.status === "listening" && !input.paused;
  const activeTrackSettings = listening
    ? (input.stream?.()?.getAudioTracks?.()?.[0]?.getSettings?.() as (MediaTrackSettings & { voiceIsolation?: boolean }) | undefined)
    : undefined;
  const browserDspActive = Boolean(
    activeTrackSettings?.voiceIsolation ||
    activeTrackSettings?.noiseSuppression ||
    activeTrackSettings?.echoCancellation ||
    activeTrackSettings?.autoGainControl,
  );
  const showMicAudioTip = !micTipDismissed && listening && (looper.switchInputKind === "mic" || browserDspActive);
  const inputText = input.status === "starting"
    ? "Opening…"
    : input.paused
      ? "Paused"
      : listening
        ? looper.activeLiveRig === "vocal" ? "Mic live" : "Guitar live"
        : input.status === "error"
          ? "Reconnect"
          : "Input off";

  const guitarFxCount = countActivePedals(looper.pedalboard);
  const vocalFxCount = countActiveVocalModules(looper.vocalboard);

  const padRows: PadRow[] = [
    { label: "Back to looper" },
    { label: primaryLabel, value: "Space" },
    { label: looper.phase === "playing" ? "Pause loop" : "Play loop", value: "S" },
    { label: "Undo last layer", value: looper.canUndo ? `${looper.layers.length}` : "none" },
    { label: "Drums", value: drumsActiveNow ? looper.groove : "off" },
    { label: "New Song Part", value: "N" },
    { label: "Return to practice" },
  ];
  const padFire = [
    () => setPad(null),
    () => { looper.pedalPress(); setPad(null); },
    () => { looper.togglePlayStop(); setPad(null); },
    () => { looper.undoLayer(); setPad(null); },
    () => { looper.toggleDrums(); setPad(null); },
    () => { looper.startNewPart(); setPad(null); },
    onClose,
  ];

  const totalTicks = Math.max(4, Math.min(32, looper.totalBeats));
  const beatTicks = useMemo(() => {
    return Array.from({ length: totalTicks }, (_, i) => {
      const frac = i / totalTicks;
      const isBar = i % looper.beatsPerBar === 0;
      const isFirst = i === 0;
      const [x1, y1] = polar(134, 134, isFirst ? RING_R - 14 : isBar ? RING_R - 10 : RING_R - 6, frac);
      const [x2, y2] = polar(134, 134, isFirst ? RING_R + 12 : isBar ? RING_R + 9 : RING_R + 6, frac);
      return { i, x1, y1, x2, y2, isBar, isFirst };
    });
  }, [totalTicks, looper.beatsPerBar]);

  return (
    <main
      ref={roomRef}
      tabIndex={-1}
      className={`ss guitar-tools instrument-room looper-room is-looper phase-${looper.phase} ${looper.pendingCut ? "is-count-out" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="Guitar looper"
    >
      <PracticeAtmosphere
        input={input}
        warmth={looper.phase === "playing" ? 0.9 : looper.phase === "recording" || looper.phase === "overdubbing" ? 0.72 : 0.35}
        flow={looper.phase === "playing" ? 0.85 : undefined}
        playing={listening && pad === null && looper.phase !== "recording" && looper.phase !== "overdubbing"}
        beat={looper.beat}
        bpm={looper.bpm}
      />

      <div className="guitar-tools-flow looper-flow" aria-hidden={pad !== null || undefined} style={{ visibility: pad !== null ? "hidden" : undefined }}>
        {/* 1. Single-Row Hardware Clock, Drums & Bars Strip */}
        <section className="lp-setup-rail lp-top-bar" data-pool="calm" aria-label="Loop settings">
          <div className="lp-bay lp-top-left">
            <button
              type="button"
              className={`lp-key lp-sync-pill ${syncOpen ? "is-on" : ""}`}
              aria-expanded={syncOpen}
              aria-label="Setup, I/O and sync calibration"
              title={`Setup (${looper.roundTripMs}ms)`}
              onClick={() => setSyncOpen((v) => !v)}
            >
              <Glyph name="gear" size={15} />
            </button>

            <div className={`lp-top-drums ${drumsActiveNow ? "is-active" : ""}`} role="group" aria-label="Drums and groove">
              <Lcd value={looper.groove} options={GROOVE_STYLES} ariaLabel="Groove style" className={looper.grooveMuted ? "is-dim" : ""} onChange={looper.setGroove} />
              <Knob
                ariaLabel="Drum groove volume"
                title="Drum volume"
                min={0}
                max={100}
                value={Math.round(looper.grooveGain * 100)}
                readout={`${Math.round(looper.grooveGain * 100)}%`}
                onChange={(v) => looper.setGrooveGain(v / 100)}
              />
            </div>
          </div>

          <div className="lp-bay lp-tempo-group">
            <button type="button" className="lp-step-btn" disabled={tempoLocked} aria-label="Slower" onClick={() => looper.setBpm(looper.bpm - 4)}>−</button>
            <input
              className="lp-bpm-input"
              type="number"
              aria-label="Tempo in BPM"
              min={MIN_TOOL_BPM}
              max={MAX_TOOL_BPM}
              disabled={tempoLocked}
              value={tempoDraft ?? looper.bpm}
              onChange={(e) => editTempo(e.currentTarget.value)}
              onBlur={commitTempo}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            />
            <button type="button" className="lp-step-btn" disabled={tempoLocked} aria-label="Faster" onClick={() => looper.setBpm(looper.bpm + 4)}>+</button>
            <button type="button" className="lp-pill" disabled={tempoLocked} title="Tap the tempo" onClick={tap}>Tap</button>
            <Lcd value={looper.beatsPerBar} options={METERS} ariaLabel="Beats per bar" title="Time signature" disabled={tempoLocked} onChange={looper.setBeatsPerBar} />
          </div>

          <div className="lp-bay lp-bars-rail" role="group" aria-label="Loop length in bars">
            <div className="lp-seg-group">
              {BAR_CHOICES.map((choice: BarChoice) => (
                <button
                  key={String(choice)}
                  type="button"
                  className={`lp-seg-btn ${looper.barChoice === choice ? "is-on" : ""}`}
                  disabled={barsLocked}
                  aria-pressed={looper.barChoice === choice}
                  aria-label={choice === "free" ? "Open length" : `${choice} ${choice === 1 ? "bar" : "bars"}`}
                  title={choice === "free" ? "Open length: the loop is as long as you play" : `${choice} ${choice === 1 ? "bar" : "bars"}`}
                  onClick={() => looper.setBarChoice(choice)}
                >
                  {choice === "free" ? "∞" : choice}
                </button>
              ))}
            </div>
          </div>

          <div className="lp-bay lp-tools-group">
            <button
              type="button"
              className={`lp-key lp-library-pill ${libraryOpen ? "is-on" : ""}`}
              aria-expanded={libraryOpen}
              aria-label={`Loop library, ${looper.librarySessions.length} saved`}
              title="Loop library (L)"
              onClick={() => setLibraryOpen((v) => !v)}
            >
              <Glyph name="library" size={15} />
              {looper.librarySessions.length > 0 ? <em className="lp-count">{looper.librarySessions.length}</em> : null}
              {looper.hasAnyLayers ? <span className={`lp-lib-save-dot is-${looper.sessionSaveState}`} aria-hidden="true" /> : null}
            </button>
            <button
              type="button"
              className="lp-key"
              disabled={!looper.hasAnyLayers}
              onClick={looper.exportWav}
              aria-label="Export WAV"
              title={looper.partPlayMode === "chain" ? "Export the song as WAV" : "Export the loop as WAV"}
            >
              <Glyph name="download" size={15} />
            </button>
          </div>
        </section>

        {/* 2. Main Hardware Deck: [Left I/O Rail] | [Center Workbench: Tracks + Guitar FX] | [Right Looper Turret] */}
        <section className="lp-deck-grid" aria-label="Looper control console">
          {/* LEFT VERTICAL I/O & RIG RAIL */}
          <aside className="lp-io-rail" data-pool="calm" aria-label="Quick headphone monitor">
            <button
              type="button"
              className={`lp-key lp-rail-btn ${looper.monitorMode !== "off" ? (looper.switchInputKind === "mic" ? "is-amber" : "is-on") : ""}`}
              aria-pressed={looper.monitorMode !== "off"}
              aria-label={looper.monitorMode === "off" ? "Enable Live Monitor" : "Turn Off Monitor"}
              title={looper.monitorMode === "off" ? "Hear yourself: off" : looper.monitorMode === "rec" ? "Hear yourself: while recording" : "Hear yourself: on"}
              onClick={() => looper.setMonitorMode(looper.monitorMode === "off" ? "live" : "off")}
            >
              <PanelIcon name="phones" size={19} />
              <span className={`lp-mon-dot is-${looper.monitorRuntimeState}`} aria-hidden="true" />
            </button>

            {looper.monitorMode !== "off" ? (
              <div className="lp-rail-vol-box">
                <Knob
                  ariaLabel="Quick monitor volume"
                  title="Headphone volume"
                  min={0}
                  max={150}
                  value={Math.round(looper.monitorSettings.level * 100)}
                  readout={`${Math.round(looper.monitorSettings.level * 100)}%`}
                  onChange={(v) => looper.updateMonitor({ level: v / 100 })}
                  onReset={() => looper.updateMonitor({ level: 0.92 })}
                />
                <span className="lp-quick-vu" aria-hidden="true"><span ref={quickMeterRef} className="lp-quick-vu-fill" /></span>
              </div>
            ) : null}

            <div className="lp-rail-divider" aria-hidden="true" />

            <button
              type="button"
              className={`lp-key lp-rail-btn ${pedalsOpen && rigTab === "guitar" ? "is-amber" : ""}`}
              aria-expanded={pedalsOpen && rigTab === "guitar"}
              aria-label="Guitar effects"
              title="Guitar effects"
              onClick={() => selectRigTab("guitar")}
            >
              <PanelIcon name="guitar" size={19} />
              <Pips count={guitarFxCount} max={8} />
            </button>

            <button
              type="button"
              className={`lp-key lp-rail-btn ${pedalsOpen && rigTab === "vocal" ? "is-jade" : ""}`}
              aria-expanded={pedalsOpen && rigTab === "vocal"}
              aria-label="Vocal effects"
              title="Vocal effects"
              onClick={() => selectRigTab("vocal")}
            >
              <PanelIcon name="mic" size={19} />
              <Pips count={vocalFxCount} max={8} />
            </button>
          </aside>

          {/* CENTER MAIN WORKBENCH: Drawers + Tracks + Default-Open Guitar FX */}
          <div className="lp-workbench">
            {/* Compact Setup & I/O Drawer (only when gear icon is open) */}
            {syncOpen ? (
              <section className="lp-sync-panel" data-pool="calm" aria-label="Sync calibration and looper feel">
                <div className="lp-sync-row">
                  <div className="lp-sync-title">
                    <span className={`lp-bay-led ${looper.latencyCalibrated ? "is-lit" : ""}`} aria-hidden="true" />
                    <span className="lp-mon-latency" title={looper.latencyCalibrated ? "Measured delay" : "Estimated delay"}>
                      {looper.latencyCalibrated ? "" : "~"}{looper.roundTripMs}ms
                    </span>
                  </div>
                  <div className="lp-sync-row-actions">
                    {looper.phase === "calibrating" ? (
                      <button type="button" className="lp-pill is-danger" onClick={looper.cancelCalibration}>
                        Cancel
                      </button>
                    ) : (
                      <button type="button" className="lp-pill is-on" title="Pluck along with ten clicks to measure the delay" onClick={looper.startCalibration}>
                        Calibrate
                      </button>
                    )}
                    <button type="button" className="lp-mini-btn" aria-label="Close setup" onClick={() => setSyncOpen(false)}>
                      <Glyph name="close" size={11} />
                    </button>
                  </div>
                </div>
                {looper.calibration ? (
                  <p className="lp-calib-live" role="status">
                    {looper.calibration.beatsPlayed}/{looper.calibration.totalBeats} · {looper.calibration.heardCount} heard
                  </p>
                ) : null}

                {/* Row 1: Input, Pickup Switch, Monitor Mode & Routing */}
                <div className="lp-sync-controls lp-mon-console">
                  <div className="lp-bay" role="group" aria-label="Recording input channel">
                    <span className="lp-bay-title">IN</span>
                    <div className="lp-seg-group">
                      {INPUT_CHANNEL_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`lp-seg-btn ${looper.inputChannel === opt.id ? (opt.id === "ch2" ? "is-vocal-on" : "is-on") : ""}`}
                          aria-pressed={looper.inputChannel === opt.id}
                          title={opt.hint}
                          onClick={() => looper.setInputChannel(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="lp-bay" role="group" aria-label="Headphone monitor mode">
                    <span className="lp-bay-title">MON</span>
                    <div className="lp-seg-group">
                      {MONITOR_MODES.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`lp-seg-btn ${
                            looper.monitorMode === m.id
                              ? m.id === "off"
                                ? "is-on"
                                : looper.switchInputKind === "mic"
                                  ? "is-warn-on"
                                  : "is-on"
                              : ""
                          }`}
                          aria-pressed={looper.monitorMode === m.id}
                          title={m.hint}
                          onClick={() => looper.setMonitorMode(m.id)}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="lp-bay" role="group" aria-label="Live monitor effects chain">
                    <span className="lp-bay-title">RIG</span>
                    <div className="lp-seg-group">
                      {RIG_TARGETS.map((rt) => (
                        <button
                          key={rt.id}
                          type="button"
                          className={`lp-seg-btn ${looper.monitorSettings.rigTarget === rt.id ? (rt.id === "vocal" ? "is-vocal-on" : "is-on") : ""}`}
                          aria-pressed={looper.monitorSettings.rigTarget === rt.id}
                          title={rt.hint}
                          onClick={() => looper.updateMonitor({ rigTarget: rt.id })}
                        >
                          {rt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {outputs.supported && outputs.devices.length > 1 ? (
                    <select
                      className="lp-select lp-out-select"
                      aria-label="Audio output device"
                      value={outputs.id}
                      onChange={(e) => chooseOutput(e.currentTarget.value)}
                    >
                      {outputs.devices.map((d) => (
                        <option key={d.id || "sys"} value={d.id}>{d.label}</option>
                      ))}
                    </select>
                  ) : null}

                  <button
                    type="button"
                    className={`lp-pill lp-switch-pill ${
                      looper.switchTrigger
                        ? looper.switchInputKind !== "interface"
                          ? "is-warn-on"
                          : "is-on"
                        : ""
                    } ${switchLedLit ? "is-flash" : ""}`}
                    aria-pressed={looper.switchTrigger}
                    title="Guitar pickup-switch trigger"
                    onClick={looper.toggleSwitchTrigger}
                  >
                    <span className={`lp-switch-led ${switchLedLit ? "is-lit" : ""}`} aria-hidden="true" />
                    <span>
                      {looper.switchTrigger
                        ? looper.switchInputKind !== "interface"
                          ? "Switch (mic)"
                          : "Switch"
                        : looper.switchTriggerMode === "auto" && looper.switchInputKind === "mic"
                          ? "Switch (off)"
                          : "Switch"}
                    </span>
                  </button>

                  <div className="lp-bay" role="group" aria-label="Pickup switch sensitivity">
                    <div className="lp-seg-group">
                      {SWITCH_SENS_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`lp-seg-btn ${looper.switchSensitivity === opt.id ? "is-on" : ""}`}
                          aria-pressed={looper.switchSensitivity === opt.id}
                          onClick={() => looper.setSwitchSensitivity(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Row 2: Fine Monitor Levels & Sync/Timing */}
                <div className="lp-mon-sliders" role="group" aria-label="Monitor adjustments">
                  <Knob
                    label="Vol"
                    ariaLabel="Live monitor volume"
                    min={0}
                    max={150}
                    value={Math.round(looper.monitorSettings.level * 100)}
                    readout={`${Math.round(looper.monitorSettings.level * 100)}%`}
                    onChange={(v) => looper.updateMonitor({ level: v / 100 })}
                    onReset={() => looper.updateMonitor({ level: 0.92 })}
                  />
                  <Knob
                    label="Gain"
                    ariaLabel="Monitor input gain"
                    min={-12}
                    max={18}
                    step={0.5}
                    value={looper.monitorSettings.inputGainDb}
                    readout={formatDb(looper.monitorSettings.inputGainDb)}
                    onChange={(v) => looper.updateMonitor({ inputGainDb: v })}
                    onReset={() => looper.updateMonitor({ inputGainDb: 0 })}
                  />
                  <Knob
                    label="FX"
                    ariaLabel="Monitor FX dry wet mix"
                    min={0}
                    max={100}
                    value={looper.monitorSettings.fxMix}
                    readout={looper.monitorSettings.fxMix === 0 ? "Dry" : `${looper.monitorSettings.fxMix}%`}
                    onChange={(v) => looper.updateMonitor({ fxMix: v })}
                    onReset={() => looper.updateMonitor({ fxMix: 100 })}
                  />
                  <Knob
                    label="Pan"
                    ariaLabel="Monitor stereo pan"
                    min={-100}
                    max={100}
                    step={5}
                    value={Math.round(looper.monitorSettings.pan * 100)}
                    readout={formatPan(looper.monitorSettings.pan)}
                    onChange={(v) => looper.updateMonitor({ pan: v / 100 })}
                    onReset={() => looper.updateMonitor({ pan: 0 })}
                  />
                </div>

                <div className="lp-sync-controls">
                  <Knob
                    label="Trim"
                    ariaLabel="Sync offset trim"
                    min={-120}
                    max={180}
                    step={2}
                    value={looper.offsetTrimMs}
                    readout={`${looper.offsetTrimMs > 0 ? "+" : ""}${looper.offsetTrimMs}ms`}
                    onChange={looper.setOffsetTrimMs}
                    onReset={() => looper.setOffsetTrimMs(0)}
                  />
                  <Knob
                    label="Tight"
                    ariaLabel="Default groove tighten"
                    min={0}
                    max={100}
                    step={5}
                    value={looper.defaultTighten}
                    readout={`${looper.defaultTighten}%`}
                    onChange={looper.setDefaultTighten}
                  />
                  <button
                    type="button"
                    className={`lp-pill lp-align-pill ${looper.autoAlign ? "is-on" : ""}`}
                    aria-pressed={looper.autoAlign}
                    onClick={looper.toggleAutoAlign}
                  >
                    <Glyph name="spark" size={11} />
                    <span>Auto-Align</span>
                  </button>
                  <div className="lp-bay" role="group" aria-label="Start mode">
                    <span className="lp-bay-title">START</span>
                    <div className="lp-seg-group">
                      <button
                        type="button"
                        className={`lp-seg-btn ${looper.startMode === "count-in" ? "is-on" : ""}`}
                        aria-pressed={looper.startMode === "count-in"}
                        onClick={() => looper.setStartMode("count-in")}
                      >
                        Count
                      </button>
                      <button
                        type="button"
                        className={`lp-seg-btn ${looper.startMode === "on-strum" ? "is-on" : ""}`}
                        aria-pressed={looper.startMode === "on-strum"}
                        onClick={() => looper.setStartMode("on-strum")}
                      >
                        Strum
                      </button>
                    </div>
                  </div>
                  <span className="lp-bar-stepper" aria-label="Custom bar count">
                    <span className="lp-bay-title">BARS</span>
                    <button
                      type="button"
                      className="lp-step-btn"
                      disabled={barsLocked || looper.activeBars <= MIN_LOOP_BARS}
                      aria-label="Fewer bars"
                      onClick={() => stepBars(-1)}
                    >
                      −
                    </button>
                    <input
                      className="lp-bars-input"
                      type="number"
                      aria-label="Custom loop bars"
                      min={MIN_LOOP_BARS}
                      max={MAX_LOOP_BARS}
                      disabled={barsLocked}
                      value={barsDraft ?? (looper.barChoice === "free" ? looper.activeBars : looper.barChoice)}
                      onChange={(e) => editCustomBars(e.currentTarget.value)}
                      onBlur={commitCustomBars}
                      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                    />
                    <button
                      type="button"
                      className="lp-step-btn"
                      disabled={barsLocked || looper.activeBars >= MAX_LOOP_BARS}
                      aria-label="More bars"
                      onClick={() => stepBars(1)}
                    >
                      +
                    </button>
                  </span>
                  <button
                    type="button"
                    className={`lp-pill ${looper.autoFadeClick ? "is-on" : ""}`}
                    aria-pressed={looper.autoFadeClick}
                    onClick={looper.toggleAutoFadeClick}
                  >
                    Fade click
                  </button>
                </div>
              </section>
            ) : null}

            {/* Local Loop Library Drawer */}
            {libraryOpen ? (
              <LoopLibraryPanel
                sessions={looper.librarySessions}
                activeSessionId={looper.activeSessionId}
                sessionName={looper.sessionName}
                sessionStarred={looper.sessionStarred}
                sessionSaveState={looper.sessionSaveState}
                hasAnyLayers={looper.hasAnyLayers}
                busyRecording={
                  looper.phase === "recording" ||
                  looper.phase === "overdubbing" ||
                  looper.phase === "count-in" ||
                  looper.phase === "armed-overdub" ||
                  looper.phase === "calibrating"
                }
                bpm={looper.bpm}
                beatsPerBar={looper.beatsPerBar}
                partCount={looper.parts.filter((p) => p.hasAudio).length || looper.parts.length}
                layerCount={looper.parts.reduce((sum, p) => sum + p.layerCount, 0)}
                onRenameCurrent={looper.renameCurrentSession}
                onSaveNow={looper.saveCurrentSessionNow}
                onSaveCopy={looper.saveSessionCopy}
                onNewSession={looper.newSession}
                onLoadSession={looper.loadSavedSession}
                onRenameSession={looper.renameSavedSession}
                onToggleStar={looper.toggleStarSavedSession}
                onDuplicateSession={looper.duplicateSavedSession}
                onDeleteSession={looper.deleteSavedSession}
                onClose={() => setLibraryOpen(false)}
              />
            ) : null}

            {/* Recorded Tracks Mixer Strip (sits right at top of workbench once you record!) */}
            {looper.layers.length > 0 ? (
              <section className="lp-layers" aria-label="Loop layers">
                <div className="lp-layers-bar">
                  <div className="lp-layers-bar-left">
                    {looper.sessionName ? (
                      <button
                        type="button"
                        className="lp-pill lp-session-chip"
                        title="Open Loop Library"
                        onClick={() => setLibraryOpen(true)}
                      >
                        <span className={`lp-lib-save-dot is-${looper.sessionSaveState}`} aria-hidden="true" />
                        <span>{looper.sessionName}</span>
                      </button>
                    ) : null}
                    <span className="lp-layer-meta">
                      {looper.activeBars}b
                    </span>
                  </div>
                  <div className="lp-layers-bar-right">
                    {looper.canShrinkBars ? (
                      <button
                        type="button"
                        className="lp-key is-amber"
                        aria-label={`Back to ${looper.baseLoopBars} bars`}
                        title={`Back to ${looper.baseLoopBars} bars`}
                        onClick={looper.shrinkLoopLength}
                      >
                        ←{looper.baseLoopBars}b
                      </button>
                    ) : null}
                    {looper.activeBars * 2 <= MAX_LOOP_BARS ? (
                      <button type="button" className="lp-key" aria-label="Double the loop length" title="Double the loop length" onClick={looper.doubleLoopLength}>
                        ×2
                      </button>
                    ) : null}
                  </div>
                </div>
                {looper.layers.map((layer, idx) => (
                  <TrackLane
                    key={layer.id}
                    layer={layer}
                    index={idx}
                    bars={looper.activeBars}
                    beatsPerBar={looper.beatsPerBar}
                    soloed={looper.soloId === layer.id}
                    registerCursor={registerCursor}
                    onUpdate={looper.updateLayer}
                    onAutoAlign={looper.autoAlignLayer}
                    onSolo={looper.toggleSolo}
                    onRemove={looper.removeLayer}
                  />
                ))}
              </section>
            ) : null}

            {/* Always-Ready Guitar-First FX Pedalboard (Guitar only by default; Vocal 1 click away) */}
            {pedalsOpen ? (
              <EffectsPanel
                rig={rigTab}
                guitar={looper.pedalboard}
                vocal={looper.vocalboard}
                monitor={looper.monitorSettings}
                runtime={looper.monitorRuntimeState}
                pausedForMic={looper.monitorPausedForMic}
                liveRig={looper.activeLiveRig}
                printPedals={looper.printPedals}
                getMeters={looper.getMonitorMeters}
                onMonitor={looper.updateMonitor}
                onWake={looper.wakeMonitor}
                onGuitar={looper.updatePedalboard}
                onGuitarPreset={looper.applyPedalPreset}
                onResetGuitar={looper.resetPedalboard}
                onVocal={looper.updateVocalboard}
                onVocalPreset={looper.applyVocalPreset}
                onResetVocal={looper.resetVocalboard}
                onTogglePrint={looper.togglePrintPedals}
              />
            ) : null}
          </div>

          {/* RIGHT HARDWARE TURRET: Circular Phase Dial + Transport Footswitches + Song Parts */}
          <aside className="lp-turret">
            <section className="lp-bay-card lp-transport-bay lp-dial-card" data-pool="calm" aria-label="Loop transport">
              <div className="lp-bay-head">
                <div className="lp-bay-head-left">
                  <span className="lp-active-part-chip">
                    <strong>{activePart?.label ?? "A"}</strong>
                    <input
                      type="text"
                      className="lp-part-rename"
                      aria-label={`Name of part ${activePart?.label ?? "A"}`}
                      title="Rename this part"
                      maxLength={18}
                      value={activePart?.name ?? "Verse"}
                      onChange={(e) => looper.updatePart(looper.activePartId, { name: e.currentTarget.value })}
                      onBlur={(e) => {
                        if (!e.currentTarget.value.trim()) {
                          looper.updatePart(looper.activePartId, { name: defaultPartName(Math.max(0, looper.parts.findIndex((pt) => pt.id === looper.activePartId))) });
                        }
                      }}
                      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                    />
                  </span>
                </div>
              </div>

              <button
                type="button"
                className="lp-dial-button"
                onClick={looper.pedalPress}
                aria-label={primaryLabel}
              >
                <svg viewBox="0 0 268 268" className="lp-dial-svg" aria-hidden="true">
                  <circle className="lp-ring-bg" cx="134" cy="134" r={RING_R} />
                  <circle className="lp-ring-inner" cx="134" cy="134" r={RING_R - 18} />
                  <circle ref={strumRingRef} className="lp-ring-strum" cx="134" cy="134" r={RING_R - 14} />

                  {beatTicks.map((t) => (
                    <line
                      key={t.i}
                      className={`lp-ring-tick ${t.isFirst ? "is-first" : t.isBar ? "is-bar" : ""}`}
                      x1={t.x1}
                      y1={t.y1}
                      x2={t.x2}
                      y2={t.y2}
                    />
                  ))}

                  <circle
                    ref={arcRef}
                    className="lp-ring-progress"
                    cx="134"
                    cy="134"
                    r={RING_R}
                    strokeDasharray={RING_C}
                    strokeDashoffset={RING_C}
                    transform="rotate(-90 134 134)"
                  />

                  <g ref={needleRef} className="lp-ring-needle" style={{ transformOrigin: "134px 134px" }}>
                    <circle cx="134" cy={134 - RING_R} r="5.5" />
                  </g>
                </svg>
                <div className="lp-dial-center">
                  <span className="lp-dial-kicker">{dialState}</span>
                  <div ref={dialReadoutRef} className="lp-dial-readout">
                    {looper.barChoice === "free" ? "∞" : `${looper.barChoice}b`}
                  </div>
                  {looper.phase === "recording" && !openTake && !looper.pendingCut ? <span className="lp-dial-sub">/ {looper.activeBars}b</span> : null}
                </div>
              </button>

              <div className="lp-beat-leds" aria-hidden="true">
                {Array.from({ length: looper.beatsPerBar }, (_, i) => {
                  const isLit = looper.beat.active && looper.beat.index === i;
                  return (
                    <span key={i} className={`lp-beat-led ${i === 0 ? "is-downbeat" : ""} ${isLit ? "is-lit" : ""}`} />
                  );
                })}
              </div>

              <div className="lp-big-keys">
                <button
                  type="button"
                  className={`lp-main-key lp-drums-key ${drumsActiveNow ? "is-on" : ""}`}
                  aria-pressed={drumsActiveNow}
                  aria-label={drumsButtonLabel}
                  disabled={looper.phase === "calibrating"}
                  title={`${drumsButtonLabel} (D)`}
                  onClick={looper.toggleDrums}
                >
                  <PanelIcon name="drum" size={22} />
                  <span>Drums</span>
                </button>
                <button
                  type="button"
                  className="lp-main-key lp-go-key"
                  aria-label={primaryLabel}
                  title={looper.phase === "empty" && looper.drumsPlaying ? "Count me in, then record (Space)" : `${primaryLabel} (Space)`}
                  onClick={looper.pedalPress}
                >
                  <PanelIcon name={primaryIcon} size={22} />
                  <span>{primaryWord}</span>
                </button>
              </div>

              <div className="lp-turret-controls">
                <button
                  type="button"
                  className="lp-key"
                  disabled={((looper.phase === "empty" || looper.phase === "stopped") && !looper.drumsPlaying) || looper.phase === "calibrating"}
                  aria-label="Stop"
                  title="Stop (S)"
                  onClick={looper.togglePlayStop}
                >
                  <PanelIcon name="stop" size={16} />
                </button>
                {looper.phase === "recording" || looper.phase === "overdubbing" ? (
                  <button
                    type="button"
                    className={`lp-key ${looper.pendingCut ? "is-amber" : ""}`}
                    aria-label="End at the next bar"
                    title="End at the next bar (O)"
                    onClick={looper.endTakeAtBar}
                  >
                    <PanelIcon name="cut" size={16} />
                  </button>
                ) : (
                  <button type="button" className="lp-key" disabled={!looper.canUndo} aria-label="Undo" title="Undo (U)" onClick={looper.undoLayer}>
                    <PanelIcon name="undo" size={16} />
                  </button>
                )}
                <button
                  type="button"
                  className="lp-key lp-restore-btn"
                  disabled={looper.restorableName === null || (looper.phase !== "empty" && looper.phase !== "stopped" && looper.phase !== "playing")}
                  aria-label={looper.restorableName === null ? "Bring back" : `Bring back ${looper.restorableName}`}
                  title={looper.restorableName === null ? "Bring back what you removed (R)" : `Bring back ${looper.restorableName} (R)`}
                  onClick={looper.restoreRemoved}
                >
                  <PanelIcon name="redo" size={16} />
                </button>
                <button
                  type="button"
                  className="lp-key is-quiet"
                  disabled={!looper.hasAnyLayers}
                  aria-label="Clear workspace"
                  title="Clear (the loop stays in the library)"
                  onClick={looper.clearAll}
                >
                  <PanelIcon name="close" size={14} />
                </button>
              </div>

              {looper.error ? (
                <p className="lp-status-line is-error" role="status">{looper.error}</p>
              ) : null}

              {showMicAudioTip ? (
                <div className="lp-mic-tip" role="note">
                  <span>{browserDspActive ? "Headphones, mic mode Standard" : "Use headphones"}</span>
                  <button type="button" className="lp-mini-btn" aria-label="Dismiss microphone tip" onClick={() => setMicTipDismissed(true)}>
                    <Glyph name="close" size={10} />
                  </button>
                </div>
              ) : null}
            </section>

            {/* Song Parts Scene Launcher */}
            <SongPartsBay
              parts={looper.parts}
              activePartId={looper.activePartId}
              queuedPartId={looper.queuedPartId}
              queuedRecordNew={looper.queuedRecordNew}
              partPlayMode={looper.partPlayMode}
              chainRepeatIndex={looper.chainRepeatIndex}
              phase={looper.phase}
              onSelectPart={looper.selectPart}
              onStartNewPart={looper.startNewPart}
              onUpdatePart={looper.updatePart}
              onRemovePart={looper.removePart}
              onSetPlayMode={looper.setPartPlayMode}
            />
          </aside>
        </section>

        {/* Compact Shared Footer */}
        <footer className="guitar-tools-foot" data-pool="calm">
          <button type="button" className="guitar-tools-guitar" onClick={() => setPad(0)} aria-label="Open guitar looper controls">
            <svg viewBox="0 0 42 42" aria-hidden="true">
              <circle cx="21" cy="21" r="17" />
              <circle ref={ring} className="guitar-tools-summon" cx="21" cy="21" r="17" pathLength="1" />
              <path d="M14 16h14M14 21h14M14 26h14" />
            </svg>
            <SummonVisual compact />
          </button>
          <div className="guitar-tools-room-options">
            <span className={`guitar-tools-input-state ${listening ? "is-listening" : ""}`} role="img" aria-label={inputText} title={inputText}><i /></span>
            <button type="button" className="lp-key" aria-pressed={render.mode !== "still"} aria-label={`Room: ${render.value}`} title={`Room: ${render.value}`} onClick={render.cycle}>
              <Glyph name="spark" size={14} />
            </button>
          </div>
          <div className="guitar-tools-input">
            {input.paused ? (
              <button type="button" className="guitar-tools-resume" onClick={() => void input.start()}>Resume</button>
            ) : (
              <InputBar input={input} prominent={!listening} />
            )}
          </div>
        </footer>
      </div>

      {pad !== null ? (
        <GuitarPad
          input={input}
          title={`Looper · ${looper.bpm} bpm`}
          rows={padRows}
          onFire={(i) => padFire[i]()}
        />
      ) : null}
    </main>
  );
}
