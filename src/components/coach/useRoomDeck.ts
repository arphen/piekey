// Which exercises the practice room offers: the tune's own, the other songs' mixed in, and the curriculum's.

import { useEffect, useMemo, useState } from "react";
import { goalDeck, loadActiveGoal } from "../../song/goals";
import { buildCurriculumCards, isCurriculumStudyId, mergeCurriculumIntoDeck, useCurriculum } from "../../song/curriculum";
import { isCustomExerciseId, useCustomExercises } from "../../song/customExercises";
import { buildDeck, familiesOnly, FOCUS_FAMILIES, mixDecks, rhythmSourceId, type Focus } from "../../song/deck";
import { loadEcho, weakInterval } from "../../song/echoStats";
import { loadStore, today } from "../../song/leitner";
import { loadNeck, slowFrets } from "../../song/neckStats";
import { useSessionSet } from "../../song/sessionSet";
import { useShapeBook } from "../../song/shapeBook";
import { useGoals } from "../../song/useGoals";
import { arrangementIdentity } from "../../tunes/arrangement";
import type { LeadSheet } from "../../tunes/musicxml";
import type { Timeline } from "../../tunes/order";

export interface RoomTune {
  sheet: LeadSheet;
  tl: Timeline;
}

export interface RoomDeckOptions extends RoomTune {
  others: RoomTune[];
  /** Exactly these guests, for a selection made on the tree; otherwise the songs chosen for the session. */
  mixIds?: readonly string[];
  /** Launched as the whole curriculum: starts with the mix on. */
  curriculumLaunch: boolean;
  focus: Focus;
  initialCardId?: string;
}

/** How often each exercise of a tune has been played: decides what its reading exercises bring next. */
const seenIn = (tuneId: string) => Object.fromEntries(Object.entries(loadStore(tuneId).cards).map(([id, st]) => [id, st.seen]));
const setKeyOf = (ids: readonly string[]) => ids.join("\u0000");
const freshRound = (sessions: number) => `${today()}:${sessions}`;

export type RoomDeck = ReturnType<typeof useRoomDeck>;

