"""Hand integrity check for body clips (6 Dec, gesture library). numpy + OpenCV only (runs on any image).

The v2 hands broke up into grey see-through holes for a few frames during fast motion. The frame-difference check did
not see it (the whole frame changes little). This looks at the hands themselves:

* skin mask (HSV: orange hue, saturation 0.18-0.75, not dark; the beige T-shirt and grey wall have low saturation),
  minus the head and neck (the skin blob of the start frame's upper part, dilated);
* continuity: skin pixels that are skin in BOTH neighbour frames but not in this one (a hole punched in a hand that
  is there before and after). Share of the neighbours' common skin; normal motion stays under ~0.08;
* area dip: hand skin area of the frame against the median of the 7 frames around it; a see-through hand loses a
  third or more of its area for a few frames, a real gesture changes it smoothly.

A frame fails when continuity > 0.12 or area dip < 0.8 (with enough hand skin around to judge). On the v2 clips
(25 fps, RAFT retime) it flags the count clip at 13-15 / 93-96 and point-left at 24 / 91-92 (the frames with the grey
holes) and nothing in the four clean clips.
"""
import cv2
import numpy as np

MISS_MAX = 0.12
DIP_MIN = 0.8


def skin(f):
    hsv = cv2.cvtColor(np.ascontiguousarray(f), cv2.COLOR_RGB2HSV).astype(np.float32)
    h, s, v = hsv[..., 0] * 2, hsv[..., 1] / 255, hsv[..., 2] / 255
    m = (((h < 35) | (h > 340)) & (s > 0.18) & (s < 0.75) & (v > 0.3)).astype(np.uint8)
    return cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0


def head_mask(start):
    """Head + neck of the start frame: the biggest skin blob in its upper 60 %, dilated."""
    H = start.shape[0]
    sk = skin(start)
    top = np.zeros_like(sk)
    top[: int(H * 0.6)] = sk[: int(H * 0.6)]
    k, lab, st, _ = cv2.connectedComponentsWithStats(top.astype(np.uint8))
    head = np.zeros(sk.shape, np.uint8)
    if k > 1:
        head = (lab == 1 + int(np.argmax(st[1:, 4]))).astype(np.uint8)
    r = max(2, H // 100)
    return cv2.dilate(head, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))) > 0


def series(frames, start):
    """Per frame: hand skin area, continuity miss (vs the two neighbours), area dip (vs the 7-frame median)."""
    st = start
    if st.shape[:2] != frames.shape[1:3]:
        st = cv2.resize(st, (frames.shape[2], frames.shape[1]), interpolation=cv2.INTER_AREA)
    head = head_mask(st)
    S = [skin(f) & ~head for f in frames]
    A = np.array([s.sum() for s in S], np.float64)
    n = len(frames)
    miss, dip = np.zeros(n), np.ones(n)
    min_area = 0.002 * frames.shape[1] * frames.shape[2]
    for t in range(1, n - 1):
        both = S[t - 1] & S[t + 1]
        nb = both.sum()
        if nb > min_area / 4:
            miss[t] = (both & ~S[t]).sum() / nb
        med = np.median(A[max(0, t - 3):t + 4])
        if med > min_area:
            dip[t] = A[t] / med
    return A, miss, dip


def check(frames, start):
    """Returns {bad: [frame indices], miss_max, dip_min, area_start}."""
    A, miss, dip = series(frames, start)
    bad = [int(t) for t in range(len(frames)) if miss[t] > MISS_MAX or dip[t] < DIP_MIN]
    return {"bad": bad, "miss_max": round(float(miss.max()), 3), "dip_min": round(float(dip.min()), 2),
            "area_start": int(A[0]), "area_max": int(A.max())}


# --- ghost of the rest-pose hands (5 Dec) ---------------------------------------------------------------------------
# The default teacher's g_praise left a faint dark copy of the resting right hand on the jacket while both hands were
# up (Wan kept a little of the start frame's hands). While the hands are away from their rest place, a pixel where
# they rested should look like the clothes around it; a ghost is a mix of clothes and skin: in Lab it sits on the line
# from a clothes colour (3 clusters of the ring around the rest place, this frame) toward the start frame's hand
# colour, 12-85 % of the way, within 5 Lab units of that line, and not within 6 of a clothes colour. The biggest such
# blob (after a small opening) over that hand's rest area is the frame's score; each hand is judged on its own while
# it is away, on its own (eroded) pixels; shading between two clothes colours or toward black is clean. On the 8
# default clips + g_praise_v2 (half size): old g_praise over GHOST_MIN in 14 frames (max 0.22), g_emphasis's shadow
# fold in 4 (max 0.12), every other clip 0.
GHOST_MIN = 0.10  # blob share of one hand's rest area
GHOST_FRAMES = 8  # frames over GHOST_MIN that fail a clip (a third of a second; a shadow fold flickers for 4)


