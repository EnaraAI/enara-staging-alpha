"""fast2 head driver for a packaged head (/final/<t>/ in avatar-head-work: tracked.npz + ref.npz), no export folder.

Same maths as avatar-head v2 render_v2.py (teacher_solver, read only there): Audio2Expression mouth displacement
G [T25, Mm, 3] -> per-frame closed-form solve for FLAME expression (100) + jaw pitch with a Mahalanobis prior from the
teacher's tracked frames, gentle blinks on the eyes -> resampled to 30 fps. No head rotation (the body owns it).

    python drive_fast2.py --tracked T.npz --ref R.npz --g G.npz --flame_plain F.npz --arkit_bs A.npy --out flame30.npz
(cwd /opt/RGBAvatar)
"""
import argparse
import json
import sys

import numpy as np
import torch

sys.path[:0] = ["/opt/enara", "/opt/enara/v2", "/opt/RGBAvatar"]
import rgba_tool as RT  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    for k in ("tracked", "ref", "g", "flame_plain", "arkit_bs", "out"):
        ap.add_argument(f"--{k}", required=True)
    ap.add_argument("--lam", type=float, default=0.05)
    ap.add_argument("--gain", type=float, default=1.0)
    ap.add_argument("--w_rest", type=float, default=0.3)
    ap.add_argument("--w_eye", type=float, default=1.0)
    ap.add_argument("--clip", type=int, default=1)  # each coordinate inside the tracked p0.5..p99.5 (HEAD_V2)
    ap.add_argument("--phonemes", default="")  # optional MMS phoneme times: the mouth goes to rest in pauses
    a = ap.parse_args()
    from head_driver import gentle_blinks

    tr, ref = np.load(a.tracked), np.load(a.ref)
    jaw_key = "jaw_pose" if "jaw_pose" in tr.files else "jaw"
    X = np.concatenate([tr["expr"].reshape(len(tr["expr"]), -1)[:, :100], tr[jaw_key].reshape(len(tr[jaw_key]), -1)[:, :1]], 1)
    X = X[np.isfinite(X).all(1) & (np.abs(X).max(1) < 20)].astype(np.float64)
    rj = ref["jaw_pose"] if "jaw_pose" in ref.files else ref["jaw"]
    x_ref = np.concatenate([ref["expr"].reshape(-1)[:100], rj.reshape(-1)[:1]]).astype(np.float64)
    fp = np.load(a.flame_plain)
    G = np.load(a.g)["G"].astype(np.float64) * a.gain
    T = len(G)
    fm = RT.flame_model()
    A, _ = RT.geometry_basis(fm)
    A = A.numpy()
    rows = lambda v: (np.asarray(v)[:, None] * 3 + np.arange(3)[None]).reshape(-1)  # noqa: E731
    mv, ev_, fv = fp["mouth_vidx"], fp["eye_vidx"], fp["face_vidx"]
    rest = np.setdiff1d(np.setdiff1d(fv, mv), ev_)
    tt = lambda x: torch.as_tensor(np.asarray(x), dtype=torch.float64)  # noqa: E731
    Am, Ae, Ar, Xt = tt(A[rows(mv)]), tt(A[rows(ev_)]), tt(A[rows(rest)]), tt(X)
    D = Xt - Xt.mean(0)
    S = D.T @ D / max(1, len(X) - 1)
    ev, U = torch.linalg.eigh(0.5 * (S + S.T))
    ev = torch.clamp(ev, min=1e-3 * max(float(ev.max()), 1e-12))
    top = torch.argsort(ev, descending=True)[:10]
    lam_eff = a.lam * float(torch.stack([((Am @ U[:, k]) ** 2).sum() * ev[k] for k in top]).mean())
    Si = (U / ev) @ U.T
    H = Am.T @ Am + a.w_eye * Ae.T @ Ae + a.w_rest * Ar.T @ Ar + lam_eff * Si
    Hi = torch.linalg.inv(0.5 * (H + H.T))
    ark = np.load(a.arkit_bs).astype(np.float64)[:, :5023]
    blink = gentle_blinks(T, fps=25)
    d_eye = blink[:, None, None] * (ark[8][ev_] + ark[9][ev_])[None]
    pause_frac = 0.0
    if a.phonemes:  # rest mouth outside the phonemes (pauses >= 120 ms), 80 ms ramps, like the text path
        tm = json.loads(open(a.phonemes).read())["timed"]
        sp = sorted((float(t0), float(t1)) for sym, t0, t1 in tm if sym not in ("_", "sil", "sp"))
        talk = np.zeros(T)
        tt25 = np.arange(T) / 25
        merged = []
        for t0, t1 in sp:
            if merged and t0 - merged[-1][1] < 0.12:
                merged[-1][1] = max(merged[-1][1], t1)
            else:
                merged.append([t0, t1])
        for t0, t1 in merged:
            talk = np.maximum(talk, np.clip(np.minimum((tt25 - (t0 - 0.08)) / 0.08, ((t1 + 0.08) - tt25) / 0.08), 0, 1))
        G = G * talk[:, None, None]
        pause_frac = float((talk < 0.5).mean())
    rhs = tt(G.reshape(T, -1)) @ Am + a.w_eye * tt(d_eye.reshape(T, -1)) @ Ae
    x = (tt(x_ref)[None] + rhs @ Hi.T).numpy()
    if a.clip:
        x = np.clip(x, np.percentile(X, 0.5, 0), np.percentile(X, 99.5, 0))
    expr = x[:, :100].astype(np.float32)
    jaw = np.repeat(rj.reshape(1, -1)[:, :3], T, 0).astype(np.float32)
    jaw[:, 0] = np.maximum(0.0, x[:, 100])
    n_out = int(round(T / 25 * 30))
    tq, ts = np.arange(n_out) / 30, np.arange(T) / 25
    rs = lambda y: np.stack([np.interp(tq, ts, y[:, k]) for k in range(y.shape[1])], 1).astype(np.float32)  # noqa: E731
    np.savez(a.out, expr=rs(expr), jaw_pose=rs(jaw), fps=np.int64(30))
    print(json.dumps({"frames25": T, "frames30": n_out, "tracked_rows": len(X), "lam_eff": lam_eff,
                      "jaw_max": float(jaw[:, 0].max()), "expr_absmax": float(np.abs(expr).max()),
                      "clip": a.clip, "pause_frac": round(pause_frac, 3)}))


if __name__ == "__main__":
    main()
