"""Head-framing recording measures (claude/lms-avatar-hd, 7 Dec owner). usage: hd_measure.py rec.mp4 [t0 t1]
Frames scaled to 504x440 (the 720p head crop) so every window size compares 1:1; duplicated recorder frames dropped.
- silhouette_band: mean abs consecutive-frame grey diff on a 7 px band around the person (grabCut outline)
- eyes / mouth / hair: the same in fixed boxes; mouth_lapvar_760: Laplacian variance in the mouth box at 760x660
- head_dx/dy, shoulder_dx/dy: phase correlation of the face (resp. left shoulder) region against the window's mean
  frame, px at 504x440 and in the recording's own pixels: range (p2..p98), and mean frame-to-frame step"""
import json
import subprocess
import sys

import cv2
import numpy as np

W0, H0 = 504, 440


def frames(path, t0, t1, w, h):
    r = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t0), "-t", str(t1 - t0), "-i", path, "-vf",
                        f"scale={w}:{h}:flags=bicubic", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                       capture_output=True, check=True).stdout
    return np.frombuffer(r, np.uint8).reshape(-1, h, w).astype(np.float32)


def color(p, t, w, h):
    r = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", p, "-frames:v", "1", "-vf", f"scale={w}:{h}",
                        "-f", "rawvideo", "-pix_fmt", "bgr24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(r, np.uint8).reshape(h, w, 3).copy()


def person_mask(im):
    h, w = im.shape[:2]
    m = np.full((h, w), cv2.GC_PR_BGD, np.uint8)
    m[:int(h * 0.06)] = cv2.GC_BGD
    m[:, :int(w * 0.08)][:int(h * 0.5)] = cv2.GC_BGD
    m[:, int(w * 0.92):][:int(h * 0.5)] = cv2.GC_BGD
    m[int(h * 0.25):, int(w * 0.38):int(w * 0.62)] = cv2.GC_FGD
    m[int(h * 0.85):, int(w * 0.25):int(w * 0.75)] = cv2.GC_FGD
    m[int(h * 0.13):int(h * 0.2), int(w * 0.42):int(w * 0.58)] = cv2.GC_FGD
    bg, fg = np.zeros((1, 65)), np.zeros((1, 65))
    cv2.grabCut(im, m, None, bg, fg, 6, cv2.GC_INIT_WITH_MASK)
    pm = ((m == cv2.GC_FGD) | (m == cv2.GC_PR_FGD)).astype(np.uint8)
    pm = cv2.morphologyEx(pm, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    cs, _ = cv2.findContours(pm, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    out = np.zeros_like(pm)
    cv2.drawContours(out, [max(cs, key=cv2.contourArea)], -1, 1, -1)
    return out


def motion(f, box):
    x0, y0, x1, y1 = box
    ref = f[:, y0:y1, x0:x1].mean(0)
    win = cv2.createHanningWindow((x1 - x0, y1 - y0), cv2.CV_32F)
    s = np.array([cv2.phaseCorrelate(ref.astype(np.float32), x[y0:y1, x0:x1].astype(np.float32), win)[0] for x in f])
    rng = lambda v: round(float(np.percentile(v, 98) - np.percentile(v, 2)), 2)  # noqa: E731
    return {"dx_range": rng(s[:, 0]), "dy_range": rng(s[:, 1]), "dx_step": round(float(np.abs(np.diff(s[:, 0])).mean()), 3),
            "dy_step": round(float(np.abs(np.diff(s[:, 1])).mean()), 3)}, s


def main():
    p = sys.argv[1]
    t0, t1 = (float(sys.argv[2]), float(sys.argv[3])) if len(sys.argv) > 3 else (10.0, 14.0)
    ow = int(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of",
                             "csv=p=0", p], capture_output=True, text=True).stdout.strip() or W0)
    f = frames(p, t0, t1, W0, H0)
    keep = np.concatenate([[True], np.abs(np.diff(f, axis=0)).mean((1, 2)) > 0.05])
    f = f[keep]
    person = person_mask(color(p, t0, W0, H0))
    k = np.ones((7, 7), np.uint8)
    band = (cv2.dilate(person, k) - cv2.erode(person, k)).astype(bool)
    band[:, W0 - 80:][:40] = False
    band[H0 - 4:] = False
    d = np.abs(np.diff(f, axis=0))
    boxes = {"eyes": (175, 135, 335, 180), "mouth": (210, 205, 295, 255), "hair": (170, 40, 335, 105)}
    out = {"file": "/".join(p.split("/")[-3:]), "size_px": ow, "t": [t0, t1], "frames": int(len(f)),
           "silhouette_band": round(float(d[:, band].mean()), 3)}
    for nm, (x0, y0, x1, y1) in boxes.items():
        out[nm] = round(float(d[:, y0:y1, x0:x1].mean()), 3)
    g = frames(p, t0, t1, 760, 660)[keep]
    out["mouth_lapvar_760"] = round(float(np.mean([cv2.Laplacian(x[307:382, 315:442], cv2.CV_32F).var() for x in g])), 1)
    sc = ow / W0
    hm, _ = motion(f, (176, 40, 336, 270))  # forehead to chin, ear to ear
    sm, _ = motion(f, (40, 320, 200, 436))  # the left shoulder and lapel
    out["head"] = {**hm, "dx_range_out_px": round(hm["dx_range"] * sc, 2), "dy_range_out_px": round(hm["dy_range"] * sc, 2)}
    out["shoulder"] = sm
    print("HDM " + json.dumps(out), flush=True)


main()
