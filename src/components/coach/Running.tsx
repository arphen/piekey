// The running session screen: coach line, beat meter, timing strip and the stage for the card.
import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import type { InputApi } from "../../listen/useInput";
import type { LeadSheet } from "../../tunes/musicxml";
import { FAMILY_LABEL, type Card, type Deck } from "../../song/deck";
import { fitTiming, timingTolerance } from "../../tunes/scoring";
import { localId } from "../../song/ids";
import { ROLE_LABEL, type Role, type SessionPlan } from "../../song/planner";
import { type ActKind, type Outcome, type SessionApi } from "../../song/useSession";
import { effectivePass } from "../../song/visit";
import { Ear } from "../Ear";
import { NoteTag, noteName as keyName, SummonVisual } from "../GuitarPad";
import { type LabelMode } from "../Fretboard";
import { BeatPulse } from "../PracticeAtmosphere";
import { type ShapeOption } from "../../song/scaleShapes";
import { RoomInstruments } from "./Ready";
import { BoxPips, NotationGuide, ResultMark, StageBeatRail } from "./marks";
import { RoomTool, SCORE_LABEL_TITLE, flows, passName, useLately, type ScoreLabelMode } from "./shared";
import { ChordStage, EchoStage, FlowStage, ImprovStage, LineStage, MelodyStage, PromptStage, ShapePicker, StringStage } from "./stages";

/** "bars 13–14": the bars a card plays, by the tune's own numbers where it is played on the tune. */
function barsOf(card: Card, sheet: LeadSheet): string {
  const own = card.family === "melody" || card.kind === "varied" || card.kind === "line" || localId(card.id).startsWith("sec:");
  const name = (slot: number) => {
    const bar = card.tl.slots[slot].bar;
    return own ? sheet.barNumbers[bar] ?? String(bar + 1) : String(slot + 1);
  };
  const a = name(card.from);
  const b = name(card.to);
  return a === b ? `bar ${a}` : `bars ${a}–${b}`;
}

// ---------- during: one exercise, nothing else ----------

/**
 * The one line under the material. It reports what was heard, in numbers where there are any, and
 * stays silent while the player plays: what there is to do is on the page already.
 */
/** The contextual key's action, named as what it does. */
const ACT_LABEL: Record<ActKind, string> = { stay: "Stay on it" };

function coachLine(card: Card, s: SessionApi, last: number | undefined, passBar: number): { text: string; tone?: "good" | "soft" | "drift" | "decay" } {
  if (s.paused) return { text: "" };
  if (s.ending) return { text: "Finishing after this pass" };
  if (s.selfGuided) return { text: "Self-guided · no mic score" };
  if (s.phase === "pace") {
    if (card.view === "chords" || !s.follow.done || !s.lastTake) return { text: "" };
    return { text: `${s.lastTake.hit} of ${s.lastTake.total}`, tone: s.lastTake.clean ? "good" : "decay" };
  }
  if (s.phase === "time") {
    if (s.waiting) return { text: "The band comes back in on a note." };
    if (s.pushing) return { text: `Stretch ♩${s.pushing.to}`, tone: "good" };
    if (s.wrapUp) return { text: `♩${s.bankedBpm ?? s.bpm} · enough for today`, tone: "good" };
    if (s.settling) return { text: "Settling in", tone: "soft" };
    if (s.freeRide && s.bankedBpm) return { text: `Banked ♩${s.bankedBpm} · ♩${s.bpm}`, tone: "good" };
    if (s.playback.counting) return { text: "" };
    const latest = s.passLog[s.passLog.length - 1];
    if (latest) {
      const pct = Math.round(latest.share * 100);
      if (latest.clean) return { text: `${pct}%`, tone: "good" };
      if (latest.reason === "timing") return { text: `${pct}% · pulse unsteady`, tone: "drift" };
      if (!latest.settle) return { text: `${pct}%`, tone: "decay" };
    }
    if (last === undefined) return { text: "" };
    return { text: `${Math.round(last * 100)}%`, tone: last >= passBar ? "good" : "decay" };
  }
  return { text: "" };
}

