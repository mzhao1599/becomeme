// Codec proof. Needs test/fixtures (python3 test/ref/fixtures.py). Writes test-out/codec.json.
//   node test/codec.test.mjs [--quick]
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'fs';
import { createHash } from 'crypto';
import { encode, Decoder, parse, LinkError, SHORT_BUDGET, ALPHA, N, toB64url, fromB64url, crc16 } from '../codec.js';
import { payloadFrom, linkFor } from '../link.js';

const HERE = new URL('.', import.meta.url).pathname, OUT = HERE + '../test-out/';
const quick = process.argv.includes('--quick');
mkdirSync(OUT, { recursive: true });
const fails = [], result = {};
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log('FAIL', msg); } };

const ref = JSON.parse(readFileSync(HERE + 'fixtures/ref.json', 'utf8'));
const C = N / 4;
function load(name) {
  const b = readFileSync(HERE + `fixtures/${name}.f64`), a = new Float64Array(b.buffer, b.byteOffset, b.length / 8);
  return [a.slice(0, N * N), a.slice(N * N, N * N + C * C), a.slice(N * N + C * C)];
}
const psnr = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m += (a[i] - b[i]) ** 2; m /= a.length; return m === 0 ? 99 : 10 * Math.log10(255 * 255 / m); };
const copy = x => x.map(p => Float64Array.from(p));

// 1. round trip on every rig photo, both rungs, against the kill-test encoder's numbers
const names = Object.keys(ref).sort(), codes = {}, targets = {};
result.roundtrip = {};
for (const name of names) {
  const tgt = load(name); targets[name] = tgt;
  const t0 = performance.now(), [full, short] = encode(tgt, [Infinity, SHORT_BUDGET]), ms = Math.round(performance.now() - t0);
  codes[name] = { full, short };
  const row = { encode_ms: ms };
  for (const [rung, code] of [['full', full], ['short', short]]) {
    const fp = new Decoder(code).fixedPoint(60), p = +psnr(fp[0], tgt[0]).toFixed(3), r = ref[name][rung].psnr_Y;
    row[rung] = { chars: code.length, link_chars: linkFor(code).length, psnr_Y: p, ref_psnr_Y: r, diff: +(p - r).toFixed(3) };
    check(p >= r - 0.5, `${name} ${rung}: PSNR ${p} vs kill-test encoder ${r}`);
    if (rung === 'short') check(linkFor(code).length <= 1900, `${name} short link ${linkFor(code).length} chars`);
  }
  if (ref[name].kill_6KB) {
    row.kill_6KB = ref[name].kill_6KB.psnr_Y;
    check(row.full.psnr_Y >= row.kill_6KB - 0.5, `${name}: full ${row.full.psnr_Y} vs kill report ${row.kill_6KB}`);
  }
  result.roundtrip[name] = row;
  console.log(name, JSON.stringify(row));
}

