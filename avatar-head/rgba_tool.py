"""RGBAvatar side of the pipeline; runs as a subprocess with cwd /opt/RGBAvatar (its package names are generic).

    python rgba_tool.py arkit_map  --flame F --arkit A --out map.npz
    python rgba_tool.py overlay    --data EXPORT --frames 0,40,80 --out overlay.png
    python rgba_tool.py train      --data EXPORT --cfg cfg.json --out MODEL_DIR
    python rgba_tool.py test       --data EXPORT --seq SEQ --models a,b --labels A,B --out DIR
    python rgba_tool.py drive      --data EXPORT --seq SEQ --model M --arkit arkit.npz --map map.npz --wav W --out DIR

The training loop follows RGBAvatar's train_offline_nersemble.py (MIT) with these changes: nvdiffrast's CUDA
context instead of OpenGL (no display in the container), our config, our train/test split, periodic logging.
FLAME 2023 with teeth comes from the avatar-lhm volume (research licence; see LICENSES.md).
"""
import argparse
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, "/opt/RGBAvatar")
FLAME_PKL = os.environ.get("FLAME2023_PKL", "/opt/RGBAvatar/data/FLAME2023/flame2023.pkl")

ARKIT = ["browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "cheekPuff",
         "cheekSquintLeft", "cheekSquintRight", "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft",
         "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight",
         "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight",
         "jawForward", "jawLeft", "jawOpen", "jawRight", "mouthClose", "mouthDimpleLeft", "mouthDimpleRight",
         "mouthFrownLeft", "mouthFrownRight", "mouthFunnel", "mouthLeft", "mouthLowerDownLeft",
         "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight", "mouthPucker", "mouthRight", "mouthRollLower",
         "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper", "mouthSmileLeft", "mouthSmileRight",
         "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft", "mouthUpperUpRight", "noseSneerLeft",
         "noseSneerRight", "tongueOut"]


def flame_model():
    from submodules.flame import FLAME, FlameConfig

    c = FlameConfig()
    c.dtype = torch.float32
    c.flame_geom_path = FLAME_PKL
    return FLAME(c).cuda() if torch.cuda.is_available() else FLAME(c)


def model_struct(overrides=None):
    from utils import Struct

    m = {"tex_size": 300, "num_basis_in": 100, "num_basis_blend": 20, "use_blend": True, "use_weight_proj": True,
         "use_mlp_proj": True, "init_scaling": 0.0008, "init_opacity": 0.5}
    m.update(overrides or {})
    return Struct(**m), m


def load_model(model_dir, fm):
    import nvdiffrast.torch as dr
    from model import FLAMEBindingModel

    cfg = json.loads((Path(model_dir) / "model_cfg.json").read_text())
    st, _ = model_struct(cfg)
    gm = FLAMEBindingModel(st, fm, dr.RasterizeCudaContext())
    gm.load_ply(str(Path(model_dir) / "model.ply"))
    return gm


def cams_from_json(js):
    """Same camera maths as NeRSembleGADataset (all frames share one camera in our monocular data)."""
    from camera.camera import fov2focal, focal2fov
    from dataset.nersemble_ga_dataset import proj_mat

    f0 = js["frames"][0]
    w, h = f0["w"], f0["h"]
    fov_x = f0["camera_angle_x"]
    focal = fov2focal(fov_x, w)
    fov_y = focal2fov(focal, h)
    P = proj_mat(focal, focal, w * 0.5, h * 0.5, w, h)
    c2w = np.array(f0["transform_matrix"], dtype=np.float32)
    c2w[:3, 1:3] *= -1
    w2c = torch.from_numpy(np.linalg.inv(c2w))
    return {"w": w, "h": h, "fov_x": fov_x, "fov_y": fov_y, "view": w2c, "proj": P @ w2c,
            "pos": torch.from_numpy(c2w[:3, 3])}


