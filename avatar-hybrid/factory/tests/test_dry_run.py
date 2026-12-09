"""The dry run plans every stage on the CPU with Modal made impossible to import (a stub that raises)."""
import json
import os
import subprocess
import sys

from conftest import AH, F, needs_mp


def _run(args, tmp_path):
    stub = tmp_path / "stub" / "modal"
    stub.mkdir(parents=True, exist_ok=True)
    (stub / "__init__.py").write_text("raise ImportError('modal is blocked: the dry run must not touch Modal')\n")
    env = {**os.environ, "PYTHONPATH": str(tmp_path / "stub"), "GITHUB_OUTPUT": str(tmp_path / "gh_out")}
    env.pop("MODAL_TOKEN_ID", None)
    env.pop("MODAL_TOKEN_SECRET", None)
    return subprocess.run([sys.executable, str(F / "run.py"), *args], capture_output=True, text=True, env=env,
                          cwd=str(AH.parent))


@needs_mp
def test_dry_plan_without_modal(tmp_path):
    r = _run(["plan", "--teacher", "avatar-hybrid/teachers/example.json", "--out", str(tmp_path / "o")], tmp_path)
    assert r.returncode == 0, r.stdout[-2000:] + r.stderr[-2000:]
    out = r.stdout
    for s in ("a. photo", "b. calib", "c. footage", "d. train", "e. listen", "f. eval", "g. card", "h. video",
              "i. publish", "TOTAL estimate", "DRY_RUN_GUARD modal imported: False"):
        assert s in out, s
    pl = json.loads((tmp_path / "o" / "example" / "plan.json").read_text())
    assert pl["runs_now"] == [] and pl["photo_check"]["ok"]
    for f in ("crop.png", "canvas.png", "calib.json", "mask.jpg", "overlay.jpg", "character.json"):
        assert (tmp_path / "o" / "example" / f).exists(), f
    gh = (tmp_path / "gh_out").read_text()
    assert "run_gpu=false" in gh and "stages=[]" in gh


def test_run_refuses_dry_and_guard_refuses_dry(tmp_path):
    for cmd in (["run", "--stage", "footage"], ["guard", "--stage", "footage"]):
        r = _run([*cmd, "--teacher", "avatar-hybrid/teachers/example.json", "--out", str(tmp_path / "o")], tmp_path)
        assert r.returncode == 1 and ("REFUSED" in r.stdout or "refused" in r.stdout), r.stdout


def test_default_teacher_runs_nothing(tmp_path):
    r = _run(["plan", "--teacher", "avatar-hybrid/teachers/default.json", "--out", str(tmp_path / "o")], tmp_path)
    assert r.returncode == 0 and "nothing to run" in r.stdout
