"""Co-speech gestures by motion matching over BEAT2 (SMPL-X), driven by language-independent prosody.

Database (built once by the `gesturedb` stage, packed in one npz):
  rv     (N, 43, 3) float16  upper-body local rotations (axis-angle, flat_hand_mean=True convention):
                             spine1, spine2, spine3, neck, collars, head, shoulders, elbows, wrists + 30 finger joints
  feats  (N, 6)     float16  prosody features (audio.prosody) of the same frame
  speak  (N,)       bool     the speaker is talking (TextGrid words, else voicing)
  clip   (N,)       int32    clip index; clip_names, clip_lang
  cmean  (C, 6, 4)  float32  per-clip mean rotation of the torso/head joints (motion there is used as a delta)
Mirrored copies are made at load time (left/right swapped), so either arm can lead a gesture.

Retrieval: the utterance's prosody is cut into 40-frame windows every 20 frames; each window gets the top-K
database windows by feature distance, and a Viterbi pass picks one per step that also joins smoothly with its
neighbour (pose distance over the 20-frame overlap) and avoids repeating the same source. Overlaps are
cross-faded with quaternion slerp.
"""
import numpy as np

from . import rot as R
from .audio import WIN, window_desc
from .body import J, MIRROR

UB = [J[n] for n in ("spine1", "spine2", "spine3", "neck", "l_collar", "r_collar", "head", "l_shoulder",
                     "r_shoulder", "l_elbow", "r_elbow", "l_wrist", "r_wrist")] + list(range(25, 55))
UB_POS = {j: i for i, j in enumerate(UB)}
DELTA = [J[n] for n in ("spine1", "spine2", "spine3", "neck", "head")] + [J["pelvis"]]  # used as deltas
ARMS = [J[n] for n in ("l_collar", "r_collar", "l_shoulder", "r_shoulder", "l_elbow", "r_elbow", "l_wrist", "r_wrist")]
L_ARM = [J[n] for n in ("l_shoulder", "l_elbow", "l_wrist")]
R_ARM = [J[n] for n in ("r_shoulder", "r_elbow", "r_wrist")]
HOP = 20


def read_textgrid_words(path):
    """(t0, t1) of non-empty word intervals of the first tier."""
    out = []
    try:
        lines = open(path, encoding="utf-8", errors="replace").read().splitlines()
    except Exception:
        return out
    t0 = t1 = None
    for ln in lines:
        s = ln.strip()
        if s.startswith("xmin ="):
            t0 = float(s.split("=")[1])
        elif s.startswith("xmax ="):
            t1 = float(s.split("=")[1])
        elif s.startswith("text =") and t0 is not None:
            txt = s.split("=", 1)[1].strip().strip('"').strip()
            if txt:
                out.append((t0, t1))
    return out


def build_clip(npz_path, wav_path, tg_path, hands_mean_l, hands_mean_r, hand_relative=False):
    """One BEAT2 clip -> dict with rv (T,55,3) float32 (flat-hand convention), feats, speak.
    BEAT2 hand poses are already absolute (their mean correlates 0.92 with SMPL-X hands_mean), so nothing is added."""
    import soundfile as sf

    from .audio import prosody, speech_mask_from_words

    z = np.load(npz_path, allow_pickle=True)
    poses = z["poses"].astype(np.float64).reshape(-1, 55, 3)
    if hand_relative:
        poses[:, 25:40] += hands_mean_l.reshape(15, 3)
        poses[:, 40:55] += hands_mean_r.reshape(15, 3)
    y, sr = sf.read(str(wav_path), dtype="float32", always_2d=False)
    if y.ndim > 1:
        y = y.mean(1)
    T = min(len(poses), int(len(y) / sr * 30))
    feats, voiced = prosody(y, sr, T)
    words = read_textgrid_words(tg_path) if tg_path else []
    speak = speech_mask_from_words(words, T) if words else voiced
    return {"rv": poses[:T], "feats": feats[:T], "speak": speak[:T], "trans": z["trans"][:T]}


