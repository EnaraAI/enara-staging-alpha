"""Step 4 training additions on top of rgba_tool (runs with cwd /opt/RGBAvatar):

    python train_v2.py filter --data EXPORT                 # drop bad tracked frames (writes transforms_train.json)
    python train_v2.py train  --data EXPORT --cfg C --out M  # RGBAvatar + LPIPS + mouth-weighted L1 + teeth gating

* Frame filter (the v1 "last frame" and "teeth through the chin" problems): a frame is dropped when its head pose
  jumps against its neighbours in the same clip (tracking failure, e.g. VHAP's last frame), when the jaw pose is
  implausible (pitch < -0.05 or > 0.5 rad, |yaw| or |roll| > 0.1 rad), or when the teeth are visible in the
  rasterised tracked mesh while the lips are closed (teeth poking out of the face).
* Mouth weighting: an extra L1 term inside the rasterised mouth region (lip and teeth triangles, dilated).
* Teeth gating: teeth Gaussians only render where their triangle is visible in the rasterised mesh, so the teeth
  can never show through the chin or the closed lips (used in training and in rendering).
* LPIPS: RGBAvatar's own perceptual term (VGG), on from 20k images (lambda_lpips in the config).
"""
import argparse
import json
import random
import sys
import time
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, "/opt/enara")
sys.path.insert(0, "/opt/RGBAvatar")
import rgba_tool as RT  # noqa: E402

V_FLAME = 5023


def _faces_sets(faces, lips_vidx):
    f = faces.long()
    teeth = (f >= V_FLAME).all(1)
    lipset = torch.zeros(int(f.max()) + 1, dtype=torch.bool, device=f.device)
    lipset[torch.as_tensor(lips_vidx, device=f.device)] = True
    lipset[V_FLAME:] = True
    mouth = lipset[f].all(1)
    return teeth, mouth


def raster_ids(glctx, verts, faces, proj, H, W):
    import nvdiffrast.torch as dr

    vp = torch.nn.functional.pad(verts, [0, 1], value=1.0)
    clip = torch.matmul(vp, proj.transpose(-1, -2))
    rast, _ = dr.rasterize(glctx, clip.contiguous(), faces.to(torch.int32), resolution=(H, W))
    return rast[..., 3].long() - 1  # [B,H,W] face id, -1 = none


def teeth_gate(gs, face_vis, binding_face_id, teeth_faces):
    """Zero the opacity of teeth Gaussians whose triangle is not visible. face_vis [B,F] bool."""
    from diff_renderer import GaussianAttributes

    on_teeth = teeth_faces[binding_face_id]  # [N]
    vis = face_vis[:, binding_face_id]  # [B,N]
    gate = torch.where(on_teeth[None], vis.float(), torch.ones_like(vis, dtype=torch.float32))[..., None]
    op = gs.opacity
    if op.dim() == 2:
        op = op[None].expand(gate.shape[0], -1, -1)
    return GaussianAttributes(gs.xyz, op * gate, gs.scaling, gs.rotation, gs.sh)


def visible_faces(ids, F):
    B = ids.shape[0]
    vis = torch.zeros(B, F + 1, dtype=torch.bool, device=ids.device)
    vis.scatter_(1, (ids.reshape(B, -1) + 1).clamp_min(0), True)
    return vis[:, 1:]


def gated_render(gm, cam, verts, expr, glctx, teeth_faces, bg=0.0):
    """rgba_tool.render with teeth gating."""
    from model.mv_reconstruction import render_gs_batch

    B = verts.shape[0]
    with torch.no_grad():
        g = gm.gaussian_deform_batch(verts, torch.as_tensor(expr, dtype=torch.float32, device="cuda"))
        proj = cam["proj"].cuda()[None].expand(B, -1, -1)
        ids = raster_ids(glctx, verts, gm.template_faces, proj, cam["h"], cam["w"])
        g = teeth_gate(g, visible_faces(ids, gm.template_faces.shape[0]), gm.binding_face_id, teeth_faces)
        out = render_gs_batch(cam["fov_x"], cam["fov_y"], cam["w"], cam["h"], cam["view"].cuda()[None].expand(B, -1, -1),
                              proj, cam["pos"].cuda()[None].expand(B, -1), torch.full((B, 3), bg, device="cuda"), g)
    return out["color"].clamp(0, 1), out["alpha"].clamp(0, 1)


