// Become Me. Two screens on one page:
//   make  (no #): photo → square crop → fractal code (worker) → link
//   open  (#<code>): the friend drops any photo and watches it iterate into the face stored in the link
// Morph state stays as float YCbCr planes the whole time (never read back from 8-bit pixels), so every start
// really converges to the one fixed point.
import { Decoder, parse, rgbaToYcc, yccToRgba, sharpen, deblock, ALPHA, N, LinkError } from './codec.js';
import { payloadFrom, linkFor } from './link.js';
import { loadPhoto, guessCrop, cropPixels, PhotoError } from './image.js';
import { saveFile } from './save.js';
import { startDemo } from './demo.js';

const $ = id => document.getElementById(id);
const FRAMES = 40; // morph steps shown; then one 2× decode of the same code for the final frame
const sample = f => new URL('./samples/', import.meta.url).href + f + '.jpg'; // inside r/<VERSION>/ in a release
const SAMPLES = { statue: sample('statue'), hupa: sample('hupa'), bulldog: sample('bulldog'), trulli: sample('trulli') };
const fmt = n => n.toLocaleString('en-US');
const say = (el, t, bad = false) => { el.textContent = t; el.classList.toggle('bad', bad); };
const coarse = matchMedia('(pointer: coarse)').matches;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const into = el => el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });

// ---------- routing ----------
function route() {
  const code = payloadFrom(location.hash);
  $('make').hidden = !!code; $('open').hidden = !code;
  document.body.dataset.screen = code ? 'open' : 'make';
  if (code) openLink(code); else { document.title = 'Become Me: turn your face into a link'; showDemo(); }
  scrollTo(0, 0);
}

// the looping demo at the top of the make screen (started the first time that screen shows, after it has drawn)
let demo = null;
function showDemo() {
  if (demo) { demo.then(d => d?.sync()); return; }
  demo = new Promise(r => requestAnimationFrame(() => setTimeout(r)))
    .then(() => startDemo($('demo'), $('demoToggle'), SAMPLES.trulli, () => !$('make').hidden))
    .catch(e => { console.warn('demo', e); return null; });
}
addEventListener('hashchange', route);

// ---------- photo pickers (shared) ----------
// Two hidden <input type=file> in the page (one with capture=user, which opens the front camera on phones). What a
// picked photo is for depends on the screen: the face to encode, or the friend's start picture.
const usePicked = f => f && (document.body.dataset.screen === 'open' ? startFromPhoto(f) : usePhoto(f));
for (const id of ['file', 'fileCam']) $(id).addEventListener('change', e => { usePicked(e.target.files[0]); e.target.value = ''; });
const pickFile = capture => $(capture ? 'fileCam' : 'file').click();

async function webcam() {
  const dlg = $('cam'), video = $('camVideo');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 1280 } }); }
  catch { // no camera or no permission: say so, and offer the file picker (it may be ignored without a fresh tap)
    say($(document.body.dataset.screen === 'open' ? 'openMsg' : 'makeMsg'), 'No camera here (or it is blocked). Choose a photo instead.', true);
    pickFile('user'); return null;
  }
  video.srcObject = stream; dlg.showModal();
  const shot = await new Promise(res => {
    $('camSnap').onclick = () => {
      const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight;
      const g = c.getContext('2d'); g.translate(c.width, 0); g.scale(-1, 1); g.drawImage(video, 0, 0); // mirror, like the preview
      c.toBlob(b => res(b), 'image/jpeg', 0.92);
    };
    dlg.onclose = () => res(null);
  });
  stream.getTracks().forEach(t => t.stop());
  if (dlg.open) dlg.close();
  return shot;
}
const takePhoto = async () => { if (coarse) pickFile('user'); else usePicked(await webcam()); };

