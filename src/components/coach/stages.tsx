// The stage for each card view (line, flow, melody, chords, prompt, string, echo, improvisation).
// Each renders from the card and the session API; none owns session state.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FretNote, NoteResult, Position, ReadingBar } from "../../core/contract";
import { OPEN_MIDI } from "../../core/scales";
import { mod, pitchClassToName } from "../../musicTheory";
import { melodyIntervals, melodyOverChords } from "../../tunes/learn";
import type { LeadSheet } from "../../tunes/musicxml";
import { printedResults } from "../../tunes/order";
import { flowOf } from "../../tunes/flow";
import { useScoreZoom } from "../../song/scoreZoom";
import { noteName as spelled, type Card } from "../../song/deck";
import { rhythmSheet } from "../../song/rhythm";
import { isCurriculumStudyId } from "../../song/curriculum";
import { isCustomExerciseId } from "../../song/customExercises";
import { lineSheet, nameOfVexKey, signatureFor } from "../../song/notation";
import { nice, pretty } from "../../song/harmony";
import { ECHO_LEVELS, loadEcho } from "../../song/echoStats";
import { fingerFor } from "../../song/spot";
import { type SessionApi } from "../../song/useSession";
import { ChordBox } from "../ChordBox";
import { Fretboard, type FretGhost, type FretPulse, type LabelMode } from "../Fretboard";
import { Score, type NoteLabelTone } from "../Score";
import { ScoreFlow } from "../ScoreFlow";
import { shapeFrets, type ShapeOption } from "../../song/scaleShapes";
import { Harm, MistakeFlash, ScoreGlints, ScoreShadows, WrongNote } from "./marks";
import { FRET_COUNT, IV_LABEL, NECK_MS, boardNotes, degreeOf, ghostSpot, playedName, segmentOf, shapeOf, useLately, type ScoreLabelMode } from "./shared";

