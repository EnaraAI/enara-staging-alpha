"""Realism tools (owner, 3 Dec: "the head moves left and right in a strange way; the result must look natural").

1. Head pose per frame (yaw / pitch / roll, degrees) from MediaPipe FaceMesh landmarks via solvePnP on STABLE points
   only (eyes, nose ridge, temples, forehead; never the mouth or jaw), against MediaPipe's canonical 3D face.
   pose_report(out, src) says how far an output's head turns away from the source clip's own head, and how jittery it
   is, so "natural" is a number, not only an eye judgement.
2. mouth_paste: the head STAYS the clip's own head. Only the lower face (lips, jaw, chin) comes from the talking-head
   model's frame: aligned on the upper face, then each lip/jaw landmark is moved to the model's position while every
   other landmark stays where the clip has it (piecewise-affine warp), and only that region is blended in.
"""
import numpy as np

STABLE = [33, 133, 362, 263, 168, 6, 197, 195, 5, 4, 1, 234, 454, 10, 151, 9, 70, 300, 105, 334]
ALIGN = [33, 133, 362, 263, 168, 6, 197, 195, 5, 4, 1, 98, 327]
# lips (outer + inner) and the lower jaw / chin contour (MediaPipe FaceMesh indices)
LIPS = sorted({61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 185, 40, 39, 37, 0, 267, 269, 270, 409,
               78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 191, 80, 81, 82, 13, 312, 311, 310, 415})
JAW = [172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397,
       58, 288, 18, 200, 199, 175, 83, 313, 201, 421, 182, 406, 106, 335, 204, 424, 32, 262, 194, 418, 211, 431]
REGION = sorted(set(LIPS) | set(JAW))
# lower-face blend polygon: cheek -> jaw -> chin -> jaw -> cheek, closed under the nose
POLY = [132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361, 323,
        411, 427, 436, 426, 327, 2, 98, 206, 216, 207, 187, 93]

_CANON = None


def _canonical():
    """MediaPipe canonical face (468 x 3, cm); falls back to a 6-point generic model if the file is missing."""
    global _CANON
    if _CANON is not None:
        return _CANON
    try:
        import os

        import mediapipe as mp
        p = os.path.join(os.path.dirname(mp.__file__), "modules/face_geometry/data/canonical_face_model.obj")
        v = [list(map(float, ln.split()[1:4])) for ln in open(p) if ln.startswith("v ")]
        _CANON = np.array(v[:468], np.float64)
    except Exception:  # noqa: BLE001
        _CANON = False
    return _CANON


def head_pose(lm, w, h):
    """(yaw, pitch, roll) in degrees for one frame's (468, 2) landmarks in pixels; None if lm is None."""
    import cv2
    if lm is None:
        return None
    can = _canonical()
    if can is False:
        idx = [1, 152, 33, 263, 168, 6]
        obj = np.array([[0, 0, 0], [0, -63.6, -12.5], [-43.3, 32.7, -26], [43.3, 32.7, -26], [0, 40, -20],
                        [0, 30, -18]], np.float64)
        img = lm[idx].astype(np.float64)
    else:
        obj = can[STABLE] * np.array([1, -1, -1])  # canonical is y-up / z-out; image is y-down / z-in
        img = lm[STABLE].astype(np.float64)
    f = float(max(w, h))
    K = np.array([[f, 0, w / 2], [0, f, h / 2], [0, 0, 1]], np.float64)
    ok, rvec, _ = cv2.solvePnP(obj, img, K, None, flags=cv2.SOLVEPNP_ITERATIVE)
    if not ok:
        return None
    R, _ = cv2.Rodrigues(rvec)
    sy = np.hypot(R[0, 0], R[1, 0])
    pitch = np.degrees(np.arctan2(R[2, 1], R[2, 2]))
    yaw = np.degrees(np.arctan2(-R[2, 0], sy))
    roll = np.degrees(np.arctan2(R[1, 0], R[0, 0]))
    pitch = (pitch + 180) % 360 - 180
    if pitch > 90:
        pitch -= 180
    elif pitch < -90:
        pitch += 180
    return np.array([yaw, pitch, roll])


def poses(lms, w, h):
    out = np.full((len(lms), 3), np.nan)
    for i, lm in enumerate(lms):
        p = head_pose(lm, w, h)
        if p is not None:
            out[i] = p
    return out


def _jitter(p):
    """Mean |second difference| of the pose track (deg / frame^2): high = shaky, not smooth."""
    d2 = np.abs(np.diff(p, n=2, axis=0))
    return float(np.nanmean(d2)) if np.isfinite(d2).any() else None


