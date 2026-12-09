"""Factory stage a (CPU, $0): check one teacher photo and make the two images the rest of the factory starts from.

  crop   544 x 704 head-and-shoulders crop: the START image of the generators (LongCat talking footage, Wan2.2 listening
         clip), the same framing as today's teacher's 480p head crop (start.png x 518..1062, y 0..704): face height
         (forehead landmark to chin) 243 px, head centre x 272, chin y 405.
  canvas 1100 x 550 live canvas (the HD head set at x1.25, as /work/livebody/hd*125): face height 201 px, head centre
         x 550, chin y 335, exactly where today's teacher sits, so the card's head window (632 x 550 around x 550),
         the MuseTalk face size and every calibrated number stay in today's range.
Both are one scale + shift of the photo (no warping of the face). Where the photo does not reach (a tight portrait),
the wall is filled from a fitted smooth wall model and clothes are extended from the photo's edge; how much was
filled is reported (a warning, or a fail when it would reach the head).

Checks (bars in teachers/_factory.json "photo"): one face; frontal (yaw, roll, pitch); face size; sharpness of the
face; plain background (wall residual and share); hair not cut by the photo's edge; eyes open; mouth closed.

  python factory/photo.py <photo> <out_dir>      -> check.json, crop.png, canvas.png, overlay.jpg
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import face as F  # noqa: E402

CANVAS_W, CANVAS_H = 1100, 550
CROP_W, CROP_H = 544, 704
# today's teacher, measured with face.py on factory/tests/fixtures/default_canvas.jpg (frame 0 of his HD x1.25 set)
CANVAS_REF = {"face_h": 200.8, "chin_y": 335.2, "cx": 550.0}
CROP_REF = {"face_h": 243.0, "chin_y": 405.0, "cx": 272.0}  # the same pose in start.png's own pixels (x0 518, y0 0)
BARS = {"min_score": 0.6, "second_face_max": 0.5, "yaw_max": 12.0, "roll_max": 8.0, "pitch": [0.30, 0.62],
        "face_h_min": 160.0, "face_h_good": 243.0, "sharp_min": 60.0, "wall_resid_max": 14.0, "wall_share_min": 0.15,
        "hair_margin_min": 0.04, "eye_open_min": 0.17, "mouth_open_max": 0.12, "fill_bottom_max": 0.6,
        "fill_window_warn": 0}


def head_cx(mask, g):
    """Head centre x: the mean centre of the silhouette rows from the forehead to a quarter face above the chin (hair and
    ears included); the ears' landmark midpoint if the silhouette is not usable there."""
    ys = np.arange(int(g["forehead_y"]), int(g["chin_y"] - 0.25 * g["face_h"]))
    cs = [sum(s) / 2 for s in (F.row_span(mask, y) for y in ys if 0 <= y < mask.shape[0]) if s]
    return float(np.median(cs)) if len(cs) > 5 else g["ears_mid_x"]


def transform(g, cx, ref):
    """(s, tx, ty): out = s * photo + t, so the face is ref["face_h"] tall, head centre at ref["cx"], chin at ref["chin_y"]."""
    s = ref["face_h"] / g["face_h"]
    return s, ref["cx"] - s * cx, ref["chin_y"] - s * g["chin_y"]


