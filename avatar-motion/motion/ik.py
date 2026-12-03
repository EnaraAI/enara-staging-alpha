"""Arm IK and look-at on the SMPL-X skeleton (vectorised over frames).

Arm: analytic two-bone solve with the elbow as a pure hinge (flexion about the elbow's local y axis, as on SMPL),
an elbow pole for the bend plane, the hand orientation given in world space, and part of the forearm twist moved
from the wrist into the elbow (so the wrist does not candy-wrap). Look: yaw/pitch of a target in the chest frame,
split over neck and head, clamped to keep the head upright.
"""
import numpy as np

from . import rot as R
from .body import J

SIDE = {"r": dict(collar=J["r_collar"], sh=J["r_shoulder"], el=J["r_elbow"], wr=J["r_wrist"], hinge=(0, 1.0, 0)),
        "l": dict(collar=J["l_collar"], sh=J["l_shoulder"], el=J["l_elbow"], wr=J["l_wrist"], hinge=(0, -1.0, 0)),
        # legs: hip -> knee (hinge about x, flexion bends the shin backwards) -> ankle
        "rl": dict(collar=J["pelvis"], sh=J["r_hip"], el=J["r_knee"], wr=J["r_ankle"], hinge=(1.0, 0, 0)),
        "ll": dict(collar=J["pelvis"], sh=J["l_hip"], el=J["l_knee"], wr=J["l_ankle"], hinge=(1.0, 0, 0))}


def _unit(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True).clip(1e-9)


def hinge_angle(u, v, h, d):
    """Angle th about unit axis h so that |u + R_h(th) v| = d (u, v: rest bone vectors). Vectorised over d."""
    vpar = h * (v @ h)
    vperp = v - vpar
    A, B, C = u @ vperp, u @ np.cross(h, v), u @ vpar
    K = (d ** 2 - u @ u - v @ v) / 2
    r = np.hypot(A, B)
    phi = np.arctan2(B, A)
    c = np.clip((K - C) / max(r, 1e-9), -1, 1)
    th1 = phi + np.arccos(c)
    th2 = phi - np.arccos(c)
    th1 = (th1 + np.pi) % (2 * np.pi) - np.pi
    th2 = (th2 + np.pi) % (2 * np.pi) - np.pi
    # flexion is positive; pick the solution in [0, pi)
    return np.where((th1 >= -1e-6) & ((th1 <= th2) | (th2 < -1e-6)), th1, th2).clip(0, np.pi * 0.95)


def solve_arm(body, q, transl, side, wrist_target, pole, hand_world=None, twist_share=0.6,
              max_wrist=np.radians(80)):
    """q (T,55,4) local quats (a modified copy is returned), transl (T,3). wrist_target (T,3) world; pole (T,3)
    world direction for the elbow; hand_world (T,4) desired world rotation of the wrist joint (None: keep the
    forearm-aligned hand). Returns (q_new, reach) where reach = |target - shoulder| / arm length."""
    s = SIDE[side]
    q = q.copy()
    G, P = body.fk(q, transl)
    return _solve(body, q, G, P, s, wrist_target, pole, hand_world, twist_share, max_wrist)


def _solve(body, q, G, P, s, wrist_target, pole, hand_world, twist_share, max_wrist):
    T = q.shape[0]
    u = body.bone[s["el"]]
    v = body.bone[s["wr"]]
    a, b = np.linalg.norm(u), np.linalg.norm(v)
    S = P[:, s["sh"]]
    toT = wrist_target - S
    dist = np.linalg.norm(toT, axis=-1)
    reach = dist / (a + b)
    d = np.clip(dist, abs(a - b) + 1e-4, (a + b) * 0.995)
    h = np.array(s["hinge"], dtype=np.float64)
    th = hinge_angle(u, v, h, d)
    qe = R.axis_angle(np.broadcast_to(h, (T, 3)), th)
    # shoulder->wrist and the elbow bend direction in the shoulder's local frame
    vl = u + R.qrot(qe, np.broadcast_to(v, (T, 3)))
    bl = u - _unit(vl) * (_unit(vl) * u).sum(-1, keepdims=True)
    dirw = _unit(toT)
    cosA = np.clip((a * a + d * d - b * b) / (2 * a * d), -1, 1)
    sinA = np.sqrt(1 - cosA ** 2)
    bend = pole - dirw * (pole * dirw).sum(-1, keepdims=True)
    bend = _unit(np.where(np.linalg.norm(bend, axis=-1, keepdims=True) < 1e-6, np.array([0, -1.0, 0]), bend))
    Ew = S + dirw * (a * cosA)[:, None] + bend * (a * sinA)[:, None]
    bw = (Ew - S) - dirw * ((Ew - S) * dirw).sum(-1, keepdims=True)
    Gs = R.frame_from(vl, bl, dirw, bw)
    Gc = G[:, s["collar"]]
    q[:, s["sh"]] = R.qmul(R.qinv(Gc), Gs)
    Ge = R.qmul(Gs, qe)
    if hand_world is not None:
        qw = R.qmul(R.qinv(Ge), hand_world)
        qw = R.align(qw, np.broadcast_to(R.IDENT, qw.shape))
        # move part of the twist about the forearm axis into the elbow
        ax = v / b
        proj = (qw[:, 1:] * ax).sum(-1, keepdims=True) * ax
        tw = R.qnorm(np.concatenate([qw[:, :1], proj], -1))
        twf = R.scale(tw, twist_share)
        qe = R.qmul(qe, twf)
        qw = R.qmul(R.qinv(twf), qw)
        q[:, s["wr"]] = R.clamp_angle(qw, max_wrist)
    q[:, s["el"]] = qe
    return q, reach


def look_angles(Gchest, head_pos, target):
    """Yaw/pitch (radians) of target seen from head_pos in the chest frame (y up, +z forward)."""
    d = R.qrot(R.qinv(Gchest), target - head_pos)
    yaw = np.arctan2(d[:, 0], d[:, 2])
    pitch = np.arctan2(d[:, 1], np.hypot(d[:, 0], d[:, 2]))
    return yaw, pitch


def yaw_pitch_q(yaw, pitch):
    """Local rotation: turn by yaw about y, then look up by pitch (SMPL-X: +x rotation looks down)."""
    return R.qmul(R.ry(yaw), R.rx(-pitch))
