"""Self-drawing whiteboard (v4: the teacher never writes by hand; the board content appears by itself).

A board spec is a JSON list of elements in board coordinates (u, v in [0, 1], origin top-left, v down):

  {"type": "write",     "strokes": [[[u,v],...],...], "t0": s, "t1": s}      text / equations, stroke by stroke
  {"type": "draw",      "strokes": [...], "t0": s, "t1": s, "width": px}     drawings / graphs, line by line
  {"type": "image",     "src": "file.png", "rect": [u0,v0,u1,v1], "t0": s, "dur": s, "mode": "fade" | "wipe"}
  {"type": "highlight", "at": [u,v], "r": 0.05, "t0": s, "t1": s}              circle draws itself, stays to t1
  {"type": "zone",      "rect": [u0,v0,u1,v1], "t0": s, "t1": s (optional)}    dashed hand-over zone
Optional per element: "color" [r,g,b], "width" (texture px at 2048 wide), "id".
A "write"/"draw" element may carry per-point times instead of [t0, t1]: "times": [[t,...] per stroke].
Strokes are revealed by arc length (an even pen speed), with a soft ease at the start and end.
"""
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

INK = (22, 32, 78)
AXES = (40, 40, 46)
HIGHLIGHT = (230, 120, 0)
ZONE = (40, 90, 205)


def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def _arclen(p, aspect):
    q = p * np.array([aspect, 1.0])
    return np.r_[0, np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))]


