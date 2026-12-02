#!/usr/bin/env bash
# publish.sh <src dir> <dest subdir> <message>: copy files onto the orphan results branch
# `avatar-gen-results` (generated models live there, never on main branches).
set -euo pipefail
src=$(realpath "$1"); sub=$2; msg=$3
url="https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
tmp=$(mktemp -d); cd "$tmp"
git init -q && git remote add origin "$url"
if git fetch -q --depth 1 origin avatar-gen-results 2>/dev/null; then git checkout -q -b r FETCH_HEAD; else git checkout -q --orphan r; fi
mkdir -p "$sub" && cp -r "$src"/. "$sub"/
git add -A
git -c user.name=github-actions -c user.email=github-actions@users.noreply.github.com commit -qm "$msg" || { echo "nothing new"; exit 0; }
for i in 1 2 3; do git push -q origin r:avatar-gen-results && break; git pull -q --rebase origin avatar-gen-results; done
echo "published $sub to avatar-gen-results"