export function useRoomDeck({ sheet, tl, others, mixIds, curriculumLaunch, focus, initialCardId }: RoomDeckOptions) {
  const explicitMix = mixIds !== undefined;
  const isCurriculumHost = isCurriculumStudyId(sheet.id);
  const [windowP, setWindowP] = useState<number | null>(() => loadStore(sheet.id).settings.window);
  const [mix, setMix] = useState(() => (explicitMix ? mixIds.length > 0 : curriculumLaunch ? true : loadStore(sheet.id).settings.mix !== false)); // the other tunes' exercises too
  // reading exercises bring new notes whenever this changes: every day, and after every session
  const [round, setRound] = useState(() => freshRound(loadStore(sheet.id).sessions.length));
  const shapeBook = useShapeBook();
  const curriculum = useCurriculum();
  const customExercises = useCustomExercises();

  // the curriculum is the switch for foundations; a technique-only room plays them all when none is chosen
  const foundationKey = curriculum.foundationIds.join("|");
  const foundations = useMemo(() => (focus === "technique" && !foundationKey ? undefined : foundationKey ? foundationKey.split("|") : []), [focus, foundationKey]);
  // echo calls adapt to the player's level, read again whenever the deck's new notes come round
  const echo = useMemo(() => {
    const stats = loadEcho();
    return { level: stats.level, weak: weakInterval(stats) };
  }, [round]); // eslint-disable-line react-hooks/exhaustive-deps
  // the frets the player is slow to find on each string come back more often
  const slowFretsByString = useMemo(() => {
    const stats = loadNeck();
    return Object.fromEntries([0, 1, 2, 3, 4, 5].map((string) => [string, slowFrets(stats, string)]));
  }, [round]); // eslint-disable-line react-hooks/exhaustive-deps

  const rawOwn = useMemo(() => buildDeck(sheet, tl, { window: windowP ?? undefined, round, seen: seenIn(sheet.id), rhythmFrom: rhythmSourceId(initialCardId), passageFrom: initialCardId, shapes: shapeBook, foundations, echo, slowFrets: slowFretsByString }), [sheet, tl, windowP, round, initialCardId, shapeBook, foundations, echo, slowFretsByString]);
  const goals = useGoals();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `goals` changes when the stored goal read here does
  const goal = useMemo(() => (isCurriculumHost ? null : loadActiveGoal(sheet, rawOwn)), [isCurriculumHost, sheet, rawOwn, goals]);
  const own = useMemo(() => goalDeck(rawOwn, goal), [rawOwn, goal]);

  // the songs chosen for the session; a change made while a session runs applies to the next one
  const roomIds = useMemo(() => [sheet.id, ...others.map((o) => o.sheet.id)], [sheet.id, others]);
  const sessionSet = useSessionSet(roomIds);
  const setKey = setKeyOf(sessionSet.ids);
  const [mixKey, setMixKey] = useState(() => (explicitMix ? setKeyOf(mixIds) : setKey));
  const mixable = useMemo(() => {
    const chosen = new Set(mixKey ? mixKey.split("\u0000") : []);
    return others.filter((o) => chosen.has(o.sheet.id));
  }, [others, mixKey]);
  const guests = useMemo(() => {
    if (!mix || isCurriculumHost || (!explicitMix && focus !== "all")) return [];
    return mixable.map((o) => {
      const built = buildDeck(o.sheet, o.tl, { window: loadStore(o.sheet.id).settings.window ?? undefined, round, seen: seenIn(o.sheet.id), shapes: shapeBook, foundations, echo });
      return { tuneId: o.sheet.id, sheet: o.sheet, deck: focus === "all" ? built : familiesOnly(built, FOCUS_FAMILIES[focus]) };
    });
  }, [isCurriculumHost, explicitMix, focus, mix, mixable, round, shapeBook, foundations, echo]);

  const includeCurriculum = isCurriculumHost || (!explicitMix && focus === "all" && mix);
  const curriculumCards = useMemo(
    () => (includeCurriculum ? buildCurriculumCards(curriculum, customExercises, shapeBook, isCustomExerciseId(initialCardId) ? initialCardId : undefined) : []),
    [includeCurriculum, curriculum, customExercises, shapeBook, initialCardId],
  );
  const mixed = useMemo(() => mixDecks(focus === "all" ? own : familiesOnly(own, FOCUS_FAMILIES[focus]), guests), [focus, own, guests]);
  const deck = useMemo(() => (curriculumCards.length ? mergeCurriculumIntoDeck(mixed, curriculumCards, isCurriculumHost) : mixed), [mixed, curriculumCards, isCurriculumHost]);

  const tuneIds = useMemo(() => [sheet.id, ...guests.map((g) => g.tuneId)], [sheet.id, guests]);
  const sheets = useMemo(() => new Map<string, LeadSheet>([[sheet.id, sheet], ...guests.map((g) => [g.tuneId, g.sheet] as [string, LeadSheet])]), [sheet, guests]);
  const fingerprints = useMemo(() => new Map([...sheets].map(([id, score]) => [id, arrangementIdentity(score).fingerprint])), [sheets]);

  return {
    deck, own, goal, guests, mixable, tuneIds, sheets, fingerprints, shapeBook, isCurriculumHost, sessionSet,
    scaleIds: curriculum.scaleIds,
    windowP, setWindowP, mix, setMix,
    explicitMix, setKey, setMixKey, setRound,
  };
}

/** Between sessions only: new notes for the reading exercises, and the songs chosen meanwhile. */
export function useDeckRenewal({ explicitMix, setKey, setMixKey, setRound }: RoomDeck, live: boolean, sessions: number): void {
  useEffect(() => {
    if (!live) setRound(freshRound(sessions));
  }, [live, sessions, setRound]);
  useEffect(() => {
    if (!live && !explicitMix) setMixKey(setKey); // a branch or a single song asked for stays what was asked for
  }, [live, setKey, explicitMix, setMixKey]);
}
