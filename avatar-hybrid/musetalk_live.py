"""MuseTalk 1.5 live renderer: the model child of the live half-body card (modal_live.py, AV_RENDERER=musetalk).
7 Dec owner GO (PLAN_MUSETALK_LIVE, from the light-renderer test claude/lms-avatar-light-musetalk: 13 lessons per L40S
at 20 fps, 0 underruns, fast TAESD decoder).

The teacher is today's: the 8 gesture clips of the live body path, played by the card's own clip schedule (the parent
sends the 5 clip frames of each 200 ms chunk). MuseTalk redraws only the lower face from the lesson's audio; the brows
get a light warp driven by the speech level and the sentence's expression. Clip frames where nobody speaks stay as
they are (no GPU work).

Same protocol as modal_live.AV_BODY_RUNNER: stdin, per chunk: one JSON line {expr, reset, fr, sid} + AV_WIN float32
samples (16 kHz, 200 ms + 205 ms look-ahead); stdout: "READY {"clips": [...]}" once, then, per chunk in the order
asked, "CH n ms\n" + n I420 frames (W x H of the clip set: 1280x720, or the HD head canvas; no logo: the parent burns it in). Every chunk waiting when the card is
free is rendered in ONE GPU step (plus a short wait for the other lessons of the same tick). All GPU work runs on this
process's main thread: PyTorch keeps its tuned-kernel cache per thread (the light test's runs 5-6 stalled without it).
"""
import json
import math
import os
import select
import sys
import time

out = os.fdopen(os.dup(1), "wb")
for _v in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS"):  # 7 Dec: small CPU pools, the card's
    os.environ.setdefault(_v, os.environ.get("MT_CPU_THREADS", "2"))   # LiveKit encoders share these cores
os.dup2(2, 1)  # anything a library prints goes to stderr; stdout carries only the protocol

import numpy as np  # noqa: E402

cfg = json.loads(sys.argv[1])
BODY, NAMES, MAT, MODELS = cfg["dir"], cfg["names"], cfg["mat"], cfg["models"]
NMAX = int(cfg.get("lessons", 13))
GATHER = float(cfg.get("gather_ms", 40)) / 1000
# 7 Dec owner (claude/lms-avatar-hd): the canvas size comes with the clip set. 1280x720 = the 8 half-body clips;
# the HD head set is the listen clip composed at 1920x1080, cut to its head canvas (mt_hd.py, e.g. 1320x660).
W, H = int(cfg.get("w", 1280)), int(cfg.get("h", 720))
FB = W * H * 3 // 2
# The 256 px MuseTalk face is pasted from a FACE_PX copy: 128 for the 720p clips (face box about 135 px, as the light
# test), 256 for the HD set (face box about 200 px: the full face, no softening down and up again)
FACE_PX = int(cfg.get("face_px", 128))
# Brow envelope per kept frame (avscale_child._brows): attack / release of the lift. 0.45 / 0.12 = the light test;
# head framing (eyes large on screen) uses a calmer envelope and a smoothed speech level (7 Dec owner: eye twitch)
BROW_ATT, BROW_REL = float(cfg.get("brow_attack", 0.45)), float(cfg.get("brow_release", 0.12))
BROW_EMA = float(cfg.get("brow_level_ema", 1.0))  # 1.0 = the level of each 60 ms window as is (the light test)
KEEP = [0, 1, 2, 4]  # 20 fps: 4 of the 5 clip frames of a chunk (the card runs at AV_FPS_OUT 20)
AV_CHUNK, AV_WIN = 3200, 6480
CTX = 4 * 16000  # whisper context per chunk: the last 4 s up to the end of the look-ahead
BUCKET = 8  # UNet / decoder batches padded to multiples of 8 frames (each shape tuned once at start)
BROW_K = float(cfg.get("brow_k", 0.007))  # brow lift in px per unit per px of eye distance
MOODS = {"calm": (1.0, 3.0), "warm": (2.0, 4.0), "happy": (3.5, 5.0), "curious": (6.5, 5.0), "excited": (4.5, 8.0)}
EXPR_MOOD = {"enc": "warm", "praise": "happy", "curious": "curious", "focus": "calm", "empathy": "warm"}
TICK_WAIT = float(cfg.get("tick_wait_ms", 60)) / 1000  # a tick's step waits for its lessons until tick + this
KEEPQ = int(cfg.get("keepq", 2))
RING, RING_N = None, int(cfg.get("shm_slots", 0))
if cfg.get("shm_fd") is not None:  # the parent's reply ring (memfd): frames go there, the pipe carries headers
    import mmap as _mmap
    _RM = _mmap.mmap(int(cfg["shm_fd"]), RING_N * 4 * FB)
    RING = np.frombuffer(_RM, np.uint8)  # a lesson behind: only its newest KEEPQ chunks of a step get a mouth
VAD_DB = -42.0  # a 20 ms frame louder than this is speech (the brows' own threshold)


# 7 Dec owner (6:20 PM): in head framing the head must not sway. The listen clip's head drifts 2-3 px side to side and
# the ping-pong loop reverses it. Each library frame is moved (sub-pixel, edges repeated) so its face centre (half the
# MuseTalk box centre, half the eye line) sits at the clip's mean; the per-frame centres are smoothed over 5 frames
# (mirrored ends) first so landmark noise never becomes jitter, and the move is clamped to STAB_MAX px. The materials
# (box, paste region, mask, brows) move with it, so mouth, blinks and brows are kept as they were.
STAB = bool(cfg.get("stab", False))
STAB_MAX = float(cfg.get("stab_max", 8.0))
# 7 Dec owner (6:22 PM): realistic, not frozen: only part of the sway is taken out (x 80%, y 50%), so a slow drift of
# about half a pixel and the breathing stay; the whole frame moves, so the neck and shoulders never slide against the head
STAB_KX, STAB_KY = float(cfg.get("stab_kx", 0.8)), float(cfg.get("stab_ky", 0.5))


# claude/lms-avatar-mt-finetune (7 Dec, after the fine-tune's first compare): the generated lower face is colour-matched
# to the library frame before the paste. Per channel mean / std in CIE LAB, measured on the lower-face skin ring (the
# blend mask minus a soft ellipse over the mouth, inside the face box) of the generated face and of the library frame,
# applied to the whole generated region (std ratio clamped to 0.7..1.4). Off by default ("color_match": false = today).
# "local" (the default when on): a low-frequency LAB correction instead of one mean / std per frame: the library frame's
# and the generated face's skin colour, each blurred over about RS/12 px with the mouth left out (normalised blur), and
# their difference added to the generated region: regional shading (a lighter chin, a flatter jaw) follows the library
# frame, the mouth, lips and teeth keep the generated detail.
_cm = cfg.get("color_match", False)
COLOR = bool(_cm)
# "calmlive" (8 Dec owner): the head's micro-motion is made here, per lesson (hyb/livemotion.py: slow drift, roll,
# small nods; deterministic per lesson), and applied to every output frame AFTER the mouth paste by a head-only
# feathered warp (the shoulders stay put). Off unless the config has "live_motion".
LIVE = cfg.get("live_motion")
COLOR_MODE = "global" if _cm == "global" else "local"
_WHITE = (0.95047, 1.0, 1.08883)
_M = ((0.4124564, 0.3575761, 0.1804375), (0.2126729, 0.7151522, 0.0721750), (0.0193339, 0.1191920, 0.9503041))
_MI = ((3.2404542, -1.5371385, -0.4985314), (-0.9692660, 1.8760108, 0.0415560), (0.0556434, -0.2040259, 1.0572252))


def rgb2lab(x):
    """(B, 3, H, W) sRGB [0, 1] -> CIE LAB (D65), float32."""
    import torch
    x = x.float().clamp(0, 1)
    lin = torch.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)
    M = torch.tensor(_M, device=x.device, dtype=x.dtype)
    xyz = torch.einsum("ij,bjhw->bihw", M, lin) / torch.tensor(_WHITE, device=x.device, dtype=x.dtype)[None, :, None, None]
    f = torch.where(xyz > 0.008856, xyz.clamp(min=1e-8) ** (1 / 3), 7.787 * xyz + 16 / 116)
    return torch.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], 1)


def lab2rgb(lab):
    import torch
    fy = (lab[:, 0] + 16) / 116
    f = torch.stack([fy + lab[:, 1] / 500, fy, fy - lab[:, 2] / 200], 1)
    xyz = torch.where(f ** 3 > 0.008856, f ** 3, (f - 16 / 116) / 7.787) * torch.tensor(_WHITE, device=lab.device, dtype=lab.dtype)[None, :, None, None]
    lin = torch.einsum("ij,bjhw->bihw", torch.tensor(_MI, device=lab.device, dtype=lab.dtype), xyz).clamp(0, 1)
    return torch.where(lin <= 0.0031308, 12.92 * lin, 1.055 * lin.clamp(min=1e-8) ** (1 / 2.4) - 0.055).clamp(0, 1)