def pose_report(p_out, p_src=None):
    """Numbers for one output pose track (T, 3) and, if given, its source clip's own track."""
    r = {"range_deg": [round(float(np.nanpercentile(p_out[:, k], 95) - np.nanpercentile(p_out[:, k], 5)), 1)
                       for k in range(3)],
         "jitter": None if _jitter(p_out) is None else round(_jitter(p_out), 3),
         "tracked": round(float(np.isfinite(p_out[:, 0]).mean()), 3)}
    if p_src is not None:
        dev = p_out - p_src
        r["dev_p95_deg"] = [round(float(np.nanpercentile(np.abs(dev[:, k]), 95)), 1) for k in range(3)]
        r["extra_sway_deg"] = round(float(np.nanmax(np.nanstd(dev, axis=0))), 2)
        js = _jitter(p_src)
        r["src_jitter"] = None if js is None else round(js, 3)
    return r


def smooth_tracks(lms, k=1):
    """Centred moving average (2k+1 frames) of landmark tracks; None frames are filled from neighbours."""
    n = len(lms)
    last = next((x for x in lms if x is not None), None)
    if last is None:
        return lms
    filled = []
    for x in lms:
        last = x if x is not None else last
        filled.append(last)
    arr = np.stack(filled).astype(np.float64)
    out = arr.copy()
    for i in range(n):
        a, b = max(0, i - k), min(n, i + k + 1)
        out[i] = arr[a:b].mean(0)
    return [out[i] if lms[i] is not None else None for i in range(n)]


def mouth_paste(src, gen, ls, lg, feather_frac=0.035, tone=1.0):
    """src: (H, W, 3) clip frame, gen: the talking-head frame placed in the same canvas, ls / lg their landmarks.
    Returns (frame, ok). The head pose, eyes, nose and outline stay the clip's; lips / jaw / chin come from gen."""
    import cv2
    from skimage.transform import PiecewiseAffineTransform, warp

    if ls is None or lg is None:
        return src, False
    M, _ = cv2.estimateAffinePartial2D(lg[ALIGN].astype(np.float32), ls[ALIGN].astype(np.float32),
                                       method=cv2.LMEDS)
    if M is None:
        return src, False
    H, W = src.shape[:2]
    lg2 = np.c_[lg, np.ones(len(lg))] @ M.T
    T = ls.astype(np.float64).copy()
    T[REGION] = lg2[REGION]
    # work only in a box around the lower face (speed); landmarks inside it + fixed box corners anchor the warp
    fw = ls[454, 0] - ls[234, 0]
    pts = np.vstack([T[POLY], ls[POLY]])
    mn, mx = pts.min(0), pts.max(0)
    pad = 0.15 * (mx - mn) + 4
    x0, y0 = int(max(0, mn[0] - pad[0])), int(max(0, mn[1] - pad[1]))
    x1, y1 = int(min(W, mx[0] + pad[0])), int(min(H, mx[1] + pad[1]))
    gw = cv2.warpAffine(gen, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    gc = gw[y0:y1, x0:x1].astype(np.float64) / 255.0
    off = np.array([x0, y0], np.float64)
    ch, cw = gc.shape[:2]
    inside = np.where((T[:, 0] > x0 + 2) & (T[:, 0] < x1 - 2) & (T[:, 1] > y0 + 2) & (T[:, 1] < y1 - 2))[0]
    corners = np.array([[0, 0], [cw - 1, 0], [0, ch - 1], [cw - 1, ch - 1], [cw / 2, 0], [cw / 2, ch - 1],
                        [0, ch / 2], [cw - 1, ch / 2]], np.float64)
    dst_pts = np.vstack([T[inside] - off, corners])
    src_pts = np.vstack([lg2[inside] - off, corners])
    tf = PiecewiseAffineTransform()
    if not tf.estimate(dst_pts, src_pts):  # maps output (target) coords -> input (gen) coords
        return src, False
    gwarp = warp(gc, tf, output_shape=(ch, cw), mode="edge")
    mk = np.zeros((ch, cw), np.float32)
    cv2.fillPoly(mk, [(T[POLY] - off).astype(np.int32)], 1.0)
    fe = max(1.5, feather_frac * fw)
    mk = cv2.erode(mk, np.ones((3, 3), np.uint8), iterations=int(max(1, fe // 2)))
    mk = cv2.GaussianBlur(mk, (0, 0), fe)[..., None]
    sc = src[y0:y1, x0:x1].astype(np.float64) / 255.0
    inner = mk[..., 0] > 0.5
    if tone and inner.any():  # match the generated skin to the clip's light (mean / std inside the region)
        for c in range(3):
            a, b = gwarp[..., c][inner], sc[..., c][inner]
            gwarp[..., c] = (gwarp[..., c] - a.mean()) * (b.std() / max(a.std(), 1e-4)) ** 0.5 + b.mean()
    out = src.copy()
    blend = sc * (1 - mk) + np.clip(gwarp, 0, 1) * mk
    out[y0:y1, x0:x1] = (blend * 255).clip(0, 255).astype(np.uint8)
    return out, True


def mouth_paste_args(a):
    """ProcessPool helper: a = (src, gen, ls, lg)."""
    return mouth_paste(*a)
