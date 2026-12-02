"""Small vectorised rotation helpers (quaternions w,x,y,z; rotation vectors; matrices). numpy only."""
import numpy as np


def qnorm(q):
    return q / np.linalg.norm(q, axis=-1, keepdims=True).clip(1e-12)


def qmul(a, b):
    aw, ax, ay, az = np.moveaxis(a, -1, 0)
    bw, bx, by, bz = np.moveaxis(b, -1, 0)
    return np.stack([aw * bw - ax * bx - ay * by - az * bz,
                     aw * bx + ax * bw + ay * bz - az * by,
                     aw * by - ax * bz + ay * bw + az * bx,
                     aw * bz + ax * by - ay * bx + az * bw], -1)


def qinv(q):
    return q * np.array([1, -1, -1, -1], dtype=q.dtype)


def qrot(q, v):
    """Rotate vectors v (...,3) by q (...,4)."""
    qv = np.concatenate([np.zeros(v.shape[:-1] + (1,), v.dtype), v], -1)
    return qmul(qmul(q, qv), qinv(q))[..., 1:]


def from_rotvec(r):
    r = np.asarray(r, dtype=np.float64)
    th = np.linalg.norm(r, axis=-1, keepdims=True)
    half = th / 2
    k = np.where(th > 1e-8, np.sin(half) / np.where(th > 1e-8, th, 1), 0.5 - th ** 2 / 48)
    return np.concatenate([np.cos(half), r * k], -1)


def to_rotvec(q):
    q = qnorm(q)
    q = np.where(q[..., :1] < 0, -q, q)
    s = np.linalg.norm(q[..., 1:], axis=-1, keepdims=True)
    th = 2 * np.arctan2(s, q[..., :1])
    k = np.where(s > 1e-8, th / np.where(s > 1e-8, s, 1), 2.0)
    return q[..., 1:] * k


def to_mat(q):
    w, x, y, z = np.moveaxis(qnorm(q), -1, 0)
    return np.stack([np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], -1),
                     np.stack([2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], -1),
                     np.stack([2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], -1)], -2)


def from_mat(m):
    m = np.asarray(m, dtype=np.float64)
    tr = m[..., 0, 0] + m[..., 1, 1] + m[..., 2, 2]
    cands = np.stack([
        np.stack([1 + tr, m[..., 2, 1] - m[..., 1, 2], m[..., 0, 2] - m[..., 2, 0], m[..., 1, 0] - m[..., 0, 1]], -1),
        np.stack([m[..., 2, 1] - m[..., 1, 2], 1 + m[..., 0, 0] - m[..., 1, 1] - m[..., 2, 2],
                  m[..., 0, 1] + m[..., 1, 0], m[..., 0, 2] + m[..., 2, 0]], -1),
        np.stack([m[..., 0, 2] - m[..., 2, 0], m[..., 0, 1] + m[..., 1, 0],
                  1 - m[..., 0, 0] + m[..., 1, 1] - m[..., 2, 2], m[..., 1, 2] + m[..., 2, 1]], -1),
        np.stack([m[..., 1, 0] - m[..., 0, 1], m[..., 0, 2] + m[..., 2, 0], m[..., 1, 2] + m[..., 2, 1],
                  1 - m[..., 0, 0] - m[..., 1, 1] + m[..., 2, 2]], -1)], -2)
    i = np.argmax(np.stack([1 + tr, 1 + m[..., 0, 0] - m[..., 1, 1] - m[..., 2, 2],
                            1 - m[..., 0, 0] + m[..., 1, 1] - m[..., 2, 2],
                            1 - m[..., 0, 0] - m[..., 1, 1] + m[..., 2, 2]], -1), -1)
    q = np.take_along_axis(cands, i[..., None, None].repeat(4, -1), -2)[..., 0, :]
    return qnorm(q)


