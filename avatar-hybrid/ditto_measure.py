"""Ditto stage A measures on one head-window recording (claude/lms-avatar-ditto). usage: ditto_measure.py rec.mp4 [t0 t1]
Head motion at the window's own pixels, the same way the motion set's stabiliser counts it (mt_hd.stab_set): frame-to-
frame phase correlation of the head region (centre +-120 px, rows 4-30 % of the window: hair, forehead, brows; no mouth, no lids), a step over 4 px is a failed
match (taken as 0); step = max(|dx|, |dy|).
- steps_over_0.6 (count and per minute), clusters (steps over 0.6 px less than 0.5 s apart are one cluster)
- path range p2..p98 (x, y), mean |step|, jerk (mean |second difference| of the path)
Face life from MediaPipe FaceMesh (Apache-2.0) per frame: blinks per minute (eye opening under 55 % of its median),
brow height (brow-to-eye distance / eye distance) range p2..p98, and its frame-to-frame motion."""
import json
import subprocess
import sys

import cv2
import numpy as np


def frames(p, t0, t1):
    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate",
                         "-of", "csv=p=0", p], capture_output=True, text=True, check=True).stdout.strip().split(",")
    w, h = int(pr[0]), int(pr[1])
    a, b = pr[2].split("/")
    fps = float(a) / float(b)
    r = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t0), "-t", str(t1 - t0), "-i", p, "-f", "rawvideo", "-pix_fmt",
                        "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(r, np.uint8).reshape(-1, h, w, 3), fps


def head(f, fps):
    n, h, w = f.shape[:3]
    cx = w // 2
    x0, x1, y0, y1 = max(0, cx - 120), min(w, cx + 120), int(h * 0.04), int(h * 0.30)
    g = f[:, y0:y1, x0:x1].astype(np.float32).mean(-1)
    win = cv2.createHanningWindow((x1 - x0, y1 - y0), cv2.CV_32F)
    stp = np.array([cv2.phaseCorrelate(g[k - 1], g[k], win)[0] for k in range(1, n)])
    bad = np.hypot(stp[:, 0], stp[:, 1]) > 4.0
    stp[bad] = 0.0
    path = np.concatenate([[[0.0, 0.0]], np.cumsum(stp, 0)])
    st = np.abs(stp).max(1)
    big = np.nonzero(st > 0.6)[0]
    cl = 0
    last = -10 ** 9
    for i in big:
        if i - last > 0.5 * fps:
            cl += 1
        last = i
    mins = n / fps / 60
    # jerks: the path minus its slow part (Gaussian sigma 2.5 frames, as the motion set's stabiliser): steps over 0.6 px
    # of what is left are jitter, not a nod or a turn
    from scipy.ndimage import gaussian_filter1d
    hf = path - np.stack([gaussian_filter1d(path[:, k], 2.5, mode="mirror") for k in range(2)], 1)
    hs = np.abs(np.diff(hf, axis=0)).max(1)
    jb = np.nonzero(hs > 0.6)[0]
    jcl, last = 0, -10 ** 9
    for i in jb:
        if i - last > 0.5 * fps:
            jcl += 1
        last = i
    rg = lambda v: round(float(np.percentile(v, 98) - np.percentile(v, 2)), 2)  # noqa: E731
    return {"frames": int(n), "fps": round(fps, 2), "steps_over_0.6": int(len(big)),
            "steps_over_0.6_per_min": round(len(big) / mins, 1), "clusters": cl, "clusters_per_min": round(cl / mins, 1),
            "step_max": round(float(st.max()), 2), "step_mean": round(float(st.mean()), 3),
            "path_range_x": rg(path[:, 0]), "path_range_y": rg(path[:, 1]),
            "jerk": round(float(np.abs(np.diff(path, 2, axis=0)).max(1).mean()), 3), "failed_matches": int(bad.sum()),
            "jitter_steps_over_0.6": int(len(jb)), "jitter_per_min": round(len(jb) / mins, 1), "jitter_clusters": jcl,
            "jitter_clusters_per_min": round(jcl / mins, 1)}


def face_life(f, fps):
    import mediapipe as mp
    fm = mp.solutions.face_mesh.FaceMesh(static_image_mode=False, max_num_faces=1, refine_landmarks=True)
    eo, bh = [], []
    for x in f:
        r = fm.process(x)
        if not r.multi_face_landmarks:
            eo.append(np.nan)
            bh.append(np.nan)
            continue
        L = np.array([[p.x * x.shape[1], p.y * x.shape[0]] for p in r.multi_face_landmarks[0].landmark])
        iod = np.linalg.norm(L[33] - L[263])
        eo.append((np.linalg.norm(L[159] - L[145]) + np.linalg.norm(L[386] - L[374])) / 2 / iod)
        ec = (L[159] + L[145] + L[386] + L[374]) / 4
        bh.append((ec[1] - (L[105][1] + L[334][1]) / 2) / iod)
    eo, bh = np.array(eo), np.array(bh)
    ok = ~np.isnan(eo)
    med = np.nanmedian(eo)
    closed = (eo < 0.55 * med) & ok
    blinks = int(((~closed[:-1]) & closed[1:]).sum() + (1 if closed[0] else 0))
    mins = len(f) / fps / 60
    b = bh[ok]
    return {"face_found": round(float(ok.mean()), 3), "blinks": blinks, "blinks_per_min": round(blinks / mins, 1),
            "eye_open_med": round(float(med), 4),
            "brow_range": round(float(np.percentile(b, 98) - np.percentile(b, 2)), 4) if len(b) else None,
            "brow_step": round(float(np.abs(np.diff(b)).mean()), 5) if len(b) > 1 else None}


def main():
    p = sys.argv[1]
    t0, t1 = (float(sys.argv[2]), float(sys.argv[3])) if len(sys.argv) > 3 else (0.0, 1e4)
    f, fps = frames(p, t0, t1)
    out = {"file": p, "t": [t0, t1], "head": head(f, fps)}
    try:
        out["life"] = face_life(f, fps)
    except Exception as e:  # noqa: BLE001
        out["life"] = {"error": repr(e)[:200]}
    print("DMS " + json.dumps(out), flush=True)


main()