class BoardTimeline:
    TW, TH = 2048, 1152

    def __init__(self, spec, base_dir="", aspect=16 / 9):
        self.TH = int(round(self.TW / aspect))
        self.els = spec["elements"] if isinstance(spec, dict) else spec
        self.base = Path(base_dir)
        self.aspect = self.TW / self.TH
        for e in self.els:
            if e["type"] in ("write", "draw"):
                e["_s"] = [np.asarray(s, float) for s in e["strokes"] if len(s)]
                e["_cum"] = [_arclen(s, self.aspect) for s in e["_s"]]
                e["_tot"] = float(sum(c[-1] for c in e["_cum"])) or 1e-6
            if e["type"] == "parts":  # items from boardgen/make_board.mjs (the tutor's visual code), one PNG per part
                u0, v0, u1, v1 = e["rect"]
                w, h = max(1, int(round((u1 - u0) * self.TW))), max(1, int(round((v1 - v0) * self.TH)))
                for pt in e["parts"]:
                    src = Path(pt["src"]) if Path(pt["src"]).is_absolute() else self.base / pt["src"]
                    pt["_im"] = np.asarray(Image.open(src).convert("RGBA").resize((w, h), Image.LANCZOS)).astype(np.float32)
                    bx = pt["box"]
                    pt["_box"] = [bx[0] * w, bx[1] * h, bx[2] * w, bx[3] * h]
                e["_xy"] = (int(round(u0 * self.TW)), int(round(v0 * self.TH)))
                e["_xx"] = np.arange(w)[None, :] + 0.5
                e["_yy"] = np.arange(h)[:, None] + 0.5
            if e["type"] == "image":
                im = Image.open(self.base / e["src"] if not Path(e["src"]).is_absolute() else e["src"]).convert("RGBA")
                u0, v0, u1, v1 = e["rect"]
                w, h = max(1, int((u1 - u0) * self.TW)), max(1, int((v1 - v0) * self.TH))
                e["_im"] = im.resize((w, h), Image.LANCZOS)
        self.key = None
        self.tex = None

    # -------------------------------------------------------------------------------------------- state
    def _progress(self, e, t):
        if e["type"] in ("write", "draw"):
            if "times" in e:  # per-point times: fraction of points shown
                n = sum(len(s) for s in e["times"])
                return round(sum(int(tt <= t) for s in e["times"] for tt in s) / max(n, 1), 4)
            return round(ease((t - e["t0"]) / max(e["t1"] - e["t0"], 1e-3)), 4)
        if e["type"] == "image":
            return round(min(1.0, max(0.0, (t - e["t0"]) / max(e.get("dur", 0.6), 1e-3))), 3)
        if e["type"] == "parts":
            return tuple(round(ease((t - p["t0"]) / max(p["t1"] - p["t0"], 1e-3)), 3) for p in e["parts"])
        if e["type"] == "highlight":
            if t < e["t0"] or t > e.get("t1", 1e9):
                return 0.0
            return round(ease((t - e["t0"]) / e.get("draw", 0.5)), 3)
        if e["type"] == "zone":
            if t < e["t0"] or t > e.get("t1", 1e9):
                return 0.0
            return round(ease((t - e["t0"]) / 0.4), 3)
        return 0.0

    def at(self, t):
        """Premultiplied RGBA texture (4, TH, TW) as a torch tensor on the GPU, redrawn only when something changed."""
        import torch

        key = tuple(self._progress(e, t) for e in self.els)
        if key != self.key:
            self.key = key
            rgba = self.draw(key)
            a = torch.tensor(rgba, dtype=torch.float32, device="cuda").permute(2, 0, 1) / 255
            a[:3] *= a[3:4]
            self.tex = a
        return self.tex

    # -------------------------------------------------------------------------------------------- drawing
    def draw(self, prog):
        W, H = self.TW, self.TH
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        for e, p in zip(self.els, prog):
            typ = e["type"]
            if typ == "parts":
                self._parts(im, e, p)
                continue
            if p <= 0:
                continue
            if typ == "image":
                self._image(im, e, p)
                continue
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            if typ in ("write", "draw"):
                col = tuple(e.get("color", INK if typ == "write" else AXES)) + (255,)
                wd = e.get("width", 10 if typ == "write" else 7)
                if "times" in e:
                    self._timed(d, e, p, col, wd)
                else:
                    self._strokes(d, e, p * e["_tot"], col, wd)
            elif typ == "highlight":
                (u, v), r = e["at"], e.get("r", 0.05)
                n = max(2, int(64 * p))
                ang = np.linspace(-0.6 * math.pi, -0.6 * math.pi + 2.08 * math.pi * p, n)  # overshoots a bit, like a hand
                pts = [((u + r * (H / W) * math.cos(a)) * W, (v + r * math.sin(a)) * H) for a in ang]  # r in v units, round in pixels
                d.line(pts, fill=tuple(e.get("color", HIGHLIGHT)) + (255,), width=e.get("width", 8), joint="curve")
            elif typ == "zone":
                u0, v0, u1, v1 = e["rect"]
                col = tuple(e.get("color", ZONE)) + (int(255 * p),)
                n = 48
                for k in range(0, n, 2):
                    a, b = k / n, (k + 1) / n
                    for P, Q in (((u0 + (u1 - u0) * a, v0), (u0 + (u1 - u0) * b, v0)),
                                 ((u0 + (u1 - u0) * a, v1), (u0 + (u1 - u0) * b, v1)),
                                 ((u0, v0 + (v1 - v0) * a), (u0, v0 + (v1 - v0) * b)),
                                 ((u1, v0 + (v1 - v0) * a), (u1, v0 + (v1 - v0) * b))):
                        d.line([(P[0] * W, P[1] * H), (Q[0] * W, Q[1] * H)], fill=col, width=9)
            im = Image.alpha_composite(im, layer)
        return np.asarray(im)

    def _strokes(self, d, e, L, col, wd):
        W, H = self.TW, self.TH
        r = wd / 2 - 0.5
        for s, c in zip(e["_s"], e["_cum"]):
            if L <= 0:
                break
            if len(s) == 1 or c[-1] < 1e-6:  # a dot / dab
                x, y = s[0][0] * W, s[0][1] * H
                d.ellipse([x - r, y - r, x + r, y + r], fill=col)
                L -= 1e-3
                continue
            if L >= c[-1]:
                pts = s
            else:
                k = int(np.searchsorted(c, L))
                f = (L - c[k - 1]) / max(c[k] - c[k - 1], 1e-9)
                pts = np.vstack([s[:k], s[k - 1] + f * (s[k] - s[k - 1])])
            xy = [(x * W, y * H) for x, y in pts]
            d.line(xy, fill=col, width=wd, joint="curve")
            for x, y in (xy[0], xy[-1]):
                d.ellipse([x - r, y - r, x + r, y + r], fill=col)
            L -= c[-1]

    def _timed(self, d, e, p, col, wd):
        n_all = sum(len(s) for s in e["times"])
        k_show = int(round(p * n_all))
        W, H = self.TW, self.TH
        r = wd / 2 - 0.5
        for s in e["_s"]:
            if k_show <= 0:
                break
            pts = s[:k_show]
            k_show -= len(s)
            xy = [(x * W, y * H) for x, y in pts]
            if len(xy) >= 2:
                d.line(xy, fill=col, width=wd, joint="curve")
            for x, y in (xy[0], xy[-1]):
                d.ellipse([x - r, y - r, x + r, y + r], fill=col)

    def _parts(self, im, e, prog):
        acc = None
        for pt, p in zip(e["parts"], prog):
            if p <= 0:
                continue
            a = pt["_im"].copy()
            x0, y0, x1, y1 = pt["_box"]
            soft = 10.0
            if p < 1:
                m = pt["mode"]
                if m == "wipe_rtl":  # text in Arabic appears from its right end
                    edge = x1 - p * (x1 - x0 + soft)
                    a[..., 3] *= np.clip((e["_xx"] - edge) / soft, 0, 1)
                elif m == "wipe_ltr":
                    edge = x0 + p * (x1 - x0 + soft)
                    a[..., 3] *= np.clip((edge - e["_xx"]) / soft, 0, 1)
                elif m == "wipe_ttb":
                    edge = y0 + p * (y1 - y0 + soft)
                    a[..., 3] *= np.clip((edge - e["_yy"]) / soft, 0, 1)
                else:
                    a[..., 3] *= p
            if acc is None:
                acc = a
            else:  # "over" in straight alpha
                ao = a[..., 3:4] / 255
                ab = acc[..., 3:4] / 255
                out_a = ao + ab * (1 - ao)
                acc[..., :3] = (a[..., :3] * ao + acc[..., :3] * ab * (1 - ao)) / np.maximum(out_a, 1e-6)
                acc[..., 3:4] = out_a * 255
        if acc is not None:
            im.alpha_composite(Image.fromarray(acc.clip(0, 255).astype(np.uint8)), e["_xy"])

    def _image(self, im, e, p):
        u0, v0 = e["rect"][:2]
        src = e["_im"].copy()
        a = np.asarray(src).astype(np.float32)
        if e.get("mode", "fade") == "wipe":  # soft left-to-right wipe
            w = a.shape[1]
            x = np.arange(w) / max(w - 1, 1)
            ramp = np.clip((p * 1.15 - x) / 0.15, 0, 1)
            a[..., 3] *= ramp[None, :]
        else:
            a[..., 3] *= p
        im.alpha_composite(Image.fromarray(a.astype(np.uint8)), (int(u0 * self.TW), int(v0 * self.TH)))


