// Photo intake: any file the browser can decode → a canvas (≤ MAX px on the long side, EXIF orientation applied,
// transparency flattened onto white), and a square crop of it → 128×128 RGBA, area-averaged.
import { yccToRgba } from './codec.js';

export const MAX = 1600;

export class PhotoError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const isHeic = f => /image\/hei[cf]/i.test(f?.type || '') || /\.hei[cf]$/i.test(f?.name || '');

// The size as shown (EXIF orientation applied), from an <img> that is loaded but never drawn: browsers decode pixels
// only to paint, so this reads the header, not a 48 MP bitmap.
async function shownSize(blob) {
  const url = URL.createObjectURL(blob), img = new Image();
  try {
    img.src = url;
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    return [img.naturalWidth, img.naturalHeight];
  } finally { URL.revokeObjectURL(url); }
}

// Decode straight to ≤ MAX px where the browser can (createImageBitmap resize): a 24-48 MP phone photo decoded at
// full size is 100-190 MB, enough for iOS to kill the tab.
async function decode(blob) {
  let w = 0, h = 0;
  try { [w, h] = await shownSize(blob); } catch {}
  const k = w && h ? MAX / Math.max(w, h) : 1;
  if (k < 1) {
    try {
      const b = await createImageBitmap(blob, { imageOrientation: 'from-image', resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: 'high' });
      // an engine that ignores the resize, or resizes before turning the photo upright, gets the plain path below
      if (Math.max(b.width, b.height) <= MAX + 1 && Math.abs(b.width / b.height - w / h) < 0.02 * (w / h)) return b;
      b.close();
    } catch {}
  }
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch {}
  // older engines: an <img> element (also applies EXIF orientation in current browsers)
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url; await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}

// YCbCr planes → a canvas at the Y plane's size (a fresh one unless given)
export function planesToCanvas(x, canvas = document.createElement('canvas')) {
  const n = Math.round(Math.sqrt(x[0].length));
  canvas.width = canvas.height = n;
  canvas.getContext('2d').putImageData(new ImageData(yccToRgba(x), n, n), 0, 0);
  return canvas;
}

// file: a File/Blob, or a URL string (samples)
export async function loadPhoto(file) {
  let blob = file;
  if (typeof file === 'string') blob = await (await fetch(file)).blob();
  if (blob.type && !/^image\//.test(blob.type) && !isHeic(blob)) throw new PhotoError('type', 'That file is not a photo. Pick a JPEG, PNG, WebP or GIF.');
  let src;
  try { src = await decode(blob); } catch {
    throw isHeic(blob)
      ? new PhotoError('heic', 'This browser cannot open HEIC photos. On iPhone, pick the photo from the Photos list (it converts automatically), or set Settings → Camera → Formats → Most Compatible. A screenshot of the photo also works.')
      : new PhotoError('decode', 'This photo could not be opened here. Try another one, or a screenshot of it.');
  }
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
  if (!w || !h) throw new PhotoError('decode', 'This photo could not be opened here. Try another one.');
  const k = Math.min(1, MAX / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); // flatten transparency
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  src.close?.();
  return c;
}

// A first guess at the face square: the browser's face detector where there is one, else the centre (upper part
// for a portrait photo, where faces usually are). Returns { x, y, size } in canvas pixels.
export async function guessCrop(c) {
  const w = c.width, h = c.height, side = Math.min(w, h);
  if (globalThis.FaceDetector) {
    try {
      const [f] = await new FaceDetector({ maxDetectedFaces: 1, fastMode: true }).detect(c);
      if (f) {
        const b = f.boundingBox, s = Math.min(side, Math.max(b.width, b.height) * 1.9);
        const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
        return { x: clamp(cx - s / 2, 0, w - s), y: clamp(cy - s / 2.2, 0, h - s), size: s };
      }
    } catch {}
  }
  return { x: (w - side) / 2, y: h > w ? (h - side) * 0.3 : (h - side) / 2, size: side };
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// crop square → n×n RGBA: the browser scales to 4n (smooth), then a 4×4 box average (no aliasing from big photos)
export function cropPixels(c, { x, y, size }, n = 128) {
  const big = document.createElement('canvas'); big.width = big.height = 4 * n;
  const g = big.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, 4 * n, 4 * n);
  g.imageSmoothingQuality = 'high';
  g.drawImage(c, x, y, size, size, 0, 0, 4 * n, 4 * n);
  const a = g.getImageData(0, 0, 4 * n, 4 * n).data, out = new Uint8ClampedArray(n * n * 4), W = 4 * n;
  for (let yy = 0; yy < n; yy++) for (let xx = 0; xx < n; xx++) {
    let r = 0, gg = 0, b = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const p = ((4 * yy + i) * W + 4 * xx + j) * 4; r += a[p]; gg += a[p + 1]; b += a[p + 2]; }
    const o = (yy * n + xx) * 4; out[o] = r / 16; out[o + 1] = gg / 16; out[o + 2] = b / 16; out[o + 3] = 255;
  }
  return out;
}