def flame_verts(fm, p):
    """p: dict of numpy arrays per frame (translation, rotation, neck_pose, jaw_pose, eyes_pose [T,6], expr,
    shape [300] or [T,300], static_offset [1,V,3] or None) -> verts [T, V, 3] (cuda)."""
    from roma import rotvec_to_rotmat

    dev = "cuda"
    T = p["expr"].shape[0]
    t = lambda k: torch.as_tensor(np.asarray(p[k], np.float32), device=dev)  # noqa: E731
    shape = t("shape").reshape(-1, 300)
    shape = shape.expand(T, -1) if shape.shape[0] == 1 else shape
    so = p.get("static_offset")
    so = None if so is None else t("static_offset").reshape(1, -1, 3).expand(T, -1, -1)
    v = fm(shape_params=shape, expression_params=t("expr").reshape(T, -1),
           neck_pose_params=rotvec_to_rotmat(t("neck_pose").reshape(T, 3)),
           jaw_pose_params=rotvec_to_rotmat(t("jaw_pose").reshape(T, 3)),
           eye_pose_params=rotvec_to_rotmat(t("eyes_pose").reshape(T, 2, 3)),
           root_pose_params=rotvec_to_rotmat(t("rotation").reshape(T, 3)), static_offsets=so)
    return v + t("translation").reshape(T, 1, 3)


def render(gm, cam, verts, expr, size=None, bg=0.0):
    """-> rgb [B,3,H,W] (composited on bg), alpha [B,1,H,W]."""
    from model.mv_reconstruction import render_gs_batch

    B = verts.shape[0]
    w = size or cam["w"]
    h = size or cam["h"]
    if size and size != cam["w"]:  # same field of view, other resolution
        from dataset.nersemble_ga_dataset import proj_mat
        from camera.camera import fov2focal

        f = fov2focal(cam["fov_x"], w)
        proj = proj_mat(f, f, w * 0.5, h * 0.5, w, h) @ cam["view"]
    else:
        proj = cam["proj"]
    with torch.no_grad():
        g = gm.gaussian_deform_batch(verts, torch.as_tensor(expr, dtype=torch.float32, device="cuda"))
        out = render_gs_batch(cam["fov_x"], cam["fov_y"], w, h, cam["view"].cuda()[None].expand(B, -1, -1),
                              proj.cuda()[None].expand(B, -1, -1), cam["pos"].cuda()[None].expand(B, -1),
                              torch.full((B, 3), bg, device="cuda"), g)
    return out["color"].clamp(0, 1), out["alpha"].clamp(0, 1)


def load_params(data, frames_js):
    keys = ("translation", "rotation", "neck_pose", "jaw_pose", "eyes_pose", "expr")
    acc = {k: [] for k in keys}
    shape = so = None
    for fr in frames_js:
        d = np.load(Path(data) / fr["flame_param_path"])
        for k in keys:
            acc[k].append(d[k].reshape(1, -1))
        shape = d["shape"]
        so = d["static_offset"] if "static_offset" in d else None
    p = {k: np.concatenate(v, 0) for k, v in acc.items()}
    p["shape"], p["static_offset"] = shape, so
    return p


def _png(path, im):
    from PIL import Image

    Image.fromarray(im).save(path)


def _read(path):
    from PIL import Image

    return np.asarray(Image.open(path).convert("RGB"))


def _read_gray(path):
    from PIL import Image

    return np.asarray(Image.open(path).convert("L")).astype(np.float32) / 255.0


# ------------------------------------------------------------------------------------------------------------
def geometry_basis(fm):
    """[3V, 101] vertex displacement per unit FLAME expression (100) and per radian of jaw pitch (linearised)."""
    from roma import rotvec_to_rotmat

    dev = fm.v_template.device
    V = 5023
    E = fm.shapedirs[:V, :, 300:400].reshape(V * 3, 100).double().cpu()  # expression basis (after 300 shape dirs)
    z = lambda n: torch.zeros(1, n, device=dev)  # noqa: E731
    I3 = torch.eye(3, device=dev)[None]

    def verts(jaw):
        with torch.no_grad():
            return fm(shape_params=z(300), expression_params=z(100), neck_pose_params=I3,
                      jaw_pose_params=rotvec_to_rotmat(torch.tensor([[jaw, 0.0, 0.0]], device=dev)),
                      eye_pose_params=torch.eye(3, device=dev)[None, None].expand(1, 2, 3, 3),
                      root_pose_params=I3)[0, :V]

    eps = 0.02
    J = ((verts(eps) - verts(0.0)) / eps).reshape(V * 3, 1).double().cpu()
    return torch.cat([E, J], 1), V


