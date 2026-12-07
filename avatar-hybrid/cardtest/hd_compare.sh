#!/bin/bash
# compare.sh LEFT0 LEFT1 RIGHT0 RIGHT1 OUT.mp4 OUT.png : 30 s side by side (15 s of two rooms each side),
# left 720p head crop scaled to 760x660 (as the panel shows it), right the HD head crop at its own 760x660.
set -e
L0=$1; L1=$2; R0=$3; R1=$4; OUT=$5; PNG=$6
FONT=$(fc-match -f '%{file}' DejaVuSans 2>/dev/null || true)
lab() { if [ -n "$FONT" ]; then echo ",drawtext=fontfile=$FONT:text='$1':x=12:y=h-40:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.5"; fi; }
ffmpeg -v error -y -ss 2 -t 15 -i "$L0" -ss 2 -t 15 -i "$L1" -ss 2 -t 15 -i "$R0" -ss 2 -t 15 -i "$R1" -filter_complex "
[0:v]fps=25,scale=760:660:flags=bicubic,setsar=1$(lab '720p today')[a0];
[1:v]fps=25,scale=760:660:flags=bicubic,setsar=1$(lab '720p today')[a1];
[2:v]fps=25,scale=760:660:flags=bicubic,setsar=1$(lab 'HD x1.25 steadied')[b0];
[3:v]fps=25,scale=760:660:flags=bicubic,setsar=1$(lab 'HD x1.25 steadied')[b1];
[a0][a1]concat=n=2:v=1:a=0[L];[b0][b1]concat=n=2:v=1:a=0[R];
[2:a][3:a]concat=n=2:v=0:a=1[A];
[L][R]hstack[V]" -map "[V]" -map "[A]" -c:v libx264 -crf 18 -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 96k "$OUT"
ffmpeg -v error -y -ss 12 -i "$OUT" -frames:v 1 "$PNG"
