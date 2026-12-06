// The Ready screen before a session starts, its played start phrase and the room instruments row.
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { midiOf } from "../../listen/pitch";
import type { InputApi } from "../../listen/useInput";
import { createStartPhrase, START_PHRASE_LENGTH } from "../../song/startPhrase";
import type { LeadSheet } from "../../tunes/musicxml";
import { FAMILY_LABEL, FOCUS_LABEL, type Deck, type Focus } from "../../song/deck";
import { today, type Store } from "../../song/leitner";
import { ROLE_LABEL, type SessionPlan } from "../../song/planner";
import { type SessionApi } from "../../song/useSession";
import { partialSessionProgress, type PartialSession } from "../../song/resume";
import { Ear } from "../Ear";
import { NoteTag, noteName as keyName, useNoteKeys } from "../GuitarPad";
import { TuneCheck } from "../../tools/TuneCheck";
import { Glyph } from "../Glyph";
import { READY_KEYS, type RoomTool } from "./shared";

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

// ---------- before: the tune, and a circle that listens ----------

export function RoomInstruments({ onOpen, ready = false, held = null, disabled = false }: { onOpen(tool: RoomTool): void; ready?: boolean; held?: number | null; disabled?: boolean }) {
  return <nav className={`ss-instruments ${ready ? "ss-instruments--ready" : "ss-instruments--running"}`} aria-label="Practice instruments">
    <button type="button" onClick={() => onOpen("tuner")} disabled={disabled} title={ready ? "Hold C in any octave" : "Tuner · Guitar menu → Tune & session"}><Glyph name="tools" size={ready ? 17 : 14} /><span>Tuner</span>{ready ? <NoteTag midi={READY_KEYS[6]} held={held === 6} octave={false} /> : null}</button>
    <button type="button" onClick={() => onOpen("metronome")} disabled={disabled} title={ready ? "Hold C for the instruments, then switch with the guitar menu" : "Metronome · Guitar menu → Tune & session"}><Glyph name="free" size={ready ? 18 : 15} /><span>Metronome</span></button>
    <button type="button" onClick={() => onOpen("looper")} disabled={disabled} title="Human-aligned multi-track guitar looper"><Glyph name="loop" size={ready ? 17 : 14} /><span>Looper</span></button>
  </nav>;
}