// A photo dropped anywhere on the page is used (never let the browser open it in place of the page).
addEventListener('dragover', e => { e.preventDefault(); $('stage').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('stage').classList.remove('over'); });
addEventListener('drop', e => {
  e.preventDefault(); $('stage').classList.remove('over');
  const files = [...(e.dataTransfer?.files || [])];
  usePicked(files.find(f => /^image\//.test(f.type) || /\.hei[cf]$/i.test(f.name)) || files[0]);
});

// ---------- make: crop ----------
const crop = { img: null, x: 0, y: 0, size: 0 }; // crop square in image pixels
const cropCanvas = $('crop');

let cropFrame = 0;
function drawCrop() { cropFrame ||= requestAnimationFrame(paintCrop); } // at most one repaint per display frame
function paintCrop() {
  cropFrame = 0;
  const c = cropCanvas, g = c.getContext('2d'), D = c.width;
  g.fillStyle = '#000'; g.fillRect(0, 0, D, D);
  if (!crop.img) return;
  g.imageSmoothingQuality = 'high';
  g.drawImage(crop.img, crop.x, crop.y, crop.size, crop.size, 0, 0, D, D);
}
function clampCrop() {
  const w = crop.img.width, h = crop.img.height;
  crop.size = Math.max(Math.min(w, h) / 8, Math.min(crop.size, w, h));
  crop.x = Math.max(0, Math.min(w - crop.size, crop.x)); crop.y = Math.max(0, Math.min(h - crop.size, crop.y));
}
function zoomAt(factor, fx = 0.5, fy = 0.5) { // fx, fy: focus point as a fraction of the crop square
  const px = crop.x + fx * crop.size, py = crop.y + fy * crop.size;
  crop.size /= factor; crop.x = px - fx * crop.size; crop.y = py - fy * crop.size;
  clampCrop(); syncZoom(); drawCrop();
}
function syncZoom() { $('zoom').value = String(Math.log2(Math.min(crop.img.width, crop.img.height) / crop.size)); }

{
  const pts = new Map(); let pinch = null;
  cropCanvas.addEventListener('pointerdown', e => { cropCanvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); });
  cropCanvas.addEventListener('pointermove', e => {
    if (!crop.img || !pts.has(e.pointerId)) return;
    const prev = pts.get(e.pointerId), k = crop.size / cropCanvas.clientWidth;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) { crop.x -= (e.clientX - prev[0]) * k; crop.y -= (e.clientY - prev[1]) * k; clampCrop(); drawCrop(); }
    else if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) zoomAt(d / pinch);
      pinch = d;
    }
  });
  const up = e => { pts.delete(e.pointerId); pinch = null; };
  cropCanvas.addEventListener('pointerup', up); cropCanvas.addEventListener('pointercancel', up);
  cropCanvas.addEventListener('wheel', e => {
    e.preventDefault(); const r = cropCanvas.getBoundingClientRect();
    zoomAt(Math.exp(-e.deltaY / 400), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  }, { passive: false });
  cropCanvas.addEventListener('keydown', e => { // arrows move the photo, + and − zoom (Shift: bigger steps)
    if (!crop.img) return;
    const step = crop.size * (e.shiftKey ? 0.1 : 0.02), mv = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (mv) { crop.x -= mv[0] * step; crop.y -= mv[1] * step; clampCrop(); drawCrop(); }
    else if (e.key === '+' || e.key === '=') zoomAt(e.shiftKey ? 1.25 : 1.06);
    else if (e.key === '-' || e.key === '_') zoomAt(e.shiftKey ? 1 / 1.25 : 1 / 1.06);
    else return;
    e.preventDefault();
  });
  $('zoom').addEventListener('input', () => {
    const want = Math.min(crop.img.width, crop.img.height) / 2 ** +$('zoom').value;
    zoomAt(crop.size / want);
  });
}

async function usePhoto(file) {
  const msg = $('makeMsg');
  say(msg, 'Opening the photo…');
  try {
    crop.img = await loadPhoto(file);
    Object.assign(crop, await guessCrop(crop.img));
    clampCrop(); syncZoom(); drawCrop();
    $('cropBox').hidden = false; $('result').hidden = true; say(msg, '');
    into($('cropBox'));
  } catch (e) {
    photoFailed(msg, e);
  }
}

