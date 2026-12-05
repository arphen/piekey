# Third-party notices

Piekey includes the following third-party software and font data. Their original licenses and copyright notices remain in effect; the project’s AGPL-3.0-only license does not replace these terms. Keep this index and the linked full texts with redistributed builds and source.

This inventory covers every one of the 21 runtime package entries in `package-lock.json`, their identified embedded attributions, Vite’s build-generated browser helpers, VexFlow font data, and the locally bundled Google Fonts. It is not an inventory of all development tools installed by npm.

All npm license texts were copied unchanged from the exact versioned tarballs below after checking each archive against the lockfile integrity value. Embedded license comments are retained as excerpts with their original wording. Font and additional upstream license texts are copied unchanged from the pinned sources below. File hashes, archive member names, revisions and download URLs are recorded in [the machine-readable inventory](notices/inventory.json).

## Runtime JavaScript dependencies

| Package | Locked version | Package license | Full license texts and notices | Versioned source archive |
| --- | --- | --- | --- | --- |
| @babel/runtime | 7.29.10 | MIT | [LICENSE](notices/runtime/babel__runtime-7.29.10/LICENSE) · [SOURCE_NOTICES.txt](notices/runtime/babel__runtime-7.29.10/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/@babel/runtime/-/runtime-7.29.10.tgz) |
| @msgpack/msgpack | 2.8.0 | ISC | [LICENSE](notices/runtime/msgpack__msgpack-2.8.0/LICENSE) | [npm tarball](https://registry.npmjs.org/@msgpack/msgpack/-/msgpack-2.8.0.tgz) |
| @tonejs/midi | 2.0.28 | MIT | [LICENSE.md](notices/runtime/tonejs__midi-2.0.28/LICENSE.md) | [npm tarball](https://registry.npmjs.org/@tonejs/midi/-/midi-2.0.28.tgz) |
| array-flatten | 3.0.0 | MIT | [LICENSE](notices/runtime/array-flatten-3.0.0/LICENSE) | [npm tarball](https://registry.npmjs.org/array-flatten/-/array-flatten-3.0.0.tgz) |
| automation-events | 7.1.19 | MIT | [LICENSE](notices/runtime/automation-events-7.1.19/LICENSE) | [npm tarball](https://registry.npmjs.org/automation-events/-/automation-events-7.1.19.tgz) |
| eventemitter3 | 4.0.7 | MIT | [LICENSE](notices/runtime/eventemitter3-4.0.7/LICENSE) | [npm tarball](https://registry.npmjs.org/eventemitter3/-/eventemitter3-4.0.7.tgz) |
| js-tokens | 4.0.0 | MIT | [LICENSE](notices/runtime/js-tokens-4.0.0/LICENSE) | [npm tarball](https://registry.npmjs.org/js-tokens/-/js-tokens-4.0.0.tgz) |
| loose-envify | 1.4.0 | MIT | [LICENSE](notices/runtime/loose-envify-1.4.0/LICENSE) | [npm tarball](https://registry.npmjs.org/loose-envify/-/loose-envify-1.4.0.tgz) |
| midi-file | 1.2.4 | MIT | [LICENSE.md](notices/runtime/midi-file-1.2.4/LICENSE.md) | [npm tarball](https://registry.npmjs.org/midi-file/-/midi-file-1.2.4.tgz) |
| peerjs | 1.5.5 | MIT | [LICENSE](notices/runtime/peerjs-1.5.5/LICENSE) · [SOURCE_NOTICES.txt](notices/runtime/peerjs-1.5.5/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/peerjs/-/peerjs-1.5.5.tgz) |
| peerjs-js-binarypack | 2.1.0 | MIT | [LICENSE](notices/runtime/peerjs-js-binarypack-2.1.0/LICENSE) | [npm tarball](https://registry.npmjs.org/peerjs-js-binarypack/-/peerjs-js-binarypack-2.1.0.tgz) |
| qrcode.react | 4.2.0 | ISC | [LICENSE](notices/runtime/qrcode.react-4.2.0/LICENSE) · [SOURCE_NOTICES.txt](notices/runtime/qrcode.react-4.2.0/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/qrcode.react/-/qrcode.react-4.2.0.tgz) |
| react | 18.3.1 | MIT | [LICENSE](notices/runtime/react-18.3.1/LICENSE) · [SOURCE_NOTICES.txt](notices/runtime/react-18.3.1/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/react/-/react-18.3.1.tgz) |
| react-dom | 18.3.1 | MIT | [LICENSE](notices/runtime/react-dom-18.3.1/LICENSE) · [SOURCE_NOTICES.txt](notices/runtime/react-dom-18.3.1/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/react-dom/-/react-dom-18.3.1.tgz) |
| scheduler | 0.23.2 | MIT | [LICENSE](notices/runtime/scheduler-0.23.2/LICENSE) · [SOURCE_NOTICES.txt](notices/runtime/scheduler-0.23.2/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/scheduler/-/scheduler-0.23.2.tgz) |
| sdp | 3.2.3 | MIT | [LICENSE](notices/runtime/sdp-3.2.3/LICENSE) | [npm tarball](https://registry.npmjs.org/sdp/-/sdp-3.2.3.tgz) |
| standardized-audio-context | 25.3.77 | MIT | [LICENSE](notices/runtime/standardized-audio-context-25.3.77/LICENSE) | [npm tarball](https://registry.npmjs.org/standardized-audio-context/-/standardized-audio-context-25.3.77.tgz) |
| tone | 15.1.22 | MIT | [LICENSE.md](notices/runtime/tone-15.1.22/LICENSE.md) · [build__Tone.js.LICENSE.txt](notices/runtime/tone-15.1.22/build__Tone.js.LICENSE.txt) · [SOURCE_NOTICES.txt](notices/runtime/tone-15.1.22/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/tone/-/tone-15.1.22.tgz) |
| tslib | 2.9.1 | 0BSD | [CopyrightNotice.txt](notices/runtime/tslib-2.9.1/CopyrightNotice.txt) · [LICENSE.txt](notices/runtime/tslib-2.9.1/LICENSE.txt) · [SOURCE_NOTICES.txt](notices/runtime/tslib-2.9.1/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/tslib/-/tslib-2.9.1.tgz) |
| vexflow | 4.2.5 | MIT | [LICENSE](notices/runtime/vexflow-4.2.5/LICENSE) · [SOURCE_NOTICES.txt](notices/runtime/vexflow-4.2.5/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/vexflow/-/vexflow-4.2.5.tgz) |
| webrtc-adapter | 9.0.6 | BSD-3-Clause | [LICENSE.md](notices/runtime/webrtc-adapter-9.0.6/LICENSE.md) · [SOURCE_NOTICES.txt](notices/runtime/webrtc-adapter-9.0.6/SOURCE_NOTICES.txt) | [npm tarball](https://registry.npmjs.org/webrtc-adapter/-/webrtc-adapter-9.0.6.tgz) |

## Embedded code and retained upstream attributions

The package-level licenses above do not replace the additional notices below. qrcode.react bundles Project Nayuki’s QR generator; Babel runtime includes Facebook’s regenerator helpers. Tone’s Reverb module explicitly credits ReverbGen as inspiration; its attribution is preserved in Tone’s `SOURCE_NOTICES.txt`, and the referenced Apache license is included here for completeness.

| Component | Included through | Terms | Full text | Pinned upstream source |
| --- | --- | --- | --- | --- |
| QR Code Generator / Project Nayuki | qrcode.react 4.2.0 | MIT | [qrcodegen-MIT.txt](notices/embedded/qrcodegen-MIT.txt) | [source](https://raw.githubusercontent.com/zpao/qrcode.react/f91d2bdcc39def6c5c77178743a44f935a740992/src/third-party/qrcodegen/LICENSE) |
| Babel regenerator helpers | @babel/runtime 7.29.10 | MIT | [babel-regenerator-MIT.txt](notices/embedded/babel-regenerator-MIT.txt) | [source](https://raw.githubusercontent.com/babel/babel/7fb1b975177c66cc801082db380f701e1bca0eeb/packages/babel-helpers/LICENSE) |
| ReverbGen / Alan deLespinasse (Tone upstream inspiration attribution) | tone 15.1.22 | Apache-2.0 | [reverbgen-Apache-2.0.txt](notices/embedded/reverbgen-Apache-2.0.txt) | [source](https://raw.githubusercontent.com/adelespinasse/reverbGen/3a8390228910c15839ee580524fed3adcb38e9a4/LICENSE.txt) |

## Build-generated browser helpers

Vite can emit its module-preload helper into the browser bundle even though it is a development dependency. Its complete published license file, including its own third-party notices, is retained here.

| Package | Locked version | Terms | Full text | Versioned source archive |
| --- | --- | --- | --- | --- |
| vite | 5.4.21 | MIT | [LICENSE.md](notices/build/vite-5.4.21/LICENSE.md) | [npm tarball](https://registry.npmjs.org/vite/-/vite-5.4.21.tgz) |

## VexFlow music fonts and text metrics

VexFlow 4.2.5 includes font outlines and text metrics in JavaScript. The following licenses come from the same VexFlow source revision reported by that exact npm release: `67d49027443341578f2979fef3fd305d2a9ddf7a`. This keeps the original bundled notices and copyright years rather than substituting licenses from newer font releases.

The font named Gonville in this VexFlow release uses GonvilleSmufl outlines. Both its OFL notice and the original Gonville provenance are retained. Petaluma’s license also covers the included PetalumaScript text data; Roboto Slab’s package-matching Apache license is retained for its text metrics. VexFlow’s own custom glyph code is covered by its MIT license above.

OFL font data remains under the SIL Open Font License 1.1, including its Reserved Font Name conditions. It is not relicensed under the application’s AGPL. No standalone font binaries were copied into this notices collection. VexFlow’s upstream GonvilleSmufl license file ends at the termination clause; it is preserved unchanged, alongside a [complete OFL-1.1 text](notices/fonts/OFL-1.1.txt) copied verbatim from the license body shipped with Bravura in that same VexFlow revision.

| Font data in VexFlow 4.2.5 | Terms | Full text | Pinned upstream source |
| --- | --- | --- | --- |
| Bravura outlines | OFL-1.1 | [Bravura-LICENSE.txt](notices/fonts/vexflow-4.2.5/Bravura-LICENSE.txt) | [source](https://raw.githubusercontent.com/0xfe/vexflow/67d49027443341578f2979fef3fd305d2a9ddf7a/tools/fonts/@/bravura/LICENSE.txt) |
| Gonville original font/source provenance | Unrestricted font output; MIT source | [Gonville-original-LICENSE.txt](notices/fonts/vexflow-4.2.5/Gonville-original-LICENSE.txt) | [source](https://raw.githubusercontent.com/0xfe/vexflow/67d49027443341578f2979fef3fd305d2a9ddf7a/tools/fonts/@/gonville/LICENSE.txt) |
| GonvilleSmufl outlines (VexFlow Gonville font) | OFL-1.1 | [GonvilleSmufl-LICENSE.txt](notices/fonts/vexflow-4.2.5/GonvilleSmufl-LICENSE.txt) | [source](https://raw.githubusercontent.com/0xfe/vexflow/67d49027443341578f2979fef3fd305d2a9ddf7a/tools/fonts/@/gonvillesmufl/LICENSE.txt) |
| Leland outlines | OFL-1.1 | [Leland-LICENSE.txt](notices/fonts/vexflow-4.2.5/Leland-LICENSE.txt) | [source](https://raw.githubusercontent.com/0xfe/vexflow/67d49027443341578f2979fef3fd305d2a9ddf7a/tools/fonts/@/leland/LICENSE.txt) |
| Petaluma outlines and PetalumaScript text metrics | OFL-1.1 | [Petaluma-LICENSE.txt](notices/fonts/vexflow-4.2.5/Petaluma-LICENSE.txt) | [source](https://raw.githubusercontent.com/0xfe/vexflow/67d49027443341578f2979fef3fd305d2a9ddf7a/tools/fonts/@/petaluma/LICENSE.txt) |
| Roboto Slab text metrics | Apache-2.0 | [RobotoSlab-LICENSE.txt](notices/fonts/vexflow-4.2.5/RobotoSlab-LICENSE.txt) | [source](https://raw.githubusercontent.com/0xfe/vexflow/67d49027443341578f2979fef3fd305d2a9ddf7a/tools/fonts/@/robotoslab/LICENSE.txt) |

## Locally bundled Google Fonts

`src/fonts.css` serves unmodified Latin and extended-Latin WOFF2 subsets of Fraunces v38 (normal 500–700 and italic 500), Inter v20 (400–600), and JetBrains Mono v24 (500). They are bundled in `src/assets/fonts/` and cached with the app, with no Google Fonts request at runtime. Exact source URLs, sizes and SHA-256 hashes are recorded in [font-assets.json](notices/font-assets.json). The full copyright/OFL texts below are provenance snapshots from Google Fonts source revision `75706cfdd7c49a2be20f66c1e24c26f4f39a33b8`. Sora and Space Mono are no longer requested; their notices are preserved for earlier releases.

| Font family | Terms | Full text | Pinned Google Fonts source |
| --- | --- | --- | --- |
| Sora | OFL-1.1 | [sora-OFL.txt](notices/fonts/google/sora-OFL.txt) | [source](https://raw.githubusercontent.com/google/fonts/75706cfdd7c49a2be20f66c1e24c26f4f39a33b8/ofl/sora/OFL.txt) |
| Space Mono | OFL-1.1 | [spacemono-OFL.txt](notices/fonts/google/spacemono-OFL.txt) | [source](https://raw.githubusercontent.com/google/fonts/75706cfdd7c49a2be20f66c1e24c26f4f39a33b8/ofl/spacemono/OFL.txt) |
| Fraunces | OFL-1.1 | [fraunces-OFL.txt](notices/fonts/google/fraunces-OFL.txt) | [source](https://raw.githubusercontent.com/google/fonts/75706cfdd7c49a2be20f66c1e24c26f4f39a33b8/ofl/fraunces/OFL.txt) |
| Inter | OFL-1.1 | [inter-OFL.txt](notices/fonts/google/inter-OFL.txt) | [source](https://raw.githubusercontent.com/google/fonts/75706cfdd7c49a2be20f66c1e24c26f4f39a33b8/ofl/inter/OFL.txt) |
| JetBrains Mono | OFL-1.1 | [jetbrainsmono-OFL.txt](notices/fonts/google/jetbrainsmono-OFL.txt) | [source](https://raw.githubusercontent.com/google/fonts/75706cfdd7c49a2be20f66c1e24c26f4f39a33b8/ofl/jetbrainsmono/OFL.txt) |

## Locally bundled CC0 instrument audio samples

`public/audio/*.mp3` ships compact, lazy-loaded multi-sampled instrument sprites compiled from public-domain (CC0 1.0 Universal) acoustic recordings and indexed by `src/audio/spriteManifest.ts`. They are cached on demand by the offline shell and never require external runtime requests.

| Sample bank | Files | Terms | Full text | Pinned upstream source |
| --- | --- | --- | --- | --- |
| Meta Open Sound (`meta-steel-guitar`, `meta-nylon-guitar`, `meta-piano`) | `public/audio/guitar-steel.mp3`, `guitar-nylon.mp3`, `piano.mp3` | CC0-1.0 | [CC0-1.0.txt](notices/samples/CC0-1.0.txt) | [source](https://github.com/facebookincubator/Meta-open-sound/tree/514c926efecdb3c7812bf00eedf8e5c8d61dd681/systems/instruments) |
| FreePats Electric Bass Guitar YR (Andrea Biasior) | `public/audio/bass.mp3` | CC0-1.0 | [CC0-1.0.txt](notices/samples/CC0-1.0.txt) | [source](https://github.com/freepats/electric-bass-YR/tree/8dcb7ea9116f417273ef8c030d15e7b3aa654301) |
| Versilian Community Sample Library (VCSL) | `public/audio/drums.mp3` | CC0-1.0 | [CC0-1.0.txt](notices/samples/CC0-1.0.txt) | [source](https://github.com/sgossner/VCSL/tree/c1ea7bcc3c7309650ab0da9d15c9cd1fbc4a4c7e) |

## Project assets

Project-owned photographs, icons and their licensing are documented in [ASSETS.md](ASSETS.md). User-imported scores and recordings retain their respective owners’ rights and are not licensed by this third-party inventory.
