"""Drive v4: timed Arabic phonemes -> LRW-AR mouth model (FLAME space) -> this teacher's own expression space ->
RGBAvatar frames. Runs as a subprocess with cwd /opt/RGBAvatar (uses rgba_tool's FLAME, renderer, compositing).

    python render_v2.py --data EXPORT --seq SEQ --model MODEL_DIR --mouth mouth_model.npz --phonemes P.json
                        --wav W.wav --out STEM --ref IDX --variants '[{"name":"g10","gain":1.0,"lam":0.05}]'

Teacher mapping (one linear solve per frame, closed form):
  x = expression (100) + jaw pitch, A = FLAME geometry per unit x (rgba_tool.geometry_basis),
  min  |A_mouth (x - x_ref) - d_mouth|^2 + |A_eyes (x - x_ref) - d_blink|^2 + w_r |A_rest (x - x_ref)|^2
       + lam_eff (x - x_ref)^T S^-1 (x - x_ref)
  d_mouth = gain * (G(z_t) - G(z_rest)) from the mouth model; S = covariance of this teacher's tracked frames, so the
  solution stays inside the space the head was trained on. d_blink from LAM's ARKit eyeBlink shapes.
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, "/opt/enara")
sys.path.insert(0, "/opt/enara/v2")
sys.path.insert(0, "/opt/RGBAvatar")
import rgba_tool as RT  # noqa: E402
from mouth_model import CIDX, MouthModel, drive_z  # noqa: E402

FPS = 25


def teacher_solver(fm, data, x_ref, mouth_vidx, eye_vidx, face_vidx, lam=0.05, w_rest=0.3, w_eye=1.0):
    A, V = RT.geometry_basis(fm)
    A = A.numpy()  # [3V, 101]
    js = json.loads((Path(data) / "transforms_train.json").read_text())
    p = RT.load_params(data, js["frames"])
    X = np.concatenate([p["expr"], p["jaw_pose"][:, :1]], 1).astype(np.float64)
    ok = np.isfinite(X).all(1) & (np.abs(X).max(1) < 20)  # v1 f had broken frames (NaN / exploded)
    X = X[ok]
    print(json.dumps({"teacher_frames_used": int(ok.sum()), "dropped_nonfinite": int((~ok).sum())}), flush=True)
    rows = lambda v: (np.asarray(v)[:, None] * 3 + np.arange(3)[None]).reshape(-1)  # noqa: E731
    Am, Ae = A[rows(mouth_vidx)], A[rows(eye_vidx)]
    rest = np.setdiff1d(np.setdiff1d(face_vidx, mouth_vidx), eye_vidx)
    Ar = A[rows(rest)]
    # all linear algebra in torch float64: numpy's LAPACK gave corrupted results in this process (torch + CUDA
    # extensions loaded; seen as NaN / a failed self-check), torch's own is fine
    tt = lambda a_: torch.as_tensor(np.asarray(a_), dtype=torch.float64)  # noqa: E731
    Xt, Amt, Aet, Art = tt(X), tt(Am), tt(Ae), tt(Ar)
    mu_t = Xt.mean(0)
    D = Xt - mu_t
    S = D.T @ D / max(1, len(X) - 1)
    ev, U = torch.linalg.eigh(0.5 * (S + S.T))
    ev = torch.clamp(ev, min=1e-3 * max(float(ev.max()), 1e-12))
    top = torch.argsort(ev, descending=True)[:10]
    lam_eff = lam * float(torch.stack([((Amt @ U[:, k]) ** 2).sum() * ev[k] for k in top]).mean())
    Si = (U / ev) @ U.T
    H = Amt.T @ Amt + w_eye * Aet.T @ Aet + w_rest * Art.T @ Art + lam_eff * Si
    Hi = torch.linalg.inv(0.5 * (H + H.T))
    xr = tt(x_ref)
    dm = torch.sqrt(torch.clamp(((D @ Si) * D).sum(1), min=0)).numpy()
    diag = {"X_rows": int(len(X)), "S_cond": float(ev.max() / ev.min()), "A_finite": bool(np.isfinite(A).all()),
            "Hi_finite": bool(torch.isfinite(Hi).all()), "x_ref_finite": bool(np.isfinite(x_ref).all()),
            "lam_eff": lam_eff, "maha_self_p50": float(np.median(dm))}
    print(json.dumps({"solver": diag}), flush=True)
    if diag["maha_self_p50"] > 30 or not (diag["A_finite"] and diag["Hi_finite"] and diag["x_ref_finite"]):
        raise RuntimeError(f"teacher solver failed its self-check: {diag}")

    def solve(d_mouth, d_eye):
        """d_mouth [T, Mm, 3], d_eye [T, Me, 3] -> x [T, 101]"""
        rhs = tt(d_mouth.reshape(len(d_mouth), -1)) @ Amt + w_eye * tt(d_eye.reshape(len(d_eye), -1)) @ Aet
        return (xr[None] + rhs @ Hi.T).numpy()

    def maha(x):
        Dx = tt(x) - mu_t
        return torch.sqrt(torch.clamp(((Dx @ Si) * Dx).sum(1), min=0)).numpy()

    def fit_err(x, d_mouth):
        pred = ((tt(x) - xr[None]) @ Amt.T).numpy()
        return np.linalg.norm(pred - d_mouth.reshape(len(x), -1), axis=1) / np.maximum(
            np.linalg.norm(d_mouth.reshape(len(x), -1), axis=1), 1e-9)

    return solve, {"maha_teacher_p50_p99": [round(float(np.percentile(dm, q)), 2) for q in (50, 99)], "diag": diag,
                   "lam_eff": lam_eff, "maha": maha, "fit_err": fit_err, "X": X}


def main():
    ap = argparse.ArgumentParser()
    for k in ("data", "seq", "model", "mouth", "phonemes", "wav", "out", "variants", "flame_plain", "arkit_bs", "z_npz", "g_npz"):
        ap.add_argument(f"--{k}", default="")
    ap.add_argument("--ref", type=int, default=0)
    ap.add_argument("--teacher", default="f")
    ap.add_argument("--size", type=int, default=720)
    ap.add_argument("--gate", type=int, default=0)
    ap.add_argument("--no_motion", type=int, default=0)  # the body/motion engine owns the head rotation
    ap.add_argument("--fps_out", type=int, default=0)  # also write the FLAME track resampled to this rate
    a = ap.parse_args()
    from scipy.spatial.transform import Rotation as Rot

    sys.path.insert(0, "/opt/enara")
    from head_driver import gentle_blinks, head_motion, IDX  # noqa: F401

    fp = np.load(a.flame_plain)
    ph = json.loads(Path(a.phonemes).read_text())
    timed = ph["timed"]
    T = int(np.ceil(ph["audio_s"] * FPS))
    if a.g_npz:  # precomputed mouth displacement (e.g. Audio2Expression's ARKit weights on the ARKit-FLAME shapes)
        gz = np.load(a.g_npz)
        G = gz["G"].astype(np.float64)[:T]
        if len(G) < T:
            G = np.concatenate([G, np.repeat(G[-1:], T - len(G), 0)])
        lab = np.full(T, 0)
        mm = None
    elif "kind" in np.load(a.mouth).files:  # audio + phoneme model learned on the teachers' own S2V clips
        # z comes precomputed from the CPU image (librosa/numba in this process corrupted the LAPACK results)
        from teacher_audio import AudioMouthModel

        mm = AudioMouthModel(a.mouth, a.teacher)
        zf = np.load(a.z_npz)
        z, lab = zf["z"].astype(np.float64), zf["lab"]
        assert len(z) == T, (len(z), T)
    else:
        mm = MouthModel(a.mouth)
        z, lab = drive_z(mm, timed, T)
    if mm is not None:
        z_rest = mm.z_rest[None]
        G = mm.geometry(z) - mm.geometry(z_rest)  # [T, Mm, 3] displacement from rest
        mvidx = mm.vidx
    else:
        z = np.zeros((T, 1))
        mvidx = fp["mouth_vidx"]
    js = json.loads((Path(a.data) / "transforms.json").read_text())
    ref = [f for f in js["frames"] if f["timestep_index"] == a.ref][0]
    base = RT.load_params(a.data, [ref])
    x_ref = np.concatenate([base["expr"][0], base["jaw_pose"][0, :1]]).astype(np.float64)
    fm = RT.flame_model()
    eye_v = fp["eye_vidx"]
    ark = np.load(a.arkit_bs).astype(np.float64)[:, :5023]  # [52, V, 3]
    blink_shape = ark[8][eye_v] + ark[9][eye_v]
    blink = gentle_blinks(T, fps=FPS)
    d_eye = blink[:, None, None] * blink_shape[None]
    # head motion as in v1 (yaw/pitch sinusoids, pitch nods with the jaw envelope)
    jaw_proxy = np.zeros((T, 52), np.float32)
    jaw_proxy[:, IDX["jawOpen"]] = np.clip(np.linalg.norm(G.reshape(T, -1), axis=1) / 0.02, 0, 1)
    yaw, pitch = head_motion(jaw_proxy, fps=FPS)
    if a.no_motion:
        yaw, pitch = yaw * 0, pitch * 0
    r0 = Rot.from_rotvec(base["neck_pose"][0])
    neck = np.stack([(Rot.from_euler("yx", [yaw[i], pitch[i]]) * r0).as_rotvec() for i in range(T)]).astype(np.float32)
    cam = RT.cams_from_json(js)
    gm = RT.load_model(a.model, fm)
    render_fn = RT.render
    if a.gate:  # v2 heads: teeth only where their triangles are visible
        import nvdiffrast.torch as dr
        from train_v2 import _faces_sets, gated_render

        glctx = dr.RasterizeCudaContext()
        teeth_f, _ = _faces_sets(gm.template_faces.cuda(), fp["lips_vidx"])
        render_fn = lambda g_, c_, v_, e_: gated_render(g_, c_, v_, e_, glctx, teeth_f)  # noqa: E731
    plate, pa, pf = RT._plate(a.seq, a.data, a.ref)
    bg = RT._bg(a.seq)
    if a.size == 0:  # v2 heads: the fitted background surface of the S2V matte has a dark band; use its median grey
        bg = np.broadcast_to(np.median(bg.reshape(-1, 3), 0), bg.shape).copy()
    W, H = cam["w"], cam["h"]
    variants = json.loads(a.variants)
    results = {"frames": T, "seconds": round(T / FPS, 2)}
    solvers = {}
    # stills: frames at the centre of chosen phonemes
    picks = {}
    for name, cls in (("open", ["aː", "a", "aːˤ"]), ("round", ["uː", "u", "w"]), ("spread", ["iː", "i"]),
                      ("closed", ["m", "b"]), ("labiodental", ["f"])):
        idx = [i for i in range(T) if lab[i] in [CIDX[c] for c in cls]]
        if idx:
            picks[name] = idx[len(idx) // 2]
    for v in variants:
        key = v.get("lam", 0.05)
        if key not in solvers:
            solvers[key] = teacher_solver(fm, a.data, x_ref, mvidx, eye_v, fp["face_vidx"], lam=key)
        solve, info = solvers[key]
        k_sh = int(round(v.get("shift", 0.0) * FPS))  # + = mouth later (the scorer's offset convention)
        Gv = G if k_sh == 0 else (np.concatenate([np.repeat(G[:1], k_sh, 0), G[:-k_sh]]) if k_sh > 0 else
                                  np.concatenate([G[-k_sh:], np.repeat(G[-1:], -k_sh, 0)]))
        d_m = v.get("gain", 1.0) * Gv
        if not np.isfinite(d_m).all():
            raise RuntimeError(f"mouth targets not finite: {int((~np.isfinite(d_m)).sum())} values; z finite "
                               f"{bool(np.isfinite(z).all())}")
        x = solve(d_m, d_eye)
        if v.get("clip"):  # every coordinate inside the teacher's own tracked range (p0.5..p99.5)
            Xt_ = info["X"]
            x = np.clip(x, np.percentile(Xt_, 0.5, 0), np.percentile(Xt_, 99.5, 0))
        expr = x[:, :100].astype(np.float32)
        jaw = np.repeat(base["jaw_pose"], T, 0).astype(np.float32)
        jaw[:, 0] = np.maximum(0.0, x[:, 100])
        mh = info["maha"](x)
        fe = info["fit_err"](x, d_m)
        speech = np.linalg.norm(d_m.reshape(T, -1), axis=1) > 1e-4
        res = {"jaw_max_rad": round(float(jaw[:, 0].max()), 3), "expr_abs_max": round(float(np.abs(expr).max()), 2),
               "maha_p50_p99_max": [round(float(np.percentile(mh, q)), 2) for q in (50, 99, 100)],
               "teacher_maha_p50_p99": info["maha_teacher_p50_p99"], "solver": info["diag"],
               "mouth_fit_rel_err_median": round(float(np.median(fe[speech])), 3) if speech.any() else None,
               "mouth_disp_mm_p95": round(float(np.percentile(np.linalg.norm(d_m, axis=2).max(1), 95) * 1000), 2)}
        p = {"translation": np.repeat(base["translation"], T, 0), "rotation": np.repeat(base["rotation"], T, 0),
             "neck_pose": neck, "jaw_pose": jaw, "eyes_pose": np.repeat(base["eyes_pose"], T, 0), "expr": expr,
             "shape": base["shape"], "static_offset": base["static_offset"]}
        stem = f"{a.out}_{v['name']}"
        ff = RT._ffmpeg(stem + ".mp4", FPS, (W, H), wav=a.wav, scale=(f"{a.size}:{a.size}" if a.size else None))
        keep = {}
        for i0 in range(0, T, 10):
            idx = list(range(i0, min(T, i0 + 10)))
            sub = {k: (vv[idx] if k not in ("shape", "static_offset") else vv) for k, vv in p.items()}
            verts = RT.flame_verts(fm, sub)
            rgb, al = render_fn(gm, cam, verts, sub["expr"])
            for j, i in enumerate(idx):
                c = RT.composite(rgb[j], al[j], plate, pa, pf, bg)
                ff.stdin.write(c.tobytes())
                for lab_, fi in picks.items():
                    if fi == i:
                        keep[lab_] = c
        ff.stdin.close()
        if ff.wait() != 0:
            raise RuntimeError("ffmpeg failed")
        from PIL import Image

        for lab_, c in keep.items():
            im_ = Image.fromarray(c)
            (im_.resize((a.size, a.size), Image.LANCZOS) if a.size else im_).save(f"{stem}_still_{lab_}.png")
        np.savez(f"{stem}_params.npz", expr=expr, jaw=jaw, neck=neck, z=z.astype(np.float32), lab=lab)
        if a.fps_out:  # FLAME expression + jaw on the caller's clock (e.g. 30 fps motion), no head rotation
            n_out = int(round(T / FPS * a.fps_out))
            tq = (np.arange(n_out)) / a.fps_out
            ts = np.arange(T) / FPS
            rs = lambda y: np.stack([np.interp(tq, ts, y[:, k]) for k in range(y.shape[1])], 1).astype(np.float32)  # noqa: E731
            np.savez(f"{stem}_flame{a.fps_out}.npz", expr=rs(expr), jaw_pose=rs(jaw), fps=np.int64(a.fps_out),
                     note=np.array("FLAME 2023 expression (100) + jaw_pose (axis-angle) per frame; t = i / fps on "
                                   "the audio clock; no head rotation (the motion engine owns neck/global)"))
        results[v["name"]] = res
        print(json.dumps({v["name"]: res}), flush=True)
    results["stills"] = picks
    print(json.dumps(results))


if __name__ == "__main__":
    main()
