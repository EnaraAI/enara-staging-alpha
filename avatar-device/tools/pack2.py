"""Fix pass, step 3 (CPU): the device teacher pack with POSE-MATCHED shapes.

For each of 20 head-pose representative frames the renderer drew: neutral, 5 expressions, 16 mouth moments. Two big
patches per frame: lower face (nose to chin, cheeks) and upper face (brows and eyes). The device never pastes these
pixels: it multiplies the clip frame under it by shape / neutral of the same pose (ratio transfer), so the clip's own
skin, light and edges stay and only what the renderer changed (lips, teeth, jaw, brows, lids) moves.
Per clip frame: its pose, and an affine from the pose's patch to this frame (ECC on the pixels, lower and upper
separately), and a gate that fades a patch where the frame does not match its pose (blinks, hands).

  python3 pack2.py <prep dir> <pack dir>
"""
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
from sklearn.neural_network import MLPClassifier

PREP, PACK = Path(sys.argv[1]), Path(sys.argv[2])
INP = Path(__file__).resolve().parents[1] / "inputs"
X0, XW, FPS, SR, HOP, WIN, NB, CTX = 320, 792, 25, 16000, 640, 1024, 26, 3
GEST = ["listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"]
EXPR = ["enc", "praise", "curious", "focus", "empathy"]
CB = 300
LR = (78, 136, 144, 130)  # lower patch in the 300x300 crop (x, y, w, h): nose to chin, cheeks
UR = (80, 76, 140, 70)    # upper patch: brows and eyes
PACK.mkdir(parents=True, exist_ok=True)
(PACK / "clips").mkdir(exist_ok=True)
RP = json.loads((INP / "reps.json").read_text())
IDX = json.loads((PREP / "pose/index.json").read_text())
raw = np.fromfile(PREP / "pose/crops.i420", np.uint8).reshape(len(IDX), -1)
NP, K = len(RP["reps"]), len(RP["tks"])
rep = {}


