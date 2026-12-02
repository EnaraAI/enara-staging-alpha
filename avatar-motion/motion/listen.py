"""Listening behaviour from Seamless Interaction: nods, small head motion and gaze while the other person talks.

build_person() cuts listening windows (this person silent, the partner talking) from one Seamless recording:
spine3/neck/head local rotations (SMPL-H body joints = SMPL-X body joints) as deltas from the window mean, plus
the gaze encoding, nod times and backchannel timing (nods after the partner's pauses). The `listendb` stage keeps
the best windows (several clear nods, smooth) in one npz.

Listener.synthesize() chains windows with cross-fades for any duration; with the student's voice activity it also
adds single nods shortly after the student's pauses, at the delay measured on Seamless.
"""
import json

import numpy as np

from . import rot as R

FPS = 30
WINL, WHOP = 180, 90
SJ = [8, 11, 14]  # body_pose indices of spine3, neck, head (joints 9, 12, 15)


def read_vad(path):
    segs = []
    try:
        for ln in open(path):
            ln = ln.strip()
            if ln:
                d = json.loads(ln)
                segs.append((float(d["start"]), float(d["end"])))
    except Exception:
        pass
    return segs


def mask_from_segs(segs, T, pad=0.0):
    m = np.zeros(T, bool)
    for a, b in segs:
        m[max(0, int((a - pad) * FPS)):min(T, int(np.ceil((b + pad) * FPS)))] = True
    return m


def pitch_series(qn, qh):
    """Head pitch (deg, + = down) of neck*head relative to the chest, from local quats (T,4)."""
    q = R.qmul(qn, qh)
    f = R.qrot(q, np.array([0, 0, 1.0]))
    return np.degrees(np.arcsin(np.clip(-f[:, 1], -1, 1)))


def find_nods(pitch, min_amp=2.0):
    """Nods: a down-then-up excursion of the head pitch (deg) of at least min_amp within 0.2-1.2 s."""
    from scipy.signal import find_peaks

    p = pitch - np.convolve(pitch, np.ones(45) / 45, mode="same")
    pk, _ = find_peaks(p, prominence=min_amp, width=(3, 30), distance=8)
    return pk


def build_person(base, fid, partner_fid):
    bp = np.load(base / "smplh/body_pose" / f"{fid}.npy").astype(np.float64)  # (T,21,3)
    valid = np.load(base / "smplh/is_valid" / f"{fid}.npy").astype(bool)
    T = len(bp)
    gaze = np.load(base / "movement_v4/gaze_encodings" / f"{fid}.npy") if (base / "movement_v4/gaze_encodings" / f"{fid}.npy").exists() else np.zeros((T, 2))
    me = mask_from_segs(read_vad(base / "metadata/vad" / f"{fid}.jsonl"), T, pad=0.5)
    pvad = read_vad(base / "metadata/vad" / f"{partner_fid}.jsonl")
    other = mask_from_segs(pvad, T)
    q = R.from_rotvec(bp[:, SJ])  # (T,3,4)
    q = q.copy()
    for j in range(3):  # temporal sign continuity
        for t in range(1, T):
            if (q[t, j] * q[t - 1, j]).sum() < 0:
                q[t, j] *= -1
    pitch = pitch_series(q[:, 1], q[:, 2])
    nods = find_nods(pitch)
    nodmask = np.zeros(T, bool)
    nodmask[nods] = True
    # backchannel timing: nods after partner pause onsets (end of a partner segment while I am silent)
    delays = []
    for a, b in pvad:
        t0 = int(b * FPS)
        if t0 < T and not me[min(T - 1, t0)]:
            after = nods[(nods >= t0) & (nods < t0 + 2 * FPS)]
            if len(after):
                delays.append((after[0] - t0) / FPS)
    wins = []
    for s in range(0, T - WINL, WHOP):
        sl = slice(s, s + WINL)
        if me[sl].any() or not valid[sl].all() or other[sl].mean() < 0.5:
            continue
        qq = q[sl]
        mean = R.qnorm(R.align(qq, qq[:1]).mean(0))
        d = R.qmul(R.qinv(mean)[None], qq)  # (WINL,3,4) deltas
        ang = np.degrees(np.linalg.norm(R.to_rotvec(d), axis=-1))
        if ang.max() > 25:  # tracking glitches / big posture changes
            continue
        p = pitch[sl]
        jerk = np.abs(np.diff(p, 3)).mean()
        n_nod = int(nodmask[sl].sum())
        g = gaze[sl]
        wins.append({"q": d.astype(np.float32), "n_nod": n_nod, "pitch_std": float(p.std()), "jerk": float(jerk),
                     "gaze": g.astype(np.float32), "nods": (np.nonzero(nodmask[sl])[0]).tolist()})
    listen_frames = int(((~me) & other & valid).sum())
    return {"wins": wins, "delays": delays, "listen_s": listen_frames / FPS, "n_nods_listening": int((nodmask & ~me & other).sum())}


class Listener:
    def __init__(self, path):
        z = np.load(path, allow_pickle=True)
        self.q = z["q"].astype(np.float64)  # (N,WINL,3,4) spine3, neck, head deltas
        self.gaze = z["gaze"].astype(np.float64)  # (N,WINL,2) z-scored
        self.nods = [np.asarray(x) for x in z["nods"]]
        self.snips = z["snips"].astype(np.float64)  # (M,24,3,4) single nods
        self.delay = float(z["delay_median"])

    def synthesize(self, T, seed=0, gain=1.0, student_voice=None, min_nods=1):
        """(T,3,4) delta rotations for spine3/neck/head, (T,2) gaze offsets (deg)."""
        rng = np.random.default_rng(seed)
        out = np.tile(R.IDENT, (T, 3, 1))
        gz = np.zeros((T, 2))
        ov = 30
        t, prev = 0, None
        order = rng.permutation(len(self.q))
        good = [i for i in order if len(self.nods[i]) >= min_nods] or list(order)
        k = 0
        while t < T:
            i = good[k % len(good)]
            k += 1
            seg = self.q[i]
            g = self.gaze[i]
            n = min(WINL, T - t)
            if prev is None:
                out[t:t + n] = seg[:n]
                gz[t:t + n] = g[:n]
            else:
                m = min(ov, n)
                w = (0.5 - 0.5 * np.cos(np.linspace(0, np.pi, m + 2)[1:-1]))[:, None]
                out[t:t + m] = R.slerp(out[t:t + m], seg[:m], w)
                gz[t:t + m] = gz[t:t + m] * (1 - w) + g[:m] * w
                out[t + m:t + n] = seg[m:n]
                gz[t + m:t + n] = g[m:n]
            prev = i
            t += WINL - ov
        if student_voice is not None and len(self.snips):
            # one nod shortly after each of the student's pauses (Seamless median delay)
            sv = np.asarray(student_voice, bool)
            ends = np.nonzero(sv[:-1] & ~sv[1:])[0]
            for e in ends:
                s = e + int(self.delay * FPS)
                if s + 24 >= T:
                    continue
                sn = self.snips[rng.integers(len(self.snips))]
                out[s:s + 24] = R.qmul(out[s:s + 24], sn)
        if gain != 1.0:
            out = R.scale(out, gain)
        gz = np.clip(gz, -2.5, 2.5) * 3.0  # degrees
        return out, gz
