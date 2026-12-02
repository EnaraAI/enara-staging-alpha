"""Chroma-key matte for the Wan clips (plain grey studio background, fixed camera). Our own code: numpy + scipy.

The background is a smooth grey vignette, so it is modelled per clip as a low-order colour surface fitted to
pixels that are always background (top band and the upper side strips), with robust re-fitting. A pixel is
foreground when it differs from that surface in chroma, or is clearly brighter/darker (soft ramps). The hard
mask keeps the largest connected part (the person) with its holes filled; the soft ramp survives only in a
thin band around the hard edge, so hair edges stay soft without letting background noise in.
"""
import numpy as np
from scipy import ndimage


def _design(xs, ys, w, h):
    x = xs / w - 0.5
    y = ys / h - 0.5
    return np.stack([np.ones_like(x), x, y, x * x, x * y], axis=-1)  # no y^2: it extrapolates badly downward


def fit_background(frames, side_frac=0.06, top_frac=0.07, upper_frac=0.45, iters=3):
    """frames: [T, H, W, 3] uint8 (a few frames of one clip). Returns bg image [H, W, 3] float32."""
    f = np.median(frames.astype(np.float32), axis=0) if len(frames) > 1 else frames[0].astype(np.float32)
    h, w = f.shape[:2]
    sw, th, uh = max(4, int(w * side_frac)), max(4, int(h * top_frac)), int(h * upper_frac)
    m = np.zeros((h, w), bool)
    m[:th] = True
    m[:uh, :sw] = True
    m[:uh, w - sw:] = True
    ys, xs = np.nonzero(m)
    A = _design(xs.astype(np.float32), ys.astype(np.float32), w, h)
    vals = f[ys, xs]
    keep = np.ones(len(ys), bool)
    for _ in range(iters):
        coef, *_ = np.linalg.lstsq(A[keep], vals[keep], rcond=None)
        res = np.linalg.norm(vals - A @ coef, axis=1)
        keep = res < max(3.0, 2.5 * np.median(res[keep]) * 1.4826)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    bg = _design(xx, yy, w, h) @ coef
    return bg.astype(np.float32)


def soft_score(img, bg):
    """>= 1 means 'probably foreground', >= 2 'surely'."""
    d = img.astype(np.float32) - bg
    lum = d.mean(axis=-1)
    chroma = np.linalg.norm(d - lum[..., None], axis=-1)
    return np.maximum.reduce([chroma / 9.0, np.maximum(lum, 0) / 16.0, np.maximum(-lum, 0) / 28.0])


def matte(img, bg, band=2):
    """img [H, W, 3] uint8, bg [H, W, 3] float -> alpha [H, W] float32 in [0, 1]."""
    s = soft_score(img, bg)
    soft = np.clip(s - 1.0, 0.0, 1.0)
    hard = soft > 0.5
    hard = ndimage.binary_opening(hard, iterations=1)
    lab, n = ndimage.label(hard)
    if n == 0:
        return np.zeros(img.shape[:2], np.float32)
    sizes = ndimage.sum(hard, lab, index=np.arange(1, n + 1))
    hard = lab == (1 + int(np.argmax(sizes)))
    # the body always continues below the frame: close the bottom edge so low-contrast clothing is filled too
    hard = ndimage.binary_fill_holes(np.pad(hard, ((0, 1), (0, 0)), constant_values=True))[:-1]
    inner = ndimage.binary_erosion(hard, iterations=band)
    outer = ndimage.binary_dilation(hard, iterations=band)
    a = np.where(inner, 1.0, np.where(outer, soft, 0.0)).astype(np.float32)
    a = ndimage.gaussian_filter(a, 0.6)
    a[inner] = 1.0
    return np.clip(a, 0.0, 1.0)


def head_top(alpha, thresh=0.5):
    """First row (from the top) that has foreground in the central half of the frame."""
    h, w = alpha.shape
    rows = np.nonzero((alpha[:, w // 4: 3 * w // 4] > thresh).any(axis=1))[0]
    return int(rows[0]) if len(rows) else 0
