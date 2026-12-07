"""MuseTalk 1.5 live renderer: the model child of the live half-body card (modal_live.py, AV_RENDERER=musetalk).
7 Dec owner GO (PLAN_MUSETALK_LIVE, from the light-renderer test claude/lms-avatar-light-musetalk: 13 lessons per L40S
at 20 fps, 0 underruns, fast TAESD decoder).

The teacher is today's: the 8 gesture clips of the live body path, played by the card's own clip schedule (the parent
sends the 5 clip frames of each 200 ms chunk). MuseTalk redraws only the lower face from the lesson's audio; the brows
get a light warp driven by the speech level and the sentence's expression. Clip frames where nobody speaks stay as
they are (no GPU work).

Same protocol as modal_live.AV_BODY_RUNNER: stdin, per chunk: one JSON line {expr, reset, fr, sid} + AV_WIN float32
samples (16 kHz, 200 ms + 205 ms look-ahead); stdout: "READY {"clips": [...]}" once, then, per chunk in the order
asked, "CH n ms\n" + n I420 frames (1280x720, no logo: the parent burns it in). Every chunk waiting when the card is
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
W, H = 1280, 720
FB = W * H * 3 // 2
KEEP = [0, 1, 2, 4]  # 20 fps: 4 of the 5 clip frames of a chunk (the card runs at AV_FPS_OUT 20)
AV_CHUNK, AV_WIN = 3200, 6480
CTX = 4 * 16000  # whisper context per chunk: the last 4 s up to the end of the look-ahead
BUCKET = 8  # UNet / decoder batches padded to multiples of 8 frames (each shape tuned once at start)
BROW_K = float(cfg.get("brow_k", 0.007))  # brow lift in px per unit per px of eye distance
MOODS = {"calm": (1.0, 3.0), "warm": (2.0, 4.0), "happy": (3.5, 5.0), "curious": (6.5, 5.0), "excited": (4.5, 8.0)}
EXPR_MOOD = {"enc": "warm", "praise": "happy", "curious": "curious", "focus": "calm", "empathy": "warm"}
VAD_DB = -42.0  # a 20 ms frame louder than this is speech (the brows' own threshold)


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
        self.reg = reg
        log["clips_s"] = round(time.time() - t, 1)
        t = time.time()
        dev = "cuda"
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
        self.MASK = (torch.from_numpy(z["mask"]).to(dev).float() / 255 * torch.from_numpy(z["alpha"]).to(dev)[:, None, None])[:, None]
        brow, iod = torch.from_numpy(z["brow"]).to(dev), torch.from_numpy(z["iod"]).to(dev)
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
        self.BASE = torch.stack([(u * 2 / RS - 1)[None, :].expand(RS, RS), (u * 2 / RS - 1)[:, None].expand(RS, RS)], -1)
        self.state = {}
        self.timesteps = torch.tensor([0], device=dev)
        self.pinned = torch.empty((NMAX * 4 + 8, FB), dtype=torch.uint8).pin_memory()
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

    def faces(self, lat, prompts):
        """lat (F, 8, 32, 32), prompts (F, 50, 384) -> (F, 3, 256, 256) RGB [0, 1], fast TAESD decoder."""
        torch = self.torch
        n = lat.shape[0]
        nb = int(math.ceil(n / BUCKET) * BUCKET)
        lat = self._pad(lat, nb).contiguous(memory_format=torch.channels_last)
        pe = self.mt.pe(self._pad(prompts, nb).to(self.mt.dtype))
        pred = self.mt.unet.model(lat, self.timesteps, encoder_hidden_states=pe).sample
        img = self.mt.tiny.decode(pred.to(self.mt.dtype)).sample
        return (img[:n].float() / 2 + 0.5).clamp(0, 1)

    def step(self, jobs):
        """One chunk for each job (distinct lessons). Returns the bytes of all frames (4 per job, in job order)."""
        torch, F = self.torch, self.F
        lib, al, bw, xf, owner = [], [], [], [], []
        for si, j in enumerate(jobs):
            for q in range(len(KEEP)):
                ci, fi, x_ = j["fr"][q]
                lib.append(int(self.off[int(ci)] + min(int(fi), self.lens[int(ci)] - 1)))
                al.append(j["alpha"][q])
                bw.append(j["brow"][q])
                xf.append(float(x_))
                owner.append(si)
        nf = len(lib)
        live = [k for k in range(nf) if al[k] > 0]
        regk = [k for k in range(nf) if al[k] > 0 or abs(bw[k]) > 0.05]
        with torch.no_grad():
            libt = torch.tensor(lib, device="cuda")
            outf = self.LIB.index_select(0, libt)
            if live:
                ls = sorted({owner[k] for k in live})
                pos = {s: i for i, s in enumerate(ls)}
                segs = [jobs[s]["ctx"] for s in ls]
                nb = int(math.ceil(len(segs) / 2) * 2)
                feat = self.mt.encode(self.mt.log_mel(segs + [segs[-1]] * (nb - len(segs))))  # (nb, 1500, 5, 384)
                rows, idx = [], []
                for k in live:
                    j = jobs[owner[k]]
                    fa = j["kk"] * 5 + KEEP[k % len(KEEP)]
                    a = int(math.floor(fa * 2 - j["ctx_beg"] / 16000 * 50)) - 4
                    rows.append(pos[owner[k]])
                    idx.append(np.arange(a, a + 10))
                idx = np.stack(idx)
                valid = torch.from_numpy((idx >= 0).astype(np.float32)).to("cuda", feat.dtype)
                it = torch.from_numpy(np.clip(idx, 0, feat.shape[1] - 1)).cuda()
                rt = torch.tensor(rows, device="cuda")[:, None].expand_as(it)
                prompts = (feat[rt, it] * valid[:, :, None, None]).reshape(len(live), 50, 384)
                lt = libt[live]
                face = self.faces(self.LAT.index_select(0, lt), prompts)
            if regk:
                rt_ = libt[regk]
                R = self.REG.index_select(0, rt_).float().div(255)
                if live:
                    li = torch.tensor([regk.index(k) for k in live], device="cuda")
                    f128 = F.interpolate(face, size=(128, 128), mode="area")
                    fr_ = F.grid_sample(f128, self.GRID.index_select(0, lt), mode="bilinear", padding_mode="border",
                                        align_corners=False)
                    m = self.MASK.index_select(0, lt) * torch.tensor([al[k] for k in live], device="cuda")[:, None, None, None]
                    R[li] = R[li] * (1 - m) + fr_ * m
                bv = torch.tensor([bw[k] for k in regk], device="cuda", dtype=torch.float32)
                if bool((bv.abs() > 0.05).any()):
                    g = self.BASE[None].repeat(len(regk), 1, 1, 1)
                    g[..., 1] = g[..., 1] + self.BD.index_select(0, rt_) * bv[:, None, None]
                    R = F.grid_sample(R, g, mode="bilinear", padding_mode="border", align_corners=False)
                Q = self.i420(R)
                RS, R2 = self.RS, self.RS // 2
                for qi, k in enumerate(regk):
                    rx, ry = (int(v) for v in self.reg[lib[k]])
                    o = outf[k]
                    o[:W * H].view(H, W)[ry:ry + RS, rx:rx + RS] = Q[qi, :RS * RS].view(RS, RS)
                    o[W * H:W * H * 5 // 4].view(H // 2, W // 2)[ry // 2:ry // 2 + R2, rx // 2:rx // 2 + R2] = \
                        Q[qi, RS * RS:RS * RS + R2 * R2].view(R2, R2)
                    o[W * H * 5 // 4:].view(H // 2, W // 2)[ry // 2:ry // 2 + R2, rx // 2:rx // 2 + R2] = \
                        Q[qi, RS * RS + R2 * R2:].view(R2, R2)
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
            self.pinned[:nf].copy_(outf)
        return self.pinned[:nf].numpy().tobytes(), len(live)


class Lesson:
    """One lesson's running state: audio history (whisper context), mouth weight from speech, brows."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.hist = np.zeros(0, np.float32)
        self.kk = 0
        self.B = {"lvl": -30.0, "b": 0.0, "quiet": 99}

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
            tgt = (base + gain * e_) if B["quiet"] < 12 else 0.0
            B["b"] += (tgt - B["b"]) * (0.45 if tgt > B["b"] else 0.12)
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
    eng.torch.cuda.synchronize()
    log["warm_s"] = round(time.time() - t, 1)