def _lab(f):
    L = cv2.cvtColor(np.ascontiguousarray(f), cv2.COLOR_RGB2LAB).astype(np.float32)
    L[..., 1:] -= 128
    L[..., 0] *= 100 / 255
    return L


def rest_ghost(frames, start, masks=None):
    """frames (n,H,W,3) RGB and the start frame; best at about 640 px wide. Each resting hand (left / right half of
    the rest area) is judged on its own in the frames where it has left its place. Returns {bad, score_max,
    frames_up, rest_px} (bad = frames whose ghost blob is >= GHOST_MIN of that side's rest area; a clip fails with
    GHOST_FRAMES or more), or {skipped} when the start frame has no hands in its lower half."""
    st = start
    if st.shape[:2] != frames.shape[1:3]:
        st = cv2.resize(st, (frames.shape[2], frames.shape[1]), interpolation=cv2.INTER_AREA)
    H = st.shape[0]
    head = head_mask(st)
    ell = lambda k: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1))  # noqa: E731
    r = max(2, H // 90)
    sk0 = skin(st) & ~head
    sk0[: int(H * 0.5)] = False
    sk0 = cv2.morphologyEx(sk0.astype(np.uint8), cv2.MORPH_OPEN, ell(r))  # no thin skin-coloured seams
    k0, lab0, st0, _ = cv2.connectedComponentsWithStats(sk0)
    big0 = st0[1:, 4].max() if k0 > 1 else 0
    sk0 = np.isin(lab0, [i for i in range(1, k0) if st0[i, 4] >= 0.15 * big0])  # the hands, not specks
    A0 = int(sk0.sum())
    if A0 < 0.002 * st.shape[0] * st.shape[1]:
        return {"skipped": "no resting hands found in the start frame", "bad": []}
    cv2.setRNGSeed(0)
    s8 = sk0.astype(np.uint8)
    zone = cv2.erode(s8, ell(r)) > 0  # the hands' own pixels (a ghost sits there), not their edges
    ring = (cv2.dilate(s8, ell(5 * r)) > 0) & ~(cv2.dilate(s8, ell(2 * r)) > 0)
    s_mean = _lab(st)[sk0].mean(0)
    cx = int(np.nonzero(sk0)[1].mean())
    sides = []
    for lo, hi in ((0, cx), (cx, st.shape[1])):
        z = np.zeros_like(zone)
        z[:, lo:hi] = zone[:, lo:hi]
        a = int((sk0[:, lo:hi]).sum())
        if a > 0.1 * A0:
            sides.append((z, a))
    scores, bad = [], []
    for t, f in enumerate(frames):
        sk = skin(f) & ~head
        up = [(z, a) for z, a in sides if (sk & z).sum() / a <= 0.15]  # this hand has left its place
        if not up:
            continue
        L = _lab(f)
        rp = L[ring & ~sk]
        if len(rp) < 50:
            continue
        _, _, cen = cv2.kmeans(rp, 3, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 0.5), 3,
                               cv2.KMEANS_PP_CENTERS)
        b = 0.0
        near = cv2.dilate(sk.astype(np.uint8), ell(3 * r)) > 0  # a real hand's soft, shaded edge is not a ghost
        for z, a_side in up:
            sel = z & ~near
            if not sel.any():
                continue
            P = L[sel]
            g, clean = np.zeros(len(P), bool), np.zeros(len(P), bool)
            for c in cen:
                d = s_mean - c
                n2 = max(float(d @ d), 1.0)
                al = ((P - c) @ d) / n2
                res = np.linalg.norm(P - c - al[:, None] * d, axis=1)
                clean |= np.linalg.norm(P - c, axis=1) < 6
                g |= (al > 0.12) & (al < 0.85) & (res < 5)
            cl = list(cen) + [np.zeros(3, np.float32)]  # black: a clothes colour in shadow is clean too
            for i in range(len(cl)):  # shading between two clothes colours (shirt in a jacket's shadow) is clean
                for j in range(i + 1, len(cl)):
                    d = cl[j] - cl[i]
                    n2 = max(float(d @ d), 1.0)
                    al = np.clip(((P - cl[i]) @ d) / n2, 0, 1)
                    clean |= np.linalg.norm(P - cl[i] - al[:, None] * d, axis=1) < (2.5 if j == len(cen) else 4)
            m = np.zeros(zone.shape, np.uint8)
            m[sel] = g & ~clean
            m = cv2.morphologyEx(m, cv2.MORPH_OPEN, ell(max(1, r // 2)))
            k, _, stt, _ = cv2.connectedComponentsWithStats(m)
            if k > 1:
                b = max(b, float(stt[1:, 4].max()) / a_side)
            if masks is not None:  # debugging: (frame, flagged pixels)
                masks.append((t, m))
        scores.append(b)
        if b >= GHOST_MIN:
            bad.append(int(t))
    return {"bad": bad if len(bad) >= GHOST_FRAMES else [], "frames_over": len(bad), "frames_up": len(scores),
            "score_max": round(max(scores), 3) if scores else 0.0, "rest_px": A0}
