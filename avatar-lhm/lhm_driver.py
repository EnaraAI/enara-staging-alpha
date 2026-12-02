"""Runs inside the Modal GPU container (cwd /opt/LHM): LHM reconstruction + gate-1 stills (no video).

For each teacher photo, following LHM's own inference path (runners/infer/human_lrm.py):
  multi-HMR shape estimate -> SAM2 person mask (rembg fallback) -> crop/pad -> face crop (+ face SR)
  -> LHM-1B -> animatable Gaussians in LHM's canonical pose.
Then renders stills with LHM's own Gaussian rasteriser and SMPL-X skinning:
  * <t>_cano_{front,34,side,back}.png : canonical pose (LHM's A-pose)
  * <t>_posed_{front,34}.png          : one posed frame (right arm raised as if explaining, head turned)
  * <t>_face.png, <t>_face34.png      : face crops of the LHM render (canonical pose)
  * <t>_input_masked.png              : the exact image LHM saw (after mask/crop)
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



def pose_params(kind, hands_l, hands_r):
    """SMPL-X params for one frame, [1, 1, ...]. 'cano' = LHM's A-pose; 'raised' = right arm up, explaining."""
    body = np.zeros((21, 3))
    if kind == "cano":
        body[15] = [0, 0, -math.pi / 6]
        body[16] = [0, 0, math.pi / 6]
        hl = hr = np.zeros(45)
    else:
        body[15] = _rotvec(_R([1, 0, 0], -0.12) @ _R([0, 0, 1], -1.15))  # left arm relaxed down
        body[17] = [0.0, -0.30, 0.0]
        # right arm: raised ~20 deg above horizontal (z), swung ~35 deg forward (y), forearm bent upwards (elbow z)
        body[16] = _rotvec(_R([0, 1, 0], 0.6) @ _R([0, 0, 1], -0.35))
        body[18] = [0.0, 0.0, -1.3]
        body[20] = [0.0, 0.0, -0.25]
        body[11] = [0.05, -0.12, 0.0]  # neck / head turned a little towards the raised hand
        body[14] = [0.03, -0.18, 0.0]
        body[2] = [0.02, 0.0, 0.0]
        hl, hr = hands_l * 0.6, hands_r * 0.6
    root = _rotvec(_R([1, 0, 0], math.pi))  # flip to camera coordinates, facing the camera
    p = {
        "root_pose": root[None], "body_pose": body[None], "jaw_pose": np.zeros((1, 3)),
        "leye_pose": np.zeros((1, 3)), "reye_pose": np.zeros((1, 3)),
        "lhand_pose": hl.reshape(1, 15, 3), "rhand_pose": hr.reshape(1, 15, 3),
        "trans": np.zeros((1, 3)), "expr": np.zeros((1, 100)),
    }
    return {k: torch.from_numpy(np.asarray(v)).float().unsqueeze(0) for k, v in p.items()}


def _png(im):
    from PIL import Image

    b = io.BytesIO()
    Image.fromarray(im).save(b, format="PNG")
    return b.getvalue()


def run(images: dict, cfg: dict, save_root: str) -> dict:
    import cv2
    from PIL import Image

    t0 = time.time()
    sys.argv = ["lhm", f"model_name={cfg['model']}"]
    from LHM.runners.infer.human_lrm import HumanLRMInferrer, infer_preprocess_image

    inf = HumanLRMInferrer()
    model = inf.model
    model.eval()  # LHM overrides train() without returning self, so eval() returns None
    dev = "cuda"
    log = {"gpu": torch.cuda.get_device_name(0), "load_s": round(time.time() - t0, 1),
           "segmenter": "sam2" if inf.parsingnet is not None else "rembg", "items": []}
    print(json.dumps(log), flush=True)

    neutral = sorted(Path("pretrained_models/human_model_files/smplx").glob("SMPLX_NEUTRAL*.npz"))
    hm = np.load(neutral[0], allow_pickle=True) if neutral else None
    hands_l = hm["hands_meanl"] if hm is not None and "hands_meanl" in hm.files else np.zeros(45)
    hands_r = hm["hands_meanr"] if hm is not None and "hands_meanr" in hm.files else np.zeros(45)

    files = {}
    os.makedirs(save_root, exist_ok=True)
    tmp = Path("/tmp/lhm_in")
    tmp.mkdir(exist_ok=True)

    for name, data in images.items():
        ti = time.time()
        tid = name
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
        files[f"{tid}/{tid}_input_masked.png"] = _png((image[0].permute(1, 2, 0).cpu().numpy() * 255).astype(np.uint8))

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
        }, f"{save_root}/{tid}_lhm.pt")

        def render(params, c2ws, intrs):
            sp = {"betas": betas, "transform_mat_neutral_pose": tmnp}
            F = c2ws.shape[0]
            for k, v in params.items():
                sp[k] = v.repeat(1, F, *([1] * (v.dim() - 2))).to(dev)
            res = model.animation_infer(
                gs_list, qp, sp,
                render_c2ws=torch.from_numpy(c2ws).float().unsqueeze(0).to(dev),
                render_intrs=torch.from_numpy(intrs).float().unsqueeze(0).to(dev),
                render_bg_colors=torch.full((1, F, 3), BG, device=dev),
            )
            out = (res["comp_rgb"].clamp(0, 1) * 255).to(torch.uint8).cpu().numpy()
            del res
            torch.cuda.empty_cache()
            return out

        def posed_points(params):
            sp = {"betas": betas, "transform_mat_neutral_pose": tmnp}
            for k, v in params.items():
                sp[k] = v.to(dev)
            g = model.animation_infer_gs(gs_list, qp, sp)
            keep = g.opacity.reshape(-1) > 0.2
            return g.xyz[keep].detach().cpu().numpy()

        W, H, d = 1024, 1536, 3.2
        for kind, views in (("cano", {"front": 0, "34": 40, "side": 90, "back": 180}),
                            ("posed", {"front": 0, "34": -35})):
            params = pose_params("cano" if kind == "cano" else "raised", hands_l, hands_r)
            pts = posed_points(params)
            lo, hi = pts.min(0), pts.max(0)
            height = float(hi[1] - lo[1])
            center = (lo + hi) / 2.0
            f_body = 0.90 * H * d / height
            c2ws = np.stack([look_at(orbit_pos(center, d, a), center) for a in views.values()])
            intrs = np.stack([intr(f_body, W, H)] * len(views))
            for lab, im in zip(views, render(params, c2ws, intrs)):
                files[f"{tid}/{tid}_{kind}_{lab}.png"] = _png(im)
            if kind == "cano":
                item["height_units"] = round(height, 3)
                top = pts[pts[:, 1] < lo[1] + 0.13 * height]
                head_c = top.mean(0)
                head_c[1] = lo[1] + 0.085 * height
                df = 0.85
                f_face = 1024 * df / (0.19 * height)
                c2ws = np.stack([look_at(orbit_pos(head_c, df, a), head_c) for a in (0, 35)])
                intrs = np.stack([intr(f_face, 1024, 1024)] * 2)
                for lab, im in zip(("face", "face34"), render(params, c2ws, intrs)):
                    files[f"{tid}/{tid}_{lab}.png"] = _png(im)

        item["total_s"] = round(time.time() - ti, 1)
        item["peak_gpu_gb"] = round(torch.cuda.max_memory_allocated() / 1e9, 1)
        log["items"].append(item)
        print(json.dumps(item), flush=True)

    log["function_s"] = round(time.time() - t0, 1)
    return {"files": files, "log": log}
