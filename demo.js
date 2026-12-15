// The home page demo: a house turning into a statue's face, looping, made live by the real decoder from a real short
// link (tools/make_demo.py writes CODE from samples/statue.jpg, CC0). Frames are computed once, after the page has
// drawn. It pauses when off screen, when the make screen is hidden, or when the user pauses it; with
// prefers-reduced-motion it shows the face and plays only when asked.
import { Decoder, rgbaToYcc, yccToRgba, sharpen, deblock, ALPHA, N } from './codec.js';
import { linkFor } from './link.js';
import { loadPhoto, cropPixels } from './image.js';

const CODE = 'Af04IOZA9OZA8QZiYQZiYbdgAQZiZeegAeegATbAAeejJqtzkgNia_PSwXnemfz3TPx_l5Uhkv8ucqPno2FL3VRt9PJefEYSiwPUjwmgucjgNiaJxJsmQtNVW7zA1kLAGxRHnmHkGkCBFsdhV036LVKirfIICoaQrfYuVnIL84OJDZVAzu38_r9ZzWK0uCqhaAVKUPnMOgDbF96CgIAzryfOZA5nbFwC-Fp6LC72wWKGntd_z3Fj2IcMlcYvCuW4fnvan0Rx3pCtoehu_QNcWnoUhTiOvk9EXu-fs_wO2A9SDrGqBaVRAR4Whwy8v5gcDGAYBu75vDSYgfw24GahXz22J11Hb9ASG94zSCcJIsJo4ZQ7fv0vlM_XhXsrvNbdzHbicO_AL6-4G7_0DaXT9BnL-cdrfRI0IGnaW88wySwztw6SO-fDc_QYXpXMuIZclUJZHUhhN-KuebGtzfCYYwfLX93nUfmpiUXKvcTgdS8_OocsC6IQBsof83h0adxKsC5H6JWpUAskHdgV4fnbizzxKGB0pEI3dYfQkrvnzwRKvNh5_A68gQAfRoWAF_asCyPvgaQAgOY_-4kAH0J-59CUtgcw6gsWmAXS_mBY0vA7fzgVq8vRoWcDRit58tJG5hqiby7cTdSTt6z4AyWGAUwwPniTj0FTd5k_n862qfNmB4GjfL0CAthij16eP2gJpzvmnaby-9Z-iQDfQlKnnnLjzvFzAzkAAgbU_Pl-AGDleB2cU47l6aZEdAKsOErl_X6DX26u2_iW9scjdnqFY3K835aaWw5EWubpFbcjzuRRxsrzA1xAqN9_Nu45FsgyfnyIcDWQCBZjf49kY_RVJPoau30mJIR833CW7_5cbQtt4_aWKwnz5pVgcahst4g4F0LQCrNlOyUNgayAevYBYFpG6dNs6ApzVAUp7uOoXvsNut587529gA-gr0_0J5MFozJC6eG-i8JoHz_X0KXYlm3NSy64hvxPQPI_oHW02k6vsGD2izw8XgG_a0bWOwBptJhWqUAq4XAGUfncBDhA347rWO_xP3gvoUfmldH10_kAeipEKR4V9dfGahXDkMlw36a9odsbPPzCHMRfLw00V5KVL8oFOHdCTFJ1QdEArIeQVYsx144AVZRnnxcSGEdEm4AKTcLPrWdj5-vcMsgDUXMMkm8IfGnMcCy0btnD3y25hYG7DTT-2gBr0ro1ceCNyfEN7itPJsR4k504-nTH8ZjIOmZUbKocAi_0zUqB8_19An4-jwtfnsvXr6QHxzMZ80O82mxFs1jva7GXlVa0pIu0nPNSJgKhfEsY4oNZtmtI7XHwe4Fh3wC7NUVXKq42IxKuZNsvNgx3exXoBDi31AQXeRLDvSub-Qf6LD9o7l9AaakjGMCfH53z1GsP5uniGwtD_oFdzz2uwFxtA86f8RLUDvlM-nTuJQFbeq-hQ2fQIWoHG0gLHZwSxyKMvDYi2AMg1jrWcvOEda-AbEMLfXv-PSHAV9P70zUSeIQsAeFFEhC2MkitqRNTAPRNDSZtKSrfQXOPCmONXX-uC2e3aTLJqjXJZbTI3jzsXloZpYyT9-hSB6rQmhjN5_z_UEFw_xBJMs5g8OQmorRV8AjmlOEICbGAh6QUB5-R_PpNc_rFIKLA5Cvn4gOfk74Hn4Xa_s4HQTRdJknQP5_e3P4b5-HnP1pa_QQHUNfA8_DR7qxzX7vSX5-jPP2gG8SYQK6B1JPP2n19M0XUaB1RMwDaN0DQO4cG8THwL4DYDM9AI4IqrtgPVsCUgihX0AQHQEt8D0ALyfzAEQJoxAqUQH9Avb4HoAefAtgSoEQNvgegBpKHHVhDiIKTF-uQw06CJVKwzAjDRhQwo0JM';
const STEPS = 40, HOLD0 = 700, PER = 90, HOLD1 = 1800; // ms

