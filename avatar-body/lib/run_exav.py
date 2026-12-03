"""ExAvatar on one subject: our SMPL-X fits + DWPose keypoints + mattes in its 'Custom' format (its own heavy
fitting pipeline is replaced by ours), train with its train.py, render held-out frames + novel poses, stats."""
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, "/opt/enara")
from lib.common import W, load_subject, log, write_stats  # noqa: E402

REPO = Path("/opt/ExAvatar/avatar")
HMF = Path("/lhm/lhm/pretrained_models/human_model_files")
RINGNET = "https://raw.githubusercontent.com/soubhiksanyal/RingNet/master/flame_model"
CACHE = Path("/work/cache/exavatar")


def model_files():
    dst = REPO / "common/utils/human_model_files"
    (dst / "smplx").mkdir(parents=True, exist_ok=True)
    (dst / "flame/2019").mkdir(parents=True, exist_ok=True)
    for g in ("NEUTRAL", "MALE", "FEMALE"):
        for sub, name in (("smplx", f"SMPLX_{g}.npz"), ("flame", f"FLAME_{g}.pkl")):
            if not (dst / sub / name).exists():
                os.symlink(HMF / sub / name, dst / sub / name)
    for sub, name in (("smplx", "MANO_SMPLX_vertex_ids.pkl"), ("smplx", "SMPL-X__FLAME_vertex_ids.npy"),
                      ("flame", "FLAME_texture.npz")):
        cands = list(HMF.rglob(name)) + list(CACHE.rglob(name))
        if not cands:
            raise SystemExit(f"missing body-model file {name}")
        if not (dst / sub / name).exists():
            os.symlink(cands[0], dst / sub / name)
    if not (dst / "flame/2019/generic_model.pkl").exists():
        os.symlink(HMF / "flame/2019/generic_model.pkl", dst / "flame/2019/generic_model.pkl")
    for name in ("flame_dynamic_embedding.npy", "flame_static_embedding.pkl"):  # in LHM's bundle
        if not (dst / "flame" / name).exists():
            src = HMF / "flame" / name
            if src.exists():
                os.symlink(src, dst / "flame" / name)
            else:
                CACHE.mkdir(parents=True, exist_ok=True)
                if not (CACHE / name).exists():
                    urllib.request.urlretrieve(f"{RINGNET}/{name}", CACHE / name)
                shutil.copy(CACHE / name, dst / "flame" / name)


def smplx_json(z, prefix, i, hm_l=None, hm_r=None):  # hm_*: unused (raw hand rotations)
    g = lambda k: np.asarray(z[f"{prefix}{k}"][i], np.float64)
    return {"root_pose": g("go").tolist(), "body_pose": g("body").reshape(21, 3).tolist(),
            "jaw_pose": g("jaw").tolist(), "leye_pose": [0.0] * 3, "reye_pose": [0.0] * 3,
            # ExAvatar skins its Gaussians with the raw hand rotations (no SMPL-X hand mean), like our
            # flat_hand_mean=True fits, so the hand poses go in unchanged
            "lhand_pose": g("lh").reshape(15, 3).tolist(), "rhand_pose": g("rh").reshape(15, 3).tolist(),
            "expr": [0.0] * 50, "trans": g("transl").tolist()}


