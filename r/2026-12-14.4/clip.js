// Share clip: the friend's photo melting into the face, with the address burned in. Same approach as Blockshot's
// share.js: MP4 (H.264) via WebCodecs + mp4-muxer 5.2.2 (MIT, vendored byte for byte from npm in vendor/, so making a
// clip sends nothing over the network), else MediaRecorder (MP4 or WebM, real time), else an animated GIF (gif.js).
import { SITE } from './link.js';
import { encodeGif } from './gif.js';

const FPS = 30, HOLD0 = 0.8, MORPH = 4.6, HOLD1 = 1.6, END = 1.3; // seconds
const SECONDS = HOLD0 + MORPH + HOLD1 + END;
const BG = '#14101f', INK = '#fff', ACC = '#ffcf4a', SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const yieldTask = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
const ease = x => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);

function text(g, s, x, y, font, color) { g.font = font; g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, x, y); }
function pill(g, s, cx, cy, font, bg, fg, padX, h) {
  g.font = font; const w = g.measureText(s).width + padX * 2;
  g.beginPath(); g.roundRect(cx - w / 2, cy - h / 2, w, h, h / 2); g.fillStyle = bg; g.fill();
  text(g, s, cx, cy, font, fg);
}

// frames: canvases, frame i = step i of the morph; the last one redraws the step before it at 2× size
function painter(W, H, frames) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), s = W / 720, side = Math.round(620 * s), x0 = (W - side) / 2, y0 = Math.round(250 * s);
  const last = frames.length - 1;
  return { canvas: c, paint(t) {
    g.fillStyle = BG; g.fillRect(0, 0, W, H);
    text(g, 'Any photo becomes this face', W / 2, 120 * s, `700 ${46 * s}px ${SANS}`, INK);
    text(g, 'The face is stored in the link.', W / 2, 180 * s, `400 ${30 * s}px ${SANS}`, '#cfc8e8');
    // frame position: hold the start, morph through every frame (crossfade between steps), hold the face
    const f = t < HOLD0 ? 0 : t < HOLD0 + MORPH ? ease((t - HOLD0) / MORPH) * last : last;
    const k = Math.floor(f), a = f - k;
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.save(); g.beginPath(); g.roundRect(x0, y0, side, side, 24 * s); g.clip();
    g.drawImage(frames[k], x0, y0, side, side);
    if (a > 0 && k < last) { g.globalAlpha = a; g.drawImage(frames[k + 1], x0, y0, side, side); g.globalAlpha = 1; }
    g.restore();
    const step = Math.min(Math.round(f), last - 1);
    text(g, step === 0 ? 'your photo' : `step ${step}`, W / 2, y0 + side + 60 * s, `600 ${38 * s}px ${SANS}`, ACC);
    text(g, 'Each step shrinks distances by at least 5%,', W / 2, y0 + side + 130 * s, `400 ${28 * s}px ${SANS}`, '#cfc8e8');
    text(g, 'so every starting picture ends at the same face.', W / 2, y0 + side + 172 * s, `400 ${28 * s}px ${SANS}`, '#cfc8e8');
    pill(g, SITE, W / 2, H - 110 * s, `700 ${40 * s}px ${SANS}`, ACC, '#1b1300', 34 * s, 84 * s);
    const e = Math.max(0, Math.min(1, (t - (HOLD0 + MORPH + HOLD1)) / 0.35));
    if (e > 0) {
      g.globalAlpha = e; g.fillStyle = BG; g.fillRect(0, 0, W, H);
      text(g, 'Become Me', W / 2, H / 2 - 120 * s, `800 ${84 * s}px ${SANS}`, INK);
      text(g, 'Turn your face into a link.', W / 2, H / 2 - 20 * s, `400 ${38 * s}px ${SANS}`, '#cfc8e8');
      text(g, 'Any photo dropped in becomes you.', W / 2, H / 2 + 30 * s, `400 ${38 * s}px ${SANS}`, '#cfc8e8');
      pill(g, SITE, W / 2, H / 2 + 150 * s, `700 ${44 * s}px ${SANS}`, ACC, '#1b1300', 36 * s, 92 * s);
      g.globalAlpha = 1;
    }
  } };
}

