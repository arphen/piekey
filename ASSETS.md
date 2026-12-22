# Content and asset provenance

Project-owned code, documentation, original music and visual assets are licensed under the
[GNU Affero General Public License version 3 only](LICENSE), SPDX identifier `AGPL-3.0-only`.

| Material | Provenance | License scope |
| --- | --- | --- |
| `src/assets/water-texture.webp`, `src/assets/leaf-texture.webp` | Derived from original photographs owned by the project owner. | AGPL-3.0-only, included with the project. |
| `src/assets/pond-swirl.webp`, `src/assets/pond-marble.webp`, `src/assets/pond-neon.webp`, `src/assets/pond-bands.webp`, `src/assets/pond-abyss.webp`, `src/assets/pond-bloom.webp`, `src/assets/pond-current.webp` | Derived from original pond photographs owned by the project owner (the same series as the water texture): cropped, scaled to 960×1280, lightly denoised. | AGPL-3.0-only, included with the project. |
| Instrument dial in `src/components/PracticeAtmosphere.tsx`, spiral algae-morph shader in `src/components/RenderedWater.tsx` and interactive shell backdrop in `src/components/AbyssalWater.tsx` and `src/components/abyssal/` | Original project SVG, WebGL spiral-morph shaders and a fluid lagoon written from the published stable-fluids method (Stam, 1999; GPU Gems ch. 38), reusing the existing `pond-*.webp` and `water-texture.webp` photographs above; no third-party rendering assets, code or textures added. | AGPL-3.0-only. |
| Living pool shaders and engine in `src/pool/engine/` | Original project code written from the published stable-fluids method (Stam, 1999; GPU Gems ch. 38); no third-party shader code. Floating leaves reuse regions of the existing `water-texture.webp`; the pond turns between it and the `pond-*.webp` photographs above. | AGPL-3.0-only. |
| `public/icon.svg` and its PNG exports | Original project fretboard icon. | AGPL-3.0-only. |
| First Steps in `src/tunes/starter.ts` | Original eight-bar C major melody and separated two-beat guitar-chord accompaniment written for this app; no third-party score or recording used. | AGPL-3.0-only, including the downloadable score. |
| Blue Hour in `src/tunes/demos/blue-hour.musicxml` | Original 12-bar C jazz-blues melody and articulated three-note guitar shell accompaniment composed for this app; no third-party transcription, arrangement or recording used. | AGPL-3.0-only, including the downloadable score. |
| Study cues in `src/tunes/demos.ts` | Project-authored purpose, starting assumptions, optional fingering, listening cue, shorter entry and transfer task for each bundled arrangement. Source-reviewed; physical playability, recorded demonstration and teaching effectiveness are not yet play-tested. | AGPL-3.0-only. |
| Classical/traditional melodies (`KNOWN`) in `src/song/reading.ts` | Public-domain melodies, represented by the project's scale-degree/rhythm encoding. | The project encoding is AGPL-3.0-only; the underlying public-domain music remains public domain. |
| Classical motif library (`MOTIFS`) in `src/song/reading.ts` | Openings of five public-domain classical works — Beethoven Symphony No. 5, Mozart Symphony No. 40, Mozart *Rondo alla turca*, Haydn *Surprise* Symphony, and Dvořák *New World* Symphony Largo — transcribed originally as scale degrees for this project. | The project encoding is AGPL-3.0-only; the underlying public-domain compositions remain public domain. |
| `src/assets/fonts/*.woff2` | Unmodified Google Fonts web subsets: Fraunces v38, Inter v20 and JetBrains Mono v24; Latin and extended Latin. See `notices/font-assets.json` for exact URLs and hashes. | SIL Open Font License 1.1; separate copyright/OFL texts in `notices/fonts/google/`. |
| `public/audio/guitar-steel.mp3`, `public/audio/guitar-nylon.mp3`, `public/audio/piano.mp3` | Multi-sampled acoustic steel guitar, classical nylon guitar, and upright piano sprites compiled from Meta Open Sound (`facebookincubator/Meta-open-sound` @ `514c926e`). | CC0 1.0 Universal (Public Domain); full text in `notices/samples/CC0-1.0.txt`. |
| `public/audio/bass.mp3` | Multi-sampled fingered bass sprite compiled from FreePats Electric Bass Guitar YR (`freepats/electric-bass-YR` @ `8dcb7ea9`). | CC0 1.0 Universal (Public Domain); full text in `notices/samples/CC0-1.0.txt`. |
| `public/audio/drums.mp3` | Round-robin acoustic percussion sprite (cajon/bass kick, hi-hat, ride cymbal, cross-stick rim, shaker) compiled from Versilian Community Sample Library (`sgossner/VCSL` @ `c1ea7bcc`). | CC0 1.0 Universal (Public Domain); full text in `notices/samples/CC0-1.0.txt`. |
| `public/audio/whispers.mp3` | Soft breathy note-name and musical-landing whisper voice sprite synthesized locally with Kokoro-82M (`hexgrad/Kokoro-82M` / `mlx-community/Kokoro-82M-bf16`, voice `af_nicole`), normalized and EQ-filtered for intimate playback. | Kokoro-82M model is Apache-2.0; synthesized audio output included with the project. |

Third-party libraries and fonts retain their original licenses. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for notices and license links. The project AGPL
does not replace those licenses.

No personal full-score transcriptions are bundled with the release source. Users import their
own MusicXML repertoire into persistent browser-local storage. Those files are separate from the
repository and app build. An import or device transfer does not grant new rights in a score or
relicense it under the app's AGPL. New shared fixtures must carry their source and redistribution
terms here.
