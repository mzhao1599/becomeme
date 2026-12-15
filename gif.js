// Minimal animated GIF encoder, the last fallback for the share clip (browsers with no video recording).
// Fixed 6×7×6 colour cube with 4×4 ordered dithering (no palette search), LZW with 8-bit codes, looping.
const LR = 6, LG = 7, LB = 6;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16 - 0.5);

function palette() {
  const p = new Uint8Array(256 * 3);
  for (let r = 0; r < LR; r++) for (let g = 0; g < LG; g++) for (let b = 0; b < LB; b++) {
    const i = (r * LG + g) * LB + b;
    p[3 * i] = Math.round(r * 255 / (LR - 1)); p[3 * i + 1] = Math.round(g * 255 / (LG - 1)); p[3 * i + 2] = Math.round(b * 255 / (LB - 1));
  }
  return p;
}

function indices(rgba, w, h) {
  const out = new Uint8Array(w * h);
  const q = (v, L, d) => Math.max(0, Math.min(L - 1, Math.round(v * (L - 1) / 255 + d)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x, d = BAYER[(y & 3) * 4 + (x & 3)];
    out[k] = (q(rgba[4 * k], LR, d) * LG + q(rgba[4 * k + 1], LG, d)) * LB + q(rgba[4 * k + 2], LB, d);
  }
  return out;
}

function lzw(px, out) {
  const MIN = 8, CLEAR = 256, EOI = 257;
  let size = MIN + 1, next = EOI + 1, dict = new Map(), acc = 0, nb = 0, block = [];
  const emit = c => {
    acc |= c << nb; nb += size;
    while (nb >= 8) { block.push(acc & 255); acc >>>= 8; nb -= 8; if (block.length === 255) { out.push(255, ...block); block = []; } }
  };
  out.push(MIN);
  emit(CLEAR);
  let cur = px[0];
  for (let i = 1; i < px.length; i++) {
    const k = cur * 256 + px[i], hit = dict.get(k);
    if (hit !== undefined) { cur = hit; continue; }
    emit(cur);
    if (next < 4096) { dict.set(k, next++); if (next > (1 << size) && size < 12) size++; }
    else { emit(CLEAR); dict = new Map(); size = MIN + 1; next = EOI + 1; }
    cur = px[i];
  }
  emit(cur); emit(EOI);
  if (nb > 0) block.push(acc & 255);
  if (block.length) out.push(block.length, ...block);
  out.push(0);
}

// frames: RGBA arrays (w×h); delay in 1/100 s (one number, or one per frame)
export function encodeGif(frames, w, h, delay) {
  const out = [], u16 = v => out.push(v & 255, v >> 8);
  out.push(...[...'GIF89a'].map(c => c.charCodeAt(0)));
  u16(w); u16(h); out.push(0xf7, 0, 0); // global colour table of 256
  out.push(...palette());
  out.push(0x21, 0xff, 11, ...[...'NETSCAPE2.0'].map(c => c.charCodeAt(0)), 3, 1, 0, 0, 0); // loop forever
  frames.forEach((f, i) => {
    out.push(0x21, 0xf9, 4, 0, 0, 0, 0, 0); u16Patch(out, out.length - 4, Array.isArray(delay) ? delay[i] : delay);
    out.push(0x2c); u16(0); u16(0); u16(w); u16(h); out.push(0);
    lzw(indices(f, w, h), out);
  });
  out.push(0x3b);
  return new Blob([Uint8Array.from(out)], { type: 'image/gif' });
}
function u16Patch(a, at, v) { a[at] = v & 255; a[at + 1] = v >> 8; }
