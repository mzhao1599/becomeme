// Fractal (partitioned IFS) face codec. Pure JS, no DOM: runs in node tests and in codec.worker.js.
// Port of the kill-test encoder (fic.py): each range block r of a plane is approximated as
//   r ≈ s · T_iso(pool2(domain)) + o,   |s| ≤ 0.8,
// where pool2 averages 2×2 pixels, T_iso is one of the 8 square isometries and the result is clipped to 0..255.
// Pooling, isometries and clipping never stretch distances, so the whole map W shrinks every distance (max norm)
// by at least 0.8. The page plays the slowed map x ← 0.75·x + 0.25·W(x): factor ≤ 0.95, same fixed point.
// Planes: Y at 128 px (range blocks 16/8/4), Cb and Cr at 32 px (8/4). Quadtree split order is greedy by error drop
// per extra bit; a budget (base64url chars) keeps the longest prefix of that order that fits.
//
// Payload v1 (bytes, then base64url without padding):
//   [0] version = 1   [1..2] CRC-16/CCITT-FALSE of bytes 3..   [3..] bitstream, zero-padded to a byte:
//   N/16 (6 bits); then per plane (Y, Cb, Cr), per top-level block in row order, the quadtree:
//   split flag (1 bit, levels that can split) | leaf: s index (5) o' index (7) [domain (dbits) iso (3) if s ≠ 0]
// A new format gets a new version byte; decode() keeps every older version it has ever shipped.

export const VERSION = 1;
export const N = 128;
// Link rungs (payload chars; the link adds 29 for https://maxzhao.us/becomeme/#). Tiny: whole link ≤ 1,000 chars,
// for Instagram DMs (~1,000) and SMS (~1,600). Short: under 1,900, inside Discord's 2,000. Full: every split (~4.5-4.8K).
export const TINY_BUDGET = 971;
export const SHORT_BUDGET = 1870;
export const ALPHA = 0.25; // morph step weight: x ← (1−ALPHA)·x + ALPHA·W(x)
const SMAX = 0.8, S_BITS = 5, O_BITS = 7, ISO_BITS = 3;
const S_STEP = 2 * SMAX / (2 ** S_BITS - 2), S_ZERO = (2 ** S_BITS - 2) / 2, S_COUNT = 2 ** S_BITS - 1; // 31 levels
const OP_LO = -SMAX * 128, OP_HI = 255 + SMAX * 128, O_MAX = 2 ** O_BITS - 1, O_STEP = (OP_HI - OP_LO) / O_MAX;
const sLevel = i => -SMAX + i * S_STEP;

export class LinkError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// geometry shared by encoder and decoder: [plane size, range sizes per level, domain steps per level]
function planeSpecs(n) {
  return [[n, [16, 8, 4], [8, 8, 4]], [n / 4, [8, 4], [8, 4]], [n / 4, [8, 4], [8, 4]]];
}
const levelDoms = (PN, R, ds) => { const nd = (PN - 2 * R) / ds + 1; return [nd * nd, nd]; };
const bitsFor = k => (k <= 1 ? 0 : Math.ceil(Math.log2(k)));

export function pool2(a, n, out = new Float64Array((n / 2) * (n / 2))) {
  const m = n / 2;
  for (let y = 0; y < m; y++) {
    const r0 = 2 * y * n, r1 = r0 + n, o = y * m;
    for (let x = 0; x < m; x++) out[o + x] = 0.25 * (a[r0 + 2 * x] + a[r0 + 2 * x + 1] + a[r1 + 2 * x] + a[r1 + 2 * x + 1]);
  }
  return out;
}

// perms[t][i*R+j] = source index in the R×R block for isometry t = 2k + flip (numpy: rot90 k times, then fliplr)
const permCache = new Map();
function isoPerms(R) {
  if (permCache.has(R)) return permCache.get(R);
  const out = [];
  for (let k = 0; k < 4; k++) {
    let g = Int32Array.from({ length: R * R }, (_, q) => q);
    for (let r = 0; r < k; r++) { const h = new Int32Array(R * R); for (let i = 0; i < R; i++) for (let j = 0; j < R; j++) h[i * R + j] = g[j * R + R - 1 - i]; g = h; }
    const f = new Int32Array(R * R); for (let i = 0; i < R; i++) for (let j = 0; j < R; j++) f[i * R + j] = g[i * R + R - 1 - j];
    out.push(g, f);
  }
  permCache.set(R, out);
  return out;
}