function photoFailed(msg, e) {
  say(msg, e instanceof PhotoError ? e.message : 'This photo could not be opened here. Try another one.', true);
  if (!(e instanceof PhotoError)) console.warn(e);
}

// ---------- make: encode ----------
let worker = null, jobId = 0;
function encodeInWorker(ycc, onProgress) {
  // ?v=VERSION in dev (import maps do not reach workers); a release keeps the worker inside r/<VERSION>/ by path
  worker ||= new Worker(new URL('./codec.worker.js' + new URL(import.meta.url).search, import.meta.url), { type: 'module' });
  const id = ++jobId;
  return new Promise((res, rej) => {
    worker.onmessage = e => {
      const d = e.data;
      if (d.id !== id) return;
      if (d.progress !== undefined) onProgress(d.progress);
      else if (d.error) rej(new Error(d.error)); else res(d);
    };
    worker.onerror = e => { e.preventDefault?.(); worker = null; rej(new Error(e.message || 'The encoder could not start.')); };
    worker.postMessage({ id, ycc });
  });
}

const made = { full: '', short: '', tiny: '', rung: 'short' };
async function makeLink() {
  const go = $('makeGo'), bar = $('encBar'), fill = bar.firstElementChild, msg = $('makeMsg');
  if (!crop.img || go.disabled) return;
  go.disabled = true; bar.hidden = false; fill.style.width = '0%';
  say(msg, 'Turning your face into a fractal code… 0%');
  const t0 = performance.now();
  try {
    const ycc = rgbaToYcc(cropPixels(crop.img, crop), N);
    const r = await encodeInWorker(ycc, f => { fill.style.width = (f * 100).toFixed(1) + '%'; say(msg, `Turning your face into a fractal code… ${Math.round(f * 100)}%`); });
    const secs = (performance.now() - t0) / 1000;
    performance.measure('becomeme:encode', { start: t0, detail: { worker_ms: r.ms } });
    Object.assign(made, { full: r.full, short: r.short, tiny: r.tiny });
    say(msg, `Done in ${secs.toFixed(1)} s.`);
    showRung(made.rung);
    $('result').hidden = false;
    into($('result'));
  } catch (e) {
    console.warn(e); say(msg, 'Something went wrong making the code: ' + (e.message || e), true);
  } finally { go.disabled = false; bar.hidden = true; }
}

function showRung(rung) {
  made.rung = rung;
  const code = made[rung], url = linkFor(code);
  $('link').value = url;
  $('linkLen').textContent = `${fmt(url.length)} characters`;
  for (const b of document.querySelectorAll('[data-rung]')) b.setAttribute('aria-pressed', String(b.dataset.rung === rung));
  $('rungNote').textContent = {
    tiny: 'Tiny link: 1,000 characters or less, for Instagram DMs and text messages, which cut longer links. The face is blockier.',
    short: 'Short link: under 1,900 characters, inside Discord\'s 2,000. Instagram DMs (about 1,000) and text messages may cut it: use Tiny there.',
    full: 'Sharp link: more detail, but about 4,700 characters: too long for Discord, and untested in most chat apps. Email is the safest place for it.',
  }[rung];
  const dec = new Decoder(code), fp = dec.fixedPoint(40);
  putPlanes($('preview'), fp);
  $('copyMsg').textContent = '';
}

function putPlanes(canvas, x) {
  const n = Math.round(Math.sqrt(x[0].length));
  canvas.width = canvas.height = n;
  canvas.getContext('2d').putImageData(new ImageData(yccToRgba(x), n, n), 0, 0);
}

