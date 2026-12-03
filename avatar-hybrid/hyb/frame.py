"""Start frame: m2 cut out of the Gemini full-body photo, placed in the plate window at v4's position and size,
then harmonised (pose + light + shadow) by an open image-edit model; then pasted back into the 1080p plate."""
import numpy as np
from PIL import Image, ImageFilter

from . import geo


def place_person(bg, person_rgb, alpha):
    """bg: PIL (GEN_W x GEN_H) plate window. person_rgb (H, W, 3), alpha (H, W) uint8 of the source photo.
    Scales the person so head-top to soles matches v4 and puts the feet at v4's floor point. Returns composite
    (PIL), placed alpha (np float 0..1) and the placement."""
    ys, xs = np.nonzero(alpha > 128)
    top, bot = ys.min(), ys.max()
    cx_src = float(np.median(xs[ys < top + (bot - top) * 0.15]))  # head/neck centre column
    h_target = (geo.TEACHER["feet"] - geo.TEACHER["top"]) * geo.SY
    s = h_target / (bot - top)
    cx, feet = geo.frame_to_gen(geo.TEACHER["cx"], geo.TEACHER["feet"])
    H, W = alpha.shape
    nw, nh = int(round(W * s)), int(round(H * s))
    p = Image.fromarray(person_rgb).resize((nw, nh), Image.LANCZOS)
    a = Image.fromarray(alpha).resize((nw, nh), Image.LANCZOS)
    ox, oy = int(round(cx - cx_src * s)), int(round(feet - bot * s))
    comp = bg.copy()
    # soft contact shadow under the feet (darken the floor a little) before pasting the person
    sh = Image.new("L", bg.size, 0)
    from PIL import ImageDraw
    d = ImageDraw.Draw(sh)
    fw = 0.30 * nh * 0.45
    d.ellipse([cx - fw, feet - 0.018 * nh, cx + fw * 1.1, feet + 0.022 * nh], fill=110)
    sh = sh.filter(ImageFilter.GaussianBlur(9))
    arr = np.asarray(comp).astype(np.float32) * (1 - np.asarray(sh, np.float32)[..., None] / 255 * 0.45)
    comp = Image.fromarray(arr.clip(0, 255).astype(np.uint8))
    comp.paste(p, (ox, oy), a)
    full_a = np.zeros((bg.size[1], bg.size[0]), np.float32)
    big = np.asarray(a, np.float32) / 255
    x0, y0 = max(ox, 0), max(oy, 0)
    x1, y1 = min(ox + nw, bg.size[0]), min(oy + nh, bg.size[1])
    full_a[y0:y1, x0:x1] = big[y0 - oy:y1 - oy, x0 - ox:x1 - ox]
    return comp, full_a, {"scale": s, "offset": [ox, oy], "cx": cx, "feet": feet}


def feather_window(feather=28):
    """Alpha (h, w) for pasting the generation window back into the frame: soft left/top/right edges."""
    x0, y0, w, h = geo.WIN
    a = np.ones((h, w), np.float32)
    r = np.clip(np.arange(w) / feather, 0, 1)
    a *= r[None, :]
    if x0 + w < geo.FRAME_W:
        a *= r[::-1][None, :]
    a *= np.clip(np.arange(h) / feather, 0, 1)[:, None]
    return a


def to_frame(plate_frame, win_img, feather=28):
    """Paste a generation-window image (GEN_W x GEN_H, PIL or array) into the 1080p plate (PIL)."""
    x0, y0, w, h = geo.WIN
    win = win_img if isinstance(win_img, Image.Image) else Image.fromarray(win_img)
    win = np.asarray(win.resize((w, h), Image.LANCZOS), np.float32)
    out = np.asarray(plate_frame, np.float32).copy()
    a = feather_window(feather)[..., None]
    out[y0:y0 + h, x0:x0 + w] = out[y0:y0 + h, x0:x0 + w] * (1 - a) + win * a
    return Image.fromarray(out.clip(0, 255).astype(np.uint8))


def bg_shift(a, b, mask):
    """Sub-pixel translation and mean abs difference between two images outside mask (background agreement)."""
    import cv2
    ga = cv2.cvtColor(np.asarray(a), cv2.COLOR_RGB2GRAY).astype(np.float32)
    gb = cv2.cvtColor(np.asarray(b), cv2.COLOR_RGB2GRAY).astype(np.float32)
    keep = (mask < 0.05).astype(np.float32)
    win = cv2.createHanningWindow(ga.shape[::-1], cv2.CV_32F) * keep
    (dx, dy), resp = cv2.phaseCorrelate(ga * keep, gb * keep, win)
    mad = float(np.abs(np.asarray(a, np.float32) - np.asarray(b, np.float32)).mean(2)[keep > 0].mean())
    return {"dx": round(dx, 2), "dy": round(dy, 2), "bg_mad": round(mad, 2)}


def replate(bg, edit, a_edit, feet_y, cx, h_person):
    """The edited person (matte) + its floor shadow on the exact plate: the plate stays pixel-identical outside the
    person and the shadow zone, so the window pastes back into the frame without a tone step."""
    import cv2
    bgf = np.asarray(bg, np.float32)
    ed = np.asarray(edit, np.float32)
    lb, le = bgf.mean(2) + 1, ed.mean(2) + 1
    far = cv2.dilate((a_edit > 0.05).astype(np.uint8), np.ones((61, 61), np.uint8)) == 0
    gain = float(np.median((le / lb)[far]))
    ratio = np.clip(le / (lb * gain), 0.35, 1.0)
    H, W = a_edit.shape
    yy, xx = np.mgrid[0:H, 0:W]
    zone = (np.abs(xx - cx) < 0.32 * h_person) & (yy > feet_y - 0.10 * h_person) & (yy < feet_y + 0.06 * h_person)
    zone = cv2.GaussianBlur(zone.astype(np.float32), (0, 0), 12)
    shade = 1 - (1 - cv2.GaussianBlur(ratio, (0, 0), 3)) * zone
    out = bgf * shade[..., None]
    a = cv2.GaussianBlur(a_edit.astype(np.float32), (0, 0), 0.8)[..., None]
    out = out * (1 - a) + ed * a
    return Image.fromarray(out.clip(0, 255).astype(np.uint8)), gain
