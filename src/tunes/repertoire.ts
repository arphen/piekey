import { useSyncExternalStore } from "react";
import { getStoredItem, setStoredItem } from "../storage";
import { unzip } from "./unzip";

export const REPERTOIRE_KEY = "guitar-repertoire-v1";
export const MAX_WISHLIST = 500;
export const MAX_TUNE_TAGS = 500;
export const MAX_TAGS_PER_TUNE = 16;
export const MAX_TUNE_LINKS = 500;
export const MAX_PLAYLISTS_PER_TRACK = 32;

export interface RepertoireTrack {
  id: string;
  title: string;
  artist: string;
  playlists: string[];
  key?: string;
  bpm?: number;
  spotifyId?: string;
  skipped?: boolean;
  addedAt?: string;
}

export interface RepertoireStore {
  v: 1;
  wishlist: RepertoireTrack[];
  tuneTags: Record<string, string[]>;
  tuneLinks: Record<string, string>;
}

export const EMPTY_REPERTOIRE: RepertoireStore = {
  v: 1,
  wishlist: [],
  tuneTags: {},
  tuneLinks: {},
};

export interface ParsedTrack {
  id: string;
  title: string;
  artist: string;
  spotifyId?: string;
  key?: string;
  bpm?: number;
  genres: string[];
  releaseDate?: string;
}

export interface ParsedPlaylist {
  name: string;
  rawName: string;
  tracks: ParsedTrack[];
  genres: string[];
}

export interface PlaylistSuggestion {
  selected: boolean;
  reason: string;
}

export interface ImportResult {
  added: number;
  updated: number;
  total: number;
}

const RESERVED_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const hasOnlySafeKeys = (obj: Record<string, unknown>): boolean =>
  Object.keys(obj).every((k) => !RESERVED_KEYS.has(k));

function validTrack(v: unknown): v is RepertoireTrack {
  if (!isRecord(v) || !hasOnlySafeKeys(v)) return false;
  if (typeof v.id !== "string" || v.id.length === 0 || v.id.length > 256) return false;
  if (typeof v.title !== "string" || v.title.length === 0 || v.title.length > 256) return false;
  if (typeof v.artist !== "string" || v.artist.length > 256) return false;
  if (
    !Array.isArray(v.playlists)
    || v.playlists.length > MAX_PLAYLISTS_PER_TRACK
    || !v.playlists.every((p) => typeof p === "string" && p.length > 0 && p.length <= 128)
  ) {
    return false;
  }
  if (v.key !== undefined && (typeof v.key !== "string" || v.key.length === 0 || v.key.length > 16)) return false;
  if (v.bpm !== undefined && (typeof v.bpm !== "number" || !Number.isFinite(v.bpm) || v.bpm <= 0 || v.bpm > 400)) {
    return false;
  }
  if (v.spotifyId !== undefined && (typeof v.spotifyId !== "string" || v.spotifyId.length === 0 || v.spotifyId.length > 64)) {
    return false;
  }
  if (v.skipped !== undefined && typeof v.skipped !== "boolean") return false;
  if (v.addedAt !== undefined && (typeof v.addedAt !== "string" || v.addedAt.length > 64)) return false;
  return true;
}

export function validRepertoireStore(v: unknown): v is RepertoireStore {
  if (!isRecord(v) || !hasOnlySafeKeys(v) || v.v !== 1) return false;
  if (!Array.isArray(v.wishlist) || v.wishlist.length > MAX_WISHLIST || !v.wishlist.every(validTrack)) {
    return false;
  }
  if (!isRecord(v.tuneTags) || !hasOnlySafeKeys(v.tuneTags)) return false;
  const tagEntries = Object.entries(v.tuneTags);
  if (tagEntries.length > MAX_TUNE_TAGS) return false;
  for (const [tuneId, tags] of tagEntries) {
    if (tuneId.length === 0 || tuneId.length > 512) return false;
    if (
      !Array.isArray(tags)
      || tags.length > MAX_TAGS_PER_TUNE
      || !tags.every((t) => typeof t === "string" && t.length > 0 && t.length <= 64)
    ) {
      return false;
    }
  }
  if (!isRecord(v.tuneLinks) || !hasOnlySafeKeys(v.tuneLinks)) return false;
  const linkEntries = Object.entries(v.tuneLinks);
  if (linkEntries.length > MAX_TUNE_LINKS) return false;
  for (const [tuneId, spotifyId] of linkEntries) {
    if (tuneId.length === 0 || tuneId.length > 512) return false;
    if (typeof spotifyId !== "string" || spotifyId.length === 0 || spotifyId.length > 64) return false;
  }
  return true;
}

