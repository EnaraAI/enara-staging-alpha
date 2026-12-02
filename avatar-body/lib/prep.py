"""Make one monocular test subject: frames, mattes, per-frame SMPL-X (Multi-HMR + DWPose [+ Panoptic 3D]) and SMPL.

Output (packed, few files): /work/bodybench/subjects/<sid>/frames.tar (images/NNNNN.jpg, masks/NNNNN.png),
fits.npz (camera, split, SMPL-X, SMPL, keypoints, novel poses), info.json, preview.png.
"""
import io
import json
import re
import sys
import tarfile
import time
from pathlib import Path

import cv2
import numpy as np
import torch

sys.path.insert(0, "/opt/enara")
from lib import body  # noqa: E402

PAN = Path("/data/datasets/panoptic")
UBC = Path("/data/datasets/ubcfashion")
CACHE = Path("/work/cache")


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# --------------------------------------------------------------------------------------------- Panoptic
def _tar_json(tp: Path, pat: str) -> dict:
    out = {}
    with tarfile.open(tp) as tf:
        for m in tf:
            if m.isfile() and m.name.endswith(".json") and pat in m.name:
                n = int(re.findall(r"(\d+)\.json$", m.name)[0])
                try:
                    out[n] = json.loads(tf.extractfile(m).read())
                except Exception:
                    pass
    return out


def pan_load(seq: str):
    s = PAN / seq
    calib = json.loads((s / f"calibration_{seq}.json").read_text())
    cams = {c["name"]: c for c in calib["cameras"] if c["type"] == "hd"}
    bodies = _tar_json(s / "hdPose3d_stage1_coco19.tar", "body3DScene")
    hands = _tar_json(s / "hdHand3d.tar", "hand") if (s / "hdHand3d.tar").exists() else {}
    return cams, bodies, hands


def cam_mats(c):
    K = np.array(c["K"], float)
    R = np.array(c["R"], float)
    t = np.array(c["t"], float).reshape(3) / 100.0  # cm -> m
    return K, R, t, np.array(c["distCoef"], float)


def to_cam(X_cm, R, t):
    return (R @ (np.asarray(X_cm, float) / 100.0).T).T + t


def pan_choose(seq, cams, bodies, views, dur_s, fps_src=29.97):
    """Pick (view, person, start frame) with the person fully in frame, facing the camera, large, unoccluded."""
    frames = sorted(bodies)
    best = None
    for v in views:
        c = cams.get(f"00_{v:02d}")
        if c is None or not (PAN / seq / f"videos/hd_shared_crf20/hd_00_{v:02d}.mp4").exists():
            continue
        K, R, t, _ = cam_mats(c)
        stats = {}
        for n in frames[::15]:
            bl = bodies[n].get("bodies", [])
            proj = {}
            for b in bl:
                j = np.array(b["joints19"], float).reshape(19, 4)
                Xc = to_cam(j[:, :3], R, t)
                if (Xc[:, 2] < 0.3).any():
                    continue
                uv = (K @ (Xc / Xc[:, 2:3]).T).T[:, :2]
                proj[b["id"]] = (uv, Xc[:, 2].mean(), j[:, 3], Xc)
            for pid, (uv, z, cf, Xc) in proj.items():
                ok = (cf > 0.1).mean() > 0.9 and (uv[:, 0] > 40).all() and (uv[:, 0] < 1880).all() \
                    and (uv[:, 1] > 20).all() and (uv[:, 1] < 1060).all()
                # facing: body forward = (lsho - rsho) x (neck - mid-hip) points to -z when facing the camera
                fwd = np.cross(Xc[3] - Xc[9], Xc[0] - Xc[2])
                facing = float(-fwd[2] / (np.linalg.norm(fwd) + 1e-9))
                h = uv[:, 1].max() - uv[:, 1].min()
                lo, hi = uv.min(0), uv.max(0)
                occl = False
                for q, (uq, zq, _, _) in proj.items():
                    if q != pid and zq < z:
                        l2, h2 = uq.min(0), uq.max(0)
                        ix = max(0, min(hi[0], h2[0]) - max(lo[0], l2[0]))
                        occl |= ix > 0.05 * (hi[0] - lo[0]) and min(hi[1], h2[1]) > max(lo[1], l2[1])
                wr = np.concatenate([Xc[5] - Xc[0], Xc[11] - Xc[0]])  # wrists relative to the neck
                stats.setdefault(pid, []).append((n, ok and facing > 0.55 and not occl, h, facing, wr))
        for pid, st in stats.items():
            arr = np.array([s[1] for s in st], float)
            hs = np.array([s[2] for s in st], float)
            fc = np.array([s[3] for s in st], float)
            wr = np.array([s[4] for s in st], float)
            win = max(1, int(dur_s * fps_src / 15))
            if len(arr) < win:
                continue
            cs = np.convolve(arr, np.ones(win), "valid") / win
            gest = np.array([wr[i:i + win].std(0).mean() for i in range(len(cs))])  # gesturing amount (m)
            sc = cs * (0.5 + np.minimum(1.0, gest / 0.08))
            i = int(sc.argmax())
            score = sc[i] * np.median(hs[i:i + win])
            if best is None or score > best[0]:
                best = (score, v, pid, st[i][0], float(cs[i]), float(np.median(hs[i:i + win])),
                        float(fc[i:i + win].mean()), float(gest[i]))
    return best