def lab_stats(lab, w):
    """weighted per-channel mean / std: lab (B, 3, H, W), w (B, 1, H, W) -> (B, 3, 1, 1) each"""
    ws = w.sum((2, 3), keepdim=True).clamp(min=1.0)
    mu = (lab * w).sum((2, 3), keepdim=True) / ws
    sd = (((lab - mu) ** 2) * w).sum((2, 3), keepdim=True).div(ws).sqrt().clamp(min=1e-3)
    return mu, sd


def color_ring(grid, mask):
    """lower-face skin ring of each library frame: grid (N, RS, RS, 2) face-crop coords in [-1, 1], mask (N, 1, RS, RS)"""
    gx, gy = grid[..., 0], grid[..., 1]
    e = (gx / 0.42) ** 2 + ((gy - 0.48) / 0.30) ** 2  # the mouth (lower half of the 256 crop, centred)
    core = ((1.25 - e) / 0.45).clamp(0, 1)
    inbox = ((gx.abs() < 0.97) & (gy.abs() < 0.97) & (gy > 0.0)).float()
    return (mask * ((1 - core) * inbox)[:, None]).contiguous()


def color_match(gen, lib_mu, lib_sd, ring):
    """gen (B, 3, RS, RS) RGB [0, 1] -> colour-matched to the library frame's ring stats"""
    lab = rgb2lab(gen)
    mu, sd = lab_stats(lab, ring)
    k = (lib_sd / sd).clamp(0.7, 1.4)
    return lab2rgb((lab - mu) * k + lib_mu)


def box_blur(x, k):
    """two passes of a k x k box filter (about a Gaussian), reflect padded: x (B, C, H, W)"""
    import torch.nn.functional as F
    p = k // 2
    for _ in range(2):
        x = F.avg_pool2d(F.pad(x, (p, p, p, p), mode="reflect"), k, stride=1)
    return x


def local_ref(lab, w, k):
    """normalised blur of lab over the weight w: the low-frequency skin colour, filled in where w is 0 (the mouth)"""
    return box_blur(lab * w, k) / box_blur(w, k).clamp(min=1e-3)