export const demoLinkChars = () => linkFor(CODE).length;

export async function startDemo(canvas, button, startUrl, isShown = () => true) {
  const dec = new Decoder(CODE), dec2 = new Decoder(CODE, 2);
  const img = await loadPhoto(startUrl);
  const x = rgbaToYcc(cropPixels(img, { x: 0, y: 0, size: Math.min(img.width, img.height) }), N);
  const frame = planes => { const n = Math.round(Math.sqrt(planes[0].length)), c = document.createElement('canvas'); c.width = c.height = n; c.getContext('2d').putImageData(new ImageData(yccToRgba(planes), n, n), 0, 0); return c; };
  const frames = [frame(x)];
  for (let i = 1; i <= STEPS; i++) frames.push(frame(dec.step(x, ALPHA)));
  frames.push(frame(deblock(dec2, sharpen(dec2, x))));
  const g = canvas.getContext('2d'), last = frames.length - 1, loop = HOLD0 + last * PER + HOLD1;
  const draw = f => {
    const k = Math.min(Math.floor(f), last), a = f - k, D = canvas.width;
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.globalAlpha = 1; g.drawImage(frames[k], 0, 0, D, D);
    if (a > 0 && k < last) { g.globalAlpha = a; g.drawImage(frames[k + 1], 0, 0, D, D); g.globalAlpha = 1; }
  };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let raf = 0, t = 0, prev = 0, visible = false, wanted = !reduced.matches, once = false;
  const tick = now => {
    t += Math.min(100, now - prev); prev = now;
    if (once && t >= loop - HOLD1) { t = loop - HOLD1; once = wanted = false; }
    const u = t % loop;
    draw(Math.max(0, Math.min(last, (u - HOLD0) / PER)));
    raf = wanted && visible && isShown() ? requestAnimationFrame(tick) : 0;
    if (!raf) sync();
  };
  const sync = () => {
    const run = wanted && visible && isShown();
    button.textContent = run ? 'Pause' : 'Play';
    button.setAttribute('aria-label', run ? 'Pause the demo' : 'Play the demo');
    if (run && !raf) { prev = performance.now(); raf = requestAnimationFrame(tick); }
    if (!run && raf) { cancelAnimationFrame(raf); raf = 0; }
  };
  button.onclick = () => {
    if (wanted && raf) wanted = false;
    else { wanted = true; once = reduced.matches; if (once || t % loop >= loop - HOLD1) t = 0; }
    sync();
  };
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }).observe(canvas);
  draw(reduced.matches ? last : 0);
  button.hidden = false; sync();
  return { sync };
}
