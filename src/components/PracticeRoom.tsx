import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { InputApi } from "../listen/useInput";
import { CURRICULUM_STUDY_ID, curriculumCount, curriculumSheet, isCurriculumStudyId, loadCurriculum } from "../song/curriculum";
import { getCustomExercise, isCustomExerciseId, loadCustomExercises } from "../song/customExercises";
import { hubIdFromStudyId, isKeyStudyId, keyStudySheet } from "../song/keyStudy";
import { loadSessionSet, resolveSessionSet } from "../song/sessionSet";
import { DEMO_TUNES } from "../tunes/demos";
import { partDensity } from "../tunes/learn";
import { loadCurrentTuneId, loadLibraryAsync, parseTuneEntry, saveCurrentTuneId, saveLibrary, type TuneEntry } from "../tunes/library";
import type { LeadSheet } from "../tunes/musicxml";
import { buildTimeline } from "../tunes/order";
import { Glyph } from "./Glyph";
import { SongCoach, type RoomHandle, type RoomRequest, type RoomSurface } from "./SongCoach";
import type { PracticeLaunchOptions } from "./TuneView";

// The Play tab's room: it holds one practice room (`SongCoach`) for the shell, apart from the
// Library's score browser. The shell keeps it mounted while the player looks at other tabs
// (`parked`), so a session waits where it was; a new launch replaces it only after the room has
// finished and saved what was played (`RoomHandle.leave`).

/** What the Play tab opens: a tune (null = the active curriculum), an exact card, a mix. */
export interface RoomLaunch extends PracticeLaunchOptions {
  serial: number;
  tuneId: string | null;
  cardId?: string;
  autoResume?: boolean;
  chosenTuneId?: string | null;
}

/** The curriculum's lead tune: the current song if it is in the curriculum, else the first active song, else the non-song curriculum host. */
export function sessionLead(library: readonly TuneEntry[]): string | null {
  const ids = library.map((tune) => tune.id);
  const set = resolveSessionSet(loadSessionSet(), ids);
  const current = loadCurrentTuneId();
  if (current && set.includes(current)) return current;
  if (set[0]) return set[0];
  const nonSongs = curriculumCount([], loadCurriculum(), loadCustomExercises()).total;
  if (nonSongs > 0) return CURRICULUM_STUDY_ID;
  return ids[0] ?? null;
}

/** The same tunes in the same versions: keep the list, so decks are not rebuilt for nothing. */
const sameLibrary = (a: readonly TuneEntry[], b: readonly TuneEntry[]) => a.length === b.length && a.every((x, i) => {
  const y = b[i];
  return x === y || (x.id === y.id && x.name === y.name && x.partId === y.partId && x.voice === y.voice && x.octaveShift === y.octaveShift && x.thinOk === y.thinOk && x.xml === y.xml);
});

const trySaveTune = (id: string) => { try { saveCurrentTuneId(id); } catch { /* the save notice reports it */ } };

