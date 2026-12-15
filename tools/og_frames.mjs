// Morph frames for og.png (tools/make_og.py runs this): encode target.f64, iterate from start.f64, write RGBA frames.
// usage: node tools/og_frames.mjs <dir>   reads <dir>/target.f64 <dir>/start.f64, writes <dir>/frames.bin + frames.json
import { readFileSync, writeFileSync } from 'fs';
import { encode, Decoder, yccToRgba, scalePlanes, ALPHA, N } from '../codec.js';
const dir = process.argv[2], C = N / 4;
const load = f => { const b = readFileSync(`${dir}/${f}`), a = new Float64Array(b.buffer, b.byteOffset, b.length / 8); return [a.slice(0, N * N), a.slice(N * N, N * N + C * C), a.slice(N * N + C * C)]; };
const [code] = encode(load('target.f64')), dec = new Decoder(code), x = load('start.f64'), STEPS = [0, 3, 7, 12, 40];
const out = [];
for (let i = 0; i <= 40; i++) { if (i) dec.step(x, ALPHA); if (STEPS.includes(i)) out.push(yccToRgba(scalePlanes(x, 2))); }
const big = scalePlanes(x, 2), dec2 = new Decoder(code, 2);
for (let i = 0; i < 12; i++) dec2.step(big, 1);
out[out.length - 1] = yccToRgba(big);
writeFileSync(`${dir}/frames.bin`, Buffer.concat(out.map(a => Buffer.from(a.buffer))));
writeFileSync(`${dir}/frames.json`, JSON.stringify({ size: 2 * N, steps: STEPS, chars: code.length }));
