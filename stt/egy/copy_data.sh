#!/bin/bash
# (8 Dec) Round 3 on the new Modal workspace: copy the round-2 training data (stt-egy-data r2) and the stored test clips
# (stt-race-work sets) from the old workspace (read-only) through this runner. Same token handling as copy_vols.sh.
set -euo pipefail
old() { MODAL_TOKEN_ID="$OLD_ID" MODAL_TOKEN_SECRET="$OLD_SECRET" "$@"; }
new() { MODAL_TOKEN_ID="$NEW_ID" MODAL_TOKEN_SECRET="$NEW_SECRET" "$@"; }
export -f old new
W=${RUNNER_TEMP:-/tmp}/egydata
new modal volume create stt-race-work > /dev/null 2>&1 || true
for item in "stt-egy-data:r2" "stt-race-work:sets"; do
  vol=${item%%:*}; path=${item##*:}; s=$(date +%s)
  rm -rf "$W" && mkdir -p "$W"
  timeout 1800 bash -c "old modal volume get $vol $path '$W'" > /dev/null
  top=$(find "$W" -type d -name "$path" | head -1)
  if [ -z "$top" ] && [ -n "$(ls -A "$W")" ]; then top=$W; fi  # contents landed directly in $W
  [ -n "$top" ] || { echo "COPY STOP: $vol/$path did not download"; exit 4; }
  mb=$(du -sm "$top" | cut -f1); nf=$(find "$top" -type f | wc -l); g=$(date +%s)
  timeout 1800 bash -c "new modal volume put -f $vol '$top' $path" > /dev/null
  echo "COPY $vol/$path: $mb MB, $nf files, down $((g - s)) s, up $(( $(date +%s) - g )) s, runner free $(df -BG --output=avail "$W" | tail -1 | tr -dc 0-9) GB"
  rm -rf "$W"
done
echo "COPY new workspace check: $(new modal volume ls stt-egy-data r2 | head -3 | tr '\n' ' ') | sets: $(new modal volume ls stt-race-work sets | grep -c . || true) entries"
