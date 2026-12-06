"""CPU step after the GPU prep (no GPU, no network): builds the device teacher pack.

  in:  the prep outputs (frozen.mp4, brow_*.yuv, lib/g_*.mp4, lib/geom.json) and inputs/train.flac
  out: <pack>/manifest.json, clips/*.mp4 (the real teacher clips, cut to the teacher window), mouth.jpg + mouth_mask.png
       (15 mouth shapes), brow.jpg + brow_mask.png (neutral + 4 brow shapes), and the audio -> mouth model.

Mouth shapes = 15 clusters of the live renderer's own mouth while it speaks ~70 s of real fusha, Egyptian and English
lesson audio (so they cover the shapes Arabic and English actually produce); the medoid frame of each cluster is the
shape. The audio -> shape model is a tiny MLP on log-mel features, trained to predict the renderer's mouth from the
audio (held-out sentences scored below). Brows = the renderer's expression presets on the same frame.
"""
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter1d
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA
from sklearn.neural_network import MLPClassifier

PREP, PACK = Path(sys.argv[1]), Path(sys.argv[2])
INP = Path(__file__).resolve().parents[1] / "inputs"
SCALE = float(sys.argv[3]) if len(sys.argv) > 3 else 1.0  # device video scale (1.0 = the 720p frame)
CRF = int(sys.argv[4]) if len(sys.argv) > 4 else 24
X0, XW = 320, 792  # the teacher window in the 1280x720 frame (all 8 gestures fit: BODY_SPAN 323..1110)
FPS, SR, HOP, WIN, NB, CTX, K = 25, 16000, 640, 1024, 26, 3, 15
CROP = (637, 33)  # 290x290 face crop origin used in the analysis
MR = (90 + CROP[0], 145 + CROP[1], 110, 110)  # mouth rect, 1280x720 frame coords
BR = (86 + CROP[0], 84 + CROP[1], 128, 36)  # brow rect
PACK.mkdir(parents=True, exist_ok=True)
(PACK / "clips").mkdir(exist_ok=True)
rep = {}


def frames(p):
    cap, out = cv2.VideoCapture(str(p)), []
    while True:
        ok, f = cap.read()
        if not ok:
            return np.array(out)
        out.append(f)


def cut(f, r):
    x, y, w, h = r
    return f[y:y + h, x:x + w]


# ---- masks (feathered), in rect coords ----
yy, xx = np.mgrid[0:MR[3], 0:MR[2]].astype(np.float32)
e = np.sqrt(((xx - 58) / 42) ** 2 + ((yy - 50) / 44) ** 2)  # lips, chin and mouth corners; not the jaw outline
mmask = np.clip((1.0 - e) / 0.35, 0, 1)
mmask = cv2.GaussianBlur(mmask, (0, 0), 2.0)
yy, xx = np.mgrid[0:BR[3], 0:BR[2]].astype(np.float32)
bmask = (np.clip(xx / 14, 0, 1) * np.clip((BR[2] - 1 - xx) / 14, 0, 1) * np.clip(yy / 9, 0, 1)
         * np.clip((BR[3] - 3 - yy) / 7, 0, 1))
bmask = cv2.GaussianBlur(bmask, (0, 0), 1.5)

# ---- mouth shapes: cluster the renderer's mouth ----
fz = frames(PREP / "frozen.mp4")
P = np.array([cut(f, MR) for f in fz]).astype(np.float32)
feat = np.array([cv2.resize(p, (55, 55), interpolation=cv2.INTER_AREA) * mmask[::2, ::2][..., None] for p in P]).reshape(len(P), -1)
pca = PCA(24, random_state=0).fit(feat)
Z = pca.transform(feat)
km = KMeans(K, n_init=10, random_state=0).fit(Z)
lab = km.labels_
med = [int(np.where(lab == k)[0][np.argmin(np.linalg.norm(Z[lab == k] - km.cluster_centers_[k], axis=1))]) for k in range(K)]
# order shapes by mouth opening (dark pixels inside the lips area)
dark = [float((cv2.cvtColor(P[i].astype(np.uint8), cv2.COLOR_BGR2GRAY)[40:90, 25:85] < 80).mean()) for i in med]
order = list(np.argsort(dark))
remap = {int(old): new for new, old in enumerate(order)}
lab = np.array([remap[int(v)] for v in lab])
med = [med[o] for o in order]
rest = int(np.bincount(lab[:8]).argmax())  # the first frames are silence: the closed mouth
cols, rows = 4, int(np.ceil(K / 4))
atlas = np.zeros((rows * MR[3], cols * MR[2], 3), np.uint8)
for k, i in enumerate(med):
    r, c = divmod(k, cols)
    atlas[r * MR[3]:(r + 1) * MR[3], c * MR[2]:(c + 1) * MR[2]] = P[i].astype(np.uint8)
