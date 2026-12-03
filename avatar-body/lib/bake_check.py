"""Drive a saved teacher body (body_lbs.npz) with plain SMPL-X skinning exactly as BODY_V1.md describes, no
ExAvatar networks, and render held-out frames + novel poses with ExAvatar's own Gaussian rasterizer settings.
Proves the baked browser format: results go to results/exav_baked/<sid>/."""
import sys
import time
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, "/opt/enara")
from lib.common import W, log, save_rgb, write_stats  # noqa: E402


def rodrigues(aa):
    from pytorch3d.transforms import axis_angle_to_matrix
    return axis_angle_to_matrix(aa)


def rigid_transform(rot, joints, parents):
    """SMPL batch_rigid_transform for one pose: rot (J,3,3), joints (J,3) rest joints -> (J,4,4) relative."""
    J = joints.shape[0]
    rel = joints.clone()
    rel[1:] = joints[1:] - joints[parents[1:]]
    T = torch.zeros(J, 4, 4, device=rot.device)
    T[:, :3, :3] = rot
    T[:, :3, 3] = rel
    T[:, 3, 3] = 1
    chain = [T[0]]
    for j in range(1, J):
        chain.append(chain[parents[j]] @ T[j])
    G = torch.stack(chain)
    jh = torch.cat([joints, torch.zeros(J, 1, device=rot.device)], 1)
    G = G.clone()
    G[:, :3, 3] = G[:, :3, 3] - (G @ jh[:, :, None])[:, :3, 0]
    return G


def drive(b, p, device="cuda"):
    """b: body_lbs.npz tensors; p: dict of SMPL-X params (root, body 21x3, jaw, leye, reye, lhand 15x3, rhand 15x3, trans)."""
    aa = torch.cat([p["root_pose"].view(1, 3), p["body_pose"].view(21, 3), p["jaw_pose"].view(1, 3),
                    p["leye_pose"].view(1, 3), p["reye_pose"].view(1, 3), p["lhand_pose"].view(15, 3),
                    p["rhand_pose"].view(15, 3)])
    A2 = rigid_transform(rodrigues(aa), b["joints_zero_pose"], b["parents"])
    A = A2 @ b["T_neutral_to_zero"]
    M = torch.einsum("nj,jab->nab", b["skin_weights"], A)
    x = (M[:, :3, :3] @ b["mean_neutral"][:, :, None])[:, :, 0] + M[:, :3, 3] + p["trans"].view(1, 3)
    return x


def main(sid: str):
    t0 = time.time()
    device = "cuda"
    bz = np.load(f"/bodies/{sid}/body_lbs.npz")
    b = {k: torch.tensor(bz[k]).float().to(device) for k in ("mean_neutral", "scale", "rgb", "opacity",
                                                             "skin_weights", "T_neutral_to_zero", "joints_zero_pose")}
    b["parents"] = [int(v) for v in bz["parents"]]
    b["parents"][0] = -1
    # ExAvatar's rasterizer wrapper (the same projection as training, incl. our principal-point patch)
    from lib.run_exav import model_files, patch_repo, smplx_json
    model_files()
    patch_repo()
    sys.path[:0] = ["/opt/ExAvatar/avatar/main", "/opt/ExAvatar/avatar/common"]
    import os
    os.chdir("/opt/ExAvatar/avatar/main")
    from nets.module import GaussianRenderer
    from pytorch3d.transforms import matrix_to_quaternion
    rend = GaussianRenderer().to(device)
    z = np.load(W / "subjects" / sid / "fits.npz", allow_pickle=True)
    H, Wd = int(z["H"]), int(z["W"])
    K = z["K"]
    cam = {"R": torch.eye(3, device=device), "t": torch.zeros(3, device=device),
           "focal": torch.tensor([K[0, 0], K[1, 1]], device=device).float(),
           "princpt": torch.tensor([K[0, 2], K[1, 2]], device=device).float()}
    out = W / "results" / "exav_baked" / sid
    jobs = [(f"test/{i:05d}.png", smplx_json(z, "smplx_", i, None, None)) for i in np.where(~z["train"])[0]]
    jobs += [(f"novel/{n}.png", smplx_json(z, "novel_", k, None, None)) for k, n in enumerate(str(v) for v in z["novel_names"])]
    N = b["mean_neutral"].shape[0]
    rot = matrix_to_quaternion(torch.eye(3, device=device)[None].repeat(N, 1, 1))
    times = []
    for name, sp in jobs:
        p = {k: torch.tensor(v).float().to(device) for k, v in sp.items()}
        torch.cuda.synchronize()
        ts = time.time()
        with torch.no_grad():
            x = drive(b, p)
            r = rend({"mean_3d": x, "opacity": b["opacity"], "scale": b["scale"], "rotation": rot, "rgb": b["rgb"]},
                     (H, Wd), cam)
        torch.cuda.synchronize()
        times.append(time.time() - ts)
        save_rgb(out / name, r["img"].clamp(0, 1).permute(1, 2, 0).cpu().numpy())
    stats = dict(method="exav_baked", sid=sid, n_gauss=N, train_s=0, total_s=time.time() - t0,
                 skinning="baked: plain SMPL-X LBS from body_lbs.npz (BODY_V1.md), isotropic Gaussians, fixed RGB",
                 render_fps_a10g=1.0 / float(np.mean(times[2:])), npz_mb=Path(f"/bodies/{sid}/body_lbs.npz").stat().st_size / 1e6)
    write_stats("exav_baked", sid, stats)
    log("stats", stats)
    return stats


if __name__ == "__main__":
    main(sys.argv[1])