/** Scales, arpeggios and lines: read off the staff. The neck below shows where the hands are, and where they went wrong. */
export function LineStage({ card, session: s, sheet, labels }: { card: Card; session: SessionApi; sheet: LeadSheet; labels: LabelMode }) {
  const p = card.p;
  const active = s.active >= 0 ? s.active : card.first;
  const seg = segmentOf(card, active);
  const ctx = card.context[active] ?? null;
  // How much of the neck there is to look at. A scale is its shape, so the neck is the point. A
  // line over the changes has it while it is new; later it steps back and returns when a note goes
  // wrong or the player has gone quiet. Reading exercises never show what is coming: only, when it
  // is called for, where the one note is that is being looked for.
  const called = useLately(s.nudge, NECK_MS);
  const astray = [active, active - 1, active - 2].some((i) => i >= card.first && s.results[i] === "miss");
  const neck = card.spot || card.family === "scales" || card.family === "technique" || isCustomExerciseId(card.id) || (!card.fresh && s.box < 2) ? "all" : called || astray ? (card.fresh ? "note" : "all") : "away";
  const whole = shapeOf(card, active);
  const here = card.steps[active];
  const shape = neck === "note" ? { key: `${card.id}:${active}`, spots: new Set(here ? [`${here.string}-${here.fret}`] : []) } : whole;
  // the board redraws when the harmony changes, not on every note
  const harmonyKey = ctx ? `${ctx.chord?.symbol}|${ctx.scale.id}|${ctx.next?.symbol}|${shape.key}` : "";
  const notes = useMemo(() => boardNotes(ctx, p, card.family, shape.spots), [harmonyKey, p, card.family]); // eslint-disable-line react-hooks/exhaustive-deps
  const position: Position = useMemo(() => ({ id: "V", label: "", from: p, to: p + 3 }), [p]);
  const pattern = useMemo(
    () => (neck === "note" ? (here ? [here] : []) : card.steps.slice(seg.from, seg.to + 1).filter((x): x is NonNullable<typeof x> => x !== null)),
    [card, seg.from, seg.to, neck, here],
  );

  // the line as notation: printed note k is target card.first + k
  const cardKeySig = useMemo(() => {
    const scale = card.context[card.first]?.scale;
    if (
      scale &&
      (isCustomExerciseId(card.id) ||
        isCurriculumStudyId(sheet.id) ||
        card.family === "scales" ||
        card.family === "technique" ||
        card.family === "ear" ||
        card.id.startsWith("cad:"))
    ) {
      return signatureFor(scale);
    }
    if (scale && sheet.keySignature === "C" && signatureFor(scale) !== "C") return signatureFor(scale);
    return sheet.keySignature;
  }, [card, sheet.id, sheet.keySignature]);
  const written = useMemo(() => lineSheet(card, cardKeySig), [card, cardKeySig]);
  const heads = useMemo(() => written.bars.flatMap((b) => b.notes.filter((n) => !n.rest)), [written]);
  const results = useMemo(() => s.results.slice(card.first, card.last + 1), [s.results, card]);
  // under the notes: finger numbers on spiders, names in a spot, degrees when asked for
  const degrees = useMemo(
    () =>
      card.spot
        ? heads.map((h, k) => nameOfVexKey(h.vexKey) || spelled(card, card.first + k))
        : card.kind === "spider"
          ? heads.map((_, k) => {
              const st = card.steps[card.first + k];
              return st ? String(fingerFor(st.fret, card.p)) : "";
            })
          : labels === "degrees" && !card.fresh
            ? heads.map((_, k) => degreeOf(card.family, card.context[card.first + k], card.tl.targets[card.first + k].midi))
            : null,
    [labels, heads, card],
  );
  const wrong = useMemo(() => {
    const out: WrongNote[] = [];
    for (let i = card.first; i <= card.last; i++) {
      const midi = s.shadows[i];
      const k = i - card.first;
      if (midi != null && s.results[i] === "miss" && heads[k])
        out.push({
          n: k,
          midi,
          want: card.tl.targets[i].midi,
          vexKey: heads[k].vexKey,
          name: playedName(card.context[i], midi, cardKeySig),
          wantName: nameOfVexKey(heads[k].vexKey) || spelled(card, i),
          spot: card.steps[i] ?? null,
          degree: degreeOf(card.family, card.context[i], mod(card.tl.targets[i].midi)),
        });
    }
    return out;
  }, [s.shadows, s.results, card, heads, cardKeySig]);
  const host = useRef<HTMLDivElement>(null);
  const playingBar = s.playback.playing ? (card.tl.slots[s.playback.activeSlot] ? s.playback.activeSlot - card.from : -1) : -1;
  // in time, a faint line follows the music being heard: from one printed note toward the next
  const { beatAt } = s.playback;
  const timed = s.phase === "time";
  const playhead = useMemo(() => {
    if (!timed) return undefined;
    const notes = card.tl.targets.slice(card.first, card.last + 1);
    const end = card.tl.slots[card.to].start + card.tl.slots[card.to].beats;
    return () => {
      const beat = beatAt();
      if (beat === null || !notes.length) return null;
      let lo = 0;
      let hi = notes.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (notes[mid].t <= beat + 1e-9) lo = mid + 1;
        else hi = mid;
      }
      const k = lo - 1;
      if (k < 0) return 0;
      const until = k + 1 < notes.length ? notes[k + 1].t : end;
      return k + Math.min(1, (beat - notes[k].t) / Math.max(1e-6, until - notes[k].t));
    };
  }, [timed, card, beatAt]);

  // what was played instead: a shadow on the neck, with a thread to the note that was meant
  const { shadows, heardString } = s;
  const ghosts = useMemo(() => {
    const out: FretGhost[] = [];
    for (let i = Math.max(seg.from, active - 4); i <= Math.min(seg.to, active); i++) {
      const m = shadows[i];
      const to = card.steps[i];
      const spot = m != null && to ? ghostSpot(m, to, p, heardString(m)) : null;
      if (spot && to) out.push({ key: `${i}:${m}`, ...spot, to });
    }
    return out;
  }, [shadows, heardString, card, seg.from, seg.to, active, p]);
  // and a ripple on each note as it lands, at the player's own pace
  const landed = s.phase === "pace" && active - 1 >= seg.from ? active - 1 : -1;
  const landedOn = landed >= 0 ? card.steps[landed] : null;
  const landedAs = landed >= 0 ? s.results[landed] : null;
  const pulse = useMemo(
    (): FretPulse | null => (landedOn && landedAs ? { key: `${s.follow.take}:${landed}`, string: landedOn.string, fret: landedOn.fret, kind: landedAs } : null),
    [landedOn, landedAs, landed, s.follow.take],
  );
  const lineHideBars = useMemo(() => (card.memory ? written.bars.map((_, i) => i) : null), [card.memory, written]);
  const scoreZoom = useScoreZoom(s.box);
  const zoom = useLineZoom(written.bars.length, scoreZoom.scale);
  const showHarm = card.family !== "scales" && card.kind !== "spider";
  return (
    <div className={`ss-line ${showHarm ? "has-harm" : "no-harm"} ${neck === "away" ? "is-neck-away" : ""}`}>
      {showHarm ? <Harm ctx={ctx} scale /> : null}
      <div className="ss-score-box">
        <div className="ss-score ss-score--line" data-scroll-host ref={host} data-pool="rock calm" data-pool-anchor="focus">
          <Score
            exercise={written}
            activeStep={s.active >= 0 ? s.active - card.first : -1}
            results={results}
            showFingering={false}
            autoScroll
            playingBar={playingBar}
            hideBars={lineHideBars}
            noteLabels={degrees}
            cursor
            cursorPulse={s.nudge}
            reentryCue={s.phase === "time" && s.reentry > 0 && s.reentry <= 2}
            playhead={playhead}
            zoom={zoom}
          />
          <ScoreShadows host={host} wrong={wrong} keySignature={cardKeySig} />
          <ScoreGlints host={host} results={results} reset={`${card.id}:${s.phase}`} />
        </div>
        <div className="ss-score-zoom">
          <button type="button" onClick={() => scoreZoom.step(-1)} aria-label="Smaller score">−</button>
          <button type="button" onClick={() => scoreZoom.step(1)} aria-label="Larger score">+</button>
        </div>
      </div>
      <MistakeFlash wrong={wrong} keySignature={cardKeySig} />
      <div className={`ss-board ss-board--aside ${neck === "away" ? "is-away" : ""} ${card.spot ? "is-spot" : ""}`}>
        <Fretboard
          notes={notes}
          fretCount={Math.max(FRET_COUNT, ...card.steps.map((st) => (st ? st.fret + 1 : 0)))}
          position={position}
          labels={card.spot ? "names" : labels}
          pattern={pattern}
          activeStep={neck === "note" ? 0 : s.active >= 0 ? s.active - seg.from : -1}
          ghosts={neck === "note" ? undefined : ghosts}
          pulse={neck === "note" ? null : pulse}
        />
      </div>
      {card.spot ? <NowNote card={card} at={active} /> : null}
    </div>
  );
}

