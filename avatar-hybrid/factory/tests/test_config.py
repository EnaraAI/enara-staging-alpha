"""Teacher config validation, the plan, the estimates and the budget guard."""
import json

import pytest
from conftest import AH


def _ex():
    import config as C
    return C.load("avatar-hybrid/teachers/example.json")[0]


def test_every_teacher_config_in_the_repo_is_valid():
    import config as C
    for p in sorted((AH / "teachers").glob("*.json")):
        if p.name.startswith("_"):
            continue
        t = json.loads(p.read_text())
        err, _ = C.validate(t)
        assert not err, (p.name, err)
        assert p.stem == t["id"], "file name = id"


def test_character_id_is_derived():
    import config as C
    assert C.character_id("example") == _ex()["character_id"]
    err, _ = C.validate({**_ex(), "character_id": "c_000000000000"})
    assert any("character_id" in e for e in err)


@pytest.mark.parametrize("patch,word", [
    ({"id": "Bad-Id"}, "id"), ({"mode": "lora"}, "mode"), ({"stage": "go"}, "stage"), ({"consent": "yes"}, "consent"),
    ({"voice": {"gender": "x"}}, "voice"), ({"caps_usd": {}}, "caps_usd.total"), ({"spent_usd": "1"}, "spent_usd")])
def test_errors(patch, word):
    import config as C
    err, _ = C.validate({**_ex(), **patch})
    assert any(word in e for e in err), err


def test_blockers_female_voice_and_shared_unet():
    import config as C
    _, blk = C.validate({**_ex(), "voice": {"gender": "f"}})
    assert any(b.startswith("footage:") and "female" in b for b in blk)
    _, blk = C.validate({**_ex(), "mode": "shared"})
    assert any(b.startswith("train:") for b in blk)
    _, blk = C.validate({**_ex(), "mode": "shared", "shared_unet": "/work/shared/unet-x.pth"})
    assert blk == []


def test_stages_and_estimates():
    import config as C
    t = _ex()
    assert C.stages_to_run(t) == []  # dry
    assert C.stages_to_run({**t, "stage": "all"}) == ["footage", "listen", "train", "eval", "card", "video"]
    assert C.stages_to_run({**t, "stage": "all", "mode": "shared"}) == ["listen", "eval", "card", "video"]
    assert C.stages_to_run({**t, "stage": "eval"}) == ["eval"]
    fin = sum(C.estimate(t).values())
    sh = sum(C.estimate({**t, "mode": "shared"}).values())
    assert 9 < fin < 14 and sh < 1.5  # ~$10-12 per teacher fine-tuned, ~$1 shared (the plans)
    fp = C.footage_plan(t, C.factory_settings())
    assert fp["video_s"] >= 180 and fp["resolution"] == "480p"


def test_plan_fits_caps_and_names_every_stage():
    import config as C
    pl = C.plan(_ex())
    assert [s["stage"] for s in pl["stages"]] == ["a. photo", "b. calib", "c. footage", "d. train", "e. listen",
                                                 "f. eval", "g. card", "h. video", "i. publish"]
    assert pl["fits_total_cap"] and not pl["over_stage_caps"] and not pl["errors"]
    assert pl["stages"][-1]["where"] == "MANUAL" and not pl["stages"][-1]["runs_in_all"]
    assert pl["run_order"].index("e. listen") < pl["run_order"].index("d. train")
    assert "TOTAL estimate" in C.plan_text(pl)


def test_guard():
    import config as C
    t = {**_ex(), "stage": "all"}
    rows = [{"description": "avatar-fac-example-foot", "cost": 6.0}, {"description": "avatar-fac-example-ft", "cost": 4.0},
            {"description": "avatar-fac-other-foot", "cost": 50.0}, {"description": "avatar-live-body", "cost": 9.0}]
    assert C.bill_spent(rows, "avatar-fac-example-") == 10.0
    ok, line = C.guard(t, "eval", rows)
    assert ok and "spent $10.00" in line
    ok, line = C.guard(t, "footage", rows)  # 10 spent + 6.28 > 15
    assert not ok and "BUDGET_STOP" in line
    ok, _ = C.guard({**t, "caps_usd": {**t["caps_usd"], "eval": 0.1}}, "eval", [])
    assert not ok  # the estimate alone is over the stage cap
    ok, _ = C.guard({**t, "spent_usd": 14.9}, "eval", [])
    assert not ok  # the json's recorded spend counts when the bill is lower


def test_character_block_and_unet_names():
    import config as C
    t = _ex()
    cal = json.loads((AH / "teachers" / "default.json").read_text())["calib"]
    b = C.character_block(t, cal, unet=C.unet_for(t, step=1234))
    assert b["id"] == t["character_id"] and b["live_motion"]["mask"]["type"] == "head"
    assert b["unet"].endswith("/unet-example-s1234.pth")  # id + step in the name: its own TensorRT engine
    assert b["hd_dir"] == "/work/livebody/hdf_example_calmlive125" and b["hd_mat"] == "mat_hdf_example_calmlive125"
    assert "speak" in b["live_motion"] and b["live_motion"]["nod_px"] == 1.2
