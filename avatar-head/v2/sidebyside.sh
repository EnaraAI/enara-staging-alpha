#!/bin/bash
# Side-by-side gate video: LAM | old v2 (subspace) | new head, each 540x540 with a label; audio from the new one.
#   bash avatar-head/v2/sidebyside.sh LAM.mp4 OLD.mp4 NEW.mp4 OUT.mp4 "label new"
set -euo pipefail
F=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
lab() { echo "drawtext=fontfile=$F:text='$1':x=14:y=14:fontsize=24:fontcolor=white:box=1:boxcolor=black@0.45:boxborderw=6"; }
ffmpeg -hide_banner -loglevel error -y -i "$1" -i "$2" -i "$3" -filter_complex \
  "[0:v]fps=25,scale=540:540:force_original_aspect_ratio=decrease,pad=540:540:(ow-iw)/2:(oh-ih)/2:color=0xc8c8c8,$(lab 'LAM (one photo)')[a];\
   [1:v]fps=25,scale=540:540:force_original_aspect_ratio=decrease,pad=540:540:(ow-iw)/2:(oh-ih)/2:color=0xc8c8c8,$(lab 'old v2 (ARKit map)')[b];\
   [2:v]fps=25,scale=540:540:force_original_aspect_ratio=decrease,pad=540:540:(ow-iw)/2:(oh-ih)/2:color=0xc8c8c8,$(lab "${5:-new}")[c];\
   [a][b][c]hstack=inputs=3[v]" -map "[v]" -map 2:a -c:v libx264 -crf 18 -preset medium -pix_fmt yuv420p \
  -c:a aac -b:a 128k -shortest "$4"
