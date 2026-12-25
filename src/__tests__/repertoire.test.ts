// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_REPERTOIRE,
  REPERTOIRE_KEY,
  allCollectionTags,
  cleanPlaylistName,
  clearWishlist,
  importParsedPlaylists,
  loadRepertoire,
  matchWishlistTrack,
  normalizeSongText,
  parseExportifyCsv,
  readSpotifyExportFile,
  removeWishlistTrack,
  saveRepertoire,
  setTuneSpotifyLink,
  setTuneTags,
  songsterrSearchUrl,
  spotifyTrackUrl,
  suggestPlaylistSelected,
  tagsForTune,
  toggleTuneTag,
  toggleWishlistSkipped,
  validRepertoireStore,
  type RepertoireStore,
} from "../tunes/repertoire";
import { parseSyncSnapshot, syncableStorageKey } from "../sync/model";
import { createBackup, parseBackup } from "../tunes/backup";
import { MY_SONGS, isInUserRepertoire, songsFor } from "../ear/library";

vi.mock("../tunes/database", () => ({
  writeTuneXml: vi.fn(async () => undefined),
  readTuneXml: vi.fn(async () => ""),
  deleteTuneXml: vi.fn(async () => undefined),
}));

function stubStorage() {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => { kept.set(k, v); },
    removeItem: (k: string) => { kept.delete(k); },
    clear: () => kept.clear(),
    key: (i: number) => [...kept.keys()][i] ?? null,
    get length() { return kept.size; },
  });
}

/** Build a valid uncompressed (method 0) ZIP archive for testing readSpotifyExportFile. */
function buildStoredZip(files: Array<{ name: string; content: string }>): ArrayBuffer {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true); // stored
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of localParts) { out.set(p, pos); pos += p.length; }
  for (const p of centralParts) { out.set(p, pos); pos += p.length; }
  out.set(eocd, pos);
  return out.buffer;
}

