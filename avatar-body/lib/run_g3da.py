"""3DGS-Avatar on one subject: export PeopleSnapshot (ARAH) format, train with the repo's train.py, then render
held-out frames + novel poses through its own Scene / render code, stats."""
import os
import pickle
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import torch

sys.path.insert(0, "/opt/enara")
from lib.common import W, load_subject, log, novel_smpl, save_rgb, smpl_pose24, write_stats  # noqa: E402

REPO = "/opt/3dgsavatar"
SMPL_NEUTRAL = "/lhm/lhm/pretrained_models/human_model_files/smpl/SMPL_NEUTRAL.pkl"


def body_misc():
    """body_models/misc from the neutral SMPL (used for every 'gender' key: our fits are neutral)."""
    d = Path(REPO) / "body_models/misc"
    if (d / "faces.npz").exists():
        return
    d.mkdir(parents=True, exist_ok=True)
    m = pickle.load(open(SMPL_NEUTRAL, "rb"), encoding="latin1")
    a = lambda x: np.array(x.toarray() if hasattr(x, "toarray") else x)
    g = lambda x: {"male": a(x), "female": a(x), "neutral": a(x)}
    np.savez(d / "faces.npz", faces=a(m["f"]).astype(np.int64))
    np.savez(d / "J_regressors.npz", **g(m["J_regressor"]))
    np.savez(d / "posedirs_all.npz", **g(m["posedirs"]))
    np.savez(d / "shapedirs_all.npz", **g(m["shapedirs"]))
    np.savez(d / "skinning_weights_all.npz", **g(m["weights"]))
    np.savez(d / "v_templates.npz", **g(m["v_template"]))
    np.save(d / "kintree_table.npy", a(m["kintree_table"]).astype(np.int32))


def model_files(pose24, trans, betas):
    """ARAH-style per-frame dicts: minimal_shape (rest verts with betas), bone_transforms (SMPL A), ..."""
    import smplx
    from smplx.lbs import batch_rigid_transform, batch_rodrigues, blend_shapes, vertices2joints
    lay = smplx.create("/lhm/lhm/pretrained_models/human_model_files", "smpl", gender="neutral")
    b = torch.tensor(betas[None], dtype=torch.float32)
    v_shaped = lay.v_template + blend_shapes(b, lay.shapedirs)
    J = vertices2joints(lay.J_regressor, v_shaped)
    n = len(pose24)
    rot = batch_rodrigues(torch.tensor(pose24.reshape(-1, 3))).view(n, 24, 3, 3)
    _, A = batch_rigid_transform(rot, J.expand(n, -1, -1), lay.parents)
    ms = v_shaped[0].numpy().astype(np.float32)
    out = []
    for i in range(n):
        out.append(dict(minimal_shape=ms, betas=betas.astype(np.float32), bone_transforms=A[i].numpy().astype(np.float32),
                        trans=trans[i].astype(np.float32), root_orient=pose24[i, 0].astype(np.float32),
                        pose_body=pose24[i, 1:22].reshape(-1).astype(np.float32),
                        pose_hand=pose24[i, 22:].reshape(-1).astype(np.float32)))
    return out


def export(sid, d, z):
    root = Path("/tmp/g3da_data") / sid
    for s in ("image", "mask", "animnerf_models", "0_novel"):
        (root / s).mkdir(parents=True, exist_ok=True)
    tr_idx, te_idx = np.where(z["train"])[0], np.where(~z["train"])[0]
    order = np.concatenate([tr_idx, te_idx])  # train frames first, then held-out ones
    pose, tr = smpl_pose24(z)
    mf = model_files(pose[order], tr[order], z["smpl_betas"][0])
    for j, i in enumerate(order):
        os.link(d / f"images/{i:05d}.jpg", root / f"image/{j:06d}.jpg")
        os.link(d / f"masks/{i:05d}.png", root / f"mask/{j:06d}.png")
        np.savez(root / f"animnerf_models/{j:06d}.npz", **mf[j])
    names, npose, ntr = novel_smpl(z)
    for k, m in enumerate(model_files(npose, ntr, z["smpl_betas"][0])):
        np.savez(root / f"0_novel/{k:06d}.npz", **m)
    K = z["K"]
    pickle.dump(dict(camera_f=[K[0, 0], K[1, 1]], camera_c=[K[0, 2], K[1, 2]], camera_k=np.zeros(5),
                     width=int(z["W"]), height=int(z["H"])), open(root / "camera.pkl", "wb"))
    return order, len(tr_idx), names


