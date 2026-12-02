"""SyncNet-style audio-visual sync scorer: model, inputs and the LSE-style offset search.

Model: the Wav2Lip "expert" SyncNet (SyncNet_color) architecture. Video input is 5 consecutive frames of the lower
half of a 96x96 face crop (BGR, /255, 15 channels, 48x96); audio input is the matching 0.2 s of 80-band log-mel
(16 mel steps at 80 Hz, Wav2Lip's mel settings). Both encoders end in a 512-d L2-normalised embedding.

Geometry: faces are first cropped to 256x256 at 25 fps by dsprep.process_clip (MediaPipe FaceMesh, the same code
that built the LRW-AR shards). In that crop the FaceMesh extent is ~2/3 of the side, so the Wav2Lip-like face box is
FACE_BOX below; we store the lower half with a MARGIN px border (at 96-scale) for random-shift augmentation.

Scoring (as in syncnet_python's LSE-C / LSE-D): for every offset d in [-VSHIFT, VSHIFT] frames, the mean
Euclidean distance between video window s and audio window s+d over all windows that overlap. Then
  offset     = argmin_d dist(d)   (positive: the audio comes later than the mouth)
  distance   = min_d dist(d)                       (LSE-D style, lower is better)
  confidence = median_d dist(d) - min_d dist(d)    (LSE-C style, higher is better)
  dist_at0 / conf_at0: the same at offset 0 (penalises a constant audio-video shift too).
"""
import numpy as np

FPS = 25
SR = 16000
T = 5                      # frames per window
MEL_STEP = 16              # mel steps per window (0.2 s)
MEL_PER_FRAME = 80.0 / FPS
VSHIFT = 15
MIN_OVERLAP = 5
FACE_BOX = (48.0, 47.0, 160.0)    # x0, y0, side of the Wav2Lip-like face box inside the 256 crop
MARGIN = 4                        # px at 96-scale around the stored lower half
STORE_H, STORE_W = 48 + 2 * MARGIN, 96 + 2 * MARGIN   # 56 x 104


# ------------------------------------------------------------------------------------------------ model
def build_model():
    import torch
    from torch import nn
    from torch.nn import functional as F

    class Conv2d(nn.Module):
        def __init__(self, cin, cout, kernel_size, stride, padding, residual=False):
            super().__init__()
            self.conv_block = nn.Sequential(nn.Conv2d(cin, cout, kernel_size, stride, padding), nn.BatchNorm2d(cout))
            self.act = nn.ReLU()
            self.residual = residual

        def forward(self, x):
            out = self.conv_block(x)
            if self.residual:
                out = out + x
            return self.act(out)

    class SyncNet(nn.Module):
        def __init__(self):
            super().__init__()
            C = Conv2d
            self.face_encoder = nn.Sequential(
                C(15, 32, 7, 1, 3),
                C(32, 64, 5, (1, 2), 1), C(64, 64, 3, 1, 1, True), C(64, 64, 3, 1, 1, True),
                C(64, 128, 3, 2, 1), C(128, 128, 3, 1, 1, True), C(128, 128, 3, 1, 1, True), C(128, 128, 3, 1, 1, True),
                C(128, 256, 3, 2, 1), C(256, 256, 3, 1, 1, True), C(256, 256, 3, 1, 1, True),
                C(256, 512, 3, 2, 1), C(512, 512, 3, 1, 1, True), C(512, 512, 3, 1, 1, True),
                C(512, 512, 3, 2, 1), C(512, 512, 3, 1, 0), C(512, 512, 1, 1, 0))
            self.audio_encoder = nn.Sequential(
                C(1, 32, 3, 1, 1), C(32, 32, 3, 1, 1, True), C(32, 32, 3, 1, 1, True),
                C(32, 64, 3, (3, 1), 1), C(64, 64, 3, 1, 1, True), C(64, 64, 3, 1, 1, True),
                C(64, 128, 3, 3, 1), C(128, 128, 3, 1, 1, True), C(128, 128, 3, 1, 1, True),
                C(128, 256, 3, (3, 2), 1), C(256, 256, 3, 1, 1, True), C(256, 256, 3, 1, 1, True),
                C(256, 512, 3, 1, 0), C(512, 512, 1, 1, 0))
            self.logit_scale = nn.Parameter(torch.tensor(np.log(10.0), dtype=torch.float32))

        def embed_face(self, x):      # (B, 15, 48, 96) float
            return F.normalize(self.face_encoder(x).flatten(1), dim=1)

        def embed_audio(self, m):     # (B, 1, 80, 16) float
            return F.normalize(self.audio_encoder(m).flatten(1), dim=1)

    return SyncNet()


def load_model(ckpt, device="cpu"):
    import torch

    m = build_model()
    sd = torch.load(ckpt, map_location="cpu", weights_only=True)
    sd = sd.get("model", sd)
    missing, unexpected = m.load_state_dict(sd, strict=False)
    assert not unexpected and set(missing) <= {"logit_scale"}, (missing, unexpected)
    return m.to(device).eval()


