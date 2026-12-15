// Share links: https://maxzhao.us/becomeme/#<payload>. The face lives only after '#', which browsers never send to a
// server. Chat apps can wrap a long link, percent-encode it, escape '_' for markdown, or glue punctuation to it;
// payloadFrom() undoes all of that, for location.hash and for a link pasted into the page.
export const SITE = 'maxzhao.us/becomeme';
export const BASE = `https://${SITE}/`;

export const linkFor = code => BASE + '#' + code;

export function payloadFrom(text) {
  let s = String(text ?? '');
  for (let k = 0; k < 3 && /%[0-9A-Fa-f]{2}/.test(s); k++) s = s.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  s = s.replace(/[\s\u00AD\u200B-\u200F\u2028\u2029\u2060\uFEFF\\]/g, ''); // wraps, zero-width chars, markdown escapes
  const hash = s.lastIndexOf('#');
  if (hash >= 0) s = s.slice(hash + 1);
  else { const m = s.match(/becomeme\/?(.*)$/i); if (m) s = m[1]; }
  return s.replace(/^[^A-Za-z0-9\-_+/]+/, '').replace(/[^A-Za-z0-9\-_+/]+$/, '');
}
