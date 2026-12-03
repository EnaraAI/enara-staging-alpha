"""Fixed geometry of the hybrid shot (same framing as v4: avatar-assembly, scene v3 + full-board display).

Frame: 1920x1080, the classroom plate cropped [7, 0, 1657, 928] and scaled to the frame (as v4).
The teacher (m2) stands right of the whiteboard: centre x ~1650 px, head top ~240 px, feet ~992 px (measured on v4).
Video clips are generated in a fixed window around the teacher (WIN, in frame px) at GEN_W x GEN_H (scale ~1.2),
so the face gets ~20% more pixels than the final frame; the rest of the frame is the static plate.
Board convention (motion json / board spec): u, v in 0..1 of the full plate whiteboard 2.8144 x 1.1729 m.
"""
FRAME_W, FRAME_H = 1920, 1080
PLATE_CROP = (7, 0, 1657, 928)
WIN = (1180, 176, 692, 904)  # x0, y0, w, h in the 1080p frame; y0 + h = 1080
GEN_W, GEN_H = 832, 1088
SX, SY = GEN_W / WIN[2], GEN_H / WIN[3]
TEACHER = {"cx": 1650, "top": 240, "feet": 992}  # frame px (v4)

# board uv -> frame px (pinhole camera of v4: eye (-0.7945, 1.1435, 5.7928), yfov 29.395 deg, wall z = 0.03)
BOARD = {"center": (-0.671, 1.4562), "width": 2.8144, "height": 1.1729}
CAM = {"x": -0.7945, "y": 1.1435, "dist": 5.7928 - 0.03, "yfov": 29.395}


def px_per_m():
    import math
    return (FRAME_H / 2) / (CAM["dist"] * math.tan(math.radians(CAM["yfov"] / 2)))


def board_rect_px():
    """Board inner rect in frame px: x0, y0, x1, y1."""
    k = px_per_m()
    cx = FRAME_W / 2 + (BOARD["center"][0] - CAM["x"]) * k
    cy = FRAME_H / 2 - (BOARD["center"][1] - CAM["y"]) * k
    hw, hh = BOARD["width"] / 2 * k, BOARD["height"] / 2 * k
    return cx - hw, cy - hh, cx + hw, cy + hh


def uv_to_px(u, v):
    x0, y0, x1, y1 = board_rect_px()
    return x0 + u * (x1 - x0), y0 + v * (y1 - y0)


def frame_to_gen(x, y):
    return (x - WIN[0]) * SX, (y - WIN[1]) * SY


def gen_to_frame(x, y):
    return x / SX + WIN[0], y / SY + WIN[1]


def plate_frame(path):
    """The plate as the 1920x1080 background (PIL RGB)."""
    from PIL import Image
    return Image.open(path).convert("RGB").crop(PLATE_CROP).resize((FRAME_W, FRAME_H), Image.LANCZOS)


def plate_window(path):
    """The plate inside the generation window at generation size (PIL RGB)."""
    from PIL import Image
    x0, y0, w, h = WIN
    return plate_frame(path).crop((x0, y0, x0 + w, y0 + h)).resize((GEN_W, GEN_H), Image.LANCZOS)


# ------------------------------------------------------------------------------------------------ MEDIUM shot
# A virtual 2.7x zoom of the wide frame around the teacher's upper body (cut, not a camera move): the wide-frame
# rect MCROP is scaled to 1920x1080. Face (brow-chin) ~ 210 px. The board's right half stays in view on the left.
MZ = 2.7
MCROP = (1179, 187, 1890, 587)  # wide-frame px (x0, y0, x1, y1), 711 x 400 (16:9); face (brow-chin) ~ 210 px
MWIN = (856, 0, 832, 1080)  # MEDIUM-frame px: generation window, ~1:1 (832 x 1088 generated)
MSX, MSY = GEN_W / MWIN[2], GEN_H / MWIN[3]


def wide_to_medium(x, y):
    return (x - MCROP[0]) * MZ, (y - MCROP[1]) * MZ


def medium_from_wide(img):
    """PIL wide 1920x1080 -> the MEDIUM 1920x1080 view."""
    from PIL import Image
    return img.crop(MCROP).resize((FRAME_W, FRAME_H), Image.LANCZOS)


def medium_board_rect_px():
    x0, y0, x1, y1 = board_rect_px()
    a, b = wide_to_medium(x0, y0)
    c, d = wide_to_medium(x1, y1)
    return a, b, c, d
