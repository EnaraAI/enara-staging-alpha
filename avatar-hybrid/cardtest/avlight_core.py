"""Light avatar scout (claude/lms-avatar-light-scout, model 3): Wav2Lip 256 over the real teacher clips, batched.

Per 200 ms tick, for every student at once (one GPU batch): the 4 output frames (20 fps) of the clip frame that the
gesture schedule picks (same BodySched as today), the lower face (nose to chin) redrawn by Wav2Lip 256 from our voice
audio and blended back softly, the eyebrows lifted by a light warp driven by the speech and the sentence's mood tag
(same envelope as last night's avscale_child), the frame in I420 with the logo burned in on the GPU.
Device agnostic (the quality video runs it on the CPU, the card test on the L40S)."""
import math
import time

import numpy as np
import torch
import torch.nn.functional as F

SR = 16000
W, H = 1280, 720
FB = W * H * 3 // 2
NJ = 4  # output frames per 200 ms tick (20 fps)
KEEP = [0, 1, 2, 4]  # of the 5 clip frames (25 fps) per tick, the 4 shown at 20 fps (today's AV_FPS_OUT 20)
PREV = 3200  # samples of the previous chunk kept per student (mel context before the frame)


# ---------------------------------------------------------------- audio: Wav2Lip's melspectrogram, batched in torch
def _hz_to_mel(f):  # Slaney (librosa htk=False)
    f = np.asanyarray(f, dtype=np.float64)
    m = f / (200.0 / 3)
    lin = 1000.0 / (200.0 / 3)
    return np.where(f >= 1000.0, lin + np.log(np.maximum(f, 1e-9) / 1000.0) / (np.log(6.4) / 27.0), m)


def _mel_to_hz(m):
    m = np.asanyarray(m, dtype=np.float64)
    lin = 1000.0 / (200.0 / 3)
    return np.where(m >= lin, 1000.0 * np.exp((np.log(6.4) / 27.0) * (m - lin)), (200.0 / 3) * m)


