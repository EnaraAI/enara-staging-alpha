"""Offline render through the LIVE child code (musetalk_live.Engine + Lesson, calmlive still set, head micro-motion,
the blink schedule of the card's StillSched): one lesson, the given 16 kHz wav, head window 632x550 at 20 fps with the
audio. claude/lms-avatar-speakmotion (8 Dec).
usage (cwd /opt/MuseTalk): python speak_eval.py '<engine cfg json>' '<job: {"wav", "out", "head_cx", "head_h", "blink"}>'"""
import json
import math
import subprocess
import sys

cfg_s, job = sys.argv[1], json.loads(sys.argv[2])
sys.argv = [sys.argv[0], cfg_s]
sys.path.insert(0, "/opt/mtlib")
import numpy as np  # noqa: E402

import livemotion  # noqa: E402
import musetalk_live as ML  # noqa: E402


def ev(v):
    return int(round(v / 2)) * 2


log = {}
eng = ML.Engine(log)
W, H = ML.W, ML.H
hh = min(ev(job["head_h"]), H)
w2 = min(ev(1.15 * hh), W)
x0 = ev(min(max(job["head_cx"] - w2 / 2, 0), W - w2))
a = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-i", job["wav"], "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                                 capture_output=True, check=True).stdout, np.float32)
nch = int(math.ceil(len(a) / ML.AV_CHUNK))
L = ML.Lesson()
bt = livemotion.BlinkTimer(json.loads(cfg_s).get("live_motion") or {}, 0)
b0, b1 = job["blink"]
i, t, raw = 0, 0.0, []
for k in range(nch):
    x = a[k * ML.AV_CHUNK:k * ML.AV_CHUNK + ML.AV_WIN]
    if len(x) < ML.AV_WIN:
        x = np.concatenate([x, np.zeros(ML.AV_WIN - len(x), np.float32)])
    fr = []
    for _ in range(5):  # StillSched
        if i == 0 and bt.due(t):
            i = b0
        fr.append([0, i, 1.0])
        i = i + 1 if 0 < i < b1 else 0
        t += 0.04
    data, _n = eng.step([L.job(0, {"reset": k == 0, "expr": "", "fr": fr}, x)])
    raw.append(data)
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", "20",
                "-i", "-", "-i", job["wav"], "-vf", f"crop={w2}:{hh}:{x0}:0", "-map", "0:v", "-map", "1:a", "-c:v", "libx264",
                "-crf", "16", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-shortest",
                job["out"]], input=b"".join(raw), check=True)
print("SPEAK_EVAL_DONE " + json.dumps({"chunks": nch, "engine": {k: v for k, v in log.items() if k in ("live_motion", "frames")}}),
      file=sys.stderr, flush=True)
