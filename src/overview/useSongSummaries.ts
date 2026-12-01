import { useEffect, useState } from "react";
import { buildDeck, type Deck } from "../song/deck";
import { loadStore } from "../song/leitner";
import { getLibraryIssues, loadCurrentTuneId, loadLibraryAsync, parseTuneEntry, type LibraryIssue } from "../tunes/library";
import type { LeadSheet } from "../tunes/musicxml";
import { buildTimeline } from "../tunes/order";
import { summarizeSong, type SongSummary } from "./summary";
import { loadActiveGoal } from "../song/goals";
import { useGoals } from "../song/useGoals";

// Building a deck is the expensive part of reading a song. Keep the parsed sheet and deck for the
// life of the tab; only the box/store is re-read, so a practice session shows up on return.
interface CachedDeck {
  stamp: string;
  sheet: LeadSheet;
  deck: Deck;
}

const cache = new Map<string, CachedDeck>();

/** Reuse the exact interpreted score/deck that produced a rendered summary. */
export function cachedSong(tuneId: string): Readonly<Pick<CachedDeck, "sheet" | "deck">> | undefined {
  return cache.get(tuneId);
}

function stampOf(id: string, name: string, xml: string): string {
  let hash = 0;
  const len = xml.length;
  if (len <= 8192) {
    for (let i = 0; i < len; i += 1) hash = (hash * 31 + xml.charCodeAt(i)) | 0;
  } else {
    for (let i = 0; i < 1024; i += 1) hash = (hash * 31 + xml.charCodeAt(i)) | 0;
    const stride = Math.max(1, Math.floor((len - 2048) / 2048));
    for (let i = 1024; i < len - 1024; i += stride) hash = (hash * 31 + xml.charCodeAt(i)) | 0;
    for (let i = len - 1024; i < len; i += 1) hash = (hash * 31 + xml.charCodeAt(i)) | 0;
  }
  return `${id}:${name}:${len}:${hash}`;
}

export interface SongSummaries {
  songs: SongSummary[];
  currentTuneId: string | null;
  loading: boolean;
  error: string | null;
  issues: readonly LibraryIssue[];
}

/** `revision`: bump it to re-read the library after a change made from the same screen. */
export function useSongSummaries(revision = 0): SongSummaries {
  const [state, setState] = useState<SongSummaries>({ songs: [], currentTuneId: null, loading: true, error: null, issues: [] });
  const goals = useGoals();

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    void loadLibraryAsync().then((entries) => {
      if (gone) return;
      const songs: SongSummary[] = [];
      const ids = new Set(entries.map((entry) => entry.id));
      for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);

      let index = 0;
      let lastPublish = performance.now();
      const finish = () => {
        if (gone) return;
        setState({ songs: [...songs], currentTuneId: loadCurrentTuneId(), loading: false, error: null, issues: getLibraryIssues() });
      };
      const step = () => {
        timer = null;
        if (gone) return;
        const sliceStart = performance.now();
        let builtUncached = 0;
        while (index < entries.length) {
          const entry = entries[index++];
          try {
            const stamp = `${stampOf(entry.id, entry.name, entry.xml)}:${entry.partId ?? ""}:${entry.voice ?? ""}:${entry.octaveShift ?? 0}`;
            let cached = cache.get(entry.id);
            if (!cached || cached.stamp !== stamp) {
              const sheet = parseTuneEntry(entry);
              cached = { stamp, sheet, deck: buildDeck(sheet, buildTimeline(sheet)) };
              cache.set(entry.id, cached);
              builtUncached += 1;
            }
            songs.push(summarizeSong(cached.sheet, cached.deck, loadStore(cached.sheet.id), undefined, loadActiveGoal(cached.sheet, cached.deck)));
          } catch {
            // One unreadable import should not hide the rest of the library.
          }
          // Yield to the browser when parsing a large uncached library so the UI stays responsive.
          if (builtUncached >= 3 && index < entries.length && performance.now() - sliceStart >= 14) {
            const now = performance.now();
            if (now - lastPublish >= 140) {
              lastPublish = now;
              setState({ songs: [...songs], currentTuneId: loadCurrentTuneId(), loading: true, error: null, issues: getLibraryIssues() });
            }
            timer = setTimeout(step, 0);
            return;
          }
        }
        finish();
      };
      step();
    }).catch(() => {
      if (!gone) setState({ songs: [], currentTuneId: null, loading: false, error: "Your saved library could not be opened. It has not been changed.", issues: getLibraryIssues() });
    });
    return () => {
      gone = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [goals, revision]);

  return state;
}
