import { useEffect, useMemo, useRef, useState } from "react";
import { useSongSummaries } from "../overview/useSongSummaries";
import {
  buildCatalog,
  filterCatalog,
  type CatalogFilter,
  type CatalogSong,
  type LibrarySort,
} from "../tunes/catalog";
import type { LibraryIssue, TuneEntry } from "../tunes/library";
import {
  allCollectionTags,
  matchWishlistTrack,
  spotifyTrackUrl,
  tagsForTune,
  toggleTuneTag,
  useRepertoire,
} from "../tunes/repertoire";
import type { SessionSetApi } from "../song/sessionSet";
import { relativeDay } from "../overview/visual";
import { today } from "../song/leitner";
import { ChordSymbol } from "./ChordSymbol";
import { Glyph } from "./Glyph";
import { SpotifyRepertoirePanel } from "./SpotifyRepertoirePanel";

// User-journey-first Library: fast search by title/artist/key/chords, scannable list view,
// 1-click chords & lyrics for jamming with friends, and an interactive song inspector.

const FILTER_LABELS: { id: CatalogFilter; label: string }[] = [
  { id: "all", label: "All songs" },
  { id: "session", label: "Next session" },
  { id: "chords", label: "With chords" },
  { id: "lyrics", label: "With lyrics" },
  { id: "standard", label: "Standard tuning" },
];

type LibraryMode = "songbook" | "wishlist";