/** Raw alignment remains visible; its cause may be the player, the route or onset detection. */
function BeatMeter({ drift, beatMs }: { drift: number | null; beatMs: number }) {
  const x = drift === null ? 0 : Math.max(-1, Math.min(1, drift / (beatMs * 0.25)));
  const label = drift === null ? "" : `${drift >= 0 ? "+" : ""}${Math.round(drift)} ms`;
  return (
    <span className="ss-beat" aria-label={label ? `Alignment ${label}` : "Alignment"} title="Alignment against the click, after the current input correction; not a hardware-latency measurement.">
      <i style={{ transform: `translateX(${(x * 16).toFixed(1)}px)` }} />
      <em>{label}</em>
    </span>
  );
}

/** The last time through, note by note: above the line came after its beat, below it ahead. */
function TimingStrip({ at, first, last, beatMs }: { at: (number | null)[]; first: number; last: number; beatMs: number }) {
  const offs = at.slice(first, last + 1);
  const vals = offs.filter((o): o is number => o !== null && o !== undefined);
  if (vals.length < 3) return null;
  const fit = fitTiming(offs)!;
  const reach = beatMs * 0.25;
  const n = Math.max(1, offs.length - 1);
  return (
    <span className="ss-timing" title="Each note stays at its raw alignment against the click. Colour shows scatter around the passage's alignment; a constant offset is separate from steadiness.">
      <span className="ss-timing-lane">
        {offs.map((o, i) =>
          o === null || o === undefined ? null : (
            <i key={i} className={Math.abs(o - fit.offset) > timingTolerance(beatMs) ? "is-off" : ""} style={{ left: `${(i / n) * 100}%`, top: `${50 + Math.max(-1, Math.min(1, o / reach)) * 50}%` }} />
          ),
        )}
      </span>
      <em>±{Math.round(fit.spread)} ms spread · {fit.offset >= 0 ? "+" : ""}{Math.round(fit.offset)} ms alignment</em>
    </span>
  );
}

