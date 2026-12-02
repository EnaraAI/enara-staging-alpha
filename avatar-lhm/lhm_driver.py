"""Runs inside the Modal GPU container (cwd /opt/LHM): LHM reconstruction + gate-1 renders.

For each teacher photo, following LHM's own inference path (runners/infer/human_lrm.py):
  multi-HMR shape estimate -> SAM2 person mask (rembg fallback) -> crop/pad -> face crop (+ face SR)
  -> LHM-1B -> animatable Gaussians in LHM's canonical pose.
Then renders with LHM's own Gaussian rasteriser and SMPL-X skinning:
  * <t>_motion.mp4  : 10 s of one of LHM's sample motions (its own camera from the motion file)
  * <t>_idle.mp4    : 10 s procedural idle/talking (breathing, head nods, an explaining right-arm gesture,
                      light jaw motion), full body, slow camera arc of +-25 degrees
  * <t>_front/_34/_side/_back.png : full-body stills in the idle rest pose; <t>_face.png, <t>_face34.png
  * <t>_input_masked.png : the exact image LHM saw (after mask/crop), for comparison
The avatar itself (Gaussian attributes, query points, SMPL-X skinning weights, neutral-pose transforms and
the shape) is saved to the Modal volume only (save_root), for the later browser export.
"""
import io
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np
import torch

BG = 0.93  # light grey background for renders


def _rotvec(R):
    from scipy.spatial.transform import Rotation

    return Rotation.from_matrix(R).as_rotvec()


def _R(axis, ang):
    from scipy.spatial.transform import Rotation

    return Rotation.from_rotvec(np.array(axis, dtype=np.float64) * ang).as_matrix()


def look_at(pos, target):
    """OpenCV camera (x right, y down, z forward); world 'up' is -y (LHM renders in camera-like coords)."""
    pos, target = np.asarray(pos, np.float64), np.asarray(target, np.float64)
    fwd = target - pos
    fwd /= np.linalg.norm(fwd)
    down = np.array([0.0, 1.0, 0.0])
    right = np.cross(down, fwd)
    right /= np.linalg.norm(right)
    down = np.cross(fwd, right)
    c2w = np.eye(4)
    c2w[:3, 0], c2w[:3, 1], c2w[:3, 2], c2w[:3, 3] = right, down, fwd, pos
    return c2w


def intr(f, w, h):
    K = np.eye(4)
    K[0, 0] = K[1, 1] = f
    K[0, 2], K[1, 2] = w / 2.0, h / 2.0
    return K


def orbit_pos(center, dist, yaw_deg, elev=0.0):
    """Camera position on a circle around the vertical axis through `center`; yaw 0 = in front of the body."""
    a = math.radians(yaw_deg)
    off = np.array([math.sin(a) * dist, elev, -math.cos(a) * dist])
    return np.asarray(center) + off