def stabilise(frames, box, reg, mask, brow, lens, RS):
    import cv2
    box = box.astype(np.float64)
    brow = np.array(brow, np.float64)
    c = np.stack([0.5 * (box[:, 0] + box[:, 2]) / 2 + 0.5 * brow[:, :, 0].mean(1),
                  0.5 * (box[:, 1] + box[:, 3]) / 2 + 0.5 * brow[:, :, 3].mean(1)], 1)
    off0 = np.concatenate([[0], np.cumsum(lens)[:-1]]).astype(int)
    cs = np.empty_like(c)
    for o_, n in zip(off0, lens):  # per clip, centred 5-frame mean, mirrored at the ends (the loop is ping-pong)
        seg = c[o_:o_ + n]
        idx = np.abs(np.arange(-2, n + 2))
        idx = np.where(idx > n - 1, 2 * (n - 1) - idx, idx)
        pad = seg[idx]
        cs[o_:o_ + n] = np.stack([np.convolve(pad[:, d], np.ones(5) / 5, mode="valid") for d in range(2)], 1)
    tgt = cs[:lens[0]].mean(0)  # the listen clip's mean face position: the one the head framing shows
    o = np.clip((tgt - cs) * np.array([STAB_KX, STAB_KY]), -STAB_MAX, STAB_MAX)
    H_, W_ = frames.shape[1:3]
    out = np.empty_like(frames)
    regn = reg.astype(np.int64).copy()
    maskn = np.empty_like(mask)
    for k in range(len(frames)):
        M = np.float32([[1, 0, o[k, 0]], [0, 1, o[k, 1]]])
        out[k] = cv2.warpAffine(frames[k], M, (W_, H_), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        r = np.round(o[k] / 2) * 2  # the paste region moves by whole even pixels (I420); the mask takes the rest
        regn[k, 0] = int(min(max(reg[k, 0] + r[0], 0), W_ - RS))
        regn[k, 1] = int(min(max(reg[k, 1] + r[1], 0), H_ - RS))
        res = o[k] - (regn[k] - reg[k])
        Mm = np.float32([[1, 0, res[0]], [0, 1, res[1]]])
        maskn[k] = cv2.warpAffine(mask[k], Mm, (RS, RS), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    boxn = np.round(box + np.concatenate([o, o], 1)).astype(np.int64)
    boxn[:, [0, 2]] = np.clip(boxn[:, [0, 2]], 0, W_)
    boxn[:, [1, 3]] = np.clip(boxn[:, [1, 3]], 0, H_)
    brow[:, :, 0] += o[:, None, 0]
    brow[:, :, 1] += o[:, None, 1]
    brow[:, :, 3] += o[:, None, 1]
    r0 = cs[:lens[0]] + o[:lens[0]] - tgt  # what is left of the listen clip's face motion
    info = {"raw_range_px": [round(float(np.ptp(c[:lens[0], 0])), 2), round(float(np.ptp(c[:lens[0], 1])), 2)],
            "left_range_px": [round(float(np.ptp(r0[:, 0])), 2), round(float(np.ptp(r0[:, 1])), 2)],
            "max_move_px": round(float(np.abs(o).max()), 2)}
    return out, boxn, regn.astype(reg.dtype), maskn, brow.astype(np.float32), info


def read_clip(path):
    import subprocess
    r = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                       capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.uint8).reshape(-1, H, W, 3)


class Engine:
    """MuseTalk 1.5 for every lesson of the card at once (fp16). Library frames and their materials live on the GPU."""

    def __init__(self, log):
        import torch
        import torch.nn.functional as F
        torch.set_num_threads(int(os.environ.get("MT_CPU_THREADS", "2")))
        self.torch, self.F = torch, F
        t = time.time()
        sys.path.insert(0, "/opt/mtlib")
        import lips
        lips.MODELS = MODELS
        self.mt = lips.MuseTalk(parsing=False)
        self.mt.load_tiny()
        self.mt.optimize(channels_last=True)  # cudnn.benchmark on: every bucket shape is tuned once at warm-up
        self.vae_sf = self.mt.vae.scaling_factor
        log["models_s"] = round(time.time() - t, 1)
        t = time.time()
        clips = [read_clip(f"{BODY}/{nm}.mp4") for nm in NAMES]
        z = np.load(MAT)
        box, reg = z["box"], z["reg"]
        lens = [int(x) for x in z["lens"]] if "lens" in z.files else [len(c) for c in clips]
        if len(lens) != len(clips) or any(len(c) < n for c, n in zip(clips, lens)) or sum(lens) != len(box):
            raise RuntimeError(f"materials do not match the clips: {lens} vs {[len(c) for c in clips]}, {len(box)} boxes")
        self.lens = lens
        frames = np.concatenate([c[:n] for c, n in zip(clips, lens)])
        del clips
        self.RS = RS = int(z["RS"])
        self.N = N = int(sum(lens))
        self.off = np.concatenate([[0], np.cumsum(lens)[:-1]]).astype(int)
        mask_np, brow_np = z["mask"], z["brow"]
        if STAB:  # head framing: every library frame moved so the face stays put (the clip's own sway, ping-pong)
            frames, box, reg, mask_np, brow_np, log["stab"] = stabilise(frames, box, reg, mask_np, brow_np, lens, RS)
        self.reg = reg
        log["clips_s"] = round(time.time() - t, 1)
        t = time.time()
        dev = self.dev = os.environ.get("MT_DEVICE", "cuda")
        self.LIB = torch.empty((N, FB), dtype=torch.uint8, device=dev)  # library frames as I420 (no logo)
        self.REG = torch.empty((N, 3, RS, RS), dtype=torch.uint8, device=dev)
        for i in range(0, N, 32):
            x = torch.from_numpy(frames[i:i + 32]).to(dev).permute(0, 3, 1, 2).float().div(255)
            self.LIB[i:i + 32] = self.i420(x)
        for k in range(N):
            rx, ry = int(reg[k, 0]), int(reg[k, 1])
            self.REG[k] = torch.from_numpy(frames[k, ry:ry + RS, rx:rx + RS]).permute(2, 0, 1)
        import cv2
        crops = np.stack([cv2.resize(frames[k, box[k, 1]:box[k, 3], box[k, 0]:box[k, 2]], (256, 256),
                                     interpolation=cv2.INTER_LANCZOS4) for k in range(N)])  # RGB
        del frames
        lats = []
        half = torch.ones((256, 256), device=dev)
        half[128:] = 0
        with torch.no_grad():
            for i in range(0, N, 64):
                x = torch.from_numpy(crops[i:i + 64]).to(dev).permute(0, 3, 1, 2).float().div(255)
                xm = (x * half - 0.5) / 0.5
                xr = (x - 0.5) / 0.5
                vae = self.mt.vae.vae
                lm_ = vae.encode(xm.to(vae.dtype).contiguous(memory_format=torch.channels_last)).latent_dist.sample() * self.vae_sf
                lr_ = vae.encode(xr.to(vae.dtype).contiguous(memory_format=torch.channels_last)).latent_dist.sample() * self.vae_sf
                lats.append(torch.cat([lm_, lr_], 1))
        self.LAT = torch.cat(lats).to(self.mt.dtype)
        u = torch.arange(RS, device=dev, dtype=torch.float32) + 0.5
        bx = torch.from_numpy(box).float().to(dev)
        rg = torch.from_numpy(reg).float().to(dev)
        gx = ((rg[:, 0, None] + u[None] - bx[:, 0, None]) / (bx[:, 2] - bx[:, 0])[:, None]) * 2 - 1
        gy = ((rg[:, 1, None] + u[None] - bx[:, 1, None]) / (bx[:, 3] - bx[:, 1])[:, None]) * 2 - 1
        self.GRID = torch.stack([gx[:, None, :].expand(N, RS, RS), gy[:, :, None].expand(N, RS, RS)], -1).contiguous()
        self.MASK = (torch.from_numpy(mask_np).to(dev).float() / 255 * torch.from_numpy(z["alpha"]).to(dev)[:, None, None])[:, None]
        brow, iod = torch.from_numpy(np.ascontiguousarray(brow_np, np.float32)).to(dev), torch.from_numpy(z["iod"]).to(dev)
        X = rg[:, 0, None] + u[None] - 0.5
        Y = rg[:, 1, None] + u[None] - 0.5
        sm = lambda t_: t_.clamp(0, 1) ** 2 * (3 - 2 * t_.clamp(0, 1))  # noqa: E731
        field = torch.zeros((N, RS, RS), device=dev)
        for s in range(2):
            cx, cy, wb, ey = brow[:, s, 0], brow[:, s, 1], brow[:, s, 2], brow[:, s, 3]
            d = (ey - cy).clamp(min=4.0)
            ax = 1 - sm((((X - cx[:, None]).abs() / (0.5 * wb[:, None])) - 0.8) / 0.8)
            up = 1 - sm((cy[:, None] - Y) / (2.2 * d[:, None]))
            dn = 1 - sm((Y - cy[:, None]) / (0.85 * d[:, None]))
            ay = torch.where(Y <= cy[:, None], up, dn)
            field = torch.maximum(field, ay[:, :, None] * ax[:, None, :])
        edge = sm(torch.minimum(u - 0.5, RS - 0.5 - u) / 6.0)
        field = field * edge[None, :, None] * edge[None, None, :]
        self.BD = (field * BROW_K * iod[:, None, None] * 2 / RS).contiguous()
        if COLOR:  # the ring and the library frame's own LAB stats on it, once per library frame
            self.RING = color_ring(self.GRID, self.MASK)
            self.CK = max(5, (RS // 12) | 1)
            if COLOR_MODE == "local":  # the skin weight keeps the chin (the global ring stops at the box)
                gx, gy = self.GRID[..., 0], self.GRID[..., 1]
                e = (gx / 0.42) ** 2 + ((gy - 0.48) / 0.30) ** 2
                self.RING = (self.MASK.clamp(max=1) * ((e - 1.5) / 0.5).clamp(0, 1)[:, None]).contiguous()  # mouth + margin out
            mus, sds, refs = [], [], []
            for i in range(0, N, 32):
                lab_ = rgb2lab(self.REG[i:i + 32].float().div(255))
                if COLOR_MODE == "local":
                    refs.append(local_ref(lab_, self.RING[i:i + 32], self.CK).half())
                else:
                    m_, s_ = lab_stats(lab_, self.RING[i:i + 32])
                    mus.append(m_)
                    sds.append(s_)
            if COLOR_MODE == "local":
                self.LREF = torch.cat(refs)
            else:
                self.LMU, self.LSD = torch.cat(mus), torch.cat(sds)
            log["color_match"] = {"ring_px_med": round(float(self.RING.sum((1, 2, 3)).median()), 0)}
        self.BASE = torch.stack([(u * 2 / RS - 1)[None, :].expand(RS, RS), (u * 2 / RS - 1)[:, None].expand(RS, RS)], -1)
        self.state = {}
        self.prof = None
        self.copy_stream = torch.cuda.Stream() if dev != "cpu" else None
        if LIVE is not None:  # the head region (even-aligned box around the feathered ellipse) and its masks
            sys.path.insert(0, "/opt/mtlib")
            import livemotion
            lc = livemotion.conf(LIVE)
            full = livemotion.head_mask(H, W, lc["mask"])  # the warp's weight; its box = where it is above zero
            ys_, xs_ = np.nonzero(full > 1e-3)
            hx0, hy0 = int(xs_.min()) // 2 * 2, int(ys_.min()) // 2 * 2
            hx1, hy1 = min(W, (int(xs_.max()) + 2) // 2 * 2), min(H, (int(ys_.max()) + 2) // 2 * 2)
            if isinstance(lc["mask"], dict):  # the head's turning point (roll): centre of the head
                mcx, mcy = [float(v) for v in {**livemotion.HEAD, **lc["mask"]}["center"]]
            else:
                mcx, mcy = float(lc["mask"][0]), float(lc["mask"][1])
            mk = np.ascontiguousarray(full[hy0:hy1, hx0:hx1])
            self.HB = (hx0, hy0, hx1, hy1, mcx, mcy)
            self.HMY = torch.from_numpy(mk).to(dev)[None]
            self.HMC = torch.from_numpy(np.ascontiguousarray(mk[::2, ::2])).to(dev)[None]
            log["live_motion"] = {"box": [hx0, hy0, hx1, hy1], **{k: lc.get(k) for k in ("drift_px", "nod_px", "nod_every", "blink_min_s", "blink_max_s")}}
        self.timesteps = torch.tensor([0], device=dev)
        R2 = RS // 2  # the paste as one scatter: flat I420 offsets of the region (Y, then U, V) at x = y = 0
        iy, jy = torch.meshgrid(torch.arange(RS), torch.arange(RS), indexing="ij")
        ic, jc = torch.meshgrid(torch.arange(R2), torch.arange(R2), indexing="ij")
        self.PAT = torch.cat([(iy * W + jy).reshape(-1), W * H + (ic * (W // 2) + jc).reshape(-1),
                              W * H * 5 // 4 + (ic * (W // 2) + jc).reshape(-1)]).to(dev)
        self.PLANE_Y = (torch.arange(self.PAT.numel()) < RS * RS).to(dev)
        log.update(materials_s=round(time.time() - t, 1), RS=RS, frames=N,
                   brow_px_per_unit_med=round(float((BROW_K * iod).median()), 3))

    def i420(self, x):  # (B, 3, H, W) RGB [0, 1] -> (B, H*W*3/2) uint8, BT.601 limited range (modal_live.i420)
        torch = self.torch
        r, g, b = x[:, 0], x[:, 1], x[:, 2]
        y = 16 + 219 * (0.299 * r + 0.587 * g + 0.114 * b)
        u = 128 + 224 * (-0.168736 * r - 0.331264 * g + 0.5 * b)
        v = 128 + 224 * (0.5 * r - 0.418688 * g - 0.081312 * b)
        p = lambda c: self.F.avg_pool2d(c[:, None], 2)[:, 0]  # noqa: E731
        B = x.shape[0]
        return torch.cat([y.reshape(B, -1), p(u).reshape(B, -1), p(v).reshape(B, -1)], 1).round().clamp(0, 255).to(torch.uint8)

    def _pad(self, t, n):
        return t if t.shape[0] == n else self.torch.cat([t, t[-1:].expand(n - t.shape[0], *t.shape[1:])])

    def _fwd(self, lat, prompts):  # audio prompts + UNet + fast decoder for a padded batch (eager)
        pe = self.mt.pe(prompts)
        pred = self.mt.unet.model(lat, self.timesteps, encoder_hidden_states=pe).sample
        return self.mt.tiny.decode(pred.to(self.mt.dtype)).sample

    def _trt_run(self, lat, prompts, nb):
        torch = self.torch
        ctx = self.trt["ctx"]
        lp = self._pad(lat, nb).contiguous()  # NCHW, as exported
        pp = self._pad(prompts, nb).to(self.mt.dtype).contiguous()
        out = torch.empty((nb, 3, 256, 256), dtype=self.trt["out_dtype"], device=self.dev)
        ctx.set_input_shape("lat", tuple(lp.shape))
        ctx.set_input_shape("pr", tuple(pp.shape))
        ctx.set_tensor_address("lat", lp.data_ptr())
        ctx.set_tensor_address("pr", pp.data_ptr())
        ctx.set_tensor_address("img", out.data_ptr())
        if not ctx.execute_async_v3(torch.cuda.current_stream().cuda_stream):
            raise RuntimeError("TensorRT enqueue failed")
        return out

    def build_trt(self, log):
        """7 Dec owner GO: the UNet + fast decoder as ONE TensorRT fp16 engine (batch 8..BMAX, opt BMAX), built on this
        L40S at boot from an ONNX export, cached on the work volume (/work/mt_trt) for the next boots."""
        self.trt, self.use_trt = None, False
        if self.dev == "cpu" or os.environ.get("AV_MT_TRT", "0") != "1":
            return
        torch = self.torch
        t = time.time()
        try:
            import tensorrt as trt
            bneed = int(math.ceil(NMAX * len(KEEP) / BUCKET) * BUCKET)
            # one engine shape for every card size (batch 8..80, opt 80): the engine the load tests ran and cached is the
            # one production loads (no 3.5 min build at a production boot)
            bmax = max(bneed, int(os.environ.get("AV_MT_TRT_BMAX", "80")))
            gpu = torch.cuda.get_device_name().replace(" ", "_")
            cdir = "/work/mt_trt"
            # a fine-tuned UNet (MT_UNET) gets its own cached engine: the name carries the weights file's name and size,
            # so a test card never loads (or leaves) an engine built from other weights
            utag = ""
            if os.environ.get("MT_UNET"):
                up = os.environ["MT_UNET"]
                utag = "_" + os.path.basename(os.path.dirname(up)) + "-" + os.path.splitext(os.path.basename(up))[0] + f"-{os.path.getsize(up)}"
            plan_p = f"{cdir}/unet_taesd_b{bmax}_trt{trt.__version__}_{gpu}{utag}.plan"
            logger = trt.Logger(trt.Logger.WARNING)
            if os.path.exists(plan_p):
                plan = open(plan_p, "rb").read()
                log["trt_cached"] = True
            else:
                mt = self.mt

                class Wrap(torch.nn.Module):  # the modules as children: their weights export as initializers
                    def __init__(self_):
                        super().__init__()
                        self_.pe, self_.unet, self_.dec = mt.pe, mt.unet.model, mt.tiny
                        self_.register_buffer("ts", mt.timesteps.clone())

                    def forward(self_, lat, pr):
                        pred = self_.unet(lat, self_.ts, encoder_hidden_states=self_.pe(pr)).sample
                        return self_.dec.decode(pred.to(mt.dtype)).sample

                for m_ in (mt.pe, mt.unet.model, mt.tiny):
                    m_.requires_grad_(False)

                onnx_p = "/tmp/mt_trt/m.onnx"
                os.makedirs("/tmp/mt_trt", exist_ok=True)
                lat = self.LAT[:BUCKET].contiguous()
                pr = torch.zeros((BUCKET, 50, 384), dtype=mt.dtype, device=self.dev)
                with torch.no_grad():
                    torch.onnx.export(Wrap().eval(), (lat, pr), onnx_p, input_names=["lat", "pr"], output_names=["img"],
                                      dynamic_axes={"lat": {0: "B"}, "pr": {0: "B"}, "img": {0: "B"}}, opset_version=17,
                                      do_constant_folding=True)
                log["trt_onnx_s"] = round(time.time() - t, 1)
                builder = trt.Builder(logger)
                net = builder.create_network(0)
                parser = trt.OnnxParser(net, logger)
                if not parser.parse_from_file(onnx_p):
                    raise RuntimeError("onnx parse: " + "; ".join(str(parser.get_error(i)) for i in range(parser.num_errors))[:300])
                cfg_ = builder.create_builder_config()
                cfg_.set_flag(trt.BuilderFlag.FP16)
                cfg_.set_memory_pool_limit(trt.MemoryPoolType.WORKSPACE, 8 << 30)
                cfg_.builder_optimization_level = int(os.environ.get("AV_MT_TRT_OPT", "2"))
                prof = builder.create_optimization_profile()
                prof.set_shape("lat", (BUCKET, 8, 32, 32), (bmax, 8, 32, 32), (bmax, 8, 32, 32))
                prof.set_shape("pr", (BUCKET, 50, 384), (bmax, 50, 384), (bmax, 50, 384))
                cfg_.add_optimization_profile(prof)
                t2 = time.time()
                plan = builder.build_serialized_network(net, cfg_)
                if plan is None:
                    raise RuntimeError("TensorRT build failed")
                plan = bytes(plan)
                log["trt_build_s"] = round(time.time() - t2, 1)
                try:
                    os.makedirs(cdir, exist_ok=True)
                    open(plan_p + ".tmp", "wb").write(plan)
                    os.replace(plan_p + ".tmp", plan_p)
                except Exception as e:  # noqa: BLE001
                    log["trt_cache_err"] = repr(e)[:120]
            eng = trt.Runtime(logger).deserialize_cuda_engine(plan)
            ctx = eng.create_execution_context()
            od = {trt.DataType.HALF: torch.float16, trt.DataType.FLOAT: torch.float32}[eng.get_tensor_dtype("img")]
            self.trt, self.use_trt = {"eng": eng, "ctx": ctx, "out_dtype": od}, True
            # quality vs eager (the graphs) on real latents, every bucket; warms each shape once
            g_ = torch.Generator(device=self.dev).manual_seed(1)
            worst, mse, cnt = 0.0, 0.0, 0
            with torch.no_grad():
                for nb in range(BUCKET, bneed + 1, BUCKET):
                    li = torch.randint(0, self.N, (nb,), device=self.dev, generator=g_)
                    lat = self.LAT.index_select(0, li)
                    pr = (torch.randn((nb, 50, 384), device=self.dev, generator=g_) * 0.5).to(self.mt.dtype)
                    self.use_trt = False
                    a = (self.faces(lat, pr) * 255).round()
                    self.use_trt = True
                    b = (self.faces(lat, pr) * 255).round()
                    worst = max(worst, float((a - b).abs().max()))
                    mse += float(((a - b) ** 2).mean())
                    cnt += 1
            torch.cuda.synchronize()
            m_ = mse / max(1, cnt)
            log.update(trt=True, trt_s=round(time.time() - t, 1), trt_face_max_diff=worst,
                       trt_face_psnr=round(10 * math.log10(255 ** 2 / m_), 2) if m_ > 0 else 99.0)
        except Exception as e:  # noqa: BLE001
            import traceback
            print("MT_TRT failed, eager instead: " + repr(e)[:300] + " " + traceback.format_exc()[-600:], file=sys.stderr, flush=True)
            self.trt, self.use_trt = None, False
            log["trt"] = False

    def capture(self, log):
        """CUDA graphs (7 Dec owner GO): the UNet + decoder of each bucket (8, 16, .. frames) captured once at boot on
        this thread, after the warm-up tuned every shape: one replay instead of ~1,000 kernel launches per step. Each
        graph is checked against eager on real latents; any difference > 1 grey level and graphs are off."""
        torch = self.torch
        self.graphs = {}
        if self.dev == "cpu" or os.environ.get("MT_GRAPHS", "1") == "0":
            return
        t = time.time()
        bmax = int(math.ceil(NMAX * len(KEEP) / BUCKET) * BUCKET)
        g_ = torch.Generator(device=self.dev).manual_seed(0)
        worst = 0.0
        try:
            with torch.no_grad():
                for nb in range(BUCKET, bmax + 1, BUCKET):
                    li = torch.randint(0, self.N, (nb,), device=self.dev, generator=g_)
                    lat = self.LAT.index_select(0, li).contiguous(memory_format=torch.channels_last)
                    pr = (torch.randn((nb, 50, 384), device=self.dev, generator=g_) * 0.5).to(self.mt.dtype)
                    sl, sp = lat.clone(memory_format=torch.channels_last), pr.clone()
                    st = torch.cuda.Stream()
                    st.wait_stream(torch.cuda.current_stream())
                    with torch.cuda.stream(st):
                        for _ in range(2):
                            self._fwd(sl, sp)
                    torch.cuda.current_stream().wait_stream(st)
                    g = torch.cuda.CUDAGraph()
                    with torch.cuda.graph(g):
                        so = self._fwd(sl, sp)
                    ref = self._fwd(lat, pr)
                    g.replay()
                    a = ((ref.float() / 2 + 0.5).clamp(0, 1) * 255).round()
                    b = ((so.float() / 2 + 0.5).clamp(0, 1) * 255).round()
                    worst = max(worst, float((a - b).abs().max()))
                    self.graphs[nb] = (g, sl, sp, so)
            torch.cuda.synchronize()
        except Exception as e:  # noqa: BLE001
            print("MT_GRAPH failed, eager instead: " + repr(e)[:300], file=sys.stderr, flush=True)
            self.graphs = {}
        if worst > 1.0:
            print(f"MT_GRAPH differs from eager by {worst} grey levels: eager instead", file=sys.stderr, flush=True)
            self.graphs = {}
        log.update(graphs=sorted(self.graphs), graph_vs_eager_max=worst, graph_s=round(time.time() - t, 1))

    def faces(self, lat, prompts):
        """lat (F, 8, 32, 32), prompts (F, 50, 384) -> (F, 3, 256, 256) RGB [0, 1], fast TAESD decoder."""
        torch = self.torch
        n = lat.shape[0]
        nb = int(math.ceil(n / BUCKET) * BUCKET)
        if getattr(self, "trt", None) is not None and self.use_trt:  # TensorRT fp16 engine (UNet + decoder)
            return (self._trt_run(lat, prompts, nb)[:n].float() / 2 + 0.5).clamp(0, 1)
        gr = getattr(self, "graphs", {}).get(nb)
        if gr is not None:  # the bucket's graph: inputs into its static buffers (padded as eager pads), one replay
            g, sl, sp, so = gr
            sl[:n].copy_(lat)
            sp[:n].copy_(prompts)
            if nb > n:
                sl[n:].copy_(lat[-1:].expand(nb - n, *lat.shape[1:]))
                sp[n:].copy_(prompts[-1:].expand(nb - n, *prompts.shape[1:]))
            g.replay()
            img = so
        else:
            lat = self._pad(lat, nb).contiguous(memory_format=torch.channels_last)
            img = self._fwd(lat, self._pad(prompts, nb).to(self.mt.dtype))
        return (img[:n].float() / 2 + 0.5).clamp(0, 1)

    def _log_mel(self, x):
        """lips.MuseTalk.log_mel on a device tensor (B, n <= 480000): same recipe, no per-segment host upload."""
        torch, mt = self.torch, self.mt
        if not hasattr(mt, "_melfb"):
            mt._melfb = torch.tensor(mt.ap.feature_extractor.mel_filters, device=x.device, dtype=torch.float32)
            mt._win = torch.hann_window(400, device=x.device)
        xx = torch.zeros(x.shape[0], 480000, device=x.device)
        xx[:, :x.shape[1]] = x
        st = torch.stft(xx, 400, 160, window=mt._win, return_complex=True)
        mag = st[..., :-1].abs() ** 2
        mel = mt._melfb.T @ mag
        lg = torch.clamp(mel, min=1e-10).log10()
        lg = torch.maximum(lg, lg.amax(dim=(1, 2), keepdim=True) - 8.0)
        return ((lg + 4.0) / 4.0).to(mt.dtype)

    def _up(self, a, dtype=None):
        """host array -> device without a sync (pinned staging from the caching host allocator, async copy)."""
        t = self.torch.from_numpy(np.ascontiguousarray(a))
        if self.dev != "cpu":
            t = t.pin_memory().to(self.dev, non_blocking=True)
        return t if dtype is None else t.to(dtype)

    def launch(self, jobs, dst):
        """Queue one batched step on the GPU for all jobs (several chunks of one lesson allowed, in order). No host
        sync: the per-frame data goes up in 2 uploads, the paste is ONE scatter for every frame, the frames come down
        in ONE async copy into dst (pinned, (>= nf, FB) uint8). Returns (nf, n_live_frames)."""
        torch, F = self.torch, self.F
        lib, al, bw, xf, owner, hmv = [], [], [], [], [], []
        for si, j in enumerate(jobs):
            for q in range(len(KEEP)):
                hmv.append(j["hm"][q] if j.get("hm") else (0.0, 0.0, 0.0))
                ci, fi, x_ = j["fr"][q]
                ci = int(ci) if int(ci) < len(self.lens) else 0  # a one-clip set (the HD head set): the listen clip
                lib.append(int(self.off[int(ci)] + min(int(fi), self.lens[int(ci)] - 1)))
                al.append(j["alpha"][q])
                bw.append(j["brow"][q])
                xf.append(float(x_))
                owner.append(si)
        nf = len(lib)
        live = [k for k in range(nf) if al[k] > 0]
        regk = [k for k in range(nf) if al[k] > 0 or abs(bw[k]) > 0.05]
        lib_a = np.asarray(lib, np.int64)
        with torch.no_grad():
            libt = self._up(lib_a)
            outf = self.LIB.index_select(0, libt)
            if live:
                ls = sorted({owner[k] for k in live})  # live jobs (chunks), each with its own whisper context
                pos = {s: i for i, s in enumerate(ls)}
                fl = []
                for c0 in range(0, len(ls), NMAX):  # whisper batches as warmed (<= NMAX segments, even)
                    part = ls[c0:c0 + NMAX]
                    nb = int(math.ceil(len(part) / 2) * 2)
                    seg = np.stack([jobs[s]["ctx"] for s in part] + [jobs[part[-1]]["ctx"]] * (nb - len(part)))
                    fl.append(self.mt.encode(self._log_mel(self._up(seg)))[:len(part)])
                feat = fl[0] if len(fl) == 1 else torch.cat(fl)  # (n_live_jobs, 1500, 5, 384)
                self._mark("whisper")
                idx = np.empty((len(live), 10), np.int64)
                rows = np.empty(len(live), np.int64)
                for r_, k in enumerate(live):
                    j = jobs[owner[k]]
                    fa = j["kk"] * 5 + KEEP[k % len(KEEP)]
                    a = int(math.floor(fa * 2 - j["ctx_beg"] / 16000 * 50)) - 4
                    rows[r_] = pos[owner[k]]
                    idx[r_] = np.arange(a, a + 10)
                nl = len(live)
                live_a = np.asarray(live, np.int64)
                ints = self._up(np.concatenate([rows, np.clip(idx, 0, feat.shape[1] - 1).ravel(), live_a]))
                flts = self._up(np.concatenate([(idx >= 0).astype(np.float32).ravel(),
                                                np.asarray([al[k] for k in live], np.float32)]))
                rt, it, lpos = ints[:nl], ints[nl:nl + nl * 10].view(nl, 10), ints[nl + nl * 10:]
                valid, alv = flts[:nl * 10].view(nl, 10).to(feat.dtype), flts[nl * 10:]
                prompts = (feat[rt[:, None].expand_as(it), it] * valid[:, :, None, None]).reshape(nl, 50, 384)
                lt = libt.index_select(0, lpos)
                lat = self.LAT.index_select(0, lt)
                bmax = int(math.ceil(NMAX * len(KEEP) / BUCKET) * BUCKET)  # warmed UNet shapes only
                face = torch.cat([self.faces(lat[c0:c0 + bmax], prompts[c0:c0 + bmax]) for c0 in range(0, nl, bmax)])
                self._mark("unet_decode")
            if regk:
                regk_a = np.asarray(regk, np.int64)
                rg = self.reg[lib_a[regk_a]].astype(np.int64)
                offy = rg[:, 1] * W + rg[:, 0]
                offc = (rg[:, 1] // 2) * (W // 2) + rg[:, 0] // 2
                nr = len(regk)
                rpos = {k: i for i, k in enumerate(regk)}
                ri = self._up(np.concatenate([regk_a, offy, offc, np.asarray([rpos[k] for k in live], np.int64)]))
                rk, oy, oc, li = ri[:nr], ri[nr:2 * nr], ri[2 * nr:3 * nr], ri[3 * nr:]
                rt_ = libt.index_select(0, rk)
                R = self.REG.index_select(0, rt_).float().div(255)
                if live:
                    f128 = face if FACE_PX >= 256 else F.interpolate(face, size=(FACE_PX, FACE_PX), mode="area")
                    fr_ = F.grid_sample(f128, self.GRID.index_select(0, lt), mode="bilinear", padding_mode="border",
                                        align_corners=False)
                    if COLOR and COLOR_MODE == "local":
                        lab_ = rgb2lab(fr_)
                        fr_ = lab2rgb(lab_ + self.LREF.index_select(0, lt).float()
                                      - local_ref(lab_, self.RING.index_select(0, lt), self.CK))
                    elif COLOR:
                        fr_ = color_match(fr_, self.LMU.index_select(0, lt), self.LSD.index_select(0, lt),
                                          self.RING.index_select(0, lt))
                    m = self.MASK.index_select(0, lt) * alv[:, None, None, None]
                    R[li] = R[li] * (1 - m) + fr_ * m
                if any(abs(bw[k]) > 0.05 for k in regk):  # host-side test (was a GPU->CPU sync)
                    bv = self._up(np.asarray([bw[k] for k in regk], np.float32))
                    g = self.BASE[None].repeat(nr, 1, 1, 1)
                    g[..., 1] = g[..., 1] + self.BD.index_select(0, rt_) * bv[:, None, None]
                    R = F.grid_sample(R, g, mode="bilinear", padding_mode="border", align_corners=False)
                Q = self.i420(R)  # (nr, RS*RS*3/2) uint8 on the GPU
                flat = (rk[:, None] * FB + self.PAT[None] + torch.where(self.PLANE_Y[None], oy[:, None], oc[:, None]))
                outf.view(-1).index_copy_(0, flat.view(-1), Q.view(-1))  # every region of every frame at once
            if LIVE is not None and nf:  # every frame's head moved by its lesson's micro-motion (after the paste)
                self._head_warp(outf, self._up(np.asarray(hmv, np.float32)))
            for k in range(nf):  # a cut between clips: short crossfade from the last frame shown (today's rule)
                S = self.state.setdefault(jobs[owner[k]]["sid"], {"last": None, "cut": None})
                if jobs[owner[k]]["reset"] and k % len(KEEP) == 0:
                    S.update(last=None, cut=None)
                if xf[k] < 1.0 and S["last"] is not None:
                    if S["cut"] is None:
                        S["cut"] = S["last"].clone()
                    outf[k] = (S["cut"].float() * (1 - xf[k]) + outf[k].float() * xf[k]).round().to(torch.uint8)
                else:
                    S["cut"] = None
                S["last"] = outf[k]
            self._mark("paste")
            ev = None
            if self.dev == "cpu":
                dst[:nf].copy_(outf)
            else:  # the copy down on its own stream: the next step's GPU work overlaps it
                cs = self.copy_stream
                cs.wait_stream(torch.cuda.current_stream())
                with torch.cuda.stream(cs):
                    dst[:nf].copy_(outf, non_blocking=True)
                    ev = torch.cuda.Event(blocking=True)
                    ev.record(cs)
                outf.record_stream(cs)
                if self.prof is not None:
                    self.prof.append(("d2h", ev))
        return nf, len(live), ev

    def _head_warp(self, outf, hm):
        """outf (nf, FB) I420 uint8 in place: each frame's head region moved by hm[k] = (dx, dy, roll_deg) about the
        head centre, blended in with the feathered head mask (Y at full, U / V at half resolution)."""
        torch, F = self.torch, self.F
        hx0, hy0, hx1, hy1, mcx, mcy = self.HB
        nf, w, h = hm.shape[0], hx1 - hx0, hy1 - hy0
        a = hm[:, 2] * (math.pi / 180)
        c, s_ = torch.cos(a), torch.sin(a)
        cx_n, cy_n = (mcx - hx0) / w * 2 - 1, (mcy - hy0) / h * 2 - 1
        th = torch.zeros((nf, 2, 3), device=hm.device)  # output p -> input p: inverse of rotate(roll) then move(d)
        th[:, 0, 0], th[:, 0, 1] = c, s_ * h / w
        th[:, 1, 0], th[:, 1, 1] = -s_ * w / h, c
        tx, ty = -hm[:, 0] * 2 / w, -hm[:, 1] * 2 / h
        th[:, 0, 2] = cx_n - (th[:, 0, 0] * cx_n + th[:, 0, 1] * cy_n) + (th[:, 0, 0] * tx + th[:, 0, 1] * ty)
        th[:, 1, 2] = cy_n - (th[:, 1, 0] * cx_n + th[:, 1, 1] * cy_n) + (th[:, 1, 0] * tx + th[:, 1, 1] * ty)
        planes = [(outf[:, :W * H].view(nf, H, W), hx0, hy0, hx1, hy1, self.HMY)]
        for o in (W * H, W * H * 5 // 4):
            planes.append((outf[:, o:o + W * H // 4].view(nf, H // 2, W // 2), hx0 // 2, hy0 // 2, hx1 // 2, hy1 // 2, self.HMC))
        for pl, x0, y0, x1, y1, m in planes:
            r = pl[:, y0:y1, x0:x1].float()
            g = F.affine_grid(th, (nf, 1, y1 - y0, x1 - x0), align_corners=False)
            wv = F.grid_sample(r[:, None], g, mode="bilinear", padding_mode="border", align_corners=False)[:, 0]
            pl[:, y0:y1, x0:x1] = (wv * m + r * (1 - m)).round().clamp(0, 255).to(torch.uint8)

    def _mark(self, name):  # stage timing for the boot profile only (no cost otherwise)
        if self.prof is not None:
            e = self.torch.cuda.Event(enable_timing=True)
            e.record()
            self.prof.append((name, e))

    def profile(self, jobs, log, reps=5, key="stage_ms_13"):
        """GPU time per stage of one real-size step (boot log): where the ~100 ms floor at 13 lessons goes."""
        torch = self.torch
        if self.dev == "cpu":
            return
        acc = {}
        for _ in range(reps):
            self.prof = []
            dst = torch.empty((len(jobs) * len(KEEP), FB), dtype=torch.uint8, pin_memory=True)
            torch.cuda.synchronize()
            t0 = torch.cuda.Event(enable_timing=True)
            t0.record()
            _n, _l, ev = self.launch(jobs, dst)
            ev.synchronize()
            torch.cuda.synchronize()
            prev = t0
            for name, e in self.prof:
                if name == "d2h":
                    continue
                acc[name] = acc.get(name, 0.0) + prev.elapsed_time(e) / reps
                prev = e
            self.prof = None
        self.state.clear()
        log[key] = {k: round(v, 1) for k, v in acc.items()}

    def step(self, jobs):
        """Synchronous form (tests, warm-up): the bytes of all frames (4 per job, in job order), live frame count."""
        nf = len(jobs) * len(KEEP)
        dst = self.torch.empty((nf, FB), dtype=self.torch.uint8, pin_memory=self.dev != "cpu")
        nf, nl, _ev = self.launch(jobs, dst)
        if self.dev != "cpu":
            self.torch.cuda.synchronize()
        return dst.numpy().tobytes(), nl


class Lesson:
    """One lesson's running state: audio history (whisper context), mouth weight from speech, brows."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.hist = np.zeros(0, np.float32)
        self.kk = 0
        self.lm = None  # a new lesson on this slot: its own micro-motion from t = 0
        self.B = {"lvl": -30.0, "b": 0.0, "quiet": 99, "e": 0.0}

    def brows(self, x, mood):  # avscale_child._brows (the light test's brows), unchanged
        base, gain = MOODS.get(mood or "", MOODS["calm"])
        B, o = self.B, []
        for q in KEEP:
            seg = x[q * 640:q * 640 + 960]
            db = 20.0 * np.log10(float(np.sqrt(np.mean(seg * seg))) + 1e-6)
            if db > -42.0:
                B["quiet"] = 0
                B["lvl"] += 0.04 * (db - B["lvl"])
            else:
                B["quiet"] += 1
            e_ = min(1.0, max(0.0, (db - B["lvl"]) / 6.0)) if B["quiet"] == 0 else 0.0
            B["e"] += (e_ - B["e"]) * BROW_EMA  # BROW_EMA 1.0: e_ as is (the light test)
            tgt = (base + gain * B["e"]) if B["quiet"] < 12 else 0.0
            B["b"] += (tgt - B["b"]) * (BROW_ATT if tgt > B["b"] else BROW_REL)
            o.append(B["b"])
        return o

    def alpha(self, a, x):
        """Mouth weight per kept frame: fades in 0.2 s before speech (the chunk's 205 ms look-ahead), full during it
        and 0.2 s after, fades out 0.2-0.6 s after (the light test's rule, with speech found from the audio)."""
        tail = self.hist[-9600:]
        buf = np.concatenate([tail, x])
        b0 = a - len(tail)
        nfr = len(buf) // 320
        e = buf[:nfr * 320].reshape(nfr, 320)
        db = 20.0 * np.log10(np.sqrt((e * e).mean(1)) + 1e-6)
        sp = (b0 + (np.nonzero(db > VAD_DB)[0] + 0.5) * 320) / 16000.0
        o = []
        for q in KEEP:
            if not len(sp):
                o.append(0.0)
                continue
            d = (a + q * 640) / 16000.0 - sp
            k = np.where((d >= -0.2) & (d < 0), (d + 0.2) / 0.2,
                         np.where((d >= 0) & (d <= 0.2), 1.0, np.where((d > 0.2) & (d <= 0.6), 1 - (d - 0.2) / 0.4, 0.0)))
            o.append(float(max(0.0, min(1.0, k.max()))))
        return o

    def head(self, sid):  # the lesson's own micro-motion (calmlive), seeded by the lesson
        if LIVE is None:
            return None
        if getattr(self, "lm", None) is None:
            sys.path.insert(0, "/opt/mtlib")
            import livemotion
            self.lm = livemotion.LiveMotion(LIVE, sid)
        return [self.lm.at((self.kk * 5 + q) / 25.0) for q in KEEP]

    def job(self, sid, req, x):
        if req.get("reset"):
            self.reset()
        a = self.kk * AV_CHUNK
        fr = req["fr"]
        kf = [fr[q] for q in KEEP] if len(fr) >= 5 else (list(fr) + [fr[-1]] * 4)[:4]
        al = self.alpha(a, x)
        j = {"sid": sid, "kk": self.kk, "reset": bool(req.get("reset")), "fr": kf, "alpha": al,
             "brow": self.brows(x, EXPR_MOOD.get(req.get("expr") or "", "calm")), "ctx_beg": a + AV_WIN - CTX}
        if max(al) > 0:
            c = np.concatenate([self.hist[-(CTX - AV_WIN):], x])
            j["ctx"] = np.concatenate([np.zeros(CTX - len(c), np.float32), c]) if len(c) < CTX else c
        if LIVE is not None:  # speech-driven head motion (live_motion.speak) hears the chunk with its look-ahead
            if getattr(self, "lm", None) is None:
                self.head(sid)  # creates the lesson's motion
            self.lm.audio(x, self.kk * AV_CHUNK / 16000.0)
        hm = self.head(sid)
        if hm is not None:
            j["hm"] = hm
        self.hist = np.concatenate([self.hist, x[:AV_CHUNK]])[-CTX:]
        self.kk += 1
        return j


def warm(eng, log):
    """Tune every shape a card meets once (UNet + decoder buckets, whisper batches), then a realistic mixed start."""
    t = time.time()
    rng = np.random.default_rng(0)
    ls = eng.lens

    def fake(i, kk, al):
        ci = int(rng.integers(0, len(ls)))
        f0 = int(rng.integers(0, max(1, ls[ci] - 5)))
        return {"sid": 10000 + i, "kk": kk, "reset": False, "fr": [[ci, f0 + q, 1.0] for q in range(4)], "alpha": al,
                "brow": [3.0] * 4, "ctx_beg": kk * AV_CHUNK + AV_WIN - CTX,
                "ctx": (rng.standard_normal(CTX) * 0.05).astype(np.float32)}

    eng._fake = fake
    for n in range(1, NMAX + 1):
        eng.step([fake(i, 20, [1.0] * 4) for i in range(n)])
    for kk in range(40):  # partial mouths, some lessons quiet: every bucket again in mixed shapes
        jobs = []
        for i in range(NMAX):
            r = rng.random()
            al = [1.0] * 4 if r < 0.5 else [0.0] * 4 if r < 0.8 else list(np.clip(rng.random(4) * 2 - 0.5, 0, 1))
            jobs.append(fake(i, 20 + kk, [float(v) for v in al]))
        eng.step(jobs)
    eng.state.clear()
    if eng.dev != "cpu":
        eng.torch.cuda.synchronize()
    log["warm_s"] = round(time.time() - t, 1)


class Writer:
    """Replies go out on their own thread: it waits for a step's frames (a blocking CUDA event: it sleeps, no spin)
    and writes them straight from pinned memory (no bytes copies), while the GPU thread queues the next step.
    A ring of pinned output buffers bounds how far the GPU thread can run ahead."""

    def __init__(self, eng, slots=3):
        import queue
        import threading
        self.eng, self.torch = eng, eng.torch
        self.free, self.q = queue.Queue(), queue.Queue()
        for _ in range(slots):
            self.free.put(None)  # buffers are made on first use and grown when a merged step needs more frames
        self.err, self.slot = None, 0
        threading.Thread(target=self._run, daemon=True).start()

    def buf(self, nf):
        b = self.free.get()
        if b is None or b.shape[0] < nf:
            b = self.torch.empty((max(nf, NMAX * len(KEEP) + 8), FB), dtype=self.torch.uint8,
                                 pin_memory=self.eng.dev != "cpu")
        return b

    def put(self, b, nf, nchunks, t_start, ev, done_cb):
        self.q.put((b, nf, nchunks, t_start, ev, done_cb))

    def _run(self):
        try:
            while True:
                b, nf, nch, t_start, ev, cb = self.q.get()
                if ev is not None:
                    ev.synchronize()
                ms = (time.perf_counter() - t_start) * 1000
                per = len(KEEP) * FB
                if RING is not None:  # 7 Dec: frames into the parent's shared-memory ring, one header line per chunk
                    src = b.numpy().reshape(-1)
                    hd = []
                    for i in range(nch):
                        sl = self.slot % RING_N
                        self.slot += 1
                        np.copyto(RING[sl * per:(sl + 1) * per], src[i * per:(i + 1) * per])
                        hd.append(f"CH {len(KEEP)} {ms:.1f} {sl}\n")
                    out.write("".join(hd).encode())
                    out.flush()
                    del src
                else:
                    mv = memoryview(b.numpy()).cast("B")
                    for i in range(nch):
                        out.write(f"CH {len(KEEP)} {ms:.1f}\n".encode())
                        out.write(mv[i * per:(i + 1) * per])
                    out.flush()
                    del mv
                self.free.put(b)
                cb(ms)
                self.q.task_done()
        except Exception as e:  # noqa: BLE001
            self.err = e
            print("MT_WRITER " + repr(e)[:300], file=sys.stderr, flush=True)
            os._exit(3)


def compare_video(eng, log):
    """Side-by-side check for the owner: the same 30 s (10 s each of fusha, Egyptian, English) through the live step
    with eager (left) and TensorRT (right); mp4s in /tmp/mtcmp (the card's mtcmp method returns them) + pixel numbers."""
    import subprocess
    t = time.time()
    od = "/tmp/mtcmp"
    os.makedirs(od, exist_ok=True)
    auds = []
    for lang in ("fusha", "egyptian", "english"):
        r = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", f"/opt/mtlib/mtcmp/{lang}.flac", "-t", "10", "-ac", "1",
                            "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True)
        a = np.frombuffer(r.stdout, np.float32)
        auds.append(np.concatenate([a, np.zeros(160000 - len(a), np.float32)]) if len(a) < 160000 else a[:160000])
    audio = np.concatenate(auds)
    nch = len(audio) // AV_CHUNK
    ci = 0  # the first gesture clip
    res = {}
    for name, use in (("eager", False), ("trt", True)):
        eng.use_trt = use
        eng.state.clear()
        L_ = Lesson()
        frames = []
        for k in range(nch):
            x = audio[k * AV_CHUNK:k * AV_CHUNK + AV_WIN]
            x = np.concatenate([x, np.zeros(AV_WIN - len(x), np.float32)]) if len(x) < AV_WIN else x
            req = {"reset": k == 0, "expr": "", "fr": [[ci, (k * 5 + q) % eng.lens[ci], 1.0] for q in range(5)]}
            data, _n = eng.step([L_.job(77, req, x)])
            frames.append(data)
        res[name] = b"".join(frames)
        open(f"{od}/{name}.yuv", "wb").write(res[name])
    eng.use_trt = True
    eng.state.clear()
    a = np.frombuffer(res["eager"], np.uint8).reshape(-1, FB)
    b = np.frombuffer(res["trt"], np.uint8).reshape(-1, FB)
    d = np.abs(a.astype(np.int16) - b.astype(np.int16))
    yd = d[:, :W * H].reshape(-1, H, W)
    rx, ry = (int(v) for v in eng.reg[0])
    reg = yd[:, ry:ry + eng.RS, rx:rx + eng.RS].astype(np.float64)
    mse_f = float((d.astype(np.float64) ** 2).mean())
    mse_r = float((reg ** 2).mean())
    log["cmp"] = {"frames": int(len(a)), "max_diff": int(d.max()), "psnr_frame": round(10 * math.log10(255 ** 2 / mse_f), 2) if mse_f else 99,
                  "psnr_face_region_y": round(10 * math.log10(255 ** 2 / mse_r), 2) if mse_r else 99,
                  "pixels_over_8": round(float((d > 8).mean()) * 100, 4)}
    wav = f"{od}/audio.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ar", "16000", "-ac", "1", "-i", "-", wav],
                   input=audio.tobytes(), check=True)
    for name in ("eager", "trt"):
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", "20",
                        "-i", f"{od}/{name}.yuv", "-i", wav, "-c:v", "libx264", "-crf", "18", "-preset", "veryfast",
                        "-c:a", "aac", "-shortest", f"{od}/{name}.mp4"], check=True)
        os.remove(f"{od}/{name}.yuv")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f"{od}/eager.mp4", "-i", f"{od}/trt.mp4", "-filter_complex",
                    "[0:v]drawtext=text='eager':x=20:y=20:fontsize=36:fontcolor=white[l];"
                    "[1:v]drawtext=text='TensorRT':x=20:y=20:fontsize=36:fontcolor=white[r];[l][r]hstack",
                    "-map", "0:a", "-c:v", "libx264", "-crf", "20", "-preset", "veryfast", "-c:a", "copy", f"{od}/side.mp4"], check=False)
    if not os.path.exists(f"{od}/side.mp4"):  # no font for the labels: left = eager, right = TensorRT
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f"{od}/eager.mp4", "-i", f"{od}/trt.mp4", "-filter_complex",
                        "[0:v][1:v]hstack", "-map", "0:a", "-c:v", "libx264", "-crf", "20", "-preset", "veryfast", "-c:a", "copy",
                        f"{od}/side.mp4"], check=False)
    log["cmp_s"] = round(time.time() - t, 1)


class StubEngine:
    """MT_STUB=1 (the parent's CPU check, no GPU): the real protocol, ring and writer, with the card's measured GPU time
    per step (TensorRT, 7 Dec boot profile: about 12 ms + 6.4 ms per talking lesson) instead of the model."""

    class Ev:
        def __init__(self, t):
            self.t = t

        def synchronize(self):
            d = self.t - time.time()
            if d > 0:
                time.sleep(d)

    def __init__(self, log):
        import torch
        self.torch, self.dev, self.state, self.trt = torch, "cpu", {}, None
        self.lens = [76] * len(NAMES)
        self.busy = 0.0
        log["stub"] = True

    def launch(self, jobs, dst):
        nl = sum(1 for j in jobs if max(j["alpha"]) > 0)
        t = max(time.time(), self.busy) + (12 + 6.4 * nl) / 1000
        self.busy = t
        return len(jobs) * len(KEEP), nl * len(KEEP), StubEngine.Ev(t)


def main():
    log = {}
    t0 = time.time()
    if os.environ.get("MT_STUB") == "1":
        eng = StubEngine(log)
        out.write(("READY " + json.dumps({"clips": eng.lens, "renderer": "musetalk"}) + "\n").encode())
        out.flush()
        return serve(eng)
    eng = Engine(log)
    warm(eng, log)
    eng.capture(log)
    eng.build_trt(log)
    if hasattr(eng, "_fake"):
        n13 = min(13, NMAX)
        jobs13 = [eng._fake(i, 30, [1.0] * len(KEEP)) for i in range(n13)]
        if eng.trt is not None:
            eng.use_trt = False
            eng.profile(jobs13, log, key="stage_ms_13_eager")
            eng.use_trt = True
            eng.profile(jobs13, log, key="stage_ms_13_trt")
            eng.profile([eng._fake(i, 30, [1.0] * len(KEEP)) for i in range(NMAX)], log, key=f"stage_ms_{NMAX}_trt")
        else:
            eng.profile(jobs13, log)
    if eng.trt is not None and os.environ.get("AV_MT_CMP", "0") == "1":
        try:
            compare_video(eng, log)
        except Exception as e:  # noqa: BLE001
            print("MT_CMP failed: " + repr(e)[:300], file=sys.stderr, flush=True)
    log["boot_s"] = round(time.time() - t0, 1)
    for k_ in [k for k in log if k.startswith(("stage_ms", "trt", "cmp", "stab"))]:  # one short line each (the app log cuts long lines)
        print(f"MT_RES {k_} " + json.dumps(log[k_]), file=sys.stderr, flush=True)
    print("MT_BOOT " + json.dumps(log), file=sys.stderr, flush=True)
    try:  # 1 MB pipes: 72 MB a tick at 13 lessons in 64 KB pieces costs a core (7 Dec profile)
        import fcntl
        for fd in (out.fileno(), 0):
            fcntl.fcntl(fd, 1031, 1 << 20)  # F_SETPIPE_SZ
    except Exception as e:  # noqa: BLE001
        print("MT_PIPE " + repr(e)[:200], file=sys.stderr, flush=True)
    out.write(("READY " + json.dumps({"clips": eng.lens, "renderer": "musetalk"}) + "\n").encode())
    out.flush()
    serve(eng)


def serve(eng):
    wr = Writer(eng)
    RB, JB = bytearray(), AV_WIN * 4
    LS, seen = {}, {}
    import collections
    HM, WM, AR = [], collections.deque(maxlen=200), collections.deque(maxlen=2000)
    ST = {"steps": 0, "chunks": 0, "max_batch": 0, "live_frames": 0, "slow": 0, "stale": 0, "merged": 0}

    def parse():
        got = []
        while True:
            i = RB.find(b"\n")
            if i < 0 or len(RB) < i + 1 + JB:
                return got
            got.append((json.loads(bytes(RB[:i])), np.frombuffer(RB, np.float32, AV_WIN, i + 1).copy()))
            del RB[:i + 1 + JB]

    def more(timeout):  # False at the end of input
        if select.select([0], [], [], timeout)[0]:
            b = os.read(0, 1 << 22)
            if not b:
                return False
            RB.extend(b)
        return True

    alive = True
    pend = []  # (tick time, req, audio): chunks waiting for their tick's step

    def take():
        for req, x in parse():
            tk = req.get("tk")  # the card-clock time the lesson sent this chunk for (s); older parents: arrival
            tk = round(float(tk), 2) if tk is not None else round(time.time() * 5) / 5
            AR.append((time.time() - tk) * 1000)
            pend.append((tk, req, x))

    while alive:
        take()
        while not pend:
            if not more(None):
                wr.q.join()  # the last replies out before the end
                return
            take()
        tf = time.perf_counter()
        n = min(p_[0] for p_ in pend)  # the oldest tick waiting: its step, with every chunk of that tick or older
        now = time.time()
        act = {s for s, (ts, _ph) in seen.items() if now - ts < 1.0}
        while alive:  # wait for the tick's other lessons until tick + TICK_WAIT (wall clock); never a step for a
            if act <= {int(r.get("sid", 0)) for t_, r, _x in pend if t_ <= n + 1e-3}:  # few early chunks of it
                break
            left = n + TICK_WAIT - time.time()
            if left <= 0:
                break
            alive = more(left)
            take()
        if alive:
            more(0)
            take()
        jobs = [(r, x) for t_, r, x in pend if t_ <= n + 1e-3]
        pend[:] = [p_ for p_ in pend if p_[0] > n + 1e-3]
        t1 = time.perf_counter()
        c1 = os.times()
        # ONE batched step for every chunk waiting, in arrival order (a lesson's chunks stay in order: its state).
        # A lesson that is behind catches up inside this step; its chunks older than the newest KEEPQ are stale
        # (they will be shown late anyway): their mouth is skipped (no whisper / UNet work), brows and clip kept.
        cnt = {}
        for req, _x in jobs:
            sid = int(req.get("sid", 0))
            cnt[sid] = cnt.get(sid, 0) + 1
        ej, seenk = [], {}
        for req, x in jobs:
            sid = int(req.get("sid", 0))
            seen[sid] = (now, int(req.get("ph", 0)))
            j = LS.setdefault(sid, Lesson()).job(sid, req, x)
            seenk[sid] = seenk.get(sid, 0) + 1
            if cnt[sid] - seenk[sid] >= KEEPQ:
                j["alpha"] = [0.0] * len(KEEP)
                j.pop("ctx", None)
                ST["stale"] += 1
            ej.append(j)
        nf = len(ej) * len(KEEP)
        b = wr.buf(nf)
        nf, nlive, ev = eng.launch(ej, b)
        ST["steps"] += 1
        ST["chunks"] += len(ej)
        ST["live_frames"] += nlive
        ST["max_batch"] = max(ST["max_batch"], len(ej))
        ST["merged"] += sum(1 for v in cnt.values() if v > 1)
        host_ms = (time.perf_counter() - t1) * 1000
        c2 = os.times()
        info = {"cpu_ms": round((c2.user - c1.user + c2.system - c1.system) * 1000), "host_ms": round(host_ms),
                "gather_ms": round((t1 - tf) * 1000), "tick_lag_ms": round((time.time() - n) * 1000), "jobs": len(jobs), "lessons": len(cnt), "behind": max(cnt.values()),
                "act": len(act)}

        HM.append(host_ms)

        def done(ms, info=info):
            WM.append(ms)
            if ms > 180:
                ST["slow"] += 1
                if ST["slow"] <= 60:  # time to frames ready vs the GPU thread's own launch time
                    print("MT_SLOW " + json.dumps({"ms": round(ms), **info, "load1": round(os.getloadavg()[0], 1)}),
                          file=sys.stderr, flush=True)
        wr.put(b, nf, len(ej), t1, ev, done)
        if ST["steps"] % 200 == 0:  # the GPU thread's own launch time and time to frames, last 200 steps
            q = lambda v, f: round(sorted(v)[min(len(v) - 1, int(len(v) * f))], 1) if v else None  # noqa: E731
            print("MT_STATS " + json.dumps({**ST, "host_ms_p50": q(HM, 0.5), "host_ms_p95": q(HM, 0.95),
                                            "ms_p50": q(list(WM), 0.5), "ms_p95": q(list(WM), 0.95),
                                            "arrive_after_tick_ms_p50": q(list(AR), 0.5), "arrive_p95": q(list(AR), 0.95),
                                            "arrive_max": q(list(AR), 1.0)}), file=sys.stderr, flush=True)
            HM.clear()


if __name__ == "__main__":
    main()
