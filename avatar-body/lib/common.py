"""Shared helpers for the method drivers: unpack a subject, save renders, stats."""
import json
import tarfile
import time
from pathlib import Path

import cv2
import numpy as np

W = Path("/work/bodybench")


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def load_subject(sid: str, dst="/tmp/subj"):
    d = Path(dst) / sid
    if not (d / ".ok").exists():
        d.mkdir(parents=True, exist_ok=True)
        with tarfile.open(W / "subjects" / sid / "frames.tar") as tf:
            tf.extractall(d)
        (d / ".ok").write_text("1")
    z = dict(np.load(W / "subjects" / sid / "fits.npz", allow_pickle=True))
    info = json.loads((W / "subjects" / sid / "info.json").read_text())
    return d, z, info


def smpl_pose24(z, idx=None):
    """(T,24,3) axis-angle SMPL pose (global orient + 23 joints) and (T,3) transl for frames idx."""
    go, bp, tr = z["smpl_global_orient"], z["smpl_body_pose"], z["smpl_transl"]
    if idx is not None:
        go, bp, tr = go[idx], bp[idx], tr[idx]
    return np.concatenate([go[:, None], bp.reshape(-1, 23, 3)], 1).astype(np.float32), tr.astype(np.float32)


def novel_smpl(z, device="cuda"):
    """SMPL versions of the novel SMPL-X poses: same 21 body joints, SMPL hand joints at rest; transl re-fit so
    the SMPL pelvis lands where the SMPL-X pelvis is (the two models' rest joints differ a little)."""
    import sys
    import torch
    sys.path.insert(0, "/opt/enara")
    from lib import body
    names = [str(n) for n in z["novel_names"]]
    n = len(names)
    lx = body.smplx_layer(device, n)
    ls = body.smpl_layer(device, n)
    f = lambda a: torch.tensor(np.asarray(a), dtype=torch.float32, device=device)
    with torch.no_grad():
        P = {k: f(z[f"novel_{k}"]) for k in ("go", "body", "lh", "rh", "jaw", "transl")}
        P["betas"] = f(z["smplx_betas"][:1])
        P["expr"] = torch.zeros(n, 10, device=device)
        jx = body.smplx_forward(lx, P).joints[:, 0]
        bp = torch.cat([P["body"], torch.zeros(n, 6, device=device)], 1)
        js = ls(betas=f(z["smpl_betas"][:1]).expand(n, -1), global_orient=P["go"], body_pose=bp).joints[:, 0]
    tr = (jx - js).cpu().numpy()
    pose = np.concatenate([z["novel_go"][:, None], bp.cpu().numpy().reshape(n, 23, 3)], 1).astype(np.float32)
    return names, pose, tr.astype(np.float32)


def save_rgb(path: Path, rgb01: np.ndarray):
    path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(path), cv2.cvtColor((np.clip(rgb01, 0, 1) * 255).astype(np.uint8), cv2.COLOR_RGB2BGR))


def write_stats(method: str, sid: str, stats: dict):
    d = W / "results" / method / sid
    d.mkdir(parents=True, exist_ok=True)
    (d / "stats.json").write_text(json.dumps(stats, indent=1, default=float))
