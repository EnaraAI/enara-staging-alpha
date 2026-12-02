"""CPU unit tests (fake skeleton, no body-model files): rotations, IK reach, board mapping, strokes, planner order.
    python -m pytest avatar-motion/tests -q     (or: python avatar-motion/tests/test_motion.py)"""
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from motion import ik, rot as R  # noqa: E402
from motion.body import Body, mirror_rotvec  # noqa: E402
from motion.config import Board, Scene, TEACHERS  # noqa: E402
from motion.compose import plan_only  # noqa: E402
from tests.fake_model import make  # noqa: E402


def body():
    d = Path(tempfile.mkdtemp())
    return Body(make(d / "SMPLX_NEUTRAL.npz"))


def test_rot_roundtrip():
    rv = np.random.default_rng(0).normal(size=(20, 3))
    q = R.from_rotvec(rv)
    assert np.allclose(R.to_rotvec(R.from_mat(R.to_mat(q))), R.to_rotvec(q), atol=1e-6)


def test_frame_from_exact_primary():
    rng = np.random.default_rng(1)
    a, b, c, d = (rng.normal(size=(50, 3)) for _ in range(4))
    q = R.frame_from(a, b, c, d)
    n = lambda x: x / np.linalg.norm(x, axis=-1, keepdims=True)  # noqa: E731
    assert np.allclose(R.qrot(q, n(a)), n(c), atol=1e-6)


def test_arm_ik_reaches():
    b = body()
    T = 8
    q = np.tile(R.IDENT, (T, 55, 1))
    tr = np.zeros((T, 3))
    _, P = b.fk(q, tr)
    rng = np.random.default_rng(2)
    d = rng.normal(size=(T, 3))
    d /= np.linalg.norm(d, axis=-1, keepdims=True)
    tgt = P[:, 17] + d * 0.35
    q2, reach = ik.solve_arm(b, q, tr, "r", tgt, np.tile([0, -1.0, 0], (T, 1)))
    _, P2 = b.fk(q2, tr)
    assert np.abs(P2[:, 21] - tgt).max() < 1e-6 and (reach < 1).all()


def test_mirror_is_involution():
    rv = np.random.default_rng(3).normal(size=(4, 55, 3))
    assert np.allclose(mirror_rotvec(mirror_rotvec(rv)), rv)


def test_board_mapping():
    B = Board()
    p = B.to_world([0.0, 0.0])
    assert np.allclose(p, [-1.7, 1.42 + 1.35 / 2, 0.03])
    assert np.allclose(B.to_uv(B.to_world([0.3, 0.2])), [0.3, 0.2])


def test_planner_queues_body_actions():
    s = [[[0.3, 0.2], [0.35, 0.25]], [[0.4, 0.2], [0.42, 0.28]]]
    script = {"teacher": "m2", "events": [
        {"type": "write", "t": 1.0, "strokes": s, "duration": 1.0},
        {"type": "point", "t": 1.2, "at": [0.3, 0.2], "hold": 1.0}]}
    pl = plan_only(script, 20.0)
    w, p = pl.events_out
    assert p["t_start"] >= w["t_end"] - 1e-6
    assert pl.ink and pl.ink[0]["strokes"][0]["t"][0] >= w["t_start"]


if __name__ == "__main__":
    for k, f in list(globals().items()):
        if k.startswith("test_"):
            f()
            print("ok", k)
