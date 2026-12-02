#!/usr/bin/env bash
# Gate-1 side by side: LAM (one photo) | ENARA head (trained on the teacher's clips), labelled, with our audio.
#   avatar-head/sidebyside.sh <lam.mp4> <ours.mp4> <out.mp4> [label_left] [label_right]
set -euo pipefail
lam=$1; ours=$2; out=$3
ll=${4:-LAM (one photo, baseline)}; lr=${5:-ENARA head (RGBAvatar, trained on clips)}
lab() { printf "drawtext=text='%s':x=14:y=14:fontsize=24:fontcolor=black:box=1:boxcolor=white@0.75:boxborderw=6" "$1"; }
ffmpeg -hide_banner -loglevel error -y -i "$lam" -i "$ours" -filter_complex \
  "[0:v]fps=30,scale=720:720,setsar=1,$(lab "$ll")[a];[1:v]fps=30,scale=720:720,setsar=1,$(lab "$lr")[b];[a][b]hstack=inputs=2:shortest=1[v]" \
  -map "[v]" -map 1:a -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -c:a aac -b:a 160k -shortest -movflags +faststart "$out"