def read_frames(video: Path, idxs):
    want = set(idxs)
    cap = cv2.VideoCapture(str(video))
    out, n, last = {}, 0, max(idxs)
    while n <= last:
        ok, fr = cap.read()
        if not ok:
            break
        if n in want:
            out[n] = fr
        n += 1
    cap.release()
    return [out.get(i) for i in idxs]


# ------------------------------------------------------------------------------------------------ models
def load_multihmr(device):
    sys.path.insert(0, "/opt/LHM/engine/pose_estimation")
    from model import load_model
    return load_model(f"{body.HMF}/pose_estimate/multiHMR_896_L.pt", body.HMF, device=device)


def run_multihmr(model, rgb, K, ref2d, device):
    """rgb: HxWx3 uint8 (any aspect), K: 3x3 for rgb. ref2d: (17,3) DWPose COCO body for picking the person."""
    H, W = rgb.shape[:2]
    S = max(H, W)
    pad = np.zeros((S, S, 3), np.uint8)
    oy, ox = (S - H) // 2, (S - W) // 2
    pad[oy:oy + H, ox:ox + W] = rgb
    img = cv2.resize(pad, (896, 896), interpolation=cv2.INTER_AREA)
    s = 896 / S
    K8 = K.copy().astype(np.float32)
    K8[0, 2] += ox
    K8[1, 2] += oy
    K8[:2] *= s
    x = torch.tensor(img, device=device).permute(2, 0, 1)[None].float() / 255
    mean = torch.tensor([0.485, 0.456, 0.406], device=device).view(1, 3, 1, 1)
    std = torch.tensor([0.229, 0.224, 0.225], device=device).view(1, 3, 1, 1)
    x = (x - mean) / std
    with torch.no_grad(), torch.cuda.amp.autocast(enabled=True):
        humans = model(x, is_training=False, nms_kernel_size=3, det_thresh=0.25,
                       K=torch.tensor(K8, device=device)[None], idx=None, max_dist=None)
    if not humans:
        return None
    jmap = [body.WB_MAP[k] for k in range(5, 17)]
    best, bd = None, 1e9
    for h in humans:
        j2 = h["j2d"].float().cpu().numpy() / s - np.array([ox, oy])
        c = ref2d[5:17, 2] > 0.3
        d = np.linalg.norm(j2[jmap] - ref2d[5:17, :2], axis=1)[c].mean() if c.any() else 0
        if d < bd:
            best, bd = h, d
    h = best
    rv = h["rotvec"].float().cpu().numpy()
    return dict(go=rv[0], body=rv[1:22].reshape(-1), lh=rv[22:37].reshape(-1), rh=rv[37:52].reshape(-1),
                jaw=rv[52], betas=h["shape"].float().cpu().numpy()[:10], expr=h["expression"].float().cpu().numpy()[:10],
                v3d=h["v3d"].float().cpu().numpy(), match_px=float(bd))


