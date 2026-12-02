"""Step 1: background removal (rembg, MIT) + crop to the person + square pad.

    python avatar-gen/prep.py avatar-gen/inputs out/prep

For every inputs/teacher_<id>_front.jpg writes out/prep/teacher_<id>.png:
RGBA, the person cropped with a 6 % margin, centred on a transparent square,
1024 px. TRELLIS uses the alpha channel as is (it skips its own rembg).
The photos are Gemini-generated, fictional people (no real likeness).
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from rembg import new_session, remove

src, dst = Path(sys.argv[1]), Path(sys.argv[2])
dst.mkdir(parents=True, exist_ok=True)
session = new_session("isnet-general-use")
for f in sorted(src.glob("teacher_*_front.jpg")):
    tid = f.stem.split("_")[1]
    img = Image.open(f).convert("RGB")
    cut = remove(img, session=session, post_process_mask=True)
    a = np.array(cut)[:, :, 3]
    a[a < 16] = 0  # drop faint halo from the grey floor shadow
    ys, xs = np.nonzero(a > 127)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    rgba = np.array(cut)
    rgba[:, :, 3] = a
    person = Image.fromarray(rgba).crop((x0, y0, x1 + 1, y1 + 1))
    side = int(max(person.size) * 1.12)
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    sq.paste(person, ((side - person.width) // 2, (side - person.height) // 2))
    sq = sq.resize((1024, 1024), Image.Resampling.LANCZOS)
    out = dst / f"teacher_{tid}.png"
    sq.save(out)
    print(f"{f.name}: person bbox x {x0}-{x1}, y {y0}-{y1} ({x1 - x0 + 1}x{y1 - y0 + 1}px) -> {out.name} 1024x1024 RGBA")
