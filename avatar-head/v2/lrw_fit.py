"""Step 2a: per-frame FLAME (expression + jaw) for LRW-AR clips, plus phoneme timing of the labelled word.

Per shard (one CPU container):
  1. MediaPipe FaceMesh (CPU) on the 256 px face crops -> the 105 landmarks that have a FLAME embedding
     (SMIRK's mediapipe_landmark_embedding.npz; all 40 lip landmarks are among them).
  2. A batched landmark fit of FLAME 2023 (our flame_lite): per clip shape (100), per frame expression (100),
     jaw (3), head rotation and a weak-perspective camera; temporal smoothness; lips weighted x2.
  3. Forced alignment of the diacritised word (words.py, our g2p, final case vowel dropped) inside the clip audio
     with torchaudio's MMS_FA (wav2vec2 CTC, romanised tokens, '*' wildcard for the context words around it).
Writes one npz per shard to /work/lrw/fit/ (never per-frame files).
"""
import io
import json
import os
import sys
import tarfile
import tempfile
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
sys.path.insert(0, str(Path(__file__).parent.parent))  # visemes/ (our g2p)

FPS = 25
SR = 16000
CROP = 256.0

# our phoneme base symbol -> MMS_FA romanised tokens (a-z and the apostrophe)
ROMAN = {"b": "b", "t": "t", "θ": "th", "dʒ": "j", "ħ": "h", "x": "kh", "d": "d", "ð": "dh", "r": "r", "z": "z",
         "s": "s", "ʃ": "sh", "sˤ": "s", "dˤ": "d", "tˤ": "t", "ðˤ": "z", "ʕ": "'", "ɣ": "gh", "f": "f", "q": "q",
         "k": "k", "l": "l", "m": "m", "n": "n", "h": "h", "w": "w", "j": "y", "ʔ": "'", "a": "a", "i": "i", "u": "u"}


def word_phonemes(word_diac):
    """Phonemes of one diacritised word as said inside a sentence (after a vowel-final word, so hamzat al-wasl is
    silent), final case vowel / tanwin dropped (it varies with the unknown context; the wildcard takes it)."""
    from visemes.g2p import transcribe

    phs = [p for p in transcribe("فِي " + word_diac) if p.word == 1 and p.kind != "P"]
    if phs and phs[-1].src == "tanwin":
        phs = phs[:-2]
    elif phs and phs[-1].kind == "V" and not phs[-1].long:
        phs = phs[:-1]
    if phs and phs[-1].src == "ة":  # t + case vowel inside a sentence, h in pause: unknown, left to the wildcard
        phs = phs[:-1]
    return phs


def roman_tokens(phs):
    toks, owner = [], []
    for k, p in enumerate(phs):
        r = ROMAN.get(p.base, ROMAN.get(p.sym, ""))
        if p.kind == "V" and p.long:
            r = r * 2
        if p.kind == "C" and p.gem:
            r = r * 2 if len(r) == 1 else r
        for ch in r:
            toks.append(ch)
            owner.append(k)
    return toks, owner


class Aligner:
    def __init__(self):
        import torch
        import torchaudio

        b = torchaudio.pipelines.MMS_FA
        self.model = b.get_model(with_star=True).eval()
        self.dict = b.get_dict(star="*")
        self.torch, self.F = torch, torchaudio.functional

    def align(self, wav, phs):
        """wav float32 16 kHz; -> list of (t0, t1) seconds per phoneme, or None."""
        torch = self.torch
        toks, owner = roman_tokens(phs)
        if not toks or any(c not in self.dict for c in toks):
            return None, {"err": "tokens"}
        ids = [self.dict["*"]] + [self.dict[c] for c in toks] + [self.dict["*"]]
        with torch.inference_mode():
            em, _ = self.model(torch.from_numpy(wav)[None])
        em = torch.log_softmax(em, -1)
        if em.shape[1] < len(ids) * 2:
            return None, {"err": "short"}
        try:
            ali, sc = self.F.forced_align(em, torch.tensor([ids], dtype=torch.int32), blank=0)
        except Exception as e:  # noqa: BLE001
            return None, {"err": f"fa {type(e).__name__}"}
        spans = self.F.merge_tokens(ali[0], sc[0].exp())
        if len(spans) != len(ids):
            return None, {"err": f"spans {len(spans)} != {len(ids)}"}
        sp = spans[1:-1]
        hop = wav.shape[0] / em.shape[1] / SR  # seconds per emission frame (20 ms)
        out = []
        for k in range(len(phs)):
            mine = [s for s, o in zip(sp, owner) if o == k]
            if not mine:
                out.append(None)
                continue
            out.append([mine[0].start * hop, (mine[-1].end) * hop, float(np.mean([s.score for s in mine]))])
        # phonemes without a span (none expected) take their neighbours' boundary
        for k in range(len(out)):
            if out[k] is None:
                prev = next((out[j] for j in range(k - 1, -1, -1) if out[j]), None)
                out[k] = [prev[1], prev[1], 0.0] if prev else [0.0, 0.0, 0.0]
        # close the blank gaps between phonemes at their midpoints (inside the word)
        for k in range(len(out) - 1):
            mid = 0.5 * (out[k][1] + out[k + 1][0])
            if out[k + 1][0] > out[k][1]:
                out[k][1], out[k + 1][0] = mid, mid
        return out, {"score": float(np.mean([o[2] for o in out])), "t0": out[0][0], "t1": out[-1][1]}


