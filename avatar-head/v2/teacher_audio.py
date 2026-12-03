"""Step 4 mouth model, audio + phonemes, learned from the teachers' own Arabic S2V clips.

Targets: per-frame FLAME expression + jaw of the S2V clips (MediaPipe landmarks -> the same batched FLAME fit as
LRW-AR, lrw_fit.fit_flame), as mouth geometry z in the LRW-AR PCA basis (identity-free). The clips were made from
the very Piper voice the tutor speaks with, so an audio model trained on them meets the same voice at run time.

Inputs per 25 fps frame: log-mel of the TTS audio in a +-Wa frame window, and the phoneme classes in a +-Wp window
(our g2p + Piper timing). Model: MLP + a per-teacher bias (each teacher's own resting mouth). The S2V mouth leads or
lags its audio by a measured offset per clip (s2v_sync); features are taken at the corrected time.
Inference is numpy only (AudioMouthModel).
"""
import numpy as np

from mouth_model import CLASSES, SIL, UNK, frame_labels, onehot, windows

FPS = 25
SR = 16000
N_MELS = 80


def mel_frames(wav, n_frames, offset_frames=0.0):
    """wav float32 16 kHz -> [n_frames, 80] log-mel, frame k = audio time (k + offset) / 25 s (40 ms average)."""
    import librosa

    S = librosa.feature.melspectrogram(y=wav.astype(np.float32), sr=SR, n_fft=512, hop_length=160, win_length=400,
                                       n_mels=N_MELS, fmin=50, fmax=7600, power=2.0)
    L = np.log(S + 1e-6).T  # [hops, 80] at 100 Hz
    out = np.full((n_frames, N_MELS), np.log(1e-6), np.float32)
    for k in range(n_frames):
        a = int(round((k + offset_frames) * 4))
        if 0 <= a and a + 4 <= len(L):
            out[k] = L[a:a + 4].mean(0)
    return out


def mel_windows(M, Wa):
    pad = np.concatenate([np.repeat(M[:1], Wa, 0), M, np.repeat(M[-1:], Wa, 0)])
    return np.stack([pad[i:i + len(M)] for i in range(2 * Wa + 1)], 1).reshape(len(M), -1)


def features(M, lab, Wa, Wp, mstat):
    xa = (mel_windows(M, Wa) - mstat[0]) / mstat[1]
    xp = onehot(windows(np.where(lab == SIL, UNK, lab), Wp))
    return np.concatenate([xa, xp], 1).astype(np.float32)


