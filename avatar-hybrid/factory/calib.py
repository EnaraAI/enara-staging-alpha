"""Factory stage b (CPU, $0): auto-calibrate one teacher's live motion numbers on his 1100 x 550 canvas (stage a).

From the FaceMesh landmarks and the person silhouette (MediaPipe selfie segmentation + the plain-wall colour fit, so
hair is inside it) this computes what was hand-set for today's teacher on 8 Dec (hyb/livemotion.py HEAD, and the
calmlive build's eye region in mt_hd.py build_still):

  head      the whole-head warp mask {"type": "head", ...} for live_motion.mask:
              x [x0, x1]     the head band: centre = the middle of the head's silhouette (hair, ears), half width = 1.62 x the head's
                             half width (hair and ears included)       feather = 0.88 x that half width
              chin_y         the chin landmark                         neck_y = where the silhouette below the chin
                             has grown to 3x the neck's width (the shoulders' start), within chin + 0.15..0.6 face
              neck_x         the neck's narrowest row (from 0.2 face above the chin to 0.1 below), x1.19 wide
              neck_feather   0.15 face height                          shoulder_y = forehead + 0.60 / 0.90 face (the
                             wide band is gone before the shoulders: never later than 40 px above where they widen)
              center         the roll pivot: head centre x, eye line + 0.04 face
  eyes      [x0, y0, x1, y1] the blink region: head centre x / the eyes' centre y, +-0.88 x the outer eye distance
            across and +-0.35 x it up and down
  head_box  {"head_cx", "head_h"} the card's head window (modal_live.head_box): head centre, canvas height
Face height = forehead landmark (10) to chin (152). On today's canvas these give his hand-set values within 3 px
(factory/tests/test_calib.py).

Risk flags (for the eval's hair-tear check): hair close to the canvas top, hair or a scarf below the chin (the neck
column is widened to it, so the shoulders under it move with the head).

  python factory/calib.py <canvas.png> <out_dir>   -> calib.json, mask.jpg
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import face as F  # noqa: E402

K = {"x_half": 1.62, "feather": 0.88, "neck_w": 1.19, "neck_grow": 3.0, "neck_y": [0.15, 0.6], "neck_feather": 0.15,
     "shoulder_y": [0.60, 0.90], "shoulder_gap_px": 40, "center_dy": 0.04, "eyes_w": 0.88, "eyes_h": 0.35,
     "neck_rows": [-0.2, 0.1], "hair_top_min_px": 12, "long_hair": 0.8}


def _spans(pm, y0, y1):
    return {y: F.row_span(pm, y) for y in range(max(0, int(y0)), min(pm.shape[0], int(y1)))}


def calibrate(rgb, k=None):
    """calib dict for one canvas (rgb uint8, 1100 x 550 normally)."""
    k = {**K, **(k or {})}
    H, W = rgb.shape[:2]
    lm = F.landmarks(rgb)
    if lm is None:
        raise ValueError("no face on the canvas")
    g = F.geometry(lm)
    pm, _seg, _res, _share = F.person(rgb)
    fh, chin, top10 = g["face_h"], g["chin_y"], g["forehead_y"]
    ys = np.nonzero(pm.any(1))[0]
    hair_top = int(ys.min())
    head = {y: s for y, s in _spans(pm, hair_top, chin - 0.25 * fh).items() if s}
    widths = {y: s[1] - s[0] for y, s in head.items()}
    yw = max(widths, key=widths.get)
    hhw = widths[yw] / 2.0
    cx = (min(s[0] for s in head.values()) + max(s[1] for s in head.values())) / 2.0  # the head's full extent
    # the neck: the narrowest silhouette row around the chin
    nr = {y: s for y, s in _spans(pm, chin + k["neck_rows"][0] * fh, chin + k["neck_rows"][1] * fh).items() if s}
    yn = min(nr, key=lambda y: nr[y][1] - nr[y][0])
    nw = nr[yn][1] - nr[yn][0]
    ncx = (nr[yn][0] + nr[yn][1]) / 2.0
    long_hair = nw / 2.0 > k["long_hair"] * hhw
    # where the shoulders begin (3x the neck) and where they first widen (1.5x)
    below = {y: s for y, s in _spans(pm, chin, H).items() if s}

    def first_y(mult):
        prev = None
        for y in sorted(below):
            wy = below[y][1] - below[y][0]
            if wy >= mult * nw:
                if prev is None:
                    return float(y)
                pw = below[prev][1] - below[prev][0]
                return float(prev + (mult * nw - pw) / max(1e-6, wy - pw) * (y - prev))
            prev = y
        return float(H)
    neck_y = min(max(first_y(k["neck_grow"]), chin + k["neck_y"][0] * fh), chin + k["neck_y"][1] * fh)
    widen_y = first_y(1.5)
    s0 = top10 + k["shoulder_y"][0] * fh
    s1 = min(top10 + k["shoulder_y"][1] * fh, widen_y - k["shoulder_gap_px"])
    s0 = min(s0, s1 - 20)
    xh = k["x_half"] * hhw
    em = g["eye_mid"]
    ed = g["eye_dist"]
    r = lambda v: int(round(v))  # noqa: E731
    calib = {
        "head": {"type": "head", "x": [r(cx - xh), r(cx + xh)], "feather": r(k["feather"] * hhw), "chin_y": r(chin),
                 "neck_y": r(neck_y), "neck_x": [r(ncx - k["neck_w"] * nw / 2), r(ncx + k["neck_w"] * nw / 2)],
                 "neck_feather": r(k["neck_feather"] * fh), "shoulder_y": [r(s0), r(s1)],
                 "center": [r(cx), r(em[1] + k["center_dy"] * fh)]},
        "eyes": [r(cx - k["eyes_w"] * ed), r(em[1] - k["eyes_h"] * ed), r(cx + k["eyes_w"] * ed),
                 r(em[1] + k["eyes_h"] * ed)],
        "head_box": {"head_cx": int(round(cx / 2) * 2), "head_h": int(H // 2 * 2)},
        "measures": {"face_h": round(fh, 1), "forehead_y": round(top10, 1), "chin_y": round(chin, 1),
                     "head_half_w": hhw, "head_widest_y": int(yw), "head_cx": round(cx, 1), "hair_top": hair_top,
                     "neck_w": int(nw), "neck_row": int(yn), "neck_cx": round(ncx, 1), "shoulders_widen_y": round(widen_y, 1),
                     "eye_mid": [round(v, 1) for v in em], "eye_dist": round(ed, 1), "canvas": [W, H]},
        "flags": [],
    }
    if hair_top < k["hair_top_min_px"]:
        calib["flags"].append(f"hair_top {hair_top} px: the hair nearly touches the canvas top (warp border)")
    if long_hair:
        calib["flags"].append(f"hair_below_chin: neck {nw} px vs head {int(2 * hhw)} px; the neck column follows it, "
                              "so the shoulders under it move with the head (check the hair-tear crops)")
    hb = calib["head"]
    if hb["x"][0] - hb["feather"] < 0 or hb["x"][1] + hb["feather"] > W:
        calib["flags"].append("head band + feather reaches the canvas side")
    return calib, {"rgb": rgb, "pm": pm, "lm": lm}


def mask_preview(rgb, calib):
    """The canvas with the warp weight (red) and the eye region (green box) over it."""
    import cv2
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "hyb"))
    import livemotion
    H, W = rgb.shape[:2]
    m = livemotion.head_mask(H, W, calib["head"])
    out = rgb.astype(np.float32)
    out[..., 0] = out[..., 0] * (1 - 0.45 * m) + 255 * 0.45 * m
    out = out.round().astype(np.uint8)
    x0, y0, x1, y1 = calib["eyes"]
    cv2.rectangle(out, (x0, y0), (x1, y1), (0, 220, 0), 2)
    cv2.circle(out, tuple(calib["head"]["center"]), 4, (255, 255, 0), -1)
    hb = calib["head_box"]
    w2 = int(round(1.15 * hb["head_h"] / 2)) * 2
    xa = max(0, hb["head_cx"] - w2 // 2)
    cv2.rectangle(out, (xa, 0), (min(W - 1, xa + w2), hb["head_h"] - 1), (255, 255, 255), 1)
    return out


def run(canvas, out_dir):
    from PIL import Image
    od = Path(out_dir)
    od.mkdir(parents=True, exist_ok=True)
    rgb = F.load_rgb(canvas)
    calib, _ = calibrate(rgb)
    (od / "calib.json").write_text(json.dumps(calib, indent=1))
    Image.fromarray(mask_preview(rgb, calib)).save(od / "mask.jpg", quality=88)
    return calib


if __name__ == "__main__":
    c = run(sys.argv[1], sys.argv[2])
    print("CALIB " + json.dumps({k: c[k] for k in ("head", "eyes", "head_box", "flags")}))