# ------------------------------------------------------------------------------------------- landmarks
_FM = None


def _landmarks_clip(mp4_bytes):
    """-> [N, 478, 3] (x, y in crop pixels; z in the same scale) with NaN where no face."""
    import cv2
    import mediapipe as mp

    global _FM
    if _FM is None:
        _FM = mp.solutions.face_mesh.FaceMesh(static_image_mode=False, max_num_faces=1, refine_landmarks=False,
                                              min_detection_confidence=0.3, min_tracking_confidence=0.3)
    with tempfile.NamedTemporaryFile(suffix=".mp4") as f:
        f.write(mp4_bytes)
        f.flush()
        cap = cv2.VideoCapture(f.name)
        out = []
        while True:
            ok, fr = cap.read()
            if not ok:
                break
            h, w = fr.shape[:2]
            r = _FM.process(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
            if r.multi_face_landmarks:
                out.append(np.array([[p.x * w, p.y * h, p.z * w] for p in r.multi_face_landmarks[0].landmark],
                                    np.float32))
            else:
                out.append(np.full((468, 3), np.nan, np.float32))
        cap.release()
    return np.stack(out) if out else np.zeros((0, 468, 3), np.float32)


def _lmk_worker(item):
    key, mp4 = item
    try:
        return key, _landmarks_clip(mp4)
    except Exception as e:  # noqa: BLE001
        return key, repr(e)


def read_shard(path, limit=0):
    clips = {}
    with tarfile.open(path) as tf:
        for m in tf.getmembers():
            if not m.isfile():
                continue
            k, ext = m.name.rsplit(".", 1)
            if ext in ("mp4", "wav", "json"):
                clips.setdefault(k, {})[ext] = tf.extractfile(m).read()
    keys = sorted(k for k, v in clips.items() if {"mp4", "wav", "json"} <= set(v))
    if limit:
        keys = keys[:limit]
    return keys, clips


# ------------------------------------------------------------------------------------------- FLAME fit
def fit_flame(fl, L, clip_of, n_clips, emb, iters=(120, 380), lip_w=2.0, log=print):
    """L [N, 105, 2] crop pixels (NaN rows = missing), clip_of [N] -> dict of per-frame params (numpy)."""
    import torch

    torch.set_num_threads(os.cpu_count() or 4)
    N = L.shape[0]
    valid = torch.from_numpy(~np.isnan(L).any((1, 2)))
    Lt = torch.from_numpy(np.nan_to_num(L)).float()
    Lt[..., 1] = CROP - Lt[..., 1]  # y up, like FLAME
    fidx = torch.from_numpy(emb["faces"].astype(np.int64))  # [105, 3] vertex ids of the embedding triangles
    bary = torch.from_numpy(emb["bary"]).float()  # [105, 3]
    vidx, inv = torch.unique(fidx.reshape(-1), return_inverse=True)
    inv = inv.reshape(-1, 3)
    w = torch.ones(105)
    w[torch.from_numpy(emb["is_lip"])] = lip_w
    ci = torch.from_numpy(clip_of.astype(np.int64))
    # init camera from the template landmark spread
    with torch.no_grad():
        v0 = fl(expr=torch.zeros(1, 100), vidx=vidx)[0]
        lm0 = (v0[inv] * bary[..., None]).sum(1)
    c_lm = Lt.mean(1)
    s0 = (Lt - c_lm[:, None]).norm(dim=-1).mean(1) / (lm0[:, :2] - lm0[:, :2].mean(0)).norm(dim=-1).mean()
    s0 = torch.where(valid, s0, s0[valid].median() if valid.any() else torch.tensor(1000.0))
    P = {
        "shape": torch.zeros(n_clips, 100, requires_grad=True),
        "expr": torch.zeros(N, 100, requires_grad=True),
        "jaw": torch.zeros(N, 3, requires_grad=True),
        "rot": torch.zeros(N, 3, requires_grad=True),
        "logs": torch.log(s0).clone().requires_grad_(True),
        "t": (c_lm - s0[:, None] * lm0[:, :2].mean(0)).clone().requires_grad_(True),
    }
    same = torch.cat([ci[1:] == ci[:-1], torch.tensor([False])])  # frame k and k+1 in the same clip
    hist = []

    def loss_fn(stage):
        v = fl(shape=P["shape"][ci], expr=P["expr"] * (stage > 0), rot=P["rot"], jaw=P["jaw"] * (stage > 0),
               vidx=vidx)
        lm = (v[:, inv] * bary[None, ..., None]).sum(2)  # [N,105,3]
        proj = torch.exp(P["logs"])[:, None, None] * lm[..., :2] + P["t"][:, None]
        err = ((proj - Lt) ** 2).sum(-1)  # px^2
        data = (err * w).sum(1) / w.sum()
        data = (data * valid).sum() / valid.sum().clamp_min(1)
        e, j, r = P["expr"], P["jaw"], P["rot"]
        sm = lambda x: (((x[1:] - x[:-1]) ** 2).sum(-1) * same[:-1]).sum() / max(1, int(same.sum()))  # noqa: E731
        reg = 1e-3 * (P["shape"] ** 2).sum(1).mean() + 2e-3 * (e ** 2).sum(1).mean()
        reg = reg + 50.0 * (torch.relu(-j[:, 0]) ** 2).mean() + 20.0 * (j[:, 1:] ** 2).sum(1).mean()
        reg = reg + 0.05 * sm(e) + 20.0 * sm(j) + 20.0 * sm(r)
        return data + reg, data

    for stage, n in enumerate(iters):
        params = [P["rot"], P["logs"], P["t"]] + ([P["shape"], P["expr"], P["jaw"]] if stage else [])
        opt = torch.optim.Adam(params, lr=1e-2)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, n)
        for it in range(n):
            opt.zero_grad()
            tot, data = loss_fn(stage)
            tot.backward()
            opt.step()
            sched.step()
            if it % 100 == 0 or it == n - 1:
                hist.append([stage, it, round(float(data), 3), round(float(tot), 3)])
                log(f"fit stage {stage} it {it} data_px2 {float(data):.3f} total {float(tot):.3f}")
    with torch.no_grad():
        v = fl(shape=P["shape"][ci], expr=P["expr"], rot=P["rot"], jaw=P["jaw"], vidx=vidx)
        lm = (v[:, inv] * bary[None, ..., None]).sum(2)
        proj = torch.exp(P["logs"])[:, None, None] * lm[..., :2] + P["t"][:, None]
        res = ((proj - Lt) ** 2).sum(-1).sqrt()  # px
        lip_res = res[:, torch.from_numpy(emb["is_lip"])].mean(1)
    out = {k: P[k].detach().numpy().astype(np.float32) for k in ("expr", "jaw", "rot", "t")}
    out["scale"] = torch.exp(P["logs"]).detach().numpy().astype(np.float32)
    out["shape"] = P["shape"].detach().numpy().astype(np.float32)
    out["res_px"] = res.mean(1).numpy().astype(np.float32)
    out["lip_res_px"] = lip_res.numpy().astype(np.float32)
    out["valid"] = valid.numpy()
    return out, hist