def fill_missing(arrs: list):
    T = len(arrs)
    ok = [i for i, a in enumerate(arrs) if a is not None]
    for i in range(T):
        if arrs[i] is None:
            j = min(ok, key=lambda k: abs(k - i))
            arrs[i] = arrs[j]
    return arrs


# ------------------------------------------------------------------------------------------------- main
def make_subject(sid: str, cfg: dict, device="cuda") -> dict:
    t0 = time.time()
    outdir = Path("/work/bodybench/subjects") / sid
    outdir.mkdir(parents=True, exist_ok=True)
    info = {"sid": sid, "cfg": cfg}
    kp3d = hand3d = None
    if cfg["kind"] == "pan":
        seq = cfg["seq"]
        cams, bodies, hands = pan_load(seq)
        log(f"{seq}: {len(bodies)} body frames, {len(hands)} hand frames, cams {len(cams)}")
        views = [cfg["view"]] if cfg.get("view") is not None else cfg.get("views", [0, 4, 8, 12, 16, 20, 24, 28])
        best = None
        for dur in (cfg["dur_s"], 50, 40, 30):  # each haggling group (person ids) lasts only ~1-1.5 min
            best = pan_choose(seq, cams, bodies, views, dur)
            if best is not None:
                cfg["dur_s"] = dur
                break
        log("choice (score, view, person, start, good_frac, height_px, facing, gesture_m):", best)
        _, view, pid, start, frac, hpx, facing, gest = best
        if cfg.get("person") is not None:
            pid = cfg["person"]
        info.update(view=view, person=pid, start=start, good_frac=frac, height_px=hpx, facing=facing, gesture_m=gest)
        K, R, t, dist = cam_mats(cams[f"00_{view:02d}"])
        step = max(1, round(29.97 / cfg["fps"]))
        idxs = [i for i in range(start, start + int(cfg["dur_s"] * 29.97), step) if i in bodies]
        J3, H3 = [], []
        for n in idxs:
            j = next((np.array(b["joints19"], float).reshape(19, 4) for b in bodies[n]["bodies"] if b["id"] == pid),
                     None)
            if j is None:
                J3.append(np.zeros((19, 4)))
            else:
                J3.append(np.concatenate([to_cam(j[:, :3], R, t), j[:, 3:]], 1))
            hh = np.zeros((2, 21, 4))
            if n == idxs[len(idxs) // 2]:
                ex = next((p for p in hands.get(n, {}).get("people", []) if p.get("id") == pid), None)
                log("hand json sample:", {k: (v if not isinstance(v, dict) else {kk: (np.asarray(vv).shape if
                    isinstance(vv, list) else vv) for kk, vv in v.items()}) for k, v in (ex or {}).items()})
            for p in hands.get(n, {}).get("people", []):
                if p.get("id") != pid:
                    continue
                for k, side in enumerate(("left_hand", "right_hand")):
                    if side in p and "landmarks" in p[side]:
                        lm = np.array(p[side]["landmarks"], float).reshape(21, 3)
                        sc = np.array(p[side].get("averageScore", 1.0), float).reshape(-1)
                        sc = sc if sc.size == 21 else np.full(21, float(sc.mean()) if sc.size else 1.0)
                        if "visible" in p[side] and np.size(p[side]["visible"]) == 21:
                            sc = sc * (np.array(p[side]["visible"], float) > 0)
                        hh[k] = np.concatenate([to_cam(lm, R, t), sc[:, None]], 1)
            H3.append(hh)
        kp3d, hand3d = np.stack(J3), np.stack(H3)
        log(f"hands: frames with any hand {float((hand3d[..., 3].max(-1) > 0).any(-1).mean()):.2f}, score "
            f"pctl 10/50/90 {np.percentile(hand3d[..., 3][hand3d[..., 3] > 0], [10, 50, 90]) if (hand3d[..., 3] > 0).any() else 'none'}")
        # square crop around the person over the window
        uv = np.concatenate([(K @ (j[:, :3] / j[:, 2:3]).T).T[:, :2][j[:, 3] > 0.1] for j in kp3d if j[:, 2].min() > 0])
        lo, hi = np.percentile(uv, 0.5, 0), np.percentile(uv, 99.5, 0)
        hgt = hi[1] - lo[1]
        S = int(min(1080, max(hi[0] - lo[0], hgt) * 1.3))
        cx, cy = (lo + hi) / 2
        cy -= 0.02 * hgt  # a little more room above the head than below the feet
        x0 = int(np.clip(cx - S / 2, 0, 1920 - S))
        y0 = int(np.clip(cy - S / 2, 0, 1080 - S))
        Rr = min(S, 1024)
        sc = Rr / S
        Kc = K.copy()
        Kc[0, 2] -= x0
        Kc[1, 2] -= y0
        Kc[:2] *= sc
        info.update(crop=[x0, y0, S], res=Rr)
        raw = read_frames(PAN / seq / f"videos/hd_shared_crf20/hd_00_{view:02d}.mp4", idxs)
        frames = []
        for fr in raw:
            if fr is None:
                frames.append(None)
                continue
            fr = cv2.undistort(fr, K, dist)
            frames.append(cv2.resize(fr[y0:y0 + S, x0:x0 + S], (Rr, Rr), interpolation=cv2.INTER_AREA))
        keep = [i for i, f in enumerate(frames) if f is not None]
        frames = [frames[i] for i in keep]
        idxs = [idxs[i] for i in keep]
        kp3d, hand3d = kp3d[keep], hand3d[keep]
        K = Kc
        T = len(frames)
        ntest = int(round(T * 0.15))
        train = np.ones(T, bool)
        train[T - ntest:] = False  # hold out the last 15 % (unseen gestures, same camera)
        seg = np.zeros(T, int)
    else:
        videos = [UBC / cfg["video"]] if cfg["kind"] == "ubc" else [Path(v) for v in cfg["clips"]]
        src_fps = 30 if cfg["kind"] == "ubc" else 24
        frames, idxs, seg_l = [], [], []
        step = max(1, round(src_fps / cfg["fps"]))
        for k, video in enumerate(videos):
            cap = cv2.VideoCapture(str(video))
            n = 0
            while True:
                ok, fr = cap.read()
                if not ok:
                    break
                if n % step == 0:
                    frames.append(fr)
                    idxs.append(k * 100000 + n)
                    seg_l.append(k)
                n += 1
            cap.release()
        seg = np.array(seg_l)
        H, W = frames[0].shape[:2]
        f = 1.5 * max(H, W)
        K = np.array([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1]], float)
        T = len(frames)
        train = np.ones(T, bool)
        train[3::8] = False  # hold out every 8th frame (a 360 deg turn: held-out views lie between train views)
        info.update(videos=[str(v) for v in videos], n_src_frames=len(idxs))
    H, W = frames[0].shape[:2]
    info.update(T=T, H=H, W=W, n_train=int(train.sum()), n_test=int((~train).sum()))
    log(f"{sid}: {T} frames {W}x{H}, train {train.sum()} test {(~train).sum()} ({time.time() - t0:.0f}s)")

    # ---- DWPose whole-body keypoints (all people), pick the subject
    from rtmlib import Wholebody
    wb = Wholebody(mode="performance", backend="onnxruntime", device="cuda")
    try:
        log("onnxruntime providers:", wb.det_model.session.get_providers(), wb.pose_model.session.get_providers())
    except Exception as e:
        log("onnxruntime providers: ?", repr(e)[:120])
    kp2d = np.zeros((T, 133, 3), np.float32)
    others = []
    for i, fr in enumerate(frames):
        kps, scs = wb(fr)
        kps, scs = np.asarray(kps), np.asarray(scs)
        if len(kps) == 0:
            others.append([])
            continue
        if kp3d is not None and kp3d[i, :, 2].min() > 0:
            ref = (K @ (kp3d[i, :, :3] / kp3d[i, :, 2:3]).T).T[:, :2]
            jm = [3, 9, 4, 10, 5, 11, 6, 12, 7, 13, 8, 14]  # pan19: lsho rsho lelb relb lwri rwri lhip rhip lkn rkn lank rank
            cm = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]
            d = [np.linalg.norm(k[cm] - ref[jm], axis=1).mean() for k in kps]
        else:
            d = [-(k[:, 0].ptp() * k[:, 1].ptp()) for k in kps]
        j = int(np.argmin(d))
        kp2d[i, :, :2], kp2d[i, :, 2] = kps[j], scs[j]
        others.append([np.concatenate([kps[q], scs[q][:, None]], 1) for q in range(len(kps)) if q != j])
    log(f"dwpose done ({time.time() - t0:.0f}s), mean body score {kp2d[:, :17, 2].mean():.2f}, "
        f"hand score {kp2d[:, 91:, 2].mean():.2f}")
    del wb

    # ---- Multi-HMR per frame
    mh = load_multihmr(device)
    est = []
    for i, fr in enumerate(frames):
        rgb = cv2.cvtColor(fr, cv2.COLOR_BGR2RGB)
        try:
            est.append(run_multihmr(mh, rgb, K, kp2d[i, :17], device))
        except Exception as e:
            log("multihmr fail", i, repr(e)[:200])
            est.append(None)
    nmiss = sum(e is None for e in est)
    est = fill_missing(est)
    log(f"multi-hmr done ({time.time() - t0:.0f}s), missing {nmiss}")
    del mh
    torch.cuda.empty_cache()
    init = {k: np.stack([e[k] for e in est]).astype(np.float32) for k in ("go", "body", "lh", "rh", "jaw", "betas", "expr")}
    # translation: align our SMPL-X (zero transl) to Multi-HMR's camera-space vertices
    with torch.no_grad():
        lay = body.smplx_layer(device, T)
        P = {k: torch.tensor(v, device=device) for k, v in init.items()}
        P["transl"] = torch.zeros(T, 3, device=device)
        P["betas"] = P["betas"]
        out = lay(betas=P["betas"], global_orient=P["go"], body_pose=P["body"], left_hand_pose=P["lh"],
                  right_hand_pose=P["rh"], jaw_pose=P["jaw"], expression=P["expr"], transl=P["transl"])
        v3 = torch.tensor(np.stack([e["v3d"] for e in est]), device=device)
        init["transl"] = (v3 - out.vertices).mean(1).cpu().numpy().astype(np.float32)
    # ---- temporal refinement
    mode = "pan" if cfg["kind"] == "pan" else "ubc"
    X = body.refine_smplx(init, K, kp2d, kp3d=kp3d, hand3d=hand3d, mode=mode, device=device, log=log, seg=seg)
    info["kp2d_err_px_refined"] = X.pop("kp2d_err_px")
    X0 = body.refine_smplx(init, K, kp2d, iters=0, mode=mode, device=device, log=lambda *a: None)
    info["kp2d_err_px_multihmr"] = X0.pop("kp2d_err_px")
    if kp3d is not None:
        with torch.no_grad():
            lay = body.smplx_layer(device, T)
            for name, Z in (("multihmr", init), ("refined", X)):
                P = {k: torch.tensor(v, device=device) for k, v in Z.items()}
                J = body.smplx_forward(lay, P).joints.cpu().numpy()
                sel = [3, 4, 5, 9, 10, 11, 7, 8, 13, 14]
                err = np.linalg.norm(J[:, [body.PAN19_MAP[k] for k in sel]] - kp3d[:, sel, :3], axis=-1)
                info[f"pan3d_err_mm_{name}"] = float(err[kp3d[:, sel, 3] > 0.1].mean() * 1000)
    log("fit errors:", {k: v for k, v in info.items() if "err" in k})
    S_ = body.smplx_to_smpl(X, device=device, log=log)
    info["smpl_joint_err_mm"] = S_.pop("joint_err_mm")
    novel = body.novel_poses(X, train)

    # ---- mattes (SAM ViT-L, box + point prompts from the fit, other people as negatives)
    from segment_anything import SamPredictor, sam_model_registry
    ck = CACHE / "sam_vit_l_0b3195.pth"
    if not ck.exists():
        import urllib.request
        ck.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve("https://dl.fbaipublicfiles.com/segment_anything/sam_vit_l_0b3195.pth", ck)
    sam = sam_model_registry["vit_l"](checkpoint=str(ck)).to(device)
    pred = SamPredictor(sam)
    with torch.no_grad():
        lay = body.smplx_layer(device, T)
        P = {k: torch.tensor(v, device=device) for k, v in X.items()}
        o = body.smplx_forward(lay, P)
        Kt = torch.tensor(K, dtype=torch.float32, device=device)
        V2 = body.project(o.vertices, Kt).cpu().numpy()
        J2 = body.project(o.joints, Kt).cpu().numpy()
    masks, ious = [], []
    for i, fr in enumerate(frames):
        rgb = cv2.cvtColor(fr, cv2.COLOR_BGR2RGB)
        lo, hi = V2[i].min(0), V2[i].max(0)
        wpad = (hi[0] - lo[0]) * (0.12 if cfg["kind"] == "pan" else 0.25)
        hpad = (hi[1] - lo[1]) * 0.06
        box = np.array([lo[0] - wpad, lo[1] - hpad, hi[0] + wpad, hi[1] + hpad])
        box = np.clip(box, 0, [W - 1, H - 1, W - 1, H - 1])
        pts = [J2[i, j] for j in (0, 3, 6, 9, 12, 15, 16, 17, 4, 5)]
        pts = [p for p in pts if 0 <= p[0] < W and 0 <= p[1] < H]
        lab = [1] * len(pts)
        for ob in others[i]:
            for k in range(17):
                if ob[k, 2] > 0.5 and 0 <= ob[k, 0] < W and 0 <= ob[k, 1] < H:
                    pts.append(ob[k, :2])
                    lab.append(0)
        pred.set_image(rgb)
        ms, sc, _ = pred.predict(point_coords=np.array(pts, np.float32), point_labels=np.array(lab),
                                 box=box.astype(np.float32), multimask_output=True)
        # prefer the candidate that best covers the projected body
        sil = np.zeros((H, W), np.uint8)
        vv = np.round(V2[i]).astype(int)
        okv = (vv[:, 0] >= 0) & (vv[:, 0] < W) & (vv[:, 1] >= 0) & (vv[:, 1] < H)
        sil[vv[okv, 1], vv[okv, 0]] = 1
        sil = cv2.dilate(sil, np.ones((7, 7), np.uint8))
        cov = [(m & (sil > 0)).sum() / max(1, sil.sum()) for m in ms]
        k = int(np.argmax(np.array(cov) + 0.3 * sc))
        m = ms[k].astype(np.uint8)
        n, lab_im, st, _ = cv2.connectedComponentsWithStats(m)
        if n > 2:  # keep components that touch the body silhouette
            keepc = [c for c in range(1, n) if ((lab_im == c) & (sil > 0)).any()]
            m = np.isin(lab_im, keepc).astype(np.uint8)
        masks.append(m * 255)
        ious.append(float(cov[k]))
    info["mask_body_coverage_mean"] = float(np.mean(ious))
    info["mask_body_coverage_min"] = float(np.min(ious))
    log(f"masks done ({time.time() - t0:.0f}s) coverage mean {np.mean(ious):.3f} min {np.min(ious):.3f}")
    del sam, pred
    torch.cuda.empty_cache()

    # ---- pack
    tbuf = outdir / "frames.tar"
    with tarfile.open(tbuf, "w") as tf:
        for i in range(T):
            for name, arr, ext, prm in ((f"images/{i:05d}.jpg", frames[i], ".jpg", [cv2.IMWRITE_JPEG_QUALITY, 95]),
                                        (f"masks/{i:05d}.png", masks[i], ".png", [])):
                ok, enc = cv2.imencode(ext, arr, prm)
                ti = tarfile.TarInfo(name)
                ti.size = len(enc)
                tf.addfile(ti, io.BytesIO(enc.tobytes()))
    np.savez_compressed(
        outdir / "fits.npz", K=K, H=H, W=W, train=train, src_idx=np.array(idxs), seg=seg, kp2d=kp2d,
        **{f"smplx_{k}": v for k, v in X.items()}, **{f"smpl_{k}": v for k, v in S_.items()},
        **({"kp3d": kp3d, "hand3d": hand3d} if kp3d is not None else {}),
        novel_names=np.array(list(novel)),
        **{f"novel_{k}": np.stack([novel[n][k] for n in novel]) for k in ("go", "body", "lh", "rh", "jaw", "transl")},
    )
    info["prep_s"] = round(time.time() - t0, 1)
    (outdir / "info.json").write_text(json.dumps(info, indent=1, default=float))
    prev = preview(frames, masks, J2, kp2d, train)
    cv2.imwrite(str(outdir / "preview.png"), prev)
    return info, cv2.imencode(".png", prev)[1].tobytes()