function quantO(op) {
  const q = Math.max(0, Math.min(O_MAX, Math.round((op - OP_LO) / O_STEP)));
  return [q, q * O_STEP + OP_LO];
}

// Best quantized (s, o', domain, iso, error) for every R×R range block of img (n×n).
function searchLevel(img, n, R, dstep, tick) {
  const m = n / 2, P = pool2(img, n), [ndom, nd] = levelDoms(n, R, dstep), h = dstep / 2, q = R * R;
  const perms = isoPerms(R), ncand = ndom * 8;
  const Dv = new Float64Array(ncand * q), sd = new Float64Array(ncand), sdd = new Float64Array(ncand), tmp = new Float64Array(q);
  for (let d = 0; d < ndom; d++) {
    const dy = Math.floor(d / nd) * h, dx = (d % nd) * h;
    for (let i = 0; i < R; i++) for (let j = 0; j < R; j++) tmp[i * R + j] = P[(dy + i) * m + dx + j];
    for (let t = 0; t < 8; t++) {
      const c = d * 8 + t, off = c * q, p = perms[t]; let a = 0, b = 0;
      for (let k = 0; k < q; k++) { const v = tmp[p[k]]; Dv[off + k] = v; a += v; b += v * v; }
      sd[c] = a; sdd[c] = b;
    }
  }
  const nr = n / R, cnt = nr * nr, rv = new Float64Array(q);
  const res = { s: new Int32Array(cnt), o: new Int32Array(cnt), dom: new Int32Array(cnt), iso: new Int32Array(cnt), err: new Float64Array(cnt), ndom };
  for (let r = 0; r < cnt; r++) {
    if (tick && (r & 31) === 0) tick(r / cnt);
    const ry = Math.floor(r / nr) * R, rx = (r % nr) * R; let sr = 0, srr = 0;
    for (let i = 0; i < R; i++) for (let j = 0; j < R; j++) { const v = img[(ry + i) * n + rx + j]; rv[i * R + j] = v; sr += v; srr += v * v; }
    let bE = Infinity, bc = 0, bs = S_ZERO, bo = 0;
    const vr = srr - sr * sr / q;
    for (let c = 0; c < ncand; c++) {
      const off = c * q; let srd = 0;
      for (let k = 0; k < q; k++) srd += rv[k] * Dv[off + k];
      const den = q * sdd[c] - sd[c] * sd[c];
      let s = den > 1e-9 ? (q * srd - sr * sd[c]) / den : 0;
      s = s < -SMAX ? -SMAX : s > SMAX ? SMAX : s;
      // exact pruning: the best error over continuous s (|s| ≤ 0.8) and o is a lower bound of the quantized error
      if (vr - 2 * s * (srd - sr * sd[c] / q) + s * s * den / q >= bE) continue;
      const si = Math.round((s + SMAX) / S_STEP), sq = sLevel(si);
      let oi = Math.round(((sr - sq * sd[c]) / q + sq * 128 - OP_LO) / O_STEP); // quantO, inlined (hot loop)
      oi = oi < 0 ? 0 : oi > O_MAX ? O_MAX : oi;
      const oq = oi * O_STEP + OP_LO - sq * 128;
      const E = srr + sq * sq * sdd[c] + q * oq * oq - 2 * sq * srd - 2 * oq * sr + 2 * sq * oq * sd[c];
      if (E < bE) { bE = E; bc = c; bs = si; bo = oi; }
    }
    // flat option (s = 0, no domain bits), preferred when nearly as good
    const [oi0, oq0] = quantO(sr / q), E0 = srr + q * oq0 * oq0 - 2 * oq0 * sr;
    if (E0 <= Math.max(bE, 0) * 1.05 + 1e-6) { res.s[r] = S_ZERO; res.o[r] = oi0; res.err[r] = Math.max(E0, 0); }
    else { res.s[r] = bs; res.o[r] = bo; res.dom[r] = (bc / 8) | 0; res.iso[r] = bc % 8; res.err[r] = Math.max(bE, 0); }
  }
  return res;
}

