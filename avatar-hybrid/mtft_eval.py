"""Offline render of held-out audio through the LIVE MuseTalk child code (musetalk_live.Engine, HD head set, eager fp16,
TAESD decoder), the same per-chunk steps a lesson takes (Lesson.job: whisper context, mouth weight, brows), the listen
clip ping-pong as the head framing plays it. Writes the head window (632x550, the desktop panel) at 20 fps with the
clip's audio, as the card's recording shows it. claude/lms-avatar-mt-finetune.

usage (cwd /opt/MuseTalk, MT_UNET = the UNet to test or unset for the live one):
  python mtft_eval.py '<engine cfg json>' '<job json: {"clips": [[name, wav, out_mp4], ...], "head_cx": n, "head_h": n}>'
"""
import json
import math
import subprocess
import sys

cfg_s, job = sys.argv[1], json.loads(sys.argv[2])
sys.argv = [sys.argv[0], cfg_s]
sys.path.insert(0, "/opt/mtlib")
import numpy as np  # noqa: E402

import musetalk_live as ML  # noqa: E402  (reads sys.argv[1] as its config)


def ev(v):
    return int(round(v / 2)) * 2


def main():
    log = {}
    eng = ML.Engine(log)
    W, H = ML.W, ML.H
    hh = min(ev(job["head_h"]), H)
    w2 = min(ev(1.15 * hh), W)
    x0 = ev(min(max(job["head_cx"] - w2 / 2, 0), W - w2))
    res = {"engine": log, "window": [w2, hh, x0]}
    for name, wav, out in job["clips"]:
        r = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", wav, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                           capture_output=True, check=True)
        audio = np.frombuffer(r.stdout, np.float32)
        nch = int(math.ceil(len(audio) / ML.AV_CHUNK)) + 2
        eng.state.clear()
        L = ML.Lesson()
        n0, i, d = eng.lens[0], 0, 1
        raw = []
        for k in range(nch):
            x = audio[k * ML.AV_CHUNK:k * ML.AV_CHUNK + ML.AV_WIN]
            if len(x) < ML.AV_WIN:
                x = np.concatenate([x, np.zeros(ML.AV_WIN - len(x), np.float32)])
            fr = []
            for _ in range(5):  # BodySched listen: ping-pong over the listen clip
                fr.append([0, i, 1.0])
                if not 0 <= i + d < n0:
                    d = -d
                i += d
            data, _n = eng.step([L.job(77, {"reset": k == 0, "expr": "", "fr": fr}, x)])
            raw.append(data)
        yuv = b"".join(raw)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}",
                        "-r", "20", "-i", "-", "-i", wav, "-vf", f"crop={w2}:{hh}:{x0}:0", "-map", "0:v", "-map", "1:a",
                        "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac",
                        "-b:a", "128k", "-shortest", out], input=yuv, check=True)
        res[name] = {"chunks": nch, "frames": len(yuv) // (W * H * 3 // 2), "secs": round(len(audio) / 16000, 2)}
        print("MTFT_RENDER " + json.dumps({name: res[name]}), file=sys.stderr, flush=True)
    print("MTFT_RENDER_DONE " + json.dumps(res, default=str), file=sys.stderr, flush=True)


main()
