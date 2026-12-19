"""CPU tests of the teacher factory (no Modal, no network, no GPU). MediaPipe / ffmpeg tests skip when missing."""
import importlib.util
import shutil
import sys
from pathlib import Path

import pytest

F = Path(__file__).resolve().parents[1]
AH = F.parent
sys.path[:0] = [str(F), str(AH / "hyb")]
FIX = F / "tests" / "fixtures" / "default_canvas.jpg"
PORTRAIT = AH / "inputs" / "teacher_m2_portrait_sq.png"

needs_mp = pytest.mark.skipif(importlib.util.find_spec("mediapipe") is None, reason="mediapipe not installed")
needs_ff = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")


@pytest.fixture(scope="session")
def portrait_run(tmp_path_factory):
    import photo
    od = tmp_path_factory.mktemp("portrait")
    return photo.run(PORTRAIT, od), od
