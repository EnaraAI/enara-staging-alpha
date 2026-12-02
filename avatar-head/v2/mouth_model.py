"""Step 2b: Arabic phoneme -> mouth shape model in FLAME space, learned from the LRW-AR fits (lrw_fit.py).

Mouth geometry G: the mouth-region vertices of the FLAME template (shape 0, no head pose) under the frame's
expression and jaw, minus the template. It is identity-free, so it transfers between people. PCA of G over all
kept frames gives K mouth components z.

Coarticulation model: a small MLP from the phoneme classes in a +-W frame window (25 fps) to z at the centre frame,
with a per-clip bias (absorbs the speaker's own resting mouth; zero at inference). Frames outside the labelled word
are 'unk' (context words); some known context is randomly hidden as 'unk' in training so that both appear.

Inference is plain numpy (`MouthModel.predict`), so the driver needs no torch for it.
"""
import json
from pathlib import Path

import numpy as np

FPS = 25
CONS = ["ʔ", "b", "t", "θ", "dʒ", "ħ", "x", "d", "ð", "r", "z", "s", "ʃ", "sˤ", "dˤ", "tˤ", "ðˤ", "ʕ", "ɣ", "f",
        "q", "k", "l", "m", "n", "h", "w", "j"]
VOW = ["a", "aː", "i", "iː", "u", "uː"]
CLASSES = CONS + VOW + [v + "ˤ" for v in VOW] + ["sil", "unk"]
CIDX = {c: i for i, c in enumerate(CLASSES)}
UNK, SIL = CIDX["unk"], CIDX["sil"]


def phone_class(sym):
    """Our phoneme string (as written by lrw_fit / to_string: gemination ː after a consonant, ˤ on vowels)."""
    s = sym
    if s in ("_", "sil", "pau"):
        return SIL
    if s in CIDX:
        return CIDX[s]
    if s.endswith("ː") and s[:-1] in CONS:  # geminate consonant
        return CIDX[s[:-1]]
    if s.endswith("ːˤ") or s.endswith("ˤ"):
        b = s.replace("ˤ", "")
        if b in VOW:
            return CIDX[b + "ˤ"]
        if s in CIDX:
            return CIDX[s]
    return UNK


def frame_labels(phonemes, n_frames, fps=FPS, t_offset=0.0):
    """phonemes: [[sym, t0, t1, ...]] -> class per frame (frame centre time). Uncovered frames = unk."""
    lab = np.full(n_frames, UNK, np.int64)
    tc = (np.arange(n_frames) + 0.5) / fps + t_offset
    for p in phonemes:
        c = phone_class(p[0])
        m = (tc >= p[1]) & (tc < p[2])
        lab[m] = c
    return lab


def windows(lab, W):
    """class per frame [N] -> indices [N, 2W+1] (outside the sequence = unk)."""
    pad = np.concatenate([np.full(W, UNK), lab, np.full(W, UNK)])
    return np.stack([pad[i:i + len(lab)] for i in range(2 * W + 1)], 1)


def onehot(win, C=len(CLASSES)):
    N, K = win.shape
    x = np.zeros((N, K * C), np.float32)
    x[np.arange(N)[:, None], np.arange(K)[None] * C + win] = 1.0
    return x


class MouthModel:
    """Loaded from the exported npz; numpy only."""

    def __init__(self, path):
        d = np.load(path, allow_pickle=False)
        self.d = d
        self.W = int(d["W"])
        self.P, self.mu, self.zs = d["P"], d["mu"], d["z_std"]
        self.z_rest = d["z_rest"]
        self.z_lo, self.z_hi = d["z_lo"], d["z_hi"]
        self.layers = [(d[f"W{i}"], d[f"b{i}"]) for i in range(int(d["n_layers"]))]
        self.vidx = d["mouth_vidx"]
        self.gain = d["z_gain"] if "z_gain" in d.files else np.ones_like(self.zs)
        self.pm = d["z_pm"] if "z_pm" in d.files else np.zeros_like(self.zs)

    def predict_z(self, lab):
        x = onehot(windows(lab, self.W))
        for i, (Wm, b) in enumerate(self.layers):
            x = x @ Wm + b
            if i < len(self.layers) - 1:
                x = np.where(x > 0, x, 0.01 * x)
        z = x * self.zs
        z = self.pm + (z - self.pm) * self.gain
        return np.clip(z, self.z_lo, self.z_hi)

    def geometry(self, z):
        """z [T,K] -> mouth vertex displacement from the template [T, M, 3] (metres)."""
        return (self.mu + z @ self.P).reshape(len(z), -1, 3)


