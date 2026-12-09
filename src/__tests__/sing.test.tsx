// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { gpifToMusicXml } from "../tunes/guitarpro";
import { parseMusicXml } from "../tunes/musicxml";
import { buildTimeline } from "../tunes/order";
import { buildSingTimeline, buildVocalPhrases, findVocalPartId, joinSyllables } from "../sing/phrases";
import { classifyCents, pitchErrorCents, VocalScorer } from "../sing/scoring";
import { detectVocalPitch, VocalPitchTracker, type VocalSample } from "../sing/vocalPitch";
import { SingRoom } from "../sing/SingRoom";
import { fakeInput } from "./kit/input";

vi.mock("tone", () => ({
  start: vi.fn().mockResolvedValue(undefined),
  getContext: () => ({ rawContext: { currentTime: 0, state: "running", sampleRate: 44100 } }),
  getDestination: () => ({}),
  Gain: class {
    gain = { value: 1 };
    toDestination() { return this; }
    connect() { return this; }
    dispose() { /* noop */ }
  },
}));

vi.mock("../audio/context", () => ({ ensureAudio: vi.fn() }));
vi.mock("../tunes/usePlayback", () => ({
  usePlayback: () => ({
    playing: false,
    counting: 0,
    breathing: false,
    reentry: 0,
    active: { target: -1, slot: -1 },
    results: [],
    wrong: [],
    lastPass: null,
    drift: null,
    beat: { index: 0, beats: 4, serial: 0, active: false, countIn: false },
    play: vi.fn(),
    stop: vi.fn(),
    beatAt: () => null,
  }),
}));

const memStorage = new Map<string, string>();
beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("localStorage", {
    get length() { return memStorage.size; },
    clear() { memStorage.clear(); },
    getItem(k: string) { return memStorage.get(k) ?? null; },
    key(i: number) { return [...memStorage.keys()][i] ?? null; },
    removeItem(k: string) { memStorage.delete(k); },
    setItem(k: string, v: string) { memStorage.set(k, String(v)); },
  });
});

let activeRoot: Root | null = null;
let activeHost: HTMLDivElement | null = null;

afterEach(async () => {
  if (activeRoot) {
    await act(async () => { activeRoot?.unmount(); });
    activeRoot = null;
  }
  activeHost?.remove();
  activeHost = null;
  memStorage.clear();
});

const VOCAL_MELISMA_GPIF = `<?xml version="1.0" encoding="utf-8"?>
<GPIF>
  <GPVersion>8.1.3</GPVersion>
  <Score><Title>Porch Ballad</Title><Artist>Test Band</Artist></Score>
  <MasterTrack>
    <Automations>
      <Automation><Type>Tempo</Type><Bar>0</Bar><Value>72 2</Value></Automation>
    </Automations>
  </MasterTrack>
  <Tracks>
    <Track id="0">
      <Name>Lead Guitar</Name>
      <InstrumentSet><Type>electricGuitar</Type></InstrumentSet>
      <Properties>
        <Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property>
        <Property name="DiagramCollection"><Items><Item id="0" name="E" /><Item id="1" name="B" /></Items></Property>
      </Properties>
    </Track>
    <Track id="1">
      <Name>Eddie | Vocals</Name>
      <InstrumentSet><Type>saxophone</Type></InstrumentSet>
      <Lyrics>
        <Line>
          <Text>un  sea-led on a</Text>
          <Offset>0</Offset>
        </Line>
      </Lyrics>
    </Track>
  </Tracks>
  <MasterBars>
    <MasterBar>
      <Key><AccidentalCount>4</AccidentalCount><Mode>Major</Mode></Key>
      <Time>4/4</Time>
      <Section><Text>Verse 1</Text></Section>
      <Bars>0 10</Bars>
    </MasterBar>
    <MasterBar>
      <Key><AccidentalCount>4</AccidentalCount><Mode>Major</Mode></Key>
      <Time>4/4</Time>
      <Bars>1 11</Bars>
    </MasterBar>
  </MasterBars>
  <Bars>
    <Bar id="0"><Voices>0 -1</Voices></Bar>
    <Bar id="1"><Voices>1 -1</Voices></Bar>
    <Bar id="10"><Voices>10 -1</Voices></Bar>
    <Bar id="11"><Voices>11 -1</Voices></Bar>
  </Bars>
  <Voices>
    <Voice id="0"><Beats>0</Beats></Voice>
    <Voice id="1"><Beats>1</Beats></Voice>
    <Voice id="10"><Beats>10 11 12 13</Beats></Voice>
    <Voice id="11"><Beats>14 15 16</Beats></Voice>
  </Voices>
  <Beats>
    <Beat id="0"><Rhythm ref="0" /><Chord>0</Chord><Notes>0</Notes></Beat>
    <Beat id="1"><Rhythm ref="0" /><Chord>1</Chord><Notes>1</Notes></Beat>
    <Beat id="10"><Rhythm ref="1" /><Notes>10</Notes></Beat>
    <Beat id="11"><Rhythm ref="1" /><Notes>11</Notes></Beat>
    <Beat id="12"><Rhythm ref="1" /><Notes>12</Notes></Beat>
    <Beat id="13"><Rhythm ref="1" /><Notes>13</Notes></Beat>
    <Beat id="14"><Rhythm ref="1" /><Notes>14</Notes></Beat>
    <Beat id="15"><Rhythm ref="1" /><Notes>15</Notes></Beat>
    <Beat id="16"><Rhythm ref="2" /></Beat>
  </Beats>
  <Notes>
    <Note id="0"><Properties><Property name="Midi"><Number>52</Number></Property></Properties></Note>
    <Note id="1"><Properties><Property name="Midi"><Number>59</Number></Property></Properties></Note>
    <Note id="10"><Properties><Property name="Midi"><Number>59</Number></Property></Properties></Note>
    <Note id="11"><Properties><Property name="Midi"><Number>56</Number></Property></Properties></Note>
    <Note id="12"><Properties><Property name="Midi"><Number>59</Number></Property></Properties></Note>
    <Note id="13"><Properties><Property name="Midi"><Number>61</Number></Property></Properties></Note>
    <Note id="14"><Properties><Property name="Midi"><Number>59</Number></Property></Properties></Note>
    <Note id="15"><Properties><Property name="Midi"><Number>56</Number></Property></Properties></Note>
  </Notes>
  <Rhythms>
    <Rhythm id="0"><NoteValue>Whole</NoteValue></Rhythm>
    <Rhythm id="1"><NoteValue>Quarter</NoteValue></Rhythm>
    <Rhythm id="2"><NoteValue>Half</NoteValue></Rhythm>
  </Rhythms>
</GPIF>`;

