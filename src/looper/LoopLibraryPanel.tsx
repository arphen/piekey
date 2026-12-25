// The saved loops.

import { memo, useState, useMemo } from "react";
import { type LoopSessionSummary, formatLoopBytes, formatLoopAge } from "./library";
import { type SessionSaveState } from "./looperApi";
import { Glyph } from "../components/Glyph";
import { PanelIcon, Pips } from "./panel";

/** Hardware Loop Library Drawer — browse, auto-resume, rename, star, duplicate, and manage saved loops. */
export const LoopLibraryPanel = memo(function LoopLibraryPanel({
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