/* ---------- store persistence ---------- */

type Listener = () => void;
const listeners = new Set<Listener>();
let snapshot: { raw: string | null; store: RepertoireStore } = { raw: null, store: EMPTY_REPERTOIRE };

function sanitizeStore(store: RepertoireStore): RepertoireStore {
  const wishlist: RepertoireTrack[] = [];
  const seenIds = new Set<string>();
  for (const raw of store.wishlist) {
    if (wishlist.length >= MAX_WISHLIST) break;
    const id = raw.id.trim().slice(0, 256);
    const title = raw.title.trim().slice(0, 256);
    const artist = raw.artist.trim().slice(0, 256);
    if (!id || !title || seenIds.has(id)) continue;
    seenIds.add(id);
    const playlists = [...new Set(raw.playlists.map((p) => p.trim().slice(0, 128)).filter(Boolean))]
      .slice(0, MAX_PLAYLISTS_PER_TRACK);
    const track: RepertoireTrack = { id, title, artist, playlists };
    if (raw.key && raw.key.trim()) track.key = raw.key.trim().slice(0, 16);
    if (typeof raw.bpm === "number" && Number.isFinite(raw.bpm) && raw.bpm > 0 && raw.bpm <= 400) {
      track.bpm = Math.round(raw.bpm);
    }
    if (raw.spotifyId && raw.spotifyId.trim()) track.spotifyId = raw.spotifyId.trim().slice(0, 64);
    if (raw.skipped) track.skipped = true;
    if (raw.addedAt && raw.addedAt.trim()) track.addedAt = raw.addedAt.trim().slice(0, 64);
    wishlist.push(track);
  }

  const tuneTags: Record<string, string[]> = {};
  for (const [tuneId, tags] of Object.entries(store.tuneTags)) {
    if (Object.keys(tuneTags).length >= MAX_TUNE_TAGS) break;
    if (RESERVED_KEYS.has(tuneId) || !tuneId || tuneId.length > 512) continue;
    const cleanTags = [...new Set(tags.map((t) => t.trim().slice(0, 64)).filter(Boolean))]
      .slice(0, MAX_TAGS_PER_TUNE);
    if (cleanTags.length > 0) tuneTags[tuneId] = cleanTags;
  }

  const tuneLinks: Record<string, string> = {};
  for (const [tuneId, spotifyId] of Object.entries(store.tuneLinks)) {
    if (Object.keys(tuneLinks).length >= MAX_TUNE_LINKS) break;
    if (RESERVED_KEYS.has(tuneId) || !tuneId || tuneId.length > 512) continue;
    const cleanId = spotifyId.trim().slice(0, 64);
    if (cleanId) tuneLinks[tuneId] = cleanId;
  }

  return { v: 1, wishlist, tuneTags, tuneLinks };
}

function read(): RepertoireStore {
  let raw: string | null = null;
  try {
    raw = getStoredItem(REPERTOIRE_KEY);
  } catch {
    /* empty fallback */
  }
  if (raw === snapshot.raw) return snapshot.store;
  let store = EMPTY_REPERTOIRE;
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (validRepertoireStore(parsed)) store = parsed;
  } catch {
    /* empty fallback */
  }
  snapshot = { raw, store };
  return store;
}