// 2. convergence from 200 random starts: by frame 30 the picture is within RMSE 2 (of 255) of the fixed point,
// over all three planes. (The kill test's "within 0.5 dB of the fixed point's PSNR" was unfair on near-black photos,
// whose fixed point sits at 40 dB: a tiny pixel gap is a big dB gap there.)
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
function start(kind, tgt, other) {
  const planes = [N * N, C * C, C * C].map(n => new Float64Array(n));
  const [a, b, c] = [rnd() * 255, rnd() * 255, rnd() * 255], fx = rnd() * 6, fy = rnd() * 6;
  planes.forEach((p, k) => {
    const n = Math.round(Math.sqrt(p.length));
    for (let i = 0; i < p.length; i++) {
      const y = Math.floor(i / n) / n, x = (i % n) / n;
      p[i] = kind === 'noise' ? rnd() * 255
        : kind === 'solid' ? [a, b, c][k]
        : kind === 'black' ? (k ? 128 : 0) : kind === 'white' ? (k ? 128 : 255)
        : kind === 'invert' ? 255 - tgt[k][i]
        : kind === 'checker' ? (((x * 8 | 0) + (y * 8 | 0)) % 2 ? 255 : 0)
        : kind === 'waves' ? 127.5 + 127.5 * Math.sin(2 * Math.PI * (fx * x + fy * y) + k)
        : other[k][i]; // another rig photo
    }
  });
  return planes;
}
const rmse = (x, y) => { let m = 0, n = 0; for (let p = 0; p < x.length; p++) for (let i = 0; i < x[p].length; i++) { m += (x[p][i] - y[p][i]) ** 2; n++; } return Math.sqrt(m / n); };
const kinds = ['noise', 'solid', 'black', 'white', 'invert', 'checker', 'waves', 'photo'];
const conv = { frames: [], worst: null, by_kind: {}, by_photo: {}, max_rmse_frame30: 0 };
const decs = {};
for (let t = 0; t < 200; t++) {
  const name = names[rnd() * names.length | 0], rung = rnd() < 0.5 ? 'short' : 'full', kind = kinds[t % kinds.length];
  const tgt = targets[name], other = targets[names[(t * 7 + 3) % names.length]];
  const dec = decs[name + rung] ||= new Decoder(codes[name][rung]);
  const fp = dec.fixedPoint(200);
  const x = start(kind, tgt, other);
  let hit = null, r30 = 0;
  for (let f = 1; f <= 80 && hit === null; f++) {
    dec.step(x, ALPHA);
    const r = rmse(x, fp);
    if (r < 2) hit = f;
    if (f <= 30) r30 = r;
  }
  conv.frames.push(hit ?? 999);
  (conv.by_kind[kind] ||= []).push(hit ?? 999); (conv.by_photo[name] ||= []).push(hit ?? 999); conv.max_rmse_frame30 = Math.max(conv.max_rmse_frame30, r30);
  if (!conv.worst || (hit ?? 999) > conv.worst.frame) conv.worst = { frame: hit ?? 999, name, rung, kind, rmse_frame30: +r30.toFixed(3) };
  check(hit !== null && hit <= 30, `convergence ${name} ${rung} ${kind}: frame ${hit}`);
}
const sorted = [...conv.frames].sort((a, b) => a - b);
result.convergence = { starts: 200, alpha: ALPHA, metric: 'RMSE over Y, Cb, Cr vs the fixed point < 2 (0..255)', max_frame: sorted.at(-1), median_frame: sorted[100], worst: conv.worst,
  max_by_kind: Object.fromEntries(Object.entries(conv.by_kind).map(([k, v]) => [k, Math.max(...v)])),
  max_by_photo: Object.fromEntries(Object.entries(conv.by_photo).map(([k, v]) => [k, Math.max(...v)])),
  over_30: conv.frames.filter(f => f > 30).length, max_rmse_at_last_frame_checked: +conv.max_rmse_frame30.toFixed(3) };
console.log('convergence', JSON.stringify(result.convergence));

