"""SMPL-X skeleton in numpy: rest joints for given betas, forward kinematics, and LBS vertices (for previews).

Convention (matches the body agent's smplx layer): gender neutral, use_pca=False, flat_hand_mean=True,
10 betas. Full pose = 55 joints: 0 global, 1-21 body, 22 jaw, 23/24 eyes, 25-39 left hand, 40-54 right hand.
World frame: y up, metres; the rest body faces +z.
"""
from pathlib import Path

import numpy as np

from . import rot as R

NAMES = ["pelvis", "l_hip", "r_hip", "spine1", "l_knee", "r_knee", "spine2", "l_ankle", "r_ankle", "spine3",
         "l_foot", "r_foot", "neck", "l_collar", "r_collar", "head", "l_shoulder", "r_shoulder", "l_elbow",
         "r_elbow", "l_wrist", "r_wrist", "jaw", "l_eye", "r_eye"]
_F = ["index", "middle", "pinky", "ring", "thumb"]
NAMES += [f"l_{f}{k}" for f in _F for k in (1, 2, 3)] + [f"r_{f}{k}" for f in _F for k in (1, 2, 3)]
J = {n: i for i, n in enumerate(NAMES)}
PARENTS = np.array([-1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 12, 13, 14, 16, 17, 18, 19, 15, 15, 15]
                   + [20, 25, 26, 20, 28, 29, 20, 31, 32, 20, 34, 35, 20, 37, 38]
                   + [21, 40, 41, 21, 43, 44, 21, 46, 47, 21, 49, 50, 21, 52, 53])
LHAND = list(range(25, 40))
RHAND = list(range(40, 55))
# finger chains (3 joints each) for fingertip extrapolation
FINGERS = {s + f: [J[f"{s}{f}{k}"] for k in (1, 2, 3)] for s in ("l_", "r_") for f in _F}

# Mirror map (left <-> right) for joints, used to mirror poses: swap and negate the y,z rotvec components.
MIRROR = np.arange(55)
for i, n in enumerate(NAMES):
    if n.startswith("l_"):
        MIRROR[i] = J["r_" + n[2:]]
    elif n.startswith("r_"):
        MIRROR[i] = J["l_" + n[2:]]


def mirror_rotvec(rv):
    """rv (..., 55, 3) -> mirrored pose (left/right swapped, reflected about the x=0 plane)."""
    out = rv[..., MIRROR, :].copy()
    out[..., 1:] *= -1
    return out


def find_model(hmf):
    hmf = Path(hmf)
    for name in ("SMPLX_NEUTRAL.npz", "SMPLX_NEUTRAL_2020.npz"):
        for p in [hmf / "smplx" / name, hmf / name, *hmf.rglob(name)]:
            if p.exists():
                return p
    raise FileNotFoundError(f"no SMPL-X neutral npz under {hmf}")


class Body:
    def __init__(self, model_path, betas=None, nbetas=10):
        z = np.load(model_path, allow_pickle=True)
        self.v_template = z["v_template"].astype(np.float64)
        sd = z["shapedirs"].astype(np.float64)
        self.shapedirs = sd[:, :, :nbetas]
        self.posedirs = z["posedirs"].astype(np.float64)  # (V,3,486) or (486, V*3)
        if self.posedirs.ndim == 2:
            self.posedirs = self.posedirs.reshape(-1, self.v_template.shape[0], 3).transpose(1, 2, 0)
        self.Jreg = z["J_regressor"]
        if hasattr(self.Jreg, "toarray"):
            self.Jreg = self.Jreg.toarray()
        self.Jreg = np.asarray(self.Jreg, dtype=np.float64)
        self.weights = z["weights"].astype(np.float64)
        self.faces = z["f"].astype(np.int64)
        self.hands_mean = {"l": z["hands_meanl"].astype(np.float64), "r": z["hands_meanr"].astype(np.float64)}
        self.set_betas(np.zeros(nbetas) if betas is None else betas)

    def set_betas(self, betas):
        b = np.zeros(self.shapedirs.shape[2])
        betas = np.asarray(betas, dtype=np.float64).ravel()
        b[:min(len(betas), len(b))] = betas[:len(b)]
        self.betas = b
        self.v_shaped = self.v_template + self.shapedirs @ b
        self.J = self.Jreg @ self.v_shaped  # (55,3)
        self.bone = self.J - self.J[np.maximum(PARENTS, 0)]
        self.bone[0] = self.J[0]
        self.floor = self.v_shaped[:, 1].min()
        self.height = self.v_shaped[:, 1].max() - self.floor
        # fingertips: extrapolate the distal segment (rest pose)
        self.tip_off = {}
        for k, (a, b_, c) in FINGERS.items():
            self.tip_off[k] = (self.J[c] - self.J[b_]) * 0.9

    def fk(self, q, transl=None):
        """q (T,55,4) local quaternions (q[:,0] = global orient) -> world joint quats G (T,55,4), positions P (T,55,3).
        World pelvis = J[0] + transl (smplx convention)."""
        T = q.shape[0]
        G = np.zeros_like(q)
        P = np.zeros((T, 55, 3))
        G[:, 0] = q[:, 0]
        P[:, 0] = self.J[0] + (0 if transl is None else transl)
        for i in range(1, 55):
            p = PARENTS[i]
            G[:, i] = R.qmul(G[:, p], q[:, i])
            P[:, i] = P[:, p] + R.qrot(G[:, p], np.broadcast_to(self.bone[i], (T, 3)))
        return G, P

    def tip(self, G, P, finger):
        """World fingertip position for finger key like 'r_index' (extrapolated distal segment)."""
        c = FINGERS[finger][2]
        return P[:, c] + R.qrot(G[:, c], np.broadcast_to(self.tip_off[finger], (G.shape[0], 3)))

    def verts(self, q, transl, pose_blend=True):
        """LBS vertices (T,V,3) for previews."""
        G, P = self.fk(q, transl)
        Rm = R.to_mat(G)  # (T,55,3,3)
        t = P - np.einsum("tjab,jb->tja", Rm, self.J)
        out = []
        for f in range(q.shape[0]):
            v = self.v_shaped
            if pose_blend:
                lm = R.to_mat(q[f, 1:])  # (54,3,3)
                feat = (lm - np.eye(3)).reshape(-1)
                v = v + self.posedirs @ feat
            A = np.einsum("vj,jab->vab", self.weights, Rm[f])
            tt = self.weights @ t[f]
            out.append(np.einsum("vab,vb->va", A, v) + tt)
        return np.stack(out)


