"""Face landmarks and the person silhouette on one still image (CPU, MediaPipe only: FaceDetection, FaceMesh,
SelfieSegmentation from the mediapipe wheel itself, nothing downloaded; never InsightFace, which is non-commercial).
Used by the factory's photo check (stage a, photo.py) and auto-calibration (stage b, calib.py)."""
import numpy as np

# FaceMesh indices (468 + 10 iris with refine_landmarks)
FOREHEAD, CHIN, NOSE_TIP = 10, 152, 1
EYE_OUT_R, EYE_OUT_L, EYE_IN_R, EYE_IN_L = 33, 263, 133, 362
EAR_R, EAR_L = 234, 454
EYES = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246,
        263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]
BROWS = [70, 63, 105, 66, 107, 336, 296, 334, 293, 300]
OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149,
        150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
LIPS = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 185, 40, 39, 37, 0, 267, 269, 270, 409]


def load_rgb(path):
    from PIL import Image, ImageOps
    im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    return np.asarray(im)


def faces(rgb):
    """[(score, (x0, y0, x1, y1))] of every face (full-range detector), best first."""
    import mediapipe as mp
    h, w = rgb.shape[:2]
    with mp.solutions.face_detection.FaceDetection(model_selection=1, min_detection_confidence=0.5) as fd:
        r = fd.process(np.ascontiguousarray(rgb))
    out = []
    for d in r.detections or []:
        b = d.location_data.relative_bounding_box
        out.append((float(d.score[0]), (b.xmin * w, b.ymin * h, (b.xmin + b.width) * w, (b.ymin + b.height) * h)))
    return sorted(out, key=lambda x: -x[0])


def landmarks(rgb):
    """(478, 2) FaceMesh landmarks in image px (static image, iris refined), or None."""
    import mediapipe as mp
    h, w = rgb.shape[:2]
    with mp.solutions.face_mesh.FaceMesh(static_image_mode=True, max_num_faces=1, refine_landmarks=True,
                                         min_detection_confidence=0.5) as fm:
        r = fm.process(np.ascontiguousarray(rgb))
    if not r.multi_face_landmarks:
        return None
    return np.array([[p.x * w, p.y * h] for p in r.multi_face_landmarks[0].landmark], np.float64)


def selfie(rgb):
    """(h, w) float in [0, 1]: person (hair, face, clothes) vs background (SelfieSegmentation general model)."""
    import mediapipe as mp
    with mp.solutions.selfie_segmentation.SelfieSegmentation(model_selection=0) as ss:
        m = ss.process(np.ascontiguousarray(rgb)).segmentation_mask
    return np.clip(np.asarray(m, np.float32), 0, 1)


def bg_model(rgb, seg):
    """A smooth background (quadratic in x, y per channel) fitted on the pixels the segmentation is sure are wall.
    Returns (model (h, w, 3) float32, residual std of the wall pixels per channel, share of the frame that is wall)."""
    h, w = rgb.shape[:2]
    sure = seg < 0.15
    ys, xs = np.nonzero(sure)
    if len(xs) < 500:
        return np.zeros((h, w, 3), np.float32) + rgb.reshape(-1, 3).mean(0), np.array([99.0] * 3), float(sure.mean())
    k = max(1, len(xs) // 40000)
    xs, ys = xs[::k], ys[::k]
    u, v = xs / w - 0.5, ys / h - 0.5
    A = np.stack([np.ones_like(u), u, v, u * u, v * v, u * v], 1)
    gy, gx = np.mgrid[0:h, 0:w]
    U, V = gx / w - 0.5, gy / h - 0.5
    B = np.stack([np.ones_like(U), U, V, U * U, V * V, U * V], -1)
    model = np.empty((h, w, 3), np.float32)
    res = []
    for c in range(3):
        y = rgb[ys, xs, c].astype(np.float64)
        coef = np.linalg.lstsq(A, y, rcond=None)[0]
        res.append(float(np.std(y - A @ coef)))
        model[..., c] = B @ coef
    return model, np.array(res), float(sure.mean())


def person(rgb, seg=None):
    """(h, w) bool silhouette: the segmentation OR a clear colour difference from the fitted plain wall (sharp edges,
    and hair the segmentation misses). Returns (mask, seg, wall residual std, wall share)."""
    import cv2
    seg = selfie(rgb) if seg is None else seg
    bg, res, share = bg_model(rgb, seg)
    d = np.abs(rgb.astype(np.float32) - bg).max(-1)
    thr = max(18.0, 4.0 * float(res.max()))
    m = (seg > 0.5) | ((d > thr) & (seg > 0.05))
    m = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, 8)
    if n > 1:  # the biggest blob only (the person)
        m = lab == 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
    return m.astype(bool), seg, res, share


def row_span(mask, y):
    xs = np.nonzero(mask[int(y)])[0]
    return (int(xs.min()), int(xs.max())) if len(xs) else None


def geometry(lm):
    """The landmark measures the factory uses (image px)."""
    eyes = lm[EYES]
    ed = float(np.linalg.norm(lm[EYE_OUT_L] - lm[EYE_OUT_R]))
    return {"forehead_y": float(lm[FOREHEAD, 1]), "chin_y": float(lm[CHIN, 1]), "chin_x": float(lm[CHIN, 0]),
            "face_h": float(lm[CHIN, 1] - lm[FOREHEAD, 1]),
            "eye_mid": [float(eyes[:, 0].min() + eyes[:, 0].max()) / 2, float(eyes[:, 1].min() + eyes[:, 1].max()) / 2],
            "eye_box": [float(eyes[:, 0].min()), float(eyes[:, 1].min()), float(eyes[:, 0].max()), float(eyes[:, 1].max())],
            "eye_dist": ed, "brow_y": float(lm[BROWS, 1].min()),
            "ears_mid_x": float(lm[[EAR_R, EAR_L], 0].mean()), "nose": [float(lm[NOSE_TIP, 0]), float(lm[NOSE_TIP, 1])],
            "oval_box": [float(lm[OVAL, 0].min()), float(lm[OVAL, 1].min()), float(lm[OVAL, 0].max()), float(lm[OVAL, 1].max())],
            "mouth_box": [float(lm[LIPS, 0].min()), float(lm[LIPS, 1].min()), float(lm[LIPS, 0].max()), float(lm[LIPS, 1].max())]}


def pose(lm):
    """(yaw_deg, pitch_ratio, roll_deg) from 2-D landmarks: yaw from the nose tip against the ears' midpoint (as a share
    of the face width, ~ sin(yaw)), roll from the eye line, pitch as the nose tip's height between eyes and chin
    (frontal ~0.45)."""
    import math
    w = float(lm[EAR_L, 0] - lm[EAR_R, 0])
    yaw = math.degrees(math.asin(max(-1.0, min(1.0, 2 * (lm[NOSE_TIP, 0] - (lm[EAR_L, 0] + lm[EAR_R, 0]) / 2) / max(1.0, w)))))
    dx, dy = lm[EYE_OUT_L] - lm[EYE_OUT_R]
    roll = math.degrees(math.atan2(dy, dx))
    ey = (lm[EYE_OUT_L, 1] + lm[EYE_OUT_R, 1]) / 2
    pitch = float((lm[NOSE_TIP, 1] - ey) / max(1.0, lm[CHIN, 1] - ey))
    return round(yaw, 2), round(pitch, 3), round(roll, 2)
