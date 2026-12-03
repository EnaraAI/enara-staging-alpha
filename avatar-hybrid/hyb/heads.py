"""Head-model bake-off helpers: Ditto (video source = mode b, image source = mode a), generated-head paste (mode a),
face identity (AuraFace / ArcFace-style, Apache-2.0), shared test inputs."""
import math
import os
import sys
import time

import numpy as np

DITTO_ROOT = "/opt/ditto"
DITTO_CK = "/work/ditto/checkpoints"
AURA = ("fal/AuraFace-v1", "af6d057c9b0ec4071d4c49c80e3539258798b609")
ARC_DST = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655],
                    [70.7299, 92.2041]], np.float32)


def pingpong(frames, n):
    """A clip played forward-backward to n frames (test input only)."""
    idx = []
    i, d = 0, 1
    while len(idx) < n:
        idx.append(i)
        if not 0 <= i + d < len(frames):
            d = -d
        i += d
    return frames[np.array(idx)]


# ------------------------------------------------------------------------------------------------ identity
class Identity:
    def __init__(self):
        import onnxruntime
        from huggingface_hub import hf_hub_download

        p = hf_hub_download(AURA[0], "glintr100.onnx", revision=AURA[1])
        self.sess = onnxruntime.InferenceSession(p, providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
        self.inp = self.sess.get_inputs()[0].name

    @staticmethod
    def five(lm):
        return np.array([lm[[33, 133]].mean(0), lm[[362, 263]].mean(0), lm[1], lm[61], lm[291]], np.float32)

    def embed(self, rgb, lm):
        import cv2
        M, _ = cv2.estimateAffinePartial2D(self.five(lm), ARC_DST, method=cv2.LMEDS)
        face = cv2.warpAffine(np.asarray(rgb), M, (112, 112), borderValue=0.0)
        x = ((face.astype(np.float32) - 127.5) / 127.5).transpose(2, 0, 1)[None]
        e = self.sess.run(None, {self.inp: x})[0][0]
        return e / (np.linalg.norm(e) + 1e-9)


def landmarks_video(frames):
    """MediaPipe FaceMesh (tracking) landmarks per frame on an upscaled face crop; None where lost."""
    sys.path.insert(0, "/root")
    from hyb.lips import FaceTrack
    ft = FaceTrack()
    return [ft.landmarks(f) for f in frames]


def yaw_of(lm):
    return float(((lm[1, 0] - lm[234, 0]) / max(lm[454, 0] - lm[234, 0], 1e-3) - 0.5) * 2)


# ------------------------------------------------------------------------------------------------ paste (mode a)
def head_mask(shape, lm, feather=6.0):
    """Soft mask of a generated head: the face oval grown 30% (hair, ears) above the chin + a neck column."""
    import cv2
    from hyb.lips import OVAL
    H, W = shape[:2]
    pts = lm[OVAL]
    c = pts.mean(0)
    grown = c + (pts - c) * np.array([1.18, 1.32])
    grown[:, 1] = np.minimum(grown[:, 1], lm[152, 1] + 2)  # not below the chin
    mk = np.zeros((H, W), np.float32)
    cv2.fillPoly(mk, [grown.astype(np.int32)], 1.0)
    fw = lm[454, 0] - lm[234, 0]
    fh = lm[152, 1] - lm[10, 1]
    x0, x1 = int(c[0] - 0.28 * fw), int(c[0] + 0.28 * fw)
    y0, y1 = int(lm[152, 1] - 0.1 * fh), int(lm[152, 1] + 0.18 * fh)
    mk[max(0, y0):max(0, y1), max(0, x0):max(0, x1)] = 1.0
    return cv2.GaussianBlur(mk, (0, 0), feather)


def paste_generated(body, gen, lm_body, lm_gen, tone=0.6):
    """Mode (a): the generated head frame aligned onto the body frame (similarity on stable landmarks), tone
    matched on the face, blended in a feathered head + neck mask."""
    import cv2
    if lm_body is None or lm_gen is None:
        return body, False
    idx = [33, 133, 362, 263, 1, 168, 152, 234, 454]
    M, _ = cv2.estimateAffinePartial2D(lm_gen[idx].astype(np.float32), lm_body[idx].astype(np.float32),
                                       method=cv2.LMEDS)
    if M is None:
        return body, False
    H, W = body.shape[:2]
    g = cv2.warpAffine(gen, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
    lg = np.c_[lm_gen, np.ones(len(lm_gen))] @ M.T
    m = head_mask(body.shape, lg)[..., None]
    b = body.astype(np.float32)
    face = head_mask(body.shape, lm_body, 2)[..., None] > 0.5
    if face.any():
        fm = face[..., 0]
        mu_b, mu_g = b[fm].mean(0), g[fm].mean(0)
        g = g + (mu_b - mu_g) * tone
    return (b * (1 - m) + g * m).clip(0, 255).astype(np.uint8), True


# ------------------------------------------------------------------------------------------------ Ditto
class Ditto:
    def __init__(self, online=False):
        os.chdir(DITTO_ROOT)
        sys.path.insert(0, DITTO_ROOT)
        from stream_pipeline_offline import StreamSDK as Off
        from stream_pipeline_online import StreamSDK as On

        self.online = online
        cfg = f"{DITTO_CK}/ditto_cfg/v0.4_hubert_cfg_pytorch.pkl"
        self.sdk = (On if online else Off)(cfg, f"{DITTO_CK}/ditto_pytorch")

    def run(self, source_path, audio, out_path, setup_kwargs=None, chunksize=(3, 5, 2)):
        """audio: 16 kHz float32. Returns (frames written path, timings)."""
        sdk = self.sdk
        sk = dict(setup_kwargs or {})
        if self.online:
            sk["online_mode"] = True
        t0 = time.time()
        sdk.setup(source_path, out_path, **sk)
        t_setup = time.time() - t0
        num_f = math.ceil(len(audio) / 16000 * 25)
        sdk.setup_Nd(N_d=num_f)
        t1 = time.time()
        chunk_ms = []
        if self.online:
            a = np.concatenate([np.zeros((chunksize[0] * 640,), np.float32), audio], 0)
            split = int(sum(chunksize) * 0.04 * 16000) + 80
            for i in range(0, len(a), chunksize[1] * 640):
                ch = a[i:i + split]
                if len(ch) < split:
                    ch = np.pad(ch, (0, split - len(ch)))
                tc = time.time()
                sdk.run_chunk(ch, chunksize)
                chunk_ms.append((time.time() - tc) * 1000)
        else:
            sdk.audio2motion_queue.put(sdk.wav2feat.wav2feat(audio))
        sdk.close()
        t_run = time.time() - t1
        return sdk.tmp_output_path, {"setup_s": round(t_setup, 2), "run_s": round(t_run, 2), "frames": num_f,
                                     "fps": round(num_f / max(t_run, 1e-6), 1),
                                     "chunk_submit_ms_p50": round(float(np.median(chunk_ms)), 1) if chunk_ms else None}
