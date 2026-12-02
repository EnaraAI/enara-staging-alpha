"""Hand poses from GigaHands (MANO, 15 finger joints = SMPL-X hand joints, same order).

pick_hand_poses() builds the small library used by compose():
  pen      right-hand pen grip (medoid over many writing segments)
  relaxed  left/right relaxed hand (slow frames with medium finger flexion)
  fist     curled fingers (used for the non-index fingers when pointing)
  point    index straight, other fingers and thumb from the fist
  open     a flattened relaxed hand (presenting / hand-over)
All in the flat_hand_mean=True convention (absolute finger rotations), axis-angle (45,).
"""
import json
import re
from pathlib import Path

import numpy as np

WRITE_RE = re.compile(r"\b(write|writes|writing|sign|signs|draw|draws|drawing)\b", re.I)
PEN_RE = re.compile(r"\b(pen|pencil|marker)\b", re.I)
SKIP_RE = re.compile(r"eyeliner|cap the|uncap|take out|fetch|put (it|the pen) (back|away)", re.I)


def load_params(path):
    d = json.loads(Path(path).read_text())
    out = {}
    for side in ("left", "right"):
        if side in d and d[side].get("poses"):
            out[side] = np.asarray(d[side]["poses"], np.float64)[:, 3:48]
    return out


def medoid(X):
    X = np.asarray(X)
    if len(X) > 3000:
        X = X[np.random.default_rng(0).choice(len(X), 3000, replace=False)]
    d = ((X[:, None] - X[None]) ** 2).sum(-1)
    return X[np.argmin(d.sum(1))]


def flexion(p):
    """Mean finger flexion proxy (rad): rotation magnitude of the 12 non-thumb finger joints."""
    r = p.reshape(-1, 15, 3)[:, :12]
    return np.linalg.norm(r, axis=-1).mean(-1)


def pick_hand_poses(root, hands_mean_r, hands_mean_l, limit=0, log=print):
    root = Path(root)
    ann = [json.loads(l) for l in (root / "annotations_v2.jsonl").read_text().splitlines()]
    segs = [a for a in ann if PEN_RE.search(a.get("description", "") + " " + a.get("clarify_annotation", ""))
            and WRITE_RE.search(a.get("description", "")) and not SKIP_RE.search(a.get("description", ""))]
    log(f"writing segments: {len(segs)}")
    if limit:
        segs = segs[:limit]
    base = root / "hand_poses_extracted"
    cache = {}
    pen_meds, raw_means = [], []
    for a in segs:
        f = base / a["scene"] / a["scene"] / "params" / f"{a['sequence']}.json"
        if not f.exists():
            continue
        if f not in cache:
            cache[f] = load_params(f)
        p = cache[f].get("right")
        if p is None or len(p) < 20:
            continue
        s, e = a["start_frame_id"], a["end_frame_id"]
        e = len(p) if e is None or e < 0 else min(e, len(p))
        seg = p[s:e]
        if len(seg) < 20:
            continue
        mid = seg[int(len(seg) * 0.2):int(len(seg) * 0.8)]
        pen_meds.append(medoid(mid))
        raw_means.append(p.mean(0))
    log(f"pen segments used: {len(pen_meds)}")
    raw = np.mean(raw_means, 0) if raw_means else np.zeros(45)
    corr = float(np.corrcoef(raw, hands_mean_r)[0, 1]) if raw_means else 0.0
    # MANO params relative to the mean hand (flat_hand_mean=False) look like small values around 0;
    # absolute ones correlate with the mean hand
    relative = bool(np.abs(raw).mean() < 0.5 * np.abs(hands_mean_r).mean() or corr < 0.3)
    log(f"hand convention: |raw mean| {np.abs(raw).mean():.3f}, |hands_mean| {np.abs(hands_mean_r).mean():.3f}, "
        f"corr {corr:.2f} -> {'relative (adding hands_mean)' if relative else 'absolute'}")
    add_r = hands_mean_r if relative else 0
    add_l = hands_mean_l if relative else 0
    pen = medoid(np.stack(pen_meds)) + add_r
    # relaxed / fist from a sample of all frames of a few sessions
    frames_r, frames_l = [], []
    sess = sorted(base.glob("*"))[:: max(1, len(list(base.glob("*"))) // 40)]
    for sdir in sess[:40]:
        files = sorted((sdir / sdir.name / "params").glob("*.json"))[:6]
        for f in files:
            d = load_params(f)
            for side, acc in (("right", frames_r), ("left", frames_l)):
                if side in d and len(d[side]) > 10:
                    x = d[side]
                    v = np.r_[0, np.linalg.norm(np.diff(x, axis=0), axis=1)]
                    acc.append(np.c_[x[::5], v[::5]])
    out = {"pen": pen, "relative_source": relative, "n_pen_segments": len(pen_meds)}
    for side, acc, add in (("r", frames_r, add_r), ("l", frames_l, add_l)):
        A = np.concatenate(acc)
        X, v = A[:, :45] + add, A[:, 45]
        fl = flexion(X)
        slow = v < np.percentile(v, 30)
        lo, hi = np.percentile(fl[slow], [35, 55])
        relaxed = medoid(X[slow & (fl >= lo) & (fl <= hi)])
        fist = medoid(X[slow & (fl >= np.percentile(fl[slow], 95))])
        point = fist.copy().reshape(15, 3)
        point[0:3] = relaxed.reshape(15, 3)[0:3] * 0.15  # index nearly straight
        opn = relaxed * 0.45
        out[f"{side}_relaxed"], out[f"{side}_fist"], out[f"{side}_point"], out[f"{side}_open"] = \
            relaxed, fist, point.reshape(45), opn
        log(f"{side}: frames {len(X)}, flexion relaxed {flexion(relaxed[None])[0]:.2f}, fist {flexion(fist[None])[0]:.2f}")
    out["r_pen"] = pen
    return out