export function LibraryGrid({
  library,
  issues,
  session,
  busy,
  onOpen,
  onCampfire,
  onPlay,
  onRemove,
  onImport,
  onRepair,
}: {
  library: TuneEntry[];
  issues: readonly LibraryIssue[];
  session: SessionSetApi;
  busy: boolean;
  onOpen(id: string): void;
  onCampfire?(id: string): void;
  onPlay?(id: string): void;
  onRemove(id: string): void;
  onImport(): void;
  onRepair(id: string): void;
}) {
  const { songs } = useSongSummaries(library.length);
  const repertoire = useRepertoire();
  const [mode, setMode] = useState<LibraryMode>("songbook");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CatalogFilter>("all");
  const [activeTag, setActiveTag] = useState("");
  const [sort, setSort] = useState<LibrarySort>("recent");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [tagDraft, setTagDraft] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const day = today();

  // Quick `/` shortcut focuses repertoire search (just like real songbook/music apps)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const catalog = useMemo(
    () =>
      buildCatalog(
        library,
        songs,
        (id) => session.has(id),
        (id, title, artist) => tagsForTune(id, title, artist, repertoire),
      ),
    [library, songs, session, repertoire],
  );

  const collectionTags = useMemo(
    () => allCollectionTags(repertoire, catalog),
    [repertoire, catalog],
  );

  const counts = useMemo(
    () => ({
      all: catalog.length,
      session: catalog.filter((s) => s.inSession).length,
      chords: catalog.filter((s) => s.hasChords).length,
      lyrics: catalog.filter((s) => s.hasLyrics).length,
      standard: catalog.filter((s) => s.isStandardTuning).length,
    }),
    [catalog],
  );

  const effectiveFilter: CatalogFilter =
    filter === "standard" && counts.standard >= counts.all ? "all" : filter;
  const effectiveTag = activeTag && collectionTags.includes(activeTag) ? activeTag : "";

  const visible = useMemo(
    () => filterCatalog(catalog, query, effectiveFilter, sort, effectiveTag || undefined),
    [catalog, query, effectiveFilter, sort, effectiveTag],
  );

  const activeWishlistCount = useMemo(
    () => repertoire.wishlist.filter((t) => !t.skipped).length,
    [repertoire.wishlist],
  );

  // Keep inspector focused on a visible song if one was picked, else default to first visible on wide screens
  const activeSong: CatalogSong | null = useMemo(() => {
    if (!visible.length) return null;
    return visible.find((item) => item.id === selectedId) ?? visible[0];
  }, [visible, selectedId]);

  const activeExplicitTags = useMemo(() => {
    if (!activeSong) return [];
    return Object.prototype.hasOwnProperty.call(repertoire.tuneTags, activeSong.id)
      ? repertoire.tuneTags[activeSong.id]
      : [];
  }, [activeSong, repertoire.tuneTags]);

  const activeSpotifyId = useMemo(() => {
    if (!activeSong) return undefined;
    const explicit = Object.prototype.hasOwnProperty.call(repertoire.tuneLinks, activeSong.id)
      ? repertoire.tuneLinks[activeSong.id]
      : undefined;
    return explicit ?? matchWishlistTrack(activeSong.title, activeSong.artist, repertoire.wishlist)?.spotifyId;
  }, [activeSong, repertoire.tuneLinks, repertoire.wishlist]);

  const submitCustomTag = (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeSong) return;
    const clean = tagDraft.trim();
    if (!clean) return;
    if (!activeExplicitTags.includes(clean)) {
      toggleTuneTag(activeSong.id, clean);
    }
    setTagDraft("");
  };

  return (
    <section className="lib-workspace" aria-label="Song library">
      {/* Mode switch between Songbook and Spotify Wishlist */}
      <div className="lib-mode-bar">
        <div className="lib-mode-switch" role="group" aria-label="Library view">
          <button
            type="button"
            className={`lib-mode-btn ${mode === "songbook" ? "is-on" : ""}`}
            aria-pressed={mode === "songbook"}
            onClick={() => setMode("songbook")}
          >
            <span>Songbook</span>
            <small>{library.length}</small>
          </button>
          <button
            type="button"
            className={`lib-mode-btn ${mode === "wishlist" ? "is-on" : ""}`}
            aria-pressed={mode === "wishlist"}
            onClick={() => setMode("wishlist")}
          >
            <span>Spotify Wishlist</span>
            <small>{activeWishlistCount}</small>
          </button>
        </div>

        {repertoire.wishlist.length === 0 && mode === "songbook" ? (
          <button
            type="button"
            className="lib-filter-pill lib-import-spotify-btn"
            onClick={() => setMode("wishlist")}
          >
            <Glyph name="plus" size={14} />
            <span>Import Spotify</span>
          </button>
        ) : null}
      </div>

      {mode === "wishlist" ? (
        <SpotifyRepertoirePanel
          catalog={catalog}
          busy={busy}
          onOpenSong={onOpen}
        />
      ) : (
        <>
          {/* Search, filter & sort command strip */}
          <div className="lib-toolbar">
            <div className="lib-search-wrap">
              <Glyph name="search" size={16} />
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by song, artist, key, or chord…"
                aria-label="Search library"
              />
              {query ? (
                <button
                  type="button"
                  className="lib-search-clear"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                >
                  <Glyph name="close" size={14} />
                </button>
              ) : (
                <kbd className="lib-kbd" aria-hidden="true">/</kbd>
              )}
            </div>

            <div className="lib-filters" role="group" aria-label="Filter songs">
              {FILTER_LABELS.map((item) => {
                const count = counts[item.id];
                if (item.id === "standard") {
                  if (counts.standard >= counts.all) return null;
                } else if (item.id !== "all" && count === 0) {
                  return null;
                }
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`lib-filter-pill ${effectiveFilter === item.id ? "is-on" : ""}`}
                    aria-pressed={effectiveFilter === item.id}
                    onClick={() => setFilter(item.id)}
                  >
                    <span>{item.label}</span>
                    <small>{count}</small>
                  </button>
                );
              })}
            </div>

            <label className="lib-sort">
              <span>Sort</span>
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value as LibrarySort)}
                aria-label="Sort songs"
              >
                <option value="recent">Recent &amp; session</option>
                <option value="title">Title A–Z</option>
                <option value="artist">Artist A–Z</option>
                <option value="progress">Mastery</option>
              </select>
            </label>
          </div>

          {/* Collection / Vibe tag strip */}
          {collectionTags.length > 0 ? (
            <div className="lib-vibes" role="group" aria-label="Collection tags">
              <button
                type="button"
                className={`lib-vibe-pill ${!effectiveTag ? "is-on" : ""}`}
                aria-pressed={!effectiveTag}
                onClick={() => setActiveTag("")}
              >
                All vibes
              </button>
              {collectionTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`lib-vibe-pill ${effectiveTag === tag ? "is-on" : ""}`}
                  aria-pressed={effectiveTag === tag}
                  onClick={() => setActiveTag(effectiveTag === tag ? "" : tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          ) : null}

          {/* Main split layout: rapid scannable list + interactive song dock */}
          <div className="lib-split">
            <div className="lib-list-col">
              {!library.length && !issues.length ? (
                <div className="lib-empty-panel">
                  <Glyph name="melody" size={28} />
                  <h3>Your songbook is empty</h3>
                  <p>Drop guitar song files anywhere on this page or add your first piece to start building your repertoire.</p>
                  <button type="button" className="lib-btn is-primary" onClick={onImport} disabled={busy}>
                    <Glyph name="plus" size={18} />Add songs
                  </button>
                </div>
              ) : !visible.length ? (
                <div className="lib-empty-panel is-compact">
                  <p>
                    No songs match{" "}
                    <strong>
                      {query || effectiveTag || FILTER_LABELS.find((f) => f.id === effectiveFilter)?.label}
                    </strong>
                    .
                  </p>
                  <button
                    type="button"
                    className="lib-btn"
                    onClick={() => {
                      setQuery("");
                      setFilter("all");
                      setActiveTag("");
                    }}
                  >
                    Reset filters
                  </button>
                </div>
              ) : (
                <div className="lib-list" role="list" aria-label="Songs">
                  {visible.map((song) => {
                    const isSelected = activeSong?.id === song.id;
                    const pct = Math.round(song.fill * 100);
                    return (
                      <article
                        key={song.id}
                        role="listitem"
                        className={`lib-row ${isSelected ? "is-selected" : ""} ${song.inSession ? "is-session" : ""}`}
                      >
                        <button
                          type="button"
                          className="lib-row-main"
                          onClick={() => {
                            setSelectedId(song.id);
                            setConfirming(null);
                            setTagDraft("");
                          }}
                          onDoubleClick={() => onOpen(song.id)}
                          aria-current={isSelected ? "true" : undefined}
                          aria-label={`Select ${song.title}`}
                        >
                          <span className="lib-row-key" title={`Key of ${song.keyDisplay}`}>
                            {song.keyDisplay}
                          </span>
                          <span className="lib-row-copy">
                            <strong className="lib-row-title">{song.title}</strong>
                            <span className="lib-row-sub">
                              {song.artist ? <span className="lib-row-artist">{song.artist}</span> : null}
                              {song.tempo ? <span>♩ {song.tempo}</span> : null}
                              {!song.isStandardTuning && song.tuning ? (
                                <span className="lib-tag is-tuning">{song.tuning}</span>
                              ) : null}
                              {song.capo > 0 ? (
                                <span className="lib-tag is-capo">Capo {song.capo}</span>
                              ) : null}
                              {song.thin ? (
                                <span className="lib-tag is-thin" title="This part has few notes; open the score to choose another part or keep it">Few notes</span>
                              ) : null}
                              {song.hasChords ? <span className="lib-tag is-chords">Chords</span> : null}
                              {song.hasLyrics ? <span className="lib-tag is-lyrics">Lyrics</span> : null}
                              {song.tags.slice(0, 2).map((tag) => (
                                <span key={tag} className="lib-tag is-vibe">{tag}</span>
                              ))}
                            </span>
                          </span>
                          <span className="lib-row-meter" title={`${pct}% of exercises climbed`}>
                            <small>{pct}%</small>
                            <span className="lib-meter">
                              <i style={{ width: `${Math.max(pct, pct > 0 ? 6 : 0)}%` }} />
                            </span>
                          </span>
                        </button>

                        <div className="lib-row-quick">
                          {onCampfire ? (
                            <button
                              type="button"
                              className="lib-quick-btn is-jam"
                              onClick={() => onCampfire(song.id)}
                              disabled={busy}
                              title="Chords & lyrics (jam sheet)"
                              aria-label={`Chords and lyrics for ${song.title}`}
                            >
                              <Glyph name="chords" size={16} />
                              <span>Chords</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className={`lib-quick-btn is-toggle ${song.inSession ? "is-on" : ""}`}
                            aria-pressed={song.inSession}
                            onClick={() => session.toggle(song.id)}
                            title={song.inSession ? "In next practice session" : "Add to next practice session"}
                            aria-label={
                              song.inSession
                                ? `Remove ${song.title} from next session`
                                : `Add ${song.title} to next session`
                            }
                          >
                            <Glyph name={song.inSession ? "check" : "plus"} size={15} />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {issues.length ? (
                <div className="lib-issues-list" aria-label="Songs needing repair">
                  {issues.map((issue) => (
                    <article key={issue.id} className="lib-row is-broken">
                      <div className="lib-row-main">
                        <span className="lib-row-key is-warn">!</span>
                        <span className="lib-row-copy">
                          <strong className="lib-row-title">{issue.name}</strong>
                          <span className="lib-row-sub">{issue.message}</span>
                        </span>
                      </div>
                      <div className="lib-row-quick">
                        <button
                          type="button"
                          className="lib-quick-btn"
                          onClick={() => onRepair(issue.id)}
                          disabled={busy}
                        >
                          Re-import
                        </button>
                        <button
                          type="button"
                          className="lib-quick-btn"
                          onClick={() => onRemove(issue.id)}
                          disabled={busy}
                          aria-label={`Remove damaged ${issue.name}`}
                        >
                          <Glyph name="close" size={15} />
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Interactive song inspector: immediate actions & chord glimpse when a song is clicked */}
            {activeSong ? (
              <aside className="lib-inspector" aria-label={`Selected song: ${activeSong.title}`}>
                <div className="lib-insp-head">
                  <div className="lib-insp-badges">
                    <span className="lib-card-key">{activeSong.keyDisplay}</span>
                    {activeSong.tempo ? <span className="lib-insp-pill">♩ {activeSong.tempo} bpm</span> : null}
                    {activeSong.tuning && !activeSong.isStandardTuning ? (
                      <span className="lib-insp-pill is-tuning">{activeSong.tuning}</span>
                    ) : null}
                    {activeSong.capo > 0 ? (
                      <span className="lib-insp-pill is-capo">Capo {activeSong.capo}</span>
                    ) : null}
                    {activeSong.partCount > 1 ? (
                      <span className="lib-insp-pill">{activeSong.partCount} parts</span>
                    ) : null}
                  </div>
                  <h3>{activeSong.title}</h3>
                  {activeSong.artist ? <p className="lib-insp-artist">{activeSong.artist}</p> : null}
                </div>

                {/* Instant mastery & recency pulse */}
                <div className="lib-insp-pulse">
                  <div>
                    <span>Mastery</span>
                    <strong>{Math.round(activeSong.fill * 100)}%</strong>
                  </div>
                  <div>
                    <span>Last played</span>
                    <strong>{activeSong.lastPlayed ? relativeDay(activeSong.lastPlayed, day) : "Not yet"}</strong>
                  </div>
                  <div>
                    <span>Session</span>
                    <strong>{activeSong.inSession ? "Queued" : "Not queued"}</strong>
                  </div>
                </div>
                <span className="lib-meter is-wide" aria-hidden="true">
                  <i style={{ width: `${Math.max(activeSong.fill * 100, activeSong.fill > 0 ? 5 : 0)}%` }} />
                </span>

                {/* Instant chord preview for jamming with friends */}
                {activeSong.chordPalette.length ? (
                  <div className="lib-insp-chords">
                    <p className="lib-insp-label">Chords in this song</p>
                    <div className="lib-chord-chips">
                      {activeSong.chordPalette.map((sym) => (
                        <span key={sym} className="lib-chord-chip">
                          <ChordSymbol symbol={sym} />
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Song sections */}
                {activeSong.sections.length ? (
                  <div className="lib-insp-sections">
                    <p className="lib-insp-label">Sections</p>
                    <div className="lib-section-chips">
                      {activeSong.sections.map((section) => (
                        <button
                          key={section}
                          type="button"
                          className="lib-section-chip"
                          onClick={() => onOpen(activeSong.id)}
                        >
                          {section}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Tags / Collections */}
                <div className="lib-insp-tags">
                  <p className="lib-insp-label">Tags / Collections</p>
                  {activeSong.tags.length ? (
                    <div className="lib-tag-chips">
                      {activeSong.tags.map((tag) => {
                        const isExplicit = activeExplicitTags.includes(tag);
                        return isExplicit ? (
                          <button
                            key={tag}
                            type="button"
                            className="lib-tag-chip is-removable"
                            aria-label={`Remove tag ${tag}`}
                            onClick={() => toggleTuneTag(activeSong.id, tag)}
                          >
                            <span>{tag}</span>
                            <span aria-hidden="true">×</span>
                          </button>
                        ) : (
                          <span key={tag} className="lib-tag-chip" title="From Spotify playlist">
                            {tag}
                          </span>
                        );
                      })}
                    </div>
                  ) : null}
                  <form className="lib-tag-form" onSubmit={submitCustomTag}>
                    <input
                      type="text"
                      value={tagDraft}
                      onChange={(event) => setTagDraft(event.target.value)}
                      placeholder="Add tag (e.g. Campfire)…"
                      aria-label="Add collection tag"
                    />
                    <button type="submit" className="lib-quick-btn" disabled={!tagDraft.trim()}>
                      + Tag
                    </button>
                  </form>
                </div>

                {/* Primary user-journey actions */}
                <div className="lib-insp-actions">
                  {onCampfire ? (
                    <button
                      type="button"
                      className="lib-btn is-jam-primary"
                      onClick={() => onCampfire(activeSong.id)}
                      disabled={busy}
                    >
                      <Glyph name="chords" size={18} />
                      <span>Chords &amp; lyrics</span>
                    </button>
                  ) : null}
                  {onPlay ? (
                    <button
                      type="button"
                      className="lib-btn is-primary"
                      onClick={() => onPlay(activeSong.id)}
                      disabled={busy}
                    >
                      <Glyph name="play" size={16} />
                      <span>Practice</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="lib-btn"
                    onClick={() => onOpen(activeSong.id)}
                    disabled={busy}
                  >
                    <Glyph name="reading" size={17} />
                    <span>Full score &amp; listen</span>
                  </button>
                  <button
                    type="button"
                    className="lib-btn"
                    aria-pressed={activeSong.inSession}
                    onClick={() => session.toggle(activeSong.id)}
                  >
                    <Glyph name={activeSong.inSession ? "check" : "plus"} size={17} />
                    <span>{activeSong.inSession ? "In next session" : "Add to next session"}</span>
                  </button>
                  {activeSpotifyId ? (
                    <a
                      className="lib-btn is-spotify"
                      href={spotifyTrackUrl(activeSpotifyId)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>Listen on Spotify ↗</span>
                    </a>
                  ) : null}
                </div>

                {/* Remove from collection with safe inline confirmation */}
                <div className="lib-insp-foot">
                  {confirming === activeSong.id ? (
                    <div className="lib-insp-confirm" role="group" aria-label={`Remove ${activeSong.title}?`}>
                      <p>Remove from your collection? Your practice history is kept.</p>
                      <div>
                        <button
                          type="button"
                          className="lib-btn is-danger"
                          onClick={() => {
                            setConfirming(null);
                            onRemove(activeSong.id);
                          }}
                          disabled={busy}
                        >
                          Remove
                        </button>
                        <button type="button" className="lib-btn" onClick={() => setConfirming(null)}>
                          Keep
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="lib-remove-link"
                      onClick={() => setConfirming(activeSong.id)}
                      disabled={busy}
                    >
                      <Glyph name="close" size={14} />
                      <span>Remove from library</span>
                    </button>
                  )}
                </div>
              </aside>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
