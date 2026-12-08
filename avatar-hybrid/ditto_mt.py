"""Ditto stage A (claude/lms-avatar-ditto): offline MuseTalk renders through the LIVE child code (musetalk_live.Engine,
eager fp16, TAESD), the same per-chunk steps as a lesson (Lesson.job), as mtft_eval.py does. Two arms per clip:
  live   today's teacher (8 Dec, live.json listen "calmlive"): the still base held, the blink segment played at the
         live random gaps (modal_live.StillSched + livemotion.BlinkTimer), the per-lesson head micro-motion made in the
         child (live_motion in the cfg), the live speech-driven brows (checkpoint 4 via MT_UNET)
  still  the cheap path's base: the calm set's FIRST frame held still (fr index 0 every frame), no brow warp; the whole
         canvas (W x H) is written so the Ditto eye / brow deltas and the head warp go on top of it afterwards
Output per arm: the head window (as the card's recording shows it) and, for "still", the full canvas too, 20 fps.

usage (cwd /opt/MuseTalk, MT_UNET = the UNet):
  python ditto_mt.py '<engine cfg json>' '<job json: {"arm": "live"|"still", "clips": [[name, wav, out_dir], ...],
                                                     "head_cx": n, "head_h": n, "blink": [b0, b1], "lm": {...}}>'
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
    still = job["arm"] == "still"
    res = {"engine": log, "window": [w2, hh, x0], "canvas": [W, H], "arm": job["arm"]}
    for name, wav, od in job["clips"]:
        r = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", wav, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                           capture_output=True, check=True)
        audio = np.frombuffer(r.stdout, np.float32)
        nch = int(math.ceil(len(audio) / ML.AV_CHUNK)) + 2
        eng.state.clear()
        L = ML.Lesson()
        n0, i, d = eng.lens[0], 0, 1
        bt = None
        if job.get("blink") and not still:  # calmlive: StillSched (modal_live) with the lesson's BlinkTimer
            import livemotion
            bt, b0, b1, t = livemotion.BlinkTimer(job.get("lm") or {}, 77), int(job["blink"][0]), int(job["blink"][1]), 0.0
        raw = []
        for k in range(nch):
            x = audio[k * ML.AV_CHUNK:k * ML.AV_CHUNK + ML.AV_WIN]
            if len(x) < ML.AV_WIN:
                x = np.concatenate([x, np.zeros(ML.AV_WIN - len(x), np.float32)])
            fr = []
            for _ in range(5):
                if still:
                    fr.append([0, 0, 1.0])
                    continue
                if bt is not None:
                    if i == 0 and bt.due(t):
                        i = b0
                    fr.append([0, i, 1.0])
                    i = i + 1 if 0 < i < b1 else 0
                    t += 0.04
                    continue
                fr.append([0, i, 1.0])  # BodySched listen: ping-pong over the listen clip
                if not 0 <= i + d < n0:
                    d = -d
                i += d
            j = L.job(77, {"reset": k == 0, "expr": "", "fr": fr}, x)
            if still:
                j["brow"] = [0.0] * len(j["brow"])  # the eyes / brows come from Ditto on this arm
            data, _n = eng.step([j])
            raw.append(data)
        yuv = b"".join(raw)
        base = ["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}",
                "-r", "20", "-i", "-", "-i", wav]
        subprocess.run(base + ["-vf", f"crop={w2}:{hh}:{x0}:0", "-map", "0:v", "-map", "1:a", "-c:v", "libx264",
                               "-crf", "16", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
                               "-shortest", f"{od}/lesson.mp4"], input=yuv, check=True)
        if still:  # full canvas, near lossless: the base the Ditto layers go on
            subprocess.run(base[:-2] + ["-c:v", "libx264", "-crf", "6", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                                        f"{od}/canvas.mp4"], input=yuv, check=True)
        res[name] = {"chunks": nch, "frames": len(yuv) // (W * H * 3 // 2), "secs": round(len(audio) / 16000, 2)}
        print("DITTO_MT " + json.dumps({job["arm"]: {name: res[name]}}), file=sys.stderr, flush=True)
    print("DITTO_MT_DONE " + json.dumps(res, default=str), file=sys.stderr, flush=True)


main()
