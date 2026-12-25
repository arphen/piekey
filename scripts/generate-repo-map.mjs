#!/usr/bin/env node
/**
 * Generate docs/REPO_MAP.md: a bounded, deterministic path + symbol index.
 *
 * Usage:
 *   node scripts/generate-repo-map.mjs           # write the map
 *   node scripts/generate-repo-map.mjs --check   # exit 1 if missing or stale
 *
 * The map includes git-tracked and untracked (non-ignored) files, so work in
 * progress is visible without staging it. It never includes file bodies,
 * timestamps, or dependency/build output.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUTPUT = join(ROOT, "docs", "REPO_MAP.md");
const OUTPUT_REL = "docs/REPO_MAP.md";
const MAX_SYMBOLS = 16;
const MAX_BYTES = 256_000;

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const PATH_ONLY_EXTENSIONS = new Set([".css", ".html", ".json", ".md", ".musicxml", ".txt"]);
const ROOT_FILES = [
  ".gitattributes",
  "AGENTS.md",
  "ASSETS.md",
  "LICENSE",
  "eslint.config.js",
  "Makefile",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "index.html",
  "package.json",
  "tsconfig.json",
  "vite.config.ts",
];
const EXCLUDED_DIRS = new Set([
  ".git",
  ".claude",
  ".idea",
  ".vscode",
  "node_modules",
  "dist",
  "dist-ssr",
  "coverage",
  "test-results",
  "playwright-report",
  "logs",
  "tmp",
  "temp",
]);

function toPosix(path) {
  return path.split(sep).join("/");
}

function candidateFiles() {
  let listing;
  try {
    listing = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
  } catch {
    throw new Error("generate-repo-map: run this inside a git checkout");
  }

  const files = listing
    .split("\0")
    .filter(Boolean)
    .map(toPosix)
    .filter((path) => !path.split("/").some((part) => EXCLUDED_DIRS.has(part)))
    .filter((path) => path !== OUTPUT_REL)
    // A tracked file deleted in the working tree but not yet staged is gone; index what exists.
    .filter((path) => existsSync(join(ROOT, path)))
    .filter((path) => {
      const name = path.split("/").pop() ?? path;
      if (name.startsWith(".env") || name === ".DS_Store") return false;
      if (name.toLowerCase().includes("lock")) return false;
      return (
        SOURCE_EXTENSIONS.has(extname(name)) ||
        PATH_ONLY_EXTENSIONS.has(extname(name)) ||
        name === "LICENSE" ||
        ROOT_FILES.includes(path)
      );
    });

  return [...new Set(files)].sort(comparePaths);
}

function compareText(a, b) {
  // Byte-wise comparison keeps the map stable across locales.
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePaths(a, b) {
  const aGroup = a.includes("/") ? a.split("/")[0] : "";
  const bGroup = b.includes("/") ? b.split("/")[0] : "";
  if (aGroup !== bGroup) return compareText(aGroup, bGroup);
  return compareText(a, b);
}

function isTestFile(rel) {
  return (
    rel.startsWith("src/__tests__/") ||
    /\.(test|spec)\.(ts|tsx|js|jsx)$/.test(rel)
  );
}

function hasExportModifier(node) {
  return Boolean(node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function declarationName(node) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  return null;
}

function exportedSymbols(rel, text) {
  const scriptKind = rel.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : rel.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : rel.endsWith(".ts")
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JS;
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, scriptKind);
  const found = [];
  const seen = new Set();

  const add = (name, node) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push([name, line + 1]);
  };

  for (const statement of source.statements) {
    // `export { a, b } from "./x"` is an ExportDeclaration, not a declaration
    // with an export modifier, so handle it before the modifier check.
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          add(element.name.text, element);
        }
      } else if (statement.exportClause && ts.isNamespaceExport(statement.exportClause)) {
        add(statement.exportClause.name.text, statement.exportClause);
      }
      continue;
    }

    if (!hasExportModifier(statement)) continue;

    if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      add(declarationName(statement) ?? "default", statement);
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        add(declarationName(declaration), declaration);
      }
      continue;
    }

  }

  return found;
}

// One line per top-level source folder (and the few root modules worth naming). Generation and
// `--check` both fail when a folder under src/ has no line here, so a new feature area cannot
// silently drop out of the navigation the way hand-kept prose does.
const NAVIGATION = [
  [["src/App.tsx"], "the entry: the app itself, or the page a phone opens to be its microphone; neither loads the other."],
  [["src/shell/"], "app shell: `MainApp` (route, the parked Play room, instruments, Devices, the shared mic input), the `{ tab, song, depth }` route mirrored into history, `TopBar`, screen transitions, rooms loaded on demand, the order of all stylesheets."],
  [["src/core/"], "pure music domain: `contract.ts` shared types, keys/scales, fretboard, patterns, landings, shapes, Roman numerals, tune data."],
  [["src/musicTheory.ts", "src/pitchDetection.ts"], "shared pitch/note-name primitives and microphone analysis."],
  [["src/storage.ts"], "visible browser-save failures, pending writes and retry/read-through helpers."],
  [["src/components/"], "views for Home, Curriculum, Library, Progress, the Play room (`PracticeRoom` → `SongCoach`), focused modes and Free play; shared score, fretboard, session and device controls."],
  [["src/song/"], "practice-session domain: deck, planner/curriculum, Leitner box, visit/tempo rules, judging, spots, goals, harmony, notation, voicings, technique; `useSession` and follower hooks."],
  [["src/tunes/"], "MusicXML and Guitar Pro import, preview/unzip/order, durable library identities, IndexedDB score storage, repertoire, backups, scoring and playback."],
  [["src/audio/"], "Web Audio: context and output routing, samples/pluck, backing band, recorder, latency/heard clock, volume, `usePlayer` transport hook."],
  [["src/listen/"], "microphone input, AudioWorklet attack capture, pitch/spectrum analysis, calibration and timing audit."],
  [["src/follow/"], "own-pace melody follower and the echo/neck search follower, with their hooks."],
  [["src/overview/"], "Home data: tutor summary, the `homeTree` spec and progress, dashboard, focus modes."],
  [["src/tree/"], "generic Path of Building–style tree model and layout resolver used by Home."],
  [["src/nav/"], "played navigation for the whole shell: lead keys, silence gate, DOM-driven cursor (`useGuitarNav`)."],
  [["src/platform/"], "one practice writer per browser window, the practice boundary, offline/update status."],
  [["src/sync/"], "occasional two-way device exchange: immutable transaction journal, validated projection, merge, encrypted WebRTC transport, devices."],
  [["src/pool/"], "optional living-pool decoration: one-way bus, params, OKLCH stages, lazily loaded WebGL engine (`host.ts`, `engine/`)."],
  [["src/looper/"], "multi-track guitar looper: AudioWorklet capture engine, loop DSP (alignment, tightening), presets, `LooperRoom`."],
  [["src/studio/"], "recording studio: multi-track AudioWorklet PCM capture, IndexedDB library, non-destructive trim/mix, fast-start M4A (AAC) & WAV export, `StudioRoom`."],
  [["src/sing/"], "SingStar-style vocal pitch mode: voice-tuned NSDF tracking, 2i2 channel selection, scrolling pitch-bar highway, synced GP/MusicXML lyrics, continuous scoring, and optional backing audio (`SingRoom`)."],
  [["src/tools/"], "guitar tools inside the practice boundary: tuner, tune check, timing."],
  [["src/ear/"], "ear-training engine, library, theory and session hook."],
  [["src/triads/"], "triads explorer and drill: box/triad model and `useTriads`."],
  [["src/reading/"], "legacy deterministic sight-reading generator and levels, retained as score test fixtures."],
  [["src/agent/"], "pure, bounded practice-brief projection for explicit user export to an external agent."],
  [["src/assets/"], "bundled fonts and the water, leaf and pond textures."],
  [["src/__tests__/"], "Vitest suites; tests are path-only in this map."],
  [["scripts/"], "repository tooling (repo-map generator, publish report)."],
  [["tunes/"], "local score staging; only its guidance is published."],
];

function missingNavigation() {
  const described = new Set(NAVIGATION.flatMap(([paths]) => paths));
  const folders = new Set();
  for (const rel of candidateFiles()) {
    const parts = rel.split("/");
    if (parts[0] === "src" && parts.length > 2) folders.add(`src/${parts[1]}/`);
  }
  return [...folders].filter((folder) => !described.has(folder)).sort();
}

function renderNavigation() {
  return [
    "## Navigation",
    "",
    ...NAVIGATION.map(([paths, text]) => `- ${paths.map((path) => `\`${path}\``).join(", ")} — ${text}`),
    "",
    "Read source to confirm any line hint. Search exact symbol names with `grep`/`rg`",
    "instead of recursively listing directories.",
  ];
}

function render() {
  const lines = [
    "# Repository Map",
    "",
    "Generated by `scripts/generate-repo-map.mjs`; do not edit manually.",
    "Regenerate with `make map-update`; verify with `make map-check`.",
    "",
    ...renderNavigation(),
    "",
    "## Index contract",
    "",
    "Bounded symbol index for TypeScript/JavaScript: top-level exported declarations only",
    "(functions, classes, interfaces, types, enums, variables, re-exports), capped at",
    `${MAX_SYMBOLS} per file with \`+N more\` when truncated. CSS, HTML, JSON, Markdown,`,
    "MusicXML, license texts and tests are path-only. Files over 256 KB are path-only. Paths are sorted",
    "deterministically; the map never contains source bodies or timestamps. Only git-tracked",
    "and untracked non-ignored files are indexed, so dependency/build/cache directories and",
    "local secrets never appear. `--check` exits 1 when the committed map is stale.",
  ];

  let currentGroup = null;
  for (const rel of candidateFiles()) {
    const group = rel.includes("/") ? rel.split("/")[0] : "Root configuration & entry files";
    if (group !== currentGroup) {
      lines.push("", `## ${group}`, "");
      currentGroup = group;
    }

    let detail = "";
    if (!isTestFile(rel) && SOURCE_EXTENSIONS.has(extname(rel))) {
      const absolute = join(ROOT, rel);
      if (statSync(absolute).size <= MAX_BYTES) {
        const found = exportedSymbols(rel, readFileSync(absolute, "utf8"));
        const shown = found.slice(0, MAX_SYMBOLS);
        detail = shown.map(([name, line]) => `\`${name}:${line}\``).join(", ");
        if (found.length > MAX_SYMBOLS) detail += ` (+${found.length - MAX_SYMBOLS} more)`;
      } else {
        detail = "large file; path only";
      }
    }

    lines.push(`- \`${rel}\`` + (detail ? ` — ${detail}` : ""));
  }

  return `${lines.join("\n")}\n`;
}

function main() {
  const check = process.argv.includes("--check");
  const missing = missingNavigation();
  if (missing.length) {
    console.error(`Repository map navigation has no line for: ${missing.join(", ")}.`);
    console.error("Add one to NAVIGATION in scripts/generate-repo-map.mjs, then run `make map-update`.");
    process.exit(1);
  }
  const content = render();

  if (check) {
    let existing = "";
    try {
      existing = readFileSync(OUTPUT, "utf8");
    } catch {
      // Missing map is stale.
    }
    if (existing !== content) {
      console.error("Repository map is missing or stale; run `make map-update`.");
      process.exit(1);
    }
    console.log("Repository map is current.");
    return;
  }

  mkdirSync(dirname(OUTPUT), { recursive: true });
  const temporary = `${OUTPUT}.tmp`;
  writeFileSync(temporary, content, { mode: 0o644 });
  renameSync(temporary, OUTPUT);
  console.log(`Wrote ${toPosix(relative(ROOT, OUTPUT))}.`);
}

main();