def place(rgb, pmask, bg, st, w, h):
    """The photo scaled + shifted into a w x h frame; outside the photo: the wall model, or the person's edge pixels
    extended (clothes cut by the photo's edge). Returns (image uint8, filled mask bool, filled-person mask bool)."""
    import cv2
    s, tx, ty = st
    M = np.float32([[s, 0, tx], [0, s, ty]])
    interp = cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC
    img = cv2.warpAffine(rgb, M, (w, h), flags=interp, borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
    valid = cv2.warpAffine(np.ones(rgb.shape[:2], np.float32), M, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)
    wall = cv2.warpAffine(bg, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    pers = cv2.warpAffine(pmask.astype(np.float32), M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) > 0.5
    # clothes are extended only straight down, under the photo's own width (a torso cut by the bottom edge);
    # everywhere else outside the photo is wall
    gy, gx = np.mgrid[0:h, 0:w]
    ph, pw = rgb.shape[:2]
    below = (gy >= ty + s * ph - 1) & (gx >= tx) & (gx < tx + s * pw)
    pers &= below
    fill = np.where(pers[..., None], img, wall)
    a = cv2.GaussianBlur(np.clip(valid, 0, 1), (0, 0), 6)[..., None]
    a = np.where(valid[..., None] > 0.999, 1.0, a * (valid[..., None] > 0.5))
    out = img * a + fill * (1 - a)
    filled = valid < 0.5
    return np.clip(out, 0, 255).round().astype(np.uint8), filled, filled & pers


def check(rgb, bars=None):
    """All stage-a measures and verdicts for one photo (rgb uint8). Returns (report dict, work dict)."""
    import cv2
    B = {**BARS, **(bars or {})}
    h, w = rgb.shape[:2]
    rep = {"size": [w, h], "checks": {}, "warnings": []}
    C = rep["checks"]

    def put(name, value, ok, bar, warn=False):
        C[name] = {"value": value, "bar": bar, "ok": bool(ok)}
        if not ok and warn:
            C[name]["warn_only"] = True
            rep["warnings"].append(name)

    fs = F.faces(rgb)
    put("one_face", [round(s, 3) for s, _ in fs[:3]],
        len(fs) >= 1 and fs[0][0] >= B["min_score"] and (len(fs) < 2 or fs[1][0] < B["second_face_max"]),
        f"best >= {B['min_score']}, second < {B['second_face_max']}")
    lm = F.landmarks(rgb)
    if lm is None:
        put("landmarks", None, False, "FaceMesh finds the face")
        rep["ok"] = False
        return rep, {}
    g = F.geometry(lm)
    yaw, pitch, roll = F.pose(lm)
    put("yaw_deg", yaw, abs(yaw) <= B["yaw_max"], f"|yaw| <= {B['yaw_max']}")
    put("roll_deg", roll, abs(roll) <= B["roll_max"], f"|roll| <= {B['roll_max']}")
    put("pitch", pitch, B["pitch"][0] <= pitch <= B["pitch"][1], f"{B['pitch'][0]}..{B['pitch'][1]}")
    put("face_h_px", round(g["face_h"], 1), g["face_h"] >= B["face_h_min"], f">= {B['face_h_min']}")
    put("face_h_good", round(g["face_h"], 1), g["face_h"] >= B["face_h_good"],
        f">= {B['face_h_good']} (the crop is not upscaled)", warn=True)
    # sharpness: Laplacian variance of the face at a fixed face height of 200 px (grey)
    x0, y0, x1, y1 = [int(round(v)) for v in g["oval_box"]]
    k = 200.0 / g["face_h"]
    fc = cv2.cvtColor(rgb[max(0, y0):y1, max(0, x0):x1], cv2.COLOR_RGB2GRAY)
    fc = cv2.resize(fc, (max(8, int(fc.shape[1] * k)), max(8, int(fc.shape[0] * k))), interpolation=cv2.INTER_AREA)
    sharp = float(cv2.Laplacian(fc, cv2.CV_64F).var())
    put("sharpness", round(sharp, 1), sharp >= B["sharp_min"], f">= {B['sharp_min']} (Laplacian var, face at 200 px)")
    pm, seg, res, share = F.person(rgb)
    put("wall_residual", round(float(res.max()), 2), res.max() <= B["wall_resid_max"],
        f"<= {B['wall_resid_max']} (plain wall: grey levels off a smooth fit)")
    put("wall_share", round(share, 3), share >= B["wall_share_min"], f">= {B['wall_share_min']}")
    ys = np.nonzero(pm.any(1))[0]
    top = int(ys.min()) if len(ys) else 0
    put("hair_top_margin", round(top / g["face_h"], 3), top >= B["hair_margin_min"] * g["face_h"],
        f">= {B['hair_margin_min']} face heights of wall above the hair")
    head_rows = [F.row_span(pm, y) for y in range(top, int(g["chin_y"] - 0.2 * g["face_h"]))]
    touch = any(s and (s[0] <= 0 or s[1] >= w - 1) for s in head_rows)
    put("head_inside", not touch, not touch, "hair / head never touches the photo's sides")
    ear = lambda a, b, c, d: float(np.linalg.norm(lm[a] - lm[b]) / max(1.0, np.linalg.norm(lm[c] - lm[d])))  # noqa: E731
    eye_open = min(ear(159, 145, 33, 133), ear(386, 374, 362, 263))
    put("eyes_open", round(eye_open, 3), eye_open >= B["eye_open_min"], f">= {B['eye_open_min']} (lid gap / eye width)")
    mo = ear(13, 14, 61, 291)
    put("mouth_closed", round(mo, 3), mo <= B["mouth_open_max"], f"<= {B['mouth_open_max']} (lip gap / mouth width)",
        warn=True)
    cx = head_cx(pm, g)
    bg, _, _ = F.bg_model(rgb, seg)
    out = {}
    for name, ref, (ow, oh) in (("canvas", CANVAS_REF, (CANVAS_W, CANVAS_H)), ("crop", CROP_REF, (CROP_W, CROP_H))):
        st = transform(g, cx, ref)
        img, filled, fp = place(rgb, pm, bg, st, ow, oh)
        out[name] = {"img": img, "st": st, "filled": filled}
        rep[name] = {"scale": round(st[0], 5), "tx": round(st[1], 2), "ty": round(st[2], 2), "size": [ow, oh],
                     "filled_share": round(float(filled.mean()), 4), "filled_person_px": int(fp.sum())}
    # the canvas the students see: the card's head window (632 x 550 around the head) must come from the photo
    cv_f = out["canvas"]["filled"]
    win = cv_f[:, 234:866]
    rows = np.nonzero(win.any(1))[0]
    bottom = int((~cv_f[:, 550]).sum()) if cv_f[:, 550].any() else CANVAS_H  # photo rows reaching down the centre
    fill_bottom = (CANVAS_H - bottom) / CANVAS_REF["face_h"]
    head_fill = bool(cv_f[: int(CANVAS_REF["chin_y"]), 385:716].any())
    put("canvas_head_from_photo", not head_fill, not head_fill, "the head band (x 385..715 above the chin) is photo, not fill")
    put("canvas_fill_bottom", round(fill_bottom, 3), fill_bottom <= B["fill_bottom_max"],
        f"<= {B['fill_bottom_max']} face heights extended under the photo")
    put("canvas_window_filled_px", int(win.sum()), int(win.sum()) <= B["fill_window_warn"],
        "0 (a wider photo with more shoulders is better)", warn=True)
    rep["window_fill_rows"] = [int(rows.min()), int(rows.max())] if len(rows) else None
    rep["pose"] = {"yaw_deg": yaw, "pitch": pitch, "roll_deg": roll}
    rep["geometry"] = {k: (round(v, 2) if isinstance(v, float) else [round(x, 2) for x in v]) for k, v in g.items()}
    rep["head_cx"] = round(cx, 2)
    rep["ok"] = all(c["ok"] or c.get("warn_only") for c in C.values())
    rep["failed"] = [k for k, c in C.items() if not c["ok"] and not c.get("warn_only")]
    return rep, {"rgb": rgb, "lm": lm, "pm": pm, **out}


def overlay(work, rep):
    """A small picture of what the check saw: landmarks, silhouette outline, and the two output frames."""
    import cv2
    rgb = work["rgb"].copy()
    cnt, _ = cv2.findContours(work["pm"].astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    cv2.drawContours(rgb, cnt, -1, (0, 200, 255), 2)
    for x, y in work["lm"][::4]:
        cv2.circle(rgb, (int(x), int(y)), 1, (255, 40, 40), -1)
    for name, col in (("canvas", (40, 220, 40)), ("crop", (240, 200, 0))):
        s, tx, ty = work[name]["st"]
        ow, oh = rep[name]["size"]
        p0 = (int((0 - tx) / s), int((0 - ty) / s))
        p1 = (int((ow - tx) / s), int((oh - ty) / s))
        cv2.rectangle(rgb, p0, p1, col, 2)
    k = 900.0 / max(rgb.shape[:2])
    return cv2.resize(rgb, (int(rgb.shape[1] * k), int(rgb.shape[0] * k)), interpolation=cv2.INTER_AREA) if k < 1 else rgb


def run(photo, out_dir, bars=None):
    from PIL import Image
    od = Path(out_dir)
    od.mkdir(parents=True, exist_ok=True)
    rgb = F.load_rgb(photo)
    rep, work = check(rgb, bars)
    rep["photo"] = str(photo)
    if work.get("canvas"):
        Image.fromarray(work["canvas"]["img"]).save(od / "canvas.png")
        Image.fromarray(work["crop"]["img"]).save(od / "crop.png")
        Image.fromarray(overlay(work, rep)).save(od / "overlay.jpg", quality=88)
    (od / "check.json").write_text(json.dumps(rep, indent=1))
    return rep


if __name__ == "__main__":
    r = run(sys.argv[1], sys.argv[2])
    print("PHOTO_CHECK " + json.dumps({"ok": r["ok"], "failed": r.get("failed"), "warnings": r["warnings"],
                                       "checks": {k: v["value"] for k, v in r["checks"].items()}}))
    raise SystemExit(0 if r["ok"] else 1)