async function pickH264(W, H) {
  if (!globalThis.VideoEncoder) return null;
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) {
    const cfg = { codec, width: W, height: H, framerate: FPS, bitrate: 4e6, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch {}
  }
  return null;
}

async function mp4(cfg, p, onProgress) {
  const { Muxer, ArrayBufferTarget } = await import('./vendor/mp4-muxer.js');
  const muxer = new Muxer({ target: new ArrayBufferTarget(), fastStart: 'in-memory', firstTimestampBehavior: 'offset',
    video: { codec: 'avc', width: cfg.width, height: cfg.height, frameRate: FPS } });
  let err = null;
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => { err = e; } });
  try {
    enc.configure(cfg);
    const n = Math.round(SECONDS * FPS);
    for (let i = 0; i < n; i++) {
      p.paint(i / FPS);
      const f = new VideoFrame(p.canvas, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      enc.encode(f, { keyFrame: i % FPS === 0 }); f.close();
      while (enc.encodeQueueSize > 4 && !err) await yieldTask();
      if (err) throw err;
      onProgress((i + 1) / n);
      if (i % 4 === 0) await yieldTask();
    }
    await enc.flush();
    if (err) throw err;
  } finally { if (enc.state !== 'closed') enc.close(); }
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

async function recorded(p, onProgress) {
  const type = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find(t => MediaRecorder.isTypeSupported(t));
  const stream = p.canvas.captureStream(0), track = stream.getVideoTracks()[0];
  const push = track.requestFrame ? () => track.requestFrame() : stream.requestFrame ? () => stream.requestFrame() : () => {};
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 4e6 }), parts = [];
  rec.ondataavailable = e => e.data.size && parts.push(e.data);
  const done = new Promise(r => { rec.onstop = r; });
  rec.start();
  const t0 = performance.now(), n = Math.round(SECONDS * FPS);
  try {
    for (let i = 0; i < n; i++) {
      p.paint(i / FPS); push(); onProgress((i + 1) / n);
      const wait = t0 + (i + 1) * 1000 / FPS - performance.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
    }
  } finally { rec.stop(); await done; track.stop(); }
  return new Blob(parts, { type: (rec.mimeType || type).split(';')[0] });
}

async function gif(frames, onProgress) {
  const W = 360, H = 640, p = painter(W, H, frames), out = [], delays = [], g = p.canvas.getContext('2d', { willReadFrequently: true });
  const n = Math.round(SECONDS * 10);
  for (let i = 0; i < n; i++) {
    p.paint(i / 10);
    const px = g.getImageData(0, 0, W, H).data, prev = out.at(-1);
    if (prev && px.every((v, k) => v === prev[k])) delays[delays.length - 1] += 10; // a held frame: lengthen the last one
    else { out.push(px); delays.push(10); }
    onProgress(0.8 * (i + 1) / n); await yieldTask();
  }
  const blob = encodeGif(out, W, H, delays);
  onProgress(1);
  return blob;
}

// mode: 'auto' (best available), or force 'mp4' | 'recorder' | 'gif' (tests)
export async function makeClip(frames, onProgress = () => {}, mode = 'auto') {
  const W = 720, H = 1280;
  if (mode === 'auto' || mode === 'mp4') {
    const cfg = await pickH264(W, H);
    if (cfg) {
      try { return await mp4(cfg, painter(W, H, frames), onProgress); }
      catch (e) { console.warn('clip: H.264 encode failed, trying the next way', e); }
    }
  }
  if ((mode === 'auto' || mode === 'recorder') && globalThis.MediaRecorder && HTMLCanvasElement.prototype.captureStream) {
    try { return await recorded(painter(W, H, frames), onProgress); }
    catch (e) { console.warn('clip: MediaRecorder failed, making a GIF', e); }
  }
  return gif(frames, onProgress);
}
