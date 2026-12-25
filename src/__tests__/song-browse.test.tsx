// @vitest-environment jsdom
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InputApi } from "../listen/useInput";
import type { TuneEntry } from "../tunes/library";
import type { LeadSheet } from "../tunes/musicxml";
import { STARTER_ENTRY } from "../tunes/starter";
import { BLUE_HOUR_ENTRY } from "../tunes/demos";
import { parsePassageId } from "../tunes/passage";
import { EMPTY_REPERTOIRE, saveRepertoire } from "../tunes/repertoire";
import { TuneView } from "../components/TuneView";
import { PracticeRoom } from "../components/PracticeRoom";

const browser = vi.hoisted(() => ({
  library: [] as TuneEntry[],
  load: vi.fn<() => Promise<TuneEntry[]>>(),
  save: vi.fn<(entries: TuneEntry[]) => Promise<boolean>>(),
  play: vi.fn(async (_from?: number, _to?: number, _loop?: boolean) => undefined),
  stop: vi.fn(),
  audioStart: vi.fn(async () => undefined),
  openPractice: vi.fn(),
  startPractice: vi.fn(),
  nextTune: "",
}));

vi.mock("tone", () => ({ start: browser.audioStart }));
vi.mock("../audio/context", () => ({ ensureAudio: vi.fn() }));
vi.mock("../nav/useGuitarNav", () => ({ muteNav: () => () => undefined }));
vi.mock("../tunes/library", async (importOriginal) => ({
  ...await importOriginal<typeof import("../tunes/library")>(),
  loadLibrary: () => browser.library,
  loadLibraryAsync: () => browser.load(),
  loadCurrentTuneId: () => browser.library[0]?.id ?? null,
  saveCurrentTuneId: vi.fn(),
  saveLibrary: (entries: TuneEntry[]) => browser.save(entries),
}));
vi.mock("../tunes/usePlayback", () => ({
  usePlayback: () => ({
    play: browser.play, stop: browser.stop,
    playing: false, activeSlot: -1, activeTarget: -1, counting: 0,
  }),
}));
vi.mock("../components/GoalChooser", () => ({ GoalChooser: () => null }));
vi.mock("../components/Score", () => ({
  Score: ({ exercise, onBarClick, marked }: {
    exercise: LeadSheet;
    onBarClick?: (bar: number, extend: boolean) => void;
    marked: { start: number; end: number } | null;
  }) => (
    <div data-score={exercise.id} data-marked={JSON.stringify(marked)}>
      {exercise.bars.map((_, bar) => <button key={bar} onClick={() => onBarClick?.(bar, false)}>Score bar {bar + 1}</button>)}
    </div>
  ),
}));
vi.mock("../audio/openPractice", () => ({ openPractice: browser.openPractice }));
vi.mock("../components/SongCoach", () => ({
  SongCoach: ({ sheet, initialCardId, skipSongs, onClose, onTune }: { sheet: LeadSheet; initialCardId?: string; skipSongs?: ReadonlySet<string>; onClose(): void; onTune?(id: string): void }) => (
    <div data-coach={sheet.id} data-card={initialCardId} data-skip={skipSongs ? [...skipSongs].join(",") : ""}><button onClick={onClose}>Return to Songs</button><button onClick={() => onTune?.(browser.nextTune)}>Choose another tune</button></div>
  ),
}));

const input: InputApi = {
  status: "idle", error: null, devices: [], deviceId: null, paused: false,
  setDeviceId: vi.fn(), start: vi.fn(async () => undefined), stop: vi.fn(),
  autoStart: vi.fn(), level: { current: 0 }, subscribe: () => () => undefined,
};
let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  browser.library = [];
  browser.load.mockImplementation(async () => browser.library);
  browser.save.mockResolvedValue(true);
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); },
    removeItem: (key: string) => { saved.delete(key); },
  });
  saveRepertoire(EMPTY_REPERTOIRE);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(launch?: { kind: "listen"; tuneId: string }) {
  root = createRoot(host);
  await act(async () => root!.render(<TuneView input={input} launch={launch} onStartPractice={browser.startPractice} />));
}

async function press(label: string) {
  const button = [...host.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent)?.trim() === label);
  expect(button, `Button ${label} is available`).toBeTruthy();
  await act(async () => button!.click());
}

