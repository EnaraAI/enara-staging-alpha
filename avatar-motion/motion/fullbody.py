"""Full-body motion database for motion v2 (all motion from real data).

Sources, all as SMPL-X local rotations at 30 fps plus a root track:
  * BEAT2 (all four languages, every clip): talking and pausing while standing, with real legs, weight shifts and
    hands; prosody features per frame; BEAT2's semantic gesture labels (deictic low/mid/high, beat, iconic, ...).
  * Reference clips (Wan 2.2 -> GVHMR, world-grounded): pointing at a board, steps, turning, listening, thinking.
Stored per frame: 51 joint rotations (body 1-21 + both hands 25-54) as float16 axis-angle, the root rotation and the
root translation divided by the source's pelvis height (so it scales to any skeleton).
"""
import numpy as np

from . import rot as R
from .body import J

BODY = list(range(1, 22))
HANDS = list(range(25, 55))
JOINTS = BODY + HANDS  # 51
JPOS = {j: i for i, j in enumerate(JOINTS)}
SEM = {"02_deictic_l": 1, "03_deictic_m": 2, "04_deictic_h": 3, "01_beat_align": 4, "05_iconic_l": 5,
       "06_iconic_m": 5, "07_iconic_h": 5, "08_metaphoric_l": 6, "09_metaphoric_m": 6, "10_metaphoric_h": 6}


def heading(q_root):
    """Yaw (rad) of the body's forward (+z) vector."""
    f = R.qrot(q_root, np.array([0.0, 0.0, 1.0]))
    return np.arctan2(f[..., 0], f[..., 2])


def pelvis_height(body):
    return float(body.J[0, 1] - body.floor)


def read_sem(path, T, fps=30):
    lab = np.zeros(T, np.int8)
    try:
        for ln in open(path, encoding="utf-8", errors="replace"):
            p = ln.rstrip("\n").split("\t")
            if len(p) >= 3 and p[0].strip() in SEM:
                a, b = int(float(p[1]) * fps), int(float(p[2]) * fps)
                lab[max(0, a):min(T, b)] = SEM[p[0].strip()]
    except Exception:
        pass
    return lab


def beat2_clip(npz_path, wav_path, tg_path, sem_path, body):
    """One BEAT2 clip -> packed arrays. body: a motion.body.Body (its shapedirs are used for this speaker's betas)."""
    import soundfile as sf

    from .audio import prosody, speech_mask_from_words
    from .gesture import read_textgrid_words

    z = np.load(npz_path, allow_pickle=True)
    poses = z["poses"].astype(np.float64).reshape(-1, 55, 3)
    trans = z["trans"].astype(np.float64)
    nb = min(len(z["betas"]), body.shapedirs.shape[2])
    body.set_betas(np.asarray(z["betas"], np.float64)[:nb])
    h = pelvis_height(body)
    y, sr = sf.read(str(wav_path), dtype="float32", always_2d=False)
    if y.ndim > 1:
        y = y.mean(1)
    T = min(len(poses), int(len(y) / sr * 30))
    feats, voiced = prosody(y, sr, T)
    words = read_textgrid_words(tg_path) if tg_path else []
    speak = speech_mask_from_words(words, T) if words else voiced
    root_q = R.from_rotvec(poses[:T, 0])
    # BEAT2 is y-up; trans is the smplx transl, so the world pelvis is trans + J_pelvis(betas); normalise by the
    # pelvis height so it scales to any skeleton
    pel = trans[:T] + body.J[0]
    return {"rv": poses[:T, JOINTS].astype(np.float16), "root": R.to_rotvec(root_q).astype(np.float32),
            "trans": (pel / h).astype(np.float32), "feats": feats[:T].astype(np.float16), "speak": speak[:T],
            "sem": read_sem(sem_path, T), "h": h}


def gvhmr_clip(P, body):
    """GVHMR global params at 30 fps (dict with global_orient, body_pose, transl, betas) -> packed arrays (no hands)."""
    T = len(P["transl"])
    rv = np.zeros((T, 51, 3), np.float32)
    rv[:, :21] = P["body_pose"].reshape(T, 21, 3)
    body.set_betas(np.asarray(P["betas"]).ravel()[:10])
    h = pelvis_height(body)
    root = R.from_rotvec(P["global_orient"].astype(np.float64))
    tr = P["transl"].astype(np.float64) + body.J[0]  # world pelvis
    up = R.qrot(root, np.array([0, 1.0, 0])).mean(0)
    return {"rv": rv.astype(np.float16), "root": R.to_rotvec(root).astype(np.float32),
            "trans": (tr / h).astype(np.float32), "h": h, "up": up}


class FullDB:
    """BEAT2 full-body frames + the reference clips, loaded for synthesis."""

    def __init__(self, beat_paths, clips_path=None, mirror=True, log=print):
        rv, root, trans, feats, speak, sem, clip, names = [], [], [], [], [], [], [], []
        off = 0
        for p in beat_paths:
            z = np.load(p, allow_pickle=True)
            n = len(z["rv"])
            rv.append(z["rv"])
            root.append(z["root"])
            trans.append(z["trans"])
            feats.append(z["feats"])
            speak.append(z["speak"])
            sem.append(z["sem"])
            clip.append(z["clip"] + off)
            names += list(z["names"])
            off += len(z["names"])
        self.rv = np.concatenate(rv)
        self.root = np.concatenate(root)
        self.trans = np.concatenate(trans)
        self.feats = np.concatenate(feats).astype(np.float32)
        self.speak = np.concatenate(speak)
        self.sem = np.concatenate(sem)
        self.clip = np.concatenate(clip)
        self.names = names
        self.n_beat = len(self.rv)
        log(f"BEAT2 full body: {len(names)} clips, {self.n_beat} frames ({self.n_beat / 30 / 3600:.1f} h)")
        self.refs = {}
        if clips_path is not None:
            z = np.load(clips_path, allow_pickle=True)
            for k in z.files:
                nm, field = k.split("/")
                self.refs.setdefault(nm, {})[field] = z[k]
            log(f"reference clips: {sorted(self.refs)}")
