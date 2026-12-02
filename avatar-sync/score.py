"""CLI: lip-sync score of talking-head videos.

    python avatar-sync/score.py VIDEO.mp4 [VIDEO2.mp4 ...] --ckpt syncnet_ar.pt [--curve]

Prints one JSON line per video: {"video", "confidence", "distance", "offset", "conf_at0", "dist_at0", ...}.
Needs: torch, mediapipe==0.10.14, opencv-python-headless, librosa, soundfile, scipy, ffmpeg on PATH.
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from syncscore import score  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("videos", nargs="+")
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--curve", action="store_true", help="also print the distance per offset")
    a = ap.parse_args()
    for v in a.videos:
        print(json.dumps({"video": v, **score(v, a.ckpt, a.device, curve=a.curve)}), flush=True)


if __name__ == "__main__":
    main()