async function choose(label: string, value: number) {
  const field = [...host.querySelectorAll("label")].find((item) => item.firstChild?.textContent === label)?.querySelector("select");
  expect(field, `Select ${label} is available`).toBeTruthy();
  await act(async () => {
    field!.value = String(value);
    field!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("selects a score phrase without autoplay, listens to its range, and launches that exact phrase", async () => {
  browser.library = [STARTER_ENTRY];
  await mount();
  await press("Score bar 3");
  expect(browser.play).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="Selected phrase"]')?.textContent).toContain("bars 3–4");
  expect(host.querySelector("[data-score]")?.getAttribute("data-marked")).toBe('{"start":2,"end":3}');

  await press("Listen to phrase");
  expect(browser.play).toHaveBeenLastCalledWith(2, 3, false);
  await press("Loop");
  await press("Listen to phrase");
  expect(browser.play).toHaveBeenLastCalledWith(2, 3, true);

  await press("Clear phrase selection");
  await press("Listen to piece");
  expect(browser.play).toHaveBeenLastCalledWith(0, undefined, false);
  await press("Score bar 3");
  await press("Practise phrase");
  expect(browser.startPractice).toHaveBeenLastCalledWith(STARTER_ENTRY.id, "mel:new:2-3");
});

it("listens to a bundled demo when the library cannot save it", async () => {
  browser.save.mockResolvedValue(false);
  await mount();
  await press("Listen to Blue Hour");
  expect(browser.save).toHaveBeenCalledWith([BLUE_HOUR_ENTRY]);
  expect(host.querySelector("[data-score]")?.getAttribute("data-score")).toBe(BLUE_HOUR_ENTRY.id);
  expect(browser.audioStart).toHaveBeenCalled();
  expect(browser.play).toHaveBeenCalledWith(0, undefined, false);
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/not been saved/i);
  expect(browser.startPractice).not.toHaveBeenCalled();
});

it("keeps the Play room's coach mounted when choosing another tune, and opens the next session's lead", async () => {
  browser.library = [STARTER_ENTRY, BLUE_HOUR_ENTRY];
  browser.nextTune = BLUE_HOUR_ENTRY.id;
  root = createRoot(host);
  const handle = { current: null };
  await act(async () => root!.render(<PracticeRoom input={input} launch={{ serial: 1, tuneId: null }} parked={false} handle={handle} onClose={vi.fn()} onLive={vi.fn()} onOpenLibrary={vi.fn()} />));
  const coach = host.querySelector("[data-coach]");
  expect(coach?.getAttribute("data-coach")).toBe(STARTER_ENTRY.id); // no tune named: the current tune leads
  await press("Choose another tune");
  expect(host.querySelector("[data-coach]")).toBe(coach);
  expect(coach?.getAttribute("data-coach")).toBe(BLUE_HOUR_ENTRY.id);
});

it("flags thin parts in Library until confirmed and passes unconfirmed thin songs as skipSongs to SongCoach", async () => {
  const thinXml = `<score-partwise><work><work-title>Sparse Part</work-title></work><part-list><score-part id="P1"><part-name>Hits</part-name></score-part></part-list><part id="P1">
    <measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths><mode>major</mode></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note><note><rest/><duration>3</duration><type>half</type><dot/></note></measure>
    <measure number="2"><note><rest measure="yes"/><duration>4</duration></note></measure>
    <measure number="3"><note><rest measure="yes"/><duration>4</duration></note></measure>
    <measure number="4"><note><rest measure="yes"/><duration>4</duration></note></measure>
  </part></score-partwise>`;
  const thinEntry: TuneEntry = { id: "thin-part-1", name: "Sparse Part", xml: thinXml };
  browser.library = [thinEntry, STARTER_ENTRY];
  await mount();
  expect(host.textContent).toContain("This part has few notes. Choose another part?");
  await press("Keep this part");
  expect(browser.save).toHaveBeenCalledWith([{ ...thinEntry, thinOk: true }, STARTER_ENTRY]);
  expect(host.textContent).not.toContain("This part has few notes. Choose another part?");

  // Unconfirmed thin part is passed to SongCoach in skipSongs; confirmed part is not.
  await act(async () => root?.unmount());
  browser.library = [STARTER_ENTRY, thinEntry];
  root = createRoot(host);
  const handle = { current: null };
  await act(async () => root!.render(<PracticeRoom input={input} launch={{ serial: 1, tuneId: null }} parked={false} handle={handle} onClose={vi.fn()} onLive={vi.fn()} onOpenLibrary={vi.fn()} />));
  expect(host.querySelector("[data-coach]")?.getAttribute("data-skip")).toBe("thin-part-1");

  await act(async () => root?.unmount());
  browser.library = [STARTER_ENTRY, { ...thinEntry, thinOk: true }];
  root = createRoot(host);
  await act(async () => root!.render(<PracticeRoom input={input} launch={{ serial: 2, tuneId: null }} parked={false} handle={handle} onClose={vi.fn()} onLive={vi.fn()} onOpenLibrary={vi.fn()} />));
  expect(host.querySelector("[data-coach]")?.getAttribute("data-skip")).toBe("");
});

it("selects exact repeat occurrences, cancels edits, and preserves the range after practice", async () => {
  browser.library = [BLUE_HOUR_ENTRY];
  await mount();
  await press("Select passage");
  await choose("Start", 10);
  await choose("End", 13);
  expect(host.querySelector('[aria-label="Choose passage"]')?.textContent).toContain("Bar 2 · occurrence 2 · playing order 14");
  expect(browser.play).not.toHaveBeenCalled();
  await press("Use passage");
  const description = "Bar 11 · occurrence 1 → bar 2 · occurrence 2 · playing order 11–14";
  expect(host.querySelector('[aria-label="Selected passage"]')?.textContent).toContain(description);
  expect(host.querySelector("[data-score]")?.getAttribute("data-marked")).toBe("null"); // no false contiguous highlight across the return
  await press("Listen to passage");
  expect(browser.play).toHaveBeenLastCalledWith(10, 13, false);
  await press("Loop");
  await press("Listen to passage");
  expect(browser.play).toHaveBeenLastCalledWith(10, 13, true);
  await press("Select passage");
  await choose("Start", 14);
  await press("Cancel");
  expect(document.activeElement?.getAttribute("aria-controls")).toBe("song-passage-picker");
  expect(host.querySelector('[aria-label="Selected passage"]')?.textContent).toContain(description);
  await press("Practise passage");
  expect(parsePassageId(browser.startPractice.mock.lastCall?.[1])).toMatchObject({ start: 10, end: 13 });
  expect(host.querySelector('[aria-label="Selected passage"]')?.textContent).toContain(description);
  await press("Listen to passage");
  expect(browser.play).toHaveBeenLastCalledWith(10, 13, true);
  await press("Clear passage selection");
  await press("Listen to piece");
  expect(browser.play).toHaveBeenLastCalledWith(0, undefined, false);
});

it("allows listening to an all-rest passage without launching an unrelated practice session", async () => {
  browser.library = [{ ...STARTER_ENTRY, xml: STARTER_ENTRY.xml.replace(/<measure number="2">[\s\S]*?<\/measure>/, '<measure number="2"><note><rest/><duration>4</duration><type>whole</type></note></measure>') }];
  await mount();
  await press("Select passage");
  await choose("Start", 1);
  await press("Use passage");
  expect([...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Practise passage")?.disabled).toBe(true);
  expect(host.querySelector('[aria-label="Selected passage"]')?.textContent).toContain("no melody notes");
  await press("Listen to passage");
  expect(browser.play).toHaveBeenLastCalledWith(1, 1, false);
  expect(browser.startPractice).not.toHaveBeenCalled();
});

it("honors a demo Listen launch even when the saved library cannot be opened", async () => {
  browser.load.mockRejectedValue(new Error("Library unavailable"));
  await mount({ kind: "listen", tuneId: BLUE_HOUR_ENTRY.id });
  expect(host.querySelector("[data-score]")?.getAttribute("data-score")).toBe(BLUE_HOUR_ENTRY.id);
  expect(browser.play).toHaveBeenCalledWith(0, undefined, false);
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/not been saved/i);
  expect(browser.startPractice).not.toHaveBeenCalled();
});

const DROP_D_CAPO_ENTRY: TuneEntry = {
  id: "drop-d-study",
  name: "Canyon Riff",
  xml: `<?xml version="1.0" encoding="utf-8"?>
<score-partwise version="4.0">
  <work><work-title>Canyon Riff</work-title></work>
  <identification><creator type="composer">Test Guitarist</creator></identification>
  <part-list><score-part id="P1"><part-name>Guitar</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>
        <staff-details>
          <staff-lines>6</staff-lines>
          <staff-tuning line="1"><tuning-step>D</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
          <staff-tuning line="2"><tuning-step>A</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
          <staff-tuning line="3"><tuning-step>D</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="4"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="5"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="6"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning>
          <capo>2</capo>
        </staff-details>
      </attributes>
      <direction><direction-type><rehearsal>Intro</rehearsal></direction-type><sound tempo="110"/></direction>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="3">
      <direction><direction-type><rehearsal>Chorus</rehearsal></direction-type></direction>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="4">
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`,
};

async function typeInto(inputEl: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(inputEl, value);
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("shows tuning/capo badges in LibraryGrid, filters Standard tuning, and adds/filters collection tags", async () => {
  browser.library = [STARTER_ENTRY, DROP_D_CAPO_ENTRY];
  root = createRoot(host);
  await act(async () => root!.render(<TuneView input={input} songId={null} onSong={vi.fn()} onStartPractice={browser.startPractice} />));

  const list = host.querySelector('[aria-label="Songs"]')!;
  expect(list.textContent).toContain("Drop D");
  expect(list.textContent).toContain("Capo 2");

  // Select Drop D tune and add a custom collection tag
  await press("Select Canyon Riff");
  const insp = host.querySelector("aside.lib-inspector")!;
  expect(insp.textContent).toContain("Drop D");
  expect(insp.textContent).toContain("Capo 2");
  expect(insp.textContent).toContain("Intro");
  expect(insp.textContent).toContain("Chorus");

  const tagInput = insp.querySelector('input[aria-label="Add collection tag"]') as HTMLInputElement;
  await typeInto(tagInput, "Riffs");
  await act(async () => {
    insp.querySelector("form.lib-tag-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(host.querySelector('[aria-label="Collection tags"]')?.textContent).toContain("Riffs");

  // Filter by collection tag
  await press("Riffs");
  expect(host.querySelectorAll('[aria-label="Songs"] [role="listitem"]').length).toBe(1);
  expect(host.querySelector('[aria-label="Songs"]')?.textContent).toContain("Canyon Riff");

  // Clear tag filter, then filter by Standard tuning
  await press("All vibes");
  const stdBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Standard tuning"))!;
  expect(stdBtn).toBeTruthy();
  await act(async () => stdBtn.click());
  expect(host.querySelectorAll('[aria-label="Songs"] [role="listitem"]').length).toBe(1);
  expect(host.querySelector('[aria-label="Songs"]')?.textContent).toContain("First Steps");
});

it("switches to Spotify Wishlist in LibraryGrid and distinguishes loaded vs unloaded tracks with Songsterr link", async () => {
  browser.library = [STARTER_ENTRY];
  saveRepertoire({
    v: 1,
    wishlist: [
      {
        id: "sp-1",
        title: "First Steps",
        artist: "Fretboard Focus Lab",
        playlists: ["Guitar Warmup"],
        spotifyId: "spTrack111",
        key: "C",
        bpm: 72,
      },
      {
        id: "sp-2",
        title: "Blackbird",
        artist: "The Beatles",
        playlists: ["Acoustic"],
        spotifyId: "spTrack222",
        key: "G",
        bpm: 94,
      },
    ],
    tuneTags: {},
    tuneLinks: {},
  });
  const onSong = vi.fn();
  root = createRoot(host);
  await act(async () => root!.render(<TuneView input={input} songId={null} onSong={onSong} onStartPractice={browser.startPractice} />));

  const wishTab = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Spotify Wishlist"))!;
  await act(async () => wishTab.click());

  const panel = host.querySelector('[aria-label="Spotify repertoire wishlist"]')!;
  expect(panel.textContent).toContain("1 of 2 loaded");
  expect(panel.textContent).toContain("Loaded ✓");

  const songsterrLink = [...panel.querySelectorAll("a")].find((a) => a.textContent?.includes("Songsterr"));
  expect(songsterrLink).toBeTruthy();
  expect(songsterrLink!.getAttribute("href")).toContain("https://www.songsterr.com/?pattern=");
  expect(songsterrLink!.getAttribute("href")).toContain("Blackbird");

  await press("Open");
  expect(onSong).toHaveBeenCalledWith(STARTER_ENTRY.id, false);
});

it("renders tuning/capo pills in TuneView header and selects a named section range on click", async () => {
  browser.library = [DROP_D_CAPO_ENTRY];
  await mount();

  const header = host.querySelector("header.tunes-heading")!;
  expect(header.textContent).toContain("Tuning: Drop D");
  expect(header.textContent).toContain("Capo 2");

  const chorusBtn = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Jump to section"] button')].find((b) =>
    b.textContent?.includes("Chorus"),
  )!;
  expect(chorusBtn).toBeTruthy();
  await act(async () => chorusBtn.click());

  expect(chorusBtn.getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelector('[aria-label="Selected passage"]')?.textContent).toContain("playing order 3–4");

  await press("Listen to passage");
  expect(browser.play).toHaveBeenLastCalledWith(2, 3, true);
  await press("Practise passage");
  expect(parsePassageId(browser.startPractice.mock.lastCall?.[1])).toMatchObject({ start: 2, end: 3 });
});
