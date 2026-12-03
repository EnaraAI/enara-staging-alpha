"""The teacher body's own skeleton inside the motion engine.

motion.compose builds its SMPL-X skeleton from 10 betas (height-fitted in the demo). The ExAvatar body has its own
identity (100 shape values + per-joint offsets), so its joints differ by a few cm and the pen would leave the ink.
`body_skeleton_class` returns a drop-in `motion.body.Body` whose rest joints, floor and height come from
body_lbs.npz (BODY_V1.md: joints_zero_pose, Gaussians taken to the zero pose with T_neutral_to_zero). compose then
runs its IK, reach and ground contact on the skeleton that is actually rendered.
"""
import numpy as np


def zero_pose_points(b):
    """Gaussian centres of body_lbs.npz in the SMPL-X zero pose (N,3)."""
    M = np.einsum("nj,jab->nab", b["skin_weights"].astype(np.float64), b["T_neutral_to_zero"].astype(np.float64))
    x = b["mean_neutral"].astype(np.float64)
    return np.einsum("nab,nb->na", M[:, :3, :3], x) + M[:, :3, 3]


def body_skeleton_class(Base, b):
    from motion.body import FINGERS, PARENTS

    J = b["joints_zero_pose"].astype(np.float64)
    x0 = zero_pose_points(b)
    floor = float(np.percentile(x0[:, 1], 0.05))
    height = float(np.percentile(x0[:, 1], 99.95) - floor)

    class BodySkeleton(Base):
        def set_betas(self, betas):
            super().set_betas(np.zeros(10))  # v_shaped is only used by previews
            self.betas = np.zeros(10)
            self.J = J.copy()
            self.bone = self.J - self.J[np.maximum(PARENTS, 0)]
            self.bone[0] = self.J[0]
            self.floor = floor
            self.height = height
            self.tip_off = {k: (self.J[c] - self.J[b_]) * 0.9 for k, (a, b_, c) in FINGERS.items()}

    return BodySkeleton, {"floor": floor, "height": height}
