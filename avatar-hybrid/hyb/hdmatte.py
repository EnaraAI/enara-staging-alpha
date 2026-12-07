"""Temporally stable matte + compose for the HD listen clip (claude/lms-avatar-hd, 7 Dec owner).

lb_compose (modal_hybrid.py, claude/avatar-live-factory) mattes every frame on its own (BiRefNet), averages it with the
previous frame only where they differ by < 0.2, and estimates the source wall behind the hair per frame: the person's
outline (hair, shoulders, jacket) then changes a little every frame, which reads as shimmer on the live stream.
Here, per pixel:
  - alpha and the wall estimate are smoothed over time (centred Gaussian, sigma_t frames, mirrored at the ends: the
    listen clip plays ping-pong, so the mirror is what the viewer sees);
  - where the source itself moves (the head turning, breathing), the per-frame values come back in proportion to that
    motion, so a moving edge is never left behind (no ghost);
  - in the thin band of partial alpha, the composed colour is smoothed over time the same motion-gated way (source
    hair-edge flicker from the generated video), the person's interior and the plate are untouched.
Geometry as lb_compose: the 1280x1088 window at x0 on the 1920x1088 plate, rows 4:1084 -> 1920x1080 (no resize).
"""
import numpy as np

BIREFNET = ("ZhengPeng7/BiRefNet", "e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4")  # hyb/matte.py, same revision
CW, CH = 1920, 1088


class Matter:  # hyb/matte.py (claude/avatar-live-factory), unchanged
    def __init__(self, size=1024):
        import torch
        from transformers import AutoModelForImageSegmentation

        self.torch = torch
        self.size = size
        self.net = AutoModelForImageSegmentation.from_pretrained(BIREFNET[0], revision=BIREFNET[1],
                                                                 trust_remote_code=True)
        self.net = self.net.to("cuda").eval().half()
        self.mean = torch.tensor([0.485, 0.456, 0.406], device="cuda").view(1, 3, 1, 1)
        self.std = torch.tensor([0.229, 0.224, 0.225], device="cuda").view(1, 3, 1, 1)

    def __call__(self, frames, batch=8):
        torch = self.torch
        import torch.nn.functional as F

        frames = np.asarray(frames)
        if frames.ndim == 3:
            frames = frames[None]
        n, h, w = frames.shape[:3]
        out = np.zeros((n, h, w), np.uint8)
        with torch.no_grad():
            for i in range(0, n, batch):
                x = torch.from_numpy(frames[i:i + batch]).to("cuda").permute(0, 3, 1, 2).float() / 255
                x = F.interpolate(x, (self.size, self.size), mode="bilinear", align_corners=False)
                x = ((x - self.mean) / self.std).half()
                y = self.net(x)[-1].float().sigmoid()
                y = F.interpolate(y, (h, w), mode="bilinear", align_corners=False)[:, 0]
                out[i:i + batch] = (y.clamp(0, 1) * 255).round().byte().cpu().numpy()
        return out


def plate(c, sigma, seed=0):  # hyb/avbody.py plate(): linear wall model + fixed grain
    yy, xx = np.mgrid[0:CH, 0:CW].astype(np.float64)
    A = np.stack([np.ones_like(xx), xx / CW, yy / CH], -1)
    p = (A @ np.asarray(c)).astype(np.float32)
    p += np.random.default_rng(seed).normal(0, sigma, p.shape[:2]).astype(np.float32)[..., None]
    return np.clip(p, 0, 255)


def tsmooth(x, sigma):
    """Centred Gaussian over axis 0, mirrored ends (ping-pong); float32."""
    n = x.shape[0]
    if sigma <= 0 or n < 2:
        return x.astype(np.float32)
    r = int(min(np.ceil(3 * sigma), n - 1))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k = (k / k.sum()).astype(np.float32)
    idx = np.arange(-r, n + r)
    idx = np.abs(idx)
    idx = np.where(idx > n - 1, 2 * (n - 1) - idx, idx)
    out = np.zeros(x.shape, np.float32)
    for j, w in enumerate(k):
        out += w * x[idx[j:j + n]].astype(np.float32)
    return out