function write(store: RepertoireStore): void {
  const clean = sanitizeStore(store);
  try {
    setStoredItem(REPERTOIRE_KEY, JSON.stringify(clean));
  } catch {
    /* storage reports its own failure */
  }
  listeners.forEach((l) => l());
}

export function loadRepertoire(): RepertoireStore {
  return read();
}

export function saveRepertoire(store: RepertoireStore): void {
  write(store);
}

export function subscribeRepertoire(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRepertoire(): RepertoireStore {
  return useSyncExternalStore(subscribeRepertoire, read, read);
}

/* ---------- normalization, matching & URLs ---------- */

const VERSION_PAREN_RE =
  /\((?:[^)]*(?:\bremaster(?:ed)?\b|\blive\b|\bacoustic\b|\bao vivo\b|\bversion\b|\bedit\b|\bmix\b|\bmono\b|\bstereo\b|\bdeluxe\b|\banniversary\b|\bbonus\b|\bexplicit\b|\bclean\b|\bdemo\b|\bsession\b|\bunplugged\b|\binstrumental\b|\boriginal\b|\bsingle\b|\balbum\b|\bstudio\b)[^)]*|(?:feat|ft|with)\.?\s+[^)]*|\d{4})\)/gi;
const VERSION_DASH_RE =
  /\s+[-–—]\s+(?:(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?|live(?:\s+.*)?|acoustic(?:\s+.*)?|ao vivo(?:\s+.*)?|deluxe(?:\s+.*)?|single version.*|radio edit.*|mono|stereo|bonus track.*|(?:feat|ft)\.?\s+.*|\d{4}\s+(?:remaster|version|mix).*)$/i;
const TRAILING_FEAT_RE = /\s+(?:feat|ft)\.?\s+.*$/i;

export function normalizeSongText(s: string): string {
  let text = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  for (let i = 0; i < 4; i++) {
    const next = text
      .replace(/\[[^\]]*\]/g, " ")
      .replace(VERSION_PAREN_RE, " ")
      .replace(VERSION_DASH_RE, "")
      .replace(TRAILING_FEAT_RE, "")
      .trim();
    if (next === text) break;
    text = next;
  }
  return text
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function songsterrSearchUrl(title: string, artist?: string): string {
  const query = [title.trim(), artist?.trim()].filter(Boolean).join(" ");
  return `https://www.songsterr.com/?pattern=${encodeURIComponent(query)}`;
}

export function spotifyTrackUrl(spotifyId: string): string {
  return `https://open.spotify.com/track/${encodeURIComponent(spotifyId)}`;
}

const stripLeadingThe = (s: string): string => s.replace(/^the\s+/, "");

function artistParts(artist: string): string[] {
  return artist
    .split(/\s*(?:,|&|\/|\band\b|\bfeat\.?\b|\bft\.?\b)\s*/i)
    .map((part) => normalizeSongText(part))
    .filter(Boolean);
}

function artistMatchScore(rawA: string, normA: string, rawB: string, normB: string): number {
  if (!normA || !normB) return 0;
  if (normA === normB || stripLeadingThe(normA) === stripLeadingThe(normB)) return 100;
  const partsA = artistParts(rawA).map(stripLeadingThe);
  const partsB = artistParts(rawB).map(stripLeadingThe);
  if (partsA.some((a) => a.length >= 2 && partsB.includes(a))) return 75;
  return -1;
}

function isWordBoundaryPrefix(shorter: string, longer: string): boolean {
  return shorter.length >= 4 && longer.startsWith(`${shorter} `);
}

function scoreWishlistCandidate(
  artist: string,
  normTitle: string,
  normArtist: string,
  track: RepertoireTrack,
): number {
  const tTitle = normalizeSongText(track.title);
  if (!tTitle) return 0;
  const tArtist = normalizeSongText(track.artist);

  let titleScore = 0;
  if (normTitle === tTitle) {
    titleScore = 100;
  } else if (isWordBoundaryPrefix(normTitle, tTitle) || isWordBoundaryPrefix(tTitle, normTitle)) {
    titleScore = 70;
  }
  if (titleScore === 0) return 0;

  if (!normArtist || !tArtist) {
    // Unknown artist: only accept exact normalized title matches of reasonable length.
    if (titleScore < 100 || normTitle.length < 3) return 0;
    return titleScore + (track.skipped ? 0 : 1);
  }

  const aScore = artistMatchScore(artist, normArtist, track.artist, tArtist);
  if (aScore < 0) return 0;
  return titleScore + aScore + (track.skipped ? 0 : 1);
}

export function matchWishlistTrack(
  title: string,
  artist: string,
  wishlist: readonly RepertoireTrack[],
): RepertoireTrack | null {
  const normTitle = normalizeSongText(title);
  const normArtist = normalizeSongText(artist);
  if (!normTitle || wishlist.length === 0) return null;

  let best: RepertoireTrack | null = null;
  let bestScore = 0;

  for (const track of wishlist) {
    let score = scoreWishlistCandidate(artist, normTitle, normArtist, track);
    // Fallback for Guitar Pro titles shaped like "Artist - Title" with empty composer metadata.
    if (score === 0 && !normArtist) {
      const dash = /\s+[-–—]\s+/.exec(title);
      if (dash) {
        const left = title.slice(0, dash.index);
        const right = title.slice(dash.index + dash[0].length);
        const nl = normalizeSongText(left);
        const nr = normalizeSongText(right);
        if (nl && nr) {
          score = Math.max(
            scoreWishlistCandidate(left, nr, nl, track),
            scoreWishlistCandidate(right, nl, nr, track),
          );
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = track;
    }
  }

  return bestScore >= 100 ? best : null;
}

export function tagsForTune(
  tuneId: string,
  title: string,
  artist: string,
  store: RepertoireStore,
): string[] {
  const explicit = Object.prototype.hasOwnProperty.call(store.tuneTags, tuneId)
    ? store.tuneTags[tuneId]
    : [];
  const linkedSpotify = Object.prototype.hasOwnProperty.call(store.tuneLinks, tuneId)
    ? store.tuneLinks[tuneId]
    : undefined;
  const matched =
    (linkedSpotify ? store.wishlist.find((t) => t.spotifyId === linkedSpotify || t.id === linkedSpotify) : undefined)
    ?? matchWishlistTrack(title, artist, store.wishlist);
  const playlists = matched?.playlists ?? [];
  return [...new Set([...explicit, ...playlists])];
}

export function allCollectionTags(
  store: RepertoireStore,
  library?: readonly { id: string; title: string; artist: string }[],
): string[] {
  const tags = new Set<string>();
  if (library) {
    for (const item of library) {
      for (const tag of tagsForTune(item.id, item.title, item.artist, store)) {
        tags.add(tag);
      }
    }
  } else {
    for (const list of Object.values(store.tuneTags)) {
      for (const tag of list) tags.add(tag);
    }
    for (const track of store.wishlist) {
      if (track.skipped) continue;
      for (const pl of track.playlists) tags.add(pl);
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

/* ---------- Exportify CSV & ZIP parsing ---------- */

const MAJOR_KEY_NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const MINOR_KEY_NAMES = ["Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m", "Am", "Bbm", "Bm"];

export function cleanPlaylistName(rawName: string): string {
  const base = (rawName.split(/[/\\]/).pop() ?? rawName).replace(/\.csv$/i, "");
  const spaced = base.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  if (!spaced) return "Playlist";
  return spaced
    .split(" ")
    .map((word) => {
      const letters = word.match(/\p{L}/gu);
      if (!letters || letters.length === 0) return word;
      if (letters.length > 1 && word === word.toUpperCase()) {
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      }
      if (/^\p{Ll}/u.test(word)) {
        return word.charAt(0).toUpperCase() + word.slice(1);
      }
      return word;
    })
    .join(" ");
}

function parseCsvRows(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && next === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function extractSpotifyId(uriRaw: string): string | undefined {
  const s = uriRaw.trim();
  if (!s) return undefined;
  const uriMatch = /^spotify:track:([A-Za-z0-9]+)$/.exec(s);
  if (uriMatch) return uriMatch[1];
  const urlMatch = /open\.spotify\.com\/track\/([A-Za-z0-9]+)/.exec(s);
  if (urlMatch) return urlMatch[1];
  if (!s.includes(":") && !s.includes("/") && /^[A-Za-z0-9]{10,64}$/.test(s)) return s;
  return undefined;
}

function formatExportifyKey(keyRaw: string, modeRaw: string): string | undefined {
  const kTrim = keyRaw.trim();
  const mTrim = modeRaw.trim().toLowerCase();
  if (!kTrim || !mTrim) return undefined;
  const keyNum = Number(kTrim);
  if (!Number.isInteger(keyNum) || keyNum < 0 || keyNum > 11) return undefined;
  if (mTrim === "0" || mTrim === "minor") return MINOR_KEY_NAMES[keyNum];
  if (mTrim === "1" || mTrim === "major") return MAJOR_KEY_NAMES[keyNum];
  return undefined;
}

function parseTempo(tempoRaw: string): number | undefined {
  const s = tempoRaw.trim();
  if (!s) return undefined;
  const num = Number(s);
  if (!Number.isFinite(num) || num <= 0 || num > 400) return undefined;
  return Math.round(num);
}

function columnIndex(headers: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const idx = headers.indexOf(cand);
    if (idx >= 0) return idx;
  }
  return -1;
}

export function parseExportifyCsv(csvText: string, playlistName: string): ParsedPlaylist {
  const cleanName = cleanPlaylistName(playlistName);
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    return { name: cleanName, rawName: playlistName, tracks: [], genres: [] };
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const uriIdx = columnIndex(headers, ["track uri", "uri", "track id", "id"]);
  const titleIdx = columnIndex(headers, ["track name", "name", "title"]);
  const artistIdx = columnIndex(headers, ["artist name(s)", "artist name", "artists", "artist"]);
  const genresIdx = columnIndex(headers, ["genres", "artist genres", "genre"]);
  const keyIdx = columnIndex(headers, ["key"]);
  const modeIdx = columnIndex(headers, ["mode"]);
  const tempoIdx = columnIndex(headers, ["tempo", "bpm"]);
  const releaseIdx = columnIndex(headers, ["release date", "album release date"]);

  if (titleIdx < 0) {
    return { name: cleanName, rawName: playlistName, tracks: [], genres: [] };
  }

  const tracks: ParsedTrack[] = [];
  const genreSet = new Set<string>();

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const title = (row[titleIdx] ?? "").trim();
    if (!title) continue;
    const artist = artistIdx >= 0 ? (row[artistIdx] ?? "").trim() : "";
    const spotifyId = uriIdx >= 0 ? extractSpotifyId(row[uriIdx] ?? "") : undefined;
    const key = keyIdx >= 0 && modeIdx >= 0 ? formatExportifyKey(row[keyIdx] ?? "", row[modeIdx] ?? "") : undefined;
    const bpm = tempoIdx >= 0 ? parseTempo(row[tempoIdx] ?? "") : undefined;
    const releaseDate = releaseIdx >= 0 ? (row[releaseIdx] ?? "").trim() || undefined : undefined;
    const genres = genresIdx >= 0
      ? (row[genresIdx] ?? "").split(",").map((g) => g.trim().toLowerCase()).filter(Boolean)
      : [];
    for (const g of genres) genreSet.add(g);

    const id = spotifyId ?? `local:${normalizeSongText(artist)}::${normalizeSongText(title)}`;
    tracks.push({
      id,
      title,
      artist,
      ...(spotifyId ? { spotifyId } : {}),
      ...(key ? { key } : {}),
      ...(bpm !== undefined ? { bpm } : {}),
      genres,
      ...(releaseDate ? { releaseDate } : {}),
    });
  }

  return {
    name: cleanName,
    rawName: playlistName,
    tracks,
    genres: [...genreSet],
  };
}

export interface ExportFileLike {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export async function readSpotifyExportFile(file: File | ExportFileLike): Promise<ParsedPlaylist[]> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".csv")) {
    const text = await file.text();
    const pl = parseExportifyCsv(text, file.name);
    return pl.tracks.length > 0 ? [pl] : [];
  }
  if (lower.endsWith(".zip")) {
    const buf = await file.arrayBuffer();
    const entries = await unzip(buf);
    const decoder = new TextDecoder();
    const playlists: ParsedPlaylist[] = [];
    for (const [entryName, readEntry] of entries) {
      if (entryName.startsWith("__MACOSX/") || entryName.includes("/__MACOSX/")) continue;
      const base = entryName.split(/[/\\]/).pop() ?? entryName;
      if (base.startsWith("._") || !base.toLowerCase().endsWith(".csv")) continue;
      const bytes = await readEntry();
      const csvText = decoder.decode(bytes);
      const pl = parseExportifyCsv(csvText, base);
      if (pl.tracks.length > 0) playlists.push(pl);
    }
    return playlists;
  }
  throw new Error("Please select an Exportify .csv or .zip file.");
}

const ELECTRONIC_GENRE_RE =
  /\b(?:techno|house|edm|trance|dubstep|hardstyle|psytrance|eurodance|club|rave|dnb|drum and bass|minimal techno|tech house|deep house|progressive house|electro house|melodic techno|big room|gabber|breakbeat|future bass)\b/i;
const ELECTRONIC_NAME_RE =
  /\b(?:techno|edm|house|trance|dubstep|hardstyle|psytrance|rave|club|dnb|drum and bass)\b/i;

export function suggestPlaylistSelected(pl: ParsedPlaylist): PlaylistSuggestion {
  const spacedRaw = pl.rawName.replace(/[_-]+/g, " ");
  if (ELECTRONIC_NAME_RE.test(pl.name) || ELECTRONIC_NAME_RE.test(spacedRaw)) {
    return { selected: false, reason: "Electronic / non-guitar genres" };
  }
  if (pl.tracks.length > 0) {
    const electronicCount = pl.tracks.filter((t) =>
      t.genres.some((g) => ELECTRONIC_GENRE_RE.test(g)),
    ).length;
    if (electronicCount / pl.tracks.length > 0.5) {
      return { selected: false, reason: "Electronic / non-guitar genres" };
    }
  }
  return { selected: true, reason: "Guitar-friendly / general repertoire" };
}

/* ---------- store actions ---------- */

const trackIdentityKey = (artist: string, title: string): string =>
  `${normalizeSongText(artist)}::${normalizeSongText(title)}`;

export function importParsedPlaylists(playlists: readonly ParsedPlaylist[]): ImportResult {
  const current = read();
  const nextWishlist: RepertoireTrack[] = current.wishlist.map((t) => ({
    ...t,
    playlists: [...t.playlists],
  }));

  const bySpotify = new Map<string, number>();
  const byNorm = new Map<string, number>();

  nextWishlist.forEach((t, idx) => {
    if (t.spotifyId) bySpotify.set(t.spotifyId, idx);
    byNorm.set(trackIdentityKey(t.artist, t.title), idx);
  });

  let added = 0;
  const updatedIndices = new Set<number>();
  const nowIso = new Date().toISOString();

  for (const pl of playlists) {
    const playlistName = cleanPlaylistName(pl.name);
    for (const incoming of pl.tracks) {
      const normKey = trackIdentityKey(incoming.artist, incoming.title);
      const existingIdx =
        (incoming.spotifyId ? bySpotify.get(incoming.spotifyId) : undefined)
        ?? byNorm.get(normKey);

      if (existingIdx !== undefined) {
        const target = nextWishlist[existingIdx];
        let changed = false;
        if (!target.playlists.includes(playlistName) && target.playlists.length < MAX_PLAYLISTS_PER_TRACK) {
          target.playlists = [...target.playlists, playlistName];
          changed = true;
        }
        if (!target.spotifyId && incoming.spotifyId) {
          target.spotifyId = incoming.spotifyId;
          bySpotify.set(incoming.spotifyId, existingIdx);
          changed = true;
        }
        if (!target.key && incoming.key) {
          target.key = incoming.key;
          changed = true;
        }
        if (target.bpm === undefined && incoming.bpm !== undefined) {
          target.bpm = incoming.bpm;
          changed = true;
        }
        if (changed) updatedIndices.add(existingIdx);
        continue;
      }

      if (nextWishlist.length >= MAX_WISHLIST) continue;
      const newTrack: RepertoireTrack = {
        id: incoming.id,
        title: incoming.title,
        artist: incoming.artist,
        playlists: [playlistName],
        ...(incoming.key ? { key: incoming.key } : {}),
        ...(incoming.bpm !== undefined ? { bpm: incoming.bpm } : {}),
        ...(incoming.spotifyId ? { spotifyId: incoming.spotifyId } : {}),
        addedAt: nowIso,
      };
      const newIdx = nextWishlist.length;
      nextWishlist.push(newTrack);
      if (newTrack.spotifyId) bySpotify.set(newTrack.spotifyId, newIdx);
      byNorm.set(normKey, newIdx);
      added++;
    }
  }

  write({
    ...current,
    wishlist: nextWishlist,
  });

  return {
    added,
    updated: updatedIndices.size,
    total: read().wishlist.length,
  };
}

export function setTuneTags(tuneId: string, tags: string[]): void {
  if (!tuneId || RESERVED_KEYS.has(tuneId)) return;
  const current = read();
  const clean = [...new Set(tags.map((t) => t.trim().slice(0, 64)).filter(Boolean))]
    .slice(0, MAX_TAGS_PER_TUNE);
  const nextTags = { ...current.tuneTags };
  if (clean.length === 0) {
    delete nextTags[tuneId];
  } else {
    nextTags[tuneId] = clean;
  }
  write({ ...current, tuneTags: nextTags });
}

export function toggleTuneTag(tuneId: string, tag: string): void {
  const cleanTag = tag.trim().slice(0, 64);
  if (!tuneId || !cleanTag || RESERVED_KEYS.has(tuneId)) return;
  const current = read();
  const existing = Object.prototype.hasOwnProperty.call(current.tuneTags, tuneId)
    ? current.tuneTags[tuneId]
    : [];
  const next = existing.includes(cleanTag)
    ? existing.filter((t) => t !== cleanTag)
    : [...existing, cleanTag];
  setTuneTags(tuneId, next);
}

export function setTuneSpotifyLink(tuneId: string, spotifyId: string | null): void {
  if (!tuneId || RESERVED_KEYS.has(tuneId)) return;
  const current = read();
  const nextLinks = { ...current.tuneLinks };
  if (!spotifyId || !spotifyId.trim()) {
    delete nextLinks[tuneId];
  } else {
    nextLinks[tuneId] = spotifyId.trim().slice(0, 64);
  }
  write({ ...current, tuneLinks: nextLinks });
}

export function toggleWishlistSkipped(trackId: string): void {
  const current = read();
  let changed = false;
  const wishlist = current.wishlist.map((track) => {
    if (track.id !== trackId) return track;
    changed = true;
    const next: RepertoireTrack = { ...track };
    if (next.skipped) delete next.skipped;
    else next.skipped = true;
    return next;
  });
  if (changed) write({ ...current, wishlist });
}

export function removeWishlistTrack(trackId: string): void {
  const current = read();
  const wishlist = current.wishlist.filter((track) => track.id !== trackId);
  if (wishlist.length !== current.wishlist.length) {
    write({ ...current, wishlist });
  }
}

export function clearWishlist(): void {
  const current = read();
  if (current.wishlist.length === 0) return;
  write({ ...current, wishlist: [] });
}