/**
 * How large a line of staff is engraved: the score's closeness (the same device preference as the
 * flowing score, `useScoreZoom`), a step larger since a line of four bars has the width to spare,
 * and no larger than the screen's height lets one line (two, past four bars) be.
 */
const LINE_BOOST = 1.15;

function useLineZoom(bars: number, scale: number) {
  const [vh, setVh] = useState(() => (typeof window === "undefined" ? 800 : window.innerHeight));
  useEffect(() => {
    const on = () => setVh(window.innerHeight);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const fits = bars <= 2 ? vh / 340 : bars <= 4 ? vh / 420 : vh / 560;
  return Math.round(Math.max(1.15, Math.min(scale * LINE_BOOST, fits)) * 20) / 20;
}

/** The note being looked for, spelled out: its name, its job over the chord, where it is and which finger takes it. */
function NowNote({ card, at }: { card: Card; at: number }) {
  const i = Math.max(card.first, Math.min(card.last, at));
  const step = card.steps[i];
  const ctx = card.context[i] ?? null;
  const target = card.tl.targets[i];
  if (!step || !target) return <p className="ss-now"> </p>;
  const job = degreeOf(card.family, ctx, mod(target.midi));
  const finger = fingerFor(step.fret, card.p);
  return (
    <p className="ss-now" key={i}>
      <b>{spelled(card, i)}</b>
      {job ? <span>{ctx?.chord && card.family !== "scales" ? `${job} of ${pretty(ctx.chord.symbol)}` : `degree ${job}`}</span> : null}
      <span>string {step.string + 1}</span>
      <span>{step.fret === 0 ? "open" : `fret ${step.fret}`}</span>
      {finger ? <span>finger {finger}</span> : null}
    </p>
  );
}

/** A part taken out of a melody: where its notes are on the neck, each with its name, and the one being looked for spelled out. */
function SpotNeck({ card, session: s }: { card: Card; session: SessionApi }) {
  const active = Math.max(card.first, Math.min(card.last, s.active >= 0 ? s.active : card.first));
  const ctx = card.context[active] ?? null;
  const steps = useMemo(() => card.steps.slice(card.first, card.last + 1).filter((x): x is NonNullable<typeof x> => x !== null), [card]);
  const spots = useMemo(() => new Set(steps.map((st) => `${st.string}-${st.fret}`)), [steps]);
  const harmonyKey = `${ctx?.chord?.symbol}|${ctx?.scale.id}`;
  const notes = useMemo((): FretNote[] => {
    if (ctx) return boardNotes(ctx, card.p, card.family, spots);
    // no chord under it: the notes by name
    return steps.map((st) => ({ string: st.string, fret: st.fret, pc: st.pc, midi: st.midi, name: nice(pitchClassToName(st.pc)), degree: "", role: "scale", inWindow: true, isNextTarget: false }));
  }, [harmonyKey, card, spots]); // eslint-disable-line react-hooks/exhaustive-deps
  const position: Position = useMemo(() => ({ id: "V", label: "", from: card.p, to: card.p + 3 }), [card.p]);
  const { shadows, heardString } = s;
  const ghosts = useMemo(() => {
    const out: FretGhost[] = [];
    for (let i = Math.max(card.first, active - 3); i <= active; i++) {
      const m = shadows[i];
      const to = card.steps[i];
      const spot = m != null && to ? ghostSpot(m, to, card.p, heardString(m)) : null;
      if (spot && to) out.push({ key: `${i}:${m}`, ...spot, to });
    }
    return out;
  }, [shadows, heardString, card, active]);
  return (
    <>
      <div className="ss-board ss-board--aside is-spot">
        <Fretboard notes={notes} fretCount={FRET_COUNT} position={position} labels="names" pattern={steps} activeStep={s.active >= 0 ? s.active - card.first : -1} ghosts={ghosts} />
      </div>
      <NowNote card={card} at={active} />
    </>
  );
}

/** The printed bars a card plays, cut out of the sheet: nothing else is on the page. */
function excerptOf(sheet: LeadSheet, bars: number[]) {
  if (!bars.length || !sheet.bars.length) return { exercise: { bars: [] as ReadingBar[], keySignature: sheet.keySignature, timeSignature: sheet.timeSignature }, from: 0, offset: 0, count: 0 };
  const from = Math.min(...bars);
  const to = Math.min(sheet.bars.length - 1, Math.max(...bars));
  let keySignature = sheet.keySignature;
  let timeSignature = sheet.timeSignature;
  let carriedChord: string | null = null;
  for (let b = 0; b <= from; b++) {
    keySignature = sheet.bars[b].keyChange ?? keySignature;
    timeSignature = sheet.bars[b].timeChange ?? timeSignature;
    if (b < from && sheet.bars[b].chordSymbols.length) {
      const last = sheet.bars[b].chordSymbols[sheet.bars[b].chordSymbols.length - 1];
      carriedChord = /^N\.?C/i.test(last) ? null : last;
    }
  }
  const heads = (b: ReadingBar) => b.notes.filter((n) => !n.rest).length;
  const offset = sheet.bars.slice(0, from).reduce((n, b) => n + heads(b), 0); // printed notes before the excerpt
  const cutBars = sheet.bars.slice(from, to + 1).map((b, i) => {
    if (i !== 0) return b;
    const hasStartChord = b.chordSymbols.length > 0 && (b.chordBeats?.[0] ?? 0) <= 1e-6;
    if (!carriedChord || hasStartChord) return { ...b, keyChange: undefined, timeChange: undefined };
    const barBeats = b.beats ?? 4;
    const existingBeats = b.chordBeats ?? b.chordSymbols.map((_, ci) => (ci * barBeats) / Math.max(1, b.chordSymbols.length));
    return {
      ...b,
      keyChange: undefined,
      timeChange: undefined,
      chordSymbols: [carriedChord, ...b.chordSymbols],
      chordBeats: [0, ...existingBeats],
    };
  });
  return { exercise: { bars: cutBars, keySignature, timeSignature }, from, offset, count: cutBars.reduce((n, b) => n + heads(b), 0) };
}

/** Where on the neck this scale exercise is played: the current shape, and the others one click away. */
export function ShapePicker({ card, shapes, onShape }: { card: Card; shapes: ShapeOption[]; onShape(shapeId: string): void }) {
  const [open, setOpen] = useState(false);
  const scale = card.context[card.first]?.scale;
  const current = shapes.find((o) => o.id === (card.shape ?? "")) ?? shapes[0];
  const played = card.steps.flatMap((st) => (st ? [st.fret] : []));
  const span = played.length ? (Math.min(...played) === Math.max(...played) ? `fret ${played[0]}` : `frets ${Math.min(...played)}–${Math.max(...played)}`) : "";
  const frets = (o: ShapeOption) => (o.id === (card.shape ?? "") ? span : o.p === null || !scale ? "" : shapeFrets(scale, o));
  return (
    <div className={`ss-shape ${open ? "is-open" : ""}`}>
      <button type="button" className="ss-shape-now" aria-expanded={open} onClick={() => setOpen((v) => !v)} title="Guitar menu → Session controls → Shape">
        <span>{current.label}</span>
        <em>{frets(current)}</em>
        <i className="ss-shape-caret" aria-hidden="true" />
      </button>
      {open ? (
        <ul className="ss-shape-list" role="menu">
          {shapes.map((o) => (
            <li key={o.id || "default"}>
              <button type="button" role="menuitemradio" aria-checked={o.id === current.id} className={o.id === current.id ? "is-now" : ""} onClick={() => { setOpen(false); if (o.id !== current.id) onShape(o.id); }}>
                <span>{o.label}</span>
                <em>{o.id === "" && o.id !== current.id ? "the deck's own line" : frets(o)}</em>
              </button>
            </li>
          ))}
          <li className="ss-shape-hint" data-nav-skip>guitar menu · Session controls · Shape</li>
        </ul>
      ) : null}
    </div>
  );
}

const EMPTY_NUMS: readonly number[] = [];

export function FlowStage({ card, session: s, sheet: source, scoreLabels = "degrees" }: { card: Card; session: SessionApi; sheet: LeadSheet; scoreLabels?: ScoreLabelMode }) {
  const sheet = useMemo(() => card.rhythmPitch !== undefined ? rhythmSheet(source, card.rhythmPitch) : source, [source, card.rhythmPitch]);
  const flow = useMemo(() => flowOf(sheet, card.tl, card.from, card.to, card.first, card.last), [sheet, card]);
  const homeScale = card.context[card.first]?.scale ?? null;
  const over = useMemo(() => melodyOverChords(sheet, homeScale), [sheet, homeScale]);
  const heads = useMemo(() => flow.exercise.bars.flatMap((b) => b.notes.filter((n) => !n.rest)), [flow]);
  const { labels, labelTones } = useMemo((): { labels: (string | null)[] | null; labelTones: (NoteLabelTone | null)[] | null } => {
    if (card.rhythmPitch !== undefined || scoreLabels === "off") return { labels: null, labelTones: null };
    if (scoreLabels === "intervals") {
      const ivs = melodyIntervals(flow.exercise);
      return { labels: ivs, labelTones: ivs.map((v) => (v ? "interval" : null)) };
    }
    if (scoreLabels === "names") {
      return { labels: heads.map((h) => nameOfVexKey(h.vexKey) || null), labelTones: null };
    }
    return {
      labels: flow.printed.map((k) => over.degree[k] ?? null),
      labelTones: flow.printed.map((k) => over.source[k] ?? null),
    };
  }, [card.rhythmPitch, scoreLabels, flow, over, heads]);
  // each flow note shows the result of the one time through it stands for
  const results = useMemo(() => {
    const out: NoteResult[] = flow.printed.map(() => null);
    flow.notesOf.forEach((ids, i) => {
      const r = s.results[card.first + i];
      if (r) ids.forEach((u) => (out[u] = r));
    });
    return out;
  }, [flow, s.results, card.first]);
  const active = s.active >= card.first ? flow.notesOf[s.active - card.first] ?? EMPTY_NUMS : EMPTY_NUMS;
  const ctx = card.context[Math.max(card.first, Math.min(card.last, s.active))];
  const track = useRef<HTMLDivElement>(null);
  const wrong = useMemo(() => {
    const out: WrongNote[] = [];
    s.shadows.forEach((midi, i) => {
      const n = flow.notesOf[i - card.first]?.[0];
      const t = card.tl.targets[i];
      if (midi == null || n === undefined || !t || results[n] !== "miss" || !heads[n]) return;
      out.push({
        n,
        midi,
        want: t.midi,
        vexKey: heads[n].vexKey,
        name: playedName(card.context[i], midi, flow.exercise.keySignature),
        wantName: nameOfVexKey(heads[n].vexKey) || spelled(card, i),
      });
    });
    return out;
  }, [s.shadows, flow, card, results, heads]);
  const zoom = useScoreZoom(s.box);
  const { beatAt } = s.playback;
  const through = useCallback(() => beatAt(true), [beatAt]);
  const follow = s.phase === "pace" && s.active >= 0 ? card.tl.targets[s.active]?.t ?? null : null;
  return (
    <div className="ss-melody ss-melody--flow">
      <Harm ctx={ctx} />
      <ScoreFlow
        flow={flow}
        results={results}
        active={active}
        clock={s.playback.playing ? through : undefined}
        heard={beatAt}
        follow={follow}
        hold={s.phase === "result"}
        lookahead={zoom.lookahead}
        scale={zoom.scale}
        labels={labels}
        labelTones={labelTones}
        pulse={s.nudge}
        trackRef={track}
        onZoom={zoom.step}
      >
        <ScoreShadows host={track} wrong={wrong} keySignature={flow.exercise.keySignature} />
        <ScoreGlints host={track} results={results} reset={`${card.id}:${s.phase}`} />
      </ScoreFlow>
    </div>
  );
}

export function MelodyStage({ card, session: s, sheet: source, scoreLabels = "degrees" }: { card: Card; session: SessionApi; sheet: LeadSheet; scoreLabels?: ScoreLabelMode }) {
  const sheet = useMemo(() => card.rhythmPitch !== undefined ? rhythmSheet(source, card.rhythmPitch) : source, [source, card.rhythmPitch]);
  const homeScale = card.context[card.first]?.scale ?? null;
  const over = useMemo(() => melodyOverChords(sheet, homeScale), [sheet, homeScale]);
  const bars = useMemo(() => {
    const set = new Set<number>();
    for (let i = card.from; i <= card.to; i++) set.add(card.tl.slots[i].bar);
    return [...set];
  }, [card]);
  // only the bars in play are on the page; everything below counts notes and bars from its start
  const cut = useMemo(() => excerptOf(sheet, bars), [sheet, bars]);
  const local = useMemo(() => bars.map((b) => b - cut.from), [bars, cut.from]);
  const memoryBars = useMemo(() => cut.exercise.bars.map((_, index) => index), [cut]);
  const gaps = local.length < cut.exercise.bars.length; // bars in between that this card doesn't play
  const heads = useMemo(() => sheet.bars.flatMap((b) => b.notes.filter((n) => !n.rest)), [sheet]);
  const { labels, labelTones } = useMemo((): { labels: (string | null)[] | null; labelTones: (NoteLabelTone | null)[] | null } => {
    if (card.spot) {
      // a part taken out: every note by name, matching the printed staff spelling
      const names: (string | null)[] = Array.from({ length: cut.count }, () => null);
      for (let i = card.first; i <= card.last; i++)
        for (const n of card.tl.targets[i].notes.slice(0, 1))
          names[n - cut.offset] = (heads[n] && nameOfVexKey(heads[n].vexKey)) || spelled(card, i);
      return { labels: names, labelTones: null };
    }
    if (card.rhythmPitch !== undefined || scoreLabels === "off") return { labels: null, labelTones: null };
    if (scoreLabels === "intervals") {
      const ivs = melodyIntervals(cut.exercise);
      return { labels: ivs, labelTones: ivs.map((v) => (v ? "interval" : null)) };
    }
    if (scoreLabels === "names") {
      return {
        labels: heads.slice(cut.offset, cut.offset + cut.count).map((h) => nameOfVexKey(h.vexKey) || null),
        labelTones: null,
      };
    }
    return {
      labels: over.degree.slice(cut.offset, cut.offset + cut.count),
      labelTones: over.source.slice(cut.offset, cut.offset + cut.count),
    };
  }, [over, cut, card, heads, scoreLabels]);
  const cursor = Math.max(card.first, s.active);
  const printed = useMemo(() => printedResults(card.tl, s.results, cursor), [card, s.results, cursor]);
  const results = useMemo(() => Array.from({ length: cut.count }, (_, k) => printed[cut.offset + k] ?? null), [printed, cut]);
  const activeNotes = useMemo(
    () => (s.active >= 0 ? card.tl.targets[s.active]?.notes ?? [] : []).map((n) => n - cut.offset),
    [s.active, card, cut.offset],
  );
  const playingBar = s.playback.playing ? (card.tl.slots[s.playback.activeSlot]?.bar ?? -1) - cut.from : -1;
  const ctx = card.context[Math.max(card.first, Math.min(card.last, s.active))];
  const host = useRef<HTMLDivElement>(null);
  // shadow notes: what was played instead, written next to the note at its own height
  const wrong = useMemo(() => {
    const out: WrongNote[] = [];
    s.shadows.forEach((midi, i) => {
      const t = card.tl.targets[i];
      const n = t?.notes[0];
      if (midi == null || n === undefined || printed[n] !== "miss" || !heads[n]) return;
      out.push({
        n: n - cut.offset,
        midi,
        want: t.midi,
        vexKey: heads[n].vexKey,
        name: playedName(card.context[i], midi, cut.exercise.keySignature),
        wantName: nameOfVexKey(heads[n].vexKey) || spelled(card, i),
        spot: card.steps[i] ?? null,
        degree: degreeOf(card.family, card.context[i], mod(t.midi)),
      });
    });
    return out;
  }, [s.shadows, printed, card, heads, cut.offset, cut.exercise.keySignature]);
  const scoreZoom = useScoreZoom(s.box);
  const zoom = useLineZoom(cut.exercise.bars.length, scoreZoom.scale);
  return (
    <div className="ss-melody">
      <Harm ctx={ctx} />
      <div className="ss-score-box ss-score-box--melody">
        <div className="ss-score" data-scroll-host ref={host} data-pool="rock calm" data-pool-anchor="focus">
          <Score
            exercise={cut.exercise}
            activeStep={activeNotes[0] ?? -1}
            activeNotes={activeNotes}
            results={results}
            showFingering={false}
            autoScroll
            playingBar={playingBar}
            focusBars={gaps ? local : null}
            hideBars={s.memoryStage ? s.memoryStage === "page" ? null : memoryBars : card.memory ? local : null}
            noteVisibility={s.memoryStage === "landmarks" ? "landmarks" : s.memoryStage === "hidden" ? "hidden" : "played"}
            noteLabels={s.memoryStage && s.memoryStage !== "page" ? null : labels}
            noteLabelTones={s.memoryStage && s.memoryStage !== "page" ? null : labelTones}
            cursor
            cursorPulse={s.nudge}
            reentryCue={s.phase === "time" && s.reentry > 0 && s.reentry <= 2}
            zoom={zoom}
          />
          {!s.memoryStage || s.memoryStage === "page" ? <ScoreShadows host={host} wrong={wrong} keySignature={cut.exercise.keySignature} /> : null}
          <ScoreGlints host={host} results={results} reset={`${card.id}:${s.phase}`} />
        </div>
        <div className="ss-score-zoom">
          <button type="button" onClick={() => scoreZoom.step(-1)} aria-label="Smaller score">−</button>
          <button type="button" onClick={() => scoreZoom.step(1)} aria-label="Larger score">+</button>
        </div>
      </div>
      {!s.memoryStage || s.memoryStage === "page" ? <MistakeFlash wrong={wrong} keySignature={cut.exercise.keySignature} /> : null}
      {card.spot ? <SpotNeck card={card} session={s} /> : null}
    </div>
  );
}

export function ChordStage({ card, session: s }: { card: Card; session: SessionApi }) {
  const at = Math.max(card.first, Math.min(card.last, s.active >= 0 ? s.active : card.first));
  const ctx = card.context[at];
  const v = card.voicings[at];
  // the next chord that is a change: comping strikes the same one several times
  const nextAt = (() => {
    for (let k = 1; k <= card.last - card.first; k++) {
      const i = card.first + ((at - card.first + k) % (card.last - card.first + 1));
      if (card.context[i]?.chord?.symbol !== ctx?.chord?.symbol) return i;
    }
    return at + 1 <= card.last ? at + 1 : card.first;
  })();
  const next = card.context[nextAt];
  const pacing = s.phase === "pace";
  const heard = pacing ? s.chords.present : [];
  return (
    <div className="ss-chords">
      <div className="ss-chords-pair">
        <div className="ss-chords-now">
          <span className="ss-chord-name">{ctx?.chord ? pretty(ctx.chord.symbol) : ""}</span>
          <span className="ss-chord-roman">{ctx?.roman}</span>
          {v ? <ChordBox voicing={v} heard={heard} /> : null}
          <span className={`ss-tones ${pacing && ctx?.chord ? "" : "is-hidden"}`}>
            {(ctx?.chord?.required ?? []).map((pc) => (
              <i key={pc} className={heard.includes(pc) ? "is-on" : ""}>
                {IV_LABEL[mod(pc - ctx!.chord!.root)]}
              </i>
            ))}
          </span>
        </div>
        {next?.chord && card.last > card.first ? (
          <div className="ss-chords-next">
            <span>then</span>
            <b>{pretty(next.chord.symbol)}</b>
            {card.voicings[nextAt] ? <ChordBox voicing={card.voicings[nextAt]!} size="small" /> : null}
          </div>
        ) : null}
      </div>
      <ol className="ss-strip">
        {card.context.slice(card.first, card.last + 1).map((c, k) => {
          const i = card.first + k;
          return (
            <li key={i} className={`${i === at ? "is-now" : ""} ${s.results[i] ? `is-${s.results[i]}` : ""}`}>
              {c?.chord ? pretty(c.chord.symbol) : ""}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The neck, asked about: one prompt at a time, answered by playing; what was found stays on the neck. */
export function PromptStage({ card, session: s, labels }: { card: Card; session: SessionApi; labels: LabelMode }) {
  const at = Math.max(card.first, Math.min(card.last, s.active >= 0 ? s.active : card.last));
  const k = at - card.first;
  const prompt = card.prompts?.[k];
  const pattern = useMemo(() => {
    const found = card.steps.slice(card.first, at).filter((x, i): x is NonNullable<typeof x> => x !== null && s.results[card.first + i] === "hit");
    const shown = prompt?.show ? [{ string: prompt.show.string, fret: prompt.show.fret, pc: 0, midi: 0, startBeat: 0, durationBeats: 1 }] : [];
    return [...found, ...shown];
  }, [card, at, prompt, s.results]);
  const position: Position | undefined = useMemo(() => (card.kind === "onstring" ? undefined : { id: "V", label: "", from: card.p, to: card.p + 3 }), [card]);
  return (
    <div className="ss-prompts">
      <p className="ss-prompt" key={k} aria-live="polite">
        <b>{prompt?.text ?? ""}</b>
        <span>{prompt?.sub ?? ""}</span>
      </p>
      <div className="ss-board ss-board--stage">
        <Fretboard notes={[]} fretCount={12} position={position} labels={labels} pattern={pattern} activeStep={prompt?.show ? pattern.length - 1 : -1} />
      </div>
      <ol className="ss-strip" aria-label="the notes asked for">
        {(card.prompts ?? []).map((_, j) => {
          const i = card.first + j;
          return <li key={i} className={`${i === at ? "is-now" : ""} ${s.results[i] ? `is-${s.results[i]}` : ""}`}>{s.results[i] ? card.prompts![j].text.split(" ")[0] : "·"}</li>;
        })}
      </ol>
    </div>
  );
}

const STRING_LABELS = ["high E", "B", "G", "D", "A", "low E"];

const MAP_FRETS = 16;

const INLAY_FRETS = new Set([3, 5, 7, 9, 12, 15]);

/**
 * Notes on a string: the note on the staff (its name shown while the card is new, fading after),
 * found by searching with distance hints. Each found note lights its fret with its name and stays
 * lit, so the string's map builds up over the set; at the end the frets are coloured by how long
 * each took to find.
 */
export function StringStage({ card, session: s, sheet }: { card: Card; session: SessionApi; sheet: LeadSheet }) {
  const n = card.last - card.first + 1;
  const searching = s.phase === "pace" && s.searching;
  const done = s.phase === "result" || s.search.done;
  const found = searching || done ? s.search.index : 0;
  const at = card.first + Math.min(found, n - 1);
  const string = card.steps[card.first]?.string ?? 0;
  const slot = card.tl.targets[at]?.slot ?? card.from;
  const stringKeySig = card.context[at]?.scale ? signatureFor(card.context[at]!.scale) : sheet.keySignature;
  const one = useMemo(() => lineSheet({ ...card, from: slot, to: slot, first: at, last: at }, stringKeySig), [card, at, slot, stringKeySig]);
  const naming = s.box <= 1 ? "is-shown" : s.box === 2 ? "is-faint" : "is-hidden";
  const map = new Map<number, { name: string; ms: number | null }>();
  for (let j = 0; j < found; j++) {
    const step = card.steps[card.first + j];
    if (step) map.set(step.fret, { name: spelled(card, card.first + j), ms: s.search.found[j] ?? null });
  }
  return (
    <div className="ss-string">
      {!done ? (
        <div className="ss-string-prompt" key={at} aria-live="polite">
          <div className="ss-string-staff">
            <Score exercise={one} activeStep={-1} results={[]} showFingering={false} barsPerLine={1} />
          </div>
          <b className={`ss-string-name ${naming}`}>{spelled(card, at)}</b>
          <span>on the {STRING_LABELS[string]} string</span>
        </div>
      ) : null}
      <DistanceHint semitones={searching ? s.search.hint : null} />
      <ol className={`ss-string-map ${done ? "is-done" : ""}`} aria-label={`the ${STRING_LABELS[string]} string`}>
        {Array.from({ length: MAP_FRETS }, (_, fret) => {
          const f = map.get(fret);
          const speed = done && f && f.ms !== null ? (f.ms <= 2000 ? "is-quick" : f.ms <= 5000 ? "is-steady" : "is-slow") : "";
          return (
            <li key={fret} className={`${f ? "is-found" : ""} ${speed} ${INLAY_FRETS.has(fret) ? "is-inlay" : ""}`}>
              <span>{f?.name ?? ""}</span>
              <i>{fret}</i>
            </li>
          );
        })}
      </ol>
      <ol className="ss-strip" aria-label="the notes asked for">
        {(card.prompts ?? []).map((_, j) => <li key={j} className={`${j === found && !done ? "is-now" : ""} ${j < found ? "is-hit" : ""}`}>{j < found ? spelled(card, card.first + j) : "·"}</li>)}
      </ol>
    </div>
  );
}

/** How far a wrong note is from the one searched for, as a shape: more chevrons further away. */
function DistanceHint({ semitones, sized = true }: { semitones: number | null; sized?: boolean }) {
  if (semitones === null) return <span className="ss-hint" aria-hidden="true" />;
  const away = Math.abs(semitones);
  const size = !sized ? 1 : away <= 2 ? 1 : away <= 4 ? 2 : away <= 6 ? 3 : 4;
  const up = semitones > 0;
  return (
    <span className={`ss-hint is-${up ? "up" : semitones < 0 ? "down" : "same"} is-${size === 1 ? "near" : size === 2 ? "mid" : "far"}`} aria-label={semitones === 0 ? "another octave" : `${up ? "higher" : "lower"}${sized ? `, ${size === 1 ? "close" : size === 2 ? "a little further" : "far"}` : ""}`} role="img">
      <svg viewBox="0 0 24 40" aria-hidden="true">
        {Array.from({ length: semitones === 0 ? 1 : size }, (_, i) => {
          const y = up ? 30 - i * 8 : 10 + i * 8;
          return semitones === 0 ? <circle key={i} cx="12" cy="20" r="5" /> : <path key={i} d={up ? `M4 ${y + 4} L12 ${y - 4} L20 ${y + 4}` : `M4 ${y - 4} L12 ${y + 4} L20 ${y - 4}`} />;
        })}
      </svg>
    </span>
  );
}

/**
 * Echo by ear: one dark bead per note of the call, lit as each is found. A wrong note shows how far
 * and which way the note searched for lies, through shape and colour, never its name; the hints
 * fade as the level rises. When the last note is found: the page, the neck and the path taken.
 */
export function EchoStage({ card, session: s, sheet, labels }: { card: Card; session: SessionApi; sheet: LeadSheet; labels: LabelMode }) {
  const level = useMemo(() => loadEcho().level, [card.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = card.last - card.first + 1;
  const done = s.phase === "result" || s.search.done;
  if (done) {
    const targets = card.tl.targets.slice(card.first, card.last + 1).map((t) => t.midi);
    let k = 0;
    const path = s.search.path.map((midi) => {
      const hit = k < targets.length && mod(midi) === mod(targets[k]);
      if (hit) k++;
      return { midi, hit };
    });
    return (
      <div className="ss-echo is-revealed">
        {path.length ? (
          <ol className="ss-echo-path" aria-label="the path taken">
            {path.map((step, i) => <li key={i} className={step.hit ? "is-hit" : "is-miss"}>{playedName(card.context[card.first] ?? null, step.midi, sheet.keySignature)}</li>)}
          </ol>
        ) : null}
        <LineStage card={card} session={s} sheet={sheet} labels={labels} />
      </div>
    );
  }
  const searching = s.phase === "pace";
  const hint = searching && level < ECHO_LEVELS.length ? s.search.hint : null;
  const wrong = s.search.tries.reduce((a, b) => a + b, 0);
  return (
    <div className="ss-echo">
      <ol className="ss-echo-beads" aria-label={`${searching ? s.search.index : 0} of ${n} notes found`}>
        {Array.from({ length: n }, (_, j) => (
          <li key={j} className={searching && j < s.search.index ? "is-found" : searching && j === s.search.index ? "is-now" : ""}>
            {searching && s.search.tries[j] ? <em>{s.search.tries[j]}</em> : null}
          </li>
        ))}
      </ol>
      <DistanceHint semitones={hint} sized={level <= 5} />
      <p className="ss-echo-count" aria-live="polite">{wrong ? `${wrong} wrong` : ""}</p>
    </div>
  );
}

/** Improvising: the chord now and next, its notes lit in the position, the strong beats as they land. */
export function ImprovStage({ card, session: s, labels }: { card: Card; session: SessionApi; labels: LabelMode }) {
  const at = Math.max(card.first, Math.min(card.last, s.active >= 0 ? s.active : card.first));
  const ctx = card.context[at] ?? null;
  const p = card.p;
  const lit = useMemo(() => {
    const pcs = new Set(card.tl.targets[at]?.any ?? []);
    const spots = new Set<string>();
    OPEN_MIDI.forEach((open, string) => {
      for (let fret = Math.max(0, p - 1); fret <= p + 4; fret++) if (pcs.has(mod(open + fret))) spots.add(`${string}-${fret}`);
    });
    return spots;
  }, [card, at, p]);
  const notes = useMemo(() => boardNotes(ctx, p, "harmony", lit), [ctx?.chord?.symbol, ctx?.scale.id, p, lit]); // eslint-disable-line react-hooks/exhaustive-deps
  const position: Position = useMemo(() => ({ id: "V", label: "", from: p, to: p + 3 }), [p]);
  const proposal = "proposal" in card ? (card as { proposal?: string }).proposal : undefined;
  return (
    <div className="ss-improv">
      <Harm ctx={ctx} scale />
      {proposal ? <p className="ss-improv-proposal">{proposal}</p> : null}
      <div className="ss-board ss-board--stage">
        <Fretboard notes={notes} fretCount={Math.max(12, p + 5)} position={position} labels={labels} />
      </div>
      <ol className="ss-strip" aria-label="the strong beats">
        {card.tl.targets.slice(card.first, card.last + 1).map((_, k) => {
          const i = card.first + k;
          return <li key={i} className={`${i === at ? "is-now" : ""} ${s.results[i] ? `is-${s.results[i]}` : ""}`}>{k === 0 || card.context[i]?.chord?.symbol !== card.context[i - 1]?.chord?.symbol ? pretty(card.context[i]?.chord?.symbol ?? "") : "·"}</li>;
        })}
      </ol>
    </div>
  );
}
