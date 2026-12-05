import { songFill } from "../overview/map";
import type { SongSummary } from "../overview/summary";
import { cachedSong } from "../overview/useSongSummaries";
import { partDensity } from "./learn";
import { parseTuneEntry, type TuneEntry } from "./library";
import type { LeadSheet, MusicXmlSource } from "./musicxml";

// Fast, user-journey-oriented repertoire indexing, filtering and sorting for Library.

export type LibraryFilter = "all" | "session" | "chords" | "lyrics";
export type CatalogFilter = LibraryFilter | "standard";
export type LibrarySort = "recent" | "title" | "artist" | "progress";

export interface CatalogSong {
  id: string;
  title: string;
  artist: string;
  key: string;
  keyDisplay: string;
  tempo: number | null;
  bars: number;
  hasChords: boolean;
  hasLyrics: boolean;
  chordPalette: string[]; // unique chord symbols in order of appearance, up to 10
  sections: string[]; // unique section labels in order of appearance, up to 12
  tuning: string | null;
  capo: number;
  isStandardTuning: boolean;
  tags: string[];
  fill: number; // 0..1 mastery fill
  inSession: boolean;
  lastPlayed: string | null;
  partCount: number;
  thin: boolean; // unconfirmed thin part: flagged in Library and kept out of learning until confirmed
}

type SourceWithTuning = MusicXmlSource & {
  tuning?: string;
  capo?: number;
  isStandardTuning?: boolean;
};

interface SheetMeta {
  title: string;
  artist: string;
  key: string;
  tempo: number | null;
  bars: number;
  hasChords: boolean;
  hasLyrics: boolean;
  chordPalette: string[];
  sections: string[];
  tuning: string | null;
  capo: number;
  isStandardTuning: boolean;
  partCount: number;
  thinPart: boolean;
}

const MAX_META_CACHE = 400;
const metaCache = new Map<string, SheetMeta>();

const formatKey = (signature: string) => signature.replace("b", "♭").replace("#", "♯");

function fastHash(xml: string): number {
  let hash = 0;
  const len = xml.length;
  if (len <= 8192) {
    for (let i = 0; i < len; i += 1) hash = (hash * 31 + xml.charCodeAt(i)) | 0;
    return hash;
  }
  for (let i = 0; i < 1024; i += 1) hash = (hash * 31 + xml.charCodeAt(i)) | 0;
  const stride = Math.max(1, Math.floor((len - 2048) / 2048));
  for (let i = 1024; i < len - 1024; i += stride) hash = (hash * 31 + xml.charCodeAt(i)) | 0;
  for (let i = len - 1024; i < len; i += 1) hash = (hash * 31 + xml.charCodeAt(i)) | 0;
  return hash;
}

function entryStamp(entry: TuneEntry): string {
  return `${entry.id}:${entry.name}:${entry.xml.length}:${fastHash(entry.xml)}:${entry.partId ?? ""}:${entry.voice ?? ""}:${entry.octaveShift ?? 0}`;
}

function uniqueChords(sheet: LeadSheet, limit = 10): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const bar of sheet.bars) {
    for (const raw of bar.chordSymbols ?? []) {
      const sym = raw?.trim();
      if (!sym || sym === "N.C." || seen.has(sym)) continue;
      seen.add(sym);
      out.push(sym);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function uniqueSections(sheet: LeadSheet, limit = 12): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const bar of sheet.bars) {
    const label = bar.section?.trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push(label);
    if (out.length >= limit) return out;
  }
  return out;
}

function extractSheetMeta(sheet: LeadSheet): SheetMeta {
  const chordPalette = uniqueChords(sheet);
  const sections = uniqueSections(sheet);
  const src = sheet.source as SourceWithTuning | undefined;
  const tuning = typeof src?.tuning === "string" && src.tuning.trim() ? src.tuning.trim() : null;
  const capo = typeof src?.capo === "number" && Number.isFinite(src.capo) && src.capo > 0 ? Math.round(src.capo) : 0;
  const isStandardTuning = src?.isStandardTuning ?? true;

  return {
    title: sheet.title,
    artist: sheet.composer,
    key: sheet.keySignature,
    tempo: sheet.tempo,
    bars: sheet.bars.length,
    hasChords: Boolean(sheet.source?.hasChords || chordPalette.length > 0),
    hasLyrics: sheet.bars.some((b) => Boolean(b.lyrics?.trim())),
    chordPalette,
    sections,
    tuning,
    capo,
    isStandardTuning,
    partCount: sheet.source?.parts.filter((p) => p.notes > 0).length ?? 1,
    thinPart: partDensity(sheet).thin,
  };
}