def main():
    log = {}
    t0 = time.time()
    eng = Engine(log)
    warm(eng, log)
    log["boot_s"] = round(time.time() - t0, 1)
    print("MT_BOOT " + json.dumps(log), file=sys.stderr, flush=True)
    out.write(("READY " + json.dumps({"clips": eng.lens, "renderer": "musetalk"}) + "\n").encode())
    out.flush()
    RB, JB = bytearray(), AV_WIN * 4
    LS, seen = {}, {}
    ST = {"steps": 0, "chunks": 0, "max_batch": 0, "live_frames": 0, "slow": 0}

    def parse():
        got = []
        while True:
            i = RB.find(b"\n")
            if i < 0 or len(RB) < i + 1 + JB:
                return got
            got.append((json.loads(bytes(RB[:i])), np.frombuffer(bytes(RB[i + 1:i + 1 + JB]), np.float32).copy()))
            del RB[:i + 1 + JB]

    def more(timeout):  # False at the end of input
        if select.select([0], [], [], timeout)[0]:
            b = os.read(0, 1 << 22)
            if not b:
                return False
            RB.extend(b)
        return True

    alive = True
    while alive:
        jobs = parse()
        while not jobs:
            if not more(None):
                return
            jobs = parse()
        tf = time.perf_counter()
        now = time.time()
        act = {s for s, ts in seen.items() if now - ts < 1.0}
        while alive:  # the other lessons' chunks of this tick, if they come within GATHER
            if act <= {int(j.get("sid", 0)) for j, _x in jobs}:
                break
            left = GATHER - (time.perf_counter() - tf)
            if left <= 0:
                break
            alive = more(left)
            jobs += parse()
        t1 = time.perf_counter()
        c1 = os.times()
        rounds = []  # the same lesson twice: its earlier chunk first (its state)
        cnt = {}
        for i, (req, x) in enumerate(jobs):
            sid = int(req.get("sid", 0))
            seen[sid] = now
            r = cnt.get(sid, 0)
            cnt[sid] = r + 1
            while len(rounds) <= r:
                rounds.append([])
            rounds[r].append((i, sid, req, x))
        res = [None] * len(jobs)
        for rd in rounds:
            ej = [LS.setdefault(sid, Lesson()).job(sid, req, x) for _i, sid, req, x in rd]
            data, nlive = eng.step(ej)
            ST["steps"] += 1
            ST["chunks"] += len(rd)
            ST["live_frames"] += nlive
            ST["max_batch"] = max(ST["max_batch"], len(rd))
            for qi, (i, _sid, _req, _x) in enumerate(rd):
                res[i] = data[qi * 4 * FB:(qi + 1) * 4 * FB]
        ms = (time.perf_counter() - t1) * 1000
        if ms > 180:
            ST["slow"] += 1
            if ST["slow"] <= 60:  # wall vs this process's own CPU: busy here, or waiting (GPU / starved of cores)
                c2 = os.times()
                print("MT_SLOW " + json.dumps({"ms": round(ms), "cpu_ms": round((c2.user - c1.user + c2.system - c1.system) * 1000),
                                               "gather_ms": round((t1 - tf) * 1000), "jobs": len(jobs), "rounds": len(rounds),
                                               "lessons": len(act), "load1": round(os.getloadavg()[0], 1)}),
                      file=sys.stderr, flush=True)
        for b in res:
            out.write(f"CH 4 {ms:.1f}\n".encode())
            out.write(b)
        out.flush()
        if ST["steps"] % 1000 == 0:
            print("MT_STATS " + json.dumps(ST), file=sys.stderr, flush=True)


if __name__ == "__main__":
    main()
