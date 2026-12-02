"""Text / maths -> pen stroke paths in board coordinates (u, v in [0,1], origin top-left, v down).

The glyphs are rasterised (matplotlib: mathtext for maths; Arabic is shaped with arabic_reshaper + python-bidi),
thinned to a one-pixel centre line (skimage), traced into polylines and simplified. Strokes are ordered in
writing direction (right-to-left for Arabic, left-to-right for maths/Latin). This is only a helper for scripts
that have no stroke data: compose() takes any stroke paths.
"""
import numpy as np


DEJAVU = ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]


def _render_mask(text, math, px_h=160, rtl=False):
    """Bool glyph mask. Arabic: shaped (arabic_reshaper) and put in visual order (python-bidi), drawn with PIL
    (no extra bidi there). Maths: matplotlib mathtext."""
    if rtl or not math:
        from pathlib import Path
        from PIL import Image, ImageDraw, ImageFont
        import matplotlib
        s = text
        if rtl:
            import arabic_reshaper
            from bidi.algorithm import get_display
            s = get_display(arabic_reshaper.reshape(text))
        fp = next((f for f in DEJAVU if Path(f).exists()),
                  str(Path(matplotlib.get_data_path()) / "fonts/ttf/DejaVuSans.ttf"))
        font = ImageFont.truetype(fp, 90, layout_engine=ImageFont.Layout.BASIC)  # no raqm: we shaped it
        im = Image.new("L", (90 * (len(s) + 2), 200), 255)
        ImageDraw.Draw(im).text((20, 30), s, font=font, fill=0)
        img = np.asarray(im) < 128
    else:
        import matplotlib
        matplotlib.use("Agg")
        from matplotlib.figure import Figure
        from matplotlib.backends.backend_agg import FigureCanvasAgg
        fig = Figure(figsize=(12, 2), dpi=100)
        FigureCanvasAgg(fig)
        fig.patch.set_facecolor("white")
        fig.text(0.02, 0.35, f"${text}$", fontsize=60, color="black")
        fig.canvas.draw()
        img = np.asarray(fig.canvas.buffer_rgba())[..., 0] < 128
    ys, xs = np.nonzero(img)
    return img[ys.min() - 2:ys.max() + 3, xs.min() - 2:xs.max() + 3]


def thin(img):
    """Zhang-Suen thinning (bool image -> one-pixel centre lines). numpy only."""
    im = np.pad(img.astype(np.uint8), 1)
    while True:
        changed = False
        for step in (0, 1):
            P = [np.roll(np.roll(im, -dy, 0), -dx, 1) for dy, dx in
                 ((-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1))]  # P2..P9
            B = sum(P)
            seq = P + [P[0]]
            A = sum(((seq[i] == 0) & (seq[i + 1] == 1)).astype(np.uint8) for i in range(8))
            p2, p4, p6, p8 = P[0], P[2], P[4], P[6]
            if step == 0:
                c = (p2 * p4 * p6 == 0) & (p4 * p6 * p8 == 0)
            else:
                c = (p2 * p4 * p8 == 0) & (p2 * p6 * p8 == 0)
            rm = (im == 1) & (B >= 2) & (B <= 6) & (A == 1) & c
            if rm.any():
                im[rm] = 0
                changed = True
        if not changed:
            break
    return im[1:-1, 1:-1].astype(bool)


def _trace(sk):
    """Skeleton bool image -> list of (N,2) pixel polylines (x, y)."""
    H, W = sk.shape
    pts = set(zip(*np.nonzero(sk)))
    nb = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]

    def neigh(p):
        return [(p[0] + a, p[1] + b) for a, b in nb if (p[0] + a, p[1] + b) in pts]

    deg = {p: len(neigh(p)) for p in pts}
    used_edges = set()
    paths = []

    def walk(start):
        path = [start]
        cur, prev_dir = start, None
        while True:
            cands = [n for n in neigh(cur) if frozenset((cur, n)) not in used_edges]
            if not cands:
                break
            if prev_dir is not None:
                cands.sort(key=lambda n: -((n[0] - cur[0]) * prev_dir[0] + (n[1] - cur[1]) * prev_dir[1]))
            # prefer 4-neighbours to avoid diagonal shortcuts around corners
            nxt = cands[0]
            used_edges.add(frozenset((cur, nxt)))
            # also burn the edges that would make tiny triangles
            for n in neigh(cur):
                if n != nxt and n in neigh(nxt):
                    used_edges.add(frozenset((cur, n)))
            prev_dir = (nxt[0] - cur[0], nxt[1] - cur[1])
            path.append(nxt)
            cur = nxt
            if deg[cur] > 2 and len(path) > 2:
                break
        return path

    order = sorted(pts, key=lambda p: (deg[p] != 1, p[1], p[0]))
    for p in order:
        while any(frozenset((p, n)) not in used_edges for n in neigh(p)):
            pa = walk(p)
            if len(pa) > 1:
                paths.append(pa)
    # join paths that meet end-to-end at junctions with nearly straight continuation
    out = [np.array([(x, y) for (y, x) in pa], float) for pa in paths]
    return [p for p in out if len(p) >= 3 or np.linalg.norm(p[-1] - p[0]) > 3]


