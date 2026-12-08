"""Ditto stage A (claude/lms-avatar-ditto, owner GO 8 Dec ~9:10 AM Cairo): Ditto (antgroup/ditto-talkinghead, Apache-2.0,
PyTorch weights) on our teacher, offline. Imported by ditto_a.py's GPU function (Ditto image, /opt/ditto on sys.path).

Licence changes to the official pipeline (nothing else changed):
- InsightFace (det_10g + 2d106det, non-commercial weights) is NOT downloaded and NOT constructed: the first-frame face
  box + 106 points that seed landmark203 come from MediaPipe Face Landmarker (Apache-2.0, already in Ditto's bundle as
  face_landmarker.task), 478 points mapped to the 68-point layout. landmark203 (= LivePortrait's MIT landmark.onnx) then
  refines the crop exactly as before.
- the cfg pickle is read with a restricted unpickler (numpy arrays only); the Cython blend is replaced by numpy.

Arms made here, per clip:
  full         Ditto's full render (official offline cfg) from the live start image's head crop, pasted back into the
               start frame and cut to the live head window (632x550) at the live 20 fps frame times
  full_canvas  the same on the live calm canvas's first frame (same canvas as the live arm), for reference
  cheap        Ditto's MOTION only, driven on the calm canvas's first frame, applied to our pipeline: the MuseTalk
               (checkpoint 4) mouth on the still base (ditto_mt.py arm "still") + Ditto's eye / brow states as a
               LivePortrait delta (render(state) - render(neutral)) in a feathered eye / brow mask + a 2D head warp
               (best-fit similarity of Ditto's pose-only keypoint motion, rotation and pose clamped to +-5 deg)
Plus the GPU time of the motion stage alone (HuBERT, DiT, stitch) on this card.
"""
import copy
import json
import math
import os
import pickle
import random
import subprocess
import sys
import time
import types

import numpy as np
import torch  # noqa: F401  (loaded before onnxruntime: its cuDNN 9 serves the CUDA provider)

sys.path.insert(0, "/opt/ditto")

# -- numpy blend in place of the Cython one (core/utils/blend uses pyximport) --
_bm = types.ModuleType("core.utils.blend")


def _blend_images_cy(mask, fg, bg, out):
    m = mask[..., None]
    out[:] = np.clip(m * fg + (1 - m) * bg, 0, 255).astype(np.uint8)


_bm.blend_images_cy = _blend_images_cy
sys.modules["core.utils.blend"] = _bm


class _SafeU(pickle.Unpickler):
    """Ditto's cfg pickles hold dicts, lists and numpy arrays only: anything else is refused."""

    def find_class(self, mod, name):
        if mod in ("numpy._core.multiarray", "numpy.core.multiarray") and name in ("_reconstruct", "scalar"):
            import numpy.core.multiarray as m
            return getattr(m, name)
        if mod == "numpy" and name in ("ndarray", "dtype"):
            return getattr(np, name)
        raise pickle.UnpicklingError(f"refused {mod}.{name}")


def safe_pkl(p):
    with open(p, "rb") as f:
        return _SafeU(f).load()


import core.atomic_components.cfg as CFG  # noqa: E402

CFG.load_pkl = safe_pkl
import core.atomic_components.source2info as S2I  # noqa: E402

# MediaPipe FaceMesh (478) -> the 68-point layout (same table as mt_ft.py)
MP68 = [127, 234, 132, 58, 172, 150, 176, 148, 152, 377, 400, 379, 397, 288, 361, 454, 356,
        70, 63, 105, 66, 107, 336, 296, 334, 293, 300, 168, 197, 5, 4, 75, 97, 2, 326, 305,
        33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373, 380,
        61, 39, 37, 0, 267, 269, 291, 405, 314, 17, 84, 181, 78, 82, 13, 312, 308, 317, 14, 87]


def _s2i_init(self, insightface_det_cfg, landmark106_cfg, landmark203_cfg, landmark478_cfg,
              appearance_extractor_cfg, motion_extractor_cfg):
    # InsightFace det / landmark106: not constructed (non-commercial weights)
    self.landmark203 = S2I.Landmark203(**landmark203_cfg)
    self.landmark478 = S2I.Landmark478(**landmark478_cfg)
    self.appearance_extractor = S2I.AppearanceExtractor(**appearance_extractor_cfg)
    self.motion_extractor = S2I.MotionExtractor(**motion_extractor_cfg)