$('selfie').onclick = takePhoto;
$('choose').onclick = () => pickFile();
for (const b of document.querySelectorAll('[data-sample]')) b.onclick = () => usePhoto(SAMPLES[b.dataset.sample]);
$('makeGo').onclick = makeLink;
for (const b of document.querySelectorAll('[data-rung]')) b.onclick = () => showRung(b.dataset.rung);
$('copy').onclick = async () => {
  const url = $('link').value;
  // some browsers leave writeText pending (no permission answer): give up after 1.5 s and select the text instead
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1500));
  try { await Promise.race([navigator.clipboard.writeText(url), timeout]); $('copyMsg').textContent = 'Copied. Paste it to a friend.'; }
  catch { $('link').focus(); $('link').select(); $('copyMsg').textContent = 'The link is selected: press copy (Ctrl+C, or ⌘C on a Mac).'; }
};
$('share').hidden = !navigator.share;
$('share').onclick = async () => {
  try { await navigator.share({ title: 'Become me', text: 'I turned myself into a link. Drop in any photo and watch it become me:', url: $('link').value }); }
  catch (e) { if (e.name !== 'AbortError') $('copyMsg').textContent = 'Sharing did not work here. Use Copy link.'; }
};
$('tryIt').onclick = () => { location.hash = made[made.rung]; };

// ---------- open: the morph ----------
const view = $('morph'), vg = view.getContext('2d');
const M = { dec: null, dec2: null, frames: [], playing: 0, code: '' };

// back to "drop a photo", keeping the link's face
function resetStage() {
  cancelAnimationFrame(M.playing); M.frames = [];
  $('controls').hidden = $('after').hidden = $('clipOut').hidden = true; $('dropHint').hidden = false;
  vg.fillStyle = '#1d1730'; vg.fillRect(0, 0, view.width, view.height);
}

function openLink(code) {
  if (code === M.code && M.dec) return;
  M.code = code; M.dec = M.dec2 = null;
  resetStage();
  $('openErr').hidden = true; $('stage').hidden = false;
  try {
    const parsed = parse(code);
    M.dec = new Decoder(parsed); M.dec2 = new Decoder(parsed, 2);
  } catch (e) {
    $('stage').hidden = true; $('openErr').hidden = false;
    $('openErrText').textContent = e instanceof LinkError ? e.message : 'This link could not be read.';
    if (!(e instanceof LinkError)) console.warn(e);
    return;
  }
  document.title = 'Someone turned themselves into a link · Become Me';
}

const toCanvas = x => { const c = document.createElement('canvas'); putPlanes(c, x); return c; };

function startFrom(planes) {
  if (!M.dec) return;
  const x = planes.map(p => Float64Array.from(p)), frames = [toCanvas(x)];
  for (let i = 1; i <= FRAMES; i++) frames.push(toCanvas(M.dec.step(x, ALPHA)));
  frames.push(toCanvas(deblock(M.dec2, sharpen(M.dec2, x)))); // display only: x stays the morph state
  M.frames = frames;
  $('dropHint').hidden = true; $('controls').hidden = false; $('after').hidden = false; $('clipOut').hidden = true;
  $('scrub').max = String(frames.length - 1);
  play();
}

function drawFrame(f) {
  const k = Math.min(Math.floor(f), M.frames.length - 1), a = f - k, D = view.width;
  vg.imageSmoothingEnabled = true; vg.imageSmoothingQuality = 'high';
  vg.drawImage(M.frames[k], 0, 0, D, D);
  if (a > 0 && k + 1 < M.frames.length) { vg.globalAlpha = a; vg.drawImage(M.frames[k + 1], 0, 0, D, D); vg.globalAlpha = 1; }
  const i = Math.round(f), last = M.frames.length - 1;
  $('scrub').value = String(f);
  $('iter').textContent = i === 0 ? 'Your photo (step 0)' : i === last ? `Step ${FRAMES}: the face, drawn again at 2× size` : `Step ${i} of ${FRAMES}`;
  if (i === last) $('iterLive').textContent = 'Done: your photo has become the face in the link.'; // one announcement, not one per step
}

