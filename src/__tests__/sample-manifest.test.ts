import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { DRUM_SPRITES, PITCHED_SPRITES, SPRITE_PATHS } from "../audio/spriteManifest";

it("has a recording within two semitones of every note the parts play, in every layer, and none overlapping", () => {
  const range = { "guitar-steel": [40, 76], "guitar-nylon": [40, 76], piano: [48, 84], bass: [28, 55] } as const;
  for (const [bank, [low, high]] of Object.entries(range)) {
    const clips = PITCHED_SPRITES[bank as keyof typeof range];
    for (const layer of new Set(clips.map((clip) => clip.layer))) {
      const midis = clips.filter((clip) => clip.layer === layer).map((clip) => clip.midi);
      for (let midi = low; midi <= high; midi++) expect(Math.min(...midis.map((have) => Math.abs(have - midi))), `${bank} ${layer} ${midi}`).toBeLessThanOrEqual(2);
    }
    const order = [...clips].sort((a, b) => a.start - b.start);
    order.slice(1).forEach((clip, i) => expect(clip.start).toBeGreaterThanOrEqual(order[i].start + order[i].dur));
    // Stored at -1.5 dBFS: above 1.35 a single note would hit the master's limiter on its own
    for (const clip of clips) expect(clip.gain > 0.1 && clip.gain <= 1.35, `${bank} ${clip.id} ${clip.gain}`).toBe(true);
  }
  for (const kind of ["kick", "hat", "hatSoft", "ride", "rim", "shaker"]) {
    const takes = DRUM_SPRITES.filter((clip) => clip.kind === kind);
    expect(takes.length, kind).toBeGreaterThan(1);
    expect(Math.max(...takes.map((clip) => clip.gain)) / Math.min(...takes.map((clip) => clip.gain)), kind).toBeLessThan(1.3);
    for (const clip of takes) expect(clip.gain).toBeLessThanOrEqual(1.35);
  }
});

it("names every recording by its content, so an older copy a browser kept is not cut up by the new list", () => {
  for (const path of Object.values(SPRITE_PATHS)) {
    const [file, mark] = path.split("?v=");
    expect(createHash("sha256").update(readFileSync(`public/${file}`)).digest("hex").slice(0, 8), file).toBe(mark);
  }
});