def mp_points(self, img):
    lm = self.landmark478(img)
    if lm is None or len(lm) == 0:
        raise RuntimeError("MediaPipe found no face")
    h, w = img.shape[:2]
    return lm[0][:, :2] * np.array([w, h], np.float32)


def _s2i_crop(self, img, last_lmk=None, **kwargs):
    # official: det (InsightFace) -> landmark106 -> landmark203 -> crop; here: MediaPipe 478 -> 68 -> landmark203 -> crop
    if last_lmk is None:
        lmk_for_track = mp_points(self, img)[MP68]
    else:
        lmk_for_track = last_lmk
    crop_dct = S2I.crop_image(img, lmk_for_track, dsize=self.landmark203.dsize, scale=1.5, vy_ratio=-0.1, pt_crop_flag=False)
    lmk203 = self.landmark203(crop_dct["img_crop"], crop_dct["M_c2o"])
    ret_dct = S2I.crop_image(img, lmk203, dsize=512, scale=kwargs.get("crop_scale", 2.3),
                             vx_ratio=kwargs.get("crop_vx_ratio", 0), vy_ratio=kwargs.get("crop_vy_ratio", -0.125),
                             flag_do_rot=kwargs.get("crop_flag_do_rot", True), pt_crop_flag=False)
    return ret_dct["img_crop"], ret_dct["M_c2o"], lmk203


S2I.Source2Info.__init__ = _s2i_init
S2I.Source2Info._crop = _s2i_crop

from core.atomic_components.motion_stitch import _fix_gaze, bin66_to_degree, transform_keypoint  # noqa: E402
from stream_pipeline_offline import StreamSDK  # noqa: E402

EYE = [11, 13, 15, 16, 18]  # LivePortrait keypoints Ditto drives for the eyes (motion_stitch._eye)
BROW = [1, 2]  # LivePortrait's eyebrow keypoints (its expression editor moves these for the brows)
KEEP = [0, 1, 2, 4]  # the live card's 20 fps: 4 of every 5 frames at 25 fps (musetalk_live.KEEP)


def seed_all(s):
    random.seed(s)
    np.random.seed(s)
    torch.manual_seed(s)
    torch.cuda.manual_seed_all(s)


def ev(v):
    return int(round(v / 2)) * 2


def frames_20(n25):
    """indices (at 25 fps) of the live card's 20 fps frames: chunk k keeps frames k*5 + KEEP"""
    out = []
    k = 0
    while True:
        for q in KEEP:
            f = k * 5 + q
            if f >= n25:
                return out
            out.append(f)
        k += 1


def read_video(path):
    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                         "-of", "csv=p=0", path], capture_output=True, text=True, check=True)
    w, h = map(int, pr.stdout.strip().split(",")[:2])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


class Out:
    """rgb frames -> H.264 mp4 at fps, muxed with the clip's audio"""

    def __init__(self, path, w, h, fps, wav, crf=16):
        self.p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}",
                                   "-r", str(fps), "-i", "-", "-i", wav, "-map", "0:v", "-map", "1:a", "-c:v", "libx264",
                                   "-crf", str(crf), "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a",
                                   "128k", "-shortest", path], stdin=subprocess.PIPE)
        self.n = 0

    def put(self, fr):
        self.p.stdin.write(np.ascontiguousarray(fr).tobytes())
        self.n += 1

    def close(self):
        self.p.stdin.close()
        if self.p.wait() != 0:
            raise RuntimeError("ffmpeg writer failed")


