"""Stage f / g measures on synthetic renders of today's canvas (ffmpeg + the live warp, no GPU)."""
import json
import subprocess

import numpy as np
from conftest import AH, FIX, needs_ff


def _calib():
    c = json.loads((AH / "teachers" / "default.json").read_text())["calib"]
    c["measures"] = {"hair_top": 54, "eye_mid": [547.4, 196.7], "canvas": [1100, 550]}
    return c


def _render(path, offsets, mask, secs_speak, fps=20):
    """The fixture canvas, its head moved by (dx, dy, roll) per frame with the live warp and the given mask, cut to
    the head window, with a tone while 'speaking' (the first secs_speak seconds) and silence after."""
    import cv2
    import face as F
    import livemotion
    base = F.load_rgb(FIX)
    hm = livemotion.head_mask(550, 1100, mask)[..., None]
    cx, cy = livemotion.HEAD["center"]
    fr = []
    for dx, dy, ro in offsets:
        w = cv2.warpAffine(base, livemotion.affine(dx, dy, ro, cx, cy), (1100, 550), flags=cv2.INTER_LINEAR,
                           borderMode=cv2.BORDER_REPLICATE)
        fr.append((w.astype(np.float32) * hm + base.astype(np.float32) * (1 - hm)).round().astype(np.uint8)[:, 234:866])
    n = len(fr)
    t = np.arange(int(n / fps * 16000)) / 16000
    a = (0.3 * np.sin(2 * np.pi * 220 * t) * (t < secs_speak)).astype(np.float32)
    wav = str(path) + ".f32"
    a.tofile(wav)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "632x550", "-r", str(fps), "-i", "-",
                    "-f", "f32le", "-ar", "16000", "-ac", "1", "-i", wav, "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(path)], input=np.ascontiguousarray(np.stack(fr)).tobytes(), check=True)


@needs_ff
def test_head_dy_speaking_mean_and_tear(tmp_path):
    import livemotion
    import metrics as M
    n = 80
    down = [(0.0, 2.0 if k < 40 else 0.0, 0.0) for k in range(n)]  # 2 px down while speaking (2 s), 0 after
    p = tmp_path / "down.mp4"
    _render(p, down, livemotion.HEAD, 2.0)
    G = M.read_video(p)
    canvas = M.canvas_window(FIX, _calib())
    h, dy = M.head_dy(G, M.read_audio(p), 20.0, _calib(), 234, canvas)
    assert abs(h["dy_speaking_mean"] - 2.0) < 0.35 and abs(h["dy_listening_mean"]) < 0.35, h
    # hair tear: the whole-head mask moves the hair as one piece; the old ellipse (8 Dec) cut through it
    sway = [(2.5 * np.sin(k / 3), 2.0 * np.cos(k / 4), 1.2 * np.sin(k / 5)) for k in range(30)]
    _render(tmp_path / "whole.mp4", sway, livemotion.HEAD, 0)
    _render(tmp_path / "ellipse.mp4", sway, [550, 205, 100, 128, 9], 0)
    tw = M.hair_tear(M.read_video(tmp_path / "whole.mp4"), _calib(), 234)
    te = M.hair_tear(M.read_video(tmp_path / "ellipse.mp4"), _calib(), 234)
    assert te["ring"]["max"] > 2 * tw["ring"]["max"], (te, tw)


def test_verdict_rows():
    import config as C
    import metrics as M
    bars = C.factory_settings()["bars"]
    good = {"picture": {"mouth_lapvar_760": 27.3, "silhouette_band": 1.0},
            "hair_tear": {"ring": {"max": 0.3}, "mask_edge": {"max": 0.1}},
            "blinks": {"per_min": 8.0, "gap_min_s": 4.7},
            "head_dy": {"dy_speaking_mean": 0.1, "dy_speaking_p95_abs": 1.6, "dy_max_step": 1.1}}
    ok, txt = M.verdict_text(M.verdict(good, bars, {"egy": {"speech_lse_c": 8.1, "offset": 0}, "en": {"speech_lse_c": 9.3, "offset": -1}}))
    assert ok, txt
    bad = json.loads(json.dumps(good))
    bad["head_dy"]["dy_speaking_mean"] = 0.53  # the 9 Dec "head drops while speaking" render
    bad["hair_tear"]["ring"]["max"] = 0.58  # the 8 Dec ellipse
    ok, txt = M.verdict_text(M.verdict(bad, bars, {"egy": {"speech_lse_c": 5.3, "offset": 0}}))
    assert not ok and txt.count("FAIL") == 4, txt


def test_window_x0():
    import metrics as M
    assert M.window_x0(550) == 234 and M.window_x0(552) == 236 and M.window_x0(100) == 0