class GestureDB:
    def __init__(self, path, mirror=True):
        z = np.load(path, allow_pickle=True)
        rv = z["rv"].astype(np.float32)
        N = len(rv)
        full = np.zeros((N, 55, 3), np.float32)
        full[:, UB] = rv
        self.q = R.from_rotvec(full[:, UB]).astype(np.float32)  # (N,43,4)
        self.feats = z["feats"].astype(np.float32)
        self.speak = z["speak"].astype(bool)
        self.clip = z["clip"].astype(np.int64)
        cm = np.zeros((int(self.clip.max()) + 1, 55, 4), np.float32)
        cm[..., 0] = 1
        cm[:, DELTA[:5]] = z["cmean"][:, :5]
        self.cmean = cm
        self.names = list(z["clip_names"])
        if mirror:
            mfull = full.copy()
            mfull = mfull[:, MIRROR]
            mfull[..., 1:] *= -1
            self.q = np.concatenate([self.q, R.from_rotvec(mfull[:, UB]).astype(np.float32)])
            mcm = cm[:, MIRROR].copy()
            mcm[..., 2:] *= -1
            self.cmean = np.concatenate([cm, mcm])
            self.feats = np.concatenate([self.feats, self.feats])
            self.speak = np.concatenate([self.speak, self.speak])
            self.clip = np.concatenate([self.clip, self.clip + len(cm)])
        self.nclips = len(self.cmean)
        # candidate windows: inside one clip, mostly speech
        n = len(self.clip)
        st = np.arange(0, n - WIN, 4)
        same = self.clip[st] == self.clip[st + WIN - 1]
        cs = np.concatenate([[0], np.cumsum(self.speak)])
        sp = (cs[st + WIN] - cs[st]) / WIN
        self.starts = st[same & (sp > 0.6)]
        self.desc = window_desc(self.feats, self.starts).astype(np.float32)
        # arm activity of each window (wrist/elbow angular speed), per side
        aq = self.q[:, [UB_POS[j] for j in L_ARM + R_ARM]]
        sp_ = np.zeros((len(aq), 2), np.float32)
        d = np.abs((aq[1:] * aq[:-1]).sum(-1)).clip(0, 1)
        ang = 2 * np.arccos(d)  # (n-1, 6)
        sp_[1:, 0] = ang[:, :3].sum(-1)
        sp_[1:, 1] = ang[:, 3:].sum(-1)
        ca = np.concatenate([np.zeros((1, 2)), np.cumsum(sp_, 0)])
        self.act = ((ca[self.starts + WIN] - ca[self.starts]) / WIN).astype(np.float32)  # (W,2): left, right

    def local(self, i):
        """Frames i (array) -> (len, 55, 4) local quats with torso/head as deltas from the clip mean."""
        out = np.zeros((len(i), 55, 4), np.float32)
        out[..., 0] = 1
        out[:, UB] = self.q[i]
        cm = self.cmean[self.clip[i]]
        for j in DELTA[:5]:
            out[:, j] = R.qmul(R.qinv(cm[:, j]), out[:, j])
        return out

    def retrieve(self, F, k=40, prefer_left=None, seed=0, w_join=2.5, w_rep=3.0):
        """F (T,6) prosody of the utterance -> (T,55,4) gesture frames (local quats; torso/head as deltas).
        prefer_left (T,) in [0,1]: how much the left arm should lead (the right arm is busy with the board)."""
        T = len(F)
        rng = np.random.default_rng(seed)
        steps = list(range(0, max(1, T - WIN + HOP), HOP))
        D = window_desc(F, np.array(steps))
        cands, costs = [], []
        for s, d in zip(steps, D):
            dist = ((self.desc - d) ** 2).mean(-1)
            if prefer_left is not None:
                pl = float(np.mean(prefer_left[s:s + WIN])) if s < T else 0.0
                lead = self.act[:, 0] / (self.act.sum(-1) + 1e-6)
                dist = dist + pl * 0.8 * np.clip(0.6 - lead, 0, None)
            dist = dist + rng.random(len(dist)) * 0.02  # tie-breaking variety
            top = np.argpartition(dist, k)[:k]
            cands.append(top)
            costs.append(dist[top])
        key = [UB_POS[j] for j in ARMS] + [UB_POS[J["spine3"]], UB_POS[J["neck"]], UB_POS[J["head"]]]
        ov = WIN - HOP

        def tail(c):
            return self.q[self.starts[c][:, None] + np.arange(HOP, WIN)[None]][:, :, key]

        def head(c):
            return self.q[self.starts[c][:, None] + np.arange(0, ov)[None]][:, :, key]

        n = len(steps)
        acc = costs[0].copy()
        back = []
        for t in range(1, n):
            a, b = tail(cands[t - 1]), head(cands[t])  # (k,ov,J,4)
            dots = np.abs(np.einsum("iojq,kojq->ikoj", a, b)).clip(0, 1)
            join = (2 * np.arccos(dots)).mean((2, 3))  # (k,k) mean angle over the overlap
            ca = self.clip[self.starts[cands[t - 1]]][:, None]
            cb = self.clip[self.starts[cands[t]]][None]
            near = (ca == cb) & (np.abs(self.starts[cands[t - 1]][:, None] + HOP - self.starts[cands[t]][None]) < 200)
            natural = (ca == cb) & (self.starts[cands[t - 1]][:, None] + HOP == self.starts[cands[t]][None])
            tot = acc[:, None] + w_join * join + w_rep * (near & ~natural) + costs[t][None]
            back.append(np.argmin(tot, 0))
            acc = tot.min(0)
        path = [int(np.argmin(acc))]
        for bk in reversed(back):
            path.append(int(bk[path[-1]]))
        path = path[::-1]
        chosen = [int(self.starts[cands[t][p]]) for t, p in enumerate(path)]
        # overlap-add with raised-cosine cross-fades
        out = np.zeros((T, 55, 4), np.float32)
        out[..., 0] = 1
        filled = np.zeros(T, bool)
        for t, (s, c) in enumerate(zip(steps, chosen)):
            fr = self.local(c + np.arange(WIN))
            a, b = s, min(T, s + WIN)
            seg = fr[:b - a]
            if t == 0:
                out[a:b] = seg
            else:
                m = min(ov, b - a)
                w = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, m + 2)[1:-1])
                out[a:a + m] = R.slerp(out[a:a + m], seg[:m], w[:, None])
                out[a + m:b] = seg[m:]
            filled[a:b] = True
        if not filled.all():
            last = np.nonzero(filled)[0].max() if filled.any() else 0
            out[~filled] = out[last]
        self.last_choice = [(self.names[self.clip[c] % len(self.names)], int(c)) for c in chosen]
        return out