def build_sdk(ck):
    root = f"{ck}/ditto_pytorch"
    for bad in ("aux_models/det_10g.onnx", "aux_models/2d106det.onnx"):
        if os.path.exists(f"{root}/{bad}"):
            raise RuntimeError(f"InsightFace file present: {bad} (must not be downloaded)")
    l478 = {"task_path": "aux_models/face_landmarker.task", "blaze_face_model_path": "", "face_mesh_model_path": "",
            "device": "cuda", "force_ori_type": True}
    sdk = StreamSDK(f"{ck}/ditto_cfg/v0.4_hubert_cfg_pytorch.pkl", root, base_cfg={"landmark478_cfg": l478})
    try:
        hm = sdk.wav2feat.w2f.hubert.model
        prov = (hm if hasattr(hm, "get_providers") else hm.session).get_providers()
    except Exception as e:  # noqa: BLE001
        prov = repr(e)[:80]
    return sdk, {"hubert_providers": prov, "default_kwargs": {k: (v if isinstance(v, (int, float, str, bool, type(None)))
                                                               else str(type(v).__name__))
                                                           for k, v in sdk.default_kwargs.items()}}


def run_ditto(sdk, src, wav, out_mp4, seed=1024):
    """the official offline flow (inference.run), recording the motion sequence the DiT made"""
    import librosa
    seed_all(seed)
    rec = {}
    orig = sdk.audio2motion.cvt_fmt

    def cvt(seq):
        o = orig(seq)
        rec["motion"] = [copy.deepcopy(x) for x in o]
        rec["raw"] = np.array(seq[0], np.float32)
        return o
    sdk.audio2motion.cvt_fmt = cvt
    t0 = time.time()
    sdk.setup(src, out_mp4)
    audio, _ = librosa.core.load(wav, sr=16000)
    num_f = math.ceil(len(audio) / 16000 * 25)
    sdk.setup_Nd(N_d=num_f, fade_in=-1, fade_out=-1, ctrl_info={})
    t1 = time.time()
    feat = sdk.wav2feat.wav2feat(audio)
    torch.cuda.synchronize()
    t_feat = time.time() - t1
    sdk.audio2motion_queue.put(feat)
    sdk.close()
    sdk.audio2motion.cvt_fmt = orig
    rec.update(n=num_f, secs=round(len(audio) / 16000, 2), run_s=round(time.time() - t0, 1), hubert_s=round(t_feat, 2),
               src_info=sdk.source_info)
    return rec


def deg(v):
    return float(np.asarray(bin66_to_degree(v)).reshape(-1)[0])


def pose_stats(motion):
    d0 = motion[0]
    P = np.array([[deg(m[k]) - deg(d0[k]) for k in ("pitch", "yaw", "roll")] for m in motion])
    T = np.array([(m["t"] - d0["t"]).reshape(-1)[:2] for m in motion])
    rg = lambda v: round(float(np.percentile(v, 98) - np.percentile(v, 2)), 2)  # noqa: E731
    return {"pitch_range_deg": rg(P[:, 0]), "yaw_range_deg": rg(P[:, 1]), "roll_range_deg": rg(P[:, 2]),
            "pose_step_deg": round(float(np.abs(np.diff(P, axis=0)).sum(1).mean()), 3),
            "t_range": [rg(T[:, 0]), rg(T[:, 1])]}


def window_geom(meta, W, H):
    hh = min(ev(int(meta["head_h"])), H)
    w2 = min(ev(1.15 * hh), W)
    x0 = ev(min(max(int(meta["head_cx"]) - w2 / 2, 0), W - w2))
    return w2, hh, x0


def full_arm(sdk, clip, wav, start_png, crop, win, od, prog):
    """Ditto's own render of the start crop, pasted into the start frame, cut to the live head window at 20 fps"""
    import cv2
    x, y, cw, ch = crop
    st = cv2.cvtColor(cv2.imread(start_png), cv2.COLOR_BGR2RGB)
    sc = np.ascontiguousarray(st[y:y + ch, x:x + cw])
    cv2.imwrite(f"{od}/start_crop.png", cv2.cvtColor(sc, cv2.COLOR_RGB2BGR))
    rec = run_ditto(sdk, f"{od}/start_crop.png", wav, f"{od}/full_crop.mp4")
    prog({"stage": "full", "clip": clip, "frames": rec["n"], "run_s": rec["run_s"]})
    fr = read_video(f"{od}/full_crop.mp4.tmp.mp4")
    w2, hh, x0, k = win["w2"], win["hh"], win["x0"], win["k"]
    # the canvas = the start frame at x0 388 of the 1080p plate, rows 4..1084, cut at x 522, scaled by k
    X, Y, WW, HH = int(round(134 + x0 / k)), 4, int(round(w2 / k)), int(round(hh / k))
    o = Out(f"{od}/lesson.mp4", w2, hh, 20, wav)
    for f in frames_20(len(fr)):
        full = st.copy()
        full[y:y + ch, x:x + cw] = fr[f]
        o.put(cv2.resize(full[Y:Y + HH, X:X + WW], (w2, hh), interpolation=cv2.INTER_AREA))
    o.close()
    return {"frames_25": int(len(fr)), "frames_20": o.n, "run_s": rec["run_s"], "hubert_s": rec["hubert_s"],
            "window_in_start_png": [X, Y, WW, HH], "pose": pose_stats(rec["motion"])}


