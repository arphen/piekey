import { useMemo, useState } from "react";
import { earSummary } from "../ear/useEarTrainer";
import type { InputApi } from "../listen/useInput";
import { mod } from "../musicTheory";
import { songFill } from "../overview/map";
import type { GlyphName, TutorTargetTab } from "../overview/modes";
import { useSongSummaries } from "../overview/useSongSummaries";
import {
  addCurriculumCustom,
  addCurriculumScale,
  CURRICULUM_STUDY_ID,
  curriculumCount,
  curriculumSummaryLabel,
  hubForScaleCardId,
  labelForScaleCardId,
  removeCurriculumCustom,
  scaleCardOptionsForHub,
  toggleCurriculumCustom,
  toggleCurriculumFoundation,
  toggleCurriculumScale,
  useCurriculum,
} from "../song/curriculum";
import {
  deleteCustomExercise,
  HUB_OPTIONS,
  saveCustomExercise,
  transposeCustomExercise,
  useCustomExercises,
  type CustomExercise,
} from "../song/customExercises";
import { keyStudyId, parseHubId } from "../song/keyStudy";
import { BOXES, loadSharedSkills, today } from "../song/leitner";
import { useSessionSet } from "../song/sessionSet";
import { FOUNDATION_GROUPS, TECHNIQUE_TRACKS, type FoundationGroup } from "../song/technique";
import { loadTriads } from "../triads/box";
import { TRIAD_CARDS } from "../triads/triads";
import { ExerciseRecorder } from "./ExerciseRecorder";
import { Glyph, type UtilityGlyphName } from "./Glyph";
import type { PracticeLaunchOptions } from "./TuneView";
import "../song/curriculum.css";

const GROUP_ORDER: FoundationGroup[] = ["fingers", "picking", "time", "phrasing"];
const GROUP_GLYPH: Record<FoundationGroup, GlyphName | UtilityGlyphName> = {
  fingers: "scales",
  picking: "spark",
  time: "clock",
  phrasing: "melody",
};

function BoxDots({ box }: { box: number }) {
  return (
    <span className="cur-pips" aria-label={box > 0 ? `Box ${box} of ${BOXES}` : "New"}>
      {Array.from({ length: BOXES }, (_, i) => (
        <i key={i} className={i < box ? "is-on" : ""} />
      ))}
    </span>
  );
}

export interface CurriculumViewProps {
  input: InputApi;
  onPracticeCurriculum(): void;
  onStartPractice(tuneId: string, cardId?: string, prepared?: boolean, options?: PracticeLaunchOptions): void;
  onOpenSong(tuneId: string): void;
  onOpenLibrary(): void;
  onOpenMode(target: TutorTargetTab): void;
}