# ------------------------------------------------------------------------------------------------ specs
def parabola(rect, a=1.0, b=3.0, c=-10.0, xr=(-6.5, 3.5), yr=None, n=120):
    """Axes + y = a x^2 + b x + c drawn into rect [u0,v0,u1,v1] -> (axes strokes, curve stroke)."""
    u0, v0, u1, v1 = rect
    xs = np.linspace(xr[0], xr[1], n)
    ys = a * xs ** 2 + b * xs + c
    if yr is None:
        yr = (min(ys.min(), 0) - 1, max(ys.max(), 0) + 1)
    U = lambda x: u0 + (x - xr[0]) / (xr[1] - xr[0]) * (u1 - u0)  # noqa: E731
    V = lambda y: v1 - (y - yr[0]) / (yr[1] - yr[0]) * (v1 - v0)  # noqa: E731
    axes = [[[U(xr[0]), V(0)], [U(xr[1]), V(0)]], [[U(0), V(yr[0])], [U(0), V(yr[1])]]]
    for x in range(int(math.ceil(xr[0])), int(math.floor(xr[1])) + 1):  # small ticks
        if x != 0:
            axes.append([[U(x), V(0) - 0.006], [U(x), V(0) + 0.006]])
    ok = (ys >= yr[0]) & (ys <= yr[1])
    curve = [[U(x), V(y)] for x, y in zip(xs[ok], ys[ok])]
    return axes, [curve]


def demo_spec(side, graph_rect=(0.06, 0.36, 0.42, 0.95)):
    """Board spec for the 30 s demo from a motion side json (v3 events): the ink writes itself on the old write
    times, x^2 highlight while pointing, a parabola of y = x^2 + 3x - 10 draws itself after the pointing, the dashed
    hand-over zone. Used until the motion agent's v2 event json lands."""
    ev = side["events"]
    els = []
    for it in side["ink"]:
        strokes = [s["uv"] for s in it["strokes"]]
        ts = [t for s in it["strokes"] for t in s["t"]]
        els.append({"type": "write", "id": it["id"], "strokes": strokes, "t0": min(ts), "t1": max(ts)})
    pt = next((e for e in ev if e["type"] == "point"), None)
    if pt:
        els.append({"type": "highlight", "id": "x2", "at": pt["at"], "r": 0.05, "t0": pt["t_start"] + 0.4,
                    "t1": pt["t_end"] + 1.5})
        g0 = pt["t_end"] + 0.3
        axes, curve = parabola(graph_rect)
        els.append({"type": "draw", "id": "axes", "strokes": axes, "t0": g0, "t1": g0 + 0.8, "width": 5})
        els.append({"type": "draw", "id": "parabola", "strokes": curve, "t0": g0 + 0.9, "t1": g0 + 2.6,
                    "color": [180, 40, 40], "width": 8})
    ho = next((e for e in ev if e["type"] == "handover"), None)
    if ho:
        els.append({"type": "zone", "id": "zone", "rect": ho["zone"], "t0": ho["t_start"]})
    return {"elements": els}


def load_spec(path_or_side, side=None):
    """A spec file, or (if none) the demo spec from the side json."""
    if path_or_side and Path(path_or_side).exists():
        return json.loads(Path(path_or_side).read_text())
    return demo_spec(side)