def main(sid: str, iters: int):
    t0 = time.time()
    d, z, info = load_subject(sid)
    body_misc()
    order, ntr, names = export(sid, d, z)
    T = len(order)
    H, Wd = int(z["H"]), int(z["W"])
    step = 2 if T > 500 else 1  # long Panoptic clips: every 2nd train frame (all images sit on the GPU)
    # the repo's PeopleSnapshot loader only knows two predict sequences; point the first at our novel poses
    subprocess.run(["sed", "-i", "s/predict_seqs = \\['rotating_models',/predict_seqs = ['0_novel',/",
                    f"{REPO}/dataset/people_snapshot.py"], check=True)
    cfg = f"""# @package _global_
dataset_name: bench_{sid}
dataset:
  name: people_snapshot
  root_dir: /tmp/g3da_data
  subject: {sid}
  train_frames: [0, {ntr}, {step}]
  val_frames: [{ntr}, {ntr + 1}, 1]
  test_frames:
    pose: [{ntr}, {T}, 1]
    all: [0, {T}, 1]
  predict_frames: [0, 0, 1]
  img_hw: [{H}, {Wd}]
  resolution: -1
  white_background: true
  data_device: cuda
  eval: false
opt:
  densify_grad_threshold: 0.0001
"""
    (Path(REPO) / f"configs/dataset/bench_{sid}.yaml").write_text(cfg)
    exp = f"/tmp/g3da_exp/{sid}"
    opt = "iter15k"  # budget: 15k iterations (the repo default option)
    ov = [f"dataset=bench_{sid}", f"option=[{opt}]", "pose_correction=none", "wandb_disable=true",
          f"+exp_dir={exp}"]
    if iters:
        ov += [f"opt.iterations={iters}", f"opt.densify_until_iter={int(iters * 0.66)}", "test_interval=100000"]
    else:
        ov += ["test_interval=100000"]
    t1 = time.time()
    r = subprocess.run([sys.executable, "train.py", *ov], cwd=REPO)
    if r.returncode:
        raise SystemExit(f"train.py failed ({r.returncode})")
    train_s = time.time() - t1
    log(f"trained in {train_s:.0f}s")

    # ---- render with the repo's own Scene/render (test split = our held-out frames; predict = novel poses)
    os.chdir(REPO)
    sys.path.insert(0, REPO)
    from hydra import compose, initialize_config_dir
    from omegaconf import OmegaConf

    with initialize_config_dir(config_dir=f"{REPO}/configs", version_base=None):
        conf = compose(config_name="config", overrides=[o for o in ov if not o.startswith("+exp_dir")])
    OmegaConf.set_struct(conf, False)
    conf.exp_dir = exp
    conf.dataset.preload = False
    from gaussian_renderer import render
    from scene import GaussianModel, Scene

    out = W / "results" / "g3da" / sid
    bg = torch.tensor([1.0, 1.0, 1.0], device="cuda")
    n_gauss, fps = 0, 0.0
    for mode in ("test", "predict"):
        conf.mode = mode
        conf.dataset.test_mode = "pose"
        conf.dataset.predict_seq = 0
        with torch.no_grad():
            g = GaussianModel(conf.model.gaussian)
            scene = Scene(conf, g, exp)
            scene.eval()
            scene.load_checkpoint(os.path.join(exp, f"ckpt{conf.opt.iterations}.pth"))
            n_gauss = int(g.get_xyz.shape[0])
            times = []
            for k in range(len(scene.test_dataset)):
                view = scene.test_dataset[k]
                torch.cuda.synchronize()
                ts = time.time()
                pkg = render(view, conf.opt.iterations, scene, conf.pipeline, bg, compute_loss=False,
                             return_opacity=False)
                torch.cuda.synchronize()
                times.append(time.time() - ts)
                img = pkg["render"].clamp(0, 1).permute(1, 2, 0).cpu().numpy()
                if mode == "test":
                    save_rgb(out / f"test/{order[ntr + k]:05d}.png", img)
                else:
                    save_rgb(out / f"novel/{names[k]}.png", img)
            if mode == "test":
                fps = 1.0 / float(np.mean(times[2:])) if len(times) > 3 else 0.0
        del scene, g
        torch.cuda.empty_cache()
    ck = Path(exp) / f"ckpt{conf.opt.iterations}.pth"
    stats = dict(method="g3da", sid=sid, steps=int(conf.opt.iterations), train_s=train_s, total_s=time.time() - t0,
                 n_gauss=n_gauss, sh_degree=None, train_frame_step=step,
                 skinning="LBS with a learned skinning MLP field + pose-conditioned non-rigid hash-grid MLP + "
                          "colour MLP (32-d feature per Gaussian), all evaluated per Gaussian per frame",
                 per_frame_network="yes: non-rigid deform + colour networks for every Gaussian every frame",
                 ckpt_mb=ck.stat().st_size / 1e6, render_fps_a10g=fps, res=[Wd, H])
    write_stats("g3da", sid, stats)
    log("stats", stats)
    return stats


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 0)