def export(sid, d, z, target_iters):
    root = REPO / "data/Custom/data" / sid
    for s in ("frames", "masks", "keypoints_whole_body", "cam_params", "smplx_optimized/smplx_params_smoothed",
              "novel/smplx_optimized/smplx_params_smoothed", "novel/cam_params", "novel/frames"):
        (root / s).mkdir(parents=True, exist_ok=True)
    npz = np.load(HMF / "smplx/SMPLX_NEUTRAL.npz", allow_pickle=True)
    hm_l, hm_r = np.asarray(npz["hands_meanl"]).reshape(-1), np.asarray(npz["hands_meanr"]).reshape(-1)
    K = z["K"]
    cam = {"R": np.eye(3).tolist(), "t": [0.0, 0.0, 0.0], "focal": [float(K[0, 0]), float(K[1, 1])],
           "princpt": [float(K[0, 2]), float(K[1, 2])]}
    T = len(z["train"])
    for i in range(T):
        im = cv2.imread(str(d / f"images/{i:05d}.jpg"))
        m = cv2.imread(str(d / f"masks/{i:05d}.png"), cv2.IMREAD_GRAYSCALE)
        a = (m.astype(np.float32) / 255)[..., None]
        cv2.imwrite(str(root / f"frames/{i}.png"), (im * a + 255 * (1 - a)).astype(np.uint8))  # white backdrop
        cv2.imwrite(str(root / f"masks/{i}.png"), m)
        json.dump(z["kp2d"][i].tolist(), open(root / f"keypoints_whole_body/{i}.json", "w"))
        json.dump(cam, open(root / f"cam_params/{i}.json", "w"))
        json.dump(smplx_json(z, "smplx_", i, hm_l, hm_r), open(root / f"smplx_optimized/smplx_params_smoothed/{i}.json", "w"))
    names = [str(n) for n in z["novel_names"]]
    for k in range(len(names)):
        json.dump(smplx_json(z, "novel_", k, hm_l, hm_r), open(root / f"novel/smplx_optimized/smplx_params_smoothed/{k}.json", "w"))
        json.dump(cam, open(root / f"novel/cam_params/{k}.json", "w"))
    so = root / "smplx_optimized"
    json.dump(np.concatenate([z["smplx_betas"][0], np.zeros(90)]).tolist(), open(so / "shape_param.json", "w"))
    json.dump(np.zeros((10475, 3)).tolist(), open(so / "face_offset.json", "w"))
    json.dump(np.zeros((55, 3)).tolist(), open(so / "joint_offset.json", "w"))
    json.dump(np.zeros((55, 3)).tolist(), open(so / "locator_offset.json", "w"))
    cv2.imwrite(str(so / "face_texture.png"), np.full((256, 256, 3), 128, np.uint8))
    cv2.imwrite(str(so / "face_texture_mask.png"), np.zeros((256, 256, 3), np.uint8))
    tr = np.where(z["train"])[0]
    te = np.where(~z["train"])[0]
    # ExAvatar trains 5 epochs over 15 x the train list: size the list to ~target_iters iterations
    step = max(1, int(round(len(tr) * 75 / target_iters)))
    trs = tr[::step]
    (root / "frame_list_train.txt").write_text("".join(f"{i}\n" for i in trs))
    (root / "frame_list_test.txt").write_text("".join(f"{i}\n" for i in te))
    (root / "frame_list_all.txt").write_text("".join(f"{i}\n" for i in range(T)))
    # static white backdrop for its scene Gaussians: a plane behind the person filling the view
    zt = float(np.median(z["smplx_transl"][:, 2])) * 1.6
    H, Wd = int(z["H"]), int(z["W"])
    us, vs = np.meshgrid(np.linspace(-0.2 * Wd, 1.2 * Wd, 120), np.linspace(-0.2 * H, 1.2 * H, 120))
    X = (us - K[0, 2]) / K[0, 0] * zt
    Y = (vs - K[1, 2]) / K[1, 1] * zt
    pts = np.stack([X.ravel(), Y.ravel(), np.full(X.size, zt), *[np.full(X.size, 255.0)] * 3], 1)
    np.savetxt(root / "bkg_point_cloud.txt", pts, fmt="%.5f")
    return trs, te, names


def patch_repo():
    """ExAvatar's projection assumes the principal point at the image centre; our Panoptic crops are off-centre
    (the person is cropped out of a 1920x1080 frame), so put the principal point into its projection matrix."""
    tp = REPO / "common/utils/transforms.py"
    ts = tp.read_text()
    old_pm = """    top = tanHalfFovY * z_near
    bottom = -top
    right = tanHalfFovX * z_near
    left = -right"""
    new_pm = """    top = float(princpt[1]) / float(focal[1]) * z_near
    bottom = (float(princpt[1]) - img_shape[0]) / float(focal[1]) * z_near
    right = float(princpt[0]) / float(focal[0]) * z_near
    left = (float(princpt[0]) - img_shape[1]) / float(focal[0]) * z_near"""
    if old_pm in ts:
        tp.write_text(ts.replace(old_pm, new_pm))


