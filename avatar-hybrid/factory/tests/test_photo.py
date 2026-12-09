"""Stage a: photo check, crop and canvas."""
import math

import numpy as np
import pytest
from conftest import FIX, PORTRAIT, needs_mp


@needs_mp
def test_portrait_passes_and_is_normalised(portrait_run):
    import face as F
    rep, od = portrait_run
    assert rep["ok"], rep["failed"]
    assert rep["warnings"] == ["canvas_window_filled_px"]  # a tight portrait: shoulders extended, flagged
    crop, canvas = F.load_rgb(od / "crop.png"), F.load_rgb(od / "canvas.png")
    assert crop.shape == (704, 544, 3) and canvas.shape == (550, 1100, 3)
    g = F.geometry(F.landmarks(canvas))  # the face lands where today's teacher's is
    assert abs(g["face_h"] - 200.8) < 3 and abs(g["chin_y"] - 335.2) < 3
    g2 = F.geometry(F.landmarks(crop))
    assert abs(g2["face_h"] - 243) < 4 and abs(g2["chin_y"] - 405) < 4


@needs_mp
def test_todays_canvas_maps_onto_itself(tmp_path):
    import photo
    rep = photo.run(FIX, tmp_path)
    assert rep["ok"]
    c = rep["canvas"]
    assert abs(c["scale"] - 1) < 0.01 and abs(c["tx"]) < 4 and abs(c["ty"]) < 3


def _variant(fn):
    import face as F
    return fn(F.load_rgb(PORTRAIT))


@needs_mp
def test_busy_background_fails():
    import face as F
    import photo
    rgb = F.load_rgb(PORTRAIT).copy()
    seg = F.selfie(rgb)
    rng = np.random.default_rng(1)
    tex = rng.integers(0, 255, rgb.shape, dtype=np.uint8)
    wall = (seg < 0.3)[..., None]
    rep, _ = photo.check(np.where(wall, tex, rgb).astype(np.uint8))
    assert not rep["ok"] and "wall_residual" in rep["failed"]


@needs_mp
def test_rolled_head_fails():
    import cv2
    import photo
    rgb = _variant(lambda x: x)
    h, w = rgb.shape[:2]
    M = cv2.getRotationMatrix2D((w / 2, h / 2), 20, 1.0)
    rep, _ = photo.check(cv2.warpAffine(rgb, M, (w, h), borderMode=cv2.BORDER_REPLICATE))
    assert not rep["ok"] and "roll_deg" in rep["failed"]


@needs_mp
def test_small_face_fails():
    import cv2
    import photo
    rgb = cv2.resize(_variant(lambda x: x), (300, 300), interpolation=cv2.INTER_AREA)
    rep, _ = photo.check(rgb)
    assert not rep["ok"] and "face_h_px" in rep["failed"]


@needs_mp
def test_hair_cut_by_the_top_edge_fails():
    import photo
    rep, _ = photo.check(np.ascontiguousarray(_variant(lambda x: x[150:])))
    assert not rep["ok"] and "hair_top_margin" in rep["failed"]


@needs_mp
def test_no_face_fails():
    import photo
    rep, _ = photo.check(np.full((600, 600, 3), 200, np.uint8))
    assert not rep["ok"]


def test_pose_from_landmarks():
    import face as F
    lm = np.zeros((478, 2))
    lm[F.EAR_R], lm[F.EAR_L] = (100, 200), (300, 200)
    lm[F.EYE_OUT_R], lm[F.EYE_OUT_L] = (150, 200), (250, 200)
    lm[F.CHIN] = (200, 320)
    lm[F.NOSE_TIP] = (200, 254)
    yaw, pitch, roll = F.pose(lm)
    assert abs(yaw) < 0.01 and abs(roll) < 0.01 and 0.4 < pitch < 0.5
    lm[F.NOSE_TIP] = (200 + 100 * math.sin(math.radians(20)), 254)  # nose 20 deg to the side
    assert abs(F.pose(lm)[0] - 20) < 0.5
    lm[F.EYE_OUT_L] = (250, 200 + 100 * math.tan(math.radians(10)))
    assert abs(F.pose(lm)[2] - 10) < 0.5


@pytest.mark.parametrize("bad", ["", "nope.png"])
def test_missing_photo_is_a_config_error(bad):
    import config as C
    t, _ = C.load("avatar-hybrid/teachers/example.json")
    err, _ = C.validate({**t, "photo": bad})
    assert any("photo" in e for e in err)
