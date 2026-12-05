"""Waist-up teacher with the AVTR-1 face (offline demo, 5 Dec).

Geometry: a 1920x1088 working canvas (final video = rows 4..1084 -> 1920x1080). The teacher lives in a 1088x1088
square window (the Wan generation size) whose left edge is at X0; the rest of the canvas is a static wall plate
fitted to the real photo's wall. The REAL portrait (teacher_m2_portrait.jpg) is scaled by S and placed at (PX, PY)
inside the window; its pixels (head, neck, shoulders, upper torso) are kept as they are, only the area below and
beside it is generated (Qwen-Image-Edit inpaint), then sharpness / grain are matched to the real photo.
"""
import numpy as np

CW, CH = 1920, 1088
WS = 1088
X0 = 580
S = 0.68
PX, PY = 311, -30
BAND = 20
FPS = 25
M = 6  # join frames: the outgoing clip morphs into the incoming clip's held frame 0


# ------------------------------------------------------------------------------------------------ wall plate
def _basis(x, y):  # linear: the plate is extrapolated ~600 px beyond the fitted wall, a quadratic runs away there
    return np.stack([np.ones_like(x), x, y], -1)


def wall_fit(img, wall, ox=X0, oy=0):
    """Quadratic colour model of the plain studio wall, in canvas coordinates."""
    ys, xs = np.nonzero(wall)
    if len(xs) > 200000:
        sel = np.random.default_rng(0).choice(len(xs), 200000, replace=False)
        xs, ys = xs[sel], ys[sel]
    A = _basis((xs + ox) / CW, (ys + oy) / CH)
    c, *_ = np.linalg.lstsq(A, img[ys, xs].astype(np.float64), rcond=None)
    return c


def wall_render(c, w=CW, h=CH, ox=0, oy=0):
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float64)
    return (_basis((xx + ox) / CW, (yy + oy) / CH) @ c).astype(np.float32)


def grain_std(img, wall):
    import cv2
    hp = img.astype(np.float32) - cv2.GaussianBlur(img.astype(np.float32), (0, 0), 2.0)
    return float(np.std(hp[wall.astype(bool)]))


def plate(c, sigma, seed=0):
    p = wall_render(c)
    p += np.random.default_rng(seed).normal(0, sigma, p.shape[:2]).astype(np.float32)[..., None]
    return np.clip(p, 0, 255)