def arkit_basis(path, V):
    bs = np.load(path).astype(np.float64)[:, :V]  # [52, V(+teeth), 3] (LAM's ARKit-on-FLAME shapes)
    return torch.from_numpy(bs.reshape(52, V * 3).T)  # [3V, 52]


def cmd_arkit_map(a):
    """Fixed linear map ARKit-52 -> FLAME expression (100) + jaw pitch, by least squares on the template."""
    fm = flame_model().cpu()
    A, V = geometry_basis(fm)
    B = arkit_basis(a.arkit, V)
    lam = 1e-6 * float((A * A).sum()) / A.shape[1]
    X = torch.linalg.solve(A.T @ A + lam * torch.eye(101, dtype=torch.float64), A.T @ B)  # [101, 52]
    res = (A @ X - B).norm(dim=0) / B.norm(dim=0).clamp_min(1e-9)
    M = X[:100].T.contiguous().numpy().astype(np.float32)  # [52, 100]
    jaw = X[100].numpy().astype(np.float32)  # [52] radians of jaw pitch per unit weight
    np.savez(a.out, M=M, jaw=jaw, rel_residual=res.numpy().astype(np.float32))
    info = {n: {"rel_res": round(float(res[i]), 3), "jaw_rad": round(float(jaw[i]), 3)}
            for i, n in enumerate(ARKIT) if n in ("jawOpen", "mouthClose", "mouthFunnel", "mouthPucker",
                                                  "mouthStretchLeft", "mouthSmileLeft", "eyeBlinkLeft",
                                                  "mouthRollLower", "browInnerUp")}
    info["median_rel_res"] = round(float(res.median()), 3)
    print(json.dumps(info))


