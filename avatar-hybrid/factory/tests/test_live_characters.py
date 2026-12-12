"""modal_live.py's factory characters, without Modal: the functions' own source is run with a fake environment.
Default (no AV_MT_CHARS, no AV_LOAD_CHAR) = no characters, no test teacher: today's behaviour."""
import ast
import json
from pathlib import Path

from conftest import AH

SRC = (AH / "modal_live.py").read_text()
NAMES = ("_mt_chars", "_test_cid", "_hd_set_at", "published_character")


def _ns(env, av_load=False, av_mt=True):
    tree = ast.parse(SRC)
    code = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in NAMES]
    assert len(code) == len(NAMES)

    class _Env(dict):
        def get(self, k, d=None):
            return dict.get(self, k, d)

    fake_os = type("o", (), {"environ": _Env(env)})
    ns = {"os": fake_os, "Path": Path, "AV_LOAD": av_load, "AV_MT": av_mt, "MT_DIR": "/nonexistent", "CHAR_INDEX": "/nonexistent",
          "work": type("w", (), {"reload": staticmethod(lambda: None)})}
    exec(compile(ast.Module(body=code, type_ignores=[]), "modal_live_part", "exec"), ns)  # noqa: S102
    ns["MT_CHARS"] = ns["_mt_chars"]() if av_mt else {}
    ns["TEST_CID"] = ns["_test_cid"]()
    return ns


BLK = {"id": "c_efdd12ba8941", "teacher": "example", "hd_dir": "/work/livebody/hdf_example_calmlive125",
       "hd_mat": "mat_hdf_example_calmlive125", "unet": "/work/factory/example/mtft/unet-example-s9.pth",
       "head_cx": 550, "head_h": 550, "live_motion": {"mask": {"type": "head"}}}


def test_default_no_characters():
    ns = _ns({})
    assert ns["MT_CHARS"] == {} and ns["TEST_CID"] == ""
    assert ns["published_character"]("") is None


def test_published_character_from_live_json():
    ns = _ns({"AV_MT_CHARS": json.dumps({BLK["id"]: BLK, "bad id": BLK, "c_000000000000": {"no": "set"}})})
    assert list(ns["MT_CHARS"]) == [BLK["id"]]
    ch = ns["published_character"](BLK["id"])
    assert ch["musetalk"]["hd_dir"] == BLK["hd_dir"]
    assert ns["TEST_CID"] == ""  # production: no test teacher


def test_test_character_only_on_the_test_app():
    env = {"AV_LOAD_CHAR": json.dumps(BLK)}
    assert _ns(env, av_load=False)["TEST_CID"] == ""
    ns = _ns(env, av_load=True)
    assert ns["TEST_CID"] == BLK["id"] and ns["published_character"](BLK["id"])["musetalk"]["unet"] == BLK["unet"]


def test_image_env_unchanged_without_characters():
    """The AV_MT_CHARS / AV_LOAD_CHAR image env entries are added only when set (today's deploy image unchanged)."""
    assert '**({"AV_MT_CHARS": os.environ["AV_MT_CHARS"]} if os.environ.get("AV_MT_CHARS", "{}") not in ("", "{}") else {})' in SRC
    assert '**({"AV_LOAD_CHAR": os.environ["AV_LOAD_CHAR"]} if AV_LOAD and os.environ.get("AV_LOAD_CHAR") else {})' in SRC


def test_best_checkpoint_pick():
    import run
    res = {"base": {"c12": {"sync": {"speech_lse_c_mean": 9.9}, "pic": {"mouth_lapvar_760": 18}}, "unet": "live"},
           "s100": {"c12": {"sync": {"speech_lse_c_mean": 7.1}, "pic": {"mouth_lapvar_760": 25}}, "unet": "/a/unet-100.pth"},
           "s200": {"c12": {"sync": {"speech_lse_c_mean": 8.4}, "pic": {"mouth_lapvar_760": 27}},
                    "c13": {"sync": {"speech_lse_c_mean": 8.0}, "pic": {"mouth_lapvar_760": 29}}, "unet": "/a/unet-200.pth"}}
    best, rows = run.best_checkpoint(res)
    assert best["tag"] == "s200" and best["speech_lse_c"] == 8.2 and len(rows) == 3