def mel_basis(sr=SR, n_fft=800, n_mels=80, fmin=55.0, fmax=7600.0):  # = librosa.filters.mel (slaney norm)
    fft = np.linspace(0, sr / 2, 1 + n_fft // 2)
    mf = _mel_to_hz(np.linspace(_hz_to_mel(fmin), _hz_to_mel(fmax), n_mels + 2))
    fd = np.diff(mf)
    ramps = mf[:, None] - fft[None, :]
    w = np.zeros((n_mels, len(fft)))
    for i in range(n_mels):
        w[i] = np.maximum(0, np.minimum(-ramps[i] / fd[i], ramps[i + 2] / fd[i + 1]))
    w *= (2.0 / (mf[2:n_mels + 2] - mf[:n_mels]))[:, None]
    return w.astype(np.float32)


class Mel:
    """Wav2Lip audio.melspectrogram: preemphasis 0.97, STFT 800/200/800, 80 mels 55-7600 Hz, dB - 20, [-4, 4]."""

    def __init__(self, device):
        self.basis = torch.from_numpy(mel_basis()).to(device)
        self.win = torch.hann_window(800, periodic=True, device=device)

    def __call__(self, y):  # (N, T) float32 -> (N, 80, frames), frame k centred at sample 200 k
        y = torch.cat([y[:, :1], y[:, 1:] - 0.97 * y[:, :-1]], 1)
        d = torch.stft(y, 800, 200, 800, self.win, center=True, pad_mode="reflect", return_complex=True).abs()
        s = 20.0 * torch.log10(torch.clamp(self.basis @ d, min=1e-5)) - 20.0
        return torch.clamp(8.0 * ((s + 100.0) / 100.0) - 4.0, -4.0, 4.0)


# ---------------------------------------------------------------- eyebrows: last night's speech + mood envelope
MOODS = {"calm": (1.0, 3.0), "warm": (2.0, 4.0), "happy": (3.5, 5.0), "curious": (6.5, 5.0), "excited": (4.5, 8.0)}


def brows(x, B, mood, scale=1.0):
    """avscale_child._brows: per shown frame, a lift in LivePortrait eyebrow units (louder syllables lift the brows,
    the mood sets the base and the gain, about 0.6 s after the speech they settle)."""
    base, gain = MOODS.get(mood or "", MOODS["calm"])
    o = []
    for q in KEEP:
        seg = x[q * 640:q * 640 + 960]
        db = 20.0 * np.log10(float(np.sqrt(np.mean(seg * seg))) + 1e-6)
        if db > -42.0:
            B["quiet"] = 0
            B["lvl"] += 0.04 * (db - B["lvl"])
        else:
            B["quiet"] += 1
        e_ = min(1.0, max(0.0, (db - B["lvl"]) / 6.0)) if B["quiet"] == 0 else 0.0
        tgt = (base + gain * e_) if B["quiet"] < 12 else 0.0
        B["b"] += (tgt - B["b"]) * (0.45 if tgt > B["b"] else 0.12)
        o.append(B["b"] * scale)
    return o


# ---------------------------------------------------------------- the clip library (real teacher clips + face boxes)
def detect_faces(frames_bgr, yunet_path):
    """YuNet on every clip frame: box (x, y, w, h), eyes, nose, mouth corners. Missing frames take the neighbour's."""
    import cv2
    det = cv2.FaceDetectorYN.create(yunet_path, "", (W, H), 0.6, 0.3, 5000)
    out = []
    for f in frames_bgr:
        _, r = det.detect(f)
        out.append(None if r is None or len(r) == 0 else r[np.argmax(r[:, -1])][:14].astype(np.float64))
    last = next((o for o in out if o is not None), None)
    if last is None:
        raise RuntimeError("no face found in the clip")
    for i, o in enumerate(out):
        if o is None:
            out[i] = last
        last = out[i]
    return np.stack(out)


def smooth(a, T=5):  # LiveTalking genavatar get_smoothened_boxes (forward window mean)
    a = a.copy()
    for i in range(len(a)):
        w = a[len(a) - T:] if i + T > len(a) else a[i:i + T]
        a[i] = w.mean(0)
    return a


def rgb_to_i420(rgb):  # (B, 3, h, w) float 0..1, h and w even -> Y (B, h, w), U, V (B, h/2, w/2) float 0..255 (BT.601 limited)
    r, g, b = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    y = 16 + 219 * (0.299 * r + 0.587 * g + 0.114 * b)
    c = F.avg_pool2d(rgb, 2)
    r2, g2, b2 = c[:, 0], c[:, 1], c[:, 2]
    u = 128 + 224 * (-0.168736 * r2 - 0.331264 * g2 + 0.5 * b2)
    v = 128 + 224 * (0.5 * r2 - 0.418688 * g2 - 0.081312 * b2)
    return y, u, v


class Library:
    """Every clip frame on the device: RGB (for the face region), I420 (the frame as sent), the 256 face crop (BGR,
    Wav2Lip's input), the crop box, the region box (fixed size R, even origin) and the eyes in region pixels."""

    def __init__(self, clips, yunet_path, device, dtype, pad_bottom=0.06, R=None, dets=None):
        import cv2
        t0 = time.time()
        self.device, self.dtype = device, dtype
        self.lens, self.off = [len(c) for c in clips], np.cumsum([0] + [len(c) for c in clips])[:-1].tolist()
        allf = [f for c in clips for f in c]  # RGB uint8 (H, W, 3)
        if dets is None or len(dets) != len(allf):  # the face boxes (raw YuNet, smoothed per clip), or saved ones
            dets = np.concatenate([smooth(detect_faces([f[:, :, ::-1] for f in c], yunet_path)) for c in clips])
        d = np.asarray(dets, np.float64)
        self.det = d
        x, y, w, h = d[:, 0], d[:, 1], d[:, 2], d[:, 3]
        x0, y0, x1, y1 = x, y, x + w, y + h + pad_bottom * h
        self.box = np.stack([x0, y0, x1, y1], 1)
        side = max(float((x1 - x0).max()), float((y1 - y0).max()))
        self.R = R or int(math.ceil(side * 1.12 / 16.0) * 16)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        rx = np.clip(np.round((cx - self.R / 2) / 2) * 2, 0, W - self.R).astype(int)
        ry = np.clip(np.round((cy - self.R / 2) / 2) * 2, 0, H - self.R).astype(int)
        self.rxy = np.stack([rx, ry], 1)
        eyes = d[:, 4:8].reshape(-1, 2, 2) - self.rxy[:, None, :]  # right eye, left eye (region px)
        self.eyes = torch.tensor(eyes, dtype=torch.float32, device=device)
        crops = []
        for f, (a, b, c_, e) in zip(allf, self.box):
            a, b, c_, e = int(round(a)), int(round(b)), int(round(c_)), int(round(e))
            crops.append(cv2.resize(np.ascontiguousarray(f[b:e, a:c_, ::-1]), (256, 256)))  # BGR, as LiveTalking
        self.crop = torch.from_numpy(np.stack(crops)).to(device).permute(0, 3, 1, 2).to(dtype).div_(255.0).contiguous()
        self.rgb = torch.from_numpy(np.stack(allf)).to(device).permute(0, 3, 1, 2).contiguous()  # uint8 (N, 3, H, W)
        i420 = []
        for k in range(0, len(allf), 16):
            yy, uu, vv = rgb_to_i420(self.rgb[k:k + 16].float() / 255.0)
            i420.append(torch.cat([yy.flatten(1), uu.flatten(1), vv.flatten(1)], 1).round_().clamp_(0, 255).to(torch.uint8))
        self.i420 = torch.cat(i420).contiguous()  # (N, FB)
        # crop -> region sampling grid offsets (normalised crop coords of each region pixel)
        R_ = self.R
        pix = torch.arange(R_, device=device, dtype=torch.float32) + 0.5
        bx = torch.tensor(self.box, dtype=torch.float32, device=device)
        rr = torch.tensor(self.rxy, dtype=torch.float32, device=device)
        self.gx = ((rr[:, :1] + pix[None]) - bx[:, :1]) / (bx[:, 2:3] - bx[:, :1]) * 2 - 1  # (N, R)
        self.gy = ((rr[:, 1:] + pix[None]) - bx[:, 1:2]) / (bx[:, 3:4] - bx[:, 1:2]) * 2 - 1
        self.ms = round((time.time() - t0) * 1000)

    def gi(self, c, i):
        return self.off[c] + i


def lower_mask(device, top=0.50, top_f=0.14, side=0.07, side_f=0.12, bot=0.985, bot_f=0.05):
    """Soft blend window in the 256 crop: from just under the nose to the chin, cheek to cheek (raised-cosine edges)."""
    t = (torch.arange(256, device=device, dtype=torch.float32) + 0.5) / 256

    def ramp(v, a, b):
        return 0.5 - 0.5 * torch.cos(math.pi * ((v - a) / (b - a)).clamp(0, 1))
    wy = ramp(t, top, top + top_f) * ramp(1 - t, 1 - bot, 1 - bot + bot_f)
    wx = ramp(t, side, side + side_f) * ramp(1 - t, side, side + side_f)
    return (wy[:, None] * wx[None, :])[None, None]


class Renderer:
    """One call per tick for all students: render(jobs) -> (B, FB) uint8 I420 frames, in job order, NJ per job.
    job: {"sid", "x": float32 audio (AV_WIN samples from the chunk start), "fr": 5 x [clip, frame, xf], "mood", "reset"}"""

    def __init__(self, model, lib, device, dtype, logo_boxes=None, brow_px=0.45, mel_off=-0.08, bucket=16,
                 color_fix=True, a_alpha=1.0):
        self.m, self.L, self.dev, self.dt = model, lib, device, dtype
        self.mel = Mel(device)
        self.mask = lower_mask(device)
        self.logo = logo_boxes or []
        self.brow_px, self.mel_off, self.bucket, self.color_fix = brow_px, mel_off, bucket, color_fix
        self.a_alpha = a_alpha  # Wav2Lip audio strength (LiveTalking's a_alpha): 1.6 opens the mouth more, still clean
        self.S = {}  # per student: previous audio, brow state, last base frame index
        R = lib.R
        self.yy, self.xx = torch.meshgrid(torch.arange(R, device=device, dtype=torch.float32) + 0.5,
                                          torch.arange(R, device=device, dtype=torch.float32) + 0.5, indexing="ij")

    def _state(self, sid, reset):
        s = self.S.get(sid)
        if s is None or reset:
            s = {"prev": np.zeros(PREV, np.float32), "B": {"lvl": -30.0, "b": 0.0, "quiet": 99}, "last": None}
            self.S[sid] = s
        return s

    def _brow_grid(self, eyes, lift):
        """Region sampling grid (B, R, R, 2) that lifts the eyebrows by lift px (eyes and below fixed)."""
        R = self.L.R
        ed = (eyes[:, 1] - eyes[:, 0]).norm(dim=1).clamp(min=8.0)  # eye distance (px)
        dy = torch.zeros((eyes.shape[0], R, R), device=self.dev)
        for e in range(2):
            ex, ey = eyes[:, e, 0][:, None, None], eyes[:, e, 1][:, None, None]
            bx, by = ex, ey - 0.42 * ed[:, None, None]  # brow centre above the eye
            g = torch.exp(-(((self.xx - bx) / (0.42 * ed[:, None, None])) ** 2)
                          - (((self.yy - by) / (0.30 * ed[:, None, None])) ** 2))
            fade = ((ey - 0.10 * ed[:, None, None] - self.yy) / (0.20 * ed[:, None, None])).clamp(0, 1)  # 0 at the eye
            dy = torch.maximum(dy, g * fade)
        dy = dy * lift[:, None, None]
        gx = (self.xx[None] / R) * 2 - 1
        gy = ((self.yy[None] + dy) / R) * 2 - 1
        return torch.stack([gx.expand_as(gy), gy], -1)

    @torch.no_grad()
    def render(self, jobs, out=None):
        L, dev = self.L, self.dev
        tm = {}
        t0 = time.perf_counter()
        gis, xfs, prevs, mels_in, lifts, sids = [], [], [], [], [], []
        for jb in jobs:
            s = self._state(jb["sid"], jb.get("reset"))
            x = np.asarray(jb["x"], np.float32)
            mels_in.append(np.concatenate([s["prev"], x]))
            s["prev"] = x[:PREV].copy()
            lifts += brows(x, s["B"], jb.get("mood", ""))
            fr = [jb["fr"][i] for i in KEEP]
            for c, i, xf in fr:
                gis.append(L.gi(int(c), int(i)))
                xfs.append(float(xf))
                prevs.append(s["last"])
                s["last"] = gis[-1]
            sids.append(jb["sid"])
        n = len(gis)
        nb = int(math.ceil(n / self.bucket) * self.bucket)
        gi = torch.tensor(gis + [gis[-1]] * (nb - n), device=dev)
        # mel: frame j's window starts at (0.05 j + mel_off) s from the chunk start; buffer starts PREV samples earlier
        mel = self.mel(torch.from_numpy(np.stack(mels_in)).to(dev))  # (S, 80, T)
        k0 = [int(round((0.05 * j + self.mel_off) * 80 + PREV / 200)) for j in range(NJ)]
        mw = torch.stack([mel[:, :, k:k + 16] for k in k0], 1).reshape(-1, 1, 80, 16)  # (S*NJ, 1, 80, 16)
        if nb > n:
            mw = torch.cat([mw, mw[-1:].expand(nb - n, -1, -1, -1)])
        tm["prep"] = (time.perf_counter() - t0) * 1000
        t1 = time.perf_counter()
        face = L.crop.index_select(0, gi)
        inp = torch.cat([face.clone().index_fill_(2, torch.arange(128, 256, device=dev), 0), face], 1)
        if dev != "cpu":
            inp = inp.contiguous(memory_format=torch.channels_last)
        pred = self.m(mw.to(self.dt), inp, self.a_alpha)[:n].flip(1).float()  # BGR -> RGB
        if dev != "cpu":
            torch.cuda.synchronize()
        tm["model"] = (time.perf_counter() - t1) * 1000
        t2 = time.perf_counter()
        gi = gi[:n]
        R = L.R
        rxy = L.rxy[gis]
        region = torch.stack([L.rgb[g, :, ry:ry + R, rx:rx + R] for g, (rx, ry) in zip(gis, rxy)]).float().div_(255.0)
        lift = torch.tensor(lifts, device=dev, dtype=torch.float32) * self.brow_px
        if self.brow_px > 0:
            region = F.grid_sample(region, self._brow_grid(L.eyes[gi], lift), mode="bilinear", padding_mode="border",
                                   align_corners=False)
        gx, gy = L.gx[gi], L.gy[gi]
        grid = torch.stack([gx[:, None, :].expand(-1, R, -1), gy[:, :, None].expand(-1, -1, R)], -1)
        gen = F.grid_sample(pred, grid, mode="bilinear", padding_mode="border", align_corners=False)
        m = F.grid_sample(self.mask.expand(n, -1, -1, -1), grid, mode="bilinear", padding_mode="zeros",
                          align_corners=False)
        if self.color_fix:  # the model's colour drift under the mask, removed (per face, per channel)
            ws = m.sum((2, 3)).clamp(min=1.0)
            gen = gen + ((region - gen) * m).sum((2, 3), keepdim=True) / ws[:, :, None, None]
        region = region * (1 - m) + gen.clamp(0, 1) * m
        yy, uu, vv = rgb_to_i420(region)
        yy, uu, vv = (t_.round_().clamp_(0, 255).to(torch.uint8) for t_ in (yy, uu, vv))
        st = L.i420.index_select(0, gi) if out is None else torch.index_select(L.i420, 0, gi, out=out[:n])
        for b, xf in enumerate(xfs):  # a gesture switch away from the shared pose: crossfade from the last frame
            if xf < 0.999 and prevs[b] is not None:
                st[b] = (st[b].float() * xf + L.i420[prevs[b]].float() * (1 - xf)).round_().to(torch.uint8)
        Y = st[:, :W * H].view(n, H, W)
        U = st[:, W * H:W * H * 5 // 4].view(n, H // 2, W // 2)
        V = st[:, W * H * 5 // 4:].view(n, H // 2, W // 2)
        for b, (rx, ry) in enumerate(rxy):
            Y[b, ry:ry + R, rx:rx + R] = yy[b]
            U[b, ry // 2:(ry + R) // 2, rx // 2:(rx + R) // 2] = uu[b]
            V[b, ry // 2:(ry + R) // 2, rx // 2:(rx + R) // 2] = vv[b]
        for off, pw, ys, xs, bh, bw, inv, pre in self.logo:
            v = st[:, off + ys * pw:off + (ys + bh) * pw].view(n, bh, pw)[:, :, xs:xs + bw]
            v.copy_(((v.int() * inv + pre) >> 8).to(torch.uint8))
        if dev != "cpu":
            torch.cuda.synchronize()
        tm["post"] = (time.perf_counter() - t2) * 1000
        tm["wall"] = (time.perf_counter() - t0) * 1000
        tm["faces"], tm["batch"] = n, nb
        return st, tm


def logo_boxes(lg, device):  # modal_live.LogoI420 boxes on the device (same integer maths as the CPU path)
    return [(*[int(v) for v in (off, pw, ys, xs, bh, bw)], torch.from_numpy(inv.astype(np.int32)).to(device),
             torch.from_numpy(pre.astype(np.int32)).to(device)) for (off, pw, ys, xs, bh, bw, inv, pre) in lg.boxes]