class Plane {
  constructor(img, n, sizes, dsteps, w, tick) {
    this.n = n; this.sizes = sizes; this.w = w;
    this.lv = sizes.map((R, L) => searchLevel(img, n, R, dsteps[L], tick && (f => tick(L, f))));
    this.dbits = this.lv.map(l => bitsFor(l.ndom));
  }
  leafBits(L, i) { return S_BITS + O_BITS + (this.lv[L].s[i] === S_ZERO ? 0 : this.dbits[L] + ISO_BITS); }
  children(L, i) {
    const nr = this.n / this.sizes[L], y = Math.floor(i / nr), x = i % nr, nc = nr * 2;
    return [(2 * y) * nc + 2 * x, (2 * y) * nc + 2 * x + 1, (2 * y + 1) * nc + 2 * x, (2 * y + 1) * nc + 2 * x + 1];
  }
}

// min-heap on [key, p, L, i] compared in order (python heapq tuple order)
function lt(a, b) { for (let k = 0; k < 4; k++) if (a[k] !== b[k]) return a[k] < b[k]; return false; }
function heapPush(h, v) { h.push(v); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (!lt(h[i], h[p])) break; [h[i], h[p]] = [h[p], h[i]]; i = p; } }
function heapPop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last; let i = 0;
    for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && lt(h[l], h[m])) m = l; if (r < h.length && lt(h[r], h[m])) m = r; if (m === i) break; [h[i], h[m]] = [h[m], h[i]]; i = m; }
  }
  return top;
}

// Greedy split order: the leaf with the best weighted error drop per extra bit first.
function splitOrder(planes) {
  const heap = [];
  const push = (p, L, i) => {
    const P = planes[p];
    if (L + 1 >= P.sizes.length) return;
    const ch = P.children(L, i);
    let de = P.lv[L].err[i], db = 4 - P.leafBits(L, i);
    for (const c of ch) { de -= P.lv[L + 1].err[c]; db += P.leafBits(L + 1, c); }
    heapPush(heap, [-P.w * de / Math.max(db, 1), p, L, i]);
  };
  planes.forEach((P, p) => { const k = (P.n / P.sizes[0]) ** 2; for (let i = 0; i < k; i++) push(p, 0, i); });
  const order = [];
  while (heap.length) {
    const [, p, L, i] = heapPop(heap);
    order.push(key(p, L, i));
    for (const c of planes[p].children(L, i)) push(p, L + 1, c);
  }
  return order;
}
const key = (p, L, i) => (p << 24) | (L << 20) | i;

class BitWriter {
  constructor() { this.buf = new Uint8Array(4096); this.n = 0; }
  put(v, bits) {
    for (let k = bits - 1; k >= 0; k--) {
      if ((this.n >> 3) >= this.buf.length) { const b = new Uint8Array(this.buf.length * 2); b.set(this.buf); this.buf = b; }
      if ((v >>> k) & 1) this.buf[this.n >> 3] |= 0x80 >> (this.n & 7);
      this.n++;
    }
  }
  bytes() { return this.buf.slice(0, (this.n + 7) >> 3); }
}

class BitReader {
  constructor(b) { this.b = b; this.p = 0; this.end = b.length * 8; }
  get(bits) {
    if (this.p + bits > this.end) throw new LinkError('short', 'The link ends too early.');
    let v = 0;
    for (let k = 0; k < bits; k++, this.p++) v = (v << 1) | ((this.b[this.p >> 3] >> (7 - (this.p & 7))) & 1);
    return v;
  }
}

export function crc16(bytes, from = 0) {
  let c = 0xffff;
  for (let i = from; i < bytes.length; i++) {
    c ^= bytes[i] << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64REV = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64REV[B64.charCodeAt(i)] = i;
B64REV[43] = 62; B64REV[47] = 63; // '+' '/' (standard base64, as some apps rewrite)

export function toB64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0, v = (a << 16) | (b << 8) | c, left = bytes.length - i;
    s += B64[v >> 18] + B64[(v >> 12) & 63] + (left > 1 ? B64[(v >> 6) & 63] : '') + (left > 2 ? B64[v & 63] : '');
  }
  return s;
}

export function fromB64url(s) {
  s = s.replace(/=+$/, '');
  if (s.length % 4 === 1) throw new LinkError('short', 'The link ends too early.');
  const out = new Uint8Array(Math.floor(s.length * 3 / 4));
  let acc = 0, bits = 0, o = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i), v = c < 128 ? B64REV[c] : -1;
    if (v < 0) throw new LinkError('chars', 'The link has characters that do not belong in it.');
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; }
  }
  return out;
}