const READY_WINDOWS: (number | null)[] = [null, 1, 5, 7, 9, 10];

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
  const say = unavailablePassage ? "Choose this passage again in Songs" : !activeQueue.length
    ? deck.cards.length ? "A little more time for this one" : "No exercise in this score yet"
    : listening
      ? partial ? "Pick up where you left off" : "Ready when you are"
      : input.status === "starting"
        ? "Connecting your guitar…"
        : input.paused
          ? "Wake up the sound"
          : "Let’s hear your guitar";
  const inputLabel = listening ? "Guitar listening" : input.status === "starting" ? "Opening input" : input.paused ? "Audio suspended" : "Input off";
  const startLabel = listening ? (partial ? "Resume session" : "Begin session") : input.status === "starting" ? "Opening input…" : input.paused ? "Resume listening" : input.status === "error" ? "Reconnect input" : "Enable listening";
  const isWholeSelected = Boolean(wholeCardId && plan.length === 1 && plan[0] === wholeCardId);
  const cycleWindow = () => {
    const idx = READY_WINDOWS.indexOf(windowP);
    onWindow(READY_WINDOWS[(idx + 1) % READY_WINDOWS.length]);
  };
  const winLabel = windowP === null ? `Frets ${deck.window.p}–${deck.window.p + 3} (auto)` : `Frets ${windowP}–${windowP + 3}`;
  const playedMins = partial && partial.activeMs >= 30000 ? Math.max(1, Math.round(partial.activeMs / 60000)) : 0;
  return (
    <div className="ss-ready ss-ready-flow">
      <div className="ss-ready-story">
        <div className="ss-ready-eyebrow">
          <span className="ss-ready-key">{sheet.keySignature}</span>
          <p className="ss-kicker">{focus !== "all" ? FOCUS_LABEL[focus] : days > 1 ? `Day ${days}` : "In the room"}</p>
          {partialProgress ? (
            <span className="ss-ready-meta">{partialProgress.done}/{partialProgress.total} done · {partialProgress.remaining} left</span>
          ) : plan.length > 0 ? (
            <span className="ss-ready-meta">{plan.length} · ~{shaped.minutes}m{from.size > 1 ? ` · ${from.size} tunes` : ""}</span>
          ) : null}
        </div>
        <h1 className="ss-display">{sheet.title}</h1>
        {partial && partialProgress ? (
          <div className="ss-resume-banner" role="region" aria-label="Unfinished session">
            <div className="ss-resume-copy">
              <strong>Unfinished session</strong>
              <span>
                {partialProgress.done} of {partialProgress.total} done · {partialProgress.remaining} left
                {playedMins ? ` · ${playedMins}m played` : ""}
              </span>
            </div>
            <div className="ss-resume-actions">
              <button type="button" className="ss-resume-go" disabled={!keysOn} onClick={onResume}>
                Resume
              </button>
              <button type="button" className="ss-resume-discard" disabled={!keysOn} onClick={onDiscardPartial}>
                Start fresh
              </button>
            </div>
          </div>
        ) : shaped.why || shaped.sideWhy ? (
          <p className="ss-focus">
            {shaped.why}
            {shaped.why && shaped.sideWhy ? " · " : ""}
            {shaped.sideWhy ? <span>{shaped.sideWhy}</span> : null}
          </p>
        ) : null}
        {(wholeCardId && !isWholeSelected) || hearCardId ? (
          <div className="ss-whole-actions">
            {wholeCardId && !isWholeSelected ? (
              <button
                type="button"
                className="ss-whole-jump"
                disabled={!keysOn || unavailablePassage}
                onClick={() => onStartCard(wholeCardId)}
              >
                <Glyph name="play" size={14} />
                <span>Play the whole tune</span>
                <small>scrolling score · jump right in</small>
              </button>
            ) : null}
            {hearCardId ? (
              <button
                type="button"
                className="ss-whole-hear"
                disabled={!keysOn || unavailablePassage}
                onClick={() => onStartCard(hearCardId)}
                title="Listen to the whole tune once through before practising"
              >
                <span>Hear the tune</span>
              </button>
            ) : null}
          </div>
        ) : null}
        {first ? (
          <div className="ss-ready-preview">
            <ol className="ss-ready-queue">
              {activeQueue.slice(0, 3).map((id, i) => {
                const card = byId.get(id);
                if (!card) return null;
                const blocksSource = partial ? partial.blocks : shaped.blocks;
                const role = blocksSource.find((b) => b.cards.includes(id))?.role;
                const cardState = session.store.cards[id];
                const cardBpm = cardState?.bestCleanBpm ?? cardState?.bpm ?? card.bpm;
                const num = (partial ? partial.pos : 0) + i + 1;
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
                        <small>
                          {role ? `${ROLE_LABEL[role]} · ` : ""}
                          {FAMILY_LABEL[card.family]}
                          {card.goalBpm > card.bpm ? ` · ♩${cardBpm}→${card.goalBpm}` : ""}
                          {from.size > 1 ? ` · ${card.tune}` : ""}
                        </small>
                      </span>
                      <span className="ss-ready-go" aria-hidden="true">↗</span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {activeQueue.length > 3 ? (
              <p className="ss-ready-more">+{activeQueue.length - 3} more {partial ? "left in session" : "in queue"}</p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="ss-ready-arrival">
        <span className={`ss-connection ${listening ? "is-live" : ""}`}><i />{inputLabel}</span>
        <Ear input={input} size="big" ring={ring} />
        {listening && activeQueue.length > 0 ? (
          <ol className="ss-phrase-steps" aria-label={`Start phrase progress: ${phraseNotes.length} of ${START_PHRASE_LENGTH} notes`}>
            {Array.from({ length: START_PHRASE_LENGTH }, (_, i) => (
              <li key={i} className={phraseNotes[i] !== undefined ? "is-lit" : ""}>
                {phraseNotes[i] !== undefined ? keyName(phraseNotes[i]) : String(i + 1)}
              </li>
            ))}
          </ol>
        ) : null}
        <p className="ss-say" aria-live="polite">{say}</p>
        {listening && activeQueue.length > 0 && !tuned ? <TuneCheck input={input} onDone={onTuned} onSkip={onTuned} /> : null}
        <p className="ss-ready-instruction">
          {unavailablePassage ? "Return to Songs to choose a passage with melody notes in this arrangement." : !activeQueue.length
            ? deck.cards.length ? "Hold F below for more time, or open free play." : "Free play is always available."
            : listening ? (partial ? "Play 3 fretted notes to resume · open strings stay free" : "Play 3 fretted notes to begin · open strings stay free") : input.paused ? "Tap to wake audio, then play to begin." : "Connect an interface or allow the microphone."}
        </p>
        {input.error ? <p className="ss-input-detail" role="status">{input.error}</p> : null}
        <button
          type="button"
          className="ss-begin"
          disabled={!keysOn || unavailablePassage || input.status === "starting" || (listening && !activeQueue.length)}
          onClick={listening ? primaryStart : () => void input.start()}
        >
          {startLabel}<span aria-hidden="true">↗</span>
        </button>
        <button type="button" className="ss-self-begin" onClick={onSelfBegin} disabled={!keysOn || !plan.length}>
          <NoteTag midi={READY_KEYS[4]} held={held === 4} octave={false} /> <span>Practise without scoring</span>
        </button>
      </div>

      <div className="ss-ready-options">
        <p className="ss-section-label">These notes open options · hold in any octave</p>
        <ul className={`ss-acts ${listening && keysOn ? "is-armed" : ""}`} aria-label="played on the guitar">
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
          <li>
            <button type="button" onClick={onLength} disabled={!keysOn}>
              <NoteTag midi={READY_KEYS[3]} held={held === 3} octave={false} />
              <span>{length}</span>
            </button>
          </li>
          <li>
            <button type="button" onClick={cycleWindow} disabled={!keysOn} title="Region of the neck for warm-ups, scales and reading lines (never restricts how you finger the melody)">
              <span>{winLabel}</span>
            </button>
          </li>
          {guests.length ? (
            <li>
              <button type="button" onClick={onMix} title={guests.join(" · ")} disabled={!keysOn}>
                <NoteTag midi={READY_KEYS[2]} held={held === 2} octave={false} />
                <span>{mix ? `Mix · ${guests.length + 1} tunes` : "Mix · this tune"}</span>
              </button>
            </li>
          ) : null}
          {onChooseTune ? <li><button type="button" onClick={onChooseTune} disabled={!keysOn}><NoteTag midi={READY_KEYS[5]} held={held === 5} octave={false} /><span>Choose tune</span></button></li> : null}
        </ul>
        <RoomInstruments onOpen={onTools} ready held={held} disabled={!keysOn} />
      </div>
    </div>
  );
}