def drive_z(model, phonemes, n_frames, fps=FPS, rest_pause_s=0.12, smooth=0.7):
    """Timed phonemes (sentence) -> z per frame. Pauses longer than rest_pause_s, and the lead-in / tail, go to
    the rest mouth; short pauses are bridged by the window context."""
    from scipy.ndimage import gaussian_filter1d

    lab = frame_labels(phonemes, n_frames, fps)
    z = model.predict_z(np.where(lab == SIL, UNK, lab))
    return rest_blend(z, model.z_rest, phonemes, n_frames, fps, rest_pause_s, smooth), lab


def rest_blend(z, z_rest, phonemes, n_frames, fps=FPS, rest_pause_s=0.12, smooth=0.7):
    from scipy.ndimage import gaussian_filter1d

    rest = np.zeros(n_frames, bool)
    tc = (np.arange(n_frames) + 0.5) / fps
    speech = [p for p in phonemes if phone_class(p[0]) != SIL]
    t_first, t_last = (speech[0][1], speech[-1][2]) if speech else (0, 0)
    rest |= (tc < t_first - 0.04) | (tc > t_last + 0.04)
    for p in phonemes:
        if phone_class(p[0]) == SIL and p[2] - p[1] >= rest_pause_s:
            rest |= (tc >= p[1] + 0.04) & (tc < p[2] - 0.04)
    w = gaussian_filter1d(rest.astype(np.float32), 1.5)
    z = z * (1 - w[:, None]) + z_rest[None] * w[:, None]
    return gaussian_filter1d(z, smooth, axis=0) if smooth else z


# ---------------------------------------------------------------------------------------------- training
def load_fits(fit_dir, max_lip_res=3.0, min_align=0.05):
    rows, E, J, keep, clip_ids, splits, labs = [], [], [], [], [], [], []
    files = sorted(Path(fit_dir).glob("lrwar-*.npz"))
    cbase = 0
    stats = {"fit_files": len(files), "clips": 0, "frames": 0, "dropped_res": 0, "dropped_align": 0}
    for f in files:
        d = np.load(f)
        R = json.loads(str(d["rows"]))
        ok = d["valid"] & (d["lip_res_px"] < max_lip_res)
        for ci, r in enumerate(R):
            a, n = r["f0"], r["n"]
            stats["clips"] += 1
            if r["align_score"] < min_align:
                stats["dropped_align"] += 1
                continue
            lab = frame_labels(r["phonemes"], n)
            E.append(d["expr"][a:a + n])
            J.append(d["jaw"][a:a + n])
            keep.append(ok[a:a + n])
            labs.append(lab)
            clip_ids.append(np.full(n, cbase + ci))
            splits.append(np.full(n, r["split"]))
            rows.append({"word": r["word"], "split": r["split"], "n": n})
        cbase += len(R)
    keep = np.concatenate(keep)
    stats["frames"] = int(len(keep))
    stats["dropped_res"] = int((~keep).sum())
    return {"expr": np.concatenate(E), "jaw": np.concatenate(J), "keep": keep, "clip": np.concatenate(clip_ids),
            "split": np.concatenate(splits), "lab_raw": labs, "rows": rows}, stats


