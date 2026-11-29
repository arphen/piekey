import { useMemo, useRef, useState } from "react";
import type { CatalogSong } from "../tunes/catalog";
import {
  clearWishlist,
  importParsedPlaylists,
  matchWishlistTrack,
  readSpotifyExportFile,
  songsterrSearchUrl,
  spotifyTrackUrl,
  suggestPlaylistSelected,
  toggleWishlistSkipped,
  useRepertoire,
  type ParsedPlaylist,
  type PlaylistSuggestion,
} from "../tunes/repertoire";
import { Glyph } from "./Glyph";

type WishlistFilter = "all" | "to-load" | "loaded" | "skipped";

const WISHLIST_FILTERS: { id: WishlistFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "to-load", label: "To load" },
  { id: "loaded", label: "Loaded" },
  { id: "skipped", label: "Skipped" },
];

export function SpotifyRepertoirePanel({
  catalog,
  busy = false,
  onOpenSong,
}: {
  catalog: readonly CatalogSong[];
  busy?: boolean;
  onOpenSong(tuneId: string): void;
}) {
  const repertoire = useRepertoire();
  const fileRef = useRef<HTMLInputElement>(null);

  const [pending, setPending] = useState<{ playlist: ParsedPlaylist; suggestion: PlaylistSuggestion }[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<Record<number, boolean>>({});
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [filter, setFilter] = useState<WishlistFilter>("all");
  const [playlistFilter, setPlaylistFilter] = useState<string>("");
  const [query, setQuery] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  // Build O(library) lookup: wishlist track.id -> loaded CatalogSong.id
  const matchedSongByTrackId = useMemo(() => {
    const map = new Map<string, string>();
    if (!repertoire.wishlist.length || !catalog.length) return map;

    const bySpotifyOrId = new Map<string, string>();
    for (const t of repertoire.wishlist) {
      bySpotifyOrId.set(t.id, t.id);
      if (t.spotifyId) bySpotifyOrId.set(t.spotifyId, t.id);
    }

    for (const song of catalog) {
      const explicitLink = Object.prototype.hasOwnProperty.call(repertoire.tuneLinks, song.id)
        ? repertoire.tuneLinks[song.id]
        : undefined;
      if (explicitLink) {
        const linkedTrackId = bySpotifyOrId.get(explicitLink);
        if (linkedTrackId && !map.has(linkedTrackId)) {
          map.set(linkedTrackId, song.id);
          continue;
        }
      }
      const match = matchWishlistTrack(song.title, song.artist, repertoire.wishlist);
      if (match && !map.has(match.id)) {
        map.set(match.id, song.id);
      }
    }
    return map;
  }, [catalog, repertoire.wishlist, repertoire.tuneLinks]);

  const counts = useMemo(() => {
    let loaded = 0;
    let toLoad = 0;
    let skipped = 0;
    for (const track of repertoire.wishlist) {
      if (matchedSongByTrackId.has(track.id)) loaded++;
      else if (track.skipped) skipped++;
      else toLoad++;
    }
    return {
      all: repertoire.wishlist.length,
      "to-load": toLoad,
      loaded,
      skipped,
    };
  }, [repertoire.wishlist, matchedSongByTrackId]);

  const playlistNames = useMemo(() => {
    const set = new Set<string>();
    for (const track of repertoire.wishlist) {
      for (const pl of track.playlists) set.add(pl);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [repertoire.wishlist]);

  const effectivePlaylist = playlistFilter && playlistNames.includes(playlistFilter) ? playlistFilter : "";

  const visibleTracks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return repertoire.wishlist.filter((track) => {
      const isLoaded = matchedSongByTrackId.has(track.id);
      if (filter === "loaded" && !isLoaded) return false;
      if (filter === "skipped" && !track.skipped) return false;
      if (filter === "to-load" && (isLoaded || track.skipped)) return false;
      if (effectivePlaylist && !track.playlists.includes(effectivePlaylist)) return false;
      if (!q) return true;
      return (
        track.title.toLowerCase().includes(q)
        || track.artist.toLowerCase().includes(q)
        || (track.key ? track.key.toLowerCase().includes(q) : false)
        || track.playlists.some((pl) => pl.toLowerCase().includes(q))
      );
    });
  }, [repertoire.wishlist, matchedSongByTrackId, filter, effectivePlaylist, query]);

  const handleFiles = async (files: FileList | File[]) => {
    const list = [...files];
    if (!list.length) return;
    setError(null);
    setNotice(null);
    setReading(true);
    try {
      const parsed: ParsedPlaylist[] = [];
      for (const file of list) {
        const playlists = await readSpotifyExportFile(file);
        parsed.push(...playlists);
      }
      if (!parsed.length) {
        setError("No tracks were found in that Exportify file.");
        return;
      }
      const previewItems = parsed.map((playlist) => ({
        playlist,
        suggestion: suggestPlaylistSelected(playlist),
      }));
      const defaults: Record<number, boolean> = {};
      previewItems.forEach((item, idx) => {
        defaults[idx] = item.suggestion.selected;
      });
      setPending(previewItems);
      setSelectedIdx(defaults);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not read Exportify file.");
    } finally {
      setReading(false);
    }
  };

  const selectedPlaylists = useMemo(
    () => pending.filter((_, idx) => Boolean(selectedIdx[idx])).map((item) => item.playlist),
    [pending, selectedIdx],
  );
  const selectedTrackCount = useMemo(
    () => selectedPlaylists.reduce((sum, pl) => sum + pl.tracks.length, 0),
    [selectedPlaylists],
  );

  const commitImport = () => {
    if (!selectedPlaylists.length) return;
    const result = importParsedPlaylists(selectedPlaylists);
    setPending([]);
    setSelectedIdx({});
    setNotice(
      `Imported ${result.added} new track${result.added === 1 ? "" : "s"}`
        + (result.updated > 0 ? `, updated ${result.updated}` : "")
        + ` (${result.total} in wishlist).`,
    );
  };

  const selectAllPending = () => {
    const next: Record<number, boolean> = {};
    pending.forEach((_, idx) => { next[idx] = true; });
    setSelectedIdx(next);
  };

  const selectRecommendedPending = () => {
    const next: Record<number, boolean> = {};
    pending.forEach((item, idx) => { next[idx] = item.suggestion.selected; });
    setSelectedIdx(next);
  };

  return (
    <section
      className={`lib-spotify-panel ${dragging ? "is-dragging" : ""}`}
      aria-label="Spotify repertoire wishlist"
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        event.stopPropagation();
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        if (!reading && !busy && event.dataTransfer.files.length) {
          void handleFiles(event.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileRef}
        hidden
        type="file"
        accept=".csv,.zip"
        multiple
        onChange={(event) => {
          if (event.target.files?.length) void handleFiles(event.target.files);
          event.target.value = "";
        }}
      />

      {error ? <p className="tunes-error" role="alert">{error}</p> : null}
      {notice ? <p className="tunes-note" role="status">{notice}</p> : null}

      {/* Playlist import preview */}
      {pending.length > 0 ? (
        <div className="lib-import-preview" role="region" aria-label="Playlist import preview">
          <div className="lib-import-preview-head">
            <div>
              <h3>Playlist import preview</h3>
              <p className="lib-import-sub">
                {pending.length} playlist{pending.length === 1 ? "" : "s"} parsed locally. Uncheck genres you don&apos;t want on guitar.
              </p>
            </div>
            <div className="lib-import-preview-picks">
              <button type="button" className="lib-filter-pill" onClick={selectAllPending}>
                Select all
              </button>
              <button type="button" className="lib-filter-pill" onClick={selectRecommendedPending}>
                Recommended
              </button>
            </div>
          </div>

          <div className="lib-import-playlists" role="list" aria-label="Parsed playlists">
            {pending.map(({ playlist, suggestion }, idx) => {
              const checked = Boolean(selectedIdx[idx]);
              return (
                <label
                  key={`${playlist.rawName}-${idx}`}
                  role="listitem"
                  className={`lib-import-pl ${checked ? "is-checked" : ""}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) =>
                      setSelectedIdx((prev) => ({ ...prev, [idx]: event.target.checked }))
                    }
                  />
                  <span className="lib-import-pl-name">{playlist.name}</span>
                  <span className="lib-import-pl-count">{playlist.tracks.length} tracks</span>
                  <span className={`lib-import-pl-reason ${suggestion.selected ? "is-good" : "is-skip"}`}>
                    {suggestion.reason}
                  </span>
                </label>
              );
            })}
          </div>

          <div className="lib-import-preview-actions">
            <button
              type="button"
              className="lib-btn is-primary"
              disabled={selectedTrackCount === 0 || busy}
              onClick={commitImport}
            >
              <Glyph name="check" size={16} />
              <span>Import selected ({selectedTrackCount} track{selectedTrackCount === 1 ? "" : "s"})</span>
            </button>
            <button
              type="button"
              className="lib-btn"
              onClick={() => { setPending([]); setSelectedIdx({}); }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {/* Empty state dropzone */}
      {repertoire.wishlist.length === 0 && pending.length === 0 ? (
        <div className="lib-dropzone">
          <Glyph name="melody" size={28} />
          <h3>Import your Spotify repertoire</h3>
          <p>
            Drop an Exportify <code>.csv</code> or <code>.zip</code> export here to track songs you want to learn,
            see what&apos;s already in your songbook, and find Guitar Pro tabs on Songsterr. Everything stays local.
          </p>
          <button
            type="button"
            className="lib-btn is-primary"
            disabled={reading || busy}
            onClick={() => fileRef.current?.click()}
          >
            <Glyph name="plus" size={17} />
            <span>{reading ? "Reading export…" : "Choose .csv or .zip"}</span>
          </button>
        </div>
      ) : null}

      {/* Wishlist browser */}
      {repertoire.wishlist.length > 0 ? (
        <div className="lib-wishlist">
          <div className="lib-wishlist-summary">
            <div className="lib-wishlist-stats">
              <strong>{counts.loaded} of {repertoire.wishlist.length} loaded</strong>
              <span>· {counts["to-load"]} to load{counts.skipped > 0 ? ` · ${counts.skipped} skipped` : ""}</span>
            </div>
            <div className="lib-wishlist-head-actions">
              <button
                type="button"
                className="lib-btn"
                disabled={reading || busy}
                onClick={() => fileRef.current?.click()}
              >
                <Glyph name="plus" size={15} />
                <span>Import more (.csv/.zip)</span>
              </button>
              {confirmClear ? (
                <div className="lib-wishlist-confirm" role="group" aria-label="Confirm clear wishlist">
                  <button
                    type="button"
                    className="lib-btn is-danger"
                    onClick={() => {
                      clearWishlist();
                      setConfirmClear(false);
                      setNotice("Wishlist cleared.");
                    }}
                  >
                    Confirm clear
                  </button>
                  <button type="button" className="lib-btn" onClick={() => setConfirmClear(false)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="lib-remove-link"
                  onClick={() => setConfirmClear(true)}
                >
                  Clear wishlist
                </button>
              )}
            </div>
          </div>

          <div className="lib-toolbar">
            <div className="lib-search-wrap">
              <Glyph name="search" size={16} />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search wishlist by title, artist, key, or playlist…"
                aria-label="Search wishlist"
              />
              {query ? (
                <button
                  type="button"
                  className="lib-search-clear"
                  onClick={() => setQuery("")}
                  aria-label="Clear wishlist search"
                >
                  <Glyph name="close" size={14} />
                </button>
              ) : null}
            </div>

            <div className="lib-filters" role="group" aria-label="Filter wishlist">
              {WISHLIST_FILTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`lib-filter-pill ${filter === item.id ? "is-on" : ""}`}
                  aria-pressed={filter === item.id}
                  onClick={() => setFilter(item.id)}
                >
                  <span>{item.label}</span>
                  <small>{counts[item.id]}</small>
                </button>
              ))}
            </div>
          </div>

          {playlistNames.length > 0 ? (
            <div className="lib-vibes" role="group" aria-label="Filter by playlist">
              <button
                type="button"
                className={`lib-vibe-pill ${!effectivePlaylist ? "is-on" : ""}`}
                aria-pressed={!effectivePlaylist}
                onClick={() => setPlaylistFilter("")}
              >
                All playlists
              </button>
              {playlistNames.map((pl) => (
                <button
                  key={pl}
                  type="button"
                  className={`lib-vibe-pill ${effectivePlaylist === pl ? "is-on" : ""}`}
                  aria-pressed={effectivePlaylist === pl}
                  onClick={() => setPlaylistFilter(effectivePlaylist === pl ? "" : pl)}
                >
                  {pl}
                </button>
              ))}
            </div>
          ) : null}

          {visibleTracks.length === 0 ? (
            <div className="lib-empty-panel is-compact">
              <p>No wishlist tracks match the current filter.</p>
              <button
                type="button"
                className="lib-btn"
                onClick={() => { setQuery(""); setFilter("all"); setPlaylistFilter(""); }}
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="lib-list" role="list" aria-label="Wishlist tracks">
              {visibleTracks.map((track) => {
                const matchedTuneId = matchedSongByTrackId.get(track.id);
                return (
                  <article
                    key={track.id}
                    role="listitem"
                    className={`lib-row lib-wish-row ${matchedTuneId ? "is-loaded" : ""} ${track.skipped ? "is-skipped" : ""}`}
                  >
                    <div className="lib-wish-main">
                      <span className="lib-row-key" title={track.key ? `Key of ${track.key}` : "Key unknown"}>
                        {track.key ?? "—"}
                      </span>
                      <span className="lib-row-copy">
                        <strong className="lib-row-title">{track.title}</strong>
                        <span className="lib-row-sub">
                          {track.artist ? <span className="lib-row-artist">{track.artist}</span> : null}
                          {track.bpm ? <span>♩ {track.bpm}</span> : null}
                          {track.playlists.map((pl) => (
                            <span key={pl} className="lib-tag is-vibe">{pl}</span>
                          ))}
                        </span>
                      </span>
                    </div>

                    <div className="lib-row-quick lib-wish-actions">
                      {matchedTuneId ? (
                        <>
                          <span className="lib-wish-loaded">Loaded ✓</span>
                          <button
                            type="button"
                            className="lib-quick-btn is-jam"
                            onClick={() => onOpenSong(matchedTuneId)}
                          >
                            Open
                          </button>
                          {track.spotifyId ? (
                            <a
                              className="lib-quick-btn is-spotify"
                              href={spotifyTrackUrl(track.spotifyId)}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Spotify ↗
                            </a>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <a
                            className="lib-quick-btn is-songsterr"
                            href={songsterrSearchUrl(track.title, track.artist)}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Songsterr ↗
                          </a>
                          {track.spotifyId ? (
                            <a
                              className="lib-quick-btn is-spotify"
                              href={spotifyTrackUrl(track.spotifyId)}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Spotify ↗
                            </a>
                          ) : null}
                          <button
                            type="button"
                            className="lib-quick-btn"
                            onClick={() => toggleWishlistSkipped(track.id)}
                          >
                            {track.skipped ? "Restore" : "Skip"}
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