rep["mouth_cluster_sizes"] = np.bincount(lab, minlength=K).tolist()
rep["mouth_rest"] = rest

# ---- brows ----
def yuv(p):
    return cv2.cvtColor(np.fromfile(p, np.uint8).reshape(1080, 1280), cv2.COLOR_YUV2BGR_I420)


BROWS = [("neutral", ""), ("raised", "curious"), ("happy", "praise"), ("focused", "focus"), ("warm", "empathy")]
batlas = np.concatenate([cut(yuv(PREP / f"brow_{src or 'neutral'}.yuv"), BR) for _, src in BROWS], 0)
# neutral reference frame (frame 0 as the renderer shows it) for colour matching
ref0 = fz[0].astype(np.float32)


# ---- audio features (identical maths to avatar-device.js) ----
def mel_fb():
    def hz2m(h):
        return 2595 * np.log10(1 + h / 700)

    def m2hz(m):
        return 700 * (10 ** (m / 2595) - 1)

    pts = m2hz(np.linspace(hz2m(80), hz2m(7600), NB + 2))
    bins = pts / (SR / WIN)
    fb = []
    for b in range(NB):
        lo, c, hi = bins[b], bins[b + 1], bins[b + 2]
        k0, k1 = int(np.floor(lo)), int(np.ceil(hi))
        w = [max(0.0, min((k - lo) / (c - lo), (hi - k) / (hi - c))) for k in range(k0, k1 + 1)]
        fb.append([k0, [round(x, 5) for x in w]])
    return fb


FB = mel_fb()


def feats(a):
    n = int(np.ceil(len(a) / HOP))
    hann = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(WIN) / WIN)
    pad = np.concatenate([np.zeros(WIN), a, np.zeros(2 * WIN)])
    out = np.zeros((n, NB + 1), np.float32)
    for f in range(n):
        c = f * HOP + HOP // 2 - WIN // 2 + WIN
        s = pad[c:c + WIN]
        pw = np.abs(np.fft.rfft(s * hann)) ** 2
        for b, (k0, w) in enumerate(FB):
            out[f, b] = np.log10(np.dot(w, pw[k0:k0 + len(w)]) + 1e-8)
        out[f, NB] = np.log10(np.mean(s ** 2) + 1e-8)
    return out


def ctx(F, mu, sd, lag, C=None):
    C = CTX if C is None else C
    Fn = (F - mu) / sd
    idx = np.clip(np.arange(len(F))[:, None] + np.arange(-C, C + 1)[None] + lag, 0, len(F) - 1)
    return Fn[idx].reshape(len(F), -1)


a = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(INP / "train.flac"), "-ac", "1", "-ar",
                                  str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout, np.float32)
F = feats(a)[:len(lab)]
L = lab[:len(F)]
mu, sd = F.mean(0), F.std(0) + 1e-6
tr_info = json.loads((INP / "test_script.json").read_text())["train"]
sent = np.zeros(len(F), int) - 1
for i, s in enumerate(tr_info):
    sent[int(s["t"] * FPS):int((s["t"] + s["secs"]) * FPS)] = i
hold = np.isin(sent, [2, 9, 16])  # three held-out sentences (one per language region of the list)


def mouth_err(pred_p, idx):  # mean abs pixel error of the predicted mouth (prob-weighted top-3 mix) vs the renderer
    errs = []
    for t, p in zip(idx, pred_p):
        top = np.argsort(p)[::-1][:3]
        w = p[top] / p[top].sum()
        mix = sum(wi * P[med[k]] for wi, k in zip(w, top))
        errs.append(float((np.abs(mix - P[t]).mean(-1) * mmask).sum() / mmask.sum()))
    return float(np.mean(errs))


best = None
hi = np.where(hold)[0]
import os
GRID = ((3, 48, 0),) if os.environ.get("FAST") == "1" else tuple((c, h, l) for c, h in ((3, 48), (4, 64)) for l in (-1, 0, 1))
for C, hid, lag in GRID:
    if True:
        X = ctx(F, mu, sd, lag, C)
        m = MLPClassifier((hid,), alpha=1e-3, max_iter=500, random_state=0).fit(X[~hold], L[~hold])
        err = mouth_err(m.predict_proba(X[hold]), hi)
        if best is None or err < best[0]:
            best = (err, lag, C, hid, float((m.predict(X[hold]) == L[hold]).mean()))
