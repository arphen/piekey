// The Ready screen before a session starts: center-centric tuner & listening core flanked by session preview and room controls.
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { midiOf } from "../../listen/pitch";
import type { InputApi } from "../../listen/useInput";
import { createStartPhrase, START_PHRASE_LENGTH } from "../../song/startPhrase";
import type { LeadSheet } from "../../tunes/musicxml";
import { FAMILY_LABEL, FOCUS_LABEL, type Deck, type Focus } from "../../song/deck";
import { today, type Store } from "../../song/leitner";
import { type Role, type SessionPlan } from "../../song/planner";
import { type SessionApi } from "../../song/useSession";
import { partialSessionProgress, type PartialSession } from "../../song/resume";
import { Ear } from "../Ear";
import { NoteTag, noteName as keyName, useNoteKeys } from "../GuitarPad";
import { TuneCheck } from "../../tools/TuneCheck";
import { Glyph } from "../Glyph";
import { READY_KEYS, type RoomTool } from "./shared";

const SHORT_ROLE: Record<Role, string> = {
  carry: "Carried",
  warmup: "Warm-up",
  focus: "Focus",
  review: "Review",
  side: "Side",
  music: "",
};

function streak(store: Store): number {
  const days = new Set(store.sessions.map((s) => s.date));
  let n = 0;
  const d = new Date();
  if (!days.has(today(d))) d.setDate(d.getDate() - 1);
  while (days.has(today(d))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

/** The guitar's start phrase: any 3 distinct fretted notes in succession. Fills the listening ring in 3 clear steps; open strings stay free for tuning, and single held notes never trigger it. */
function useStartPhrase(input: InputApi, enabled: boolean, onStart: () => void): { ring: RefObject<SVGCircleElement>; notes: number[] } {
  const ring = useRef<SVGCircleElement>(null);
  const [notes, setNotes] = useState<number[]>([]);
  const cb = useRef(onStart);
  cb.current = onStart;
  const listening = input.status === "listening" && !input.paused;
  const { subscribe } = input;
  useEffect(() => {
    const setRing = (p: number) => {
      if (ring.current) ring.current.style.strokeDashoffset = String(1 - p);
    };
    setRing(0);
    setNotes([]);
    if (!enabled || !listening) return;
    const tracker = createStartPhrase();
    let shownKey = "";
    return subscribe((f) => {
      const state = tracker.step(midiOf(f), f.now);
      setRing(state.progress);
      const nextKey = state.notes.join(",");
      if (nextKey !== shownKey) {
        shownKey = nextKey;
        setNotes(state.notes);
      }
      if (state.fired) cb.current();
    });
  }, [enabled, listening, subscribe]);
  return { ring, notes };
}

// ---------- before: tuner in the middle, session and room controls orbiting it ----------

export function RoomInstruments({ onOpen, ready = false, held = null, disabled = false }: { onOpen(tool: RoomTool): void; ready?: boolean; held?: number | null; disabled?: boolean }) {
  return (
    <nav className={`ss-instruments ${ready ? "ss-instruments--ready" : "ss-instruments--running"}`} aria-label="Practice instruments">
      <button type="button" onClick={() => onOpen("tuner")} disabled={disabled} title={ready ? "Hold C in any octave" : "Tuner · Guitar menu → Tune & session"}><Glyph name="tools" size={ready ? 15 : 14} /><span>Tuner</span>{ready ? <NoteTag midi={READY_KEYS[6]} held={held === 6} octave={false} /> : null}</button>
      <button type="button" onClick={() => onOpen("metronome")} disabled={disabled} title={ready ? "Hold C for the instruments, then switch with the guitar menu" : "Metronome · Guitar menu → Tune & session"}><Glyph name="free" size={ready ? 15 : 15} /><span>Metronome</span></button>
      <button type="button" onClick={() => onOpen("looper")} disabled={disabled} title="Guitar looper"><Glyph name="loop" size={ready ? 15 : 14} /><span>Looper</span></button>
      <button type="button" onClick={() => onOpen("studio")} disabled={disabled} title="Recording Studio"><Glyph name="record" size={ready ? 15 : 14} /><span>Record</span></button>
    </nav>
  );
}

const READY_WINDOWS: (number | null)[] = [null, 1, 5, 7, 9, 10];
const MAX_PREVIEW = 6;

export interface ReadySongChip {
  id: string;
  title: string;
  key: string;
}

function shortScopeLabel(length: string): string {
  const s = length.replace(/^Session ·\s*/i, "").replace(/^Length ·\s*/i, "");
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export function Ready({
  deck,
  session,
  sheet,
  input,
  plan,
  shaped,
  length,
  onLength,
  partial,
  onResume,
  onDiscardPartial,
  onBegin,
  onSelfBegin,
  onStartFromCard,
  onStartCard,
  wholeCardId,
  hearCardId,
  windowP,
  onWindow,
  onFree,
  onSettings,
  onChooseTune,
  onTools,
  keysOn,
  tuned,
  onTuned,
  onRetune,
  curriculum = false,
  activeSongs = [],
  skippedTunes = [],
  onIncludeSkipped,
  guests,
  mix,
  onMix,
  focus,
  unavailablePassage,
}: {
  deck: Deck;
  session: SessionApi;
  sheet: LeadSheet;
  input: InputApi;
  plan: string[];
  shaped: SessionPlan;
  length: string; // the session's scope or length, as it reads
  onLength(): void;
  partial: PartialSession | null;
  onResume(): void;
  onDiscardPartial(): void;
  onBegin(): void;
  onSelfBegin(): void;
  onStartFromCard(cardId: string): void;
  onStartCard(cardId: string): void;
  wholeCardId?: string;
  hearCardId?: string;
  windowP: number | null;
  onWindow(p: number | null): void;
  onFree(): void;
  onSettings(): void;
  onChooseTune?(): void;
  onTools(tool: RoomTool): void;
  keysOn: boolean;
  tuned: boolean;
  onTuned(): void;
  onRetune?(): void;
  curriculum?: boolean;
  activeSongs?: ReadySongChip[];
  skippedTunes?: { id: string; title: string }[];
  onIncludeSkipped?(ids: readonly string[]): void;
  guests: string[]; // the library's other tunes
  mix: boolean;
  onMix(): void;
  focus: Focus;
  unavailablePassage: boolean;
}) {
  const byId = useMemo(() => new Map(deck.cards.map((c) => [c.id, c])), [deck]);
  const partialProgress = partial ? partialSessionProgress(partial) : null;
  const activeQueue = partial ? partial.queue.slice(partial.pos) : plan;
  const primaryStart = partial ? onResume : onBegin;
  // a short 3-note fretted phrase begins immediately (open strings remain free for quick tuning)
  const { ring, notes: phraseNotes } = useStartPhrase(input, activeQueue.length > 0 && keysOn, primaryStart);
  const held = useNoteKeys(input, keysOn, [READY_KEYS[0], READY_KEYS[1], guests.length ? READY_KEYS[2] : null, READY_KEYS[3], READY_KEYS[4], onChooseTune ? READY_KEYS[5] : null, READY_KEYS[6]], (k) => (k === 0 ? onFree() : k === 1 ? onSettings() : k === 2 ? onMix() : k === 3 ? onLength() : k === 4 ? onSelfBegin() : k === 5 ? onChooseTune?.() : onTools("tuner")), true);
  const from = new Set(activeQueue.map((id) => byId.get(id)?.tune).filter(Boolean));
  const listening = input.status === "listening" && !input.paused;
  const first = byId.get(activeQueue[0]);
  const days = streak(session.store);

  const songList = activeSongs.length ? activeSongs : [{ id: sheet.id, title: sheet.title, key: sheet.keySignature }];
  const isMultiSong = mix && (from.size > 1 || songList.length > 1 || (curriculum && songList.length + skippedTunes.length > 1));
  const inPlanTuneIds = useMemo(
    () => new Set(activeQueue.map((id) => byId.get(id)?.tuneId).filter(Boolean)),
    [activeQueue, byId],
  );

  const inputLabel = listening
    ? input.remoteMic?.status === "connected"
      ? `${input.remoteMic.phoneName ?? "Phone"} mic${input.remoteMic.phoneMuted ? " (muted)" : ""}`
      : "Listening"
    : input.status === "starting"
      ? "Connecting…"
      : input.paused
        ? "Audio paused"
        : "Input off";
  const startLabel = listening ? (partial ? "Resume session" : "Begin session") : input.status === "starting" ? "Connecting…" : input.paused ? "Wake audio" : input.status === "error" ? "Reconnect" : "Enable mic";
  const isWholeSelected = Boolean(wholeCardId && plan.length === 1 && plan[0] === wholeCardId);
  const cycleWindow = () => {
    const idx = READY_WINDOWS.indexOf(windowP);
    onWindow(READY_WINDOWS[(idx + 1) % READY_WINDOWS.length]);
  };
  const winLabel = windowP === null ? `Frets ${deck.window.p}–${deck.window.p + 3}` : `Frets ${windowP}–${windowP + 3}`;
  const playedMins = partial && partial.activeMs >= 30000 ? Math.max(1, Math.round(partial.activeMs / 60000)) : 0;
  const heading = isMultiSong ? "Today’s session" : sheet.title;
  const eyebrow = focus !== "all" ? FOCUS_LABEL[focus] : isMultiSong ? "Curriculum" : days > 1 ? `Day ${days}` : "In the room";

  const statusNote = unavailablePassage
    ? shaped.why || "Choose this passage again in Songs."
    : !activeQueue.length
      ? deck.cards.length ? "Try another scope or free play." : "No exercises in this score yet."
      : !listening
        ? input.paused ? "Tap to wake audio" : "Connect guitar or allow mic"
        : null;

  return (
    <div className="ss-ready ss-ready-hud">
      {/* Top whisper identity — multi-song curriculum or single tune */}
      <header className="ss-ready-top">
        <div className="ss-ready-eyebrow">
          {!isMultiSong && sheet.keySignature ? <span className="ss-ready-key">{sheet.keySignature}</span> : null}
          <p className="ss-kicker">{eyebrow}</p>
          {partialProgress ? (
            <span className="ss-ready-meta">{partialProgress.done}/{partialProgress.total} · {partialProgress.remaining} left</span>
          ) : plan.length > 0 ? (
            <span className="ss-ready-meta">{plan.length} · ~{shaped.minutes}m{isMultiSong ? ` · ${songList.length} songs` : ""}</span>
          ) : null}
        </div>
        <h1 className="ss-ready-title">{heading}</h1>
        {isMultiSong ? (
          <ul className="ss-ready-songs" aria-label="Songs in this session">
            {songList.map((s) => (
              <li key={s.id} className={inPlanTuneIds.has(s.id) ? "is-in" : ""}>
                {s.key ? <em>{s.key}</em> : null}
                <span>{s.title}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {partial && partialProgress ? (
          <div className="ss-resume-banner" role="region" aria-label="Unfinished session">
            <span className="ss-resume-copy">
              <strong>Unfinished</strong> · {partialProgress.done === 0 && partial.visit
                ? `In progress · ♩${partial.visit.bpm} · ${partialProgress.remaining} left`
                : `${partialProgress.done} of ${partialProgress.total} done · ${partialProgress.remaining} left`}{playedMins ? ` · ${playedMins}m` : ""}
            </span>
            <span className="ss-resume-actions">
              <button type="button" className="ss-resume-go" disabled={!keysOn} onClick={onResume}>Resume</button>
              <button type="button" className="ss-resume-discard" disabled={!keysOn} onClick={onDiscardPartial}>Fresh</button>
            </span>
          </div>
        ) : shaped.why && !unavailablePassage ? (
          <p className="ss-focus">{shaped.why}</p>
        ) : null}
      </header>

      {/* Center-centric 3-zone spatial stage */}
      <div className="ss-ready-arena">
        {/* LEFT WING — Session content preview */}
        <aside className="ss-ready-wing ss-ready-wing-left" aria-label="Session plan">
          <div className="ss-wing-head">
            <span>Up next</span>
            {activeQueue.length > 0 ? <em>{activeQueue.length} · ~{shaped.minutes}m</em> : null}
          </div>
          {first ? (
            <div className="ss-ready-preview">
              <ol className="ss-ready-queue">
                {activeQueue.slice(0, MAX_PREVIEW).map((id, i) => {
                  const card = byId.get(id);
                  if (!card) return null;
                  const blocksSource = partial ? partial.blocks : shaped.blocks;
                  const role = blocksSource.find((b) => b.cards.includes(id))?.role;
                  const cardState = session.store.cards[id];
                  const cardBpm = cardState?.bestCleanBpm ?? cardState?.bpm ?? card.bpm;
                  const num = (partial ? partial.pos : 0) + i + 1;
                  const meta = [
                    isMultiSong && card.tune ? card.tune : null,
                    role && SHORT_ROLE[role] ? SHORT_ROLE[role] : FAMILY_LABEL[card.family],
                    card.goalBpm > card.bpm ? `♩${cardBpm}→${card.goalBpm}` : null,
                  ].filter(Boolean).join(" · ");
                  return (
                    <li key={`${num}:${id}`} className={`fam-${card.family}`}>
                      <button
                        type="button"
                        className="ss-ready-row"
                        disabled={!keysOn}
                        onClick={() => (partial && i === 0 ? onResume() : onStartFromCard(id))}
                      >
                        <span className="ss-ready-num">{String(num).padStart(2, "0")}</span>
                        <span className="ss-ready-copy">
                          <strong>{card.title}</strong>
                          <small>{meta}</small>
                        </span>
                        <span className="ss-ready-go" aria-hidden="true">↗</span>
                      </button>
                    </li>
                  );
                })}
              </ol>
              {activeQueue.length > MAX_PREVIEW ? (
                <p className="ss-ready-more">+{activeQueue.length - MAX_PREVIEW} more</p>
              ) : null}
            </div>
          ) : (
            <p className="ss-wing-empty">{unavailablePassage ? shaped.why : "Nothing queued"}</p>
          )}
          {skippedTunes.length > 0 && onIncludeSkipped ? (
            <div className="ss-skipped-notice" role="status">
              <span>{skippedTunes.length} sparse {skippedTunes.length === 1 ? "song" : "songs"} skipped</span>
              <button
                type="button"
                className="ss-skipped-btn"
                disabled={!keysOn}
                onClick={() => onIncludeSkipped(skippedTunes.map((t) => t.id))}
                title={`Include ${skippedTunes.map((t) => t.title).join(", ")}`}
              >
                Include
              </button>
            </div>
          ) : null}
        </aside>

        {/* CENTER STAGE — Listening orb & precision visual tuner */}
        <section className="ss-ready-center" aria-label="Tuner and session start">
          <span className={`ss-connection ${listening ? "is-live" : ""}`}><i />{inputLabel}</span>

          <div className="ss-ready-orb">
            <Ear input={input} size="big" ring={ring} />
          </div>

          {listening && activeQueue.length > 0 ? (
            <div className="ss-phrase-row" title="Play any 3 fretted notes to begin · open strings stay free for tuning">
              <ol className="ss-phrase-steps" aria-label={`Start phrase: ${phraseNotes.length} of ${START_PHRASE_LENGTH} notes`}>
                {Array.from({ length: START_PHRASE_LENGTH }, (_, i) => (
                  <li key={i} className={phraseNotes[i] !== undefined ? "is-lit" : ""}>
                    {phraseNotes[i] !== undefined ? keyName(phraseNotes[i]) : ""}
                  </li>
                ))}
              </ol>
              <span className="ss-phrase-cap">{partial ? "3 notes to resume" : "3 fretted notes"}</span>
            </div>
          ) : null}

          {listening && activeQueue.length > 0 ? (
            !tuned ? (
              <TuneCheck input={input} onDone={onTuned} onSkip={onTuned} />
            ) : onRetune ? (
              <button type="button" className="ss-retune-pill" onClick={onRetune}>
                <span aria-hidden="true">✓</span> Tuned · check strings
              </button>
            ) : null
          ) : null}

          {statusNote ? <p className="ss-ready-note" role="status">{statusNote}</p> : null}
          {input.error ? <p className="ss-input-detail" role="status">{input.error}</p> : null}

          <div className="ss-ready-cta">
            <button
              type="button"
              className="ss-begin"
              disabled={!keysOn || unavailablePassage || input.status === "starting" || (listening && !activeQueue.length)}
              onClick={listening ? primaryStart : () => void input.start()}
            >
              {startLabel}<span aria-hidden="true">↗</span>
            </button>
            <button type="button" className="ss-self-begin" onClick={onSelfBegin} disabled={!keysOn || !plan.length}>
              <NoteTag midi={READY_KEYS[4]} held={held === 4} octave={false} />
              <span>Practise without scoring</span>
            </button>
          </div>
        </section>

        {/* RIGHT WING — Direct jump, session dials & room instruments */}
        <aside className="ss-ready-wing ss-ready-wing-right" aria-label="Session controls">
          {(wholeCardId && !isWholeSelected) || hearCardId ? (
            <div className="ss-wing-group">
              <span className="ss-wing-label">{isMultiSong ? sheet.title : "Direct"}</span>
              <div className="ss-whole-actions">
                {wholeCardId && !isWholeSelected ? (
                  <button
                    type="button"
                    className="ss-whole-jump"
                    disabled={!keysOn || unavailablePassage}
                    onClick={() => onStartCard(wholeCardId)}
                    title="Scrolling score — jump straight into the whole tune"
                  >
                    <Glyph name="play" size={13} />
                    <span>Play the whole tune</span>
                  </button>
                ) : null}
                {hearCardId ? (
                  <button
                    type="button"
                    className="ss-whole-hear"
                    disabled={!keysOn || unavailablePassage}
                    onClick={() => onStartCard(hearCardId)}
                    title="Listen to the tune once through"
                  >
                    <span>Hear the tune</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="ss-wing-group">
            <span className="ss-wing-label">Session</span>
            <ul className={`ss-acts ${listening && keysOn ? "is-armed" : ""}`} aria-label="Session options">
              <li>
                <button type="button" onClick={onLength} disabled={!keysOn} title={length}>
                  <NoteTag midi={READY_KEYS[3]} held={held === 3} octave={false} />
                  <span>{shortScopeLabel(length)}</span>
                </button>
              </li>
              {guests.length ? (
                <li>
                  <button type="button" onClick={onMix} title={guests.join(" · ")} disabled={!keysOn}>
                    <NoteTag midi={READY_KEYS[2]} held={held === 2} octave={false} />
                    <span>{mix ? `Mix · ${guests.length + 1} tunes` : "This tune only"}</span>
                  </button>
                </li>
              ) : null}
              <li>
                <button type="button" onClick={cycleWindow} disabled={!keysOn} title="Neck region for warm-ups, scales & reading">
                  <span>{winLabel}{windowP === null ? " · auto" : ""}</span>
                </button>
              </li>
              {onChooseTune ? (
                <li>
                  <button type="button" onClick={onChooseTune} disabled={!keysOn}>
                    <NoteTag midi={READY_KEYS[5]} held={held === 5} octave={false} />
                    <span>Choose tune</span>
                  </button>
                </li>
              ) : null}
              <li>
                <button type="button" onClick={onFree} disabled={!keysOn}>
                  <NoteTag midi={READY_KEYS[0]} held={held === 0} octave={false} />
                  <span>Free play</span>
                </button>
              </li>
              <li>
                <button type="button" onClick={onSettings} disabled={!keysOn}>
                  <NoteTag midi={READY_KEYS[1]} held={held === 1} octave={false} />
                  <span>Settings</span>
                </button>
              </li>
            </ul>
          </div>

          <RoomInstruments onOpen={onTools} ready held={held} disabled={!keysOn} />
        </aside>
      </div>
    </div>
  );
}
