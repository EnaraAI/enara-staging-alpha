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
  seed             added to the lesson's own seed                   mask  {"type": "head", ...} (default) or the old ellipse
  speak            (8 Dec owner) motion while he talks, from the lesson own TTS audio (CPU); absent / null = off, {} = the defaults:
     drift_px [x, y] wider drift while talking (2.5, 1.5)          nod_px / nod_s  a speech nod on a stressed onset (3.5, 0.5)
     nod_gap_s       least time between speech nods (1.0)          onset_db  energy jump over the running level (6)
     roll_deg        roll per phrase, total range (2.5: +-1.25)    turn_px  sideways shift per phrase (+-1.5)
     pause_s         a pause this long starts a new phrase (0.3)   ease_s  phrase change easing (1.4)
     attack_s / release_s  speaking weight in / out (0.8 / 1.2)   vad_db  speech level (-42 dBFS)
  The speaking weight eases in and out, so silence is exactly the listening motion above.
"""
import math

import numpy as np

DEFAULTS = {"drift_px": [1.5, 1.0], "drift_hz": [0.05, 0.15], "roll_deg": 0.3, "nod_px": 2.2, "nod_s": 0.8,
            "nod_every": [6.0, 12.0], "blink_min_s": 4.0, "blink_max_s": 9.0, "seed": 0, "mask": {"type": "head"}}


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
        sp = self.c.get("speak")
        self.sp = SpeakMotion(sp, np.random.default_rng((int(seed) * 31 + 7) & 0x7FFFFFFF)) if isinstance(sp, dict) else None

    def audio(self, x, t0):  # the lesson's audio (speech-driven motion); no-op without "speak"
        if self.sp is not None:
            self.sp.audio(x, t0)

    def _nod(self, t):
        ne = self.c["nod_every"]
        while self.t_nod is not None and self.t_nod <= t + 1.0:
            self.nods.append(self.t_nod)
            self.t_nod += float(self.r.uniform(*ne))
        d, s = 0.0, float(self.c["nod_s"])
        for t0 in self.nods[-4:]:
            if t0 <= t <= t0 + s:
                d += float(self.c["nod_px"]) * math.sin(2 * math.pi * (t - t0) / s)  # zero-mean: down, then back up past neutral (9 Dec owner: no net head drop)
        return d

    def at(self, t):
        """(dx, dy, roll_deg) at lesson time t (s): the head's offset from the still pose."""
        v = (self.w[None, :] * np.sin(2 * math.pi * self.f * t + self.p)).sum(1) / self.w.sum()
        ax, ay = self.c["drift_px"]
        if self.sp is None:
            return float(ax * v[0]), float(ay * v[1] + self._nod(t)), float(self.c["roll_deg"] * v[2])
        w, sx, sdy, sroll = self.sp.at(t)
        bx, by = self.sp.c["drift_px"]
        ax, ay = ax + (bx - ax) * w, ay + (by - ay) * w  # wider drift while talking
        return (float(ax * v[0] + sx), float(ay * v[1] + self._nod(t) * (1 - w) + sdy),
                float(self.c["roll_deg"] * v[2] + sroll))


SPEAK = {"drift_px": [2.5, 1.5], "nod_px": 3.5, "nod_s": 0.5, "nod_gap_s": 1.0, "onset_db": 6.0, "roll_deg": 2.5,
         "turn_px": 1.5, "pause_s": 0.3, "ease_s": 1.4, "attack_s": 0.8, "release_s": 1.2, "vad_db": -42.0}


def _ss(u):  # smoothstep on [0, 1]
    u = min(1.0, max(0.0, u))
    return u * u * (3 - 2 * u)


