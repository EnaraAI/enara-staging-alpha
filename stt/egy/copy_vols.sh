#!/bin/bash
# (8 Dec) Copy what the student-like scoring needs from the old Modal workspace (read-only there: spend limit) to the new one,
# through this runner, one checkpoint at a time. OLD_ID/OLD_SECRET: the old workspace's token; NEW_ID/NEW_SECRET: the new one.
# Tokens are only passed in the environment of each modal command; nothing here prints them.
set -euo pipefail
old() { MODAL_TOKEN_ID="$OLD_ID" MODAL_TOKEN_SECRET="$OLD_SECRET" "$@"; }
new() { MODAL_TOKEN_ID="$NEW_ID" MODAL_TOKEN_SECRET="$NEW_SECRET" "$@"; }
W=${RUNNER_TEMP:-/tmp}/egycopy
t0=$(date +%s)
free_gb() { df -BG --output=avail "$1" | tail -1 | tr -dc 0-9; }
new modal volume create stt-egy-ckpt > /dev/null 2>&1 || true
new modal volume create stt-egy-data > /dev/null 2>&1 || true
echo "COPY volumes on the new workspace: $(new modal volume list 2>/dev/null | grep -o 'stt-egy-[a-z]*' | sort -u | tr '\n' ' ')"

# 1. the student-like test set (egytest2: wav + manifest.json with the references)
rm -rf "$W" && mkdir -p "$W/t"
old modal volume get stt-egy-data egytest2 "$W/t" > /dev/null
d=$(dirname "$(find "$W/t" -name manifest.json | head -1)")
n=$(ls "$d" | grep -c '\.wav$' || true)
new modal volume put -f stt-egy-data "$d" egytest2 > /dev/null
echo "COPY egytest2: $n wav + manifest, $(du -sm "$d" | cut -f1) MB, now on the new workspace: $(new modal volume ls stt-egy-data egytest2 | grep -c '\.wav' || true) wav"
rm -rf "$W/t"

# 2. checkpoints, newest first; each: its card + the model folder
for ck in r2a:3600 r2a:2400 r1a:2000; do
  run=${ck%%:*}; step=${ck##*:}; card="omniASR_LLM_1B_egy_${run}_s${step}"; s=$(date +%s)
  avail=$(free_gb "$(dirname "$W")")
  if [ "$avail" -lt 12 ]; then echo "COPY STOP: only ${avail} GB free on the runner before $card"; exit 3; fi
  mkdir -p "$W/c"
  old modal volume get stt-egy-ckpt "cards/$card.yaml" "$W/c/$card.yaml" > /dev/null
  new modal volume put -f stt-egy-ckpt "$W/c/$card.yaml" "cards/$card.yaml" > /dev/null
  mkdir -p "$W/m"
  timeout 1200 bash -c "$(declare -f old); old modal volume get stt-egy-ckpt '$run/checkpoints/step_$step/model' '$W/m'" > /dev/null
  f=$(find "$W/m" -name 'sdp_00.pt' | head -1)
  [ -n "$f" ] || { echo "COPY STOP: no model file downloaded for $card"; exit 4; }
  md=$(dirname "$(dirname "$(dirname "$f")")")
  mb=$(du -sm "$md" | cut -f1); g=$(date +%s)
  timeout 1200 bash -c "$(declare -f new); new modal volume put -f stt-egy-ckpt '$md' '$run/checkpoints/step_$step/model'" > /dev/null
  ok=$(new modal volume ls stt-egy-ckpt "$run/checkpoints/step_$step/model/pp_00/tp_00" | grep -c 'sdp_00.pt' || true)
  echo "COPY $card: $mb MB, down $((g - s)) s, up $(( $(date +%s) - g )) s, on the new workspace: $ok model file, runner free ${avail} GB"
  [ "$ok" = 1 ] || { echo "COPY STOP: $card not found on the new workspace after upload"; exit 5; }
  rm -rf "$W/m" "$W/c"
done
echo "COPY done in $(( $(date +%s) - t0 )) s"
