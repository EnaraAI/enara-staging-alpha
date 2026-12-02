"""Still contact sheet for gate 1: rows = videos (e.g. LAM, RGBAvatar, fallback 2), columns = the same moments
(rest, widest opening, rounding, spreading, closure), full frame on top of a 2x face close-up.

    python avatar-head/contact_sheet.py out.png "LAM=lam.mp4" "RGBAvatar=ours.mp4" --frames rest=2,open=40,...
"""
import argparse
import subprocess

import numpy as np
from PIL import Image, ImageDraw


def frame(path, i, fps=30, size=720):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{i / fps:.3f}", "-i", path, "-frames:v", "1",
                          "-vf", f"scale={size}:{size}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(size, size, 3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("videos", nargs="+")
    ap.add_argument("--frames", required=True)
    ap.add_argument("--tile", type=int, default=300)
    a = ap.parse_args()
    cols = [(k, int(v)) for k, v in (x.split("=") for x in a.frames.split(","))]
    rows = [v.split("=", 1) for v in a.videos]
    T = a.tile
    lab_w = 150
    sheet = Image.new("RGB", (lab_w + T * len(cols), 30 + 2 * T * len(rows)), "white")
    d = ImageDraw.Draw(sheet)
    for c, (name, i) in enumerate(cols):
        d.text((lab_w + c * T + 8, 8), f"{name} (t={i / 30:.2f}s)", fill="black")
    for r, (label, path) in enumerate(rows):
        y = 30 + 2 * T * r
        d.text((8, y + T - 6), label, fill="black")
        for c, (_, i) in enumerate(cols):
            f = frame(path, i)
            sheet.paste(Image.fromarray(f).resize((T, T), Image.LANCZOS), (lab_w + c * T, y))
            face = f[300:660, 180:540]  # lower-face close-up (head-and-shoulders 720 framing)
            sheet.paste(Image.fromarray(face).resize((T, T), Image.LANCZOS), (lab_w + c * T, y + T))
    sheet.save(a.out)


if __name__ == "__main__":
    main()