def idle_motion(n, fps, hands_l, hands_r, talk=True):
    """Procedural SMPL-X params: relaxed stance, breathing, head nods/turns, an explaining right-arm gesture."""
    t = np.arange(n) / fps
    body = np.zeros((n, 21, 3))
    root = np.zeros((n, 3))
    jaw = np.zeros((n, 3))

    def gesture(tt):  # smooth 0..1 envelope: two "explaining" gestures in 10 s
        g = 0.0
        for c, w in ((2.6, 1.3), (6.9, 1.6)):
            g += math.exp(-((tt - c) / w) ** 2 * 2.0)
        return min(1.0, g)

    for i, tt in enumerate(t):
        g = gesture(tt)
        yaw = 0.06 * math.sin(2 * math.pi * tt / 9.0)
        root[i] = _rotvec(_R([1, 0, 0], math.pi) @ _R([0, 1, 0], yaw))  # flip to camera coords, face the camera
        breath = math.sin(2 * math.pi * tt / 4.2)
        for j, k in ((2, 1.0), (5, 0.8), (8, 0.6)):  # spine1..3
            body[i, j] = [0.015 * k * breath, 0.0, 0.012 * math.sin(2 * math.pi * tt / 6.5)]
        body[i, 0] = [0.0, 0.0, 0.03 * math.sin(2 * math.pi * tt / 6.5)]  # L hip: gentle weight shift
        body[i, 1] = [0.0, 0.0, 0.03 * math.sin(2 * math.pi * tt / 6.5)]
        nod = 0.05 * math.sin(2 * math.pi * tt / 2.3) * (0.4 + 0.6 * g)
        turn = 0.16 * math.sin(2 * math.pi * tt / 7.3)
        body[i, 11] = [0.03 + 0.4 * nod, 0.4 * turn, 0.02 * math.sin(2 * math.pi * tt / 5.1)]  # neck
        body[i, 14] = [0.6 * nod, 0.6 * turn, 0.0]  # head
        # Arms down from T-pose (z), raised forward a little (x); left arm relaxed, right arm gestures.
        l_down, r_down = -1.15, 1.15 - 0.25 * g
        l_fwd, r_fwd = 0.12, 0.12 + 0.45 * g
        body[i, 15] = _rotvec(_R([1, 0, 0], -l_fwd) @ _R([0, 0, 1], l_down))
        body[i, 16] = _rotvec(_R([1, 0, 0], -r_fwd) @ _R([0, 0, 1], r_down))
        body[i, 17] = [0.0, -0.30, 0.0]  # L elbow, slight bend forward
        body[i, 18] = [0.0, 0.30 + 1.05 * g + 0.08 * g * math.sin(2 * math.pi * tt / 0.9), 0.0]  # R elbow
        body[i, 20] = [0.0, 0.0, -0.25 * g]  # R wrist: open the palm a little during the gesture
        if talk:
            speak = abs(math.sin(2 * math.pi * tt * 2.1)) * (0.5 + 0.5 * abs(math.sin(2 * math.pi * tt * 0.37)))
            jaw[i] = [0.10 * speak, 0.0, 0.0]
    p = {
        "root_pose": root, "body_pose": body, "jaw_pose": jaw,
        "leye_pose": np.zeros((n, 3)), "reye_pose": np.zeros((n, 3)),
        "lhand_pose": np.repeat(hands_l.reshape(1, 15, 3) * 0.6, n, 0),
        "rhand_pose": np.repeat(hands_r.reshape(1, 15, 3) * 0.6, n, 0),
        "trans": np.zeros((n, 3)), "expr": np.zeros((n, 100)),
    }
    return {k: torch.from_numpy(v).float().unsqueeze(0) for k, v in p.items()}  # [1, F, ...]


def motion_energy(dirpath, n=300):
    files = sorted(Path(dirpath).glob("*.json"))[:n]
    poses = []
    for f in files:
        try:
            d = json.loads(f.read_text())
            poses.append(np.asarray(d["body_pose"], np.float32).reshape(-1))
        except Exception:  # noqa: BLE001
            return len(files), 1e9
    if len(poses) < 2:
        return len(files), 1e9
    poses = np.stack(poses)
    return len(files), float(np.abs(np.diff(poses, axis=0)).mean() * 30)


def to_video(frames, path, fps=30):
    import imageio.v3 as iio

    iio.imwrite(path, frames, fps=fps, codec="libx264", pixelformat="yuv420p", macro_block_size=16,
                output_params=["-crf", "17", "-preset", "slow"])