function serialize(planes, splits, n) {
  const bw = new BitWriter();
  bw.put(n / 16, 6);
  planes.forEach((P, p) => {
    const rec = (L, i) => {
      if (L + 1 < P.sizes.length) {
        const sp = splits.has(key(p, L, i));
        bw.put(sp ? 1 : 0, 1);
        if (sp) { for (const c of P.children(L, i)) rec(L + 1, c); return; }
      }
      const l = P.lv[L];
      bw.put(l.s[i], S_BITS); bw.put(l.o[i], O_BITS);
      if (l.s[i] !== S_ZERO) { bw.put(l.dom[i], P.dbits[L]); bw.put(l.iso[i], ISO_BITS); }
    };
    const k = (P.n / P.sizes[0]) ** 2;
    for (let i = 0; i < k; i++) rec(0, i);
  });
  const body = bw.bytes(), out = new Uint8Array(body.length + 3), crc = crc16(body);
  out[0] = VERSION; out[1] = crc >> 8; out[2] = crc & 255; out.set(body, 3);
  return toB64url(out);
}

// ycc: [Y (n*n), Cb (n/4)^2, Cr (n/4)^2] Float64Arrays/arrays, values 0..255.
// budgets: payload length caps in chars (Infinity = every split). Returns one code per budget.
export function encode(ycc, budgets = [Infinity], onProgress) {
  const n = Math.round(Math.sqrt(ycc[0].length));
  if (n !== N) throw new Error(`encode: expected ${N}x${N}, got ${n}`);
  const specs = planeSpecs(n), W = [1, 0.5 * 16, 0.5 * 16]; // a chroma pixel covers 16 luma pixels; half weight
  // progress: each level weighted by its search work (candidates × ranges × (pixels + per-candidate overhead))
  const work = specs.map(([pn, sizes, ds]) => sizes.map((R, L) => levelDoms(pn, R, ds[L])[0] * 8 * (pn / R) ** 2 * (R * R + 24)));
  const total = work.flat().reduce((a, b) => a + b, 0);
  let before = 0;
  const planes = specs.map(([pn, sizes, ds], k) => {
    const base = before; before += work[k].reduce((a, b) => a + b, 0);
    const tick = onProgress && ((L, f) => onProgress((base + work[k].slice(0, L).reduce((a, b) => a + b, 0) + f * work[k][L]) / total));
    return new Plane(Float64Array.from(ycc[k]), pn, sizes, ds, W[k], tick);
  });
  const order = splitOrder(planes);
  return budgets.map(budget => {
    let lo = 0, hi = order.length, best = null;
    while (lo <= hi) {
      const k = (lo + hi) >> 1, code = serialize(planes, new Set(order.slice(0, k)), n);
      if (code.length <= budget) { best = code; lo = k + 1; } else hi = k - 1;
    }
    if (!best) throw new Error('encode: budget too small');
    return best;
  });
}

// ---------- decoding (untrusted input: validate everything) ----------

export function parse(code) {
  if (typeof code !== 'string' || !code) throw new LinkError('empty', 'There is no face in this link.');
  const bytes = fromB64url(code);
  if (bytes.length < 4) throw new LinkError('short', 'The link ends too early.');
  if (bytes[0] !== 1) {
    throw bytes[0] > 1 && bytes[0] < 16 ? new LinkError('version', 'This link was made by a newer version of the page. Reload to update.')
      : new LinkError('corrupt', 'This link is damaged.');
  }
  return parseV1(bytes);
}

