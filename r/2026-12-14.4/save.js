// w17: the one way the page saves a file. The newest blob URL is never revoked on a timer: iOS Safari asks
// "Download?" and reads the URL only when that is tapped, which can be long after the click. Older ones are revoked
// at a later save, once they are at least a minute old, so two quick downloads both stay readable.
const KEEP_MS = 60000;
let kept = []; // [{ url, at }]
export function saveFile(data, name, type = 'application/octet-stream') {
  const now = Date.now();
  for (const k of kept) if (now - k.at >= KEEP_MS) URL.revokeObjectURL(k.url);
  kept = kept.filter(k => now - k.at < KEEP_MS);
  const a = document.createElement('a'), url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  kept.push({ url, at: now });
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
}