function cachedSheetFor(entry: TuneEntry): LeadSheet | null {
  const sheet = cachedSong(entry.id)?.sheet;
  if (!sheet) return null;
  if (entry.partId && sheet.source?.partId !== entry.partId) return null;
  if (entry.voice && sheet.source?.voice !== entry.voice) return null;
  if ((entry.octaveShift ?? 0) !== (sheet.source?.octaveShift ?? 0)) return null;
  return sheet;
}

export function buildCatalog(
  library: readonly TuneEntry[],
  summaries: readonly SongSummary[],
  inSession: (id: string) => boolean,
  tagsOf?: (id: string, title: string, artist: string) => string[],
): CatalogSong[] {
  const byId = new Map(summaries.map((s) => [s.tuneId, s]));
  return library.map((entry) => {
    const summary = byId.get(entry.id);
    const stamp = entryStamp(entry);
    let meta = metaCache.get(stamp);
    if (!meta) {
      let sheet = cachedSheetFor(entry);
      if (!sheet) {
        try {
          sheet = parseTuneEntry(entry);
        } catch {
          sheet = null;
        }
      }
      if (sheet) {
        meta = extractSheetMeta(sheet);
        if (metaCache.size >= MAX_META_CACHE) metaCache.clear();
        metaCache.set(stamp, meta);
      }
    }

    const title = meta?.title ?? summary?.title ?? entry.name;
    const artist = meta?.artist ?? summary?.composer ?? "";
    const key = meta?.key ?? summary?.key ?? "";

    return {
      id: entry.id,
      title,
      artist,
      key,
      keyDisplay: key ? formatKey(key) : "—",
      tempo: meta?.tempo ?? summary?.tempo ?? null,
      bars: meta?.bars ?? summary?.barCount ?? 0,
      hasChords: meta?.hasChords ?? false,
      hasLyrics: meta?.hasLyrics ?? false,
      chordPalette: meta?.chordPalette ?? [],
      sections: meta?.sections ?? [],
      tuning: meta?.tuning ?? null,
      capo: meta?.capo ?? 0,
      isStandardTuning: meta?.isStandardTuning ?? true,
      tags: tagsOf ? tagsOf(entry.id, title, artist) : [],
      fill: summary ? songFill(summary) : 0,
      inSession: inSession(entry.id),
      lastPlayed: summary?.lastPlayed ?? null,
      partCount: meta?.partCount ?? 1,
      thin: !entry.thinOk && Boolean(meta?.thinPart),
    };
  });
}

export function filterCatalog(
  items: readonly CatalogSong[],
  query: string,
  filter: CatalogFilter,
  sort: LibrarySort,
  tag?: string,
): CatalogSong[] {
  const q = query.trim().toLowerCase();
  const matched = items.filter((item) => {
    if (filter === "session" && !item.inSession) return false;
    if (filter === "chords" && !item.hasChords) return false;
    if (filter === "lyrics" && !item.hasLyrics) return false;
    if (filter === "standard" && !item.isStandardTuning) return false;
    if (tag && !item.tags.includes(tag)) return false;
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      item.artist.toLowerCase().includes(q) ||
      item.key.toLowerCase().includes(q) ||
      item.keyDisplay.toLowerCase().includes(q) ||
      item.chordPalette.some((c) => c.toLowerCase().includes(q)) ||
      item.sections.some((s) => s.toLowerCase().includes(q)) ||
      item.tags.some((t) => t.toLowerCase().includes(q)) ||
      (item.tuning ? item.tuning.toLowerCase().includes(q) : false)
    );
  });

  const sorted = [...matched];
  sorted.sort((a, b) => {
    if (sort === "recent") {
      if (a.inSession !== b.inSession) return a.inSession ? -1 : 1;
      const ad = a.lastPlayed ?? "";
      const bd = b.lastPlayed ?? "";
      if (ad !== bd) return bd.localeCompare(ad);
      return a.title.localeCompare(b.title);
    }
    if (sort === "artist") {
      const aa = a.artist || "\uffff";
      const ba = b.artist || "\uffff";
      const cmp = aa.localeCompare(ba);
      return cmp !== 0 ? cmp : a.title.localeCompare(b.title);
    }
    if (sort === "progress") {
      if (b.fill !== a.fill) return b.fill - a.fill;
      return a.title.localeCompare(b.title);
    }
    return a.title.localeCompare(b.title);
  });
  return sorted;
}