class Masks:
    """eye / brow mask and head-warp weight on the canvas, from MediaPipe on the canvas's first frame"""
    BROWS = [70, 63, 105, 66, 107, 46, 53, 52, 65, 55, 300, 293, 334, 296, 336, 276, 283, 282, 295, 285]
    EYES = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246,
            263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]
    OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176,
            149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]

    def __init__(self, s2i, img, P):
        import cv2
        H, W = img.shape[:2]
        pts = mp_points(s2i, img)
        ov = pts[self.OVAL]
        fx0, fy0 = ov.min(0)
        fx1, fy1 = ov.max(0)
        fw, fh = fx1 - fx0, fy1 - fy0
        self.face = [float(fx0), float(fy0), float(fw), float(fh)]
        up = np.concatenate([pts[self.BROWS], pts[self.EYES]])
        hull = cv2.convexHull(up.astype(np.float32)).astype(np.int32)
        m = np.zeros((H, W), np.uint8)
        cv2.fillConvexPoly(m, hull, 1)
        top = np.array([[p[0], p[1] - P.get("brow_up", 0.07) * fh] for p in pts[self.BROWS]], np.float32)
        cv2.fillConvexPoly(m, cv2.convexHull(np.concatenate([top, pts[self.BROWS]])).astype(np.int32), 1)
        d = max(3, int(P.get("eye_dilate", 0.05) * fw))
        m = cv2.dilate(m, np.ones((2 * d + 1, 2 * d + 1), np.uint8)).astype(np.float32)
        ylo = float(pts[self.EYES][:, 1].max() + P.get("eye_below", 0.04) * fh)  # nothing below the lower lids
        yy = np.arange(H, dtype=np.float32)[:, None]
        m *= np.clip((ylo - yy) / max(2.0, 0.03 * fh) + 0.5, 0, 1)
        s = max(1.0, P.get("eye_feather", 0.035) * fw)
        self.eye = cv2.GaussianBlur(m, (0, 0), s)[..., None]
        # head warp weight: an ellipse over face and hair, feathered; the neck and shoulders stay
        cx, cy = (fx0 + fx1) / 2, fy0 + 0.35 * fh
        ax, ay = 0.8 * fw, 0.85 * fh
        xx = np.arange(W, dtype=np.float32)[None, :]
        r = np.sqrt(((xx - cx) / ax) ** 2 + ((yy - cy) / ay) ** 2)
        self.head = np.clip((1.3 - r) / 0.3, 0, 1).astype(np.float32)
        self.center = (float(cx), float(cy))
        self.gx, self.gy = np.meshgrid(np.arange(W, dtype=np.float32), np.arange(H, dtype=np.float32))
        self.area = {"eye_mask_px": int((self.eye > 0.5).sum()), "head_px": int((self.head > 0.5).sum())}


def sim_fit(a, b):
    """least-squares similarity b ~ s R a + t (2D, Umeyama)"""
    ma, mb = a.mean(0), b.mean(0)
    A, B = a - ma, b - mb
    U, S, Vt = np.linalg.svd(B.T @ A / len(a))
    D = np.diag([1, np.sign(np.linalg.det(U @ Vt))])
    R = U @ D @ Vt
    s = float((S * np.diag(D)).sum() / (A ** 2).sum(1).mean())
    return s, math.degrees(math.atan2(R[1, 0], R[0, 0])), mb - s * R @ ma


