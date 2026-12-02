"""A fake SMPL-X-shaped model (one vertex per joint, approximate neutral joint positions) for CPU tests without
the real body-model files. Only for unit tests / dry runs."""
import numpy as np

from motion.body import PARENTS

# approximate neutral SMPL-X rest joints (metres, y up, facing +z); fingers are rough
_B = {0: (0, -0.35, 0.02), 1: (0.06, -0.44, 0.0), 2: (-0.06, -0.44, 0.0), 3: (0, -0.24, -0.01), 4: (0.1, -0.83, 0.0),
      5: (-0.1, -0.83, 0.0), 6: (0, -0.11, 0.01), 7: (0.08, -1.25, -0.04), 8: (-0.08, -1.25, -0.04),
      9: (0, -0.06, 0.03), 10: (0.11, -1.3, 0.08), 11: (-0.11, -1.3, 0.08), 12: (0, 0.14, -0.01),
      13: (0.08, 0.05, 0.0), 14: (-0.08, 0.05, 0.0), 15: (0, 0.25, 0.03), 16: (0.18, 0.08, -0.02),
      17: (-0.18, 0.08, -0.02), 18: (0.44, 0.06, -0.03), 19: (-0.44, 0.06, -0.03), 20: (0.69, 0.07, -0.03),
      21: (-0.69, 0.07, -0.03), 22: (0, 0.22, 0.05), 23: (0.03, 0.3, 0.09), 24: (-0.03, 0.3, 0.09)}


def make(path):
    J = np.zeros((55, 3))
    for k, v in _B.items():
        J[k] = v
    for side, sgn, w in (("l", 1, 20), ("r", -1, 21)):
        base = 25 if side == "l" else 40
        offs = {0: (0.09, 0.0, 0.03), 1: (0.095, 0.0, 0.01), 2: (0.08, 0.0, -0.03), 3: (0.09, 0.0, -0.01),
                4: (0.03, -0.01, 0.04)}
        for f in range(5):
            o = np.array(offs[f]) * [sgn, 1, 1]
            for k in range(3):
                J[base + f * 3 + k] = J[w] + o + np.array([sgn * 0.03 * k, 0, 0.0 if f != 4 else 0.015 * k])
    V = J + [0, 1.25, 0]
    np.savez(path, v_template=V, shapedirs=np.zeros((55, 3, 20)), posedirs=np.zeros((55, 3, 486)),
             J_regressor=np.eye(55), weights=np.eye(55), f=np.array([[0, 1, 2]]),
             hands_meanl=np.zeros(45), hands_meanr=np.zeros(45), kintree_table=np.stack([PARENTS, np.arange(55)]))
    return path