function parseV1(bytes) {
  if (((bytes[1] << 8) | bytes[2]) !== crc16(bytes, 3)) {
    throw new LinkError('checksum', 'Part of this link is missing or changed (it may have been cut off when it was sent).');
  }
  const br = new BitReader(bytes.subarray(3)), n = br.get(6) * 16;
  if (n !== N) throw new LinkError('corrupt', 'This link is damaged.');
  const planes = planeSpecs(n).map(([PN, sizes, dsteps]) => {
    const geo = sizes.map((R, L) => levelDoms(PN, R, dsteps[L])[0]), dbits = geo.map(bitsFor);
    const leaves = []; // [y, x, R, dstep, si, oi, dom, iso]
    const rec = (L, y, x) => {
      const R = sizes[L];
      if (L + 1 < sizes.length && br.get(1)) {
        const h = R / 2;
        rec(L + 1, y, x); rec(L + 1, y, x + h); rec(L + 1, y + h, x); rec(L + 1, y + h, x + h);
        return;
      }
      const si = br.get(S_BITS), oi = br.get(O_BITS);
      if (si >= S_COUNT) throw new LinkError('corrupt', 'This link is damaged.'); // would break |s| ≤ 0.8
      let dom = 0, iso = 0;
      if (si !== S_ZERO) {
        dom = br.get(dbits[L]); iso = br.get(ISO_BITS);
        if (dom >= geo[L]) throw new LinkError('corrupt', 'This link is damaged.');
      }
      leaves.push([y, x, R, dsteps[L], si, oi, dom, iso]);
    };
    const n0 = PN / sizes[0];
    for (let i = 0; i < n0 * n0; i++) rec(0, Math.floor(i / n0) * sizes[0], (i % n0) * sizes[0]);
    return { PN, leaves };
  });
  const rest = br.end - br.p;
  if (rest >= 8 || (rest > 0 && br.get(rest) !== 0)) throw new LinkError('corrupt', 'This link is damaged.');
  return { n, planes };
}

// Per output pixel: index into pool2 of the plane, and s, o. scale 2 decodes the same code at twice the size.
function buildMaps(PN, leaves, scale) {
  const M = PN * scale, Pm = M / 2;
  // Float64, not Float32: fround(0.8) = 0.80000001 would let a step stretch distances by 0.950000003, not 0.95
  const idx = new Int32Array(M * M), S = new Float64Array(M * M), O = new Float64Array(M * M);
  const edge = new Uint8Array(M * M); // 1: first column of a range block (not the image's), 2: first row (deblock)
  for (const [y, x, R, ds, si, oi, dom, iso] of leaves) {
    const s = sLevel(si), o = oi * O_STEP + OP_LO - s * 128, Rs = R * scale;
    const nd = (PN - 2 * R) / ds + 1, dy = Math.floor(dom / nd), dx = dom % nd;
    const py = (dy * ds / 2) * scale, px = (dx * ds / 2) * scale, perm = isoPerms(Rs)[iso];
    for (let i = 0; i < Rs; i++) for (let j = 0; j < Rs; j++) {
      const src = perm[i * Rs + j], si2 = Math.floor(src / Rs), sj = src % Rs, k = (y * scale + i) * M + x * scale + j;
      idx[k] = (py + si2) * Pm + px + sj; S[k] = s; O[k] = o;
      edge[k] = (j === 0 && x > 0 ? 1 : 0) | (i === 0 && y > 0 ? 2 : 0);
    }
  }
  return { M, idx, S, O, edge };
}

export class Decoder {
  constructor(code, scale = 1) {
    const { n, planes } = typeof code === 'string' ? parse(code) : code;
    this.n = n * scale; this.scale = scale;
    this.maps = planes.map(({ PN, leaves }) => buildMaps(PN, leaves, scale));
    this.pools = this.maps.map(m => new Float64Array((m.M / 2) ** 2));
  }
  // one step of x ← (1−a)·x + a·W(x), in place on the planes (a = 1: the plain map W)
  step(x, a = ALPHA) {
    this.maps.forEach(({ M, idx, S, O }, p) => {
      const P = pool2(x[p], M, this.pools[p]), v = x[p];
      for (let k = 0; k < v.length; k++) {
        let w = S[k] * P[idx[k]] + O[k];
        w = w < 0 ? 0 : w > 255 ? 255 : w;
        v[k] = a === 1 ? w : (1 - a) * v[k] + a * w;
      }
    });
    return x;
  }
  fixedPoint(iters = 60) {
    const x = this.maps.map(m => new Float64Array(m.M * m.M).fill(128));
    for (let i = 0; i < iters; i++) this.step(x, 1);
    return x;
  }
}

// ---------- colour ----------