export function Running({
  deck,
  session: s,
  sheet,
  input,
  labels,
  scoreLabels = "degrees",
  onCycleScoreLabels,
  ring,
  earTag,
  held,
  blocks,
  onGuitarMenu,
  onTools,
  shapes,
  onShape,
  offer,
  keepKey,
  onKeep,
  onDismiss,
}: {
  deck: Deck;
  session: SessionApi;
  sheet: LeadSheet;
  input: InputApi;
  labels: LabelMode;
  scoreLabels?: ScoreLabelMode;
  onCycleScoreLabels?(): void;
  ring: RefObject<SVGCircleElement>;
  earTag: ReactNode;
  held: number | null; // the note key being held
  blocks: SessionPlan["blocks"];
  onGuitarMenu(): void;
  onTools(tool: RoomTool): void;
  shapes: ShapeOption[]; // a scale exercise's shapes, the default first; empty elsewhere
  onShape(shapeId: string): void;
  offer: number[] | null; // a pass of the player's own, heard and not yet kept
  keepKey: number | null;
  onKeep(): void;
  onDismiss(): void;
}) {
  const byId = useMemo(() => new Map(deck.cards.map((c) => [c.id, c])), [deck]);
  // by exercise, not position: the plan grows mid-session (a cleared phrase brings the next unit)
  const roleByPos = useMemo(() => {
    const roleOf = new Map<string, Role>();
    for (const b of blocks) for (const id of b.cards) if (!roleOf.has(id)) roleOf.set(id, b.role);
    return (s.queue ?? []).map((id): Role | null => roleOf.get(id) ?? (byId.get(id)?.family === "melody" ? "music" : null));
  }, [blocks, s.queue, byId]);
  // a tempo set by hand shows itself, even while the dial would otherwise show the player's own pulse
  const [setByHand, setSetByHand] = useState<string | null>(null);
  const [confirmAccept, setConfirmAccept] = useState(false);
  const [showSymbols, setShowSymbols] = useState(false);
  const lifted = useLately(s.tempoLift?.key ?? 0, 2400);
  const card = s.card;
  useEffect(() => {
    setConfirmAccept(false);
  }, [s.pos, card?.id, s.phase]);
  const latestByPos = useMemo(() => {
    const map = new Map<number, Outcome>();
    for (const o of s.log ?? []) if (o.at >= 0) map.set(o.at, o);
    return map;
  }, [s.log]);
  if (!card) return null;
  const passBar = effectivePass(card.pass, s.settings?.targetAccuracy);
  const say = coachLine(card, s, s.passes[s.passes.length - 1], passBar);
  const aidLevel = s.phase === "time" ? s.shadow?.level() ?? 0 : 0;

  // the three ways to work on it: each one a note away
  // improvising, every note is music: the keys are off, so none are shown
  const free = card.kind === "improv";
  const wholeTune = Boolean(card.run || card.step?.kind === "tune");
  const playedShortcuts = !free && !wholeTune;
  const trail = [
    { id: "listen", label: "Hear again", key: s.keys.hear, fire: s.hear },
    { id: "pace", label: card.view === "chords" ? "Your shapes" : "Your pace", key: s.keys.pace, fire: () => s.go("pace") },
    { id: "time", label: "In time", key: s.keys.time, fire: () => s.go("time") },
  ];
  const order = ["intro", "listen", "pace", "time", "result"];
  const stateOf = (id: string) => (s.phase === id ? "is-now" : order.indexOf(s.phase) > order.indexOf(id) ? "is-done" : "");
  const counting = s.phase === "time" && !s.paused ? s.playback.counting : 0;
  const turnaround = s.phase === "time" && !s.paused && Boolean(s.breathing);
  const initialCount = counting && !turnaround ? counting : 0;
  const pips = s.phase === "pace" && card.view !== "chords" && s.needClean > 1;
  const handKey = `${card.id}:${s.phase}`;
  const own = s.phase === "pace" && s.pulse !== null && setByHand !== handKey;
  const stepTempo = (delta: number) => {
    setSetByHand(handKey);
    s.tempo(delta);
  };
  const mixed = new Set(s.queue.map((id) => byId.get(id)?.tuneId)).size > 1;
  const showMeter = s.phase !== "intro" && s.phase !== "listen" && s.phase !== "result";
  const hasMeter = showMeter && (s.run >= 4 || (s.phase === "time" && (s.passLog.length > 0 || Boolean(s.playback.lastPass))));
  const hasCoach = Boolean(say.text || pips || hasMeter);
  const showBeatRail = (s.phase === "time" || s.phase === "listen") && !s.paused;

  return (
    <div className={`ss-run phase-${s.phase} ${s.paused ? "is-paused" : ""} ${turnaround ? "is-turnaround" : ""}`}>
      <ol className="ss-progress" aria-label={`exercise ${s.pos + 1} of ${s.queue.length}`}>
        {s.queue.map((id, i) => {
          const o = latestByPos.get(i);
          const role = roleByPos[i];
          const blockStart = i > 0 && role && role !== roleByPos[i - 1];
          return <li key={i} className={`fam-${byId.get(id)?.family ?? "melody"} ${i === s.pos ? "is-now" : ""} ${o ? `is-${o.result}` : ""} ${blockStart ? "is-block-start" : ""}`} title={role ? ROLE_LABEL[role] : undefined} />;
        })}
      </ol>

      <header className="ss-head" key={`${s.pos}:${card.id}`} data-pool="calm">
        <div className="ss-head-bar">
          <RoomInstruments onOpen={onTools} />
          <div className="ss-head-utils">
            {onCycleScoreLabels && card.view === "score" && !card.spot && !card.memory && (!s.memoryStage || s.memoryStage === "page") && card.rhythmPitch === undefined ? (
              <button
                type="button"
                className={`ss-util-btn ${scoreLabels !== "off" ? "is-on" : ""}`}
                onClick={onCycleScoreLabels}
                title="Annotations under the staff: chord/scale degrees, melodic intervals, note names, or off (L)"
              >
                <span>{SCORE_LABEL_TITLE[scoreLabels]}</span>
              </button>
            ) : null}
            {card.view === "score" || card.view === "fretboard" ? (
              <button
                type="button"
                className={`ss-util-btn ${showSymbols ? "is-on" : ""}`}
                aria-expanded={showSymbols}
                onClick={() => setShowSymbols((v) => !v)}
                title="Quick guide to music notation symbols (rests, 16ths, triplets, ties)"
              >
                <span>Symbols ?</span>
              </button>
            ) : null}
            {!s.spot && !card.once && s.phase !== "result" ? (
              confirmAccept ? (
                <span className="ss-accept-confirm" role="group" aria-label="Confirm accepting and excluding this piece">
                  <span>Exclude from future sessions?</span>
                  <button type="button" className="ss-accept-yes" onClick={() => { setConfirmAccept(false); s.accept?.(); }}>
                    Accept &amp; exclude
                  </button>
                  <button type="button" className="ss-accept-no" onClick={() => setConfirmAccept(false)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="ss-util-btn"
                  onClick={() => setConfirmAccept(true)}
                  title="Mark this piece accepted and exclude it from future sessions and scoring (unlocks what comes next)"
                >
                  <span>Accept as done</span>
                </button>
              )
            ) : null}
          </div>
        </div>

        {showSymbols ? <NotationGuide onClose={() => setShowSymbols(false)} /> : null}

        <div className="ss-titlebar">
          <p className="ss-kicker">
            <span className="ss-fam">{FAMILY_LABEL[card.family]}</span>
            {mixed ? ` · ${card.tune}` : ""}
            {s.box === 0 ? " · new" : ""}
            {s.gapped ? " · band dropout" : ""}
          </p>
          <h1 className="ss-title">{card.title}</h1>
          {shapes.length > 1 && !s.spot ? <ShapePicker card={card} shapes={shapes} onShape={onShape} /> : null}
        </div>

        {offer ? (
          <div className="ss-shape-offer" role="status">
            <span>Heard <b>{passName(offer)}</b> · {offer.length} notes</span>
            <button type="button" onClick={onKeep} aria-label={`Keep as a shape${keepKey !== null ? ` · hold ${keyName(keepKey)}` : ""}`}>
              <NoteTag midi={keepKey} held={held === 4} />
              <span>Keep as shape</span>
            </button>
            <button type="button" className="ss-shape-offer-x" onClick={onDismiss} aria-label="Not this one">×</button>
          </div>
        ) : null}

        {s.spot ? (
          <p className="ss-why ss-spotline" key="spot">
            <b>{barsOf(card, sheet)}</b>
            {s.spot.band ? " · alone with the band, then back into the unit" : <>{s.spot.asked ? " · by " : " came out short twice · here by "}{card.to > card.from ? "themselves" : "itself"}</>}
          </p>
        ) : (
          <p className="ss-why">
            {card.detail} {card.why}
          </p>
        )}

        {s.suggestedSpot && !s.spot && s.phase !== "result" ? (
          <div className="ss-spot-offer" role="status">
            <span>Tough spot · <b>{barsOf({ ...card, ...s.suggestedSpot }, sheet)}</b></span>
            <button type="button" onClick={s.acceptSpot}>Drill alone</button>
            <button type="button" className="ss-spot-offer-x" onClick={s.dismissSpot} aria-label="Keep playing full passage">×</button>
          </div>
        ) : null}

        {s.memoryStage ? (
          <div className="ss-memory-aid">
            <span aria-live="polite">{s.memoryReview ? "Memory review" : "Memory"} · {s.memoryStage === "page" ? "page shown" : s.memoryStage === "landmarks" ? "landmarks" : "hidden"}</span>
            <button type="button" onClick={s.toggleMemoryPage} disabled={s.phase === "result" || Boolean(s.spot)}>{s.memoryStage === "page" ? "Use landmarks" : "Reveal page"}</button>
          </div>
        ) : null}
      </header>

      <div className="ss-stage">
        {showBeatRail ? (
          <StageBeatRail
            beat={s.beat}
            counting={initialCount}
            reentry={s.phase === "time" ? s.reentry : 0}
            turnaround={turnaround}
            bpm={s.bpm}
            entryOffset={
              card.tl.targets[card.first] && card.tl.slots[card.from]
                ? Math.max(0, card.tl.targets[card.first].t - card.tl.slots[card.from].start)
                : 0
            }
          />
        ) : null}
        <div className="ss-material">
          {card.family === "ear" ? (
            <EchoStage card={card} session={s} sheet={sheet} labels={labels} />
          ) : card.view === "score" && flows(card) ? (
            <FlowStage card={card} session={s} sheet={sheet} scoreLabels={scoreLabels} />
          ) : card.view === "score" ? (
            <MelodyStage card={card} session={s} sheet={sheet} scoreLabels={scoreLabels} />
          ) : card.view === "chords" ? (
            <ChordStage card={card} session={s} />
          ) : card.view === "improv" ? (
            <ImprovStage card={card} session={s} labels={labels} />
          ) : card.view === "prompts" && card.kind === "onstring" ? (
            <StringStage card={card} session={s} sheet={sheet} />
          ) : card.view === "prompts" ? (
            <PromptStage card={card} session={s} labels={labels} />
          ) : (
            <LineStage card={card} session={s} sheet={sheet} labels={labels} />
          )}
        </div>
        {initialCount ? (
          <span className="ss-countin" key={initialCount} aria-live="off">
            {initialCount}
          </span>
        ) : null}
        {s.paused ? (
          <span className="ss-veil ss-pause-state">
            <strong>
              {s.away
                ? "A moment of quiet"
                : s.listeningOff
                  ? input.status === "starting"
                    ? "Connecting your guitar…"
                    : input.status === "idle"
                      ? "Connect your guitar"
                      : "Let’s hear you again"
                  : "Paused"}
            </strong>
            <small>
              {s.listeningOff
                ? input.error ?? (input.status === "starting" ? "Listening will begin automatically once the input opens." : input.status === "idle" ? "Allow the microphone or play along without scoring." : "The session carries on when the guitar is connected.")
                : s.away
                  ? "A note brings the session back."
                  : "Space to carry on · high e fret 11 for the guitar menu"}
            </small>
            {s.listeningOff ? <button type="button" onClick={() => void input.start()} disabled={input.status === "starting"}>{input.status === "starting" ? "Opening input…" : input.paused ? "Resume listening" : input.status === "idle" ? "Enable listening" : "Reconnect input"}</button> : null}
            {s.listeningOff ? <button type="button" onClick={s.continueWithoutScoring}>{input.status === "idle" ? "Practise without scoring" : "Continue without scoring"}</button> : null}
            {!s.listeningOff && !s.away ? <button type="button" onClick={s.togglePause}>Resume</button> : null}
          </span>
        ) : null}
        {s.phase === "result" && s.outcome ? (
          <ResultMark
            o={s.outcome}
            titleOf={(id) => byId.get(id)?.title ?? ""}
            secret={s.outcome.secret}
            isLast={s.ending || s.pos + 1 >= s.queue.length}
            nextKey={playedShortcuts ? s.keys.next : null}
            onNext={s.next}
            onAgain={s.again}
          />
        ) : null}
      </div>

      <div className={`ss-coach ${hasCoach ? "has-copy" : ""}`}>
        {hasCoach ? (
          <div className="ss-coach-row">
            {say.text ? (
              <p className={`ss-say ${say.tone ? `is-${say.tone}` : ""}`} aria-live="polite" key={say.text}>
                {say.text}
              </p>
            ) : null}
            {pips ? (
              <span className="ss-takes" aria-hidden="true">
                {Array.from({ length: Math.max(1, s.needClean) }, (_, i) => (
                  <i key={i} className={i < s.takes.clean ? "is-on" : ""} />
                ))}
              </span>
            ) : null}
            {hasMeter ? (
              <span className="ss-meter" aria-hidden="true">
                {s.run >= 4 ? (
                  <span className={`ss-streak ${s.run >= 16 ? "is-hot" : s.run >= 8 ? "is-warm" : ""}`} title="notes landed in a row">
                    <b key={s.run}>{s.run}</b> streak
                  </span>
                ) : null}
                {s.phase === "time" && s.passLog.length ? (
                  <span className="ss-passes" title="each pass: emerald clean · amber unsteady pulse · ochre missed notes · hollow settle-in">
                    {s.passLog.slice(-8).map((entry, i) => (
                      <i key={i} className={entry.settle ? "is-settle" : entry.clean ? "is-in" : entry.reason === "timing" ? "is-timing" : "is-miss"} style={{ height: `${Math.max(12, entry.share * 100)}%` }} />
                    ))}
                    <em style={{ bottom: `${passBar * 100}%` }} />
                  </span>
                ) : null}
                {s.phase === "time" && s.playback.lastPass ? <TimingStrip at={s.playback.lastPass.at} first={card.first} last={card.last} beatMs={60000 / (s.playback.lastPass.bpm ?? s.bpm)} /> : null}
              </span>
            ) : null}
          </div>
        ) : null}
        <span className="ss-flow" aria-hidden="true" title="how it is going" />
      </div>

      <footer className="ss-foot" data-pool="calm">
        <span className="ss-call">
          <Ear input={input} size="small" ring={ring} tag={earTag} />
          <span className="ss-menu-access">
            <button type="button" onClick={onGuitarMenu}>Guitar menu</button>
            <SummonVisual compact />
          </span>
        </span>
        {!free ? (
          <ol className="ss-trail" aria-label={playedShortcuts ? "Hold a shown note in the exact octave" : "Exercise controls"}>
            {trail.map((r, i) => (
              <li key={r.id} className={stateOf(r.id)}>
                <button
                  type="button"
                  onClick={r.fire}
                  disabled={s.paused || s.phase === "result"}
                  title={playedShortcuts && r.key !== null ? `${r.label} · hold ${keyName(r.key)} (exact octave)` : r.label}
                  aria-label={`${r.label}${playedShortcuts && r.key !== null ? ` · hold ${keyName(r.key)}` : ""}`}
                  aria-current={s.phase === r.id ? "step" : undefined}
                >
                  <NoteTag midi={playedShortcuts ? r.key : null} held={held === i} />
                  <span>{r.label}</span>
                </button>
              </li>
            ))}
            {s.actKind ? (
              <li className="ss-trail-act">
                <button
                  type="button"
                  onClick={s.act}
                  disabled={s.paused}
                  title={playedShortcuts && s.keys.act != null ? `${ACT_LABEL[s.actKind]} · hold ${keyName(s.keys.act)} (exact octave)` : ACT_LABEL[s.actKind]}
                  aria-label={`${ACT_LABEL[s.actKind]}${playedShortcuts && s.keys.act != null ? ` · hold ${keyName(s.keys.act)}` : ""}`}
                >
                  <NoteTag midi={playedShortcuts ? s.keys.act ?? null : null} held={held === 6} />
                  <span>{ACT_LABEL[s.actKind]}</span>
                </button>
              </li>
            ) : null}
            <li className="ss-trail-prev">
              <button
                type="button"
                onClick={() => s.prev?.()}
                disabled={s.paused || s.pos === 0}
                title={playedShortcuts && s.keys.prev != null ? `Previous exercise · hold ${keyName(s.keys.prev)} (exact octave)` : "Previous exercise"}
                aria-label={`Previous exercise${playedShortcuts && s.keys.prev != null ? ` · hold ${keyName(s.keys.prev)}` : ""}`}
              >
                <NoteTag midi={playedShortcuts ? s.keys.prev : null} held={held === 5} />
                <span>Prev</span>
              </button>
            </li>
            <li className={`ss-trail-next ${s.bankedBpm !== null ? "is-banked" : ""}`}>
              <button
                type="button"
                onClick={s.next}
                disabled={s.paused}
                title={playedShortcuts && s.keys.next !== null ? `${s.selfGuided ? "Done practising" : s.bankedBpm !== null ? `Bank ♩${s.bankedBpm} & next` : "Next exercise"} · hold ${keyName(s.keys.next)} (exact octave)` : s.selfGuided ? "Done practising" : s.bankedBpm !== null ? `Bank ♩${s.bankedBpm} & next` : "Next exercise"}
                aria-label={`${s.selfGuided ? "Done practising" : s.bankedBpm !== null ? "Bank and next exercise" : "Next exercise"}${playedShortcuts && s.keys.next !== null ? ` · hold ${keyName(s.keys.next)}` : ""}`}
              >
                <NoteTag midi={playedShortcuts ? s.keys.next : null} held={held === 3} />
                <span>{s.selfGuided ? "Done" : s.bankedBpm !== null ? "Bank & next" : "Next"}</span>
              </button>
            </li>
          </ol>
        ) : (
          <div className="ss-foot-free">
            {s.pos > 0 ? (
              <button type="button" onClick={() => s.prev?.()} disabled={s.paused} aria-label="Previous exercise">
                ← Prev
              </button>
            ) : null}
            <span className="ss-foot-note">Every note is music</span>
            <button type="button" onClick={s.next} disabled={s.paused} aria-label={s.selfGuided ? "Done practising" : "Next exercise"}>
              {s.selfGuided ? "Done" : "Next →"}
            </button>
          </div>
        )}
        <div className="ss-side" data-pool="calm">
          {s.phase === "time" && aidLevel >= 0.08 ? (
            <span className="ss-aid is-on" style={{ opacity: Math.min(1, aidLevel * 2.1) }} title="Adaptive guide melody blending in where needed and fading out as you carry it">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 12c2-5 4-5 6 0s4 5 6 0 4-5 6 0" />
              </svg>
              <em>guide</em>
            </span>
          ) : null}
          {s.phase === "time" && s.playback.drift !== null ? <BeatMeter drift={s.playback.drift} beatMs={60000 / s.bpm} /> : null}
          <span className={`ss-tempo-cluster ${own ? "is-own" : ""} ${s.freeRide ? "is-riding" : ""}`} title={own ? "your own tempo" : card.goalBpm > card.bpm ? `tempo ${s.bpm} bpm · goal ${card.goalBpm} bpm${s.priorBest ? ` · prior best ${s.priorBest} bpm` : ""}` : "tempo"}>
            <BeatPulse beat={s.beat} bpm={own ? s.pulse ?? s.bpm : s.bpm} onTempo={stepTempo} />
            {s.tempoAhead !== null && s.tempoLift ? (
              <b className="ss-tempo-lift is-ahead" title="decided after the last pass; lands where the loop comes round">next ♩{s.tempoAhead}</b>
            ) : lifted && s.tempoLift ? (
              <b className="ss-tempo-lift">{s.tempoLift.to > s.tempoLift.from ? "+" : "−"}{Math.abs(s.tempoLift.to - s.tempoLift.from)} → {s.tempoLift.to}</b>
            ) : s.bankedBpm !== null && card.goalBpm > card.bpm && (s.priorBest === null || s.bankedBpm > s.priorBest) ? (
              <b className="ss-tempo-best is-new">new best ♩{s.bankedBpm}</b>
            ) : s.priorBest !== null && card.goalBpm > card.bpm ? (
              <em className="ss-tempo-best">best ♩{s.priorBest}</em>
            ) : s.phase === "time" && s.target > s.bpm ? (
              <em>→ {s.target}</em>
            ) : null}
          </span>
          <BoxPips box={s.box} />
        </div>
      </footer>
    </div>
  );
}
