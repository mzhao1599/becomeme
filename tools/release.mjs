// Immutable release: builds dist/ for a static host (tools/HOSTING.md).
//   dist/index.html        the only file that changes between releases (serve it no-cache)
//   dist/r/<VERSION>/...   every module and asset of this release (serve it immutable, cached for a year)
// Every relative import resolves inside r/<VERSION>/, so a page
// opened on an older release keeps loading that release's files after a new one goes out. Releases add to dist:
// build on top of the last deployed dist (or a copy of it) and older r/<V>/ folders stay. Nothing is deleted.
// A VERSION that was already released with other bytes is refused: bump VERSION in index.html. The check reads the
// committed ledger tools/releases.json (VERSION -> sha256 per file), so it holds on a fresh clone with no dist/ too;
// a new release adds its entry there: commit it with the release.
// usage: node tools/release.mjs [--out dist] [--src <repo dir>] [--ledger <releases.json>]
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, rmSync, renameSync, copyFileSync } from 'fs';
import { join, dirname, resolve, posix } from 'path';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SRC = resolve(arg('--src', join(dirname(new URL(import.meta.url).pathname), '..')));
const OUT = resolve(arg('--out', join(SRC, 'dist')));
const LEDGER = resolve(arg('--ledger', join(SRC, 'tools', 'releases.json')));
const die = msg => { console.error('release: ' + msg); process.exit(1); };

const html = readFileSync(join(SRC, 'index.html'), 'utf8');
const VERSION = html.match(/const VERSION = '([^']+)'/)?.[1];
if (!VERSION || !/^[\w.-]+$/.test(VERSION)) die('no usable VERSION in index.html');
if (html.split('const RELEASE = false;').length !== 2) die('index.html must hold exactly one "const RELEASE = false;"');

// What ships: every tracked file of the repo (git ls-files), except dev-only folders and docs. New files that are
// not yet added are named in a warning and left out (a scratch file never ships by accident). Outside git: every file.
const SKIP = /^(test|tools|dist|test-out|node_modules)\/|^\.|\/\.|\.md$|^index\.html$/;
const walk = (root, d = '') => readdirSync(join(root, d)).flatMap(f => statSync(join(root, d, f)).isDirectory() ? walk(root, posix.join(d, f)) : [posix.join(d, f)]);
const ls = (...a) => execFileSync('git', ['-C', SRC, 'ls-files', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
const ships = f => !SKIP.test(f) && existsSync(join(SRC, f));
let files;
try {
  files = ls();
  const loose = ls('-o', '--exclude-standard').filter(ships);
  if (loose.length) console.warn(`release: warning: untracked files left out (git add them to ship): ${loose.join(', ')}`);
} catch { files = walk(SRC); }
files = files.filter(ships).sort();
if (!files.includes('app.js')) die('app.js missing from ' + SRC);

// Every relative URL in a module ('./x.js', './gallery/') must point inside the release.
const shipped = new Set(files), dirs = new Set(files.flatMap(f => f.split('/').slice(0, -1).map((_, k, a) => a.slice(0, k + 1).join('/') + '/')));
const bad = [];
for (const f of files.filter(f => f.endsWith('.js'))) {
  for (const [, u] of readFileSync(join(SRC, f), 'utf8').matchAll(/['"`](\.\.?\/[^'"`]*)['"`]/g)) {
    const p = posix.normalize(posix.join(posix.dirname(f), u)); // keeps a trailing /
    if (p.startsWith('..') || !(shipped.has(p) || dirs.has(p))) bad.push(`${f}: '${u}' is not in the release`);
  }
}
// index.html: local src/href (an icon, a stylesheet, a hero image) move into r/<VERSION>/ with the rest.
const rel = `r/${VERSION}/`;
let page = html.replace('const RELEASE = false;', 'const RELEASE = true;');
// An absolute local path ("/icon.png") would load from the site root, outside the release: it is moved in too.
page = page.replace(/\b(src|href)="(?![a-z]+:|\/\/|#)([^"?#]+)([^"]*)"/gi, (all, a, p, rest) => {
  const f = posix.normalize(p.replace(/^\/+/, ''));
  if (shipped.has(f)) return `${a}="./${rel}${f}${rest}"`;
  bad.push(`index.html: ${a}="${p}" is not a shipped file`); return all;
});
if (bad.length) die('broken references:\n  ' + bad.join('\n  '));

// Stage r/<VERSION>/, then compare with the ledger's record and with an existing release of the same VERSION.
const hash = p => createHash('sha256').update(readFileSync(p)).digest('hex');
const ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : {};
const mine = Object.fromEntries(files.map(f => [f, hash(join(SRC, f))]));
if (ledger[VERSION]) {
  const old = ledger[VERSION], keys = Object.keys(old).sort();
  if (keys.join('\n') !== files.join('\n') || keys.some(f => old[f] !== mine[f]))
    die(`${VERSION} is already released with other files (${LEDGER}). Bump VERSION in index.html (released files never change).`);
}
const dest = join(OUT, 'r', VERSION), tmp = join(OUT, 'r', `.tmp-${VERSION}-${process.pid}`);
rmSync(tmp, { recursive: true, force: true });
for (const f of files) { mkdirSync(dirname(join(tmp, f)), { recursive: true }); copyFileSync(join(SRC, f), join(tmp, f)); }
const list = d => walk(d).sort();
if (existsSync(dest)) {
  const a = list(dest), b = list(tmp), same = a.length === b.length && a.every((f, k) => f === b[k] && hash(join(dest, f)) === hash(join(tmp, f)));
  rmSync(tmp, { recursive: true, force: true });
  if (!same) die(`r/${VERSION}/ is already released with other files. Bump VERSION in index.html (released files never change).`);
  console.log(`r/${VERSION}/ already released with these exact files; index.html rewritten`);
} else renameSync(tmp, dest);

// Host files: cache rules for Netlify / Cloudflare Pages (_headers), and .nojekyll so GitHub Pages serves every file.
writeFileSync(join(OUT, '_headers'), `/\n  Cache-Control: no-cache\n/index.html\n  Cache-Control: no-cache\n/r/*\n  Cache-Control: public, max-age=31536000, immutable\n`);
writeFileSync(join(OUT, '.nojekyll'), '');
// Link-preview images are fetched by crawlers at a fixed absolute URL (og:image), so they also sit at the root.
for (const f of ['og.png']) if (existsSync(join(SRC, f))) copyFileSync(join(SRC, f), join(OUT, f));
writeFileSync(join(OUT, '.index.html.tmp'), page);
renameSync(join(OUT, '.index.html.tmp'), join(OUT, 'index.html')); // the switch to the new release, last
if (!ledger[VERSION]) {
  ledger[VERSION] = mine;
  writeFileSync(LEDGER, JSON.stringify(ledger, null, 1) + '\n');
  console.log(`release: recorded ${VERSION} in ${LEDGER}: commit it`);
}
const kept = readdirSync(join(OUT, 'r')).filter(d => !d.startsWith('.'));
// pages still open on an older release load its files from r/<V>/: a dist built without them breaks those pages
const gone = Object.keys(ledger).filter(v => !kept.includes(v));
if (gone.length) console.warn(`release: warning: released before but missing from ${OUT}/r: ${gone.join(', ')}. Build on top of the deployed dist so pages open on those releases keep working.`);
console.log(`released ${VERSION}: ${files.length} files in ${dest}; releases in ${OUT}/r: ${kept.join(', ')}`);
