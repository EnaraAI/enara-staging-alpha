"""Waist-up start frame v2 (5 Dec, owner fix list): local CPU, from the same inputs as v1 (real portrait + the aligned
Qwen edit ext_plus_s14).

  - photo -> edit transition along an optimal seam (where the two agree) with a 3 px blend, not a 24 px band
    (v1's soft left lapel was the wide blend of two slightly different lapels);
  - the person is cut out of its wall with a colour-difference matte in a thin edge band and composited onto ONE
    clean plate (linear wall fit + matched grain) with edge decontamination: out = I + (1 - a) (plate - local wall),
    so no light fringe and no photo / edit wall patches;
  - the generation window is 1280 x 1088 (192 px more room on the LEFT for a pointing hand); the person keeps
    its canvas position (window X0 388, was 580).

    python avatar-hybrid/tools/avbody_start_v2.py <edit_raw.jpg> <out_dir>
"""
import json
import os
import sys

import cv2
import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, binary_erosion, binary_fill_holes, distance_transform_edt

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
from hyb import avbody as ab  # noqa: E402

RAW, OUT = sys.argv[1], sys.argv[2]
X0_V1, X0_V2, WW = 580, 388, 1280
SH = X0_V1 - X0_V2  # the v1 window sits at x = SH inside the v2 window
WS = ab.WS
os.makedirs(OUT, exist_ok=True)

# ---------------------------------------------------------------- v1 steps: placed photo, aligned + tone-fitted edit
por = np.asarray(Image.open(HERE + '/inputs/teacher_m2_portrait.jpg').convert('RGB'))
wallc = np.median(np.concatenate([por[:100, :100].reshape(-1, 3), por[:100, -100:].reshape(-1, 3)]), 0)
mat = ((np.abs(por.astype(float) - wallc).sum(2) > 40) * 255).astype(np.uint8)
pre, known, alpha, c, rect, sig = ab.place(por, mat)
x0, y0, x1, y1 = rect


def edges(im, s=2):
    g = cv2.GaussianBlur(cv2.cvtColor(im.astype(np.uint8), cv2.COLOR_RGB2GRAY).astype(np.float32), (0, 0), s)
    return np.hypot(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))


ed = cv2.cvtColor(cv2.imread(RAW), cv2.COLOR_BGR2RGB)
T = edges(pre)[20:640, 320:880]
E2 = edges(ed)
best = None
for s_ in np.arange(0.85, 1.35, 0.01):
    E2s = cv2.resize(E2, None, fx=s_, fy=s_)
    if E2s.shape[0] < T.shape[0] or E2s.shape[1] < T.shape[1]:
        continue
    r = cv2.matchTemplate(E2s, T, cv2.TM_CCOEFF_NORMED)
    _, v, _, loc = cv2.minMaxLoc(r)
    if best is None or v > best[0]:
        best = (v, s_, loc)
