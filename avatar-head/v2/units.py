"""Example-based mouth (unit selection): each target phoneme takes the mouth trajectory of a matching phoneme
occurrence in the teacher's own Arabic S2V clips (same class; same neighbours and duration preferred; consecutive
source units preferred, so longer natural stretches are reused), time-warped to the target duration, joined with a
light smoothing. The trajectories are real tracked mouths of this teacher, so amplitude and coarticulation are
natural and stay in the head's training distribution.
"""
import numpy as np

from mouth_model import CLASSES, SIL, UNK, phone_class

FPS = 25


def units_from(z, timed, clip_id):
    """z [n,K] at 25 fps (label clock), timed [[sym,t0,t1]] -> list of units."""
    out = []
    cls = [phone_class(p[0]) for p in timed]
    for i, p in enumerate(timed):
        c = cls[i]
        if c in (SIL, UNK):
            continue
        a, b = int(round(p[1] * FPS)), max(int(round(p[2] * FPS)), int(round(p[1] * FPS)) + 1)
        if a < 0 or b > len(z):
            continue
        out.append({"c": c, "prev": cls[i - 1] if i else SIL, "next": cls[i + 1] if i + 1 < len(cls) else SIL,
                    "clip": clip_id, "i": i, "a": a, "b": b, "z": z[a:b]})
    return out


def pack(units):
    seg = np.concatenate([u["z"] for u in units]).astype(np.float32)
    off = np.cumsum([0] + [len(u["z"]) for u in units])
    tab = np.array([[u["c"], u["prev"], u["next"], u["clip"], u["i"], off[k], off[k + 1]]
                    for k, u in enumerate(units)], np.int64)
    return tab, seg


def synth(tab, seg, timed, n_frames, z_rest, fallback=None):
    """timed [[sym,t0,t1]] -> z [n_frames, K]."""
    from scipy.ndimage import gaussian_filter1d

    K = seg.shape[1]
    z = np.repeat(z_rest[None], n_frames, 0).astype(np.float32)
    cls = [phone_class(p[0]) for p in timed]
    last = None  # (clip, i) of the previous chosen source unit
    used = 0
    for j, p in enumerate(timed):
        c = cls[j]
        if c in (SIL, UNK):
            last = None
            continue
        a, b = int(round(p[1] * FPS)), max(int(round(p[2] * FPS)), int(round(p[1] * FPS)) + 1)
        a, b = max(0, a), min(n_frames, b)
        if b <= a:
            continue
        cand = np.nonzero(tab[:, 0] == c)[0]
        if len(cand) == 0:
            if fallback is not None:
                z[a:b] = fallback[a:b]
            continue
        prev = cls[j - 1] if j else SIL
        nxt = cls[j + 1] if j + 1 < len(cls) else SIL
        dur_t = b - a
        dur_s = tab[cand, 6] - tab[cand, 5]
        cost = (tab[cand, 1] != prev) * 1.0 + (tab[cand, 2] != nxt) * 1.0 + 0.5 * np.abs(np.log(dur_s / dur_t))
        if last is not None:
            cost = cost - 1.5 * ((tab[cand, 3] == last[0]) & (tab[cand, 4] == last[1] + 1))
        k = cand[int(np.argmin(cost))]
        src = seg[tab[k, 5]:tab[k, 6]]
        tq = np.linspace(0, len(src) - 1, dur_t)
        z[a:b] = np.stack([np.interp(tq, np.arange(len(src)), src[:, q]) for q in range(K)], 1)
        last = (tab[k, 3], tab[k, 4])
        used += 1
    return gaussian_filter1d(z, 1.0, axis=0)
