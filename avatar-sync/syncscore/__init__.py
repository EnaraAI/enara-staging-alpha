"""ENARA Arabic lip-sync scorer (plan step r-m).

    from syncscore import score
    score("video.mp4", ckpt="syncnet_ar.pt")
      -> {"confidence", "distance", "offset", "conf_at0", "dist_at0", "frames", "face_frac", ...}

Works on any talking-head mp4 with an audio track: the face is found and cropped with MediaPipe (dsprep), resampled
to 25 fps, and the audio to 16 kHz. See core.py for the definitions.
"""
import tempfile
from pathlib import Path

from .core import (embed, load_model, melspec, offset_curve, read_crop_video, read_wav, summarize,  # noqa: F401
                   windows)

_MODELS = {}


def prepare(video, workdir=None):
    """Video file -> (lower-face frames, mel, info) using the same face crop as the LRW-AR training shards."""
    from .dsprep import process_clip

    tmp = Path(workdir or tempfile.mkdtemp())
    tmp.mkdir(parents=True, exist_ok=True)
    res = process_clip(video, tmp / "clip")
    if res.get("status") != "ok":
        return None, None, res
    frames = read_crop_video(tmp / "clip.mp4")
    mel = melspec(read_wav(tmp / "clip.wav"))
    return frames, mel, res


def score_arrays(model, frames, mel, device="cpu", shifts=(0,), curve=False):
    vid, aud = windows(frames, mel)
    if vid is None:
        return {s: summarize({}) for s in shifts}
    V, A = embed(model, vid, aud, device)
    out = {}
    for s in shifts:
        c = offset_curve(V, A, shift=s)
        out[s] = summarize(c)
        if curve:
            out[s]["curve"] = {int(k): round(v, 4) for k, v in c.items()}
    return out


def score(video, ckpt, device="cpu", curve=False):
    """Lip-sync score of one video: {confidence (LSE-C style), distance (LSE-D style), offset (frames), ...}."""
    key = (str(ckpt), device)
    if key not in _MODELS:
        _MODELS[key] = load_model(ckpt, device)
    with tempfile.TemporaryDirectory() as td:
        frames, mel, info = prepare(video, td)
    if frames is None:
        return {"confidence": None, "distance": None, "offset": None, "error": info.get("status"), **info}
    r = score_arrays(_MODELS[key], frames, mel, device, curve=curve)[0]
    return {**r, "frames": int(len(frames)), "face_frac": info.get("face_frac"), "sec": info.get("sec")}