RENDER = r'''
import sys, json, os.path as osp, numpy as np, torch, cv2, time
from config import cfg
from base import Tester
from utils.smpl_x import smpl_x
sid, epoch, out, H, W = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
cfg.set_args(sid)
tester = Tester(epoch)
root = osp.join('..', 'data', 'Custom', 'data', sid)
ld = lambda n: torch.FloatTensor(json.load(open(osp.join(root, 'smplx_optimized', n))))
smpl_x.set_id_info(ld('shape_param.json'), ld('face_offset.json'), ld('joint_offset.json'), ld('locator_offset.json'))
tester.smplx_params = None
tester._make_model()
hg = tester.model.module.human_gaussian
jobs = json.load(open(out + '/jobs.json'))
times = []; n = 0
for j in jobs:
    cam = {k: torch.FloatTensor(v).cuda() for k, v in json.load(open(j['cam'])).items()}
    sp = {k: torch.FloatTensor(v).cuda().view(-1) for k, v in json.load(open(j['smplx'])).items()}
    with torch.no_grad():
        torch.cuda.synchronize(); t = time.time()
        a, ar, off, mesh = hg(sp, cam)
        for name, asset in (('full', ar), ('lbs', a)):
            r = tester.model.module.gaussian_renderer(asset, (H, W), cam)
            img = r['img'].clamp(0, 1).cpu().numpy().transpose(1, 2, 0)[:, :, ::-1]
            cv2.imwrite(j['out_' + name], (img * 255).astype(np.uint8))
        torch.cuda.synchronize(); times.append(time.time() - t)
    n = int(a['mean_3d'].shape[0])
if sid.startswith('t'):  # teacher bodies: export a self-contained LBS Gaussian body for the assembly step
    from pytorch3d.ops import knn_points
    with torch.no_grad():
        mnp, mnp_lr, jnp, T_np = hg.get_neutral_pose_human(jaw_zero_pose=True, use_id_info=True)
        j0 = hg.get_zero_pose_human()
        tri = hg.extract_tri_feature()
        geo = hg.geo_net(tri)
        mean = mnp + hg.mean_offset_net(geo)
        scale = torch.exp(hg.scale_net(geo)).repeat(1, 3)
        rgb = (torch.tanh(hg.rgb_net(tri)) + 1) / 2
        nn = knn_points(mean[None], mnp_lr[None], K=1).idx[0, :, 0]
        nn = hg.lr_idx_to_hr_idx(nn)
        m = (hg.is_rhand + hg.is_lhand + hg.is_face) > 0
        nn[m] = torch.arange(smpl_x.vertex_num_upsampled).cuda()[m]
        W_ = hg.skinning_weight[nn]
        np.savez_compressed(out + '/body_lbs.npz', mean_neutral=mean.cpu().numpy(), scale=scale.cpu().numpy(),
            rgb=rgb.cpu().numpy(), opacity=np.ones((mean.shape[0], 1), np.float32),
            skin_weights=W_.cpu().numpy(), T_neutral_to_zero=T_np.cpu().numpy(), joints_zero_pose=j0.cpu().numpy(),
            parents=hg.smplx_layer.parents.cpu().numpy(), shape_param=hg.shape_param.cpu().numpy(),
            joint_offset=hg.joint_offset.cpu().numpy(), is_face=hg.is_face.cpu().numpy(),
            is_lhand=hg.is_lhand.cpu().numpy(), is_rhand=hg.is_rhand.cpu().numpy(),
            faces_upsampled=smpl_x.face_upsampled)
json.dump({'n_gauss': n, 'sec_per_frame_2renders': float(np.mean(times[2:])) if len(times) > 3 else 0}, open(out + '/render_stats.json', 'w'))
'''