describe("repertoire", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    stubStorage();
  });

  it("parses Exportify CSV with quoted commas, escaped quotes, Key/Mode, BPM, and URI", () => {
    const csv = [
      "\uFEFFTrack URI,Track Name,Artist Name(s),Genres,Key,Mode,Tempo,Release Date",
      'spotify:track:40riOy7x9W7GXjyGp4pjAv,"Hotel California - 2013 Remaster","Eagles","classic rock, album rock",11,0,147.12,1976-12-08',
      'spotify:track:2M9ro2krNb7nr7HSprkEgo,"Fast Car","Tracy Chapman","folk, singer-songwriter",9,0,103.9,1988-04-05',
      'spotify:track:1111111111111111111111,"Song, ""Quoted""","Artist A, Artist B","pop",0,1,120.4,2020-01-01',
      'spotify:track:2222222222222222222222,"Blue Sky","Test Artist","jazz",3,1,95.0,2010-05-01',
    ].join("\r\n");

    const pl = parseExportifyCsv(csv, "RAMONES_GREATEST_HITS.csv");
    expect(pl.name).toBe("Ramones Greatest Hits");
    expect(pl.tracks).toHaveLength(4);
    expect(pl.tracks[0]).toMatchObject({
      id: "40riOy7x9W7GXjyGp4pjAv",
      spotifyId: "40riOy7x9W7GXjyGp4pjAv",
      title: "Hotel California - 2013 Remaster",
      artist: "Eagles",
      key: "Bm",
      bpm: 147,
      genres: ["classic rock", "album rock"],
      releaseDate: "1976-12-08",
    });
    expect(pl.tracks[1].key).toBe("Am");
    expect(pl.tracks[2].title).toBe('Song, "Quoted"');
    expect(pl.tracks[2].key).toBe("C");
    expect(pl.tracks[3].key).toBe("Eb");

    expect(cleanPlaylistName("Guitar.csv")).toBe("Guitar");
    expect(cleanPlaylistName("jazz.csv")).toBe("Jazz");
    expect(cleanPlaylistName("My_Playlist_#4.csv")).toBe("My Playlist #4");
  });

  it("reads ZIP archives of Exportify CSVs, ignores __MACOSX/empty files, and flags electronic playlists", async () => {
    const rockCsv = [
      "Track URI,Track Name,Artist Name(s),Genres,Key,Mode,Tempo,Release Date",
      "spotify:track:37Tmv4NnfQeb0ZgUC4fOJj,Sultans Of Swing,Dire Straits,\"classic rock, rock\",2,0,148,1978",
      "spotify:track:5DiXcVovI0FcY2s0icWWUu,Mr. Jones,Counting Crows,\"alternative rock, pop rock\",0,1,141,1993",
    ].join("\n");
    const clubCsv = [
      "Track URI,Track Name,Artist Name(s),Genres,Key,Mode,Tempo,Release Date",
      "spotify:track:aaa1112223334445556667,Strobe,deadmau5,\"edm, progressive house\",5,0,128,2009",
      "spotify:track:bbb1112223334445556667,Acid Rain,DJ Example,\"melodic techno, techno\",9,0,134,2021",
      "spotify:track:ccc1112223334445556667,Trance Anthem,Producer X,\"trance, club\",4,0,138,2018",
    ].join("\n");

    const zipBuf = buildStoredZip([
      { name: "exportify/Guitar_Classics.csv", content: rockCsv },
      { name: "exportify/Late_Night_Mix.csv", content: clubCsv },
      { name: "exportify/Empty.csv", content: "Track URI,Track Name,Artist Name(s)\n" },
      { name: "__MACOSX/._Guitar_Classics.csv", content: "junk" },
    ]);

    const playlists = await readSpotifyExportFile({
      name: "spotify_playlists.zip",
      arrayBuffer: async () => zipBuf,
      text: async () => "",
    });

    expect(playlists).toHaveLength(2);
    expect(playlists.map((p) => p.name)).toEqual(["Guitar Classics", "Late Night Mix"]);
    expect(suggestPlaylistSelected(playlists[0]).selected).toBe(true);
    const clubSuggestion = suggestPlaylistSelected(playlists[1]);
    expect(clubSuggestion.selected).toBe(false);
    expect(clubSuggestion.reason).toContain("Electronic");

    const namedTechno = parseExportifyCsv(rockCsv, "TECHNO_WORKOUT.csv");
    expect(suggestPlaylistSelected(namedTechno).selected).toBe(false);
  });

  it("imports playlists with deduplication and clean playlist unioning", () => {
    const csvA = [
      "Track URI,Track Name,Artist Name(s),Genres,Key,Mode,Tempo",
      "spotify:track:40riOy7x9W7GXjyGp4pjAv,Hotel California,Eagles,classic rock,11,0,147",
      "spotify:track:7EZC6E7UjZe63f1jRmkWxt,Zombie,The Cranberries,rock,4,0,84",
    ].join("\n");
    const csvB = [
      "Track URI,Track Name,Artist Name(s),Genres,Key,Mode,Tempo",
      "spotify:track:40riOy7x9W7GXjyGp4pjAv,Hotel California - 2013 Remaster,Eagles,classic rock,11,0,147",
    ].join("\n");

    const first = importParsedPlaylists([parseExportifyCsv(csvA, "Guitar.csv")]);
    expect(first).toEqual({ added: 2, updated: 0, total: 2 });

    const second = importParsedPlaylists([parseExportifyCsv(csvB, "Campfire.csv")]);
    expect(second).toEqual({ added: 0, updated: 1, total: 2 });

    const store = loadRepertoire();
    const hotel = store.wishlist.find((t) => t.spotifyId === "40riOy7x9W7GXjyGp4pjAv")!;
    expect(hotel.playlists).toEqual(["Guitar", "Campfire"]);
  });

  it("normalizes song text, fuzzy matches wishlist tracks, and builds Songsterr/Spotify URLs", () => {
    expect(normalizeSongText("Hotel California - 2013 Remaster")).toBe("hotel california");
    expect(normalizeSongText("Layla (Acoustic Live)")).toBe("layla");
    expect(normalizeSongText("Corazón Espinado (Ao Vivo) [feat. Maná]")).toBe("corazon espinado");
    expect(normalizeSongText("What's Up?")).toBe("whats up");

    const wishlist = [
      { id: "40ri", title: "Hotel California", artist: "Eagles", playlists: ["Guitar"], spotifyId: "40ri" },
      { id: "1234", title: "Numb", artist: "Linkin Park", playlists: ["Rock"] },
    ];
    expect(matchWishlistTrack("Hotel California - 2013 Remaster", "The Eagles", wishlist)?.id).toBe("40ri");
    expect(matchWishlistTrack("Eagles - Hotel California", "", wishlist)?.id).toBe("40ri");
    expect(matchWishlistTrack("Numb", "U2", wishlist)).toBeNull();

    expect(songsterrSearchUrl("Hotel California", "Eagles")).toBe(
      "https://www.songsterr.com/?pattern=Hotel%20California%20Eagles",
    );
    expect(spotifyTrackUrl("40riOy7x9W7GXjyGp4pjAv")).toBe(
      "https://open.spotify.com/track/40riOy7x9W7GXjyGp4pjAv",
    );
  });

  it("persists tags, merges wishlist playlists in tagsForTune, and supports wishlist actions", () => {
    saveRepertoire({
      v: 1,
      wishlist: [
        { id: "40ri", title: "Hotel California", artist: "Eagles", playlists: ["Guitar", "Classic Rock"], spotifyId: "40ri" },
        { id: "skip1", title: "Skipped Song", artist: "Someone", playlists: ["HiddenList"], skipped: true },
      ],
      tuneTags: {},
      tuneLinks: {},
    });

    setTuneTags("tune-hotel", ["Fingerstyle", "Classic Rock"]);
    toggleTuneTag("tune-hotel", "Capo 7");
    expect(tagsForTune("tune-hotel", "Hotel California - 2013 Remaster", "Eagles", loadRepertoire())).toEqual([
      "Fingerstyle",
      "Classic Rock",
      "Capo 7",
      "Guitar",
    ]);

    setTuneSpotifyLink("tune-custom", "40ri");
    expect(tagsForTune("tune-custom", "Unrelated Name", "", loadRepertoire())).toEqual(["Guitar", "Classic Rock"]);

    expect(
      allCollectionTags(loadRepertoire(), [
        { id: "tune-hotel", title: "Hotel California - 2013 Remaster", artist: "Eagles" },
      ]),
    ).toEqual(["Capo 7", "Classic Rock", "Fingerstyle", "Guitar"]);
    expect(allCollectionTags(loadRepertoire())).toEqual(["Capo 7", "Classic Rock", "Fingerstyle", "Guitar"]);

    toggleWishlistSkipped("40ri");
    expect(loadRepertoire().wishlist.find((t) => t.id === "40ri")?.skipped).toBe(true);
    removeWishlistTrack("skip1");
    expect(loadRepertoire().wishlist).toHaveLength(1);
    clearWishlist();
    expect(loadRepertoire().wishlist).toEqual([]);
  });

  it("validates repertoire stores strictly and integrates with sync and backup", async () => {
    expect(validRepertoireStore(EMPTY_REPERTOIRE)).toBe(true);
    expect(validRepertoireStore({ v: 2, wishlist: [], tuneTags: {}, tuneLinks: {} })).toBe(false);
    expect(validRepertoireStore({ v: 1, wishlist: [{ id: "", title: "X", artist: "Y", playlists: [] }], tuneTags: {}, tuneLinks: {} })).toBe(false);

    const polluted = JSON.parse('{"v":1,"wishlist":[],"tuneTags":{"__proto__":["bad"]},"tuneLinks":{}}');
    expect(validRepertoireStore(polluted)).toBe(false);

    const tooManyWishlist: RepertoireStore = {
      v: 1,
      wishlist: Array.from({ length: 501 }, (_, i) => ({
        id: `t-${i}`,
        title: `Song ${i}`,
        artist: "Artist",
        playlists: [],
      })),
      tuneTags: {},
      tuneLinks: {},
    };
    expect(validRepertoireStore(tooManyWishlist)).toBe(false);

    const tooManyTags: RepertoireStore = {
      v: 1,
      wishlist: [],
      tuneTags: { "tune-1": Array.from({ length: 17 }, (_, i) => `tag-${i}`) },
      tuneLinks: {},
    };
    expect(validRepertoireStore(tooManyTags)).toBe(false);

    setTuneTags("tune-1", ["Acoustic"]);
    expect(syncableStorageKey(REPERTOIRE_KEY)).toBe(true);

    const snap = parseSyncSnapshot({
      format: "fretboard-focus-sync",
      version: 1,
      device: "dev-1",
      createdAt: "2026-11-29T10:00:00Z",
      transactions: [
        {
          v: 1,
          id: "dev-1:1",
          device: "dev-1",
          seq: 1,
          clock: 1,
          at: Date.now(),
          context: {},
          kind: "storage",
          key: REPERTOIRE_KEY,
          before: null,
          after: localStorage.getItem(REPERTOIRE_KEY),
        },
      ],
    });
    expect(snap.transactions).toHaveLength(1);

    const backup = await createBackup();
    expect(backup.storage[REPERTOIRE_KEY]).toBeTruthy();
    const parsed = parseBackup(JSON.stringify(backup));
    expect(parsed.storage[REPERTOIRE_KEY]).toBe(backup.storage[REPERTOIRE_KEY]);

    const corrupted = {
      ...backup,
      storage: { ...backup.storage, [REPERTOIRE_KEY]: '{"v":1,"wishlist":"bad"}' },
    };
    expect(() => parseBackup(JSON.stringify(corrupted))).toThrow("repertoire");
  });

  it("prioritizes user repertoire songs in Ear Trainer songsFor and isInUserRepertoire", () => {
    const otherside = MY_SONGS.find((s) => s.title === "Otherside")!;
    const zombie = MY_SONGS.find((s) => s.title === "Zombie")!;
    expect(isInUserRepertoire(otherside)).toBe(false);

    saveRepertoire({
      v: 1,
      wishlist: [
        {
          id: otherside.spotify,
          spotifyId: otherside.spotify,
          title: otherside.title,
          artist: otherside.artist,
          playlists: ["Guitar"],
        },
        {
          id: zombie.spotify,
          spotifyId: zombie.spotify,
          title: zombie.title,
          artist: zombie.artist,
          playlists: ["Rock"],
          skipped: true,
        },
      ],
      tuneTags: {},
      tuneLinks: {},
    });

    expect(isInUserRepertoire(otherside)).toBe(true);
    expect(isInUserRepertoire(zombie)).toBe(false);

    const ordered = songsFor("sensitive");
    expect(ordered[0].title).toBe("Otherside");
    expect(ordered[0].guitar).toBe(true);
    expect(ordered.length).toBe(MY_SONGS.filter((s) => s.progression === "sensitive").length);
  });
});
