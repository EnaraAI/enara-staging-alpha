"""Procedural head micro-motion for the live teacher (8 Dec owner: "the head sways on its own"; value "calmlive").
The base is a still frame (the start pose) with only the eyes' blink from the generated clip; ALL head motion comes from
here, so it never loops and never repeats: a slow smooth drift (three incommensurate sines per axis, 0.05-0.15 Hz,
random phases), a tiny roll, and an occasional small listening nod (down and back) every 6-12 s. Deterministic per
seed (one per lesson). Pure numpy: used by the MuseTalk child (musetalk_live.py, warp on the GPU) and by offline renders.

cfg (live.json musetalk.live_motion; every key optional):
  drift_px [x, y]  amplitude of the drift (default [1.5, 1.0])     drift_hz [lo, hi]  its frequencies (0.05, 0.15)
  roll_deg         amplitude of the roll (0.3)                     nod_px / nod_s     a nod depth / length (2.2, 0.8)
  nod_every [lo, hi] seconds between nods (6, 12); 0 = no nods     blink_min_s / blink_max_s  seconds between blinks
                   (uniform 4-9 s, mean 6.5 s; never closer than 2.5 s; 8 Dec owner: a calm listener's rate)
  seed             added to the lesson's own seed                   mask [cx, cy, ax, ay, feather]  head ellipse (canvas px)
"""
import math

import numpy as np

DEFAULTS = {"drift_px": [1.5, 1.0], "drift_hz": [0.05, 0.15], "roll_deg": 0.3, "nod_px": 2.2, "nod_s": 0.8,
            "nod_every": [6.0, 12.0], "blink_min_s": 4.0, "blink_max_s": 9.0, "seed": 0, "mask": [550, 205, 100, 128, 9]}


def conf(cfg):
    c = dict(DEFAULTS)
    c.update({k: v for k, v in (cfg or {}).items() if v is not None})
    return c


class LiveMotion:
    def __init__(self, cfg, seed):
        self.c = conf(cfg)
        r = np.random.default_rng((int(seed) * 7919 + int(self.c["seed"])) & 0x7FFFFFFF)
        lo, hi = self.c["drift_hz"]
        self.f = r.uniform(lo, hi, (3, 3))          # (axis x / y / roll, component)
        self.p = r.uniform(0, 2 * math.pi, (3, 3))
        self.w = np.array([1.0, 0.6, 0.35])          # component weights (normalised below to peak ~1)
        self.r = r
        self.nods = []
        ne = self.c["nod_every"]
        self.t_nod = float(r.uniform(*ne)) if ne and ne[1] > 0 else None

    def _nod(self, t):
        ne = self.c["nod_every"]
        while self.t_nod is not None and self.t_nod <= t + 1.0:
            self.nods.append(self.t_nod)
            self.t_nod += float(self.r.uniform(*ne))
        d, s = 0.0, float(self.c["nod_s"])
        for t0 in self.nods[-4:]:
            if t0 <= t <= t0 + s:
                d += float(self.c["nod_px"]) * math.sin(math.pi * (t - t0) / s)
        return d

    def at(self, t):
        """(dx, dy, roll_deg) at lesson time t (s): the head's offset from the still pose."""
        v = (self.w[None, :] * np.sin(2 * math.pi * self.f * t + self.p)).sum(1) / self.w.sum()
        ax, ay = self.c["drift_px"]
        return float(ax * v[0]), float(ay * v[1] + self._nod(t)), float(self.c["roll_deg"] * v[2])


class BlinkTimer:
    """When to play the blink segment of the still base: random gaps of blink_every seconds."""

    def __init__(self, cfg, seed):
        self.c = conf(cfg)
        self.r = np.random.default_rng((int(seed) * 104729 + int(self.c["seed"]) + 1) & 0x7FFFFFFF)
        lo, hi = self.span()
        self.t_next = float(self.r.uniform(lo, hi))

    def span(self):
        lo = float(self.c.get("blink_min_s", 4.0))
        hi = float(self.c.get("blink_max_s", 9.0))
        if "blink_every" in self.c:  # older key [lo, hi]
            lo, hi = [float(v) for v in self.c["blink_every"]]
        lo = max(2.5, lo)
        return lo, max(lo, hi)

    def due(self, t):
        if t >= self.t_next:
            lo, hi = self.span()
            self.t_next = t + float(self.r.uniform(lo, hi))
            return True
        return False


def head_mask(h, w, mask):
    """feathered ellipse (h, w) float32 in [0, 1]"""
    import cv2
    cx, cy, ax, ay, sg = mask
    m = np.zeros((h, w), np.float32)
    cv2.ellipse(m, (int(cx), int(cy)), (int(ax), int(ay)), 0, 0, 360, 1, -1)
    return cv2.GaussianBlur(m, (0, 0), float(sg))


def affine(dx, dy, roll_deg, cx, cy):
    """2x3 pixel matrix: rotate by roll about (cx, cy), then move by (dx, dy) (cv2.warpAffine convention)"""
    a = math.radians(roll_deg)
    c, s = math.cos(a), math.sin(a)
    return np.float32([[c, -s, cx - c * cx + s * cy + dx], [s, c, cy - s * cx - c * cy + dy]])
