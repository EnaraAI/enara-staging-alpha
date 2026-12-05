"""v2 demo, local CPU repair of the RAFT-morph frames (5 Dec). On the 1280-wide window the plain wall left of the
teacher gives RAFT no texture, so the join morphs (6 frames before each clip change) and the chain's deglitch
replacements smeared jacket / hair blobs onto the wall and the silhouette. Those frames are rebuilt here from the
two good frames around them: a cross-dissolve everywhere except a soft ellipse on the face, which keeps the frame's
own AVTR-1 mouth (so lip sync is untouched). The side-by-side gets the same frames.

    python avatar-hybrid/tools/avbody_v2_fix_joins.py <demo.mp4> <sbs.mp4> <chain.json> <out_dir>
"""
import json
import subprocess
import sys

import cv2
import numpy as np

DEMO, SBS, CHAIN, OUT = sys.argv[1:5]
ch = json.load(open(CHAIN))
segs, deg = ch["segments"], ch["deglitched"]
M = 6
ranges = []
for k, s in enumerate(segs[:-1]):  # join morphs: the last M frames of every segment
    c = s["t0"] + s["len"]
    ranges.append((c - M, c - 1))
for k, s in enumerate(segs):  # deglitch replacements, mapped to the timeline (segments after the first skip frame 0)
    for f in deg.get(s["clip"], []):
        r0, r1 = (f, f) if s["speed"] == 1.0 else (int(np.floor((f - 1) / s["speed"])), int(np.ceil((f + 1) / s["speed"])))
        a, b = s["t0"] + r0 - (1 if k else 0), s["t0"] + r1 - (1 if k else 0)
        if a < s["t0"] + s["len"]:
            ranges.append((max(a, 1), b))
ranges.sort()
merged = []
for a, b in ranges:
    if merged and a <= merged[-1][1] + 1:
        merged[-1] = (merged[-1][0], max(b, merged[-1][1]))
    else:
        merged.append((a, b))
need = {a - 1 for a, _ in merged} | {b + 1 for _, b in merged}
bad = {i: (a, b) for a, b in merged for i in range(a, b + 1)}
cc = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")


def frames(path):
    cap = cv2.VideoCapture(path)
    while True:
        ok, f = cap.read()
        if not ok:
            return
        yield f


anchors = {i: f for i, f in enumerate(frames(DEMO)) if i in need}
H, W = next(iter(anchors.values())).shape[:2]
last_box = None


def face_keep(f):
    global last_box
    g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
    d = cc.detectMultiScale(g, 1.1, 5, minSize=(120, 120))
    if len(d):
        last_box = max(d, key=lambda b: b[2] * b[3])
    m = np.zeros((H, W), np.float32)
    if last_box is not None:
        x, y, w, h = last_box
        cv2.ellipse(m, (int(x + w / 2), int(y + 0.6 * h)), (int(0.36 * w), int(0.42 * h)), 0, 0, 360, 1.0, -1)
        m = cv2.GaussianBlur(m, (0, 0), 6)
    return m[..., None]


def enc(path, w, h, audio):
    return subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}",
                             "-r", "25", "-i", "-", "-i", audio, "-map", "0:v", "-map", "1:a", "-c:v", "libx264",
                             "-crf", "17", "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "copy", "-shortest",
                             "-movflags", "+faststart", path], stdin=subprocess.PIPE)


fixed = {}
wp = enc(f"{OUT}/teacher_avtr_body_v2_1080p.mp4", W, H, DEMO)
for i, f in enumerate(frames(DEMO)):
    if i in bad:
        a, b = bad[i]
        t = (i - (a - 1)) / (b + 1 - (a - 1))
        A, B = anchors[a - 1].astype(np.float32), anchors[b + 1].astype(np.float32)
        mk = face_keep(f)
        f = np.clip(f.astype(np.float32) * mk + ((1 - t) * A + t * B) * (1 - mk), 0, 255).astype(np.uint8)
        fixed[i] = f
    wp.stdin.write(f.tobytes())
wp.stdin.close()
wp.wait()
sp = None
for i, f in enumerate(frames(SBS)):
    if sp is None:
        sh, sw = f.shape[:2]
        sp = enc(f"{OUT}/sbs_headonly_vs_body_v2.mp4", sw, sh, SBS)
    if i in fixed:
        R = cv2.resize(fixed[i], (sw - 720, sh), interpolation=cv2.INTER_AREA)
        cv2.putText(R, "AVTR-1 face on the moving body (v2)", (14, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (40, 40, 40), 2)
        f[:, 720:] = R
    sp.stdin.write(f.tobytes())
sp.stdin.close()
sp.wait()
json.dump({"ranges": merged, "frames_fixed": len(fixed)}, open(f"{OUT}/fixed_frames.json", "w"))
print(json.dumps({"ranges": merged, "frames_fixed": len(fixed)}))