err, lag, CTX, hid, acc = best
X = ctx(F, mu, sd, lag)
rep["mouth_model"] = {"lag": lag, "ctx": CTX, "hidden": hid, "heldout_top1": round(acc, 3),
                      "heldout_mouth_px_err": round(err, 2),
                      "closed_mouth_px_err": round(mouth_err(np.eye(K)[[rest] * len(hi)], hi), 2),
                      "cluster_floor_px_err": round(mouth_err(np.eye(K)[L[hold]], hi), 2)}
mlp = MLPClassifier((hid,), alpha=1e-3, max_iter=500, random_state=0).fit(X, L)  # final: all sentences
model = {"sr": SR, "hop": HOP, "win": WIN, "ctx": CTX, "lag": lag, "smooth": 0.6, "mel": FB,
         "mu": [round(float(v), 4) for v in mu], "sd": [round(float(v), 4) for v in sd],
         "W1": np.round(mlp.coefs_[0].T, 4).tolist(), "b1": np.round(mlp.intercepts_[0], 4).tolist(),
         "W2": np.round(mlp.coefs_[1].T, 4).tolist(), "b2": np.round(mlp.intercepts_[1], 4).tolist()}
rep["train_frames"] = int(len(F))

# ---- clip geometry: shape space (frame 0 of listen, device coords) -> each clip frame (device coords) ----
G = json.loads((PREP / "lib/geom.json").read_text())
M0 = np.array(G["g_listen"]["M"][0]).reshape(3, 3)
R0 = np.array(G["g_listen"]["R"][0]).reshape(3, 3)
S = np.array([[SCALE, 0, -X0 * SCALE], [0, SCALE, 0], [0, 0, 1]])
Si = np.linalg.inv(S)
mc = np.array([MR[0] + 55, MR[1] + 56, 1.0])
ring_pts = None


def ring_mean(img, T):  # mean colour of a ring around the mouth (cheek / chin skin) at the transformed place
    ang = np.linspace(0, 2 * np.pi, 48, endpoint=False)
    vals = []
    for rr in (1.15, 1.35):
        for t in ang:
            p = T @ np.array([mc[0] + rr * 56 * np.cos(t), mc[1] + rr * 50 * np.sin(t), 1.0])
            x, y = int(round(p[0])), int(round(p[1]))
            if 0 <= x < img.shape[1] and 0 <= y < img.shape[0]:
                vals.append(img[y, x])
    return np.median(np.array(vals, np.float32), 0)


