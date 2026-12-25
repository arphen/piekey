// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { gpifToMusicXml, inferKeyFromChords } from "../tunes/guitarpro";
import { parseMusicXml } from "../tunes/musicxml";
import { buildTimeline } from "../tunes/order";
import { buildDeck } from "../song/deck";

const SAMPLE_GPIF = `<?xml version="1.0" encoding="utf-8"?>
<GPIF>
  <GPVersion>8.1.3</GPVersion>
  <Score>
    <Title>Campfire Study</Title>
    <Artist>Test Artist</Artist>
  </Score>
  <MasterTrack>
    <Automations>
      <Automation>
        <Type>Tempo</Type>
        <Bar>0</Bar>
        <Value>92 2</Value>
      </Automation>
      <Automation>
        <Type>Tempo</Type>
        <Bar>1</Bar>
        <Value>104 2</Value>
      </Automation>
    </Automations>
  </MasterTrack>
  <Tracks>
    <Track id="0">
      <Name>Drums</Name>
      <InstrumentSet><Type>drumKit</Type></InstrumentSet>
      <Properties><Property name="Tuning"><Pitches>0 0 0 0 0 0</Pitches></Property></Properties>
    </Track>
    <Track id="1">
      <Name>Lead Vocals</Name>
      <InstrumentSet><Type>voice</Type></InstrumentSet>
      <Lyrics>
        <Line>
          <Text>Hel-lo camp-fire</Text>
          <Offset>0</Offset>
        </Line>
      </Lyrics>
    </Track>
    <Track id="2">
      <Name>Acoustic Guitar</Name>
      <InstrumentSet><Type>steelGuitar</Type></InstrumentSet>
      <Properties>
        <Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property>
        <Property name="DiagramCollection">
          <Items>
            <Item id="0" name="Am" />
            <Item id="1" name="C/G" />
          </Items>
        </Property>
      </Properties>
    </Track>
  </Tracks>
  <MasterBars>
    <MasterBar>
      <Key><AccidentalCount>0</AccidentalCount><Mode>Minor</Mode></Key>
      <Time>4/4</Time>
      <Section><Text>Intro</Text></Section>
      <Bars>0 10 20</Bars>
    </MasterBar>
    <MasterBar>
      <Key><AccidentalCount>0</AccidentalCount><Mode>Minor</Mode></Key>
      <Time>4/4</Time>
      <Section><Text>Verse 1</Text></Section>
      <Bars>1 11 21</Bars>
    </MasterBar>
  </MasterBars>
  <Bars>
    <Bar id="0"><Voices>0 -1</Voices></Bar>
    <Bar id="1"><Voices>0 -1</Voices></Bar>
    <Bar id="10"><Voices>10 -1</Voices></Bar>
    <Bar id="11"><Voices>11 -1</Voices></Bar>
    <Bar id="20"><Voices>20 -1</Voices></Bar>
    <Bar id="21"><Voices>21 -1</Voices></Bar>
  </Bars>
  <Voices>
    <Voice id="0"><Beats>0</Beats></Voice>
    <Voice id="10"><Beats>10 11</Beats></Voice>
    <Voice id="11"><Beats>12 13</Beats></Voice>
    <Voice id="20"><Beats>20 21</Beats></Voice>
    <Voice id="21"><Beats>22</Beats></Voice>
  </Voices>
  <Beats>
    <Beat id="0"><Rhythm ref="0" /><Notes>0</Notes></Beat>
    <Beat id="10"><Rhythm ref="1" /><Notes>10</Notes></Beat>
    <Beat id="11"><Rhythm ref="1" /><Notes>11</Notes></Beat>
    <Beat id="12"><Rhythm ref="1" /><Notes>12</Notes></Beat>
    <Beat id="13"><Rhythm ref="1" /><Notes>13</Notes></Beat>
    <Beat id="20"><Rhythm ref="1" /><Chord>0</Chord><Notes>20</Notes></Beat>
    <Beat id="21"><Rhythm ref="1" /><Notes>21</Notes></Beat>
    <Beat id="22"><Rhythm ref="0" /><Chord>1</Chord><Notes>22</Notes></Beat>
  </Beats>
  <Notes>
    <Note id="0"><Properties><Property name="Midi"><Number>36</Number></Property></Properties></Note>
    <Note id="10"><Properties><Property name="Midi"><Number>60</Number></Property></Properties></Note>
    <Note id="11"><Properties><Property name="Midi"><Number>62</Number></Property></Properties></Note>
    <Note id="12"><Properties><Property name="Midi"><Number>64</Number></Property></Properties></Note>
    <Note id="13"><Properties><Property name="Midi"><Number>65</Number></Property></Properties></Note>
    <Note id="20">
      <Properties>
        <Property name="Midi"><Number>60</Number></Property>
        <Property name="String"><String>4</String></Property>
        <Property name="Fret"><Fret>1</Fret></Property>
      </Properties>
    </Note>
    <Note id="21">
      <Properties>
        <Property name="Midi"><Number>64</Number></Property>
        <Property name="String"><String>5</String></Property>
        <Property name="Fret"><Fret>0</Fret></Property>
      </Properties>
    </Note>
    <Note id="22">
      <Properties>
        <Property name="Midi"><Number>67</Number></Property>
        <Property name="String"><String>5</String></Property>
        <Property name="Fret"><Fret>3</Fret></Property>
      </Properties>
    </Note>
  </Notes>
  <Rhythms>
    <Rhythm id="0"><NoteValue>Whole</NoteValue></Rhythm>
    <Rhythm id="1"><NoteValue>Half</NoteValue></Rhythm>
  </Rhythms>
</GPIF>`;