def process_shard(shard_path, out_path, flame_npz, words_json, limit=0, procs=8, log=print):
    import multiprocessing as mp_

    from flame_lite import FlameLite

    t0 = time.time()
    words = json.loads(Path(words_json).read_text())
    keys, clips = read_shard(shard_path, limit)
    log(f"{Path(shard_path).name}: {len(keys)} clips, read {time.time() - t0:.0f}s")
    with mp_.get_context("fork").Pool(procs) as pool:
        lm = dict(pool.map(_lmk_worker, [(k, clips[k]["mp4"]) for k in keys], chunksize=4))
    t_lmk = time.time() - t0
    fl = FlameLite(flame_npz)
    e = fl.extra
    emb = {"faces": fl.faces.numpy()[e["mp_face_idx"]], "bary": e["mp_bary"].astype(np.float32),
           "is_lip": e["mp_is_lip"].astype(bool)}
    mp_idx = e["mp_lmk_idx"].astype(np.int64)
    al = Aligner()
    rows, Ls, clip_of = [], [], []
    stats = {"no_face": 0, "align_fail": 0, "no_word": 0}
    for k in keys:
        meta = json.loads(clips[k]["json"])
        a = lm[k]
        if isinstance(a, str) or len(a) == 0:
            stats["no_face"] += 1
            continue
        word = meta.get("word", "")
        wd = words.get(word)
        phs = word_phonemes(wd) if wd else None
        if not phs:
            stats["no_word"] += 1
            continue
        import soundfile as sf

        wav, sr = sf.read(io.BytesIO(clips[k]["wav"]), dtype="float32")
        wav = wav if wav.ndim == 1 else wav.mean(1)
        # LRW-AR's own word times (csv) narrow the search window; the wildcard takes the rest
        w0, w1 = 0.0, len(wav) / SR
        try:
            for line in meta.get("lrwar_csv", "").strip().splitlines()[1:]:
                c, e_, s_, wd_ = line.split(",", 3)
                if wd_.strip() == word:
                    w0, w1 = max(0.0, float(s_) - 0.12), min(len(wav) / SR, float(e_) + 0.12)
        except ValueError:
            pass
        seg = wav[int(w0 * SR):int(w1 * SR)]
        spans, info = al.align(seg, phs) if len(seg) > 0.15 * SR else (None, {"err": "window"})
        if spans is None:
            w0 = 0.0
            spans, info = al.align(wav, phs)
        if spans is not None:
            spans = [[s[0] + w0, s[1] + w0, s[2]] for s in spans]
        if spans is None:
            stats["align_fail"] += 1
            continue
        ci = len(rows)
        n = len(a)
        rows.append({"key": k, "word": word, "split": meta.get("split", ""), "n": n, "f0": len(clip_of),
                     "phonemes": [[p.sym + ("ː" if p.gem else "") + ("ˤ" if p.emph and p.kind == "V" else ""),
                                   round(s[0], 3), round(s[1], 3), round(s[2], 3)] for p, s in zip(phs, spans)],
                     "align_score": round(info["score"], 3)})
        Ls.append(a[:, mp_idx, :2])
        clip_of += [ci] * n
    t_al = time.time() - t0 - t_lmk
    log(f"landmarks {t_lmk:.0f}s, align {t_al:.0f}s, kept {len(rows)} clips, {stats}")
    L = np.concatenate(Ls).astype(np.float32)
    fit, hist = fit_flame(fl, L, np.array(clip_of), len(rows), emb, log=log)
    np.savez_compressed(out_path, rows=np.array(json.dumps(rows, ensure_ascii=False)), clip_of=np.array(clip_of),
                        lmk=L.astype(np.float16), **{k: v for k, v in fit.items()})
    info = {"shard": Path(shard_path).name, "clips": len(rows), "frames": int(L.shape[0]), **stats,
            "res_px_median": round(float(np.median(fit["res_px"][fit["valid"]])), 3),
            "lip_res_px_median": round(float(np.median(fit["lip_res_px"][fit["valid"]])), 3),
            "jaw_pitch_p50_p95": [round(float(np.percentile(fit["jaw"][:, 0], q)), 3) for q in (50, 95)],
            "expr_abs_p99": round(float(np.percentile(np.abs(fit["expr"]), 99)), 2),
            "align_score_median": round(float(np.median([r["align_score"] for r in rows])), 3) if rows else None,
            "fit_hist": hist, "s_lmk": round(t_lmk, 1), "s_align": round(t_al, 1),
            "s_total": round(time.time() - t0, 1)}
    log(json.dumps(info, ensure_ascii=False))
    return info