class AudioMouthModel:
    def __init__(self, path, teacher):
        d = np.load(path)
        self.Wa, self.Wp = int(d["Wa"]), int(d["Wp"])
        self.mstat = d["mstat"]
        self.layers = [(d[f"W{i}"], d[f"b{i}"]) for i in range(int(d["n_layers"]))]
        ti = list(d["teachers"]).index(teacher)
        self.bias = d["bias"][ti]
        self.zs = d["z_std"]
        self.P, self.mu = d["P"], d["mu"]
        self.z_rest = d["z_rest"][ti]
        self.vidx = d["mouth_vidx"]
        self.gain = d["z_gain"]
        self.pm = d["z_pm"][ti]
        self.ti = ti
        self.use_units = bool(d["use_units"]) if "use_units" in d.files else False
        if self.use_units:
            self.utab, self.useg = d[f"units_tab_{teacher}"], d[f"units_seg_{teacher}"]
        self.use_knn = bool(d["use_knn"]) if "use_knn" in d.files else False
        self.kd = {k: d[k] for k in ("knn_P", "knn_mu", "knn_F", "knn_Y", "knn_L", "knn_T")} if self.use_knn else {}

    def predict_z(self, wav, timed, n_frames):
        M = mel_frames(wav, n_frames)
        lab = frame_labels(timed, n_frames)
        x = features(M, lab, self.Wa, self.Wp, self.mstat)
        for i, (Wm, b) in enumerate(self.layers):
            x = x @ Wm + b
            if i < len(self.layers) - 1:
                x = np.where(x > 0, x, 0.01 * x)
        if self.use_units:
            import units as U_

            return U_.synth(self.utab, self.useg, timed, n_frames, self.z_rest), lab
        if self.use_knn:
            return self._knn(M, lab), lab
        z = (x + self.bias) * self.zs
        return self.pm + (z - self.pm) * self.gain, lab

    def _knn(self, M, lab, k=8, pen=0.15):
        from scipy.ndimage import gaussian_filter1d

        na = (2 * self.Wa + 1) * N_MELS
        xa = ((mel_windows(M, self.Wa) - self.mstat[0][:na]) / self.mstat[1][:na])
        f = (xa - self.kd["knn_mu"]) @ self.kd["knn_P"].T
        f /= np.linalg.norm(f, axis=1, keepdims=True) + 1e-6
        mine = self.kd["knn_T"] == self.ti
        Fm, Ym, Lm = self.kd["knn_F"][mine], self.kd["knn_Y"][mine], self.kd["knn_L"][mine]
        out = np.zeros((len(M), Ym.shape[1]), np.float32)
        for i0 in range(0, len(M), 512):
            d = 1 - f[i0:i0 + 512] @ Fm.T + pen * (lab[i0:i0 + 512, None] != Lm[None])
            nn = np.argsort(d, 1)[:, :k]
            w = 1 / (np.take_along_axis(d, nn, 1) + 0.05)
            out[i0:i0 + 512] = (Ym[nn] * w[..., None]).sum(1) / w.sum(1, keepdims=True)
        return gaussian_filter1d(out, 1.0, axis=0)

    def geometry(self, z):
        return (self.mu + z @ self.P).reshape(len(z), -1, 3)


