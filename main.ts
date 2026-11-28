// Token radar — the entrypoint (Node 22, standard library only, no network).
//
// What a run does, in order:
//   1. read the sealed snapshot (from /input, or wherever --input points),
//   2. score every pre-token protocol with the model in lib/model.ts,
//   3. write the ranked board to board.json in the output directory,
//   4. write data.js, the dashboard's dataset, from that same board,
//   5. copy this repository's dashboard/ and screenshots/ across, and
//   6. write dossier.json last — the summary the judge reads — using the
//      vendored make.fun library.
//
// The dashboard itself is three static files (index.html, app.css, app.js)
// that read data.js; nothing is fetched at view time. The model calibrates
// each category's multiple from the snapshot's own tokenised peers, covers
// the watchlist in full, adds every pre-token protocol that passes the
// house screen, and attaches a costed, timed farm plan to every row.
//
// Run outside the grader's container with MAKEFUN_OUTPUT_DIR standing in
// for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoDir = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's caps, mirrored from the gate: the text cap shapes bytes; the rest refuse the run. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_LIMITS = { max: 4, max_bytes: 524_288 };
const SHOT_NAME_OK = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Print a refusal to stderr and end the run with `code`. */
function refuse(message: string, code: number): never {
  process.stderr.write(message);
  process.exit(code);
}

/** Read `--name <value>` (or `--name=<value>`) out of the process arguments, else `fallback`. */
function readArg(name: string, fallback: string): string {
  const flagAt = process.argv.indexOf(`--${name}`);
  if (flagAt >= 0 && flagAt + 1 < process.argv.length) return process.argv[flagAt + 1]!;
  const joined = process.argv.find((a) => a.startsWith(`--${name}=`));
  return joined === undefined ? fallback : joined.slice(name.length + 3);
}

// Resolve the snapshot file: --input may name the file itself or its directory.
const inputGiven = readArg('input', '/input');
const snapshotPath = inputGiven.endsWith('.json') ? inputGiven : join(inputGiven, 'snapshot.json');
if (!existsSync(snapshotPath)) {
  refuse(`token radar: no snapshot at ${snapshotPath}: pass --input <snapshot.json|directory> or mount the sealed /input\n`, 2);
}
const outDir = readArg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

// Score the snapshot, and refuse to hand in a board the gate would refuse.
const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const problem = boardIssue(board, snapshot);
if (problem !== null) {
  refuse(`token radar: the model wrote a board the gate refuses: ${problem}\n`, 1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

/** Copy a directory's regular files into `target`, skipping dotfiles; returns the names copied. */
function copyDirectoryFiles(source: string, target: string): string[] {
  if (!existsSync(source)) return [];
  mkdirSync(target, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(source)) {
    if (name.startsWith('.')) continue;
    const from = join(source, name);
    if (!statSync(from).isFile()) continue;
    copyFileSync(from, join(target, name));
    copied.push(name);
  }
  return copied;
}

copyDirectoryFiles(join(repoDir, 'dashboard'), join(outDir, 'dashboard'));
const shotNames = copyDirectoryFiles(join(repoDir, 'screenshots'), join(outDir, 'screenshots'));
if (shotNames.length < 3) {
  refuse(`token radar: screenshots/ holds ${shotNames.length} image${shotNames.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`, 1);
}
for (const name of shotNames) {
  if (!SHOT_NAME_OK.test(name)) {
    refuse(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`, 1);
  }
}

// The dossier goes last on purpose: the scorer rebuilds it from this output and compares bytes.
writeFileSync(join(outDir, 'dossier.json'), buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_LIMITS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
    `token radar: wrote ${join(outDir, 'board.json')}, ${join(outDir, 'data.js')}, ${join(outDir, 'dashboard')} (3 files), ${join(outDir, 'screenshots')} (${shotNames.length} images) and ${join(outDir, 'dossier.json')}\n`,
);