export function CurriculumView({
  input,
  onPracticeCurriculum,
  onStartPractice,
  onOpenSong,
  onOpenLibrary,
  onOpenMode,
}: CurriculumViewProps) {
  const { songs, loading } = useSongSummaries(0);
  const libraryIds = useMemo(() => songs.map((s) => s.tuneId), [songs]);
  const session = useSessionSet(libraryIds);
  const curriculum = useCurriculum();
  const customExercises = useCustomExercises();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read from storage again when what is stored there may have changed
  const shared = useMemo(() => loadSharedSkills(), [customExercises, curriculum, songs]);
  const ear = useMemo(() => earSummary(), []);
  const triadsKnown = useMemo(() => {
    const t = loadTriads();
    return TRIAD_CARDS.filter((c) => (t.cards[c.id]?.box ?? 0) >= 2).length;
  }, []);

  const [studioOpen, setStudioOpen] = useState(false);
  const [editing, setEditing] = useState<CustomExercise | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [transposeOpenId, setTransposeOpenId] = useState<string | null>(null);
  const [scaleHub, setScaleHub] = useState("M0");

  const counts = useMemo(
    () => curriculumCount(session.ids, curriculum, customExercises),
    [session.ids, curriculum, customExercises],
  );
  const summaryText = curriculumSummaryLabel(counts);
  const scaleChoices = useMemo(() => scaleCardOptionsForHub(scaleHub), [scaleHub]);
  const earIv = ear.tracks.find((t) => t.id === "intervals");

  const openNewRecorder = () => {
    setEditing(null);
    setStudioOpen(true);
  };

  const openEditRecorder = (ex: CustomExercise) => {
    setEditing(ex);
    setStudioOpen(true);
  };

  const handleSaveExercise = (
    exercise: CustomExercise,
    options: { inCurriculum: boolean; practiceNow: boolean },
  ) => {
    saveCustomExercise(exercise);
    if (options.inCurriculum) addCurriculumCustom(exercise.id);
    else removeCurriculumCustom(exercise.id);
    setStudioOpen(false);
    setEditing(null);
    if (options.practiceNow) {
      onStartPractice(CURRICULUM_STUDY_ID, exercise.id, false, { autoStart: true, mixIds: [] });
    }
  };

  const handleDeleteExercise = (id: string) => {
    deleteCustomExercise(id);
    removeCurriculumCustom(id);
    setConfirmDeleteId(null);
  };

  const handleCopyToKey = (ex: CustomExercise, targetHub: string) => {
    const src = parseHubId(ex.hub);
    const dst = parseHubId(targetHub);
    if (!src || !dst) return;
    let delta = mod(dst.pc - src.pc);
    if (delta > 6) delta -= 12;
    const copy = transposeCustomExercise(ex, delta, { newId: true, day: today() });
    saveCustomExercise(copy);
    addCurriculumCustom(copy.id);
    setTransposeOpenId(null);
  };

  const practiceCustom = (ex: CustomExercise) => {
    onStartPractice(CURRICULUM_STUDY_ID, ex.id, false, { autoStart: true, mixIds: [] });
  };

  const practiceScale = (scaleId: string) => {
    const hub = hubForScaleCardId(scaleId) ?? "M0";
    onStartPractice(keyStudyId(hub), scaleId, false, { focus: "scales", mixIds: [], studyHubIds: [hub], autoStart: true });
  };

  const practiceFoundation = (trackId: string, hub: string) => {
    onStartPractice(keyStudyId(hub), trackId, false, { focus: "technique", mixIds: [], studyHubIds: [hub], autoStart: true });
  };

  if (studioOpen) {
    return (
      <main className="cur-page">
        <ExerciseRecorder
          input={input}
          initial={editing}
          initialInCurriculum={editing ? curriculum.customIds.includes(editing.id) : true}
          onSave={handleSaveExercise}
          onCancel={() => { setStudioOpen(false); setEditing(null); }}
        />
      </main>
    );
  }

  return (
    <main className="cur-hud" aria-label="Curriculum HUD">
      {/* Top Launch Strip — live action tiles */}
      <header className="cur-launch-row">
        <button
          type="button"
          className="cur-live-tile is-launch is-wide"
          onClick={onPracticeCurriculum}
          disabled={counts.total === 0}
          title={counts.total ? `Practice (${summaryText})` : "Select at least one tile"}
        >
          <span className="cur-tile-icon"><Glyph name="play" size={24} /></span>
          <span className="cur-tile-body">
            <strong>Practice</strong>
            <small>{counts.total ? summaryText : "Pick tiles below"}</small>
          </span>
          <span className="cur-tile-num">{counts.total}</span>
        </button>

        <button type="button" className="cur-live-tile is-record" onClick={openNewRecorder}>
          <span className="cur-tile-icon"><Glyph name="record" size={22} /></span>
          <span className="cur-tile-body">
            <strong>Record</strong>
            <small>{counts.custom} active</small>
          </span>
        </button>

        <button type="button" className="cur-live-tile is-trainer" onClick={() => onOpenMode("ear")}>
          <span className="cur-tile-icon"><Glyph name="ear" size={22} /></span>
          <span className="cur-tile-body">
            <strong>Ear</strong>
            <small>{earIv ? `Stage ${earIv.stage + 1}/${earIv.stages}` : "Intervals & chords"}</small>
          </span>
          <span className="cur-tile-bar"><i style={{ width: `${Math.round(ear.fill * 100)}%` }} /></span>
        </button>

        <button type="button" className="cur-live-tile is-trainer" onClick={() => onOpenMode("triads")}>
          <span className="cur-tile-icon"><Glyph name="chords" size={22} /></span>
          <span className="cur-tile-body">
            <strong>Triads</strong>
            <small>{triadsKnown}/{TRIAD_CARDS.length}</small>
          </span>
          <span className="cur-tile-bar"><i style={{ width: `${Math.round((triadsKnown / Math.max(1, TRIAD_CARDS.length)) * 100)}%` }} /></span>
        </button>
      </header>

      {/* Fullscreen Start-Menu style HUD clusters */}
      <div className="cur-board">
        {/* Cluster 1: Songs */}
        <section className="cur-cluster cur-cluster-songs" aria-labelledby="cur-songs-heading">
          <div className="cur-cluster-head">
            <h3 id="cur-songs-heading">
              <Glyph name="melody" size={14} />
              <span>Songs</span>
              <em>{counts.songs}</em>
            </h3>
            <div className="cur-cluster-tools">
              {songs.length > 0 ? (
                <button
                  type="button"
                  className="cur-mini-pill"
                  onClick={() => session.replace(session.ids.length === songs.length ? [] : [...session.ids, ...libraryIds.filter((id) => !session.has(id))])}
                >
                  {session.ids.length === songs.length ? "None" : "All"}
                </button>
              ) : null}
              <button type="button" className="cur-mini-pill" onClick={onOpenLibrary}>
                <Glyph name="library" size={12} />Library
              </button>
            </div>
          </div>

          {loading ? (
            <p className="cur-muted">Loading…</p>
          ) : (
            <div className="cur-tile-grid is-songs" role="list" aria-label="Songs">
              {songs.map((song) => {
                const active = session.has(song.tuneId);
                const pct = Math.round(songFill(song) * 100);
                return (
                  <article key={song.tuneId} role="listitem" className={`cur-tile is-song ${active ? "is-in" : "is-out"}`}>
                    <button
                      type="button"
                      className="cur-tile-hit"
                      aria-pressed={active}
                      onClick={() => session.toggle(song.tuneId)}
                      title={`${song.title} · click to ${active ? "remove from" : "add to"} curriculum`}
                    >
                      <span className="cur-tile-top">
                        <span className="cur-key-emblem">{song.key || "♪"}</span>
                        <span className={`cur-pin ${active ? "is-on" : ""}`} aria-hidden="true">
                          <Glyph name={active ? "check" : "plus"} size={11} />
                        </span>
                      </span>
                      <strong className="cur-tile-title">{song.title}</strong>
                      <small className="cur-tile-meta">
                        {[song.barCount ? `${song.barCount}b` : null, `${pct}%`].filter(Boolean).join(" · ")}
                      </small>
                      <span className="cur-tile-bar"><i style={{ width: `${Math.max(pct, pct > 0 ? 5 : 0)}%` }} /></span>
                    </button>
                    <div className="cur-tile-acts">
                      <button type="button" onClick={() => onStartPractice(song.tuneId, undefined, false, { mixIds: [] })} title="Solo practice" aria-label={`Solo ${song.title}`}>
                        <Glyph name="play" size={11} />
                      </button>
                      <button type="button" onClick={() => onOpenSong(song.tuneId)} title="Open score" aria-label={`Open ${song.title} score`}>
                        <Glyph name="reading" size={11} />
                      </button>
                    </div>
                  </article>
                );
              })}
              <button type="button" className="cur-tile is-add-tile" onClick={onOpenLibrary}>
                <Glyph name="plus" size={20} />
                <span>Library</span>
              </button>
            </div>
          )}
        </section>

        {/* Cluster 2: Recorded Exercises */}
        <section className="cur-cluster cur-cluster-custom" aria-labelledby="cur-custom-heading">
          <div className="cur-cluster-head">
            <h3 id="cur-custom-heading">
              <Glyph name="record" size={14} />
              <span>My exercises</span>
              <em>{counts.custom}</em>
            </h3>
            <button type="button" className="cur-mini-pill" onClick={openNewRecorder}>
              <Glyph name="plus" size={12} />Record
            </button>
          </div>

          <div className="cur-tile-grid is-custom" role="list" aria-label="Custom exercises">
            {customExercises.map((ex) => {
              const active = curriculum.customIds.includes(ex.id);
              const st = shared.cards[ex.id];
              const box = st?.box ?? 0;
              const bpm = st?.bestCleanBpm ?? st?.bpm ?? ex.bpm;
              const keyInfo = parseHubId(ex.hub);
              const confirming = confirmDeleteId === ex.id;
              const transposing = transposeOpenId === ex.id;
              const sameModeHubs = HUB_OPTIONS.filter((o) => o.minor === Boolean(keyInfo?.minor) && o.hub !== ex.hub);

              return (
                <article key={ex.id} role="listitem" className={`cur-tile is-custom ${active ? "is-in" : "is-out"} ${transposing ? "is-expanded" : ""}`}>
                  <button
                    type="button"
                    className="cur-tile-hit"
                    aria-pressed={active}
                    onClick={() => toggleCurriculumCustom(ex.id)}
                    title={`${ex.title} · click to ${active ? "remove" : "include"}`}
                  >
                    <span className="cur-tile-top">
                      <span className="cur-key-emblem is-cyan">
                        {keyInfo?.shortName ?? "C"}{ex.shape ? `·${ex.shape}` : ""}
                      </span>
                      <span className={`cur-pin ${active ? "is-on" : ""}`} aria-hidden="true">
                        <Glyph name={active ? "check" : "plus"} size={11} />
                      </span>
                    </span>
                    <strong className="cur-tile-title">{ex.title}</strong>
                    <span className="cur-tile-foot">
                      <small className="cur-tile-meta">♩{bpm}→{ex.goalBpm}</small>
                      <BoxDots box={box} />
                    </span>
                  </button>

                  <div className="cur-tile-acts">
                    <button type="button" onClick={() => practiceCustom(ex)} title="Play" aria-label={`Play ${ex.title}`}>
                      <Glyph name="play" size={11} />
                    </button>
                    <button type="button" onClick={() => openEditRecorder(ex)} title="Edit" aria-label={`Edit ${ex.title}`}>
                      <Glyph name="tools" size={11} />
                    </button>
                    <button
                      type="button"
                      className={transposing ? "is-on" : ""}
                      aria-expanded={transposing}
                      onClick={() => setTransposeOpenId(transposing ? null : ex.id)}
                      title="Copy to key"
                      aria-label={`Copy ${ex.title} to another key`}
                    >
                      <Glyph name="copy" size={11} />
                    </button>
                    {confirming ? (
                      <>
                        <button type="button" className="is-danger" onClick={() => handleDeleteExercise(ex.id)} aria-label="Confirm delete">✓</button>
                        <button type="button" onClick={() => setConfirmDeleteId(null)} aria-label="Cancel delete">✕</button>
                      </>
                    ) : (
                      <button type="button" className="is-danger" onClick={() => setConfirmDeleteId(ex.id)} title="Delete" aria-label={`Delete ${ex.title}`}>
                        <Glyph name="close" size={11} />
                      </button>
                    )}
                  </div>

                  {transposing ? (
                    <div className="cur-tile-tray" role="group" aria-label={`Copy ${ex.title} to another key`}>
                      {sameModeHubs.map((o) => (
                        <button key={o.hub} type="button" onClick={() => handleCopyToKey(ex, o.hub)}>
                          {o.short}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </article>
              );
            })}
            <button type="button" className="cur-tile is-add-tile" onClick={openNewRecorder}>
              <Glyph name="record" size={20} />
              <span>Record</span>
            </button>
          </div>
        </section>

        {/* Cluster 3: Scales */}
        <section className="cur-cluster cur-cluster-scales" aria-labelledby="cur-scales-heading">
          <div className="cur-cluster-head">
            <h3 id="cur-scales-heading">
              <Glyph name="scales" size={14} />
              <span>Scales</span>
              <em>{counts.scales}</em>
            </h3>
            <div className="cur-scale-bar" role="group" aria-label="Add scale drill">
              <select value={scaleHub} onChange={(e) => setScaleHub(e.target.value)} aria-label="Choose key for scale drills">
                {HUB_OPTIONS.map((o) => (
                  <option key={o.hub} value={o.hub}>{o.short}</option>
                ))}
              </select>
              {scaleChoices.map((choice) => {
                const active = curriculum.scaleIds.includes(choice.id);
                return (
                  <button
                    key={choice.id}
                    type="button"
                    className={`cur-mini-pill ${active ? "is-on" : ""}`}
                    aria-pressed={active}
                    onClick={() => (active ? toggleCurriculumScale(choice.id) : addCurriculumScale(choice.id))}
                  >
                    {choice.label}
                  </button>
                );
              })}
            </div>
          </div>

          {curriculum.scaleIds.length > 0 ? (
            <div className="cur-tile-grid is-scales" role="list" aria-label="Active scale drills">
              {curriculum.scaleIds.map((scaleId) => {
                const info = labelForScaleCardId(scaleId);
                const st = shared.cards[scaleId];
                const box = st?.box ?? 0;
                const bpm = st?.bestCleanBpm ?? st?.bpm ?? null;
                return (
                  <article key={scaleId} role="listitem" className="cur-tile is-scale is-in">
                    <button type="button" className="cur-tile-hit" onClick={() => practiceScale(scaleId)} title={`Play ${info.key} ${info.drill}`}>
                      <span className="cur-tile-top">
                        <span className="cur-key-emblem is-emerald">{info.key.split(" ")[0]}</span>
                        <BoxDots box={box} />
                      </span>
                      <strong className="cur-tile-title">{info.drill}</strong>
                      <small className="cur-tile-meta">{bpm ? `♩${bpm}` : info.key}</small>
                    </button>
                    <div className="cur-tile-acts">
                      <button type="button" onClick={() => practiceScale(scaleId)} title="Play" aria-label={`Play ${info.key} ${info.drill}`}>
                        <Glyph name="play" size={11} />
                      </button>
                      <button type="button" className="is-danger" onClick={() => toggleCurriculumScale(scaleId)} title="Remove" aria-label={`Remove ${info.key} ${info.drill}`}>
                        <Glyph name="close" size={11} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <p className="cur-muted">Pick a key &amp; tap a drill above.</p>
          )}
        </section>

        {/* Cluster 4: Foundations — compact color-coded icon live tiles */}
        <section className="cur-cluster cur-cluster-found" aria-labelledby="cur-foundations-heading">
          <div className="cur-cluster-head">
            <h3 id="cur-foundations-heading">
              <Glyph name="spark" size={14} />
              <span>Foundations</span>
              <em>{counts.foundations}</em>
            </h3>
            <div className="cur-found-legend" aria-hidden="true">
              {GROUP_ORDER.map((g) => (
                <span key={g} data-family={g}><i />{FOUNDATION_GROUPS[g].label}</span>
              ))}
            </div>
          </div>

          <div className="cur-tile-grid is-found">
            {GROUP_ORDER.flatMap((group) =>
              TECHNIQUE_TRACKS.filter((t) => t.group === group).map((track) => {
                const active = curriculum.foundationIds.includes(track.id);
                const st = shared.cards[track.id];
                const box = st?.box ?? 0;
                const bpm = st?.bestCleanBpm ?? st?.bpm ?? track.bpm;
                return (
                  <article key={track.id} className={`cur-tile is-found ${active ? "is-in" : "is-out"}`} data-family={track.group}>
                    <button
                      type="button"
                      className="cur-tile-hit"
                      aria-pressed={active}
                      onClick={() => toggleCurriculumFoundation(track.id)}
                      title={`${track.short} (${FOUNDATION_GROUPS[group].label}) · click to ${active ? "remove" : "add"}`}
                    >
                      <span className="cur-tile-top">
                        <span className="cur-found-glyph"><Glyph name={GROUP_GLYPH[group]} size={15} /></span>
                        <span className={`cur-pin ${active ? "is-on" : ""}`} aria-hidden="true">
                          <Glyph name={active ? "check" : "plus"} size={11} />
                        </span>
                      </span>
                      <strong className="cur-tile-title">{track.short}</strong>
                      <span className="cur-tile-foot">
                        <small className="cur-tile-meta">♩{bpm}</small>
                        <BoxDots box={box} />
                      </span>
                    </button>
                    <div className="cur-tile-acts">
                      <button type="button" onClick={() => practiceFoundation(track.id, track.hub)} title="Play now" aria-label={`Play ${track.short}`}>
                        <Glyph name="play" size={11} />
                      </button>
                    </div>
                  </article>
                );
              }),
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