def _blur(x, k):
    import cv2
    return cv2.boxFilter(x, -1, (k, k), normalize=True, borderType=cv2.BORDER_REFLECT)


def compose_clip(frames, alpha, plate_json, p=None):
    """frames (n, 1088, 1280, 3) uint8, alpha (n, 1088, 1280) uint8 -> ((n, 1080, 1920, 3) uint8, info).
    p: mode "old" (lb_compose exactly, at full size) | "stable" (default); sigma_t, motion_lo, motion_hi, band_sigma_t."""
    import cv2
    p = dict(p or {})
    mode = p.get("mode", "stable")
    n, H, W = frames.shape[:3]
    x0 = int(plate_json["x0"])
    PL = plate(np.array(plate_json["c"]), plate_json["sigma"])
    PW = PL[:, x0:x0 + W]
    a_raw = alpha.astype(np.float32) / 255
    info = {"mode": mode}
    if mode == "old" or n == 1 or p.get("still"):
        a = a_raw.copy()
        for i in range(1, n):
            d = np.abs(a_raw[i] - a[i - 1])
            a[i] = np.where(d < 0.2, 0.5 * (a_raw[i] + a[i - 1]), a_raw[i])
        g = None
    else:
        st = float(p.get("sigma_t", 3.0))
        gray = frames.astype(np.float32).mean(-1)
        gm = tsmooth(gray, st)
        # source motion per pixel (grey levels away from its own temporal mean), smoothed in space
        mot = np.stack([_blur(np.abs(gray[i] - gm[i]), 9) for i in range(n)])
        lo, hi = float(p.get("motion_lo", 4.0)), float(p.get("motion_hi", 14.0))
        g = np.clip((mot - lo) / (hi - lo), 0, 1)  # 1 = real motion: per-frame values
        a_t = tsmooth(a_raw, st)
        a = g * a_raw + (1 - g) * a_t
        info["motion_px_frac"] = round(float((g > 0.5).mean()), 4)
        del gray, gm, mot, a_t
    k = 49
    res = np.empty((n, 1080, CW, 3), np.uint8)
    O = np.empty((n, H, W, 3), np.float32)
    Bs = np.empty((n, H, W, 3), np.float32)
    for i in range(n):
        I = frames[i].astype(np.float32)
        bg = (a[i] < 0.03).astype(np.float32)
        ws = _blur(bg, k)
        Bs[i] = np.where((ws > 0.02)[..., None], _blur(I * bg[..., None], k) / np.maximum(ws, 1e-3)[..., None], PW)
    if g is not None:
        Bt = tsmooth(Bs, float(p.get("sigma_t", 3.0)))
        Bs = g[..., None] * Bs + (1 - g[..., None]) * Bt
        del Bt
    for i in range(n):
        I = frames[i].astype(np.float32)
        ai = a[i][..., None]
        O[i] = np.where(ai < 0.03, PW, I + (1 - ai) * (PW - Bs[i]))
    del Bs
    if g is not None and float(p.get("band_sigma_t", 2.0)) > 0:
        # the partial-alpha band (+ a few px): composed colour smoothed over time where the source is still
        band = (a > 0.02) & (a < 0.98)
        bw = int(p.get("band_px", 5))
        band = np.stack([cv2.dilate(b.astype(np.uint8), np.ones((2 * bw + 1, 2 * bw + 1), np.uint8)) for b in band])
        wgt = band.astype(np.float32) * (1 - g)
        wgt = np.stack([_blur(w_, 5) for w_ in wgt])[..., None]
        Ot = tsmooth(O, float(p.get("band_sigma_t", 2.0)))
        O = O * (1 - wgt) + Ot * wgt
        info["band_px_frac"] = round(float(band.mean()), 4)
        del Ot
    for i in range(n):
        c = PL.copy()
        c[:, x0:x0 + W] = O[i]
        res[i] = np.clip(c[4:1084], 0, 255).round().astype(np.uint8)
    return res, info
