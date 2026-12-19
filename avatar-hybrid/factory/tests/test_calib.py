"""Stage b: auto-calibration reproduces today's teacher's hand-set numbers (8 Dec) from his canvas."""
import json

from conftest import AH, FIX, needs_mp

TOL = 3  # px


def _close(a, b, tol, path=""):
    if isinstance(a, (list, tuple)):
        for i, (x, y) in enumerate(zip(a, b)):
            _close(x, y, tol, f"{path}[{i}]")
    elif isinstance(a, (int, float)):
        assert abs(a - b) <= tol, f"{path}: {a} vs {b}"


@needs_mp
def test_todays_teacher_mask_within_3px():
    import calib
    import face as F
    import livemotion
    c, _ = calib.calibrate(F.load_rgb(FIX))
    for k, v in livemotion.HEAD.items():
        if k != "type":
            _close(c["head"][k], v, TOL, f"head.{k}")
    d = json.loads((AH / "teachers" / "default.json").read_text())["calib"]
    _close(c["eyes"], d["eyes"], TOL, "eyes")
    _close([c["head_box"]["head_cx"], c["head_box"]["head_h"]], [d["head_box"]["head_cx"], d["head_box"]["head_h"]], TOL, "head_box")
    assert c["flags"] == []


@needs_mp
def test_same_teacher_from_his_portrait(portrait_run):
    """The factory run on today's teacher's own square portrait (a different picture of him) lands within a few px."""
    import calib
    import face as F
    import livemotion
    _, od = portrait_run
    c, _ = calib.calibrate(F.load_rgb(od / "canvas.png"))
    for k, v in livemotion.HEAD.items():
        if k != "type":
            _close(c["head"][k], v, 6, f"head.{k}")


@needs_mp
def test_mask_preview_and_live_mask_shape(tmp_path):
    import calib
    import livemotion
    c = calib.run(FIX, tmp_path)
    assert (tmp_path / "mask.jpg").exists() and (tmp_path / "calib.json").exists()
    m = livemotion.head_mask(550, 1100, c["head"])
    ref = livemotion.head_mask(550, 1100, livemotion.HEAD)
    assert m.shape == ref.shape and abs(float(m.mean()) - float(ref.mean())) < 0.01