class SpeakMotion:
    """Speech-driven head motion from the lesson's audio (16 kHz chunks with their look-ahead, in time order).
    Events: talk intervals (speaking weight), stressed onsets (speech nods, min gap), phrases (a new roll / sideways
    target at each pause >= pause_s, eased). at(t) -> (weight, dx, dy, roll); all smooth in t."""

    def __init__(self, cfg, rng):
        self.c = dict(SPEAK)
        self.c.update({k: v for k, v in (cfg or {}).items() if v is not None})
        self.r = rng
        self.t_done = 0.0                    # audio processed up to here (s)
        self.lvl, self.low, self.last_sp = -40.0, 99, -99.0
        self.talk = []                       # [start, end or None]
        self.onsets = []                     # speech nod start times
        self.phr = [(0.0, 0.0, 0.0)]         # (t, roll target, dx target)
        self.side = 1.0

    def audio(self, x, t0):
        """x: float32 16 kHz samples starting at lesson time t0 (s); only the part after what was seen is used."""
        x = np.asarray(x, np.float32)
        c = self.c
        now = t0  # frames before t0 are already shown: an easing never starts before now (no jumps)
        nfr = len(x) // 320
        k0 = max(0, int(math.ceil((self.t_done - t0) / 0.02 - 1e-6)))  # only the 20 ms frames not seen yet
        if k0 >= nfr:
            return
        e = x[k0 * 320:nfr * 320].reshape(-1, 320)
        dbs = 20 * np.log10(np.sqrt((e * e).mean(1)) + 1e-6)  # one numpy pass (the card's CPU is shared)
        for k in range(k0, nfr):
            t = t0 + k * 0.02
            db = float(dbs[k - k0])
            sp = db > c["vad_db"]
            if sp:
                if not self.talk or self.talk[-1][1] is not None:
                    gap = t - (self.talk[-1][1] if self.talk else -99.0)
                    if self.talk and gap < 0.25 and self.talk[-1][1] >= now:
                        self.talk[-1][1] = None  # a short gap: the same talk (its release had not started yet)
                    else:  # [ease-in start, release start]: eases in over attack_s, from now at the earliest
                        self.talk.append([max(t - float(c["attack_s"]) / 2, now), None])
                if t - self.last_sp >= c["pause_s"]:  # a pause: a new phrase, a new target (sides alternate)
                    self.side = -self.side
                    rr = float(c["roll_deg"]) / 2 * self.side * float(self.r.uniform(0.5, 1.0))
                    tx = float(c["turn_px"]) * self.side * float(self.r.uniform(0.4, 1.0))
                    self.phr.append((max(t - 0.1, now), rr, tx))
                if db > self.lvl + float(c["onset_db"]) and self.low >= 6 and \
                        (not self.onsets or t - self.onsets[-1] >= float(c["nod_gap_s"])):
                    self.onsets.append(max(t - 0.06, self.t_done))
                self.low = self.low + 1 if db < self.lvl + 2 else 0
                self.lvl += 0.05 * (db - self.lvl)
                self.last_sp = t
            else:
                self.low += 1
                if self.talk and self.talk[-1][1] is None and t - self.last_sp > 0.25:
                    self.talk[-1][1] = max(self.last_sp, now)
            self.t_done = t + 0.02
        self.onsets, self.phr = self.onsets[-8:], self.phr[-6:]
        self.talk = self.talk[-6:]

    def weight(self, t):
        a, r = float(self.c["attack_s"]), float(self.c["release_s"])
        w = 0.0
        for s0, s1 in self.talk:
            up = _ss((t - s0) / a)
            dn = 1.0 if s1 is None or t <= s1 else _ss(1 - (t - s1) / r)
            w = max(w, min(up, dn))
        return w

    def at(self, t):
        c = self.c
        w = self.weight(t)
        dy = 0.0
        for t0 in self.onsets:
            if t0 <= t <= t0 + float(c["nod_s"]):
                u = (t - t0) / float(c["nod_s"])
                dy += float(c["nod_px"]) * math.sin(2 * math.pi * u)  # zero-mean nod (9 Dec owner: the head kept dropping while speaking)
        prev_r, prev_x = 0.0, 0.0
        for tp, rt, xt in self.phr:
            if t < tp:
                break
            e = _ss((t - tp) / float(c["ease_s"]))
            prev_r, prev_x = prev_r + (rt - prev_r) * e, prev_x + (xt - prev_x) * e
        return w, prev_x * w, dy, prev_r * w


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


