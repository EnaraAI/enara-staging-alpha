#!/usr/bin/env bash
# Step 5, run where the Mixamo files are (they are not redistributed, so not in Actions):
#   PROTO=<copy of avatar-pathb> BLENDER=<blender> bash finish_local.sh <id f|m> <rigged.glb> <outdir>
# rigged.glb -> fit_mixamo.mjs (Mixamo rest frames from PROTO/public/avatars/anims.glb) -> PROTO's convert.mjs
# (10 clips merged, textures <= 2048) -> <outdir>/teacher_gen_<id>.glb, copied to PROTO/public/avatars/,
# plus Blender check renders of the idle, writing and pointing clips.
set -euo pipefail
id=$1; rig=$2; out=$(realpath -m "$3"); here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"; tmp=$(mktemp -d); mkdir -p "$tmp/assets/characters"
ln -s "$PROTO/assets/anims" "$tmp/assets/anims"
(cd "$PROTO" && node "$here/fit_mixamo.mjs" "$rig" public/avatars/anims.glb "$tmp/assets/characters/teacher_$id.glb")
(cd "$PROTO" && PATHB_MAX_TEX=2048 node scripts/convert.mjs --assets "$tmp/assets" --out "$tmp/out" | grep -E "teacher_$id.glb|✖")
cp "$tmp/out/teacher_$id.glb" "$out/teacher_gen_$id.glb"; cp "$out/teacher_gen_$id.glb" "$PROTO/public/avatars/"
for a in idle:0.5 writing:0.5 pointing:0.6; do
  "$BLENDER" -b -P "$here/render.py" -- --glb "$out/teacher_gen_$id.glb" --out "$out/pose_${id}_${a%%:*}" --views three,front \
    --res 500x750 --action "${a%%:*}" --frame "${a##*:}" 2>&1 | grep -E "Error" || true
done
rm -rf "$tmp"