def run(images: dict, cfg: dict, save_root: str) -> dict:
    import cv2
    from PIL import Image

    t0 = time.time()
    sys.argv = ["lhm", f"model_name={cfg['model']}"]
    from LHM.runners.infer.human_lrm import HumanLRMInferrer, infer_preprocess_image
    from LHM.runners.infer.utils import prepare_motion_seqs

    inf = HumanLRMInferrer()
    model = inf.model.eval()
    dev = "cuda"
    log = {"gpu": torch.cuda.get_device_name(0), "load_s": round(time.time() - t0, 1),
           "segmenter": "sam2" if inf.parsingnet is not None else "rembg", "items": []}
    print(json.dumps(log), flush=True)

    neutral = sorted(Path("pretrained_models/human_model_files/smplx").glob("SMPLX_NEUTRAL*.npz"))
    hm = np.load(neutral[0], allow_pickle=True) if neutral else None
    log["hand_mean_from"] = neutral[0].name if neutral else None
    hands_l = hm["hands_meanl"] if hm is not None and "hands_meanl" in hm.files else np.zeros(45)
    hands_r = hm["hands_meanr"] if hm is not None and "hands_meanr" in hm.files else np.zeros(45)

    # sample motion
    mroot = Path("train_data/motion_video")
    cands = {p.parent.name: motion_energy(p) for p in sorted(mroot.glob("*/smplx_params"))}
    log["motions"] = {k: {"frames": v[0], "energy": round(v[1], 3)} for k, v in cands.items()}
    if cfg.get("motion", "auto") == "auto":
        ok = {k: v for k, v in cands.items() if v[0] >= 120}
        motion = min(ok, key=lambda k: ok[k][1]) if ok else None
    else:
        motion = cfg["motion"]
    log["motion"] = motion
    fps = 30
    nF = int(round(cfg.get("seconds", 10.0) * fps))

    files = {}
    os.makedirs(save_root, exist_ok=True)
    tmp = Path("/tmp/lhm_in")
    tmp.mkdir(exist_ok=True)

    for name, data in images.items():
        ti = time.time()
        tid = name.replace("_front", "")
        img_path = str(tmp / f"{name}.png")
        Image.open(io.BytesIO(data)).convert("RGB").save(img_path)

        shape_pose = inf.pose_estimator(img_path)
        item = {"name": tid, "body_ratio": round(float(shape_pose.ratio), 3),
                "full_body": bool(shape_pose.is_full_body)}
        if inf.parsingnet is not None:
            mask = inf.parsing(img_path)
        else:
            from rembg import remove

            mask = remove(cv2.imread(img_path))[..., 3]
        image, _, _ = infer_preprocess_image(
            img_path, mask=mask, intr=None, pad_ratio=0, bg_color=1.0, max_tgt_size=896,
            aspect_standard=5.0 / 3, enlarge_ratio=[1.0, 1.0], render_tgt_size=inf.cfg.source_size,
            multiply=14, need_mask=True,
        )
        try:
            head = inf.crop_face_image(img_path)
            item["face_crop"] = list(head.shape[:2])
        except Exception as e:  # noqa: BLE001
            print("w/o head input!", repr(e))
            head = np.zeros((112, 112, 3), dtype=np.uint8)
            item["face_crop"] = None
        head = cv2.resize(head, (inf.cfg.src_head_size, inf.cfg.src_head_size), interpolation=cv2.INTER_AREA)
        head = torch.from_numpy(head / 255.0).float().permute(2, 0, 1).unsqueeze(0)
        vis = (image[0].permute(1, 2, 0).cpu().numpy() * 255).astype(np.uint8)
        buf = io.BytesIO()
        Image.fromarray(vis).save(buf, format="PNG")
        files[f"{tid}/{tid}_input_masked.png"] = buf.getvalue()

        betas = torch.tensor(shape_pose.beta, dtype=torch.float32).unsqueeze(0).to(dev)
        cano = {
            "betas": betas, "root_pose": torch.zeros(1, 1, 3), "body_pose": torch.zeros(1, 1, 21, 3),
            "jaw_pose": torch.zeros(1, 1, 3), "leye_pose": torch.zeros(1, 1, 3), "reye_pose": torch.zeros(1, 1, 3),
            "lhand_pose": torch.zeros(1, 1, 15, 3), "rhand_pose": torch.zeros(1, 1, 15, 3),
            "expr": torch.zeros(1, 1, 100), "trans": torch.zeros(1, 1, 3),
        }
        cano = {k: v.to(dev) for k, v in cano.items()}
        model.to(torch.float32)
        tr = time.time()
        gs_list, qp, tmnp = model.infer_single_view(
            image.unsqueeze(0).to(dev), head.unsqueeze(0).to(dev), None, None, None, None, None, smplx_params=cano,
        )
        item["recon_s"] = round(time.time() - tr, 1)
        ga = gs_list[0]
        item["n_gaussians"] = int(ga.offset_xyz.shape[0])
        sm = model.renderer.smplx_model
        torch.save({
            "offset_xyz": ga.offset_xyz.detach().cpu(), "opacity": ga.opacity.detach().cpu(),
            "rotation": ga.rotation.detach().cpu(), "scaling": ga.scaling.detach().cpu(),
            "shs": ga.shs.detach().cpu(), "use_rgb": bool(model.renderer.gs_net.use_rgb),
            "query_points": qp[0].detach().cpu(), "transform_mat_neutral_pose": tmnp.detach().cpu(),
            "betas": betas.cpu(), "skinning_weight": sm.skinning_weight.detach().cpu(),
            "is_constrain_body": sm.is_constrain_body.detach().cpu(),
            "parents": sm.smplx_layer.parents.detach().cpu(),
        }, f"{save_root}/{tid}.pt")

        def render(params, c2ws, intrs, bs=16):
            out = []
            F = c2ws.shape[0]
            for b in range(0, F, bs):
                sp = {"betas": betas, "transform_mat_neutral_pose": tmnp}
                for k, v in params.items():
                    sp[k] = v[:, b:b + bs].to(dev)
                res = model.animation_infer(
                    gs_list, qp, sp,
                    render_c2ws=torch.from_numpy(c2ws[b:b + bs]).float().unsqueeze(0).to(dev),
                    render_intrs=torch.from_numpy(intrs[b:b + bs]).float().unsqueeze(0).to(dev),
                    render_bg_colors=torch.full((1, min(bs, F - b), 3), BG, device=dev),
                )
                out.append((res["comp_rgb"].clamp(0, 1) * 255).to(torch.uint8).cpu().numpy())
                del res
                torch.cuda.empty_cache()
            return np.concatenate(out, 0)

        def posed_points(params, f=0):
            sp = {"betas": betas, "transform_mat_neutral_pose": tmnp}
            for k, v in params.items():
                sp[k] = v[:, f:f + 1].to(dev)
            g = model.animation_infer_gs(gs_list, qp, sp)
            keep = g.opacity.reshape(-1) > 0.2
            return g.xyz[keep].detach().cpu().numpy()

        # ---- idle / talking: stills (frame 0 = rest pose) + 10 s video with a slow camera arc
        idle = idle_motion(nF, fps, hands_l, hands_r)
        rest = {k: v[:, :1] for k, v in idle_motion(1, fps, hands_l, hands_r, talk=False).items()}
        pts = posed_points(rest)
        lo, hi = pts.min(0), pts.max(0)
        height = float(hi[1] - lo[1])
        center = (lo + hi) / 2.0
        top = pts[pts[:, 1] < lo[1] + 0.13 * height]
        head_c = top.mean(0)
        head_c[1] = lo[1] + 0.085 * height
        item["height_units"] = round(height, 3)

        W, H, d = 1024, 1536, 3.2
        f_body = 0.90 * H * d / height
        stills = {"front": 0, "34": 40, "side": 90, "back": 180}
        c2ws = np.stack([look_at(orbit_pos(center, d, a), center) for a in stills.values()])
        intrs = np.stack([intr(f_body, W, H)] * len(stills))
        rest4 = {k: v.repeat(1, len(stills), *([1] * (v.dim() - 2))) for k, v in rest.items()}
        imgs = render(rest4, c2ws, intrs)
        for (lab, _), im in zip(stills.items(), imgs):
            b = io.BytesIO()
            Image.fromarray(im).save(b, format="PNG")
            files[f"{tid}/{tid}_{lab}.png"] = b.getvalue()

        Wf = Hf = 1024
        df = 0.85
        f_face = Hf * df / (0.19 * height)  # ~33 cm tall field of view at the face
        c2ws = np.stack([look_at(orbit_pos(head_c, df, a), head_c) for a in (0, 35)])
        intrs = np.stack([intr(f_face, Wf, Hf)] * 2)
        rest2 = {k: v.repeat(1, 2, *([1] * (v.dim() - 2))) for k, v in rest.items()}
        for lab, im in zip(("face", "face34"), render(rest2, c2ws, intrs)):
            b = io.BytesIO()
            Image.fromarray(im).save(b, format="PNG")
            files[f"{tid}/{tid}_{lab}.png"] = b.getvalue()

        Wv, Hv = 720, 1280
        f_v = 0.86 * Hv * d / height
        yaws = 25.0 * np.sin(2 * math.pi * np.arange(nF) / nF)
        c2ws = np.stack([look_at(orbit_pos(center, d, a), center) for a in yaws])
        intrs = np.stack([intr(f_v, Wv, Hv)] * nF)
        tv = time.time()
        frames = render(idle, c2ws, intrs)
        p = f"/tmp/{tid}_idle.mp4"
        to_video(frames, p, fps)
        files[f"{tid}/{tid}_idle.mp4"] = Path(p).read_bytes()
        item["idle_render_s"] = round(time.time() - tv, 1)

        # ---- one of LHM's sample motions, with the motion's own camera
        if motion:
            tv = time.time()
            seq = prepare_motion_seqs(
                str(mroot / motion / "smplx_params"), None, save_root="/tmp/lhm_motion", fps=fps, bg_color=1.0,
                aspect_standard=5.0 / 3, enlarge_ratio=[1.0, 1, 0], render_image_res=512, multiply=16,
                need_mask=False, vis_motion=False, motion_size=nF,
            )
            n_avail = seq["render_c2ws"].shape[1]
            idx = np.arange(nF) % (2 * n_avail - 2 if n_avail > 1 else 1)
            idx = np.where(idx < n_avail, idx, 2 * n_avail - 2 - idx)  # ping-pong if the clip is short
            keys = ["root_pose", "body_pose", "jaw_pose", "leye_pose", "reye_pose", "lhand_pose", "rhand_pose",
                    "trans", "expr"]
            mp = {k: seq["smplx_params"][k][:, idx] for k in keys}
            K = seq["render_intrs"][0, idx].numpy().copy()
            w0, h0 = K[0, 0, 2] * 2, K[0, 1, 2] * 2
            s = 1280.0 / max(w0, h0)  # render at up to 1280 px on the long side
            K[:, :2, :3] *= s
            frames = render(mp, seq["render_c2ws"][0, idx].numpy(), K)
            p = f"/tmp/{tid}_motion.mp4"
            to_video(frames, p, fps)
            files[f"{tid}/{tid}_motion_{motion}.mp4"] = Path(p).read_bytes()
            item["motion_render_s"] = round(time.time() - tv, 1)
            item["motion_frames_available"] = int(n_avail)
            item["motion_size"] = [int(round(w0 * s)), int(round(h0 * s))]

        item["total_s"] = round(time.time() - ti, 1)
        item["peak_gpu_gb"] = round(torch.cuda.max_memory_allocated() / 1e9, 1)
        log["items"].append(item)
        print(json.dumps(item), flush=True)
        torch.cuda.empty_cache()

    log["function_s"] = round(time.time() - t0, 1)
    return {"files": files, "log": log}
