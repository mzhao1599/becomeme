# Hosting Tuneblock

Tuneblock is a static site with no server code and no uploads. `node tools/release.mjs` builds `dist/`. Upload `dist/` as is.

## Releases

- Bump `VERSION` in `index.html` for every deploy. A VERSION that was already released with other bytes is refused
  (ledger: `tools/releases.json`, commit it with the release).
- `dist/index.html` is the only file that changes between releases. Every module of a release lives in
  `dist/r/<VERSION>/`, so a page opened on an older release keeps loading its own files.
- Build on top of the last deployed `dist/` so older `r/<V>/` folders stay.

## Headers

| Path | Header | Why |
|---|---|---|
| `/`, `/index.html` | `Cache-Control: no-cache` | the switch to a new release |
| `/r/*` | `Cache-Control: public, max-age=31536000, immutable` | released files never change |

`release.mjs` writes these as `dist/_headers` (Netlify, Cloudflare Pages) and adds `.nojekyll` (GitHub Pages).

## Outside requests

Only three.js, from `cdn.jsdelivr.net` (pinned to 0.170.0, see the import map in `index.html`). If it can't load,
the 3D view says so and everything else (search, preview, downloads) still works.

## Local

- dev: `python3 tools/serve.py 8780` (no-cache on code, the `?v=` import map)
- release check: `node tools/release.mjs --out /tmp/tb-dist && python3 tools/serve.py 8781 /tmp/tb-dist --prod`
