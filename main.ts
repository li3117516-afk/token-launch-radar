// Launch Radar entry point (token-radar-01). Node 22, standard library only.
//
// Reads the sealed snapshot (/input/snapshot.json in the grader, --input <file|dir> elsewhere),
// scores every pre-token protocol with lib/model.ts, and writes to the output directory
// (MAKEFUN_OUTPUT_DIR locally, /output in the grader):
//   board.json    the ranked board the gate reads
//   data.js       the same board, shaped for the page (window.RADAR)
//   dashboard/    a copy of this repository's dashboard/
//   screenshots/  a copy of this repository's screenshots/
//   dossier.json  buildDossier's summary of the dashboard and screenshots, written last
//
// Run locally:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildEntry, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoRoot = dirname(fileURLToPath(import.meta.url));

/** The value after --name in argv, accepting both "--name value" and "--name=value". */
function option(name: string, fallback: string): string {
  const flag = `--${name}`;
  const at = process.argv.indexOf(flag);
  if (at >= 0 && process.argv[at + 1] !== undefined) return process.argv[at + 1]!;
  const joined = process.argv.find((a) => a.startsWith(`${flag}=`));
  return joined === undefined ? fallback : joined.slice(flag.length + 1);
}

const inputOption = option('input', '/input');
const snapshotPath = inputOption.endsWith('.json') ? inputOption : join(inputOption, 'snapshot.json');
if (!existsSync(snapshotPath)) {
  process.stderr.write(`launch radar: no snapshot at ${snapshotPath} (pass --input <snapshot.json|dir>)\n`);
  process.exit(2);
}
const outDir = option('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, data } = buildEntry(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`launch radar: refusing to write a board the gate would refuse: ${issue}\n`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board }, null, 0)}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(data));

/** Copy a directory tree of regular files, skipping dot-names at every level. Returns the file count. */
function copyTree(from: string, to: string): number {
  if (!existsSync(from)) return 0;
  let count = 0;
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    const dst = join(to, name);
    const info = statSync(src);
    if (info.isDirectory()) count += copyTree(src, dst);
    else if (info.isFile()) {
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
      count += 1;
    }
  }
  return count;
}

const dashFiles = copyTree(join(repoRoot, 'dashboard'), join(outDir, 'dashboard'));
const shotNames = existsSync(join(repoRoot, 'screenshots'))
  ? readdirSync(join(repoRoot, 'screenshots')).filter((n) => !n.startsWith('.') && statSync(join(repoRoot, 'screenshots', n)).isFile())
  : [];
copyTree(join(repoRoot, 'screenshots'), join(outDir, 'screenshots'));
if (shotNames.length < 3 || shotNames.length > 4) {
  process.stderr.write(`launch radar: screenshots/ holds ${shotNames.length} images; the gate wants 3 or 4 (board, detail, filtered)\n`);
  process.exit(1);
}

// The dossier goes last: the scorer rebuilds it from this same output and compares bytes.
const dossier = buildDossier(outDir, {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
});
writeFileSync(join(outDir, 'dossier.json'), dossier);

process.stdout.write(
  `launch radar: ${snapshot.protocols.length} protocols read, ${data.watchlist_size} watchlist, ${board.length} rows ranked (${data.early_size} early), ${data.live_size} live set aside\n` +
    `launch radar: wrote board.json, data.js, dashboard/ (${dashFiles} files), screenshots/ (${shotNames.length} images), dossier.json (${dossier.length} bytes) under ${relative(process.cwd(), outDir) || outDir}\n`,
);
