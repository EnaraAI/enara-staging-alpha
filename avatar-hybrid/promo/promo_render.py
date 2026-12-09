"""Offline promo render through the LIVE child code (musetalk_live.Engine), cwd /opt/MuseTalk:
the base set = talk-clip segments played in order (25 fps: all 5 frames of each 200 ms chunk), a short crossfade at
each segment cut (the engine's own cut rule), mouth weight 1 on every frame, no live_motion warp (the clips move by
themselves). Writes the full frame with the audio.
usage: python promo_render.py '<engine cfg json>' '<job json: {"wav", "out", "lens", "xfade", "plan"}>'"""
import json
import math
import subprocess
import sys

cfg_s, job = sys.argv[1], json.loads(sys.argv[2])
sys.argv = [sys.argv[0], cfg_s]
sys.path.insert(0, "/opt/mtlib")
import numpy as np  # noqa: E402

import musetalk_live as ML  # noqa: E402

ML.KEEP[:] = [0, 1, 2, 3, 4]  # 25 fps out
ML.Lesson.alpha = lambda self, a, x: [1.0] * len(ML.KEEP)  # the base clips talk: always our mouth

log = {}
eng = ML.Engine(log)
W, H = ML.W, ML.H
a = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-i", job["wav"], "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                                 capture_output=True, check=True).stdout, np.float32)
nch = int(math.ceil(len(a) / ML.AV_CHUNK))
lens, XF = job["lens"], int(job["xfade"])
# frame plan: (segment, frame) for every output frame; segments in order, then back again (ping-pong) if needed
plan = []
for ci, n in enumerate(lens):
    plan += [(ci, f) for f in range(n)]
need = nch * 5
while len(plan) < need:
    plan += plan[::-1]
plan = plan[:need]
cuts = {0}
for g in range(1, need):
    if plan[g][0] != plan[g - 1][0] or abs(plan[g][1] - plan[g - 1][1]) > 1:
        cuts.add(g)
since = {}
last_cut = -999
for g in range(need):
    if g in cuts:
        last_cut = g
    since[g] = g - last_cut
L = ML.Lesson()
raw = []
for k in range(nch):
    x = a[k * ML.AV_CHUNK:k * ML.AV_CHUNK + ML.AV_WIN]
    if len(x) < ML.AV_WIN:
        x = np.concatenate([x, np.zeros(ML.AV_WIN - len(x), np.float32)])
    fr = []
    for q in range(5):
        g = k * 5 + q
        s = since[g]
        xf = 1.0 if (g == 0 or s >= XF) else (s + 1) / (XF + 1)
        fr.append([plan[g][0], plan[g][1], xf])
    data, _n = eng.step([L.job(0, {"reset": k == 0, "expr": "", "fr": fr}, x)])
    raw.append(data)
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", "25",
                "-i", "-", "-i", job["wav"], "-map", "0:v", "-map", "1:a", "-c:v", "libx264",
                "-crf", "12", "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest",
                job["out"]], input=b"".join(raw), check=True)
print("PROMO_RENDER_DONE " + json.dumps({"chunks": nch, "frames": need, "cuts": sorted(cuts),
                                         "engine": {k: v for k, v in log.items() if k in ("frames", "RS", "models_s", "clips_s", "materials_s")}}),
      file=sys.stderr, flush=True)