# ------------------------------------------------------------------------------------------------ inputs
def lower_face(crop256_bgr):
    """(H=256, W=256, 3) uint8 face crop -> (STORE_H, STORE_W, 3) uint8 lower-face patch at 96-scale."""
    import cv2

    x0, y0, side = FACE_BOX
    s = 96.0 / side
    # output pixel (u, v) <- crop pixel (x0 + (u - MARGIN)/s, y0 + (v + 48 - MARGIN)/s)
    M = np.array([[s, 0, -x0 * s + MARGIN], [0, s, -y0 * s - 48 + MARGIN]], np.float32)
    return cv2.warpAffine(crop256_bgr, M, (STORE_W, STORE_H), flags=cv2.INTER_AREA, borderMode=cv2.BORDER_REPLICATE)


def read_crop_video(path):
    """Decode a 256x256 face-crop mp4 into (N, STORE_H, STORE_W, 3) uint8 lower-face patches (BGR)."""
    import cv2

    cap = cv2.VideoCapture(str(path))
    out = []
    while True:
        ok, fr = cap.read()
        if not ok:
            break
        if fr.shape[:2] != (256, 256):
            fr = cv2.resize(fr, (256, 256), interpolation=cv2.INTER_AREA)
        out.append(lower_face(fr))
    cap.release()
    return np.stack(out) if out else np.zeros((0, STORE_H, STORE_W, 3), np.uint8)


_MEL_BASIS = None


def melspec(wav):
    """Wav2Lip mel: float wav at 16 kHz in [-1, 1] -> (M, 80) float32 in [-4, 4], 80 steps per second."""
    global _MEL_BASIS
    import librosa
    from scipy import signal

    if _MEL_BASIS is None:
        _MEL_BASIS = librosa.filters.mel(sr=SR, n_fft=800, n_mels=80, fmin=55, fmax=7600)
    y = signal.lfilter([1, -0.97], [1], wav.astype(np.float64))
    D = np.abs(librosa.stft(y=y, n_fft=800, hop_length=200, win_length=800))
    S = 20 * np.log10(np.maximum(1e-5, _MEL_BASIS @ D)) - 20
    return np.clip(8 * (S + 100) / 100 - 4, -4, 4).T.astype(np.float32)


def read_wav(path):
    import soundfile as sf

    w, sr = sf.read(str(path), dtype="float32", always_2d=True)
    w = w.mean(1)
    if sr != SR:
        import librosa

        w = librosa.resample(w, orig_sr=sr, target_sr=SR)
    return w


def mel_start(s):
    return (16 * int(s)) // 5    # == int(80 * s / 25), exact in integers


def windows(frames, mel, center=True):
    """frames (N, STORE_H, STORE_W, 3) uint8, mel (M, 80) -> video (W, 5, 48, 96, 3) uint8, audio (W, 80, 16)."""
    n = len(frames) - T + 1
    if n <= 0:
        return None, None
    need = mel_start(n - 1) + MEL_STEP
    if len(mel) < need:
        mel = np.concatenate([mel, np.full((need - len(mel), 80), -4, np.float32)])
    f = frames[:, MARGIN:MARGIN + 48, MARGIN:MARGIN + 96] if center else frames
    vid = np.stack([f[s:s + T] for s in range(n)])
    aud = np.stack([mel[mel_start(s):mel_start(s) + MEL_STEP].T for s in range(n)])
    return vid, aud


def to_face_tensor(vid_u8):
    """(B, 5, 48, 96, 3) uint8 tensor -> (B, 15, 48, 96) float in [0, 1], frame-major BGR channels (as Wav2Lip)."""
    B = vid_u8.shape[0]
    return vid_u8.permute(0, 1, 4, 2, 3).reshape(B, 15, 48, 96).float() / 255.0


def embed(model, vid, aud, device="cpu", bs=512):
    """numpy windows -> (V, A) numpy embeddings."""
    import torch

    V, A = [], []
    with torch.no_grad():
        for i in range(0, len(vid), bs):
            v = torch.from_numpy(np.ascontiguousarray(vid[i:i + bs])).to(device)
            a = torch.from_numpy(np.ascontiguousarray(aud[i:i + bs])).to(device).unsqueeze(1)
            V.append(model.embed_face(to_face_tensor(v)).float().cpu().numpy())
            A.append(model.embed_audio(a.float()).float().cpu().numpy())
    return np.concatenate(V), np.concatenate(A)


# ------------------------------------------------------------------------------------------------ scoring
def offset_curve(V, A, shift=0, vshift=VSHIFT, min_overlap=MIN_OVERLAP):
    """Mean distance per offset. shift=k simulates audio delayed by k frames (expected offset +k)."""
    W = len(V)
    s = np.arange(W)
    curve = {}
    for d in range(-vshift, vshift + 1):
        t = s + d                    # track window paired with video window s
        o = t - shift                # original audio window under that track position
        ok = (t >= 0) & (t < W) & (o >= 0) & (o < W)
        if ok.sum() >= min_overlap:
            curve[d] = float(np.linalg.norm(V[s[ok]] - A[o[ok]], axis=1).mean())
    return curve


def summarize(curve):
    if not curve:
        return {"confidence": None, "distance": None, "offset": None, "conf_at0": None, "dist_at0": None}
    ds = np.array(list(curve.keys()))
    vals = np.array(list(curve.values()))
    i = int(vals.argmin())
    med = float(np.median(vals))
    d0 = curve.get(0)
    return {"confidence": round(med - float(vals[i]), 4), "distance": round(float(vals[i]), 4),
            "offset": int(ds[i]), "conf_at0": None if d0 is None else round(med - d0, 4),
            "dist_at0": None if d0 is None else round(d0, 4)}