def _merge(paths, tol=2.5):
    """Greedily concatenate polylines whose ends touch (fewer pen lifts)."""
    paths = [p.copy() for p in paths]
    merged = True
    while merged:
        merged = False
        for i in range(len(paths)):
            for j in range(len(paths)):
                if i == j or paths[i] is None or paths[j] is None:
                    continue
                a, b = paths[i], paths[j]
                for ra, rb in ((False, False), (False, True), (True, False), (True, True)):
                    A = a[::-1] if ra else a
                    B = b[::-1] if rb else b
                    if np.linalg.norm(A[-1] - B[0]) <= tol:
                        d1 = A[-1] - A[max(0, len(A) - 4)]
                        d2 = B[min(len(B) - 1, 3)] - B[0]
                        c = (d1 @ d2) / (np.linalg.norm(d1) * np.linalg.norm(d2) + 1e-9)
                        if c > 0.3:
                            paths[i] = np.concatenate([A, B[1:]])
                            paths[j] = None
                            merged = True
                            break
                if merged:
                    break
            if merged:
                break
    return [p for p in paths if p is not None]


def _rdp(p, eps):
    if len(p) < 3:
        return p
    a, b = p[0], p[-1]
    ab = b - a
    n = np.linalg.norm(ab)
    d = (np.abs(ab[0] * (p[:, 1] - a[1]) - ab[1] * (p[:, 0] - a[0])) / n if n > 1e-9
         else np.linalg.norm(p - a, axis=1))
    i = int(np.argmax(d))
    if d[i] > eps:
        return np.concatenate([_rdp(p[:i + 1], eps)[:-1], _rdp(p[i:], eps)])
    return np.stack([a, b])


def _resample(p, step):
    seg = np.linalg.norm(np.diff(p, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    if s[-1] < 1e-9:
        return p[:1]
    n = max(2, int(np.ceil(s[-1] / step)) + 1)
    t = np.linspace(0, s[-1], n)
    return np.stack([np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])], -1)


def text_strokes(text, at, height=0.075, math=False, rtl=None, anchor=None):
    """Strokes (list of (N,2) arrays of board (u,v)) for `text` placed with its top at at[1].
    anchor: 'left' (at = top-left; default for LTR) or 'right' (at = top-right; default for RTL).
    height: board-v units of the glyph box (the board is 16:9, so u units are 9/16 of v units in metres)."""
    if rtl is None:
        rtl = any("؀" <= ch <= "ۿ" for ch in text)
    anchor = anchor or ("right" if rtl else "left")
    img = _render_mask(text, math, rtl=rtl)
    H, Wp = img.shape
    # dots (Arabic i'jam, the dot of i, ...): small blobs become one short dab each instead of a traced skeleton
    from scipy import ndimage
    lab, n = ndimage.label(img, structure=np.ones((3, 3)))
    dots = []
    keep = img.copy()
    for k, sl in enumerate(ndimage.find_objects(lab), 1):
        h, w = sl[0].stop - sl[0].start, sl[1].stop - sl[1].start
        if max(h, w) < 0.2 * H:
            ys, xs = np.nonzero(lab[sl] == k)
            cy, cx = ys.mean() + sl[0].start, xs.mean() + sl[1].start
            dots.append(np.array([[cx - max(1.5, w * 0.25), cy], [cx + max(1.5, w * 0.25), cy]]))
            keep[lab == k] = False
    sk = thin(keep)
    paths = _merge(_trace(sk)) + dots
    sc_v = height / H
    sc_u = sc_v * 9 / 16  # same metric scale on the 16:9 board
    width_u = Wp * sc_u
    u0 = at[0] if anchor == "left" else at[0] - width_u
    out = []
    for p in paths:
        if len(p) > 2:
            p = _rdp(p, 0.8)
            p = _resample(p, 3.0)
        uv = np.stack([u0 + p[:, 0] * sc_u, at[1] + p[:, 1] * sc_v], -1)
        if len(uv) >= 2 and np.linalg.norm(uv[-1] - uv[0]) + np.linalg.norm(np.diff(uv, axis=0), axis=1).sum() > 0.0008:
            out.append(uv)
    # writing order: by horizontal position in reading direction; within a stroke start from the reading side
    key = (lambda s: -s[:, 0].max()) if rtl else (lambda s: s[:, 0].min())
    out.sort(key=key)
    out = [s[::-1] if (rtl and s[0, 0] < s[-1, 0]) or (not rtl and s[0, 0] > s[-1, 0] + 1e-3
                                                         and abs(s[0, 1] - s[-1, 1]) < 0.02) else s for s in out]
    return out
