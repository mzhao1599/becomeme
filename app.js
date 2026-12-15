// Become Me. Two screens on one page:
//   make  (no #): photo → square crop → fractal code (worker) → link
//   open  (#<code>): the friend drops any photo and watches it iterate into the face stored in the link
// Morph state stays as float YCbCr planes the whole time (never read back from 8-bit pixels), so every start
// really converges to the one fixed point.
import { Decoder, parse, rgbaToYcc, yccToRgba, scalePlanes, ALPHA, N, LinkError } from './codec.js';
import { payloadFrom, linkFor } from './link.js';
import { loadPhoto, guessCrop, cropPixels, PhotoError } from './image.js';
import { saveFile } from './save.js';

const $ = id => document.getElementById(id);
const FRAMES = 40; // morph steps shown; then one 2× decode of the same code for the final frame
const sample = f => new URL('./samples/', import.meta.url).href + f + '.jpg'; // inside r/<VERSION>/ in a release
const SAMPLES = { statue: sample('statue'), hupa: sample('hupa'), bulldog: sample('bulldog'), trulli: sample('trulli') };
const fmt = n => n.toLocaleString('en-US');
const say = (el, t, bad = false) => { el.textContent = t; el.classList.toggle('bad', bad); };
const coarse = matchMedia('(pointer: coarse)').matches;

// ---------- routing ----------
function route() {
  const code = payloadFrom(location.hash);
  $('make').hidden = !!code; $('open').hidden = !code;
  document.body.dataset.screen = code ? 'open' : 'make';
  if (code) openLink(code); else document.title = 'Become Me: turn your face into a link';
  scrollTo(0, 0);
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
  catch { pickFile('user'); return null; } // no camera or no permission: the file picker (camera on phones)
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

function dropZone(el, onFile) {
  el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', e => {
    e.preventDefault(); el.classList.remove('over');
    const f = [...(e.dataTransfer?.files || [])].find(f => /^image\//.test(f.type) || /\.hei[cf]$/i.test(f.name)) || e.dataTransfer?.files?.[0];
    if (f) onFile(f);
  });
}

// ---------- make: crop ----------
const crop = { img: null, x: 0, y: 0, size: 0 }; // crop square in image pixels
const cropCanvas = $('crop');

function drawCrop() {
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
    $('cropBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    say(msg, e instanceof PhotoError ? e.message : 'This photo could not be opened here. Try another one.', true);
    if (!(e instanceof PhotoError)) console.warn(e);
  }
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

const made = { full: '', short: '', rung: 'short' };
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
    Object.assign(made, { full: r.full, short: r.short });
    say(msg, `Done in ${secs.toFixed(1)} s.`);
    showRung(made.rung);
    $('result').hidden = false;
    $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
  $('rungNote').textContent = rung === 'short'
    ? 'Short link: under 1,900 characters, so it fits every chat app limit we found, including Discord\'s 2,000.'
    : 'Sharp link: more detail, but too long for Discord and may not survive WhatsApp. Use it in email or iMessage.';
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
dropZone($('make'), usePhoto);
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

function openLink(code) {
  if (code === M.code && M.dec) return;
  M.code = code; M.dec = M.dec2 = null; M.frames = []; cancelAnimationFrame(M.playing);
  $('openErr').hidden = true; $('stage').hidden = false; $('after').hidden = true; $('clipOut').hidden = true;
  try {
    const parsed = parse(code);
    M.dec = new Decoder(parsed); M.parsed = parsed;
  } catch (e) {
    $('stage').hidden = true; $('openErr').hidden = false;
    $('openErrText').textContent = e instanceof LinkError ? e.message : 'This link could not be read.';
    if (!(e instanceof LinkError)) console.warn(e);
    return;
  }
  document.title = 'Someone turned themselves into a link · Become Me';
  vg.fillStyle = '#1d1730'; vg.fillRect(0, 0, view.width, view.height);
  $('dropHint').hidden = false; $('controls').hidden = true;
}

const toCanvas = x => { const c = document.createElement('canvas'); putPlanes(c, x); return c; };

function startFrom(planes) {
  if (!M.dec) return;
  M.dec2 ||= new Decoder(M.parsed, 2);
  const x = planes.map(p => Float64Array.from(p)), frames = [toCanvas(x)];
  for (let i = 1; i <= FRAMES; i++) frames.push(toCanvas(M.dec.step(x, ALPHA)));
  const big = scalePlanes(x, 2); // the same code at 256 px, started from the last frame
  for (let i = 0; i < 12; i++) M.dec2.step(big, 1);
  frames.push(toCanvas(big));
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
}

function play() {
  cancelAnimationFrame(M.playing);
  const t0 = performance.now(), hold = 600, per = 115, last = M.frames.length - 1;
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
  } catch (e) {
    say(msg, e instanceof PhotoError ? e.message : 'This photo could not be opened here. Try another one.', true);
    if (!(e instanceof PhotoError)) console.warn(e);
  }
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
dropZone($('stage'), startFromPhoto);
$('replay').onclick = () => M.frames.length && play();
$('scrub').addEventListener('input', () => { cancelAnimationFrame(M.playing); view.dataset.state = 'done'; drawFrame(+$('scrub').value); });
$('again').onclick = () => { cancelAnimationFrame(M.playing); M.frames = []; $('controls').hidden = true; $('after').hidden = true; $('dropHint').hidden = false; vg.fillStyle = '#1d1730'; vg.fillRect(0, 0, view.width, view.height); };
$('makeOwn').onclick = $('makeOwn2').onclick = () => { history.pushState(null, '', location.pathname + location.search); route(); };

// share clip
let clipFile = null;
$('clipGo').onclick = async () => {
  const go = $('clipGo'), msg = $('clipMsg'), t0 = performance.now();
  go.disabled = true; say(msg, 'Making your clip… 0%');
  try {
    const { makeClip } = await import('./clip.js');
    const steps = M.frames.map((_, i) => Math.min(i, FRAMES));
    const blob = await makeClip(M.frames, steps, f => say(msg, `Making your clip… ${Math.round(f * 100)}%`));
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
    try { await navigator.share({ files: [clipFile], text: 'A photo turning into a face stored in a link: https://maxzhao.us/becomeme/' }); return; }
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