# ------------------------------------------------------------------------------------------------ start frame
def place(portrait, matte):
    """The scaled real portrait in the window. Returns (prefill float32 window, known mask, person alpha, wall
    model, known rect, grain sigma)."""
    import cv2
    from scipy.ndimage import binary_erosion
    h, w = portrait.shape[:2]
    sw, sh = round(w * S), round(h * S)
    p = cv2.resize(portrait, (sw, sh), interpolation=cv2.INTER_AREA).astype(np.float32)
    a = cv2.resize(matte, (sw, sh), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    win = np.zeros((WS, WS, 3), np.float32)
    known = np.zeros((WS, WS), np.float32)
    alpha = np.zeros((WS, WS), np.float32)
    ys0, xs0 = max(0, -PY), max(0, -PX)
    y1, x1 = min(sh, WS - PY), min(sw, WS - PX)
    win[PY + ys0:PY + y1, PX + xs0:PX + x1] = p[ys0:y1, xs0:x1]
    known[PY + ys0:PY + y1, PX + xs0:PX + x1] = 1
    alpha[PY + ys0:PY + y1, PX + xs0:PX + x1] = a[ys0:y1, xs0:x1]
    wall = binary_erosion((known > 0) & (alpha < 0.02), iterations=12)
    c = wall_fit(win, wall)
    sig = grain_std(win, wall)
    bg = wall_render(c, WS, WS, ox=X0)
    pre = np.where(known[..., None] > 0, win, bg)
    rect = (PX + xs0, PY + ys0, PX + x1, PY + y1)
    return pre, known, alpha, c, rect, sig


def extend_body(pre, alpha, rect, side=70, soft=False):
    """Crude continuation of the body so the image looks complete to the edit model (it keeps an empty wall area
    empty): the torso mirrored below the portrait's bottom edge, and the portrait's edge columns repeated ~70 px
    outward where they are body (the arms). The edit then redraws this area.
    soft (6 Dec, Salma's sleeve): the repeated columns fade into what was there over the band instead of stopping
    dead at side px; the hard stop was a perfectly straight vertical edge that the edit kept as the sleeve's outline."""
    x0, y0, x1, y1 = rect
    out = pre.copy()
    nb = WS - y1
    if nb > 0:
        out[y1:, x0:x1] = pre[y1 - nb:y1][::-1][:, x0:x1]
        al = np.concatenate([alpha[:y1], alpha[y1 - nb:y1][::-1]], 0)
    else:
        al = alpha
    for xe, xs in ((x0, slice(max(0, x0 - side), x0)), (x1 - 1, slice(x1, min(WS, x1 + side)))):
        rows = np.nonzero(al[:, xe] > 0.5)[0]
        if len(rows):
            r0 = rows.min() + 40  # below the shoulder line
            if not soft:
                out[r0:, xs] = out[r0:, xe:xe + 1]
                continue
            n = xs.stop - xs.start
            d = np.arange(n, dtype=np.float32) + 1  # distance from the portrait's edge
            d = d if xe == x1 - 1 else d[::-1]
            w = np.clip(1 - d / n, 0, 1) ** 2  # 1 at the edge -> 0 at the band's end, no step anywhere
            out[r0:, xs] = w[None, :, None] * out[r0:, xe:xe + 1] + (1 - w[None, :, None]) * out[r0:, xs]
    return out


def masks(rect):
    """inpaint = 1 where the model paints (everything but the portrait shrunk by BAND on the sides / bottom);
    keep = soft weight of the real pixels in the final frame."""
    import cv2
    x0, y0, x1, y1 = rect
    inp = np.ones((WS, WS), np.float32)
    inp[y0:max(y0, y1 - BAND), x0 + BAND:x1 - BAND] = 0
    keep = np.zeros((WS, WS), np.float32)
    keep[y0:max(y0, y1 - BAND // 2), x0 + BAND // 2:x1 - BAND // 2] = 1
    keep = cv2.GaussianBlur(keep, (0, 0), BAND / 4)
    keep[:y0 + 1] = keep[y0 + 1]  # no fade at the top edge of the window
    keep *= (np.arange(WS)[None, :] >= x0) & (np.arange(WS)[None, :] < x1)
    return inp, keep


# ------------------------------------------------------------------------------------------------ sharpness
_CC = None


def face_box(rgb):
    """Largest frontal face (OpenCV Haar), (x, y, w, h) or None."""
    import cv2
    global _CC
    if _CC is None:
        _CC = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    g = cv2.cvtColor(np.asarray(rgb, np.uint8), cv2.COLOR_RGB2GRAY)
    f = _CC.detectMultiScale(g, 1.1, 5, minSize=(60, 60))
    return tuple(int(v) for v in max(f, key=lambda b: b[2] * b[3])) if len(f) else None


def lapvar(rgb, mask):
    import cv2
    g = cv2.cvtColor(np.asarray(rgb, np.uint8), cv2.COLOR_RGB2GRAY).astype(np.float64)
    L = cv2.Laplacian(g, cv2.CV_64F)
    m = np.asarray(mask, bool)
    return round(float(L[m].var()), 1) if m.sum() > 100 else None


def regions(shape, fb):
    """face = inner face (brows to mouth, cheek to cheek); body = torso below the chin, two face widths wide."""
    H, W = shape[:2]
    x, y, w, h = fb
    face = np.zeros((H, W), bool)
    face[int(y + 0.22 * h):int(y + 0.92 * h), int(x + 0.18 * w):int(x + 0.82 * w)] = True
    body = np.zeros((H, W), bool)
    cx = x + w / 2
    body[int(y + 1.7 * h):H - 2, max(0, int(cx - 1.0 * w)):min(W, int(cx + 1.0 * w))] = True
    return face, body


def sharp_report(rgb, gen=None, fb=None):
    fb = fb or face_box(rgb)
    if fb is None:
        return {"face_box": None}
    face, body = regions(np.shape(rgb), fb)
    r = {"face_box": list(fb), "face_px": int(fb[2]), "face": lapvar(rgb, face), "body": lapvar(rgb, body)}
    if gen is not None:
        r["body_real"] = lapvar(rgb, body & (gen < 0.5))
        r["body_gen"] = lapvar(rgb, body & (gen >= 0.5))
    b = r.get("body_gen") or r["body"]
    r["face_over_body"] = round(r["face"] / b, 2) if r["face"] and b else None
    return r


def match_sharp(img, gen, sigma, target=2.0, seed=0):
    """Unsharp mask + luminance grain on the generated area only, in steps, until face/body_gen <= target."""
    import cv2
    img = np.asarray(img, np.float32)
    fb = face_box(img.astype(np.uint8))
    noise = np.random.default_rng(seed).normal(0, 1, img.shape[:2]).astype(np.float32)[..., None]
    blur = cv2.GaussianBlur(img, (0, 0), 1.0)
    steps = []
    out = img
    for amt, gr in ((0, 0), (0.6, 0.5), (1.0, 0.8), (1.5, 1.0), (2.0, 1.2), (3.0, 1.4)):
        sh = img + amt * (img - blur) + gr * sigma * noise
        out = np.clip(img * (1 - gen[..., None]) + sh * gen[..., None], 0, 255)
        r = sharp_report(out.astype(np.uint8), gen, fb)
        steps.append({"unsharp": amt, "grain": gr, **{k: r.get(k) for k in ("face", "body_real", "body_gen",
                                                                             "face_over_body")}})
        if r.get("face_over_body") and r["face_over_body"] <= target:
            break
    return out.astype(np.uint8), steps


# ------------------------------------------------------------------------------------------------ chaining
class Flow:
    """RAFT flow morph between two frames (as in chain_fn)."""

    def __init__(self, H, W):
        import torch
        from torchvision.models.optical_flow import Raft_Large_Weights, raft_large
        self.torch = torch
        self.raft = raft_large(weights=Raft_Large_Weights.DEFAULT).eval().cuda()
        self.gy, self.gx = torch.meshgrid(torch.arange(H, device="cuda"), torch.arange(W, device="cuda"),
                                          indexing="ij")
        self.H, self.W = H, W

    def T(self, a):
        return self.torch.from_numpy(np.ascontiguousarray(a)).cuda().permute(2, 0, 1)[None].float() / 127.5 - 1

    def warp(self, img, f):
        import torch.nn.functional as F
        x = (self.gx + f[0, 0]) / (self.W - 1) * 2 - 1
        y = (self.gy + f[0, 1]) / (self.H - 1) * 2 - 1
        return F.grid_sample(img, self.torch.stack([x, y], -1)[None], mode="bilinear", padding_mode="border",
                             align_corners=True)

    def morph(self, A, B, wb):
        """Frame at fraction wb of the way from A to B."""
        with self.torch.no_grad():
            ta, tb = self.T(A), self.T(B)
            fab = self.raft(ta, tb, num_flow_updates=12)[-1]
            fba = self.raft(tb, ta, num_flow_updates=12)[-1]
            I = (1 - wb) * self.warp(ta, -wb * fab) + wb * self.warp(tb, -(1 - wb) * fba)
            # v2: on a wide plain wall RAFT has no texture and the warp smears jacket / hair blobs onto it; where the
            # morph strays far from a plain dissolve, use the dissolve (not run yet: the v2 budget was used up)
            Dz = (1 - wb) * ta + wb * tb
            I = self.torch.where((I - Dz).abs().mean(1, keepdim=True) > 0.25, Dz, I)
            return ((I[0].permute(1, 2, 0).clamp(-1, 1) + 1) * 127.5).round().byte().cpu().numpy()


def deglitch(frames, fl):
    """Isolated bad frames (1-3 frames that jump away and back, e.g. a broken retime blend): replaced by a RAFT
    morph between the good neighbours. Returns (frames, [replaced frame indices])."""
    g = frames[:, ::4, ::4].astype(np.float32).mean(3)
    D = np.abs(np.diff(g, axis=0)).mean((1, 2))  # D[k] = |f[k+1] - f[k]|
    med = float(np.median(D))
    J = [k + 1 for k in range(len(D)) if D[k] > max(3 * med, 2.5)]  # frame k+1 differs a lot from frame k
    out, fixed = frames, []
    for a in J:
        for b in J:
            if 1 <= b - a <= 3 and a >= 1 and b < len(frames):
                skip = float(np.abs(g[a - 1] - g[b]).mean())
                if skip < 0.5 * min(D[a - 1], D[b - 1]):
                    if out is frames:
                        out = frames.copy()
                    for j in range(a, b):
                        out[j] = fl.morph(frames[a - 1], frames[b], (j - a + 1) / (b - a + 1))
                        fixed.append(j)
    return out, sorted(set(fixed))


def chain(clips, seq, n_total, retime_fn):
    """clips: {name: (N, H, W, 3) uint8 at 25 fps}; seq: [(name, speed)]. Each clip is retimed by its speed (RAFT),
    the last M frames of a clip morph into the next clip's frame 0 (held), then the next clip plays from frame 1.
    Returns (frames, segments, join report)."""
    H, W = next(iter(clips.values())).shape[1:3]
    fl = Flow(H, W)
    clips = dict(clips)
    deg = {}
    for name in clips:
        clips[name], fx = deglitch(clips[name], fl)
        if fx:
            deg[name] = fx
    rt = {}
    segs, parts, t = [], [], 0
    for k, (name, sp) in enumerate(seq):
        key = (name, round(sp, 3))
        if key not in rt:
            rt[key] = clips[name] if abs(sp - 1) < 1e-3 else retime_fn(clips[name], FPS * sp, FPS)
        fr = rt[key]
        if k > 0:
            fr = fr[1:]
        segs.append({"clip": name, "speed": round(sp, 3), "t0": t, "len": int(len(fr)),
                     "t0_s": round(t / FPS, 2)})
        parts.append(fr)
        t += len(fr)
        if t >= n_total:
            break
    out = []
    joins = []
    for k, fr in enumerate(parts):
        fr = fr.copy()
        if k + 1 < len(parts):
            nxt = rt[(segs[k + 1]["clip"], segs[k + 1]["speed"])][0]
            cut = float(np.abs(fr[-1].astype(np.float32) - nxt.astype(np.float32)).mean())
            for i in range(M):
                fr[len(fr) - M + i] = fl.morph(fr[len(fr) - M + i], nxt, (i + 1) / (M + 1))
            joins.append({"t_s": round((segs[k]["t0"] + segs[k]["len"]) / FPS, 2), "from": segs[k]["clip"],
                          "to": segs[k + 1]["clip"], "end_vs_next_start_mad": round(cut, 2)})
        out.append(fr)
    out = np.concatenate(out)[:n_total]
    if len(out) < n_total:  # hold the last frame (the start pose) to the end
        out = np.concatenate([out, np.repeat(out[-1:], n_total - len(out), 0)])
    g = out[:, ::4, ::4].astype(np.float32).mean(3)
    D = np.r_[0.0, np.abs(np.diff(g, axis=0)).mean((1, 2))]
    med = float(np.median(D[1:]))
    for j in joins:
        c = int(round(j["t_s"] * FPS))
        j["max_step_ratio"] = round(float(D[max(1, c - M - 1):c + 2].max()) / med, 2)
    return out, segs, {"joins": joins, "step_median": round(med, 3), "deglitched": deg}


def chain_plan(clips, plan, n_total, fl=None):
    """6 Dec: clips {name: (N, H, W, 3) uint8 at 25 fps}; plan [{"clip", "n"}]: each segment plays the first n frames
    of its clip (frame 0 skipped after the first segment: it is the previous clip's last frame, the start pose).
    A segment cut before its end morphs into the next clip's frame 0 over MC frames; a full one over M. No deglitch
    (the RAFT morph smeared blobs on the wall; the hand check + RIFE now handle bad frames before this)."""
    MC = 10
    H, W = next(iter(clips.values())).shape[1:3]
    fl = fl or Flow(H, W)
    parts, segs, t = [], [], 0
    for k, p in enumerate(plan):
        fr = clips[p["clip"]][: int(p["n"])]
        if k > 0:
            fr = fr[1:]
        full = int(p["n"]) >= len(clips[p["clip"]])
        segs.append({"clip": p["clip"], "t0": t, "len": int(len(fr)), "t0_s": round(t / FPS, 2), "full": full,
                     **{x: p[x] for x in p if x not in ("clip", "n")}})
        parts.append(fr)
        t += len(fr)
    out, joins = [], []
    for k, fr in enumerate(parts):
        fr = fr.copy()
        if k + 1 < len(parts):
            nxt = clips[segs[k + 1]["clip"]][0]
            mj = min(M if segs[k]["full"] else MC, len(fr) - 1)
            cut = float(np.abs(fr[-1].astype(np.float32) - nxt.astype(np.float32)).mean())
            for i in range(mj):
                fr[len(fr) - mj + i] = fl.morph(fr[len(fr) - mj + i], nxt, (i + 1) / (mj + 1))
            joins.append({"t_s": round((segs[k]["t0"] + segs[k]["len"]) / FPS, 2), "from": segs[k]["clip"],
                          "to": segs[k + 1]["clip"], "cut_mad": round(cut, 2), "morph_frames": mj})
        out.append(fr)
    out = np.concatenate(out)[:n_total]
    if len(out) < n_total:
        out = np.concatenate([out, np.repeat(out[-1:], n_total - len(out), 0)])
    return out, segs, {"joins": joins}


def repetition(segs, window_s=90.0):
    """Share of segments whose clip already played in the previous window_s seconds."""
    rep = 0
    for i, s in enumerate(segs):
        if any(p["clip"] == s["clip"] and s["t0_s"] - p["t0_s"] < window_s for p in segs[:i]):
            rep += 1
    return {"segments": len(segs), "repeats_within_90s": rep, "rate": round(rep / max(1, len(segs)), 2),
            "unique_clips": len({s["clip"] for s in segs})}


# ------------------------------------------------------------------------------------------------ compose
def window_weight(feather=56):
    w = np.ones((WS, WS), np.float32)
    r = np.linspace(0, 1, feather, dtype=np.float32)
    w[:, :feather] *= r[None]
    w[:, -feather:] *= r[::-1][None]
    return w


class Composer:
    """Window video onto the static plate: feathered left / right edges, and a slow per-frame wall-level
    correction measured on the window's border columns (robust median)."""

    def __init__(self, plate_img, feather=56):
        self.plate = np.asarray(plate_img, np.float32)
        self.w = window_weight(feather)[..., None]
        self.pw = self.plate[:, X0:X0 + WS]
        self.corr = None

    def __call__(self, win):
        win = np.asarray(win, np.float32)
        b = np.concatenate([win[:, :24], win[:, -24:]], 1).reshape(-1, 3)
        pb = np.concatenate([self.pw[:, :24], self.pw[:, -24:]], 1).reshape(-1, 3)
        d = np.median(pb - b, 0)
        self.corr = d if self.corr is None else 0.85 * self.corr + 0.15 * d
        out = self.plate.copy()
        out[:, X0:X0 + WS] = self.pw * (1 - self.w) + (win + self.corr) * self.w
        return np.clip(out[4:4 + 1080], 0, 255).astype(np.uint8)
