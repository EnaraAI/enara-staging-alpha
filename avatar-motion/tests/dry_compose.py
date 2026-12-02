"""CPU dry run of compose() with the fake skeleton, no audio and no databases (local check only)."""
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from motion.compose import Assets, compose, plan_only  # noqa: E402
from motion.strokes import text_strokes  # noqa: E402
from tests.fake_model import make  # noqa: E402

out = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/motion_dry")
out.mkdir(parents=True, exist_ok=True)
make(out / "smplx" / "SMPLX_NEUTRAL.npz") if (out / "smplx").mkdir(exist_ok=True) is None else None
assets = Assets(out, out / "nowork")
title = [s.tolist() for s in text_strokes("المعادلة", (0.74, 0.2))]
eq = [s.tolist() for s in text_strokes("x^2+3x=10", (0.30, 0.2), height=0.085, math=True)]
words = [{"w": f"w{i}", "t0": 0.4 + i * 0.4, "t1": 0.75 + i * 0.4} for i in range(60)]
script = {"teacher": "f", "words": words, "duration": 30.0, "events": [
    {"type": "look", "t": 0.0, "target": "student"},
    {"type": "write", "t": 4.5, "id": "t1", "strokes": title, "duration": 2.2},
    {"type": "write", "t": 4.6, "id": "eq1", "strokes": eq, "duration": 3.0},
    {"type": "point", "t": 13.0, "at": [0.318, 0.235], "hold": 2.2},
    {"type": "look", "t": 16.5, "target": "student"},
    {"type": "think", "t": 18.0, "dur": 3.0},
    {"type": "handover", "t": 22.5, "zone": [0.72, 0.45, 0.97, 0.92], "dur": 1.8},
    {"type": "listen", "t": 25.5, "dur": 5.0}]}
t = time.time()
pl = plan_only(script, 30.0)
for e in pl.events_out:
    print(e["type"], e["t_req"], e["t_start"], e["t_end"])
res = compose(script, assets)
print("frames", res["n_frames"], "time", round(time.time() - t, 1), "s")
for k in ("global_orient", "body_pose", "left_hand_pose", "right_hand_pose", "transl"):
    print(k, res[k].shape, np.isfinite(res[k]).all())
st, c = np.unique(res["state"], return_counts=True)
print(dict(zip(st, c)))
print("ink strokes", [len(i["strokes"]) for i in res["ink"]])
np.savez(out / "dry.npz", **{k: res[k] for k in ("global_orient", "body_pose", "transl", "joints", "pen_tip", "pen_visible", "state")})