ref_ring = ring_mean(ref0, np.eye(3))
ECC = (PREP / "base").exists()
REFG = cv2.cvtColor(fz[0], cv2.COLOR_BGR2GRAY).astype(np.float32)
ECCMASK = np.zeros(REFG.shape, np.uint8)
ECCMASK[MR[1] - 50:MR[1] + MR[3], MR[0] - 10:MR[0] + MR[2] + 10] = 255  # nose to chin
clips, geom, yaws = {}, {}, {}
order_names = ["listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"]
for name in order_names:
    g = G[f"g_{name}"]
    srcv = PREP / f"base/g_{name}.mp4" if (PREP / "base").exists() else PREP / f"lib/g_{name}.mp4"
    fr = frames(srcv)[:g["n"]]
    rows_ = []
    seq = list(range(g["n"])) + (list(range(g["n"] - 2, 0, -1)) if name == "listen" else [])
    gains, perrs = [], []
    for i in range(g["n"]):
        T = np.array(g["M"][i]).reshape(3, 3) @ np.linalg.inv(M0)
        if ECC:  # refine on the actual pixels: the lower face of frame i against the shapes' frame
            w = T[:2].astype(np.float32).copy()
            try:
                _, w = cv2.findTransformECC(REFG, cv2.cvtColor(fr[i], cv2.COLOR_BGR2GRAY).astype(np.float32), w,
                                            cv2.MOTION_AFFINE, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 60, 1e-5),
                                            ECCMASK, 3)
                if np.abs(w - T[:2]).max() < 0.15 * 100 and np.abs(w[:, :2] - T[:2, :2]).max() < 0.15:
                    T = np.vstack([w, [0, 0, 1]]).astype(np.float64)
            except cv2.error:
                pass
        Ri = np.array(g["R"][i]).reshape(3, 3)
        ang = float(np.degrees(np.arccos(np.clip((np.trace(R0.T @ Ri) - 1) / 2, -1, 1))))
        gain = np.clip(ring_mean(fr[i].astype(np.float32), T) / np.maximum(ref_ring, 1), 0.85, 1.15)
        gains.append(gain)
        if ECC:  # base clips come from the renderer, which clamps the head turn to 12 degrees
            ang = min(ang, 12.0)
        keep = float(np.clip(1.0 - (ang - 12) / 20, 0.45, 1.0))
        if ECC:  # the closed-mouth shape placed on this silent frame must match it; fade the overlay where it does not
            A = T[:2] @ np.array([[1, 0, MR[0]], [0, 1, MR[1]], [0, 0, 1]], np.float64)
            wpatch = cv2.warpAffine(P[med[rest]], A, (1280, 720), flags=cv2.INTER_LINEAR)
            wm = cv2.warpAffine(mmask, A, (1280, 720), flags=cv2.INTER_LINEAR)
            perr = float((np.abs(wpatch - fr[i].astype(np.float32)).mean(-1) * wm).sum() / max(wm.sum(), 1))
            keep = min(keep, float(np.clip(1.0 - (perr - 7.0) / 8.0, 0.35, 1.0)))
            perrs.append(perr)
        Td = S @ T @ Si
        rows_.append([Td[0, 0], Td[0, 1], Td[0, 2], Td[1, 0], Td[1, 1], Td[1, 2], 0, 0, 0, keep, ang])
    gs = gaussian_filter1d(np.array(gains, np.float32), 2.0, axis=0, mode="nearest")
    for i, r in enumerate(rows_):
        r[6:9] = gs[i][::-1].tolist()  # BGR -> RGB
    geom[name] = [[round(float(v), 4) for v in rows_[i][:10]] for i in seq]
    yaws[name] = round(max(r[10] for r in rows_), 1)
    if perrs:
        rep.setdefault("align_err_px", {})[name] = {"median": round(float(np.median(perrs)), 2), "max": round(float(np.max(perrs)), 2),
                                                    "frames_faded": int(sum(1 for r in rows_ if r[9] < 0.99))}
    w, h = int(round(XW * SCALE / 2) * 2), int(round(720 * SCALE / 2) * 2)
    vf = f"crop={XW}:720:{X0}:0,scale={w}:{h}:flags=lanczos"
    src = [f"[0:v]{vf}[v]"] if name != "listen" else [f"[0:v]{vf},split[a][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[a][r]concat=n=2:v=1[c];[c]trim=end_frame={len(seq)}[v]"]
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(srcv), "-filter_complex", src[0],
                    "-map", "[v]", "-frames:v", str(len(seq)), "-c:v", "libx264", "-profile:v", "main", "-preset", "slow",
                    "-crf", str(CRF), "-g", "250", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-r", str(FPS), "-an",
                    str(PACK / "clips" / f"{name}.mp4")], check=True)
    clips[name] = {"url": f"clips/{name}.mp4", "n": len(seq)}
rep["max_head_turn_deg"] = yaws


def dev_rect(r):
    return [round((r[0] - X0) * SCALE, 2), round(r[1] * SCALE, 2), round(r[2] * SCALE, 2), round(r[3] * SCALE, 2)]


cv2.imwrite(str(PACK / "mouth.jpg"), atlas, [cv2.IMWRITE_JPEG_QUALITY, 92])
cv2.imwrite(str(PACK / "mouth_mask.png"), (mmask * 255).astype(np.uint8))
cv2.imwrite(str(PACK / "brow.jpg"), batlas, [cv2.IMWRITE_JPEG_QUALITY, 92])
cv2.imwrite(str(PACK / "brow_mask.png"), (bmask * 255).astype(np.uint8))
man = {"fps": FPS, "w": int(round(XW * SCALE / 2) * 2), "h": int(round(720 * SCALE / 2) * 2), "order": order_names,
       "clips": clips, "geom": geom,
       "mouth": {"atlas": "mouth.jpg", "mask": "mouth_mask.png", "rect": dev_rect(MR), "k": K, "cols": cols, "rest": rest},
       "brow": {"atlas": "brow.jpg", "mask": "brow_mask.png", "rect": dev_rect(BR), "k": len(BROWS), "cols": 1,
                "names": [b[0] for b in BROWS]},
       "model": model}
(PACK / "manifest.json").write_text(json.dumps(man, separators=(",", ":")))
sizes = {p.name: p.stat().st_size for p in PACK.rglob("*") if p.is_file()}
rep["pack_bytes"] = sum(sizes.values())
rep["files"] = sizes
(PACK / "pack_report.json").write_text(json.dumps(rep, indent=1))
print(json.dumps({k: v for k, v in rep.items() if k != "files"}, indent=1))