def cmd_overlay(a):
    """Tracked FLAME (with teeth) shaded over the frames: the tracking check."""
    import nvdiffrast.torch as dr
    from model.mv_reconstruction import vis_shading_mesh

    js = json.loads((Path(a.data) / a.json).read_text())
    want = [int(x) for x in a.frames.split(",")]
    frames = [f for f in js["frames"] if f["timestep_index"] in want]
    fm = flame_model()
    cam = cams_from_json(js)
    p = load_params(a.data, frames)
    v = flame_verts(fm, p)
    glctx = dr.RasterizeCudaContext()
    tiles = []
    for i, fr in enumerate(frames):
        img = torch.from_numpy(_read(Path(a.seq) / "images" / f"{fr['timestep_index']:06d}.jpg")).float().cuda() / 255
        sh, m = vis_shading_mesh(glctx, cam["w"], cam["h"], cam["proj"].cuda()[None], v[i:i + 1],
                                 fm.faces.to(torch.int32))
        sh, m = sh[0], m[0]
        mix = torch.where(m, img * 0.45 + sh * 0.55, img)
        tile = torch.cat([img, mix], 1)
        tiles.append((tile.clamp(0, 1) * 255).byte().cpu().numpy())
    grid = np.concatenate(tiles, 0) if len(tiles) <= 2 else np.concatenate(
        [np.concatenate(tiles[i:i + 2], 1) for i in range(0, len(tiles) - len(tiles) % 2, 2)], 0)
    from PIL import Image

    Image.fromarray(grid).resize((grid.shape[1] // 2, grid.shape[0] // 2), Image.LANCZOS).save(a.out)


def cmd_train(a):
    import random

    import nvdiffrast.torch as dr
    from torch.utils.data import DataLoader as TorchDataLoader, Sampler
    from dataset import NeRSembleGADataset
    from model import FLAMEBindingModel, MultiViewReconstruction
    from utils import Struct

    cfg = json.loads(Path(a.cfg).read_text())
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(0)
    random.seed(0)
    fm = flame_model()
    ds = NeRSembleGADataset(fm, str(Path(a.data) / "transforms_train.json"))
    st, mcfg = model_struct(cfg.get("model"))
    (out / "model_cfg.json").write_text(json.dumps(mcfg))
    gm = FLAMEBindingModel(st, fm, dr.RasterizeCudaContext())
    gm.initialize()
    tr = cfg["train"]
    bs, iters = tr["batch_size"], tr["iteration"]

    class Endless(Sampler):
        def __iter__(self):
            while True:
                yield random.randint(0, len(ds) - 1)

    it = iter(TorchDataLoader(ds, batch_size=bs, sampler=Endless(), num_workers=6, pin_memory=True,
                              persistent_workers=True))
    recon = MultiViewReconstruction(ds.fov_x, ds.fov_y, ds.image_width, ds.image_height, gm, batch_size=bs,
                                    recon_config=Struct(**tr["recon"]), tb_writer=None)
    t0 = time.time()
    steps = (iters + bs - 1) // bs
    for s in range(steps):
        d = next(it)
        d = {k: v.cuda(non_blocking=True) for k, v in d.items()}
        img = d["image"].float() / 255.0
        recon.step(img, d["mesh"], d["blend_weight"], d["cam_view_mat"], d["cam_proj_mat"], d["cam_position"])
        if s % max(1, steps // 10) == 0:
            print(f"step {s}/{steps} images {s * bs} {time.time() - t0:.0f}s", flush=True)
    gm.prune()
    gm.save_ply(str(out / "model.ply"))
    info = {"frames": len(ds), "images_seen": steps * bs, "train_s": round(time.time() - t0, 1),
            "n_gaussians": int(gm.num_gaussian), "img_per_s": round(steps * bs / (time.time() - t0), 1)}
    (out / "train_info.json").write_text(json.dumps(info))
    print(json.dumps(info), flush=True)


def composite(rgb, alpha, plate, plate_alpha, plate_fg, bg):
    """Render (premultiplied on black) over the torso of the plate frame (below the export's neck line).
    rgb [3,H,W] alpha [1,H,W] torch; plate [H,W,3] uint8; plate_alpha/plate_fg [H,W] float; bg [H,W,3] float 0..1."""
    torso = np.clip(plate_alpha - plate_fg, 0, 1)[..., None]  # export fg = alpha * neck-line mask
    under = plate.astype(np.float32) / 255 * torso + bg * (1 - torso)
    r = rgb.permute(1, 2, 0).cpu().numpy()
    al = alpha[0].cpu().numpy()[..., None]
    return (np.clip(r + under * (1 - al), 0, 1) * 255).astype(np.uint8)


def _bg(seq):
    return np.load(Path(seq) / "bg.npy").astype(np.float32) / 255.0


def _plate(seq, data, ti):
    plate = _read(Path(seq) / "images" / f"{ti:06d}.jpg")
    pa = _read_gray(Path(seq) / "alpha_maps" / f"{ti:06d}.jpg")
    pf = _read_gray(Path(data) / "fg_masks" / f"{ti:05d}_00.png")
    return plate, pa, pf


def _ffmpeg(out, fps, size, wav=None, scale=None):
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", f"{size[0]}x{size[1]}", "-r", str(fps), "-i", "-"]
    if wav:
        cmd += ["-i", wav]
    if scale:
        cmd += ["-vf", f"scale={scale}:flags=lanczos"]
    cmd += ["-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p"]
    if wav:
        cmd += ["-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-shortest"]
    cmd += ["-movflags", "+faststart", out]
    return subprocess.Popen(cmd, stdin=subprocess.PIPE)


def cmd_test(a):
    """Held-out clip: Wan original | model(s), composited on the same frame's torso; MP4 + PNG sheet."""
    from PIL import Image, ImageDraw

    js = json.loads((Path(a.data) / "transforms_test.json").read_text())
    frames = sorted(js["frames"], key=lambda f: f["timestep_index"])
    fm = flame_model()
    cam = cams_from_json(js)
    p = load_params(a.data, frames)
    models = [load_model(m, fm) for m in a.models.split(",")]
    labels = ["Wan original (held out)"] + a.labels.split(",")
    bg = _bg(a.seq)
    W, H = cam["w"], cam["h"]
    ff = _ffmpeg(a.out + ".mp4", a.fps, (W * len(labels), H))
    sheet, l1 = [], [[] for _ in models]
    pick = set(np.linspace(0, len(frames) - 1, 4).round().astype(int).tolist())
    for i0 in range(0, len(frames), 8):
        idx = list(range(i0, min(len(frames), i0 + 8)))
        sub = {k: (v[idx] if isinstance(v, np.ndarray) and v.ndim and v.shape[0] == len(frames) and k not in
                   ("shape", "static_offset") else v) for k, v in p.items()}
        verts = flame_verts(fm, sub)
        outs = [render(gm, cam, verts, sub["expr"]) for gm in models]
        for j, i in enumerate(idx):
            ti = frames[i]["timestep_index"]
            plate, pa, pf = _plate(a.seq, a.data, ti)
            row = [plate]
            for k, (rgb, al) in enumerate(outs):
                c = composite(rgb[j], al[j], plate, pa, pf, bg)
                m = pf > 0.5
                l1[k].append(float(np.abs(c[m].astype(np.float32) - plate[m]).mean()))
                row.append(c)
            im = Image.fromarray(np.concatenate(row, 1))
            d = ImageDraw.Draw(im)
            for k, lab in enumerate(labels):
                d.text((k * W + 12, 12), lab, fill=(20, 20, 20))
            arr = np.asarray(im)
            ff.stdin.write(arr.tobytes())
            if i in pick:
                sheet.append(arr)
    ff.stdin.close()
    ff.wait()
    Image.fromarray(np.concatenate(sheet, 0)).resize((W * len(labels) // 2, H * len(sheet) // 2),
                                                     Image.LANCZOS).save(a.out + "_sheet.png")
    print(json.dumps({"test_frames": len(frames),
                      "head_l1_0_255": {lab: round(float(np.mean(v)), 2) for lab, v in zip(labels[1:], l1)}}))


def subspace_map(fm, data, arkit_bs, k=16, reg=0.02, clip=2.5):
    """ARKit-52 -> FLAME (expr 100 + jaw pitch), restricted to the top-k principal directions of this teacher's
    tracked training expressions and regularised in units of their standard deviation, so the head is only driven
    with expressions like the ones it was trained on. Still one fixed linear map: x = x_ref + D^T clip(U w)."""
    js = json.loads((Path(data) / "transforms_train.json").read_text())
    p = load_params(data, js["frames"])
    X = np.concatenate([p["expr"], p["jaw_pose"][:, :1]], 1).astype(np.float64)  # [N, 101]
    mu = X.mean(0)
    _, S, Vt = np.linalg.svd(X - mu, full_matrices=False)
    sig = S[:k] / np.sqrt(len(X))
    D = Vt[:k] * sig[:, None]  # [k, 101]: one sigma along each principal direction
    A, V = geometry_basis(fm)
    B = arkit_basis(arkit_bs, V).numpy()  # [3V, 52]
    G = A.numpy() @ D.T  # [3V, k]
    GtG = G.T @ G
    lam = reg * np.trace(GtG) / k
    U = np.linalg.solve(GtG + lam * np.eye(k), G.T @ B)  # [k, 52]
    res = np.linalg.norm(G @ U - B, axis=0) / np.maximum(np.linalg.norm(B, axis=0), 1e-9)
    names = ("jawOpen", "mouthFunnel", "mouthPucker", "mouthClose", "mouthStretchLeft", "mouthRollLower",
             "eyeBlinkLeft", "browInnerUp")
    info = {"pca_k": k, "pca_var_kept": round(float((S[:k] ** 2).sum() / (S ** 2).sum()), 3),
            "rel_res": {n: round(float(res[ARKIT.index(n)]), 2) for n in names},
            "u_per_unit": {n: round(float(np.abs(U[:, ARKIT.index(n)]).max()), 2) for n in names[:4]}}
    return {"U": U, "D": D}, info


MOUTH_IDX = [i for i, n in enumerate(ARKIT) if n.startswith(("jaw", "mouth", "tongue"))]


def data_map(fm, data, arkit_bs, x_ref, reg=0.01):
    """Learn ARKit-52 -> (expr 100 + jaw pitch) from this teacher's own tracked training frames:
    1. each frame's expression geometry (relative to the reference frame) is fitted with LAM's ARKit-on-FLAME
       shapes, weights in [0, 1] (bounded least squares, on the vertices the shapes move);
    2. a ridge-regression linear map from those 52 weights to the frame's FLAME expr + jaw.
    Returns the map (R [52, 101]) and the per-frame weights/params for the example-based variant."""
    from scipy.optimize import lsq_linear

    js = json.loads((Path(data) / "transforms_train.json").read_text())
    p = load_params(data, js["frames"])
    X = np.concatenate([p["expr"], p["jaw_pose"][:, :1]], 1).astype(np.float64)  # [N, 101]
    A, V = geometry_basis(fm)
    A = A.numpy()
    B = arkit_basis(arkit_bs, V).numpy()  # [3V, 52]
    mag = np.linalg.norm(B.reshape(V, 3, 52), axis=1).max(1)  # per vertex, largest ARKit displacement
    rows = np.repeat(mag > 5e-4, 3)  # vertices that some ARKit shape moves by > 0.5 mm
    Bs, As = B[rows], A[rows]
    dX = X - x_ref[None]
    Wt = np.zeros((len(X), 52))
    rr = []
    for i in range(len(X)):
        dv = As @ dX[i]
        r = lsq_linear(Bs, dv, bounds=(0.0, 1.0), method="bvls", max_iter=200)
        Wt[i] = r.x
        rr.append(np.linalg.norm(Bs @ r.x - dv) / max(np.linalg.norm(dv), 1e-9))
    G = Wt.T @ Wt
    lam = reg * np.trace(G) / 52
    R = np.linalg.solve(G + lam * np.eye(52), Wt.T @ dX)  # [52, 101]
    pred = Wt @ R
    info = {"frames": len(X), "fit_rel_res_median": round(float(np.median(rr)), 3),
            "regression_r2": round(float(1 - ((pred - dX) ** 2).sum() / ((dX - dX.mean(0)) ** 2).sum()), 3),
            "track_w_p99": {n: round(float(np.percentile(Wt[:, ARKIT.index(n)], 99)), 2)
                            for n in ("jawOpen", "mouthFunnel", "mouthPucker", "mouthClose", "mouthStretchLeft",
                                      "mouthSmileLeft", "eyeBlinkLeft")}}
    return R, Wt, X, info


def knn_drive(w, Wt, X, k=6, eye_w=0.5):
    """Example-based variant: each driving frame takes the weighted mean expression of the k tracked frames
    whose fitted ARKit weights are closest (mouth channels, eyes at half weight), then a light temporal blur."""
    from scipy.ndimage import gaussian_filter1d

    sw = np.full(52, eye_w)
    sw[MOUTH_IDX] = 1.0
    q, base = w * sw, Wt * sw
    d2 = ((q[:, None, :] - base[None]) ** 2).sum(-1)  # [T, N]
    nn = np.argsort(d2, 1)[:, :k]
    wt = 1.0 / (np.sqrt(np.take_along_axis(d2, nn, 1)) + 1e-3)
    x = (X[nn] * wt[..., None]).sum(1) / wt.sum(1, keepdims=True)
    return gaussian_filter1d(x, 1.0, axis=0)


def cmd_drive(a):
    """ARKit-52 per frame (+ head yaw/pitch) -> FLAME -> RGBAvatar -> head-and-shoulders MP4 with audio."""
    from PIL import Image
    from scipy.spatial.transform import Rotation as R

    js = json.loads((Path(a.data) / "transforms.json").read_text())
    ref = [f for f in js["frames"] if f["timestep_index"] == a.ref][0]
    fm = flame_model()
    cam = cams_from_json(js)
    base = load_params(a.data, [ref])
    gm = load_model(a.model, fm)
    mp = np.load(a.map)
    drv = np.load(a.arkit)
    w = drv["arkit"].astype(np.float32)  # [T, 52]
    yaw, pitch = drv["yaw"], drv["pitch"]
    T = len(w)
    jaw = np.repeat(base["jaw_pose"], T, 0)
    info = {}
    if a.arkit_bs and a.map_mode in ("data", "knn"):
        x_ref = np.concatenate([base["expr"][0], base["jaw_pose"][0, :1]])
        Rmap, Wt, Xt, info = data_map(fm, a.data, a.arkit_bs, x_ref)
        if a.map_mode == "data":  # one fixed linear 52 -> 101 map learned from the teacher's tracking
            x = x_ref[None] + (w * a.expr_gain) @ Rmap
        else:
            x = knn_drive(w * a.expr_gain, Wt, Xt)
        expr = x[:, :100].astype(np.float32)
        jaw[:, 0] = np.maximum(0.0, x[:, 100])
        info["map_mode"] = a.map_mode
    elif a.arkit_bs:  # fixed 52 -> (100 expr + jaw) map inside the teacher's own tracked-expression subspace
        Mx, info = subspace_map(fm, a.data, a.arkit_bs, k=a.pca_k, reg=a.reg, clip=a.clip_sigma)
        x_ref = np.concatenate([base["expr"][0], base["jaw_pose"][0, :1]])
        u = np.clip((w * a.expr_gain) @ Mx["U"].T, -a.clip_sigma, a.clip_sigma)  # [T, K] in units of sigma
        x = x_ref[None] + u @ Mx["D"]  # [T, 101]
        expr = x[:, :100].astype(np.float32)
        jaw[:, 0] = np.maximum(0.0, x[:, 100])
        info["u_abs_max"] = round(float(np.abs(u).max()), 2)
        info["u_clipped_frac"] = round(float((np.abs(u) >= a.clip_sigma - 1e-6).mean()), 3)
    else:  # direct least-squares map (v1; can leave the training distribution)
        expr = base["expr"] + w @ mp["M"] * a.expr_gain
        jaw[:, 0] = np.maximum(0.0, jaw[:, 0] + w @ mp["jaw"] * a.jaw_gain)
    r0 = R.from_rotvec(base["neck_pose"][0])
    neck = np.stack([(R.from_euler("yx", [yaw[i], pitch[i]]) * r0).as_rotvec() for i in range(T)]).astype(np.float32)
    p = {"translation": np.repeat(base["translation"], T, 0), "rotation": np.repeat(base["rotation"], T, 0),
         "neck_pose": neck, "jaw_pose": jaw.astype(np.float32), "eyes_pose": np.repeat(base["eyes_pose"], T, 0),
         "expr": expr.astype(np.float32), "shape": base["shape"], "static_offset": base["static_offset"]}
    plate, pa, pf = _plate(a.seq, a.data, a.ref)
    bg = _bg(a.seq)
    W, H = cam["w"], cam["h"]
    ff = _ffmpeg(a.out + ".mp4", a.fps, (W, H), wav=a.wav, scale=f"{a.size}:{a.size}")
    keep = {}
    want = json.loads(a.stills) if a.stills else {}
    for i0 in range(0, T, 10):
        idx = list(range(i0, min(T, i0 + 10)))
        sub = {k: (v[idx] if k not in ("shape", "static_offset") else v) for k, v in p.items()}
        verts = flame_verts(fm, sub)
        rgb, al = render(gm, cam, verts, sub["expr"])
        for j, i in enumerate(idx):
            c = composite(rgb[j], al[j], plate, pa, pf, bg)
            ff.stdin.write(c.tobytes())
            for lab, fi in want.items():
                if fi == i:
                    keep[lab] = c
    ff.stdin.close()
    if ff.wait() != 0:
        raise RuntimeError("ffmpeg failed")
    for lab, c in keep.items():
        Image.fromarray(c).resize((a.size, a.size), Image.LANCZOS).save(f"{a.out}_still_{lab}.png")
    print(json.dumps({"frames": T, "seconds": round(T / a.fps, 2), "jaw_max_rad": round(float(jaw[:, 0].max()), 3),
                      "expr_abs_max": round(float(np.abs(expr).max()), 2)} | info))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd")
    for k in ("flame", "arkit", "out", "data", "seq", "cfg", "models", "labels", "model", "map", "wav", "frames",
              "stills", "arkit_bs"):
        ap.add_argument(f"--{k}", default="")
    ap.add_argument("--json", default="transforms.json")
    ap.add_argument("--ref", type=int, default=0)
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--size", type=int, default=720)
    ap.add_argument("--expr_gain", type=float, default=1.0)
    ap.add_argument("--jaw_gain", type=float, default=1.0)
    ap.add_argument("--pca_k", type=int, default=16)
    ap.add_argument("--reg", type=float, default=0.02)
    ap.add_argument("--clip_sigma", type=float, default=2.5)
    ap.add_argument("--map_mode", default="subspace")
    args = ap.parse_args()
    {"arkit_map": cmd_arkit_map, "overlay": cmd_overlay, "train": cmd_train, "test": cmd_test,
     "drive": cmd_drive}[args.cmd](args)
