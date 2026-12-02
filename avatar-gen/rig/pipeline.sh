#!/usr/bin/env bash
# Steps 3-4 for one teacher (CPU only): [head graft] -> cleanup -> front render -> MediaPipe joints -> rig -> renders.
#   BLENDER=/path/blender PY=python3.11 bash pipeline.sh <raw.glb> <id> <height> <outdir> [yaw] [fingers] [head.glb]
# With head.glb (a separate high-detail TRELLIS head), graft.py replaces the body's head first.
# Writes <outdir>/<id>_clean.glb, <id>_rigged.glb (A->T-pose, heat weights), joints/debug PNGs and
# raw/clean/rigged renders. The Mixamo rest fit + clip merge (fit_mixamo.mjs, convert.mjs) need the
# Mixamo files, which are not redistributed, so they run where those files are.
set -euo pipefail
raw=$1; id=$2; h=$3; out=$4; yaw=${5:-0}; fingers=${6:-rigid}; head=${7:-}
here=$(cd "$(dirname "$0")" && pwd)
B=${BLENDER:-blender}; PY=${PY:-python3}
mkdir -p "$out"
q() { grep -vE "^(Blender|Read prefs|Fra:|Info:|Saved:|Time:|  Time:)" || true; }
"$B" -b -P "$here/render.py" -- --glb "$raw" --out "$out/${id}_raw" --views front,side,back,three --light flat 2>&1 | grep -E "wrote|Error" || true
if [ -n "$head" ]; then
  for part in body head; do
    src=$raw; [ $part = head ] && src=$head
    "$B" -b -P "$here/render.py" -- --glb "$src" --out "$out/${id}_g$part" --views front --res 768x1152 --light flat \
      --ortho-json "$out/${id}_g${part}_cam.json" 2>&1 | grep -E "wrote|Error"
    "$PY" "$here/joints.py" "$out/${id}_g${part}_front.png" "$out/${id}_g${part}_cam.json" "$out/${id}_g${part}_j.json" 2>&1 | grep -E "landmarks|Error|found no"
  done
  "$B" -b -P "$here/graft.py" -- --body "$raw" --head "$head" --bj "$out/${id}_gbody_j.json" --hj "$out/${id}_ghead_j.json" \
    --out "$out/${id}_graft.glb" --info "$out/${id}_graft_info.json" 2>&1 | grep -E "^\{|Error"
  raw="$out/${id}_graft.glb"
fi
"$B" -b -P "$here/clean.py" -- --in "$raw" --out "$out/${id}_clean.glb" --height "$h" --yaw "$yaw" 2>&1 | grep -E "raw:|clean:|texture|Error"
"$B" -b -P "$here/render.py" -- --glb "$out/${id}_clean.glb" --out "$out/${id}_mp" --views front --res 768x1152 --light flat \
  --ortho-json "$out/${id}_cam.json" 2>&1 | grep -E "wrote|Error"
"$PY" "$here/joints.py" "$out/${id}_mp_front.png" "$out/${id}_cam.json" "$out/${id}_joints2d.json" "$out/${id}_joints_dbg.png" 2>&1 | grep -E "landmarks|Error|found no"
"$B" -b -P "$here/rig.py" -- --in "$out/${id}_clean.glb" --joints "$out/${id}_joints2d.json" --out "$out/${id}_rigged.glb" \
  --info "$out/${id}_rig_info.json" --fingers "$fingers" 2>&1 | q | tail -40
"$B" -b -P "$here/render.py" -- --glb "$out/${id}_rigged.glb" --out "$out/${id}_tpose" --views front,side 2>&1 | grep -E "wrote|Error"
