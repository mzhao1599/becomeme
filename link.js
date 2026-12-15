// Share links: https://maxzhao.us/becomeme/#<payload>. The face lives only after '#', which browsers never send to a
// server. Chat apps wrap a long link, percent-encode it, escape '_' for markdown, glue punctuation or words to it, wrap
// it in a redirect (Outlook Safe Links, Facebook l.php) or add ?fbclid=. payloadFrom() undoes all of that, for
// location.hash and for a whole message pasted into the page.
import { parse } from './codec.js';

export const SITE = 'maxzhao.us/becomeme';
export const BASE = `https://${SITE}/`;

export const linkFor = code => BASE + '#' + code;

const RUN = /[A-Za-z0-9\-_+/]+/y, GAP = /\s+/y; // base64url, plus standard base64 ('+' '/') that some apps rewrite to
const MAX_JOINS = 300;             // a 4.8K link wrapped at 64 chars is 76 pieces; a failed try costs one CRC

// The payload is a run of base64 characters after "becomeme…#". A wrapped link puts line breaks inside the run, and a
// message may go on after it ("… lol"), so the run is tried whole and cut back at each break: the CRC inside the
// payload picks the piece that is really the link. If nothing checks out, the first piece is returned, so the page
// can still say why (cut off, damaged, newer version).
export function payloadFrom(text) {
  let s = String(text ?? '').slice(0, 100000);
  for (let k = 0; k < 3 && /%[0-9A-Fa-f]{2}/.test(s); k++) s = s.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  s = s.replace(/&#(\d+);|&#x([0-9a-f]+);|&amp;/gi, (m, d, x) => (d ? String.fromCharCode(+d) : x ? String.fromCharCode(parseInt(x, 16)) : '&'))
    .replace(/=\r?\n/g, '')                              // quoted-printable soft line breaks (email)
    .replace(/[\u00AD\u200B-\u200F\u2060\uFEFF\\]/g, '') // zero-width chars, markdown escapes
    .replace(/\u2014/g, '--');                       // "smart punctuation" turns -- into an em dash
  // after becomeme…# (the link), or right after becomeme/ when an app dropped the '#'
  const starts = [...s.matchAll(/becomeme\/?(?:[^#\s]{0,300}#)?/gi)].map(m => m.index + m[0].length);
  if (!starts.length) { const h = s.indexOf('#'); starts.push(h >= 0 ? h + 1 : 0); }
  let fallback = '';
  for (const at of starts) {
    const tries = []; // the run, then the run joined with each next piece across a break
    for (let i = at, acc = ''; tries.length < MAX_JOINS;) {
      RUN.lastIndex = i;
      const m = RUN.exec(s);
      if (!m) break;
      tries.push(acc += m[0]);
      GAP.lastIndex = i = RUN.lastIndex;
      if (!GAP.exec(s)) break;
      i = GAP.lastIndex;
    }
    fallback ||= tries[0] || '';
    for (let k = tries.length - 1; k >= 0; k--) {
      try { parse(tries[k]); return tries[k]; } catch {}
    }
  }
  return fallback;
}