export function PracticeRoom({ input, launch, parked, request, handle, onClose, onLive, onSurface, onChosenTune, onOpenLibrary, onOpenCurriculum }: {
  input: InputApi;
  launch: RoomLaunch;
  parked: boolean;
  request?: RoomRequest;
  handle: MutableRefObject<RoomHandle | null>;
  onClose(): void;
  onLive(live: boolean): void;
  onSurface?(surface: RoomSurface): void;
  onChosenTune?(tuneId: string): void;
  onOpenLibrary(): void;
  onOpenCurriculum?(): void;
}) {
  const [library, setLibrary] = useState<TuneEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // a tune chosen inside the room replaces the launch's tune and drops its card and mix
  const [chosen, setChosen] = useState<string | null>(() => launch.chosenTuneId ?? null);

  // Read when the room opens and again each time it comes back into view: a tune can be edited,
  // added or removed in Library meanwhile. A session under way keeps its music until it ends.
  const [live, setLive] = useState(false);
  const reportLive = useCallback((value: boolean) => { setLive(value); onLive(value); }, [onLive]);
  useEffect(() => {
    if (parked || live) return;
    let gone = false;
    void loadLibraryAsync().then((entries) => { if (!gone) { setLoadError(null); setLibrary((held) => (held && sameLibrary(held, entries) ? held : entries)); } }).catch((error: unknown) => {
      if (!gone) setLoadError(error instanceof Error ? error.message : "The saved library could not be opened.");
    });
    return () => { gone = true; };
  }, [parked, live]);

  // Another song opened in Library becomes the current one; the session under way here keeps its own.
  const lead = useRef<string | null>(null);
  if (library && (!live || lead.current === null)) lead.current = sessionLead(library);
  const tuneId = chosen ?? launch.tuneId ?? lead.current;
  const options: PracticeLaunchOptions = chosen ? {} : launch;
  const cardId = chosen ? undefined : launch.cardId;

  const resolved = useMemo((): { sheet: LeadSheet | null; error: string | null } => {
    if (!tuneId) return { sheet: null, error: null };
    if (isCurriculumStudyId(tuneId)) {
      const custom = isCustomExerciseId(cardId) ? getCustomExercise(cardId!) : undefined;
      return { sheet: curriculumSheet(custom ? custom.title : "My Curriculum"), error: null };
    }
    if (isKeyStudyId(tuneId)) {
      const hub = hubIdFromStudyId(tuneId);
      const built = hub ? keyStudySheet(hub) : null;
      return built ? { sheet: built, error: null } : { sheet: null, error: "Could not build that key study." };
    }
    if (!library) return { sheet: null, error: null };
    // a bundled study the browser could not save still plays as a preview
    const entry = library.find((tune) => tune.id === tuneId) ?? DEMO_TUNES.find((demo) => demo.entry.id === tuneId)?.entry;
    if (!entry) return { sheet: null, error: "That tune is no longer in the library." };
    try {
      return { sheet: parseTuneEntry(entry), error: null };
    } catch (error) {
      return { sheet: null, error: error instanceof Error ? error.message : "Couldn't read this tune." };
    }
  }, [tuneId, cardId, library]);
  const sheet = resolved.sheet;
  const tl = useMemo(() => (sheet ? buildTimeline(sheet) : null), [sheet]);

  // the rest of the library and any key studies of a custom mix: their exercises can join the session
  const studyHubIds = options.studyHubIds;
  const others = useMemo(() => {
    if (!sheet) return [];
    const fromLibrary = (library ?? []).flatMap((tune) => {
      if (tune.id === sheet.id) return [];
      try {
        const other = parseTuneEntry(tune);
        return [{ sheet: other, tl: buildTimeline(other) }];
      } catch {
        return [];
      }
    });
    const fromStudies = (studyHubIds ?? []).flatMap((hub) => {
      const study = keyStudySheet(hub);
      return study && study.id !== sheet.id ? [{ sheet: study, tl: buildTimeline(study) }] : [];
    });
    return [...fromLibrary, ...fromStudies];
  }, [library, sheet, studyHubIds]);

  const skipSongs = useMemo(() => {
    if (!library) return undefined;
    const byId = new Map(library.map((entry) => [entry.id, entry]));
    const out = new Set<string>();
    const check = (score: LeadSheet) => {
      const entry = byId.get(score.id);
      if (entry && !entry.thinOk && partDensity(score).thin) out.add(score.id);
    };
    if (sheet) check(sheet);
    for (const other of others) check(other.sheet);
    return out.size ? out : undefined;
  }, [library, sheet, others]);

  const skippedTunes = useMemo(() => {
    if (!skipSongs?.size || !library) return [];
    const byId = new Map(library.map((entry) => [entry.id, entry]));
    const active = new Set(resolveSessionSet(loadSessionSet(), library.map((t) => t.id)));
    const out: { id: string; title: string }[] = [];
    for (const id of skipSongs) {
      if (active.has(id) || id === sheet?.id) {
        const entry = byId.get(id);
        if (entry) out.push({ id: entry.id, title: entry.name });
      }
    }
    return out;
  }, [skipSongs, library, sheet]);

  const includeSkipped = useCallback((ids: readonly string[]) => {
    if (!ids.length) return;
    const wanted = new Set(ids);
    void loadLibraryAsync().then(async (entries) => {
      const next = entries.map((entry) => (wanted.has(entry.id) ? { ...entry, thinOk: true } : entry));
      if (await saveLibrary(next)) setLibrary(next);
    });
  }, []);

  if (sheet && tl) return (
    <SongCoach
      sheet={sheet}
      tl={tl}
      input={input}
      parked={parked}
      request={request}
      handle={handle}
      onLive={reportLive}
      onSurface={onSurface}
      onClose={onClose}
      tunes={(library ?? []).map((tune) => ({ id: tune.id, title: tune.name }))}
      onTune={(id) => {
        const target = library?.find((tune) => tune.id === id);
        if (!target) throw new Error("That tune is no longer available. Choose another tune.");
        parseTuneEntry(target); // Keep the current room if the next score cannot open.
        trySaveTune(id);
        setChosen(id);
        onChosenTune?.(id);
      }}
      others={others}
      skipSongs={skipSongs}
      skippedTunes={skippedTunes}
      onIncludeSkipped={includeSkipped}
      curriculum={Boolean(options.curriculum)}
      mixIds={options.mixIds}
      focus={options.focus}
      initialCardId={cardId}
      autoStart={options.autoStart}
      autoResume={launch.autoResume}
    />
  );

  const error = loadError ?? resolved.error;
  if (!error && (!library || tuneId)) return null; // opening: the room appears as soon as the score is read
  return (
    <main className="room-empty" aria-live="polite">
      <p className="room-empty-kicker">Play</p>
      <h2>{error ? "This room could not open" : "Nothing in your curriculum yet"}</h2>
      <p>{error ?? "Record an exercise, add scales or foundations in Curriculum, or add a song in Library."}</p>
      <div style={{ display: "flex", gap: "10px", justifyContent: "center", flexWrap: "wrap" }}>
        {onOpenCurriculum ? <button type="button" onClick={onOpenCurriculum}><Glyph name="curriculum" size={16} />Open curriculum</button> : null}
        <button type="button" onClick={onOpenLibrary}><Glyph name="library" size={16} />Open library</button>
      </div>
    </main>
  );
}