def cheap_arm(sdk, clip, wav, canvas_png, canvas_mp4, win, od, prog, P):
    """Ditto motion on the canvas's first frame -> eye / brow LivePortrait deltas + 2D head warp on the MuseTalk
    still-base canvas; cut to the head window."""
    import cv2
    rec = run_ditto(sdk, canvas_png, wav, f"{od}/full_canvas.mp4")
    prog({"stage": "motion+full_canvas", "clip": clip, "frames": rec["n"], "run_s": rec["run_s"]})
    w2, hh, x0 = win["w2"], win["hh"], win["x0"]
    res = {"motion_frames": rec["n"], "pose": pose_stats(rec["motion"]), "full_canvas_run_s": rec["run_s"]}
    # the full Ditto render of the canvas, cut to the window (reference arm)
    fc = read_video(f"{od}/full_canvas.mp4.tmp.mp4")
    idx = frames_20(len(fc))
    o = Out(f"{od}/full_canvas_lesson.mp4", w2, hh, 20, wav)
    for f in idx:
        o.put(fc[f, :hh, x0:x0 + w2])
    o.close()
    si = rec["src_info"]
    xs, f_s, Mc = si["x_s_info_lst"][0], si["f_s_lst"][0], si["M_c2o_lst"][0]
    motion = rec["motion"]
    d0 = motion[0]
    s2i = sdk.avatar_registrar.source2info
    # 2D head warp calibration: the head's 2D similarity in Ditto's OWN render of this canvas (MediaPipe rigid points:
    # eye corners, nose bridge, forehead, upper face outline; frame 0 as reference), fitted as a linear map of Ditto's
    # pose parameters (d pitch, d yaw, d roll, d tx, d ty vs its first frame). The cheap path then uses ONLY the pose
    # parameters through that map (what a live path can do; the map is fitted once per avatar).
    t1 = time.time()
    p0 = mp_points(s2i, fc[0])[RIGID]
    rows, obs = [], []
    for f in idx:
        try:
            p = mp_points(s2i, fc[f])[RIGID]
        except RuntimeError:
            continue
        _s, a_, _t = sim_fit(p0, p)
        m_ = p.mean(0) - p0.mean(0)
        obs.append([a_, m_[0], m_[1]])
        rows.append(pose_feat(motion[min(f, len(motion) - 1)], d0))
    del fc
    X, Y = np.array(rows), np.array(obs)
    coef = np.linalg.lstsq(X, Y, rcond=None)[0]
    pred = X @ coef
    r2 = [round(float(1 - ((Y[:, k] - pred[:, k]) ** 2).sum() / max(1e-9, ((Y[:, k] - Y[:, k].mean()) ** 2).sum())), 3)
          for k in range(3)]
    rg = lambda v: round(float(np.percentile(v, 98) - np.percentile(v, 2)), 3)  # noqa: E731
    res["warp_fit"] = {"frames": len(rows), "r2_ang_dx_dy": r2, "observed_range_ang_dx_dy": [rg(Y[:, k]) for k in range(3)],
                       "coef": np.round(coef, 4).tolist(), "fit_s": round(time.time() - t1, 1)}
    prog({"stage": "warp_fit", "clip": clip, **res["warp_fit"]})
    x_s = transform_keypoint(xs).astype(np.float32)
    stitch = sdk.motion_stitch.stitch_net
    ms = sdk.motion_stitch

    def render(info):
        x_d = stitch(x_s, transform_keypoint(info).astype(np.float32))
        return sdk.decode_f3d(sdk.warp_f3d(f_s, x_s, x_d)).astype(np.float32)
    R0 = render(copy.deepcopy(xs))
    base0 = cv2.cvtColor(cv2.imread(canvas_png), cv2.COLOR_BGR2RGB)
    H, W = base0.shape[:2]
    mk = Masks(s2i, base0, P)
    res["masks"] = {"face": [round(v, 1) for v in mk.face], **mk.area}
    ps, ys = deg(xs["pitch"]), deg(xs["yaw"])
    clamp = float(P.get("clamp_deg", 5.0))
    max_px = math.sin(math.radians(clamp)) * mk.face[3]  # the shift a +-5 deg turn gives at face height
    blink = ms.delta_eye_arr is not None and ms.drive_eye
    reader = subprocess.Popen(["ffmpeg", "-v", "error", "-i", canvas_mp4, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                              stdout=subprocess.PIPE)
    o = Out(f"{od}/lesson.mp4", w2, hh, 20, wav)
    log = {"ang": [], "dx": [], "dy": [], "eye_delta": [], "brow_dy": []}
    t_r, t_c = 0.0, 0.0
    c = np.array(mk.center)
    corr, nblf = None, 0
    nbl = len(ms.delta_eye_arr) if blink else 0
    # the warp track (angle, dx, dy) from the pose parameters, smoothed in time (Gaussian, warp_sigma frames at 20 fps):
    # Ditto's per-frame pose noise would otherwise become head jitter (its own renderer shows less)
    from scipy.ndimage import gaussian_filter1d
    WP = np.array([pose_feat(motion[min(f, len(motion) - 1)], d0, clamp) @ coef for f in idx])
    if float(P.get("warp_sigma", 2.0)) > 0:
        WP = gaussian_filter1d(WP, float(P.get("warp_sigma", 2.0)), axis=0, mode="nearest")
    for j in range(10 ** 7):
        buf = reader.stdout.read(W * H * 3)
        if len(buf) < W * H * 3:
            break
        base = np.frombuffer(buf, np.uint8).reshape(H, W, 3).astype(np.float32)
        f = idx[min(j, len(idx) - 1)]
        d = motion[min(f, len(motion) - 1)]
        # eyes as Ditto's image mode does it (motion_stitch): the source eyes + its blink template at this frame's
        # place in the blink schedule (the DiT's own eye keypoints are not used there), gaze from the pose below
        exp = xs["exp"].copy().reshape(1, 21, 3)
        bi = 0
        if blink:
            bi = int(ms.delta_eye_idx_list[f % len(ms.delta_eye_idx_list)])
            de = np.asarray(ms.delta_eye_arr[bi]).reshape(1, 21, 3)
            exp[0, EYE] += de[0, EYE]
        # brows: the DiT's brow keypoints, vertical component only (Ditto's own image mode keeps the source brows)
        dexp = (d["exp"] - d0["exp"]).reshape(1, 21, 3)
        exp[0, BROW, 1] += float(P.get("brow_gain", 1.0)) * dexp[0, BROW, 1]
        dp = [max(-clamp, min(clamp, deg(d[k_]) - deg(d0[k_]))) for k_ in ("pitch", "yaw", "roll")]
        g = _fix_gaze([ys, ps], {"exp": exp.reshape(1, 63).copy(), "yaw": np.array([ys + dp[1]], np.float32),
                                 "pitch": np.array([ps + dp[0]], np.float32)})
        info = copy.deepcopy(xs)
        info["exp"] = g["exp"]
        t1 = time.time()
        R = render(info)
        t_r += time.time() - t1
        t1 = time.time()
        delta = cv2.warpAffine(R - R0, Mc[:2], (W, H), flags=cv2.INTER_LINEAR)
        comp = base + mk.eye * delta
        if bi > 0:  # a blink phase: the rendered lids themselves (as a pre-rendered blink atlas would show them), colour-
            # matched to our base by a low-frequency correction; cross-faded over the blink (sin ramp) so open eyes
            # keep our sharp base. A pure difference blend only half-closes the lids over our sharper open eye.
            if corr is None:
                R0c = cv2.warpAffine(R0, Mc[:2], (W, H), flags=cv2.INTER_LINEAR)
                corr = cv2.GaussianBlur(base0.astype(np.float32) - R0c, (0, 0), max(2.0, 0.05 * mk.face[2]))
            w_ = min(1.0, 2.0 * math.sin(math.pi * bi / max(2, nbl)))
            Rc = cv2.warpAffine(R, Mc[:2], (W, H), flags=cv2.INTER_LINEAR) + corr
            comp = comp + mk.eye * w_ * (Rc - comp)
            nblf += 1
        ang, mx_, my_ = WP[min(j, len(WP) - 1)].tolist()
        mv = np.array([mx_, my_])
        n_ = float(np.hypot(*mv))
        if n_ > max_px:
            mv = mv * max_px / n_
        ang = max(-clamp, min(clamp, ang))
        th = math.radians(ang)
        Rm = np.array([[math.cos(th), -math.sin(th)], [math.sin(th), math.cos(th)]])
        # inverse map, displacement weighted by the head mask (neck and shoulders stay)
        qx, qy = mk.gx - c[0], mk.gy - c[1]
        fx = Rm[0, 0] * qx + Rm[0, 1] * qy + c[0] + mv[0] - mk.gx
        fy = Rm[1, 0] * qx + Rm[1, 1] * qy + c[1] + mv[1] - mk.gy
        mapx = (mk.gx - mk.head * fx).astype(np.float32)
        mapy = (mk.gy - mk.head * fy).astype(np.float32)
        comp = cv2.remap(np.clip(comp, 0, 255).astype(np.uint8), mapx, mapy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        t_c += time.time() - t1
        o.put(comp[:hh, x0:x0 + w2])
        log["ang"].append(ang)
        log["dx"].append(float(mv[0]))
        log["dy"].append(float(mv[1]))
        log["eye_delta"].append(float(np.abs(mk.eye * delta).sum() / max(1.0, mk.eye.sum())))
        log["brow_dy"].append(float(dexp[0, BROW, 1].mean()))
        if j % 200 == 0:
            prog({"stage": "cheap", "clip": clip, "frame": j})
    reader.stdout.close()
    reader.wait()
    o.close()
    res.update(frames_20=o.n, lp_render_ms_per_frame=round(1000 * t_r / max(1, o.n), 2),
               blend_warp_cpu_ms_per_frame=round(1000 * t_c / max(1, o.n), 2), blink_template=bool(blink),
               blink_frames=nblf, blink_phases=nbl,
               warp={"ang_range_deg": rg(log["ang"]), "dx_range_px": rg(log["dx"]), "dy_range_px": rg(log["dy"]),
                     "max_shift_px": round(max_px, 1)},
               eye_delta_mean=round(float(np.mean(log["eye_delta"])), 3), brow_dy_range=rg(log["brow_dy"]))
    json.dump({k: [round(x, 4) for x in v] for k, v in log.items()}, open(f"{od}/cheap_log.json", "w"))
    return res


RIGID = [33, 133, 362, 263, 168, 6, 197, 195, 5, 4, 10, 151, 9, 8, 127, 234, 93, 356, 454, 323, 162, 389, 21, 251, 54,
         284, 103, 332, 67, 297, 109, 338]  # MediaPipe points that move with the head, not with the mouth or lids


def pose_feat(d, d0, clamp=None):
    """[d pitch, d yaw, d roll (deg), d tx, d ty, 1] of a Ditto motion frame vs its first frame (clamped if asked)"""
    v = [deg(d[k]) - deg(d0[k]) for k in ("pitch", "yaw", "roll")]
    if clamp is not None:
        v = [max(-clamp, min(clamp, x)) for x in v]
    t = (d["t"] - d0["t"]).reshape(-1)
    return np.array(v + [float(t[0]), float(t[1]), 1.0])


def bench(sdk, online_kwargs, reps=20):
    """GPU time of the motion stage alone (no rendering): HuBERT per 0.2 s chunk, DiT per call (offline and online
    settings, batch 1 and 13), stitch per frame; and the LivePortrait render (warp + decode) per frame for scale."""
    sync = torch.cuda.synchronize
    out = {"gpu": torch.cuda.get_device_name(0)}

    def tm(fn, n=reps, warm=3):
        for _ in range(warm):
            fn()
        sync()
        t = time.time()
        for _ in range(n):
            fn()
        sync()
        return round(1000 * (time.time() - t) / n, 2)
    chunk = (np.random.randn(6480) * 0.05).astype(np.float32)
    out["hubert_ms_per_chunk_5f"] = tm(lambda: sdk.wav2feat(chunk, chunksize=(3, 5, 2)))
    try:  # 13 lessons' chunks in one HuBERT call (the ONNX graph may only take batch 1: then the error is logged)
        hm = sdk.wav2feat.w2f.hubert.model
        sess = hm if hasattr(hm, "run") else hm.session
        x13 = np.repeat(chunk[None], 13, 0)
        out["hubert_ms_per_call_batch13"] = tm(lambda: sess.run(None, {"input_values": x13}), n=10)
    except Exception as e:  # noqa: BLE001
        out["hubert_batch13_error"] = repr(e)[:200]
    a2m = sdk.audio2motion
    lm = a2m.lmdm
    seq = a2m.seq_frames
    kp = a2m.kp_cond.astype(np.float32)
    cond = sdk.condition_handler((np.random.randn(seq, 1024) * 0.1).astype(np.float32), 0)[None].astype(np.float32)
    mdim = int(getattr(lm, "motion_feat_dim", 265))
    off_steps = int(sdk.default_kwargs.get("sampling_timesteps", 50))
    on_steps = int(online_kwargs.get("sampling_timesteps", off_steps))
    on_overlap = int(online_kwargs.get("overlap_v2", sdk.default_kwargs.get("overlap_v2", 10)))
    out.update(seq_frames=seq, offline_steps=off_steps, online_steps=on_steps, online_overlap=on_overlap,
               offline_valid_frames=seq - int(sdk.default_kwargs.get("overlap_v2", 10)), online_valid_frames=seq - on_overlap,
               cond_dim=int(cond.shape[-1]))
    for nm, st in (("offline", off_steps), ("online", on_steps)):
        out[f"dit_ms_per_call_{nm}"] = tm(lambda st=st: lm(kp, cond, st), n=max(3, reps // 4), warm=1)
    # batched DiT (13 streams in one call): the same DDIM loop with batch 13
    try:
        m = lm.model
        dev = lm.device
        m.setup(on_steps)

        def batched(B=13):
            with torch.no_grad():
                cf = torch.from_numpy(np.repeat(kp, B, 0)).to(dev)
                cd = torch.from_numpy(np.repeat(cond, B, 0)).to(dev)
                x = torch.randn((B, seq, mdim), device=dev)
                i = 0
                for _, tn in m.time_pairs:
                    tc = m.time_cond_list[i].expand(B) if m.time_cond_list[i].numel() == 1 else m.time_cond_list[i]
                    pn, xs_ = m.model_predictions(x, cf, cd, tc)
                    if tn < 0:
                        x = xs_
                        continue
                    x = xs_ * m.alpha_next_sqrt_list[i] + m.c_list[i] * pn + m.sigma_list[i] * m.noise_list[i]
                    i += 1
                return x
        out["dit_ms_per_call_online_batch13"] = tm(batched, n=5, warm=1)
    except Exception as e:  # noqa: BLE001
        out["dit_batch13_error"] = repr(e)[:300]
    si = sdk.source_info
    xs = si["x_s_info_lst"][0]
    x_s = transform_keypoint(xs)
    x_d = transform_keypoint(xs)
    out["stitch_ms_per_frame"] = tm(lambda: sdk.motion_stitch.stitch_net(x_s, x_d), n=100)
    f_s = si["f_s_lst"][0]
    out["lp_warp_decode_ms_per_frame"] = tm(lambda: sdk.decode_f3d(sdk.warp_f3d(f_s, x_s, x_d)), n=50)
    vo = out["online_valid_frames"]
    per_f = out["hubert_ms_per_chunk_5f"] / 5 + out["dit_ms_per_call_online"] / max(1, vo) + out["stitch_ms_per_frame"]
    out["motion_ms_per_frame_online_b1"] = round(per_f, 3)
    if "dit_ms_per_call_online_batch13" in out:
        hub = out.get("hubert_ms_per_call_batch13", out["hubert_ms_per_chunk_5f"] * 13) / 13
        out["motion_ms_per_frame_online_13streams_batched_dit"] = round(
            hub / 5 + out["dit_ms_per_call_online_batch13"] / 13 / max(1, vo) + out["stitch_ms_per_frame"], 3)
    # GPU share of 13 lessons at 20 fps (260 frames/s) for the motion stage alone, batch 1 vs batched DiT
    out["share_of_card_13x20fps_b1"] = round(per_f * 260 / 1000, 3)
    if "motion_ms_per_frame_online_13streams_batched_dit" in out:
        out["share_of_card_13x20fps_batched"] = round(out["motion_ms_per_frame_online_13streams_batched_dit"] * 260 / 1000, 3)
    out["gpu_mem_gb"] = round(torch.cuda.max_memory_allocated() / 2 ** 30, 2)
    return out