# ---------------------------------------------------------------------------------------------- filter
def cmd_filter(a):
    import nvdiffrast.torch as dr

    data = Path(a.data)
    js = json.loads((data / "transforms_train.json").read_text())
    meta = json.loads(Path(a.meta).read_text()) if a.meta else {"clips": {}}
    frames = sorted(js["frames"], key=lambda f: f["timestep_index"])
    p = RT.load_params(data, frames)
    T = len(frames)
    ti = np.array([f["timestep_index"] for f in frames])
    clip = np.array([next((c for c, (s, e) in meta["clips"].items() if s <= t < e), "") for t in ti])
    drop = {}
    # 1. pose jumps vs the neighbours' median (same clip)
    tr, rot = p["translation"], p["rotation"]
    for i in range(T):
        nb = [j for j in range(max(0, i - 3), min(T, i + 4)) if j != i and clip[j] == clip[i]]
        if len(nb) < 2:
            continue
        dt = np.linalg.norm(tr[i] - np.median(tr[nb], 0))
        dr_ = np.linalg.norm(rot[i] - np.median(rot[nb], 0))
        if dt > 0.012 or dr_ > 0.06:
            drop[int(ti[i])] = f"pose jump {dt * 1000:.0f}mm {np.degrees(dr_):.1f}deg"
    # the last frame of every clip (VHAP's last frame/batch was unreliable in v1)
    for c, (s, e) in meta["clips"].items():
        drop.setdefault(int(e - 1), "last frame of clip")
    # 2. jaw sanity
    jaw = p["jaw_pose"]
    for i in np.nonzero((jaw[:, 0] < -0.05) | (jaw[:, 0] > 0.5) | (np.abs(jaw[:, 1]) > 0.1) |
                        (np.abs(jaw[:, 2]) > 0.1))[0]:
        drop.setdefault(int(ti[i]), f"jaw {np.round(jaw[i], 3).tolist()}")
    # 3. teeth visible while the lips are closed
    fm = RT.flame_model()
    cam = RT.cams_from_json(js)
    glctx = dr.RasterizeCudaContext()
    fp = np.load(a.flame_plain)
    teeth_f, _ = _faces_sets(fm.faces.cuda(), fp["lips_vidx"])
    up, lo = 13, 14  # mediapipe inner-lip midpoints, via the embedding
    mp = list(fp["mp_lmk_idx"])
    tri = fp["faces"][fp["mp_face_idx"]]
    bary = torch.as_tensor(fp["mp_bary"]).cuda()
    for i0 in range(0, T, 32):
        idx = list(range(i0, min(T, i0 + 32)))
        sub = {k: (v[idx] if isinstance(v, np.ndarray) and v.ndim and v.shape[0] == T and k not in
                   ("shape", "static_offset") else v) for k, v in p.items()}
        v = RT.flame_verts(fm, sub)
        ids = raster_ids(glctx, v, fm.faces.cuda(), cam["proj"].cuda()[None].expand(len(idx), -1, -1), cam["h"], cam["w"])
        tp = (teeth_f[ids.clamp_min(0)] & (ids >= 0)).reshape(len(idx), -1).sum(1)
        lm = (v[:, torch.as_tensor(tri).cuda().long()] * bary[None, ..., None]).sum(2)
        gap = (lm[:, mp.index(up)] - lm[:, mp.index(lo)]).norm(dim=-1) * 1000
        for j, i in enumerate(idx):
            if gap[j] < 2.0 and tp[j] > 30:
                drop.setdefault(int(ti[i]), f"teeth visible with closed lips ({int(tp[j])} px)")
    keep = [f for f in frames if f["timestep_index"] not in drop]
    (data / "transforms_train_unfiltered.json").write_text(json.dumps(js))
    out = {k: v for k, v in js.items() if k != "frames"} | {"frames": keep}
    out["timestep_indices"] = [f["timestep_index"] for f in keep]
    (data / "transforms_train.json").write_text(json.dumps(out))
    reasons = {}
    for r in drop.values():
        k = r.split(" ")[0] + " " + r.split(" ")[1]
        reasons[k] = reasons.get(k, 0) + 1
    print(json.dumps({"frames": T, "kept": len(keep), "dropped": len(frames) - len(keep), "reasons": reasons}))