// RGBA bytes (n×n) → [Y n×n, Cb, Cr at n/4 (4×4 box average)], JFIF YCbCr (same as PIL)
export function rgbaToYcc(rgba, n) {
  const Y = new Float64Array(n * n), c = n / 4, Cb = new Float64Array(c * c), Cr = new Float64Array(c * c);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const k = y * n + x, r = rgba[4 * k], g = rgba[4 * k + 1], b = rgba[4 * k + 2], ck = (y >> 2) * c + (x >> 2);
    Y[k] = 0.299 * r + 0.587 * g + 0.114 * b;
    Cb[ck] += (128 - 0.168736 * r - 0.331264 * g + 0.5 * b) / 16;
    Cr[ck] += (128 + 0.5 * r - 0.418688 * g - 0.081312 * b) / 16;
  }
  return [Y, Cb, Cr];
}

// bilinear upsample (pixel centres, clamped edges)
function upsample(a, m, n) {
  const out = new Float64Array(n * n), f = m / n;
  for (let y = 0; y < n; y++) {
    const sy = Math.min(m - 1, Math.max(0, (y + 0.5) * f - 0.5)), y0 = Math.floor(sy), y1 = Math.min(m - 1, y0 + 1), wy = sy - y0;
    for (let x = 0; x < n; x++) {
      const sx = Math.min(m - 1, Math.max(0, (x + 0.5) * f - 0.5)), x0 = Math.floor(sx), x1 = Math.min(m - 1, x0 + 1), wx = sx - x0;
      out[y * n + x] = (a[y0 * m + x0] * (1 - wx) + a[y0 * m + x1] * wx) * (1 - wy) + (a[y1 * m + x0] * (1 - wx) + a[y1 * m + x1] * wx) * wy;
    }
  }
  return out;
}

// planes → RGBA bytes at the Y plane's size
export function yccToRgba(x, out) {
  const n = Math.round(Math.sqrt(x[0].length)), c = Math.round(Math.sqrt(x[1].length));
  const cb = upsample(x[1], c, n), cr = upsample(x[2], c, n);
  out ||= new Uint8ClampedArray(n * n * 4);
  for (let k = 0; k < n * n; k++) {
    const Y = x[0][k], b = cb[k] - 128, r = cr[k] - 128;
    out[4 * k] = Y + 1.402 * r; out[4 * k + 1] = Y - 0.344136 * b - 0.714136 * r; out[4 * k + 2] = Y + 1.772 * b; out[4 * k + 3] = 255;
  }
  return out;
}

// The final frame: the same code decoded at 2× size (Y 256, chroma 64), started from x upscaled. dec2 = new Decoder(code, 2)
export function sharpen(dec2, x, iters = 12) {
  const big = scalePlanes(x, 2);
  for (let i = 0; i < iters; i++) dec2.step(big, 1);
  return big;
}

// The frame shown last: the same code decoded at 2× size from x, then deblocked. Display only (x is not changed).
export const finalFrame = (dec2, x) => deblock(dec2, sharpen(dec2, x));

// Display-only smoothing across range-block edges (H.264-style loop filter): a small step between two blocks is a
// seam the code made, so it is filtered; a big step is a real edge in the face and is kept. Never fed back into the
// morph state. x: planes decoded by dec (same size). Returns new planes.
export function deblock(dec, x, { A = 96, B = 40, tc = 16 } = {}) { // tuned on half the rig photos, held on the other half
  return dec.maps.map(({ M, edge }, p) => {
    const v = Float64Array.from(x[p]);
    for (const [bit, st] of [[1, 1], [2, M]]) { // vertical edges (step along a row), then horizontal
      for (let k = 0; k < v.length; k++) {
        if (!(edge[k] & bit)) continue;
        const c = bit === 1 ? k % M : (k / M) | 0;
        if (c < 2 || c + 1 >= M) continue;
        const p0 = v[k - st], p1 = v[k - 2 * st], q0 = v[k], q1 = v[k + st];
        if (!(Math.abs(p0 - q0) < A && Math.abs(p1 - p0) < B && Math.abs(q1 - q0) < B)) continue;
        const d = Math.max(-tc, Math.min(tc, (4 * (q0 - p0) + (p1 - q1)) / 8));
        v[k - st] = p0 + d; v[k] = q0 - d;
      }
    }
    return v;
  });
}

// bilinear resize of planes (start image for the 2× decode)
export function scalePlanes(x, factor) {
  return x.map(p => { const m = Math.round(Math.sqrt(p.length)); return upsample(p, m, m * factor); });
}
