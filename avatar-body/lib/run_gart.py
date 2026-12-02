"""GART on one subject: export InstantAvatar-format train data, fit, render held-out + novel poses, stats."""
import os
import os.path as osp
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import torch

sys.path.insert(0, "/opt/enara")
from lib.common import W, load_subject, log, novel_smpl, save_rgb, smpl_pose24, write_stats  # noqa: E402

GART = "/opt/GART"
SMPL_NEUTRAL = "/lhm/lhm/pretrained_models/human_model_files/smpl/SMPL_NEUTRAL.pkl"


def export(sid, d, z):
    root = Path(GART) / "data/insav_wild" / sid
    (root / "images").mkdir(parents=True, exist_ok=True)
    (root / "masks").mkdir(parents=True, exist_ok=True)
    tr_idx = np.where(z["train"])[0]
    for j, i in enumerate(tr_idx):
        im = cv2.imread(str(d / f"images/{i:05d}.jpg"))
        cv2.imwrite(str(root / f"images/{j:05d}.png"), im)
        os.link(d / f"masks/{i:05d}.png", root / f"masks/{j:05d}.png") if not (root / f"masks/{j:05d}.png").exists() else None
    np.savez(root / "cameras.npz", intrinsic=z["K"].astype(np.float32), extrinsic=np.eye(4, dtype=np.float32),
             height=int(z["H"]), width=int(z["W"]))
    pose, tr = smpl_pose24(z, tr_idx)
    np.savez(root / "poses_optimized.npz", betas=z["smpl_betas"][:1].astype(np.float32),
             global_orient=pose[:, 0], body_pose=pose[:, 1:].reshape(-1, 69), transl=tr)
    return tr_idx


def main(sid: str, steps: int):
    t0 = time.time()
    d, z, info = load_subject(sid)
    tr_idx = export(sid, d, z)
    log(f"export {len(tr_idx)} train frames ({time.time() - t0:.0f}s)")
    names, npose, ntr = novel_smpl(z)  # uses pip smplx: do it before GART's own 'smplx' package takes over
    os.chdir(GART)
    for k in list(sys.modules):  # GART imports 'smplx.smplx' from lib_gart/smplx, not the pip package
        if k == "smplx" or k.startswith("smplx."):
            del sys.modules[k]
    # lib_gart/smplx is a namespace dir, which loses to the regular pip package: make it a regular package
    for d in (f"{GART}/lib_gart/smplx", f"{GART}/lib_data/smplx"):
        if not os.path.exists(f"{d}/__init__.py"):
            open(f"{d}/__init__.py", "w").write("from .smplx import *  # noqa\nfrom . import smplx  # noqa\n")
    # the dog (SMAL) template needs data we do not have and is not used for humans: stub it out
    import types
    smal = types.ModuleType("smal")
    smal_tpg = types.ModuleType("smal.smal_tpg")
    smal_tpg.SMAL = type("SMAL", (), {})
    smal.smal_tpg = smal_tpg
    sys.modules["smal"], sys.modules["smal.smal_tpg"] = smal, smal_tpg
    sys.path.insert(0, f"{GART}/lib_gart")
    sys.path.insert(0, GART)
    from omegaconf import OmegaConf
    from solver import TGFitter
    from lib_render.gauspl_renderer import render_cam_pcl

    prof = OmegaConf.load(f"{GART}/profiles/ubc/ubc_mlp.yaml")  # the paper's loose-clothing (UBC) profile
    prof.START_END_SKIP = [0, 100000, 1]
    prof.DATA_STAY_GPU_FLAG = False
    if steps:  # dry run / custom length: scale the schedule
        s = steps / prof.TOTAL_steps
        prof.TOTAL_steps = steps
        for k in ("DENSIFY_END", "W_START_STEP", "POSE_OPTIMIZE_START_STEP", "DENSIFY_START", "PRUNE_START"):
            prof[k] = max(1, int(prof[k] * s))
        for k in ("INCREASE_SPH_STEP", "RESET_OPACITY_STEPS", "REGAUSSIAN_STEPS"):
            prof[k] = [max(1, int(v * s)) for v in prof[k]]
    pf = Path("/tmp/gart_profile.yaml")
    OmegaConf.save(prof, pf)
    log_dir = f"/tmp/gart_logs/{sid}"
    device = torch.device("cuda:0")
    solver = TGFitter(log_dir=log_dir, profile_fn=str(pf), mode="human", template_model_path=SMPL_NEUTRAL,
                      device=device, FAST_TRAINING=True)
    provider, _ = solver.prepare_real_seq(sid, "instant_avatar_wild", split="train",
                                          ins_avt_wild_start_end_skip=solver.START_END_SKIP)
    t1 = time.time()
    model, provider = solver.run(provider)
    train_s = time.time() - t1
    log(f"trained {prof.TOTAL_steps} steps in {train_s:.0f}s")
    model.to(device)
    model.eval()
    model.cache_for_fast()
    sph = model.max_sph_order
    K = torch.tensor(z["K"], dtype=torch.float32, device=device)
    H, Wd = int(z["H"]), int(z["W"])
    out = W / "results" / "gart" / sid

    def render(theta, trans):
        th = torch.tensor(theta, device=device)[None]
        tt = torch.tensor(trans, device=device)[None]
        with torch.no_grad():
            mu, fr, sc, op, c, _ = model(th, tt, additional_dict={}, active_sph_order=sph, fast=True)
            pkg = render_cam_pcl(mu[0], fr[0], sc[0], op[0], c[0], H, Wd, K, False, sph, [1.0, 1.0, 1.0])
        return pkg["rgb"].permute(1, 2, 0).cpu().numpy()

    te_idx = np.where(~z["train"])[0]
    pose, tr = smpl_pose24(z)
    for i in te_idx:
        save_rgb(out / f"test/{i:05d}.png", render(pose[i], tr[i]))
    for i in tr_idx[:: max(1, len(tr_idx) // 6)]:
        save_rgb(out / f"train/{i:05d}.png", render(pose[i], tr[i]))
    for n, p, t in zip(names, npose, ntr):
        save_rgb(out / f"novel/{n}.png", render(p, t))
    # desktop-GPU render speed (A10G) for reference
    torch.cuda.synchronize()
    ts = time.time()
    for k in range(100):
        render(pose[te_idx[k % len(te_idx)]], tr[te_idx[k % len(te_idx)]])
    torch.cuda.synchronize()
    fps = 100 / (time.time() - ts)
    N = int(model.N)
    rest = int(getattr(model.add_bones, "num_bones", prof.W_REST_DIM) or 0)
    stats = dict(method="gart", sid=sid, steps=int(prof.TOTAL_steps), train_s=train_s, total_s=time.time() - t0,
                 n_gauss=N, sh_degree=int(sph), latent_bones=rest,
                 skinning=f"LBS: 24 SMPL bones + {rest} latent bones (bone transforms from a small pose MLP, "
                          "once per frame); per-Gaussian weights baked",
                 per_frame_network="tiny pose->bones MLP (CPU-cheap), no per-Gaussian network",
                 ckpt_mb=osp.getsize(f"{log_dir}/model.pth") / 1e6, render_fps_a10g=fps, res=[Wd, H])
    write_stats("gart", sid, stats)
    log("stats", stats)
    return stats


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 0)