// 3. fuzz: 1000 random or damaged payloads; only LinkError may come out, and a decode that succeeds stays in 0..255
const valid = names.flatMap(n => [codes[n].full, codes[n].short]);
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function damaged(i) {
  const base = valid[i % valid.length], r = i % 10;
  if (r === 0) return base.slice(0, Math.floor(rnd() * base.length));                      // truncated
  if (r === 1) return base + Array.from({ length: 1 + rnd() * 20 }, () => B64[rnd() * 64 | 0]).join(''); // junk appended
  if (r === 2) { const a = [...base]; for (let k = 0; k < 1 + rnd() * 5; k++) a[rnd() * a.length | 0] = B64[rnd() * 64 | 0]; return a.join(''); } // chars changed
  if (r === 3) return Array.from({ length: rnd() * 6000 | 0 }, () => B64[rnd() * 64 | 0]).join('');       // random
  if (r === 4) return Array.from({ length: rnd() * 200 | 0 }, () => String.fromCharCode(rnd() * 0x3000 | 0)).join(''); // any unicode
  // valid header + checksum over a damaged body: reaches the bit parser
  const bytes = fromB64url(base), body = bytes.slice(3);
  if (r === 5) for (let k = 0; k < 1 + rnd() * 8; k++) body[rnd() * body.length | 0] ^= 1 << (rnd() * 8 | 0);
  if (r === 6) for (let k = 0; k < body.length; k++) body[k] = rnd() * 256 | 0;
  if (r === 7) { const cut = body.slice(0, rnd() * body.length | 0); return wrap(cut, 1); }
  if (r === 8) return wrap(body, 2 + (rnd() * 250 | 0)); // other version bytes
  if (r === 9) { const x = new Uint8Array(body.length + 1 + (rnd() * 4 | 0)); x.set(body); for (let k = body.length; k < x.length; k++) x[k] = rnd() * 256 | 0; return wrap(x, 1); }
  return wrap(body, 1);
}
function wrap(body, ver) { const out = new Uint8Array(body.length + 3), c = crc16(body); out[0] = ver; out[1] = c >> 8; out[2] = c & 255; out.set(body, 3); return toB64url(out); }
const fuzz = { cases: quick ? 200 : 1000, link_errors: {}, decoded: 0, uncaught: 0 };
for (let i = 0; i < fuzz.cases; i++) {
  const s = damaged(i);
  try {
    const dec = new Decoder(s), fp = dec.fixedPoint(30);
    for (const p of fp) for (const v of p) if (!(v >= 0 && v <= 255)) throw new Error('value out of range ' + v);
    fuzz.decoded++;
  } catch (e) {
    if (e instanceof LinkError) fuzz.link_errors[e.code] = (fuzz.link_errors[e.code] || 0) + 1;
    else { fuzz.uncaught++; check(false, `fuzz ${i}: ${e.stack}`); }
  }
}
result.fuzz = fuzz;
console.log('fuzz', JSON.stringify(fuzz));

// 4. old links keep decoding: a golden v1 payload (committed) must give the same fixed point forever
const GOLD = HERE + 'golden_v1.json';
const fpHash = code => { const fp = new Decoder(code).fixedPoint(60); return createHash('sha256').update(Uint8Array.from(fp.flatMap(p => [...p].map(v => Math.round(v))))).digest('hex'); };
if (!existsSync(GOLD)) writeFileSync(GOLD, JSON.stringify({ note: 'v1 payload of the statue sample (full rung); never edit', code: codes.statue.full, fixed_point_sha256: fpHash(codes.statue.full) }, null, 1) + '\n');
const gold = JSON.parse(readFileSync(GOLD, 'utf8'));
check(fpHash(gold.code) === gold.fixed_point_sha256, 'golden v1 payload decodes to a different face');
let verErr = null; try { parse(wrap(fromB64url(gold.code).slice(3), 2)); } catch (e) { verErr = e.code; }
check(verErr === 'version', `version 2 payload gives ${verErr}, want "version"`);
result.old_version = { golden_v1_ok: fpHash(gold.code) === gold.fixed_point_sha256, newer_version_error: verErr };

// 5. links as chat apps hand them back
const code = codes.statue.short, url = linkFor(code);
const mangled = {
  plain: url, wrapped: url.replace(/(.{70})/g, '$1\n'), percent: url.replace('#', '%23'), percent_all: encodeURIComponent(url),
  trailing_dot: url + '.', angle: `<${url}>`, paren: `(${url})`, markdown_escaped: url.replace(/_/g, '\\_'), zero_width: url.replace(/(.{50})/g, '$1\u200B'),
  bare_payload: code, with_text: `look at this ${url} !!`, base64_std: url.replace(/-/g, '+').replace(/_/g, '/'),
};
result.links = {};
for (const [k, v] of Object.entries(mangled)) {
  const p = payloadFrom(v); let ok = false;
  try { ok = fpHash(p) === fpHash(code); } catch {}
  result.links[k] = ok; check(ok, `link survives: ${k}`);
}
console.log('links', JSON.stringify(result.links));

result.fails = fails;
writeFileSync(OUT + 'codec.json', JSON.stringify(result, null, 1));
console.log(fails.length ? `${fails.length} FAILED` : 'ALL PASS');
process.exit(fails.length ? 1 : 0);