# The whole-head warp mask of TODAY's teacher (hand-set 8 Dec in his 1100x550 HD x1.25 canvas): the default for
# live_motion.mask {"type": "head"} and for any key a mask leaves out. Every other teacher brings his own numbers:
# the factory's stage b (avatar-hybrid/factory/calib.py) measures them from his photo and writes them to his teacher
# config (avatar-hybrid/teachers/<id>.json "calib.head"); teacher_mask() turns a teacher config into the full mask,
# and modal_live passes it to the MuseTalk child as that character's live_motion.mask. teachers/default.json holds
# these same numbers (factory/tests check that they agree), so today's live behaviour does not change.
HEAD = {"type": "head", "x": [385, 715], "feather": 90, "chin_y": 335, "neck_y": 400, "neck_x": [470, 630],
        "neck_feather": 30, "shoulder_y": [255, 315], "center": [550, 205]}
HEAD_KEYS = tuple(HEAD)


def teacher_mask(teacher=None):
    """The head mask dict of a teacher: a teacher config (dict, or the path of avatar-hybrid/teachers/<id>.json) with
    "calib": {"head": {...}} from the factory's stage b, its keys over today's HEAD. None / no calibration = HEAD."""
    import json
    if isinstance(teacher, str):
        with open(teacher, encoding="utf-8") as f:
            teacher = json.load(f)
    head = ((teacher or {}).get("calib") or {}).get("head") or {}
    m = dict(HEAD)
    m.update({k: v for k, v in head.items() if k in HEAD_KEYS and v is not None})
    m["type"] = "head"
    return m


def head_mask(h, w, mask):
    """(h, w) float32 in [0, 1]. A dict {"type": "head", ...} (8 Dec owner: the ellipse cut through the hair, which
    then tore): weight 1 over the WHOLE head (hair, ears, face) down to the chin; it fades only across the plain wall
    (a wide horizontal feather, above the shoulders) and down the neck (chin_y -> neck_y, inside the neck column
    neck_x, so the collar and shoulders never move). A 5-list [cx, cy, ax, ay, feather] is the old feathered ellipse."""
    import cv2
    if isinstance(mask, dict):
        c = dict(HEAD)
        c.update(mask)
        ys, xs = np.arange(h, dtype=np.float32)[:, None], np.arange(w, dtype=np.float32)[None, :]
        sm = lambda u: np.clip(u, 0, 1) ** 2 * (3 - 2 * np.clip(u, 0, 1))  # noqa: E731
        x0, x1, fe = float(c["x"][0]), float(c["x"][1]), float(c["feather"])
        wide = sm((xs - (x0 - fe)) / fe) * sm(((x1 + fe) - xs) / fe)
        n0, n1, nf = float(c["neck_x"][0]), float(c["neck_x"][1]), float(c["neck_feather"])
        neck = sm((xs - (n0 - nf)) / nf) * sm(((n1 + nf) - xs) / nf)
        s0, s1 = float(c["shoulder_y"][0]), float(c["shoulder_y"][1])
        down = sm((ys - s0) / max(1.0, s1 - s0))  # 0 above the shoulders' height, 1 below
        vert = 1 - sm((ys - float(c["chin_y"])) / max(1.0, float(c["neck_y"]) - float(c["chin_y"])))
        return ((wide * (1 - down) + neck * down) * vert).astype(np.float32)
    cx, cy, ax, ay, sg = mask
    m = np.zeros((h, w), np.float32)
    cv2.ellipse(m, (int(cx), int(cy)), (int(ax), int(ay)), 0, 0, 360, 1, -1)
    return cv2.GaussianBlur(m, (0, 0), float(sg))


def affine(dx, dy, roll_deg, cx, cy):
    """2x3 pixel matrix: rotate by roll about (cx, cy), then move by (dx, dy) (cv2.warpAffine convention)"""
    a = math.radians(roll_deg)
    c, s = math.cos(a), math.sin(a)
    return np.float32([[c, -s, cx - c * cx + s * cy + dx], [s, c, cy - s * cx - c * cy + dy]])
