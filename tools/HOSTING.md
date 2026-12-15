# Hosting Become Me

Become Me is a static site with no server code, no uploads and no analytics. The face lives only in the link's
#fragment, which browsers never send to the server. `node tools/release.mjs` builds `dist/`. Upload `dist/` as is.
Address: https://maxzhao.us/becomeme/ (GitHub Pages, repo becomeme, branch gh-pages; `bash tools/deploy.sh`).

## Releases

- Bump `VERSION` in `index.html` for every deploy. A VERSION that was already released with other bytes is refused
  (ledger: `tools/releases.json`, commit it with the release).
- `dist/index.html` is the only file that changes between releases. Every module of a release lives in
  `dist/r/<VERSION>/`, so a page opened on an older release keeps loading its own files.
- Build on top of the last deployed `dist/` so older `r/<V>/` folders stay.
- Links never expire: `codec.js` decodes every payload version it has ever shipped (`test/golden_v1.json`).

## Headers

| Path | Header | Why |
|---|---|---|
| `/`, `/index.html` | `Cache-Control: no-cache` | the switch to a new release |
| `/r/*` | `Cache-Control: public, max-age=31536000, immutable` | released files never change |

`release.mjs` writes these as `dist/_headers` (Netlify, Cloudflare Pages) and adds `.nojekyll` (GitHub Pages).

## Outside requests

Only one, and only when someone makes a share clip: mp4-muxer from `cdn.jsdelivr.net` (pinned 5.2.2). If it
can't load, the clip falls back to MediaRecorder, then to a GIF.

## Local

- dev: `python3 tools/serve.py 8840` (no-cache on code, the `?v=` import map)
- release check: `node tools/release.mjs --out /tmp/bm-dist && python3 tools/serve.py 8841 /tmp/bm-dist --prod`
- tests: `python3 test/ref/fixtures.py` once (needs the rig photos), then `node test/codec.test.mjs`