def axis_angle(axis, ang):
    axis = np.asarray(axis, dtype=np.float64)
    axis = axis / np.linalg.norm(axis, axis=-1, keepdims=True).clip(1e-12)
    ang = np.asarray(ang, dtype=np.float64)[..., None]
    return np.concatenate([np.cos(ang / 2), axis * np.sin(ang / 2)], -1)


def ry(a):
    return axis_angle([0, 1, 0], a)


def rx(a):
    return axis_angle([1, 0, 0], a)


def rz(a):
    return axis_angle([0, 0, 1], a)


def between(u, v):
    """Minimal rotation taking direction u to direction v (...,3)."""
    u = u / np.linalg.norm(u, axis=-1, keepdims=True).clip(1e-12)
    v = v / np.linalg.norm(v, axis=-1, keepdims=True).clip(1e-12)
    d = (u * v).sum(-1, keepdims=True)
    c = np.cross(u, v)
    q = np.concatenate([1 + d, c], -1)
    # opposite vectors: rotate pi about any axis orthogonal to u
    bad = (1 + d[..., 0]) < 1e-8
    if np.any(bad):
        alt = np.cross(u, np.array([1.0, 0, 0]))
        alt2 = np.cross(u, np.array([0, 1.0, 0]))
        alt = np.where(np.linalg.norm(alt, axis=-1, keepdims=True) < 1e-6, alt2, alt)
        q = np.where(bad[..., None], np.concatenate([np.zeros_like(d), alt], -1), q)
    return qnorm(q)


def frame_from(a_local, b_local, a_world, b_world):
    """Rotation R with R a_local = a_world exactly and R b_local as close as possible to b_world."""
    q1 = between(a_local, a_world)
    b1 = qrot(q1, b_local)
    aw = a_world / np.linalg.norm(a_world, axis=-1, keepdims=True)
    p1 = b1 - aw * (b1 * aw).sum(-1, keepdims=True)
    p2 = b_world - aw * (b_world * aw).sum(-1, keepdims=True)
    ang = np.arctan2((aw * np.cross(p1, p2)).sum(-1), (p1 * p2).sum(-1))
    q2 = axis_angle(aw, ang)
    return qnorm(qmul(q2, q1))


def align(q, ref):
    """Flip quaternion signs so q lies in the same hemisphere as ref."""
    return np.where(((q * ref).sum(-1, keepdims=True)) < 0, -q, q)


def slerp(a, b, t):
    a = qnorm(a)
    b = align(qnorm(b), a)
    t = np.asarray(t, dtype=np.float64)
    if t.ndim < a.ndim:
        t = t[..., None]
    d = np.clip((a * b).sum(-1, keepdims=True), -1, 1)
    th = np.arccos(d)
    s = np.sin(th)
    small = s < 1e-6
    wa = np.where(small, 1 - t, np.sin((1 - t) * th) / np.where(small, 1, s))
    wb = np.where(small, t, np.sin(t * th) / np.where(small, 1, s))
    return qnorm(wa * a + wb * b)


def scale(q, k):
    """q^k (scale the rotation angle)."""
    return from_rotvec(to_rotvec(q) * np.asarray(k)[..., None] if np.ndim(k) else to_rotvec(q) * k)


def clamp_angle(q, max_ang):
    r = to_rotvec(q)
    a = np.linalg.norm(r, axis=-1, keepdims=True)
    return from_rotvec(np.where(a > max_ang, r * (max_ang / a.clip(1e-9)), r))


def smooth_q(q, alpha):
    """One-pole smoothing of a quaternion track (T,...,4) along axis 0 (forward and backward: zero phase)."""
    out = q.copy()
    for rng in (range(1, len(q)), range(len(q) - 2, -1, -1)):
        for i in rng:
            j = i - 1 if rng.step == 1 else i + 1
            out[i] = slerp(out[j], out[i], alpha)
    return out


IDENT = np.array([1.0, 0, 0, 0])