def preview(frames, masks, J2, kp2d, train, n=6):
    T = len(frames)
    sel = np.linspace(0, T - 1, n).astype(int)
    tiles = []
    bones = [(0, 3), (3, 6), (6, 9), (9, 12), (12, 15), (12, 16), (16, 18), (18, 20), (12, 17), (17, 19), (19, 21),
             (0, 1), (1, 4), (4, 7), (0, 2), (2, 5), (5, 8)]
    hand_b = [(20, 37), (37, 38), (38, 39), (20, 25), (25, 26), (26, 27), (20, 28), (28, 29), (29, 30),
              (21, 52), (52, 53), (53, 54), (21, 40), (40, 41), (41, 42), (21, 43), (43, 44), (44, 45)]
    for i in sel:
        im = frames[i].copy()
        tint = im.copy()
        tint[masks[i] > 0] = (0.5 * tint[masks[i] > 0] + [0, 90, 0]).astype(np.uint8)
        im = cv2.addWeighted(im, 0.4, tint, 0.6, 0)
        for a, b in bones + hand_b:
            cv2.line(im, tuple(np.int32(J2[i, a])), tuple(np.int32(J2[i, b])), (0, 0, 255), 2)
        for k in range(91, 133):
            if kp2d[i, k, 2] > 0.35:
                cv2.circle(im, tuple(np.int32(kp2d[i, k, :2])), 2, (255, 200, 0), -1)
        cv2.putText(im, f"{i} {'train' if train[i] else 'TEST'}", (10, 30), cv2.FONT_HERSHEY_SIMPLEX, 1, (255, 255, 255), 2)
        h = 512
        tiles.append(cv2.resize(im, (int(im.shape[1] * h / im.shape[0]), h)))
    return np.concatenate(tiles, 1)