def main(sid: str, target_iters: int):
    t0 = time.time()
    d, z, info = load_subject(sid)
    model_files()
    trs, te, names = export(sid, d, z, target_iters or 6000)  # budget: ~6k iterations (0.5 s each on A10G)
    log(f"export: {len(trs)} train frames in the list, {len(te)} test ({time.time() - t0:.0f}s)")
    patch_repo()
    cfgp = REPO / "main/config.py"
    s = cfgp.read_text()
    s = s.replace("dataset = 'NeuMan'", "dataset = 'Custom'")
    s = s.replace("smplx_gender = 'male'", "smplx_gender = 'neutral'")  # our fits use the neutral SMPL-X
    if target_iters and target_iters < 2000:  # dry run: one short epoch
        s = s.replace("end_epoch = 5", "end_epoch = 1")
    cfgp.write_text(s)
    epochs = 1 if (target_iters and target_iters < 2000) else 5
    t1 = time.time()
    r = subprocess.run([sys.executable, "train.py", "--subject_id", sid], cwd=REPO / "main",
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    lines = r.stdout.splitlines()
    print("\n".join([l for l in lines if "Epoch" in l][:: max(1, len(lines) // 60)][-60:]))
    if r.returncode:
        print("\n".join(lines[-80:]))
        raise SystemExit(f"ExAvatar train.py failed ({r.returncode})")
    train_s = time.time() - t1
    log(f"trained in {train_s:.0f}s")
    out = W / "results" / "exav" / sid
    outl = W / "results" / "exav_lbs" / sid
    for p in (out / "test", out / "novel", outl / "test", outl / "novel"):
        p.mkdir(parents=True, exist_ok=True)
    root = REPO / "data/Custom/data" / sid
    jobs = []
    for i in te:
        jobs.append(dict(cam=str(root / f"cam_params/{i}.json"),
                         smplx=str(root / f"smplx_optimized/smplx_params_smoothed/{i}.json"),
                         out_full=str(out / f"test/{i:05d}.png"), out_lbs=str(outl / f"test/{i:05d}.png")))
    for k, n in enumerate(names):
        jobs.append(dict(cam=str(root / f"novel/cam_params/{k}.json"),
                         smplx=str(root / f"novel/smplx_optimized/smplx_params_smoothed/{k}.json"),
                         out_full=str(out / f"novel/{n}.png"), out_lbs=str(outl / f"novel/{n}.png")))
    tmp = Path(f"/tmp/exav_render_{sid}")
    tmp.mkdir(exist_ok=True)
    (tmp / "jobs.json").write_text(json.dumps(jobs))
    (REPO / "main/enara_render.py").write_text(RENDER)
    r = subprocess.run([sys.executable, "enara_render.py", sid, str(epochs - 1), str(tmp), str(int(z["H"])),
                        str(int(z["W"]))], cwd=REPO / "main", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if r.returncode:
        print(r.stdout[-6000:])
        raise SystemExit("ExAvatar render failed")
    rs = json.loads((tmp / "render_stats.json").read_text())
    if sid.startswith("t"):  # keep the trained teacher body for the assembly step (volume avatar-body-work)
        bd = Path("/bodies") / sid
        bd.mkdir(parents=True, exist_ok=True)
        shutil.copy(tmp / "body_lbs.npz", bd / "body_lbs.npz")
        shutil.copy(REPO / f"output/model_dump/{sid}/snapshot_{epochs - 1}.pth", bd / "exavatar_snapshot.pth")
        shutil.copytree(REPO / "data/Custom/data" / sid / "smplx_optimized", bd / "smplx_optimized",
                        ignore=shutil.ignore_patterns("smplx_params_smoothed"), dirs_exist_ok=True)
        shutil.copy(REPO / "main/config.py", bd / "exavatar_config.py")
        (bd / "README.txt").write_text("ExAvatar body (see avatar-body/BODY_V1.md). body_lbs.npz = baked Gaussians + "
                                       "SMPL-X skinning; exavatar_snapshot.pth = full model incl. pose-dependent nets.\n")
        log(f"saved body to {bd}: " + ", ".join(f"{p.name} {p.stat().st_size / 1e6:.1f} MB" for p in bd.iterdir() if p.is_file()))
    ck = REPO / f"output/model_dump/{sid}/snapshot_{epochs - 1}.pth"
    stats = dict(method="exav", sid=sid, epochs=epochs, train_list=len(trs), iters=epochs * 15 * len(trs),
                 train_s=train_s, total_s=time.time() - t0, n_gauss=rs["n_gauss"],
                 skinning="SMPL-X LBS of Gaussians on a 2x-subdivided SMPL-X mesh (+ learned joint offsets); "
                          "full model adds pose-conditioned offset + colour MLPs (triplane features)",
                 per_frame_network="full: yes (pose-conditioned geometry + colour MLPs per Gaussian); "
                                   "'lbs' variant (exav_lbs): pose-independent part only, can be baked",
                 ckpt_mb=ck.stat().st_size / 1e6 if ck.exists() else None,
                 render_fps_a10g=(2.0 / rs["sec_per_frame_2renders"]) if rs["sec_per_frame_2renders"] else None,
                 res=[int(z["W"]), int(z["H"])])
    write_stats("exav", sid, stats)
    write_stats("exav_lbs", sid, dict(stats, method="exav_lbs"))
    log("stats", stats)
    return stats


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 0)
