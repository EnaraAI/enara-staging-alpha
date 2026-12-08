"""MuseTalk 1.5 (TMElyralab, single-step latent inpainting of the lower face from whisper-tiny features) on our
window video, with the face track from MediaPipe instead of MuseTalk's mmpose/DWPose (same box rule: from the
nose-bridge point to the chin, mirrored up; jaw width). The per-frame face box, latents and blend masks are the
"avatar materials": for a clip library they are computed once per clip frame, offline. Live work per frame is then
whisper features (per audio chunk) + UNet + VAE decode + paste-back.
"""
import math
import os
import sys

import numpy as np

ROOT = "/opt/MuseTalk"
MODELS = "/work/musetalk/models"
WEIGHTS = [  # (repo, revision, files, subdir)
    ("TMElyralab/MuseTalk", "c9ac4cdcedcae22c186fbbf67261961e246c4760",
     ["musetalkV15/unet.pth", "musetalkV15/musetalk.json"], ""),
    ("stabilityai/sd-vae-ft-mse", "31f26fdeee1355a5c34592e401dd41e45d25a493",
     ["config.json", "diffusion_pytorch_model.bin"], "sd-vae"),
    ("openai/whisper-tiny", "169d4a4341b33bc18d8881c4b69c2e104e1cc0af",
     ["config.json", "pytorch_model.bin", "preprocessor_config.json"], "whisper"),
    ("ManyOtherFunctions/face-parse-bisent", "0073b233a5a3c4b1377d4dbf49245017938a72b5",
     ["79999_iter.pth", "resnet18-5c106cde.pth"], "face-parse-bisent"),
]


def fetch_weights():
    from huggingface_hub import hf_hub_download

    for repo, rev, files, sub in WEIGHTS:
        for f in files:
            hf_hub_download(repo, f, revision=rev, local_dir=os.path.join(MODELS, sub))


# ------------------------------------------------------------------------------------------------ face track
OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149,
        150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]


class FaceTrack:
    """MediaPipe face detection (full range) + FaceMesh on an upscaled crop around the face."""

    def __init__(self):
        import mediapipe as mp

        self.det = mp.solutions.face_detection.FaceDetection(model_selection=1, min_detection_confidence=0.3)
        self.mesh = mp.solutions.face_mesh.FaceMesh(static_image_mode=False, max_num_faces=1,
                                                    refine_landmarks=False, min_detection_confidence=0.3,
                                                    min_tracking_confidence=0.3)
        self.prev = None

    def landmarks(self, rgb):
        """(468, 2) landmarks in frame px, or None."""
        import cv2

        H, W = rgb.shape[:2]
        box = self.prev
        if box is None:
            r = self.det.process(rgb)
            if not r.detections:
                return None
            b = r.detections[0].location_data.relative_bounding_box
            box = (b.xmin * W, b.ymin * H, b.width * W, b.height * H)
        x, y, w, h = box
        cx, cy, s = x + w / 2, y + h / 2, max(w, h) * 2.2
        x0, y0 = int(max(0, cx - s / 2)), int(max(0, cy - s / 2))
        x1, y1 = int(min(W, cx + s / 2)), int(min(H, cy + s / 2))
        crop = cv2.resize(rgb[y0:y1, x0:x1], (512, 512), interpolation=cv2.INTER_CUBIC)
        r = self.mesh.process(crop)
        if not r.multi_face_landmarks:
            self.prev = None
            return None
        lm = np.array([[p.x, p.y] for p in r.multi_face_landmarks[0].landmark[:468]])
        lm = lm * [(x1 - x0), (y1 - y0)] + [x0, y0]
        mn, mx = lm.min(0), lm.max(0)
        self.prev = (mn[0], mn[1], mx[0] - mn[0], mx[1] - mn[1])
        return lm


def musetalk_box(lm, margin_frac=0.1):
    """MuseTalk v1.5 box from MediaPipe landmarks: x = jaw width, y from the nose point mirrored up to the chin."""
    oval = lm[OVAL]
    eye_y = (lm[33, 1] + lm[263, 1]) / 2
    low = oval[oval[:, 1] >= eye_y]
    x1, x2 = low[:, 0].min(), low[:, 0].max()
    nose = lm[168] + (lm[1] - lm[168]) * 2 / 3  # ~ 68-point #29
    chin = lm[152, 1]
    y1 = nose[1] - (chin - nose[1])
    y2 = chin + margin_frac * (chin - y1)
    return np.array([x1, y1, x2, y2])