v, s_, (lx, ly) = best
raw = cv2.warpAffine(ed, np.float32([[s_, 0, 320 - lx], [0, s_, 20 - ly]]), (WS, WS), flags=cv2.INTER_LANCZOS4,
                     borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
pm = alpha > 0.5
pm = binary_fill_holes(binary_dilation(binary_erosion(pm, iterations=2), iterations=4))
n, lab, st, _ = cv2.connectedComponentsWithStats(pm.astype(np.uint8))
pm = lab == 1 + np.argmax(st[1:, cv2.CC_STAT_AREA])
KEEP_Y = 600
YY = np.arange(WS)[:, None]
band = pm & (YY >= KEEP_Y - 90) & (YY < KEEP_Y)
bb = binary_dilation(pm, iterations=6) & (YY >= KEEP_Y - 120) & (YY < KEEP_Y + 20)
Ep = edges(pre, 1.5)
best = (1e18, 1, 0, 0)
cx, cy = (x0 + x1) / 2, KEEP_Y
for sc in np.arange(0.97, 1.031, 0.005):
    for dx in range(-8, 9, 2):
        for dy in range(-8, 9, 2):
            M = np.float32([[sc, 0, (1 - sc) * cx + dx], [0, sc, (1 - sc) * cy + dy]])
            w = cv2.warpAffine(raw, M, (WS, WS), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
            vv = float(np.abs(edges(w, 1.5) - Ep)[bb].mean())
            if vv < best[0]:
                best = (vv, sc, dx, dy)
_, sc, dx, dy = best
M = np.float32([[sc, 0, (1 - sc) * cx + dx], [0, sc, (1 - sc) * cy + dy]])
raw = cv2.warpAffine(raw, M, (WS, WS), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE)


def person_mask(img):
    """Not-wall: flood fill of the wall from the window's top / side corners (follows smooth wall gradients)."""
    sm = cv2.GaussianBlur(np.clip(img, 0, 255).astype(np.uint8), (0, 0), 1.5)
    H, W = sm.shape[:2]
    ff = np.zeros((H + 2, W + 2), np.uint8)
    for sx, sy in ((2, 2), (W - 3, 2), (2, H - 3), (W - 3, H - 3), (W // 2, 2), (2, H // 2), (W - 3, H // 2)):
        if ff[sy + 1, sx + 1] == 0:
            cv2.floodFill(sm.copy(), ff, (sx, sy), 0, (2, 2, 2), (2, 2, 2), 4 | cv2.FLOODFILL_MASK_ONLY | (255 << 8))
    p = binary_fill_holes(ff[1:-1, 1:-1] == 0)
    n, lab, st, _ = cv2.connectedComponentsWithStats(p.astype(np.uint8))
    return lab == 1 + np.argmax(st[1:, cv2.CC_STAT_AREA]) if n > 1 else p


person_raw = person_mask(raw)
rp = cv2.GaussianBlur(binary_dilation(person_raw, iterations=3).astype(np.float32), (0, 0), 3)[..., None]
raw0 = raw.copy()
gain = {}
# per-channel cubic tone curve of the edit to the real photo on the overlap (person, rows 430..700): a linear fit
# was dominated by the dark jacket and left the light T-shirt ~20 levels too dark
tb = pm & person_raw & (YY >= 430) & (YY < 700)
tb &= cv2.GaussianBlur(np.abs(pre - raw).sum(2), (0, 0), 2) < 60  # aligned pixels only
for ch in range(3):
    xv = raw[..., ch][tb] / 255.0
    A = np.c_[xv ** 3, xv ** 2, xv, np.ones_like(xv)]
    co = np.linalg.lstsq(A, pre[..., ch][tb], rcond=None)[0]
    xr = raw[..., ch] / 255.0
    raw[..., ch] = co[0] * xr ** 3 + co[1] * xr ** 2 + co[2] * xr + co[3]
    gain[ch] = [round(float(v), 2) for v in co]
raw = raw0 * (1 - rp) + raw * rp

# ---------------------------------------------------------------- seam: photo above, edit below, where they agree
YA, YB = 430, 660
diff = cv2.GaussianBlur(np.abs(pre - raw).sum(2), (0, 0), 2.0)
xs = np.arange(x0 + 2, x1 - 2)
cost = diff[YA:YB, xs[0]:xs[-1] + 1].astype(np.float64)
cost += 0.02 * (np.arange(YA, YB)[:, None] - YA)  # slight preference to keep more of the real photo (higher seam)
acc = cost.copy()
back = np.zeros(acc.shape, np.int8)
for j in range(1, acc.shape[1]):
    prev = acc[:, j - 1]
    cand = np.stack([np.r_[np.inf, prev[:-1]], prev, np.r_[prev[1:], np.inf]])  # from y-1, y, y+1
    k = np.argmin(cand, 0)
    acc[:, j] += cand[k, np.arange(len(prev))]
    back[:, j] = k - 1
seam = np.zeros(acc.shape[1], int)
seam[-1] = int(np.argmin(acc[:, -1]))
for j in range(acc.shape[1] - 1, 0, -1):
    seam[j - 1] = seam[j] + back[seam[j], j]
seam_y = np.full(WS, KEEP_Y)
seam_y[xs] = seam + YA
seam_y = np.round(cv2.GaussianBlur(seam_y.astype(np.float32)[None], (0, 0), 3)[0]).astype(int)
keep = (YY < seam_y[None, :]).astype(np.float32)
keep[:, :x0 + 2] = 0
keep[:, x1 - 2:] = 0
keep = cv2.GaussianBlur(keep, (0, 0), 3)
xx = np.arange(WS)[None, :]
keep *= np.clip((xx - x0) / 50, 0, 1) * np.clip((x1 - xx) / 50, 0, 1)
comb = pre * keep[..., None] + raw * (1 - keep[..., None])
seam_diff = float(diff[seam_y[xs], xs].mean())

# ---------------------------------------------------------------- one clean wall plate (canvas coordinates)
person = person_mask(comb)
far = distance_transform_edt(~person) > 30  # the wall away from the person (no contact shadow / fringe)
far[:, :8] = far[:, -8:] = False
cw = ab.wall_fit(comb, far, ox=X0_V1)
gsig = ab.grain_std(pre, binary_erosion((known > 0) & (alpha < 0.02), iterations=12))
plate = ab.plate(cw, gsig)  # 1920 x 1088 canvas, static grain

# ---------------------------------------------------------------- matte + decontaminated composite onto the plate
I = comb.astype(np.float32)
fg = binary_erosion(person, iterations=3)
bgm = ~binary_dilation(person, iterations=4)
edge_band = ~fg & ~bgm


def nconv(img, m, s):
    w = cv2.GaussianBlur(m.astype(np.float32), (0, 0), s)
    v = cv2.GaussianBlur(img * m[..., None], (0, 0), s)
    return v / np.maximum(w, 1e-4)[..., None], w


B, wb = nconv(I, bgm, 4)  # the local wall right next to the person (with the photo's contact shade)
F, wf = nconv(I, fg, 3)
d = F - B
den = (d * d).sum(2)
a = np.clip(((I - B) * d).sum(2) / np.maximum(den, 1e-3), 0, 1)
soft = cv2.GaussianBlur(person.astype(np.float32), (0, 0), 1.0)
a = np.where(den < 25 ** 2, soft, a)  # too little contrast against the wall: a 1 px soft binary edge
a = np.where(fg, 1.0, np.where(bgm, 0.0, a)).astype(np.float32)
P = plate[:, X0_V1:X0_V1 + WS]
dec = I + (1 - a[..., None]) * (P - B)  # decontaminated: the local wall swapped for the plate
# the edit's silhouette is a soft ~5 px ramp that reads as a grey outline on a flat wall: contract it to ~2 px there
# (a' = smoothstep, colour = local foreground); the real photo's edges (hair) keep their own alpha
ac = np.clip((a - 0.3) / 0.4, 0, 1)
ac = ac * ac * (3 - 2 * ac)
crisp = ac[..., None] * F + (1 - ac[..., None]) * P
wk = np.clip(keep, 0, 1)[..., None]
edge_px = dec * wk + crisp * (1 - wk)
win1 = np.where(edge_band[..., None], edge_px, np.where(fg[..., None], I, P))

# ---------------------------------------------------------------- sharpness on the generated body, then the v2 window
gen = 1 - keep
before = ab.sharp_report(np.clip(win1, 0, 255).astype(np.uint8), gen)
final1, steps = ab.match_sharp(np.clip(win1, 0, 255), gen * a, sig, 1.3)  # body grain only on the person
after = ab.sharp_report(final1, gen)
win2 = plate[:, X0_V2:X0_V2 + WW].copy()
win2[:, SH:SH + WS] = final1
win2 = np.clip(win2, 0, 255).astype(np.uint8)
canvas = plate.copy()
canvas[:, X0_V2:X0_V2 + WW] = win2
f1080 = np.clip(canvas[4:1084], 0, 255).astype(np.uint8)

Image.fromarray(win2).save(HERE + '/inputs/avbody_start_v2.png')
json.dump({"c": cw.tolist(), "sigma": gsig, "x0": X0_V2, "ww": WW, "wh": WS},
          open(HERE + '/inputs/avbody_start_v2_plate.json', 'w'))
Image.fromarray(f1080).save(OUT + '/start_frame_v2_1080.png')
big = lambda im: cv2.resize(im, None, fx=2, fy=2, interpolation=cv2.INTER_NEAREST)  # noqa: E731
z = lambda im, ox: np.concatenate([big(im[0:200, ox + 430:ox + 720]), big(im[350:550, ox + 180:ox + 470])], 1)  # noqa
Image.fromarray(np.concatenate([z(np.asarray(Image.open(HERE + '/inputs/avbody_start.png')), 0), z(win2, SH)], 0)
                ).save(OUT + '/zoom_edges_v1_top_v2_bottom.png')
lap = lambda im: big(im[480:760, 380:660])  # noqa: E731
Image.fromarray(np.concatenate([lap(np.asarray(Image.open(HERE + '/inputs/avbody_start.png'))),
                                lap(win2[:, SH:SH + WS])], 1)).save(OUT + '/zoom_lapel_v1_left_v2_right.png')
# wall flatness: std of a large blur of the visible wall (patches), canvas rows
wall_all = ~binary_dilation(np.pad(person, ((0, 0), (X0_V1, 1920 - X0_V1 - WS))), iterations=10)
lo = cv2.GaussianBlur(canvas.astype(np.float32), (0, 0), 8) - ab.wall_render(cw)
flat = float(np.abs(lo[wall_all]).mean())
nums = {"align": [round(float(v), 3), round(float(s_), 3)], "refine": [round(float(sc), 3), dx, dy], "tone": gain,
        "seam_rows": [int(seam_y[xs].min()), int(seam_y[xs].max())], "seam_mean_absdiff": round(seam_diff, 1),
        "grain_sigma": round(gsig, 3), "wall_patch_mad_vs_plate": round(flat, 2), "before": before, "after": after,
        "steps": steps, "window": [WW, WS], "x0": X0_V2, "left_room_px": SH + int(np.nonzero(person.any(0))[0][0])}
json.dump(nums, open(OUT + '/start_frame_v2_numbers.json', 'w'), indent=1)
print(json.dumps(nums))
