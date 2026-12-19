"""livemotion.HEAD per teacher: today's values stay the default, a teacher config's calib.head overrides them."""
import json

import numpy as np
from conftest import AH

TODAY = {"type": "head", "x": [385, 715], "feather": 90, "chin_y": 335, "neck_y": 400, "neck_x": [470, 630],
         "neck_feather": 30, "shoulder_y": [255, 315], "center": [550, 205]}


def test_head_default_unchanged():
    import livemotion
    assert livemotion.HEAD == TODAY


def test_default_teacher_config_is_today():
    import livemotion
    p = str(AH / "teachers" / "default.json")
    assert livemotion.teacher_mask(p) == TODAY
    assert livemotion.teacher_mask(None) == TODAY
    assert livemotion.teacher_mask({}) == TODAY


def test_teacher_override_and_live_json_default():
    import livemotion
    m = livemotion.teacher_mask({"calib": {"head": {"x": [400, 700], "center": [551, 210], "junk": 1}}})
    assert m["x"] == [400, 700] and m["center"] == [551, 210] and "junk" not in m and m["chin_y"] == 335
    live = json.loads((AH / "live.json").read_text())["musetalk"]["live_motion"]["mask"]
    a = livemotion.head_mask(550, 1100, livemotion.conf({"mask": live})["mask"])
    b = livemotion.head_mask(550, 1100, livemotion.teacher_mask(str(AH / "teachers" / "default.json")))
    assert np.array_equal(a, b)  # live.json's {"type": "head"} and the default teacher config: the same warp weight