def track_boxes(frames_rgb, smooth=5):
    """Face boxes for every frame (float, smoothed over time; gaps filled from neighbours) + landmark count ok."""
    ft = FaceTrack()
    boxes, ok, yaw = [], [], []
    for f in frames_rgb:
        lm = ft.landmarks(f)
        if lm is None:
            boxes.append(None)
            ok.append(False)
            yaw.append(np.nan)
        else:
            boxes.append(musetalk_box(lm))
            ok.append(True)
            yaw.append(float(((lm[1, 0] - lm[234, 0]) / max(lm[454, 0] - lm[234, 0], 1e-3) - 0.5) * 2))
    track_boxes.yaw = np.array(yaw)
    good = [b for b in boxes if b is not None and np.all(np.isfinite(b))]
    if not good:
        raise RuntimeError("no face found")
    med = np.median(np.array(good), 0)
    mw, mh = med[2] - med[0], med[3] - med[1]
    for i, b in enumerate(boxes):  # drop implausible boxes (lost track, profile views): size or jump outliers
        if b is None or not np.all(np.isfinite(b)):
            boxes[i] = None
            continue
        w, h = b[2] - b[0], b[3] - b[1]
        if not (0.6 * mw < w < 1.6 * mw and 0.6 * mh < h < 1.6 * mh):
            boxes[i] = None
            ok[i] = False
    arr = np.array([boxes[i] if boxes[i] is not None else np.full(4, np.nan) for i in range(len(boxes))])
    for c in range(4):
        v = arr[:, c]
        m = ~np.isnan(v)
        arr[:, c] = np.interp(np.arange(len(v)), np.nonzero(m)[0], v[m])
    if smooth > 1:
        k = np.ones(smooth) / smooth
        pad = np.pad(arr, ((smooth // 2, smooth // 2), (0, 0)), mode="edge")
        arr = np.stack([np.convolve(pad[:, c], k, mode="valid") for c in range(4)], 1)
    return arr, np.array(ok)


def mouth_alpha(ok, yaw, lo=0.45, hi=0.7, smooth=7):
    """Weight of the MuseTalk mouth per frame: 1 for near-frontal faces, fading to 0 for strong profiles and for
    frames where the face track was lost (Wan's own mouth is kept there)."""
    y = np.abs(np.nan_to_num(np.asarray(yaw, float), nan=9.0))
    a = np.clip(1 - (y - lo) / (hi - lo), 0, 1) * np.asarray(ok, float)
    k = np.ones(smooth) / smooth
    return np.convolve(np.pad(a, smooth // 2, mode="edge"), k, mode="valid")


# ------------------------------------------------------------------------------------------------ MuseTalk
class MuseTalk:
    def __init__(self, device="cuda", fp16=True, parsing=True):
        import torch

        os.chdir(ROOT)
        if not os.path.exists("models"):
            os.symlink(MODELS, "models")
        sys.path.insert(0, ROOT)
        from transformers import WhisperModel

        from musetalk.utils.audio_processor import AudioProcessor
        from musetalk.utils.utils import load_all_model

        self.torch = torch
        self.device = device
        # MT_UNET (claude/lms-avatar-mt-finetune): a fine-tuned UNet state dict (same keys as unet.pth); unset = the
        # released MuseTalk 1.5 UNet, as before
        unet_p = os.environ.get("MT_UNET") or "models/musetalkV15/unet.pth"
        vae, unet, pe = load_all_model(unet_model_path=unet_p, vae_type="sd-vae",
                                       unet_config="models/musetalkV15/musetalk.json", device=device)
        dt = torch.float16 if fp16 else torch.float32
        self.pe = pe.to(device, dt)
        vae.vae = vae.vae.to(device, dt)
        unet.model = unet.model.to(device, dt)
        self.vae, self.unet, self.dtype = vae, unet, dt
        self.ap = AudioProcessor(feature_extractor_path="models/whisper")
        self.whisper = WhisperModel.from_pretrained("models/whisper").to(device=device, dtype=dt).eval()
        self.timesteps = torch.tensor([0], device=device)
        self.fp = None
        if parsing:
            from musetalk.utils.face_parsing import FaceParsing

            self.fp = FaceParsing(left_cheek_width=90, right_cheek_width=90)

    # -------------------------------------------------------------- materials (offline per library frame)
    def materials(self, frames_bgr, boxes):
        """Per frame: int box, latent (1, 8, 32, 32) on GPU, blend mask + crop box."""
        import cv2

        from musetalk.utils.blending import get_image_prepare_material

        mats = []
        prev = None
        for f, b in zip(frames_bgr, boxes):
            x1, y1, x2, y2 = [int(round(v)) for v in b]
            x1, y1 = max(0, x1), max(0, y1)
            x2, y2 = min(f.shape[1], x2), min(f.shape[0], y2)
            if x2 - x1 < 16 or y2 - y1 < 16:
                if prev is None:
                    raise RuntimeError(f"bad face box {b}")
                x1, y1, x2, y2 = prev
            prev = (x1, y1, x2, y2)
            crop = cv2.resize(f[y1:y2, x1:x2], (256, 256), interpolation=cv2.INTER_LANCZOS4)
            with self.torch.no_grad():
                lat = self.vae.get_latents_for_unet(crop)
            mask, cbox = get_image_prepare_material(f, [x1, y1, x2, y2], fp=self.fp, mode="jaw")
            mats.append({"box": (x1, y1, x2, y2), "lat": lat.to(self.dtype), "mask": mask, "cbox": cbox})
        return mats

    # -------------------------------------------------------------- audio
    def whisper_chunks(self, wav_path, fps=25):
        feats, n = self.ap.get_audio_feature(wav_path, weight_dtype=self.dtype)
        return self.ap.get_whisper_chunk(feats, self.device, self.dtype, self.whisper, n, fps=fps,
                                         audio_padding_length_left=2, audio_padding_length_right=2)

    def log_mel(self, segs):
        """Whisper log-mel (80 x 3000) of each audio segment (<= 30 s, zero-padded), computed on the GPU in torch
        (same recipe as WhisperFeatureExtractor). segs: list of float32 arrays -> (B, 80, 3000)."""
        torch = self.torch
        if not hasattr(self, "_melfb"):
            self._melfb = torch.tensor(self.ap.feature_extractor.mel_filters, device=self.device, dtype=torch.float32)
            self._win = torch.hann_window(400, device=self.device)
        x = torch.zeros(len(segs), 480000, device=self.device)
        for i, sg in enumerate(segs):
            x[i, :len(sg)] = torch.from_numpy(np.asarray(sg[:480000], np.float32)).to(self.device)
        st = torch.stft(x, 400, 160, window=self._win, return_complex=True)
        mag = st[..., :-1].abs() ** 2
        mel = self._melfb.T @ mag
        lg = torch.clamp(mel, min=1e-10).log10()
        lg = torch.maximum(lg, lg.amax(dim=(1, 2), keepdim=True) - 8.0)
        return ((lg + 4.0) / 4.0).to(self.dtype)

    def window(self, audio16k, t_end_frame, fps=25, look=3, ctx_s=30):
        """Audio window for a chunk ending at t_end_frame (+ look-ahead frames): (segment, feature offset)."""
        sr = 16000
        end_s = min(len(audio16k), int((t_end_frame + look) / fps * sr))
        beg_s = max(0, end_s - ctx_s * sr)
        return audio16k[beg_s:end_s], beg_s / sr * 50

    def encode(self, mels):
        with self.torch.no_grad():
            hs = self.whisper.encoder(mels, output_hidden_states=True).hidden_states
        return self.torch.stack(hs, dim=2)  # (B, 1500, 5, 384)

    @staticmethod
    def slice_frames(feat, off, t_end_frame, n_new, fps=25):
        """(n_new, 50, 384) MuseTalk audio prompts for frames [t_end_frame - n_new, t_end_frame) from one stream's
        encoder output feat (1500, 5, 384) whose window starts at feature index off."""
        import torch
        out = []
        for fi in range(t_end_frame - n_new, t_end_frame):
            a = int(math.floor(fi * 50 / fps - off)) - 4
            idx = torch.from_numpy(np.clip(np.arange(a, a + 10), 0, feat.shape[0] - 1)).to(feat.device)
            c = feat[idx]
            if a < 0:
                c = c * torch.from_numpy((np.arange(a, a + 10) >= 0).astype(np.float32)).to(c).view(10, 1, 1)
            out.append(c.reshape(1, 50, 384))
        return torch.cat(out, 0)

    def stream_features(self, audio16k, t_end_frame, n_new, fps=25, look=3, ctx_s=30):
        seg, off = self.window(audio16k, t_end_frame, fps, look, ctx_s)
        feat = self.encode(self.log_mel([seg]))[0]
        return self.slice_frames(feat, off, t_end_frame, n_new, fps)

    # -------------------------------------------------------------- render
    def optimize(self, channels_last=True):
        torch = self.torch
        torch.backends.cudnn.benchmark = True
        torch.backends.cuda.matmul.allow_tf32 = True
        if channels_last:
            self.unet.model.to(memory_format=torch.channels_last)
            self.vae.vae.to(memory_format=torch.channels_last)

    def infer_parts(self, lats, chunks, tiny=False):
        """(unet ms, vae ms) for one call, synchronised."""
        import time
        torch = self.torch
        with torch.no_grad():
            torch.cuda.synchronize(); t0 = time.time()
            feat = self.pe(chunks.to(self.device, self.dtype))
            pred = self.unet.model(lats, self.timesteps, encoder_hidden_states=feat).sample
            torch.cuda.synchronize(); t1 = time.time()
            self.decode(pred, tiny)
            torch.cuda.synchronize(); t2 = time.time()
        return (t1 - t0) * 1000, (t2 - t1) * 1000

    def load_tiny(self):
        """TAESD (madebyollin/taesd, MIT): a tiny decoder for the same latent space, for the live path."""
        from diffusers import AutoencoderTiny
        self.tiny = AutoencoderTiny.from_pretrained("madebyollin/taesd", revision="614f76814bbe30edbe2e627ace1c2234c81a2c0e",
                                                    torch_dtype=self.dtype).to(self.device).eval()

    def compile_unet(self):
        self.unet.model = self.torch.compile(self.unet.model, mode="reduce-overhead", fullgraph=False)

    def decode(self, pred, tiny=False):
        torch = self.torch
        if not tiny:
            return self.vae.decode_latents(pred.to(self.dtype))
        img = self.tiny.decode(pred.to(self.dtype)).sample
        img = (img / 2 + 0.5).clamp(0, 1)
        img = (img.permute(0, 2, 3, 1) * 255).round().to(torch.uint8).cpu().numpy()
        return img[..., ::-1]

    def infer(self, lats, chunks, tiny=False):
        """lats (B, 8, 32, 32), chunks (B, 50, 384) -> (B, 256, 256, 3) uint8 BGR."""
        torch = self.torch
        with torch.no_grad():
            feat = self.pe(chunks.to(self.device, self.dtype))
            pred = self.unet.model(lats, self.timesteps, encoder_hidden_states=feat).sample
            return self.decode(pred, tiny)

    @staticmethod
    def paste(frame_bgr, face_bgr, mat, inplace=False, alpha=1.0):
        """MuseTalk's get_image_blending in numpy on the crop box only (same result, ~10x less CPU)."""
        import cv2

        x1, y1, x2, y2 = mat["box"]
        xs, ys, xe, ye = mat["cbox"]
        H, W = frame_bgr.shape[:2]
        out = frame_bgr if inplace else frame_bgr.copy()
        face = cv2.resize(face_bgr, (x2 - x1, y2 - y1))
        big = np.zeros((ye - ys, xe - xs, 3), np.uint8)  # the crop box as PIL would crop it (black outside)
        a0, b0 = max(0, ys), max(0, xs)
        a1, b1 = min(H, ye), min(W, xe)
        big[a0 - ys:a1 - ys, b0 - xs:b1 - xs] = out[a0:a1, b0:b1]
        big[y1 - ys:y2 - ys, x1 - xs:x2 - xs] = face
        m = mat["mask"][a0 - ys:a1 - ys, b0 - xs:b1 - xs, None].astype(np.float32) / 255 * alpha
        reg = out[a0:a1, b0:b1].astype(np.float32)
        out[a0:a1, b0:b1] = (reg * (1 - m) + big[a0 - ys:a1 - ys, b0 - xs:b1 - xs] * m + 0.5).astype(np.uint8)
        return out

    def render(self, frames_bgr, mats, chunks, batch=16, tiny=False, alpha=None):
        out = []
        n = min(len(frames_bgr), len(chunks))
        for i in range(0, n, batch):
            j = min(n, i + batch)
            lats = self.torch.cat([mats[k]["lat"] for k in range(i, j)], 0)
            faces = self.infer(lats, chunks[i:j], tiny)
            for k, face in zip(range(i, j), faces):
                out.append(self.paste(frames_bgr[k], face, mats[k], alpha=1.0 if alpha is None else float(alpha[k])))
        return out