def train(clips, base_npz, out_npz, Wa=6, Wp=7, epochs=40, hidden=256, log=print, seed=0):
    """clips: [{teacher, name, z [n,K] (25 fps), lab [n], mel [n,80], hold (bool)}]."""
    import torch

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    base = np.load(base_npz)
    teachers = sorted({c["teacher"] for c in clips})
    K = clips[0]["z"].shape[1]
    allM = np.concatenate([c["mel"] for c in clips if not c["hold"]])
    mw = mel_windows(allM, Wa)
    mstat = np.stack([mw.mean(0), mw.std(0) + 1e-3]).astype(np.float32)
    X, Y, T_, H, C, L = [], [], [], [], [], []
    for ci, c in enumerate(clips):
        x = features(c["mel"], c["lab"], Wa, Wp, mstat)
        ok = c["lab"] != UNK  # speech and pauses inside the clip (pauses are real rest mouths here)
        X.append(x[ok])
        Y.append(c["z"][ok])
        T_.append(np.full(ok.sum(), teachers.index(c["teacher"])))
        H.append(np.full(ok.sum(), c["hold"]))
        C.append(np.full(ok.sum(), ci))
        L.append(c["lab"][ok])
    X, Y, T_, H, C, L = map(np.concatenate, (X, Y, T_, H, C, L))
    zs = Y[~H].std(0) + 1e-9
    net = torch.nn.Sequential(torch.nn.Dropout(0.1), torch.nn.Linear(X.shape[1], hidden), torch.nn.LeakyReLU(0.01),
                              torch.nn.Dropout(0.2), torch.nn.Linear(hidden, hidden), torch.nn.LeakyReLU(0.01),
                              torch.nn.Linear(hidden, K))
    bias = torch.nn.Parameter(torch.zeros(len(teachers), K))
    opt = torch.optim.AdamW(list(net.parameters()) + [bias], lr=1e-3, weight_decay=1e-3)
    tr = np.nonzero(~H)[0]
    Xt, Yt, Tt = torch.from_numpy(X), torch.from_numpy((Y / zs).astype(np.float32)), torch.from_numpy(T_)
    bs = 256
    hist = []
    best = (-1e9, -1, [p_.detach().clone() for p_ in net.parameters()], bias.detach().clone())

    def predict(idx):
        net.eval()
        with torch.no_grad():
            p = (net(Xt[idx]) + bias[Tt[idx]]).numpy() * zs
        net.train()
        return p

    def r2_within(p, y, cids):
        p, y = p.copy(), y.copy()
        for c in np.unique(cids):
            m = cids == c
            p[m] -= p[m].mean(0)
            y[m] -= y[m].mean(0)
        return float(1 - ((p - y) ** 2).sum() / max(1e-12, (y ** 2).sum())), p, y

    for ep in range(epochs):
        perm = rng.permutation(tr)
        for i in range(0, len(perm), bs):
            b = torch.from_numpy(perm[i:i + bs])
            loss = ((net(Xt[b]) + bias[Tt[b]] - Yt[b]) ** 2).mean()
            opt.zero_grad()
            loss.backward()
            opt.step()
        if ep % 2 == 1 or ep == epochs - 1:
            te = np.nonzero(H)[0]
            r2, _, _ = r2_within(predict(te), Y[te], C[te])
            hist.append([ep, round(float(loss), 4), round(r2, 4)])
            log(f"audio model epoch {ep} loss {float(loss):.4f} held-out within-clip R2 {r2:.4f}")
            if r2 > best[0]:  # early stopping on the held-out clips (small data: it overfits after ~10 epochs)
                best = (r2, ep, [p_.detach().clone() for p_ in net.parameters()], bias.detach().clone())
    with torch.no_grad():
        for p_, q_ in zip(net.parameters(), best[2]):
            p_.copy_(q_)
        bias.copy_(best[3])
    te = np.nonzero(H)[0]
    r2, pc, yc = r2_within(predict(te), Y[te], C[te])
    corr = [round(float(np.corrcoef(pc[:, k], yc[:, k])[0, 1]), 3) for k in range(4)]
    ptr = predict(tr)
    _, pctr, yctr = r2_within(ptr, Y[tr], C[tr])
    gain = np.clip(yctr.std(0) / np.maximum(pctr.std(0), 1e-9), 1.0, 2.0)
    r2g = float(1 - ((pc * gain - yc) ** 2).sum() / max(1e-12, (yc ** 2).sum()))
    # example-based alternative (same voice at run time): PCA-64 of the mel window, k nearest training frames of
    # the same teacher, a penalty when their centre phoneme differs; chosen when it beats the MLP on held-out clips
    na = (2 * Wa + 1) * N_MELS
    Xa = X[:, :na]
    mu_a = Xa[tr].mean(0)
    _, _, Vt = np.linalg.svd(Xa[tr] - mu_a, full_matrices=False)
    Pk = Vt[:64].astype(np.float32)
    F = ((Xa - mu_a) @ Pk.T).astype(np.float32)
    F /= np.linalg.norm(F, axis=1, keepdims=True) + 1e-6

    def knn(idx, k=8, pen=0.15):
        out = np.zeros((len(idx), K), np.float32)
        for i0 in range(0, len(idx), 512):
            q = idx[i0:i0 + 512]
            d = 1 - F[q] @ F[tr].T  # cosine distance
            d = d + pen * (L[q][:, None] != L[tr][None]) + 10 * (T_[q][:, None] != T_[tr][None])
            nn = np.argsort(d, 1)[:, :k]
            w = 1 / (np.take_along_axis(d, nn, 1) + 0.05)
            out[i0:i0 + 512] = (Y[tr][nn] * w[..., None]).sum(1) / w.sum(1, keepdims=True)
        return out

    from scipy.ndimage import gaussian_filter1d

    pk = knn(te)
    for c in np.unique(C[te]):
        m_ = C[te] == c
        pk[m_] = gaussian_filter1d(pk[m_], 1.0, axis=0)
    r2k, _, _ = r2_within(pk, Y[te], C[te])
    use_knn = r2k > r2
    # unit selection from the teacher's own clips (units.py), evaluated on the held-out clips
    import units as U_

    unit_tabs, r2u_parts = {}, []
    for ti, tname in enumerate(teachers):
        src = [u for ci, c in enumerate(clips) if c["teacher"] == tname and not c["hold"]
               for u in U_.units_from(c["z"], c["timed"], ci)]
        tab, seg = U_.pack(src)
        unit_tabs[tname] = (tab, seg)
        zr = Y[(T_ == ti) & (L == SIL)].mean(0) if ((T_ == ti) & (L == SIL)).sum() > 10 else Y[T_ == ti].mean(0)
        for ci, c in enumerate(clips):
            if c["teacher"] == tname and c["hold"]:
                zs_ = U_.synth(tab, seg, c["timed"], len(c["z"]), zr)
                ok = c["lab"] != UNK
                r2u_parts.append((zs_[ok], c["z"][ok]))
    pu = np.concatenate([a_ - a_.mean(0) for a_, _ in r2u_parts])
    yu = np.concatenate([b_ - b_.mean(0) for _, b_ in r2u_parts])
    r2u = float(1 - ((pu - yu) ** 2).sum() / max(1e-12, (yu ** 2).sum()))
    log(f"held-out within-clip R2: MLP {r2:.3f}, kNN {r2k:.3f}, unit selection {r2u:.3f}")
    use_units = r2u > max(r2, r2k)
    z_rest = np.stack([Y[(T_ == ti) & (L == SIL)].mean(0) if ((T_ == ti) & (L == SIL)).sum() > 10 else
                       Y[T_ == ti].mean(0) for ti in range(len(teachers))])
    z_pm = np.stack([ptr[T_[tr] == ti].mean(0) for ti in range(len(teachers))])
    lin = [m for m in net if isinstance(m, torch.nn.Linear)]
    exp = {f"W{i}": l_.weight.detach().numpy().T.astype(np.float32) for i, l_ in enumerate(lin)}
    exp.update({f"b{i}": l_.bias.detach().numpy().astype(np.float32) for i, l_ in enumerate(lin)})
    np.savez(out_npz, kind=np.array("audio"), Wa=np.int64(Wa), Wp=np.int64(Wp), mstat=mstat,
             n_layers=np.int64(len(lin)), teachers=np.array(teachers), bias=bias.detach().numpy() / 1.0,
             z_std=zs.astype(np.float32), P=base["P"], mu=base["mu"], mouth_vidx=base["mouth_vidx"],
             z_rest=z_rest.astype(np.float32), z_gain=gain.astype(np.float32), z_pm=z_pm.astype(np.float32),
             classes=np.array(CLASSES), use_knn=np.bool_(use_knn), knn_P=Pk, knn_mu=mu_a.astype(np.float32),
             knn_F=F[tr], knn_Y=Y[tr].astype(np.float32), knn_L=L[tr], knn_T=T_[tr], use_units=np.bool_(use_units),
             **{f"units_tab_{tn}": unit_tabs[tn][0] for tn in teachers},
             **{f"units_seg_{tn}": unit_tabs[tn][1] for tn in teachers}, **exp)
    return {"frames_train": int((~H).sum()), "frames_heldout": int(H.sum()), "heldout_R2_within": round(r2, 4), "heldout_R2_within_knn": round(r2k, 4), "heldout_R2_within_units": round(r2u, 4),
            "use_units": bool(use_units),
            "use_knn": bool(use_knn),
            "heldout_R2_within_gain": round(r2g, 4), "heldout_corr_pc1_4": corr, "z_gain": gain.round(2).tolist(),
            "hist": hist, "best_epoch": best[1], "teachers": teachers}