def bgr(i):
    return cv2.cvtColor(raw[i].reshape(CB * 3 // 2, CB), cv2.COLOR_YUV2BGR_I420)


crop = {}
for i, e in enumerate(IDX):
    key = (e["pose"], e["kind"], e.get("name", e.get("k")))
    crop[key] = (bgr(i), tuple(e["box"]))


def cut(img, r):
    x, y, w, h = r
    return img[y:y + h, x:x + w]


def ellipse_mask(w, h, cx, cy, rx, ry, feather):
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    e = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
    return cv2.GaussianBlur(np.clip((1.0 - e) / feather, 0, 1), (0, 0), 2.0)


lmask = ellipse_mask(LR[2], LR[3], LR[2] / 2, LR[3] * 0.46, LR[2] * 0.52, LR[3] * 0.56, 0.45)
umask = ellipse_mask(UR[2], UR[3], UR[2] / 2, UR[3] * 0.5, UR[2] * 0.54, UR[3] * 0.62, 0.45)

# ---- atlases: lower = [neutral, 16 mouths] per pose, upper = [neutral, 5 expressions] per pose ----
LA = np.zeros((NP * LR[3], (K + 1) * LR[2], 3), np.uint8)
UA = np.zeros((NP * UR[3], (len(EXPR) + 1) * UR[2], 3), np.uint8)
for p in range(NP):
    LA[p * LR[3]:(p + 1) * LR[3], 0:LR[2]] = cut(crop[(p, "neutral", None)][0], LR)
    UA[p * UR[3]:(p + 1) * UR[3], 0:UR[2]] = cut(crop[(p, "neutral", None)][0], UR)
    for k in range(K):
        LA[p * LR[3]:(p + 1) * LR[3], (k + 1) * LR[2]:(k + 2) * LR[2]] = cut(crop[(p, "mouth", k)][0], LR)
    for j, ex in enumerate(EXPR):
        UA[p * UR[3]:(p + 1) * UR[3], (j + 1) * UR[2]:(j + 2) * UR[2]] = cut(crop[(p, "expr", ex)][0], UR)

# the eye openings stay the clip's own (its blinks and gaze): the upper change is brows, lids and forehead only
p0 = int(np.argmin(np.linalg.norm(np.array(RP["pose_rot_deg"]), axis=1)))
ug = cv2.GaussianBlur(cv2.cvtColor(cut(crop[(p0, "neutral", None)][0], UR), cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), 3)
holes = np.zeros_like(umask)
eyes = []
y0e = int(UR[3] * 0.5)
for half in (slice(18, UR[2] // 2 - 6), slice(UR[2] // 2 + 6, UR[2] - 18)):
    sub = ug[y0e:UR[3] - 4, half]
    yy_, xx_ = np.unravel_index(np.argmin(sub), sub.shape)
    cx, cy = xx_ + half.start, yy_ + y0e
    eyes.append([int(cx), int(cy)])
    holes = np.maximum(holes, ellipse_mask(UR[2], UR[3], cx, cy, 19, 10, 0.5))
umask = umask * (1.0 - 0.92 * holes)
rep["eyes_in_upper_patch"] = eyes

# mouth openness per shape (dark mouth opening + bright teeth vs the closed neutral), frontal-most pose
p0 = int(np.argmin(np.linalg.norm(np.array(RP["pose_rot_deg"]), axis=1)))
n0 = cv2.cvtColor(cut(crop[(p0, "neutral", None)][0], LR), cv2.COLOR_BGR2GRAY).astype(np.float32)
op = []
for k in range(K):
    s = cv2.cvtColor(cut(crop[(p0, "mouth", k)][0], LR), cv2.COLOR_BGR2GRAY).astype(np.float32)
    op.append(float((np.abs(s - n0) * lmask).sum() / lmask.sum()))
op = np.array(op)
opn = (op - op.min()) / max(1e-6, op.max() - op.min())
rest = int(np.argmin(op))
rep["openness"] = np.round(opn, 3).tolist()


# ---- audio -> mouth model (same features as avatar-device.js) ----
def mel_fb():
    hz2m = lambda h: 2595 * np.log10(1 + h / 700)  # noqa: E731
    m2hz = lambda m: 700 * (10 ** (m / 2595) - 1)  # noqa: E731
    bins = m2hz(np.linspace(hz2m(80), hz2m(7600), NB + 2)) / (SR / WIN)
    fb = []
    for b in range(NB):
        lo, c, hi = bins[b], bins[b + 1], bins[b + 2]
        k0, k1 = int(np.floor(lo)), int(np.ceil(hi))
        fb.append([k0, [round(max(0.0, min((k - lo) / (c - lo), (hi - k) / (hi - c))), 5) for k in range(k0, k1 + 1)]])
    return fb


FB = mel_fb()


def feats(a):
    n = int(np.ceil(len(a) / HOP))
    hann = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(WIN) / WIN)
    pad = np.concatenate([np.zeros(WIN), a, np.zeros(2 * WIN)])
    out = np.zeros((n, NB + 1), np.float32)
    for f in range(n):
        s = pad[f * HOP + HOP // 2 - WIN // 2 + WIN:][:WIN]
        pw = np.abs(np.fft.rfft(s * hann)) ** 2
        for b, (k0, w) in enumerate(FB):
            out[f, b] = np.log10(np.dot(w, pw[k0:k0 + len(w)]) + 1e-8)
        out[f, NB] = np.log10(np.mean(s ** 2) + 1e-8)
    return out


a = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(INP / "train.flac"), "-ac", "1", "-ar",
                                  str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout, np.float32)
L = np.array(RP["labels"])
F = feats(a)[:len(L)]
L = L[:len(F)]
mu, sd = F.mean(0), F.std(0) + 1e-6
idx = np.clip(np.arange(len(F))[:, None] + np.arange(-CTX, CTX + 1)[None], 0, len(F) - 1)
X = ((F - mu) / sd)[idx].reshape(len(F), -1)
tr = json.loads((INP / "test_script.json").read_text())["train"]
sent = np.zeros(len(F), int) - 1
for i, s in enumerate(tr):
    sent[int(s["t"] * FPS):int((s["t"] + s["secs"]) * FPS)] = i
hold = np.isin(sent, [2, 9, 16])
m = MLPClassifier((48,), alpha=1e-3, max_iter=500, random_state=0).fit(X[~hold], L[~hold])
pp = m.predict_proba(X[hold])
o_true, o_pred = opn[L[hold]], pp @ opn
rep["mouth_model"] = {"heldout_top1": round(float((m.predict(X[hold]) == L[hold]).mean()), 3),
                      "openness_corr": round(float(np.corrcoef(o_true, o_pred)[0, 1]), 3),
                      "openness_mean_true": round(float(o_true.mean()), 3), "openness_mean_pred": round(float(o_pred.mean()), 3)}
# openness boost so the device mouth opens as much as the renderer's (the soft mix under-opens)
boost = float(np.clip(np.percentile(o_true, 80) / max(1e-3, np.percentile(o_pred, 80)), 1.0, 2.0))
rep["mouth_model"]["open_boost"] = round(boost, 3)
m = MLPClassifier((48,), alpha=1e-3, max_iter=500, random_state=0).fit(X, L)
model = {"sr": SR, "hop": HOP, "win": WIN, "ctx": CTX, "lag": 0, "smooth": 0.7, "mel": FB, "boost": boost,
         "open": np.round(opn, 3).tolist(),
         "mu": np.round(mu, 4).tolist(), "sd": np.round(sd, 4).tolist(),
         "W1": np.round(m.coefs_[0].T, 4).tolist(), "b1": np.round(m.intercepts_[0], 4).tolist(),
         "W2": np.round(m.coefs_[1].T, 4).tolist(), "b2": np.round(m.intercepts_[1], 4).tolist()}

# ---- per clip frame: pose, ECC affine pose patch -> frame (lower and upper), gate ----
G = json.loads((PREP / "lib/geom.json").read_text())


def frames(p):
    cap, out = cv2.VideoCapture(str(p)), []
    while True:
        ok, f = cap.read()
        if not ok:
            return out
        out.append(f)


# the lips' place in the lower patch (frontal-most neutral): the darkest row near the middle
_ng = cv2.GaussianBlur(cv2.cvtColor(cut(crop[(p0, "neutral", None)][0], LR), cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), 2)
_cy = int(np.argmin(_ng[int(LR[3] * 0.3):int(LR[3] * 0.7), LR[2] // 2 - 15:LR[2] // 2 + 15].mean(1))) + int(LR[3] * 0.3)
lipmask = ellipse_mask(LR[2], LR[3], LR[2] / 2, _cy, 36, 20, 0.5)
rep["lip_row_in_lower_patch"] = _cy
# the change lives from the upper lip to the chin; the nostrils stay the clip's own (they only move with a pose miss)
lmask = ellipse_mask(LR[2], LR[3], LR[2] / 2, _cy + 6, LR[2] * 0.52, 52, 0.45)
TPL = {}
for p in range(NP):
    n, box = crop[(p, "neutral", None)]
    g = cv2.cvtColor(n, cv2.COLOR_BGR2GRAY).astype(np.float32)
    TPL[p] = (g, box)
CRIT = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 80, 1e-5)
CRIT_Q = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 25, 1e-4)


def align(tpl, mask, R, fg, init, quick=False):
    """affine (2x3) from patch coords to frame coords, and the masked residual after alignment."""
    x, y, w, h = R
    m = 12  # template = the patch plus a margin
    T = tpl[y - m:y + h + m, x - m:x + w + m]
    mk = np.zeros_like(T, np.uint8)
    mk[m:-m, m:-m] = (mask > 0.05).astype(np.uint8) * 255
    W0 = init.astype(np.float32)
    W0[:, 2] -= W0[:, :2] @ np.array([m, m], np.float32)  # template origin is m px before the patch origin
    try:
        _, Wt = cv2.findTransformECC(T, fg, W0, cv2.MOTION_AFFINE, CRIT_Q if quick else CRIT, mk, 3)
    except cv2.error:
        Wt = W0
    Wp = Wt.copy()
    Wp[:, 2] += Wp[:, :2] @ np.array([m, m], np.float32)
    warped = cv2.warpAffine(fg, Wp, (w, h), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
    res = float((np.abs(warped - tpl[y:y + h, x:x + w]) * mask).sum() / mask.sum())
    return Wp, res


clips, geom, gates, RES, LIPS = {}, {}, {}, [], []
for ci, name in enumerate(GEST):
    n = G[f"g_{name}"]["n"]
    fr = frames(PREP / f"base/g_{name}.mp4")[:n]
    rows_ = []
    prevp = None
    for i in range(n):
        Mf = np.array(G[f"g_{name}"]["M"][i]).reshape(3, 3)
        fg = cv2.cvtColor(fr[i], cv2.COLOR_BGR2GRAY).astype(np.float32)

        def init_for(p, R):
            rc, ri = RP["reps"][p]
            Mr = np.array(G[f"g_{GEST[rc]}"]["M"][ri]).reshape(3, 3)
            box = TPL[p][1]
            off = np.array([[1, 0, box[0] + R[0]], [0, 1, box[1] + R[1]], [0, 0, 1]], np.float64)
            return (Mf @ np.linalg.inv(Mr) @ off)[:2]  # rep frame -> this frame (raw face tracks), as a start

        # the pose whose rendered face matches THIS frame best (pixels, after alignment), not the nearest angle;
        # a small bonus for keeping the previous frame's pose (no flicker between near-equal poses)
        cand = []
        for p in range(NP):
            _, r0 = align(TPL[p][0], lmask, LR, fg, init_for(p, LR), quick=True)
            cand.append((r0 - (0.4 if p == prevp else 0.0), p))
        p = min(cand)[1]
        prevp = p
        tpl, box = TPL[p]
        row = [p]
        res = []
        for R, mask in ((LR, lmask), (UR, umask)):
            init = init_for(p, R)
            Wp, r = align(tpl, mask, R, fg, init)
            if R is LR:  # then lock the lips themselves: a whole-face affine can leave the lip line 1-2 px off on a turn
                Wl, rl = align(tpl, lipmask, R, fg, Wp.copy())
                LIPS.append(rl)
                if np.abs(Wl[:, 2] - Wp[:, 2]).max() < 6:
                    Wp = Wl
            row += [float(v) for v in (Wp[0, 0], Wp[0, 1], Wp[0, 2] - X0, Wp[1, 0], Wp[1, 1], Wp[1, 2])]
            res.append(r)
        RES.append(res + [name, i])
        gl_ = float(np.clip(1.0 - (res[0] - 6.0) / 7.0, 0.0, 1.0))
        gu = float(np.clip(1.0 - (res[1] - 7.0) / 7.0, 0.0, 1.0))  # blinks / looks away: no upper change
        row += [gl_, gu]
        rows_.append(row)
    for j in range(1, n - 1):  # a lone bad frame between good ones is a blink edge, keep the gates smooth
        for c in (13, 14):
            rows_[j][c] = min(rows_[j][c], max(rows_[j - 1][c], rows_[j + 1][c]))
    seq = list(range(n)) + (list(range(n - 2, 0, -1)) if name == "listen" else [])
    geom[name] = [[round(v, 4) if isinstance(v, float) else v for v in rows_[i]] for i in seq]
    gates[name] = {"lower_mean": round(float(np.mean([r[13] for r in rows_])), 3),
                   "upper_mean": round(float(np.mean([r[14] for r in rows_])), 3)}
    vf = f"crop={XW}:720:{X0}:0"
    src = (f"[0:v]{vf}[v]" if name != "listen" else
           f"[0:v]{vf},split[a][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[a][r]concat=n=2:v=1[c];[c]trim=end_frame={len(seq)}[v]")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(PREP / f"base/g_{name}.mp4"), "-filter_complex", src,
                    "-map", "[v]", "-frames:v", str(len(seq)), "-c:v", "libx264", "-profile:v", "main", "-preset", "slow",
                    "-crf", "22", "-g", "250", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-r", str(FPS), "-an",
                    str(PACK / "clips" / f"{name}.mp4")], check=True)
    clips[name] = {"url": f"clips/{name}.mp4", "n": len(seq)}
rep["gates"] = gates
rep["residual_pct_lower"] = np.round(np.percentile([r[0] for r in RES], [50, 90, 99]), 2).tolist()
rep["residual_point"] = [[round(r[0], 1), round(r[1], 1)] for r in RES if r[2] == "point"][::4]
rep["residual_lips_pct"] = np.round(np.percentile(LIPS, [50, 90, 99]), 2).tolist()
rep["residual_all"] = [[r[2], r[3], round(r[0], 1), round(r[1], 1)] for r in RES]
rep["residual_pct_upper"] = np.round(np.percentile([r[1] for r in RES], [50, 90, 99]), 2).tolist()

cv2.imwrite(str(PACK / "lower.jpg"), LA, [cv2.IMWRITE_JPEG_QUALITY, 93])
cv2.imwrite(str(PACK / "upper.jpg"), UA, [cv2.IMWRITE_JPEG_QUALITY, 93])
cv2.imwrite(str(PACK / "lower_mask.png"), (lmask * 255).astype(np.uint8))
cv2.imwrite(str(PACK / "upper_mask.png"), (umask * 255).astype(np.uint8))
man = {"v": 2, "fps": FPS, "w": XW, "h": 720, "order": GEST, "clips": clips, "geom": geom, "poses": NP,
       "lower": {"atlas": "lower.jpg", "mask": "lower_mask.png", "cw": LR[2], "ch": LR[3], "cols": K + 1, "rest": rest},
       "upper": {"atlas": "upper.jpg", "mask": "upper_mask.png", "cw": UR[2], "ch": UR[3], "cols": len(EXPR) + 1,
                 "names": EXPR},
       "model": model}
(PACK / "manifest.json").write_text(json.dumps(man, separators=(",", ":")))
sizes = {str(p.relative_to(PACK)): p.stat().st_size for p in PACK.rglob("*") if p.is_file()}
rep["pack_bytes"] = sum(sizes.values())
rep["files"] = sizes
(PACK / "pack_report.json").write_text(json.dumps(rep, indent=1))
print(json.dumps({k: v for k, v in rep.items() if k != "files"}, indent=1))
