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