describe("gpifToMusicXml", () => {
  it("converts GP7/8 tracks, fingerings, chords, sections, tempos and vocal lyrics into parseable MusicXML", () => {
    const xml = gpifToMusicXml(SAMPLE_GPIF, "Fallback");
    const sheet = parseMusicXml(xml, "Fallback");

    expect(sheet.title).toBe("Campfire Study");
    expect(sheet.composer).toBe("Test Artist");
    expect(sheet.tempo).toBe(92);
    expect(sheet.keySignature).toBe("Am");
    expect(sheet.bars).toHaveLength(2);

    // Drums are dropped; Acoustic Guitar is ordered ahead of Lead Vocals
    expect(sheet.source?.parts.map((p) => p.name)).toEqual(["Acoustic Guitar", "Lead Vocals"]);
    expect(sheet.source?.partName).toBe("Acoustic Guitar");

    // Exact guitar string/fret preserved (GP string 4 = B string = index 1; GP string 5 = high E = index 0)
    expect(sheet.bars[0].notes[0].midi).toBe(60);
    expect(sheet.bars[0].notes[0].string).toBe(1);
    expect(sheet.bars[0].notes[0].fret).toBe(1);
    expect(sheet.bars[0].notes[1].midi).toBe(64);
    expect(sheet.bars[0].notes[1].string).toBe(0);
    expect(sheet.bars[0].notes[1].fret).toBe(0);

    // Sections, tempos, chord symbols and vocal lyrics (available even while Guitar is active)
    expect(sheet.bars[0].section).toBe("Intro");
    expect(sheet.bars[1].section).toBe("Verse 1");
    expect(sheet.bars[1].tempo).toBe(104);
    expect(sheet.bars[0].chordSymbols).toEqual(["Am"]);
    expect(sheet.bars[1].chordSymbols).toEqual(["C/G"]);
    expect(sheet.bars[0].lyrics).toBe("Hello");
    expect(sheet.bars[1].lyrics).toBe("campfire");

    // Switching to Lead Vocals part works and keeps chord symbols
    const vocalPart = sheet.source!.parts[1];
    const vocalSheet = parseMusicXml(xml, "Fallback", { partId: vocalPart.id });
    expect(vocalSheet.bars[0].notes.map((n) => n.midi)).toEqual([60, 62]);
    expect(vocalSheet.bars[0].chordSymbols).toEqual(["Am"]);
    expect(vocalSheet.bars[1].chordSymbols).toEqual(["C/G"]);

    // Full downstream pipeline (timeline + deck) succeeds
    const tl = buildTimeline(sheet);
    const deck = buildDeck(sheet, tl);
    expect(deck.cards.length).toBeGreaterThan(0);
  });

  it("rejects non-GPIF XML cleanly", () => {
    expect(() => gpifToMusicXml("<score-partwise/>")).toThrow(/GP7\/8/i);
  });

  it("extracts standard, Drop D, Eb Standard, custom tunings, and capo per part into MusicXML", () => {
    const makeTrackXml = (tuning: string, capoXml = "", extraNote = '<Property name="Midi"><Number>50</Number></Property>') => `<?xml version="1.0" encoding="utf-8"?>
<GPIF>
  <Score><Title>Tuning Study</Title></Score>
  <Tracks>
    <Track id="0">
      <Name>Rhythm Guitar</Name>
      <InstrumentSet><Type>steelGuitar</Type></InstrumentSet>
      <Properties>
        <Property name="Tuning"><Pitches>${tuning}</Pitches></Property>
        ${capoXml}
        <Property name="DiagramCollection"><Items><Item id="0" name="D"/></Items></Property>
      </Properties>
    </Track>
    <Track id="1">
      <Name>Second Guitar</Name>
      <InstrumentSet><Type>electricGuitar</Type></InstrumentSet>
      <Properties>
        <Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property>
      </Properties>
    </Track>
  </Tracks>
  <MasterBars>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Major</Mode></Key><Time>4/4</Time><Bars>0 1</Bars></MasterBar>
  </MasterBars>
  <Bars>
    <Bar id="0"><Voices>0 -1</Voices></Bar>
    <Bar id="1"><Voices>1 -1</Voices></Bar>
  </Bars>
  <Voices>
    <Voice id="0"><Beats>0</Beats></Voice>
    <Voice id="1"><Beats>1</Beats></Voice>
  </Voices>
  <Beats>
    <Beat id="0"><Rhythm ref="0"/><Chord>0</Chord><Notes>0</Notes></Beat>
    <Beat id="1"><Rhythm ref="0"/><Notes>1</Notes></Beat>
  </Beats>
  <Notes>
    <Note id="0"><Properties>${extraNote}</Properties></Note>
    <Note id="1"><Properties><Property name="Midi"><Number>64</Number></Property></Properties></Note>
  </Notes>
  <Rhythms><Rhythm id="0"><NoteValue>Whole</NoteValue></Rhythm></Rhythms>
</GPIF>`;

    // Standard tuning: no capo, no tuning warning
    const stdSheet = parseMusicXml(gpifToMusicXml(makeTrackXml("40 45 50 55 59 64")));
    expect(stdSheet.source?.tuning).toBe("Standard");
    expect(stdSheet.source?.capo).toBeUndefined();
    expect(stdSheet.source?.isStandardTuning).toBe(true);
    expect(stdSheet.source?.warnings).toEqual([]);

    // Drop D + CapoFret 2
    const dropDCapo = parseMusicXml(
      gpifToMusicXml(makeTrackXml("38 45 50 55 59 64", '<Property name="CapoFret"><Fret>2</Fret></Property>')),
    );
    expect(dropDCapo.source?.tuning).toBe("Drop D");
    expect(dropDCapo.source?.capo).toBe(2);
    expect(dropDCapo.source?.isStandardTuning).toBe(false);
    expect(dropDCapo.source?.warnings).toContain("Tuning: Drop D (Capo 2)");

    // Second part stays Standard with no capo
    const secondPart = parseMusicXml(
      gpifToMusicXml(makeTrackXml("38 45 50 55 59 64", '<Property name="CapoFret"><Fret>2</Fret></Property>')),
      "Fallback",
      { partId: "P2" },
    );
    expect(secondPart.source?.tuning).toBe("Standard");
    expect(secondPart.source?.capo).toBeUndefined();
    expect(secondPart.source?.isStandardTuning).toBe(true);

    // Eb Standard + <Staves><Staff><Capo> fallback
    const ebXml = makeTrackXml("39 44 49 54 58 63").replace(
      "</Properties>",
      "</Properties><Staves><Staff><Capo>3</Capo></Staff></Staves>",
    );
    const ebSheet = parseMusicXml(gpifToMusicXml(ebXml));
    expect(ebSheet.source?.tuning).toBe("Eb Standard");
    expect(ebSheet.source?.capo).toBe(3);
    expect(ebSheet.source?.isStandardTuning).toBe(false);
    expect(ebSheet.source?.warnings).toContain("Tuning: Eb Standard (Capo 3)");

    // Other common & custom 6-string tunings
    const cases: [string, string][] = [
      ["38 43 48 53 57 62", "D Standard"],
      ["36 41 46 51 55 60", "C Standard"],
      ["37 44 49 54 58 63", "Drop Db"],
      ["36 43 48 53 57 62", "Drop C"],
      ["38 43 50 55 59 62", "Open G"],
      ["38 45 50 54 57 62", "Open D"],
      ["38 45 50 55 57 62", "DADGAD"],
      ["40 45 50 55 59 62", "E A D G B D"],
    ];
    for (const [pitches, expected] of cases) {
      const sheet = parseMusicXml(gpifToMusicXml(makeTrackXml(pitches)));
      expect(sheet.source?.tuning).toBe(expected);
      expect(sheet.source?.isStandardTuning).toBe(false);
      expect(sheet.source?.warnings).toContain(`Tuning: ${expected}`);
    }

    // Note MIDI fallback when <Property name="Midi"> is omitted (String=0 low D=38, Fret=2, Capo=2 => 42)
    const noMidiSheet = parseMusicXml(
      gpifToMusicXml(
        makeTrackXml(
          "38 45 50 55 59 64",
          '<Property name="CapoFret"><Fret>2</Fret></Property>',
          '<Property name="String"><String>0</String></Property><Property name="Fret"><Fret>2</Fret></Property>',
        ),
      ),
    );
    expect(noMidiSheet.bars[0].notes[0].midi).toBe(42);
  });

  it("infers deduplicated chord symbols from polyphonic guitar tracks when DiagramCollection is absent", () => {
    const buildStrumGpif = (withDiagram: boolean) => `<?xml version="1.0" encoding="utf-8"?>
<GPIF>
  <Score><Title>Strum Study</Title></Score>
  <Tracks>
    <Track id="0">
      <Name>Lead Guitar</Name>
      <InstrumentSet><Type>electricGuitar</Type></InstrumentSet>
      <Properties><Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property></Properties>
    </Track>
    <Track id="1">
      <Name>Rhythm Guitar</Name>
      <InstrumentSet><Type>steelGuitar</Type></InstrumentSet>
      <Properties>
        <Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property>
        ${withDiagram ? '<Property name="DiagramCollection"><Items><Item id="0" name="Dm7"/></Items></Property>' : ""}
      </Properties>
    </Track>
  </Tracks>
  <MasterBars>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Minor</Mode></Key><Time>4/4</Time><Bars>0 10</Bars></MasterBar>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Minor</Mode></Key><Time>4/4</Time><Bars>1 11</Bars></MasterBar>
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
    <Voice id="11"><Beats>14 15 16 17</Beats></Voice>
  </Voices>
  <Beats>
    <Beat id="0"><Rhythm ref="0"/><Notes>0</Notes></Beat>
    <Beat id="1"><Rhythm ref="0"/><Notes>0</Notes></Beat>
    <Beat id="10"><Rhythm ref="1"/><Notes>10 11 12 13</Notes></Beat>
    <Beat id="11"><Rhythm ref="1"/><Notes>10 11 12 13</Notes></Beat>
    <Beat id="12"><Rhythm ref="1"/><Notes>10 11 12 13</Notes></Beat>
    <Beat id="13"><Rhythm ref="1"/><Notes>10 11 12 13</Notes></Beat>
    <Beat id="14"><Rhythm ref="1"/>${withDiagram ? "<Chord>0</Chord>" : ""}<Notes>10 11 12 13</Notes></Beat>
    <Beat id="15"><Rhythm ref="1"/><Notes>10 11 12 13</Notes></Beat>
    <Beat id="16"><Rhythm ref="1"/><Notes>20 21 22 23</Notes></Beat>
    <Beat id="17"><Rhythm ref="1"/><Notes>20 21 22 23</Notes></Beat>
  </Beats>
  <Notes>
    <Note id="0"><Properties><Property name="Midi"><Number>69</Number></Property></Properties></Note>
    <!-- Am voicing: A2(45), E3(52), A3(57), C4(60) -->
    <Note id="10"><Properties><Property name="Midi"><Number>45</Number></Property></Properties></Note>
    <Note id="11"><Properties><Property name="Midi"><Number>52</Number></Property></Properties></Note>
    <Note id="12"><Properties><Property name="Midi"><Number>57</Number></Property></Properties></Note>
    <Note id="13"><Properties><Property name="Midi"><Number>60</Number></Property></Properties></Note>
    <!-- C voicing: C3(48), E3(52), G3(55), C4(60) -->
    <Note id="20"><Properties><Property name="Midi"><Number>48</Number></Property></Properties></Note>
    <Note id="21"><Properties><Property name="Midi"><Number>52</Number></Property></Properties></Note>
    <Note id="22"><Properties><Property name="Midi"><Number>55</Number></Property></Properties></Note>
    <Note id="23"><Properties><Property name="Midi"><Number>60</Number></Property></Properties></Note>
  </Notes>
  <Rhythms>
    <Rhythm id="0"><NoteValue>Whole</NoteValue></Rhythm>
    <Rhythm id="1"><NoteValue>Quarter</NoteValue></Rhythm>
  </Rhythms>
</GPIF>`;

    // Without DiagramCollection: infers Am in bar 0 (once, not 4x) and C on beat 3 of bar 1
    const inferredXml = gpifToMusicXml(buildStrumGpif(false));
    expect(inferredXml).toContain("<harmony>");
    const inferredSheet = parseMusicXml(inferredXml);
    expect(inferredSheet.source?.hasChords).toBe(true);
    expect(inferredSheet.bars[0].chordSymbols).toEqual(["Am"]);
    expect(inferredSheet.bars[0].chordBeats).toEqual([0]);
    expect(inferredSheet.bars[1].chordSymbols).toEqual(["C"]);
    expect(inferredSheet.bars[1].chordBeats).toEqual([2]);

    // With explicit DiagramCollection: explicit chord wins and inference is skipped
    const explicitXml = gpifToMusicXml(buildStrumGpif(true));
    const explicitSheet = parseMusicXml(explicitXml);
    expect(explicitSheet.bars[0].chordSymbols).toEqual([]);
    expect(explicitSheet.bars[1].chordSymbols).toEqual(["Dm7"]);
    expect(explicitSheet.bars[1].chordBeats).toEqual([0]);
  });

  it("infers key signature from chords on default-C GP files, respells flats, and auto-fits octave-high non-guitar tracks", () => {
    expect(inferKeyFromChords(["Dm", "Gm", "A#", "A", "Dm"])).toEqual({ fifths: -1, mode: "minor" });
    expect(inferKeyFromChords(["E", "B", "A", "E"])).toEqual({ fifths: 4, mode: "major" });
    expect(inferKeyFromChords(["Am", "E/G#", "C/G", "D/F#", "Fmaj7", "G", "Am"])).toEqual({ fifths: 0, mode: "minor" });

    const gpif = `<?xml version="1.0" encoding="utf-8"?>
<GPIF>
  <Score><Title>Back to Black</Title><Artist>Amy Winehouse</Artist></Score>
  <Tracks>
    <Track id="0">
      <Name>Electric Guitar</Name>
      <InstrumentSet><Type>electricGuitar</Type></InstrumentSet>
      <Properties>
        <Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property>
        <Property name="DiagramCollection"><Items>
          <Item id="0" name="Dm"/><Item id="1" name="Gm"/><Item id="2" name="A#"/><Item id="3" name="A"/>
        </Items></Property>
      </Properties>
    </Track>
    <Track id="1">
      <Name>Vocals</Name>
      <InstrumentSet><Type>leadSynthesizer</Type></InstrumentSet>
      <Properties><Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property></Properties>
    </Track>
  </Tracks>
  <MasterBars>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Major</Mode></Key><Time>4/4</Time><Bars>0 4</Bars></MasterBar>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Major</Mode></Key><Time>4/4</Time><Bars>1 5</Bars></MasterBar>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Major</Mode></Key><Time>4/4</Time><Bars>2 6</Bars></MasterBar>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Major</Mode></Key><Time>4/4</Time><Bars>3 7</Bars></MasterBar>
  </MasterBars>
  <Bars>
    <Bar id="0"><Voices>0 -1</Voices></Bar><Bar id="1"><Voices>1 -1</Voices></Bar>
    <Bar id="2"><Voices>2 -1</Voices></Bar><Bar id="3"><Voices>3 -1</Voices></Bar>
    <Bar id="4"><Voices>4 -1</Voices></Bar><Bar id="5"><Voices>5 -1</Voices></Bar>
    <Bar id="6"><Voices>6 -1</Voices></Bar><Bar id="7"><Voices>7 -1</Voices></Bar>
  </Bars>
  <Voices>
    <Voice id="0"><Beats>0</Beats></Voice><Voice id="1"><Beats>1</Beats></Voice>
    <Voice id="2"><Beats>2</Beats></Voice><Voice id="3"><Beats>3</Beats></Voice>
    <Voice id="4"><Beats>4</Beats></Voice><Voice id="5"><Beats>5</Beats></Voice>
    <Voice id="6"><Beats>6</Beats></Voice><Voice id="7"><Beats>7</Beats></Voice>
  </Voices>
  <Beats>
    <Beat id="0"><Rhythm ref="0"/><Chord>0</Chord><Notes>0</Notes></Beat>
    <Beat id="1"><Rhythm ref="0"/><Chord>1</Chord><Notes>0</Notes></Beat>
    <Beat id="2"><Rhythm ref="0"/><Chord>2</Chord><Notes>0</Notes></Beat>
    <Beat id="3"><Rhythm ref="0"/><Chord>3</Chord><Notes>0</Notes></Beat>
    <Beat id="4"><Rhythm ref="0"/><Notes>10</Notes></Beat>
    <Beat id="5"><Rhythm ref="0"/><Notes>11</Notes></Beat>
    <Beat id="6"><Rhythm ref="0"/><Notes>12</Notes></Beat>
    <Beat id="7"><Rhythm ref="0"/><Notes>10</Notes></Beat>
  </Beats>
  <Notes>
    <!-- Guitar note stays at exact sounding pitch (D4 = 62) -->
    <Note id="0"><Properties><Property name="Midi"><Number>62</Number></Property><Property name="String"><Number>4</Number></Property><Property name="Fret"><Fret>3</Fret></Property></Properties></Note>
    <!-- Vocals tabbed an octave high: D5(74), G5(79), G4(67) -->
    <Note id="10"><Properties><Property name="Midi"><Number>74</Number></Property></Properties></Note>
    <Note id="11"><Properties><Property name="Midi"><Number>79</Number></Property></Properties></Note>
    <Note id="12"><Properties><Property name="Midi"><Number>67</Number></Property></Properties></Note>
  </Notes>
  <Rhythms><Rhythm id="0"><NoteValue>Whole</NoteValue></Rhythm></Rhythms>
</GPIF>`;

    const xml = gpifToMusicXml(gpif);
    const guitar = parseMusicXml(xml);
    expect(guitar.keySignature).toBe("Dm");
    expect(guitar.bars.map((b) => b.chordSymbols[0])).toEqual(["Dm", "Gm", "Bb", "A"]);
    expect(guitar.bars[0].notes[0].midi).toBe(62);

    // Non-guitar Vocals track auto-shifted -12 from G4-G5 (67-79) down to G3-G4 (55-67)
    const vocals = parseMusicXml(xml, "Back to Black", { partId: "P2" });
    expect(vocals.source?.range).toEqual([55, 67]);
  });

  it("infers key signature from melody pitches on chordless default-C GP files and spells flats cleanly", () => {
    const gpif = `<?xml version="1.0" encoding="utf-8"?>
<GPIF>
  <Score><Title>C Minor Riff</Title></Score>
  <Tracks>
    <Track id="0">
      <Name>Lead Guitar</Name>
      <InstrumentSet><Type>electricGuitar</Type></InstrumentSet>
      <Properties><Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property></Properties>
    </Track>
  </Tracks>
  <MasterBars>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Major</Mode></Key><Time>4/4</Time><Bars>0</Bars></MasterBar>
    <MasterBar><Key><AccidentalCount>0</AccidentalCount><Mode>Major</Mode></Key><Time>4/4</Time><Bars>1</Bars></MasterBar>
  </MasterBars>
  <Bars>
    <Bar id="0"><Voices>0 -1</Voices></Bar>
    <Bar id="1"><Voices>1 -1</Voices></Bar>
  </Bars>
  <Voices>
    <Voice id="0"><Beats>0 1 2 3</Beats></Voice>
    <Voice id="1"><Beats>4 5 6 7</Beats></Voice>
  </Voices>
  <Beats>
    <Beat id="0"><Rhythm ref="0"/><Notes>0</Notes></Beat>
    <Beat id="1"><Rhythm ref="0"/><Notes>1</Notes></Beat>
    <Beat id="2"><Rhythm ref="0"/><Notes>2</Notes></Beat>
    <Beat id="3"><Rhythm ref="0"/><Notes>4</Notes></Beat>
    <Beat id="4"><Rhythm ref="0"/><Notes>1</Notes></Beat>
    <Beat id="5"><Rhythm ref="0"/><Notes>2</Notes></Beat>
    <Beat id="6"><Rhythm ref="0"/><Notes>3</Notes></Beat>
    <Beat id="7"><Rhythm ref="0"/><Notes>0</Notes></Beat>
  </Beats>
  <Notes>
    <!-- C4(60), Ab3(56), G3(55), Bb3(58), Eb4(63) -->
    <Note id="0"><Properties><Property name="Midi"><Number>60</Number></Property></Properties></Note>
    <Note id="1"><Properties><Property name="Midi"><Number>56</Number></Property></Properties></Note>
    <Note id="2"><Properties><Property name="Midi"><Number>55</Number></Property></Properties></Note>
    <Note id="3"><Properties><Property name="Midi"><Number>58</Number></Property></Properties></Note>
    <Note id="4"><Properties><Property name="Midi"><Number>63</Number></Property></Properties></Note>
  </Notes>
  <Rhythms><Rhythm id="0"><NoteValue>Quarter</NoteValue></Rhythm></Rhythms>
</GPIF>`;

    const xml = gpifToMusicXml(gpif);
    const sheet = parseMusicXml(xml);
    expect(sheet.keySignature).toBe("Cm");
    expect(sheet.bars.flatMap((b) => b.notes.map((n) => n.vexKey))).toEqual(["c/5", "ab/4", "g/4", "eb/5", "ab/4", "g/4", "bb/4", "c/5"]);
  });

  it("draws an ending of several bars as one bracket", () => {
    const bar = (bars: string, extra = "") => `<MasterBar><Time>4/4</Time>${extra}<Bars>${bars}</Bars></MasterBar>`;
    const first = "<AlternateEndings>1</AlternateEndings>", last = "<AlternateEndings>2</AlternateEndings>";
    const back = '<Repeat start="false" end="true" count="2"/>';
    const xml = gpifToMusicXml(SAMPLE_GPIF.replace(/<MasterBars>[\s\S]*<\/MasterBars>/, `<MasterBars>${bar("0 10 20", '<Repeat start="true" end="false" count="0"/>')}${bar("1 11 21", first)}${bar("0 10 20", first + back)}${bar("1 11 21", last)}${bar("0 10 20", last)}</MasterBars>`));
    const sheet = parseMusicXml(xml, "Endings");
    expect(sheet.bars.map((b) => b.volta && [b.volta.numbers, Boolean(b.volta.begin), Boolean(b.volta.end)])).toEqual([
      undefined, [[1], true, false], [[1], false, true], [[2], true, false], [[2], false, true],
    ]);
    expect(buildTimeline(sheet).slots.map((s) => s.bar)).toEqual([0, 1, 2, 0, 3, 4]);
  });
});