# ---------------------------------------------------------------------------------------------- train
def cmd_train(a):
    import nvdiffrast.torch as dr
    from torch.utils.data import DataLoader as TorchDataLoader, Sampler
    from dataset import NeRSembleGADataset
    from model import FLAMEBindingModel, MultiViewReconstruction
    from model.mv_reconstruction import render_gs_batch
    from utils import Struct, l1_loss

    cfg = json.loads(Path(a.cfg).read_text())
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(0)
    random.seed(0)
    fm = RT.flame_model()
    fp = np.load(a.flame_plain)
    ds = NeRSembleGADataset(fm, str(Path(a.data) / "transforms_train.json"))
    st, mcfg = RT.model_struct(cfg.get("model"))
    (out / "model_cfg.json").write_text(json.dumps(mcfg))
    glctx = dr.RasterizeCudaContext()
    gm = FLAMEBindingModel(st, fm, glctx)
    gm.initialize()
    teeth_f, mouth_f = _faces_sets(gm.template_faces.cuda(), fp["lips_vidx"])
    tr = cfg["train"]
    rc = tr["recon"]
    lam_mouth = float(rc.pop("lambda_mouth", 0.0))
    gate = bool(rc.pop("teeth_gate", True))
    bs, iters = tr["batch_size"], tr["iteration"]

    class Endless(Sampler):
        def __iter__(self):
            while True:
                yield random.randint(0, len(ds) - 1)

    it = iter(TorchDataLoader(ds, batch_size=bs, sampler=Endless(), num_workers=6, pin_memory=True,
                              persistent_workers=True))
    recon = MultiViewReconstruction(ds.fov_x, ds.fov_y, ds.image_width, ds.image_height, gm, batch_size=bs,
                                    recon_config=Struct(**rc), tb_writer=None)
    H, W = ds.image_height, ds.image_width
    orig_deform = gm.gaussian_deform_batch
    state = {}

    def deform_gated(mesh, bw=None):
        g = orig_deform(mesh, bw)
        if gate and "vis" in state:
            g = teeth_gate(g, state["vis"], gm.binding_face_id, teeth_f)
        return g

    gm.gaussian_deform_batch = deform_gated
    pool = torch.nn.MaxPool2d(15, 1, 7)
    t0 = time.time()
    steps = (iters + bs - 1) // bs
    log_m = []
    for s in range(steps):
        d = next(it)
        d = {k: v.cuda(non_blocking=True) for k, v in d.items()}
        img = d["image"].float() / 255.0
        if gate or lam_mouth > 0:
            with torch.no_grad():
                ids = raster_ids(glctx, d["mesh"], gm.template_faces, d["cam_proj_mat"].reshape(-1, 4, 4), H, W)
                state["vis"] = visible_faces(ids, gm.template_faces.shape[0])
                mmask = pool((mouth_f[ids.clamp_min(0)] & (ids >= 0)).float()[:, None])  # [B,1,H,W]
        if lam_mouth > 0 and s % 2 == 0:
            # every other step: one extra mouth-weighted L1 step on the same batch (RGBAvatar's step does the main losses)
            recon.update_learning_rate()
            g = gm.gaussian_deform_batch(d["mesh"], None if recon.iteration < rc["blend_start_iter"] else d["blend_weight"])
            recon.optimizer.zero_grad(set_to_none=True)
            res = render_gs_batch(recon.fov_x, recon.fov_y, W, H, d["cam_view_mat"], d["cam_proj_mat"],
                                  d["cam_position"], torch.zeros(img.shape[0], 3, device="cuda"), g, img)
            gt = img[:, :3] * img[:, 3:4]
            lm = (torch.abs(res["color"] - gt) * mmask).sum() / (mmask.sum() * 3 + 1.0)
            (lam_mouth * lm).backward()
            recon.optimizer.step()
            if s % max(1, steps // 10) == 0:
                log_m.append(round(float(lm), 4))
        recon.step(img, d["mesh"], d["blend_weight"], d["cam_view_mat"], d["cam_proj_mat"], d["cam_position"])
        if s % max(1, steps // 10) == 0:
            print(f"step {s}/{steps} images {s * bs} {time.time() - t0:.0f}s mouth_l1 {log_m[-1:] or '-'}", flush=True)
    gm.prune()
    gm.save_ply(str(out / "model.ply"))
    info = {"frames": len(ds), "images_seen": steps * bs, "train_s": round(time.time() - t0, 1),
            "n_gaussians": int(gm.num_gaussian), "img_per_s": round(steps * bs / (time.time() - t0), 1),
            "size": [W, H], "lambda_mouth": lam_mouth, "teeth_gate": gate, "mouth_l1_log": log_m}
    (out / "train_info.json").write_text(json.dumps(info))
    print(json.dumps(info), flush=True)


def cmd_test(a):
    """rgba_tool's held-out render (Wan/S2V original | model), with teeth gating."""
    import nvdiffrast.torch as dr

    fp = np.load(a.flame_plain)
    glctx = dr.RasterizeCudaContext()
    fm = RT.flame_model()
    teeth_f, _ = _faces_sets(fm.faces.cuda(), fp["lips_vidx"])
    if a.gate:
        RT.render = lambda gm, cam, verts, expr, size=None, bg=0.0: gated_render(gm, cam, verts, expr, glctx, teeth_f,
                                                                                 bg)
    RT.cmd_test(a)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd")
    for k in ("data", "cfg", "out", "meta", "flame_plain", "seq", "models", "labels"):
        ap.add_argument(f"--{k}", default="")
    ap.add_argument("--fps", type=int, default=16)
    ap.add_argument("--gate", type=int, default=1)
    a = ap.parse_args()
    {"filter": cmd_filter, "train": cmd_train, "test": cmd_test}[a.cmd](a)