function play() {
  cancelAnimationFrame(M.playing);
  const t0 = performance.now(), hold = 600, per = 115, last = M.frames.length - 1;
  $('iterLive').textContent = '';
  if (reducedMotion()) { drawFrame(last); view.dataset.state = 'done'; return; } // the slider still steps through it
  view.dataset.state = 'playing';
  const tick = now => {
    const f = Math.max(0, Math.min(last, (now - t0 - hold) / per));
    drawFrame(f);
    if (f < last) M.playing = requestAnimationFrame(tick); else view.dataset.state = 'done';
  };
  M.playing = requestAnimationFrame(tick);
}

async function startFromPhoto(file) {
  const msg = $('openMsg');
  say(msg, 'Opening the photo…');
  try {
    const c = await loadPhoto(file), sq = await guessCrop(c);
    say(msg, '');
    startFrom(rgbaToYcc(cropPixels(c, sq), N));
  } catch (e) { photoFailed(msg, e); }
}

function startFromNoise() {
  const rgba = new Uint8ClampedArray(N * N * 4);
  for (let i = 0; i < rgba.length; i++) rgba[i] = i % 4 === 3 ? 255 : Math.random() * 256;
  startFrom(rgbaToYcc(rgba, N));
}

$('oChoose').onclick = () => pickFile();
$('oTake').onclick = takePhoto;
$('oNoise').onclick = startFromNoise;
$('oSample').onclick = () => startFromPhoto(SAMPLES.trulli);
$('replay').onclick = () => M.frames.length && play();
$('scrub').addEventListener('input', () => { cancelAnimationFrame(M.playing); view.dataset.state = 'done'; drawFrame(+$('scrub').value); });
$('again').onclick = resetStage;
$('makeOwn').onclick = $('makeOwn2').onclick = () => { history.pushState(null, '', location.pathname + location.search); route(); };

// share clip
let clipFile = null;
$('clipGo').onclick = async () => {
  const go = $('clipGo'), msg = $('clipMsg'), t0 = performance.now();
  go.disabled = true; say(msg, 'Making your clip… 0%');
  try {
    const { makeClip } = await import('./clip.js');
    const blob = await makeClip(M.frames, f => say(msg, `Making your clip… ${Math.round(f * 100)}%`));
    const type = blob.type.split(';')[0], ext = type === 'video/mp4' ? 'mp4' : type === 'image/gif' ? 'gif' : 'webm';
    clipFile = new File([blob], `becomeme.${ext}`, { type });
    const v = $('clipVideo'), im = $('clipGif');
    for (const el of [v, im]) { if (el.src) URL.revokeObjectURL(el.src); el.removeAttribute('src'); }
    const url = URL.createObjectURL(blob);
    if (ext === 'gif') { im.src = url; im.hidden = false; v.hidden = true; } else { v.src = url; v.hidden = false; im.hidden = true; }
    const canShare = !!navigator.canShare?.({ files: [clipFile] });
    $('clipSave').textContent = canShare ? 'Share clip' : `Download ${ext.toUpperCase()}`;
    $('clipOut').hidden = false;
    document.body.dataset.clip = `${type} ${blob.size}`;
    say(msg, `Ready: ${ext.toUpperCase()}, ${(blob.size / 1e6).toFixed(1)} MB, made in ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
  } catch (e) {
    console.warn(e); say(msg, 'Could not make a clip in this browser: ' + (e.message || e), true);
  } finally { go.disabled = false; }
};
$('clipSave').onclick = async () => {
  if (!clipFile) return;
  if (navigator.canShare?.({ files: [clipFile] })) {
    // the file alone: some apps (WhatsApp, Instagram) drop the file when text comes with it; the address is in the clip
    try { await navigator.share({ files: [clipFile] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  saveFile(clipFile, clipFile.name);
};

// paste a link that would not open
for (const [inp, btn] of [['paste', 'pasteGo'], ['paste2', 'pasteGo2']]) {
  $(btn).onclick = () => {
    const code = payloadFrom($(inp).value);
    if (code) { location.hash = code; if (payloadFrom(location.hash) === code) route(); }
  };
}

route();