def train_big(lrw, s2v, base_npz, out_npz, Wa=6, Wp=7, epochs_lrw=8, epochs_ft=24, hidden=384, log=print, seed=0):
    """Audio(+phoneme) -> mouth MLP pre-trained on LRW-AR (many MSA speakers, 350k frames, per-clip bias), then
    fine-tuned on the teachers' S2V clips (per-teacher bias), early-stopped on the held-out S2V clips.
    lrw / s2v: lists of {z [n,K], lab [n], mel [n,80], split|hold, teacher}."""
    import torch

    torch.manual_seed(seed)
    torch.set_num_threads(8)
    rng = np.random.default_rng(seed)
    base = np.load(base_npz)
    K = lrw[0]["z"].shape[1]
    samp = np.concatenate([c["mel"] for c in lrw[::20]])
    mw = mel_windows(samp, Wa)
    mstat = np.stack([mw.mean(0), mw.std(0) + 1e-3]).astype(np.float32)

    def build(clips, keep_unk=False):
        X, Y, C = [], [], []
        for ci, c in enumerate(clips):
            x = features(c["mel"], c["lab"], Wa, Wp, mstat)
            ok = np.ones(len(x), bool) if keep_unk else (c["lab"] != UNK)
            X.append(x[ok])
            Y.append(c["z"][ok])
            C.append(np.full(ok.sum(), ci))
        return np.concatenate(X), np.concatenate(Y).astype(np.float32), np.concatenate(C)

    def r2w(p, y, cids):
        p, y = p.copy(), y.copy()
        for c in np.unique(cids):
            m = cids == c
            p[m] -= p[m].mean(0)
            y[m] -= y[m].mean(0)
        return float(1 - ((p - y) ** 2).sum() / max(1e-12, (y ** 2).sum()))

    # LRW-AR: every frame of the clip has audio (the word labels only cover the target word)
    Xl, Yl, Cl = build(lrw, keep_unk=True)
    te_l = np.isin(Cl, [i for i, c in enumerate(lrw) if c["split"] == "test"])
    zs = Yl[~te_l].std(0) + 1e-9
    net = torch.nn.Sequential(torch.nn.Dropout(0.1), torch.nn.Linear(Xl.shape[1], hidden), torch.nn.LeakyReLU(0.01),
                              torch.nn.Dropout(0.1), torch.nn.Linear(hidden, hidden), torch.nn.LeakyReLU(0.01),
                              torch.nn.Linear(hidden, K))
    cb = torch.nn.Embedding(len(lrw), K)
    torch.nn.init.zeros_(cb.weight)
    opt = torch.optim.Adam(list(net.parameters()) + list(cb.parameters()), lr=1e-3)
    Xt, Yt, Ct = torch.from_numpy(Xl), torch.from_numpy(Yl / zs), torch.from_numpy(Cl)
    tr = np.nonzero(~te_l)[0]

    def pred(Xa, idx, bias=None):
        net.eval()
        with torch.no_grad():
            out = []
            for i in range(0, len(idx), 8192):
                b = torch.from_numpy(idx[i:i + 8192])
                o = net(Xa[b])
                out.append((o + bias[b] if bias is not None else o).numpy())
        net.train()
        return np.concatenate(out) * zs

    hist = []
    for ep in range(epochs_lrw):
        perm = rng.permutation(tr)
        for i in range(0, len(perm), 1024):
            b = torch.from_numpy(perm[i:i + 1024])
            loss = ((net(Xt[b]) + cb(Ct[b]) - Yt[b]) ** 2).mean() + 1e-2 * (cb(Ct[b]) ** 2).mean()
            opt.zero_grad()
            loss.backward()
            opt.step()
        te = np.nonzero(te_l)[0]
        r2 = r2w(pred(Xt, te), Yl[te], Cl[te])
        hist.append(["lrw", ep, round(float(loss), 4), round(r2, 4)])
        log(f"LRW-AR audio model epoch {ep}: test within-clip R2 {r2:.4f}")
    r2_lrw = hist[-1][3]
    # fine-tune on the teachers' S2V clips
    teachers = sorted({c["teacher"] for c in s2v})
    Xs, Ys, Cs = build(s2v)
    Ts = np.concatenate([np.full((c["lab"] != UNK).sum(), teachers.index(c["teacher"])) for c in s2v])
    Hs = np.concatenate([np.full((c["lab"] != UNK).sum(), c["hold"]) for c in s2v])
    Ls = np.concatenate([c["lab"][c["lab"] != UNK] for c in s2v])
    tb = torch.nn.Parameter(torch.zeros(len(teachers), K))
    Xst, Yst, Tst = torch.from_numpy(Xs), torch.from_numpy(Ys / zs), torch.from_numpy(Ts)
    trs, tes = np.nonzero(~Hs)[0], np.nonzero(Hs)[0]
    r2_before = r2w(pred(Xst, tes), Ys[tes], Cs[tes])
    opt2 = torch.optim.Adam(list(net.parameters()) + [tb], lr=3e-4)
    best = (r2_before, -1, [p.detach().clone() for p in net.parameters()], tb.detach().clone())
    for ep in range(epochs_ft):
        perm = rng.permutation(trs)
        for i in range(0, len(perm), 256):
            b = torch.from_numpy(perm[i:i + 256])
            loss = ((net(Xst[b]) + tb[Tst[b]] - Yst[b]) ** 2).mean()
            opt2.zero_grad()
            loss.backward()
            opt2.step()
        r2 = r2w(pred(Xst, tes), Ys[tes], Cs[tes])
        hist.append(["s2v", ep, round(float(loss), 4), round(r2, 4)])
        if r2 > best[0]:
            best = (r2, ep, [p.detach().clone() for p in net.parameters()], tb.detach().clone())
    with torch.no_grad():
        for p, q in zip(net.parameters(), best[2]):
            p.copy_(q)
        tb.copy_(best[3])
    log(f"S2V held-out within-clip R2: LRW-AR model {r2_before:.4f} -> fine-tuned {best[0]:.4f} (epoch {best[1]})")
    ptr = pred(Xst, trs) + tb.detach().numpy()[Ts[trs]] * zs
    z_pm = np.stack([ptr[Ts[trs] == ti].mean(0) for ti in range(len(teachers))])
    z_rest = np.stack([Ys[(Ts == ti) & (Ls == SIL)].mean(0) if ((Ts == ti) & (Ls == SIL)).sum() > 10 else
                       Ys[Ts == ti].mean(0) for ti in range(len(teachers))])
    lin = [m for m in net if isinstance(m, torch.nn.Linear)]
    exp = {f"W{i}": l_.weight.detach().numpy().T.astype(np.float32) for i, l_ in enumerate(lin)}
    exp.update({f"b{i}": l_.bias.detach().numpy().astype(np.float32) for i, l_ in enumerate(lin)})
    np.savez(out_npz, kind=np.array("audio"), Wa=np.int64(Wa), Wp=np.int64(Wp), mstat=mstat,
             n_layers=np.int64(len(lin)), teachers=np.array(teachers), bias=tb.detach().numpy(),
             z_std=zs.astype(np.float32), P=base["P"], mu=base["mu"], mouth_vidx=base["mouth_vidx"],
             z_rest=z_rest.astype(np.float32), z_gain=np.ones(K, np.float32), z_pm=z_pm.astype(np.float32),
             classes=np.array(CLASSES), use_knn=np.bool_(False), use_units=np.bool_(False), **exp)
    return {"lrw_frames": int(len(Xl)), "lrw_test_R2_within": r2_lrw, "s2v_heldout_R2_lrw_model": round(r2_before, 4),
            "s2v_heldout_R2_finetuned": round(best[0], 4), "best_epoch": best[1], "hist": hist}