function sineBuffer(hz: number, sampleRate = 44100, length = 4096, amp = 0.25): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    buf[i] = amp * Math.sin((2 * Math.PI * hz * i) / sampleRate);
  }
  return buf;
}

describe("Sing mode — GP vocal lyrics, phrases, pitch tracking & SingStar scoring", () => {
  it("preserves GP melisma double-spaces, auto-selects vocal track, and aligns per-note lyrics", () => {
    const xml = gpifToMusicXml(VOCAL_MELISMA_GPIF, "Fallback");
    const defaultSheet = parseMusicXml(xml, "Fallback");
    const vocalPartId = findVocalPartId(xml, defaultSheet.source?.parts ?? []);
    expect(vocalPartId).toBe("P2"); // P1 is Lead Guitar, P2 is Eddie | Vocals

    const vocalSheet = parseMusicXml(xml, "Fallback", { partId: vocalPartId ?? undefined });
    const tl = buildTimeline(vocalSheet);
    // "un  sea-led on a" -> note 0: "un", note 1: undefined (melisma!), note 2: "sea-", note 3: "led", note 4: "on", note 5: "a"
    expect(tl.targets.map((t) => t.lyric ?? null)).toEqual(["un", null, "sea-", "led", "on", "a"]);

    const singTl = buildSingTimeline(vocalSheet, tl, -2);
    expect(singTl.targets[0].midi).toBe(tl.targets[0].midi - 2);
    // Fallback comping and root bass synthesized from E and B chord symbols
    expect(singTl.comp.length).toBeGreaterThanOrEqual(2);
    expect(singTl.bass?.length).toBeGreaterThanOrEqual(2);

    const phrases = buildVocalPhrases(vocalSheet, singTl);
    expect(phrases).toHaveLength(1);
    expect(phrases[0].text).toBe("un sealed on a");
    expect(phrases[0].section).toBe("Verse 1");
    expect(joinSyllables(["Hel-", "lo", "world"])).toBe("Hello world");
  });

  it("isolates Scarlett 2i2 Ch 1 vs Ch 2 and suppresses single-frame octave glitches", () => {
    const sr = 44100;
    const ch1 = sineBuffer(220, sr); // A3 (MIDI 57) on mic channel 1
    const ch2 = sineBuffer(329.63, sr); // E4 (MIDI 64) on guitar channel 2
    const frame = {
      buf: ch2,
      sampleRate: sr,
      now: 100,
      rms: 0.18,
      channels: [ch1, ch2] as const,
      channelRms: [0.18, 0.18] as const,
    };

    const s1 = detectVocalPitch(frame, "ch1", "normal");
    const s2 = detectVocalPitch(frame, "ch2", "normal");
    expect(s1.voiced).toBe(true);
    expect(s1.midi).toBe(57);
    expect(s2.voiced).toBe(true);
    expect(s2.midi).toBe(64);

    // Octave-glitch guard: a single-frame +12 semitone jump with modest clarity stays folded to the vocal octave
    const tracker = new VocalPitchTracker();
    const makeSample = (midiFloat: number, now: number, clarity = 0.72): VocalSample => ({
      voiced: true,
      frequency: 440 * Math.pow(2, (midiFloat - 69) / 12),
      midiFloat,
      midi: Math.round(midiFloat),
      cents: 0,
      clarity,
      rms: 0.12,
      ch1Rms: 0.12,
      ch2Rms: 0,
      now,
    });
    tracker.push(makeSample(57, 100));
    tracker.push(makeSample(57.05, 125));
    const glitched = tracker.push(makeSample(69, 150, 0.7));
    expect(glitched.midi).toBe(57);
  });

  it("scores SingStar accuracy, phrase streak multiplier, octave-free mode, and intonation bias", () => {
    expect(pitchErrorCents(59.9, 60, false)).toBeCloseTo(-10, 5);
    expect(pitchErrorCents(48.1, 60, true)).toBeCloseTo(10, 5);
    expect(classifyCents(18, "standard")).toBe("perfect");
    expect(classifyCents(35, "standard")).toBe("great");
    expect(classifyCents(60, "standard")).toBe("good");
    expect(classifyCents(110, "standard")).toBe("miss");

    const targets = [
      { midi: 60, notes: [0], bar: 0, slot: 0, t: 0, dur: 2, lyric: "First" },
      { midi: 64, notes: [1], bar: 0, slot: 0, t: 2, dur: 2, lyric: "line" },
      { midi: 67, notes: [2], bar: 2, slot: 2, t: 8, dur: 2, lyric: "Se-" },
      { midi: 65, notes: [3], bar: 2, slot: 2, t: 10, dur: 2, lyric: "cond" },
    ];
    const phrases = [
      { index: 0, startBeat: 0, endBeat: 4, firstTarget: 0, lastTarget: 1, barStart: 1, barEnd: 1, section: "Verse", text: "First line", noteIndices: [0, 1] },
      { index: 1, startBeat: 8, endBeat: 12, firstTarget: 2, lastTarget: 3, barStart: 3, barEnd: 3, section: "Verse", text: "Second", noteIndices: [2, 3] },
    ];

    const scorer = new VocalScorer(targets, phrases, "standard", false);
    const sampleOf = (midiFloat: number): VocalSample => ({
      voiced: true,
      frequency: 440 * Math.pow(2, (midiFloat - 69) / 12),
      midiFloat,
      midi: Math.round(midiFloat),
      cents: 0,
      clarity: 0.9,
      rms: 0.12,
      ch1Rms: 0.12,
      ch2Rms: 0,
      now: 0,
    });

    // Sing phrase 1 dead-on (+5 cents)
    for (let b = 0.05; b < 4; b += 0.2) {
      const targetMidi = b < 2 ? 60 : 64;
      scorer.step(b, 0.2, sampleOf(targetMidi + 0.05));
    }
    const p1Event = scorer.step(4.2, 0.2, sampleOf(64)).phraseEvent;
    expect(p1Event?.verdict).toBe("perfect");
    expect(scorer.streak).toBe(1);
    expect(scorer.noteStates[0].fill).toBeGreaterThan(0.8);

    // Sing phrase 2 flat by 120 cents (off pitch)
    for (let b = 8.1; b < 12; b += 0.2) {
      const targetMidi = b < 10 ? 67 : 65;
      scorer.step(b, 0.2, sampleOf(targetMidi - 1.2));
    }
    const summary = scorer.finish(14);
    expect(summary.score).toBeGreaterThan(4000);
    expect(summary.score).toBeLessThan(7000);
    expect(summary.maxStreak).toBe(1);
    expect(summary.weakestPhrases[0]?.phraseIndex).toBe(1);
    expect(summary.avgCents).not.toBeNull();
    expect(summary.avgCents!).toBeLessThan(0);
  });

  it("mounts SingRoom with 2i2 channel selection, transpose, and judge controls", async () => {
    const { input } = fakeInput({ status: "listening" });
    const onClose = vi.fn();

    activeHost = document.createElement("div");
    document.body.appendChild(activeHost);
    activeRoot = createRoot(activeHost);

    await act(async () => {
      activeRoot!.render(<SingRoom input={input} onClose={onClose} />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(activeHost.querySelector('select[aria-label="Choose song to sing"]')).toBeTruthy();

    // 2i2 channel selection persists & toggles cleanly
    const buttons = [...activeHost.querySelectorAll("button")];
    const ch1Btn = buttons.find((b) => b.textContent?.trim() === "Ch 1");
    expect(ch1Btn).toBeTruthy();
    await act(async () => { ch1Btn!.click(); });
    expect(ch1Btn!.getAttribute("aria-pressed")).toBe("true");

    // Transpose and strictness controls respond cleanly
    const upBtn = activeHost.querySelector('button[aria-label="Transpose up"]') as HTMLButtonElement | null;
    expect(upBtn).toBeTruthy();
    await act(async () => { upBtn!.click(); });
    expect(activeHost.textContent).toContain("+1 st");

    const strictBtn = [...activeHost.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Strict");
    expect(strictBtn).toBeTruthy();
    await act(async () => { strictBtn!.click(); });
    expect(strictBtn!.getAttribute("aria-pressed")).toBe("true");
  });
});
