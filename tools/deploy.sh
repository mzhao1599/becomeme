#!/usr/bin/env bash
# Publish to GitHub Pages: https://maxzhao.us/tuneblock/ (repo mzhao1599/tuneblock, served from branch gh-pages).
#   bash tools/deploy.sh          DRY_RUN=1 bash tools/deploy.sh  (build only, no commit, no push)
# Builds the release on top of what gh-pages already holds (older r/<VERSION>/ folders stay, so open pages keep
# loading their own files), records it in tools/releases.json, commits both branches, pushes. Refuses a dirty tree.
set -euo pipefail
REPO=tuneblock
URL=https://mzhao1599.github.io/$REPO/
die() { echo "deploy: $*" >&2; exit 1; }
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
[ -z "$(git status --porcelain)" ] || { git status --short >&2; die "uncommitted changes: commit or discard them first"; }
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "not on branch main"
VERSION=$(sed -n "s/.*const VERSION = '\([^']*\)'.*/\1/p" index.html | head -1)
WT=$(mktemp -d "${TMPDIR:-/tmp}/$REPO-pages.XXXXXX"); rmdir "$WT"
cleanup() { git worktree remove --force "$WT" 2>/dev/null || true; }
trap cleanup EXIT
git fetch -q origin gh-pages 2>/dev/null || true
if git rev-parse -q --verify origin/gh-pages >/dev/null; then
  git worktree add -q -B gh-pages "$WT" origin/gh-pages
else
  git worktree add -q --detach "$WT"
  (cd "$WT" && git checkout -q --orphan gh-pages && git rm -rqf .)
fi
node tools/release.mjs --out "$WT"
touch "$WT/.nojekyll"
if [ -n "${DRY_RUN:-}" ]; then
  git checkout -q -- tools/releases.json 2>/dev/null || rm -f tools/releases.json
  echo "deploy: DRY RUN built $VERSION in $WT (not committed, not pushed)"; ls "$WT" | head; exit 0
fi
git add tools/releases.json && { git diff --cached --quiet || git commit -q -m "releases.json: $VERSION published"; }
(cd "$WT" && git add -A && { git diff --cached --quiet || git commit -q -m "Publish $VERSION"; } && git push -q origin gh-pages)
git push -q origin main
echo "deploy: pushed $VERSION; live at $URL in about a minute"