def mouth_geometry(fl, expr, jaw, vidx, bs=4096):
    import torch

    out = []
    with torch.no_grad():
        v0 = fl(expr=torch.zeros(1, 100), vidx=vidx)[0]
        for i in range(0, len(expr), bs):
            v = fl(expr=torch.from_numpy(expr[i:i + bs]).float(), jaw=torch.from_numpy(jaw[i:i + bs]).float(),
                   vidx=vidx)
            out.append((v - v0).reshape(v.shape[0], -1).numpy())
    return np.concatenate(out).astype(np.float32)


def train(fit_dir, flame_npz, out_npz, K=16, W=7, epochs=25, hidden=256, log=print, seed=0):
    import torch

    from flame_lite import FlameLite

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    D, stats = load_fits(fit_dir)
    fl = FlameLite(flame_npz)
    vidx = fl.extra["mouth_vidx"]
    G = mouth_geometry(fl, D["expr"], D["jaw"], vidx)
    keep = D["keep"]
    mu = G[keep].mean(0)
    Gc = G - mu
    C = (Gc[keep].T @ Gc[keep]) / keep.sum()
    ev, evec = np.linalg.eigh(C.astype(np.float64))
    order = np.argsort(ev)[::-1]
    ev, evec = ev[order], evec[:, order]
    P = evec[:, :K].T.astype(np.float32)  # [K, 3M]
    var_kept = float(ev[:K].sum() / ev.sum())
    z = Gc @ P.T  # [N, K]
    zs = z[keep].std(0)
    # within-clip view: the speaker's own resting mouth removed (what the driver needs)
    cid = D["clip"]
    cmean = np.zeros_like(z)
    for c in np.unique(cid):
        mk = cid == c
        cmean[mk] = z[mk & keep].mean(0) if (mk & keep).any() else 0
    zc = z - cmean
    nC = len(CLASSES)
    is_test = D["split"] == "test"

    def shift_lab(l, sft):
        o = np.full_like(l, UNK)
        if sft > 0:
            o[sft:] = l[:-sft]
        elif sft < 0:
            o[:sft] = l[-sft:]
        else:
            o[:] = l
        return o

    def r2w(pred, y):
        return float(1 - ((pred - y) ** 2).sum() / max(1e-12, (y ** 2).sum()))

    lag = {}
    for sft in range(-4, 5):
        lb = np.concatenate([shift_lab(l, sft) for l in D["lab_raw"]])
        m_tr = keep & (lb != UNK) & ~is_test
        m_te = keep & (lb != UNK) & is_test
        cm_ = np.zeros((nC, K))
        for c in range(nC):
            mm_ = m_tr & (lb == c)
            if mm_.sum():
                cm_[c] = zc[mm_].mean(0)
        lag[sft] = round(r2w(cm_[lb[m_te]], zc[m_te]), 4)
    best = max(lag, key=lag.get)
    log(f"label lag (frames, + = labels later) -> within-clip R2 of phoneme means: {lag}; using {best}")
    D["lab_raw"] = [shift_lab(l, best) for l in D["lab_raw"]]
    lab = np.concatenate(D["lab_raw"])
    # windows per clip (context does not cross clips)
    win = np.concatenate([windows(l, W) for l in D["lab_raw"]])
    tr = keep & (lab != UNK) & (D["split"] != "test")
    te = keep & (lab != UNK) & (D["split"] == "test")
    log(f"frames {len(lab)}, train {tr.sum()}, test {te.sum()}, PCA K={K} keeps {var_kept:.3f} of mouth variance")
    # clip ids -> 0..nc-1 for the bias table
    uc, cinv = np.unique(D["clip"], return_inverse=True)
    Xtr_win, Ytr, Ctr = win[tr], (z[tr] / zs).astype(np.float32), cinv[tr]
    nC = len(CLASSES)
    net = torch.nn.Sequential(torch.nn.Linear((2 * W + 1) * nC, hidden), torch.nn.LeakyReLU(0.01),
                              torch.nn.Linear(hidden, hidden), torch.nn.LeakyReLU(0.01), torch.nn.Linear(hidden, K))
    bias = torch.nn.Embedding(len(uc), K)
    torch.nn.init.zeros_(bias.weight)
    opt = torch.optim.Adam(list(net.parameters()) + list(bias.parameters()), lr=2e-3, weight_decay=1e-6)
    n = len(Ytr)
    bs = int(min(1024, max(16, n // 8)))
    steps = epochs * (n // bs)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, 2e-3, total_steps=steps)
    hist = []
    for ep in range(epochs):
        perm = rng.permutation(n)
        tot = 0.0
        for i in range(n // bs):
            b = perm[i * bs:(i + 1) * bs]
            w = Xtr_win[b].copy()
            hide = rng.random(w.shape) < 0.12
            hide[:, W] = False
            w[hide] = UNK
            x = torch.from_numpy(onehot(w))
            y = torch.from_numpy(Ytr[b])
            cb = bias(torch.from_numpy(Ctr[b]))
            loss = ((net(x) + cb - y) ** 2).mean() + 1e-2 * (cb ** 2).mean()
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            tot += float(loss)
        # test: no bias (unknown speaker), geometry-space explained variance
        with torch.no_grad():
            pz = net(torch.from_numpy(onehot(win[te]))).numpy() * zs
        r2 = 1 - ((pz - z[te]) ** 2).sum() / ((z[te] - z[te].mean(0)) ** 2).sum()
        hist.append([ep, round(tot / max(1, n // bs), 4), round(float(r2), 4)])
        log(f"epoch {ep} loss {tot / max(1, n // bs):.4f} test R2(z) {r2:.4f}")
    # within-clip accuracy and amplitude: the MLP regresses towards the mean, so its deviations are rescaled per
    # component to the within-clip spread of the real mouths (variance matching, applied in MouthModel.predict_z)
    with torch.no_grad():
        p_tr = np.concatenate([net(torch.from_numpy(onehot(win[tr][i:i + 8192]))).numpy()
                               for i in range(0, int(tr.sum()), 8192)]) * zs
        p_te = net(torch.from_numpy(onehot(win[te]))).numpy() * zs

    def centre(pred, mask):
        out = pred.copy()
        cc = cid[mask]
        for c in np.unique(cc):
            out[cc == c] -= out[cc == c].mean(0)
        return out

    pc_tr, pc_te = centre(p_tr, tr), centre(p_te, te)
    gain = np.clip(zc[tr].std(0) / np.maximum(pc_tr.std(0), 1e-9), 1.0, 3.0)
    r2_within = r2w(pc_te, zc[te])
    r2_within_gain = r2w(pc_te * gain, zc[te])
    corr = [round(float(np.corrcoef(pc_te[:, k], zc[te][:, k])[0, 1]), 3) for k in range(min(6, K))]
    z_pm = p_tr.mean(0)
    # ridge baseline on the same windows (no context dropout), for the record
    Xr = onehot(win[tr])
    A = Xr.T @ Xr + 10.0 * np.eye(Xr.shape[1], dtype=np.float32)
    Wr = np.linalg.solve(A, Xr.T @ z[tr])
    pr = onehot(win[te]) @ Wr
    r2_ridge = 1 - ((pr - z[te]) ** 2).sum() / ((z[te] - z[te].mean(0)) ** 2).sum()
    # centre-phoneme-only baseline (no coarticulation): class means
    cm = np.zeros((nC, K), np.float32)
    for c in range(nC):
        m = tr & (lab == c)
        if m.sum():
            cm[c] = z[m].mean(0)
    pc = cm[lab[te]]
    r2_cls = 1 - ((pc - z[te]) ** 2).sum() / ((z[te] - z[te].mean(0)) ** 2).sum()
    # rest mouth: closed lips (m, b) frames, middle of the closure
    rest_m = keep & np.isin(lab, [CIDX["m"], CIDX["b"]])
    z_rest = z_pm + zc[rest_m].mean(0)  # average speaker + the within-clip closure shape
    lo, hi = np.percentile(z[keep], 0.5, 0), np.percentile(z[keep], 99.5, 0)
    layers = [m for m in net if isinstance(m, torch.nn.Linear)]
    exp = {f"W{i}": l.weight.detach().numpy().T.astype(np.float32) for i, l in enumerate(layers)}
    exp.update({f"b{i}": l.bias.detach().numpy().astype(np.float32) for i, l in enumerate(layers)})
    # per-class stats (frames of each class, train split): mean params and counts
    per = {}
    for c in range(nC):
        m = keep & (lab == c) & (D["split"] != "test")
        if m.sum() >= (20 if len(lab) > 5000 else 2):
            per[CLASSES[c]] = {"n": int(m.sum()), "expr": D["expr"][m].mean(0), "jaw": D["jaw"][m].mean(0),
                               "z": z[m].mean(0), "z_sd": z[m].std(0)}
    np.savez(out_npz, P=P, mu=mu.astype(np.float32), z_std=zs.astype(np.float32), z_rest=z_rest.astype(np.float32),
             z_lo=lo.astype(np.float32), z_hi=hi.astype(np.float32), W=np.int64(W), n_layers=np.int64(len(layers)),
             z_gain=gain.astype(np.float32), z_pm=z_pm.astype(np.float32), label_lag=np.int64(best),
             mouth_vidx=np.asarray(vidx), classes=np.array(CLASSES), fps=np.int64(FPS),
             class_expr=np.stack([per[c]["expr"] if c in per else np.zeros(100) for c in CLASSES]).astype(np.float32),
             class_jaw=np.stack([per[c]["jaw"] if c in per else np.zeros(3) for c in CLASSES]).astype(np.float32),
             class_n=np.array([per[c]["n"] if c in per else 0 for c in CLASSES]),
             class_z=np.stack([per[c]["z"] if c in per else np.zeros(K) for c in CLASSES]).astype(np.float32),
             **exp)
    info = {**stats, "label_lag_frames": int(best), "lag_scan_within_R2": lag,
            "test_R2_within_clip_mlp": round(r2_within, 4), "test_R2_within_clip_mlp_gain": round(r2_within_gain, 4),
            "test_corr_pc1_6": corr, "z_gain": [round(float(g), 2) for g in gain],
            "within_std_target_pc1_4": [round(float(x), 5) for x in zc[tr].std(0)[:4]], "kept_frames": int(keep.sum()), "train_frames": int(tr.sum()), "test_frames": int(te.sum()),
            "pca_K": K, "pca_var_kept": round(var_kept, 4), "window_frames": W,
            "test_R2_mlp": hist[-1][2], "test_R2_ridge": round(float(r2_ridge), 4),
            "test_R2_phoneme_means": round(float(r2_cls), 4), "hist": hist,
            "class_counts": {c: per[c]["n"] for c in per},
            "jaw_pitch_rad_p50_p95_p99": [round(float(np.percentile(D["jaw"][keep, 0], q)), 3) for q in (50, 95, 99)]}
    return info, per, fl


def lip_metrics(fl, expr, jaw):
    """Lip opening / width / protrusion in mm from the mediapipe-embedded lip landmarks on the template."""
    import torch

    e = fl.extra
    mp = list(e["mp_lmk_idx"])
    faces = fl.faces.numpy()[e["mp_face_idx"]]
    with torch.no_grad():
        v = fl(expr=torch.as_tensor(expr, dtype=torch.float32).reshape(-1, 100),
               jaw=torch.as_tensor(jaw, dtype=torch.float32).reshape(-1, 3)).numpy()
    lm = (v[:, faces] * e["mp_bary"][None, ..., None]).sum(2)  # [B,105,3]
    g = lambda i: lm[:, mp.index(i)]  # noqa: E731
    open_ = np.linalg.norm(g(13) - g(14), axis=-1) * 1000
    width = np.linalg.norm(g(61) - g(291), axis=-1) * 1000
    prot = ((g(0)[:, 2] + g(17)[:, 2]) / 2) * 1000
    outer = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146]
    inner = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95]
    return open_, width, prot, np.stack([g(i) for i in outer], 1), np.stack([g(i) for i in inner], 1)


def charts(fl, per, out_png):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    names = [c for c in CLASSES if c in per and c not in ("unk", "sil")]
    if len(names) < 3:
        return {}
    ex = np.stack([per[c]["expr"] for c in names])
    jw = np.stack([per[c]["jaw"] for c in names])
    o, w, p, outer, inner = lip_metrics(fl, ex, jw)
    p = p - p[names.index("m")] if "m" in names else p - p.mean()
    fig = plt.figure(figsize=(16, 11))
    ax = fig.add_subplot(2, 1, 1)
    order = np.argsort(o)
    x = np.arange(len(names))
    ax.bar(x - 0.27, o[order], 0.27, label="lip opening (mm)", color="#3b6ea5")
    ax.bar(x, (w[order] - w.mean()), 0.27, label="width vs mean (mm)", color="#d08c2c")
    ax.bar(x + 0.27, p[order], 0.27, label="protrusion vs m (mm)", color="#5a9e6f")
    ax.set_xticks(x)
    ax.set_xticklabels([names[i] for i in order], fontsize=11)
    ax.axhline(0, color="#888", lw=0.6)
    ax.set_title("LRW-AR (MSA): mean mouth shape per phoneme, from per-frame FLAME fits (centre of each phoneme span)")
    ax.legend(loc="upper left")
    show = [c for c in ("m", "f", "w", "u", "uː", "i", "iː", "a", "aː", "aˤ", "sˤ", "ʕ", "ħ", "θ", "ʃ", "l")
            if c in names]
    c0 = outer[names.index("m") if "m" in names else 0].mean(0)
    for k, c in enumerate(show):
        a = fig.add_subplot(4, 8, 17 + k)
        i = names.index(c)
        for poly, col in ((outer[i], "#a33"), (inner[i], "#333")):
            pts = (np.concatenate([poly, poly[:1]]) - c0) * 1000
            a.plot(pts[:, 0], pts[:, 1], color=col, lw=1.4)
        a.set_aspect("equal")
        a.set_xlim(-32, 32)
        a.set_ylim(-26, 18)
        a.axis("off")
        a.set_title(f"{c}  (n={per[c]['n']})", fontsize=10)
    fig.tight_layout()
    fig.savefig(out_png, dpi=90)
    return {c: {"open_mm": round(float(o[i]), 2), "width_mm": round(float(w[i]), 2),
                "protr_mm": round(float(p[i]), 2)} for i, c in enumerate(names)}


# ---------------------------------------------------------------------------------------------- per teacher
def teacher_targets(fl, P, mu, clips, fps_in, vidx):
    """clips: [{"expr": [n,100], "jaw": [n,3], "timed": [[sym,t0,t1],...], "name": str}] at fps_in ->
    (z [N,K] at 25 fps, labels [N], clip id [N], name list)."""
    Z, L, C = [], [], []
    for ci, c in enumerate(clips):
        n = len(c["expr"])
        dur = n / fps_in
        m = int(np.floor(dur * FPS))
        tq = (np.arange(m) + 0.5) / FPS
        ts = (np.arange(n) + 0.5) / fps_in
        ex = np.stack([np.interp(tq, ts, c["expr"][:, k]) for k in range(100)], 1).astype(np.float32)
        jw = np.stack([np.interp(tq, ts, c["jaw"][:, k]) for k in range(3)], 1).astype(np.float32)
        G = mouth_geometry(fl, ex, jw, vidx)
        Z.append((G - mu) @ P.T)
        L.append(frame_labels(c["timed"], m))
        C.append(np.full(m, ci))
    return np.concatenate(Z), np.concatenate(L), np.concatenate(C)


def finetune(base_npz, out_npz, Z, L, C, hold_clip, epochs=30, lr=5e-4, anchor=1e-3, log=print, seed=0):
    """Fine-tune the LRW-AR MLP on one teacher's phoneme-timed tracked frames (z targets in the same PCA basis),
    with an L2 pull towards the LRW-AR weights (the blend). Returns R2 on the held-out clip for both models."""
    import torch

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    d = dict(np.load(base_npz))
    W = int(d["W"])
    nl = int(d["n_layers"])
    zs = d["z_std"]
    net = []
    for i in range(nl):
        lin = torch.nn.Linear(*d[f"W{i}"].shape)
        lin.weight.data = torch.from_numpy(d[f"W{i}"].T.copy())
        lin.bias.data = torch.from_numpy(d[f"b{i}"].copy())
        net += [lin] + ([torch.nn.LeakyReLU(0.01)] if i < nl - 1 else [])
    net = torch.nn.Sequential(*net)
    base = [p.detach().clone() for p in net.parameters()]
    win = np.concatenate([windows(L[C == c], W) for c in np.unique(C)])
    Lc = np.concatenate([L[C == c] for c in np.unique(C)])
    Cc = np.concatenate([C[C == c] for c in np.unique(C)])
    Zc = np.concatenate([Z[C == c] for c in np.unique(C)])
    tr = (Lc != UNK) & (Lc != SIL) & (Cc != hold_clip)
    te = (Lc != UNK) & (Lc != SIL) & (Cc == hold_clip)

    def r2(pred, y):
        return float(1 - ((pred - y) ** 2).sum() / max(1e-9, ((y - y.mean(0)) ** 2).sum()))

    with torch.no_grad():
        p0 = net(torch.from_numpy(onehot(win[te]))).numpy() * zs
    r2_base = r2(p0, Zc[te])
    opt = torch.optim.Adam(net.parameters(), lr=lr)
    X, Y = win[tr], (Zc[tr] / zs).astype(np.float32)
    n = len(Y)
    bs = int(min(256, max(16, n // 8)))
    hist = []
    for ep in range(epochs):
        perm = rng.permutation(n)
        for i in range(max(1, n // bs)):
            b = perm[i * bs:(i + 1) * bs]
            w = X[b].copy()
            hide = rng.random(w.shape) < 0.12
            hide[:, W] = False
            w[hide] = UNK
            loss = ((net(torch.from_numpy(onehot(w))) - torch.from_numpy(Y[b])) ** 2).mean()
            loss = loss + anchor * sum(((p - q) ** 2).sum() for p, q in zip(net.parameters(), base))
            opt.zero_grad()
            loss.backward()
            opt.step()
        with torch.no_grad():
            p1 = net(torch.from_numpy(onehot(win[te]))).numpy() * zs
        hist.append([ep, round(r2(p1, Zc[te]), 4)])
    r2_ft = hist[-1][1]
    log(f"teacher fine-tune: held-out R2 LRW-AR model {r2_base:.3f} -> fine-tuned {r2_ft:.3f}")
    lin = [m for m in net if isinstance(m, torch.nn.Linear)]
    for i, l_ in enumerate(lin):
        d[f"W{i}"] = l_.weight.detach().numpy().T.astype(np.float32)
        d[f"b{i}"] = l_.bias.detach().numpy().astype(np.float32)
    rest = np.isin(Lc, [CIDX["m"], CIDX["b"]])
    if rest.sum() > 10:
        d["z_rest"] = Zc[rest].mean(0).astype(np.float32)
    d["z_lo"] = np.minimum(d["z_lo"], np.percentile(Zc, 0.5, 0)).astype(np.float32)
    d["z_hi"] = np.maximum(d["z_hi"], np.percentile(Zc, 99.5, 0)).astype(np.float32)
    np.savez(out_npz, **d)
    amp = float(np.linalg.norm(Zc[tr], axis=1).mean() / max(1e-9, np.linalg.norm(p0, axis=1).mean()))
    return {"heldout_R2_lrw": round(r2_base, 4), "heldout_R2_finetuned": r2_ft, "train_frames": int(tr.sum()),
            "test_frames": int(te.sum()), "hist": hist, "teacher_vs_lrw_amplitude": round(amp, 3)}
