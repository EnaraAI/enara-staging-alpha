"""Language-independent prosody features at 30 fps (energy, pitch, onsets, voicing).

No words and no English model: the same features come out of BEAT2's English/Chinese/Japanese/Spanish speech
and the teacher's Arabic, so gesture retrieval works across languages. Every feature is normalised per
utterance (loudness and voice pitch do not matter, only their movement).
"""
import numpy as np

FPS = 30
NF = 6  # energy_z, d_energy, f0_st, d_f0, onset_z, voiced
NAMES = ["energy", "d_energy", "f0", "d_f0", "onset", "voiced"]


def _interp_to_fps(x, hop_s, n_frames, fps=FPS):
    t_src = (np.arange(len(x)) + 0.5) * hop_s
    t_dst = (np.arange(n_frames) + 0.5) / fps
    return np.interp(t_dst, t_src, x)


def _smooth(x, k):
    if k <= 1:
        return x
    w = np.hanning(k + 2)[1:-1]
    w /= w.sum()
    return np.convolve(np.pad(x, (k // 2, k - 1 - k // 2), mode="edge"), w, mode="valid")


def prosody(y, sr, n_frames=None, fps=FPS):
    """y: mono float waveform. Returns (n_frames, 6) float32 features and the (n_frames,) voiced mask."""
    import librosa

    y = np.asarray(y, dtype=np.float32)
    if sr != 16000:
        y = librosa.resample(y, orig_sr=sr, target_sr=16000)
        sr = 16000
    if n_frames is None:
        n_frames = int(np.ceil(len(y) / sr * fps))
    hop = 160
    hop_s = hop / sr
    rms = librosa.feature.rms(y=y, frame_length=800, hop_length=hop, center=True)[0]
    db = 20 * np.log10(rms + 1e-5)
    floor = np.percentile(db, 10)
    peak = np.percentile(db, 98)
    f0 = librosa.yin(y, fmin=70, fmax=420, sr=sr, frame_length=1024, hop_length=hop, center=True)
    onset = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    m = min(len(db), len(f0), len(onset))
    db, f0, onset = db[:m], f0[:m], onset[:m]
    # voiced: well above the noise floor and a stable pitch (yin is noisy on silence)
    thr = max(floor + 0.35 * (peak - floor), peak - 35)
    st = 12 * np.log2(f0 / 100.0)
    jump = np.abs(np.diff(st, prepend=st[0]))
    voiced = (db > thr) & (jump < 3.0)
    voiced = np.convolve(voiced.astype(float), np.ones(5) / 5, mode="same") > 0.5
    if voiced.sum() > 10:
        med = np.median(st[voiced])
        stz = (st - med) / 3.0
        stz = np.where(voiced, stz, np.nan)
        idx = np.arange(m)
        good = ~np.isnan(stz)
        stz = np.interp(idx, idx[good], stz[good])
        e_mu, e_sd = db[voiced].mean(), db[voiced].std() + 1e-3
    else:
        stz = np.zeros(m)
        e_mu, e_sd = db.mean(), db.std() + 1e-3
    ez = np.clip((db - e_mu) / e_sd, -4, 3)
    on = np.log1p(onset)
    oz = (on - on.mean()) / (on.std() + 1e-6)
    feats = []
    for x in (ez, stz, oz, voiced.astype(float)):
        feats.append(_interp_to_fps(x, hop_s, n_frames, fps))
    ez, stz, oz, vc = feats
    ez, stz, oz, vc = _smooth(ez, 3), _smooth(np.clip(stz, -3, 3), 5), _smooth(np.clip(oz, -3, 4), 3), _smooth(vc, 3)
    dez = np.gradient(_smooth(ez, 5)) * 4
    dst = np.gradient(stz) * 6 * (vc > 0.5)
    F = np.stack([ez, np.clip(dez, -3, 3), stz, np.clip(dst, -3, 3), oz, vc], -1).astype(np.float32)
    return F, vc > 0.5


def speech_mask_from_words(words, n_frames, fps=FPS, pad=0.12):
    """words: list of (t0, t1) in seconds -> (n_frames,) bool."""
    m = np.zeros(n_frames, bool)
    for t0, t1 in words:
        a, b = int(max(0, (t0 - pad) * fps)), int(min(n_frames, np.ceil((t1 + pad) * fps)))
        m[a:b] = True
    return m


WIN, STEP = 40, 4  # retrieval window: 40 frames (1.33 s), feature sampled every 4 frames
FEAT_W = np.array([1.6, 0.8, 1.0, 0.6, 1.0, 1.4], np.float32)


def window_desc(F, starts, win=WIN, step=STEP):
    """F (T,6) -> descriptors (len(starts), win//step*6) for windows starting at `starts`."""
    idx = np.asarray(starts)[:, None] + np.arange(0, win, step)[None]
    idx = np.clip(idx, 0, len(F) - 1)
    return (F[idx] * FEAT_W).reshape(len(starts), -1)