def quats_from_smplx(global_orient, body_pose, lhand=None, rhand=None, jaw=None, leye=None, reye=None):
    """smplx axis-angle params (T,...) -> (T,55,4) local quaternions."""
    T = global_orient.shape[0]
    rv = np.zeros((T, 55, 3))
    rv[:, 0] = global_orient
    rv[:, 1:22] = body_pose.reshape(T, 21, 3)
    for sl, a in ((slice(22, 23), jaw), (slice(23, 24), leye), (slice(24, 25), reye),
                  (slice(25, 40), lhand), (slice(40, 55), rhand)):
        if a is not None:
            rv[:, sl] = a.reshape(T, -1, 3)
    return R.from_rotvec(rv)


def smplx_params(q, transl, betas):
    """(T,55,4) local quats + transl -> dict of smplx-layer inputs (axis-angle, float32)."""
    rv = R.to_rotvec(q).astype(np.float32)
    T = rv.shape[0]
    return {
        "global_orient": rv[:, 0], "body_pose": rv[:, 1:22].reshape(T, 63), "jaw_pose": rv[:, 22],
        "leye_pose": rv[:, 23], "reye_pose": rv[:, 24], "left_hand_pose": rv[:, 25:40].reshape(T, 45),
        "right_hand_pose": rv[:, 40:55].reshape(T, 45), "transl": transl.astype(np.float32),
        "betas": np.asarray(betas, dtype=np.float32)[None].repeat(1, 0),
    }


def body_from_lbs(model_path, lbs_path):
    """The teacher's real fitted body (avatar-body-work /bodies/<id>/body_lbs.npz): its own zero-pose joints, floor and
    height drive FK/IK; the preview mesh uses its 100 SMPL-X shape values."""
    z = np.load(lbs_path)
    Jz = z["joints_zero_pose"].astype(np.float64)
    M = np.einsum("nj,jab->nab", z["skin_weights"].astype(np.float64), z["T_neutral_to_zero"].astype(np.float64))
    x0 = np.einsum("nab,nb->na", M[:, :3, :3], z["mean_neutral"].astype(np.float64)) + M[:, :3, 3]
    floor = float(np.percentile(x0[:, 1], 0.05))
    height = float(np.percentile(x0[:, 1], 99.95) - floor)

    class FixedBody(Body):
        def set_betas(self, betas):
            if getattr(self, "_fixed", False):
                return
            super().set_betas(betas)

    b = FixedBody(model_path, nbetas=100)
    b.set_betas(z["shape_param"])
    b.J = Jz
    b.bone = Jz - Jz[np.maximum(PARENTS, 0)]
    b.bone[0] = Jz[0]
    b.floor, b.height = floor, height
    b.tip_off = {k: (Jz[c] - Jz[b_]) * 0.9 for k, (a, b_, c) in FINGERS.items()}
    b.shape_param = z["shape_param"].astype(np.float64)
    b._fixed = True
    return b
