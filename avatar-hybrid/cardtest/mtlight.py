"""Lighter live teacher renderer, model 1: MuseTalk 1.5 (claude/lms-avatar-light-musetalk, 7 Dec owner plan
PLAN_LIGHT_AVATAR). Test app avatar-light-musetalk only: nothing in production or on lms-test uses it.

The teacher is today's: the 8 gesture clips of the live body path (/work/livebody/default on avatar-hybrid-work, read
only), played by today's clip schedule (BodySched, 1280x720, 20 fps, 4 of every 5 clip frames). MuseTalk 1.5 redraws
only the lower face (mouth, jaw) of each clip frame from our real voice audio; the eyebrows get a light warp of the
upper face driven by the speech and the sentence's mood tag (the same envelope as today's avscale_child._brows).
All students' frames of one 200 ms tick go through ONE GPU step (whisper-tiny, UNet, VAE decode, paste, brows, I420).

Functions: prep (CPU only: weights to our volume, face track, blend masks, brow geometry -> /work/mat/lib.npz),
MT.info (boot probe + micro bench), MT.video (30 s of fusha / Egyptian / English on today's video's script),
MT.level (n students at once, avscale's pass bar and metrics). Every number is measured; no secret is read or printed.
"""
import json
import math
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
APP = os.environ.get("MTL_APP", "avatar-light-musetalk")
GPU = "L40S"
RATE = 1.99 + 8 * 0.0472 + 32 * 0.0080  # $/h all-in, the same formula as avscale (L40S + 8 cores + 32 GiB)
EGP = 53.5
app = modal.App(APP)
vol = modal.Volume.from_name("avatar-light-musetalk", create_if_missing=True)  # our weights + materials
hw = modal.Volume.from_name("avatar-hybrid-work").read_only()  # today's teacher clips (read only)
MUSETALK_REV = "c7513c27150a86d8c11222a5058940269fd06196"  # the pinned commit avatar-hybrid used
TAESD_REV = "614f76814bbe30edbe2e627ace1c2234c81a2c0e"
img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
                 "hf_transfer==0.1.9", "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0",
                 "soundfile==0.12.1", "einops==0.8.1", "omegaconf==2.3.0", "mediapipe==0.10.15", "scipy==1.13.1",
                 "Pillow==10.4.0")
    .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && "
                  f"git checkout -q {MUSETALK_REV}")
    .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
          "TOKENIZERS_PARALLELISM": "false"})
    .add_local_file(str(HERE.parent / "hyb" / "lips.py"), "/root/hyb/lips.py")
    .add_local_file(str(HERE.parent / "inputs" / "brand" / "enara-logo.png"), "/root/logo.png")
    .add_local_dir(str(HERE / "avscale_audio"), "/root/avscale_audio")
)
OFFLINE = modal.Secret.from_dict({"HF_HUB_OFFLINE": "1"})  # plain setting (no secret): the GPU boot never downloads

MODELS = "/work/musetalk/models"
BODY = "/hw/livebody/default"
GESTURES = ["listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"]
LENS = [76, 76, 76, 76, 101, 76, 101, 76]  # today's clip lengths (avscale boot log "clips")
W, H = 1280, 720
FB = W * H * 3 // 2
KEEP = [0, 1, 2, 4]  # 20 fps: 4 of the 5 clip frames of a 200 ms chunk (modal_live KEEP)
AV_CHUNK, AV_WIN = 3200, 6480  # modal_live: 200 ms per chunk, the model reads 405 ms (look-ahead)
CTX = 4 * 16000  # whisper context per tick (the last 4 s up to the end of the look-ahead)
LANGS = ["fusha", "egyptian", "english"]
MOODS = {"calm": (1.0, 3.0), "warm": (2.0, 4.0), "happy": (3.5, 5.0), "curious": (6.5, 5.0), "excited": (4.5, 8.0)}
BROW_K = float(os.environ.get("MTL_BROW_K", "0.007"))  # brow lift in px per unit per px of eye distance
BUCKET = 8  # UNet / VAE batches padded to multiples of 8 frames (one tuned shape each, warmed at boot)


# ------------------------------------------------------------------------------------------- lesson timeline
class BodySched:  # modal_live.BodySched, unchanged
    XF = (0.25, 0.5, 0.75, 1.0)

    def __init__(self, lens):
        self.lens, self.c, self.i, self.d, self.xf = lens, 0, 0, 1, []

    def start(self, gesture):
        ci = GESTURES.index(gesture) if gesture in GESTURES else 1
        at_pose = (self.c == 0 and self.i == 0) or (self.c != 0 and self.i >= self.lens[self.c] - 1)
        self.c, self.i, self.d = ci, 0, 1
        self.xf = [] if at_pose else list(self.XF)

    def next5(self):
        fr = []
        for _ in range(5):
            xf = self.xf.pop(0) if self.xf else 1.0
            fr.append([self.c, self.i, xf])
            if self.c == 0:
                if not 0 <= self.i + self.d < self.lens[0]:
                    self.d = -self.d
                self.i += self.d
            else:
                self.i += 1
                if self.i >= self.lens[self.c]:
                    self.c, self.i, self.d = 0, 0, 1
        return fr


def _pool():  # the real ENARA tutor voice with mood / gesture tags (avscale's audio, same cuts)
    import subprocess

    import numpy as np
    meta = json.loads(Path("/root/avscale_audio/sentences.json").read_text())
    pool = {}
    for lg in LANGS:
        a = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-i", f"/root/avscale_audio/{lg}.flac", "-ac",
                                          "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout,
                          np.float32)
        pool[lg] = [{"a16": a[int(r["a"] * 16000):int(r["b"] * 16000)].copy(), "mood": r["mood"], "gesture": r["gesture"],
                     "text": r["text"]} for r in meta[lg]]
    return pool


class Lesson:
    """avscale.Lesson (same timeline, same seeds), plus what MuseTalk needs per tick: the whisper context, the mouth
    weight per frame (fades in 0.2 s before speech, out 0.2-0.6 s after) and the eyebrow lift per frame."""

    def __init__(self, idx, secs, pool, lens, seed=0, script=None):
        import random

        import numpy as np
        self.idx, self.np = idx, np
        self.sched = BodySched(lens)
        self.segs, t, turn = [], 0.6 + 0.37 * (idx % 7), 0
        rng = random.Random(1000 + idx + seed)
        if script is not None:
            self.segs = script
        else:
            while t < secs - 3.0:
                lg = LANGS[(idx + turn) % 3]
                ps = pool[lg]
                j = (idx * 3 + turn * 2) % len(ps)
                for q in range(rng.choice((2, 2, 3))):
                    s = ps[(j + q) % len(ps)]
                    self.segs.append({"start": int(t * 16000), "a16": s["a16"], "mood": s["mood"],
                                      "gesture": s["gesture"], "lang": lg})
                    t += len(s["a16"]) / 16000 + 0.12
                t += rng.uniform(5.5, 9.5)
                turn += 1
        self.spans = [(s["start"] / 16000, (s["start"] + len(s["a16"])) / 16000) for s in self.segs]
        self.teach_s = sum(len(s["a16"]) for s in self.segs if s["start"] < secs * 16000) / 16000
        self.mood, self.late, self.late_max, self.ft, self.late_at = "calm", 0, 0, [], []
        self.B = {"lvl": -30.0, "b": 0.0, "quiet": 99}

    def mix(self, a, b):
        o = self.np.zeros(b - a, self.np.float32)
        for s in self.segs:
            lo, hi = max(a, s["start"]), min(b, s["start"] + len(s["a16"]))
            if hi > lo:
                o[lo - a:hi - a] = s["a16"][lo - s["start"]:hi - s["start"]]
        return o

    def alpha(self, t):
        a = 0.0
        for s0, s1 in self.spans:
            if s0 - 0.2 <= t < s0:
                a = max(a, (t - (s0 - 0.2)) / 0.2)
            elif s0 <= t <= s1 + 0.2:
                return 1.0
            elif s1 + 0.2 < t <= s1 + 0.6:
                a = max(a, 1.0 - (t - s1 - 0.2) / 0.4)
        return float(max(0.0, min(1.0, a)))

    def brows(self, x, mood):  # avscale_child._brows, unchanged
        np = self.np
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

    def job(self, kk):
        a = kk * AV_CHUNK
        for s in self.segs:
            if a <= s["start"] < a + AV_CHUNK:
                self.sched.start(s["gesture"] if s["gesture"] in GESTURES else "explain")
                break
        cur = next((s for s in self.segs if s["start"] <= a + AV_CHUNK // 2 < s["start"] + len(s["a16"])), None)
        if cur is not None:
            self.mood = cur["mood"]
        if kk == 0:
            self.B.update(lvl=-30.0, b=0.0, quiet=99)
        fr = self.sched.next5()
        x = self.mix(a, a + AV_WIN)
        al = [self.alpha((kk * 5 + q) / 25) for q in KEEP]
        j = {"sid": self.idx, "kk": kk, "reset": kk == 0, "fr": [fr[q] for q in KEEP], "alpha": al,
             "brow": self.brows(x, self.mood), "ctx_beg": a + AV_WIN - CTX}
        if max(al) > 0:
            j["ctx"] = self.mix(a + AV_WIN - CTX, a + AV_WIN)
        return j


def _q(v):
    v = sorted(x for x in v if x is not None)
    if not v:
        return None
    return {"p50": round(v[len(v) // 2], 1), "p95": round(v[min(len(v) - 1, int(len(v) * 0.95))], 1),
            "max": round(v[-1], 1), "n": len(v)}


def _read_clip(path, n):
    import subprocess

    import numpy as np
    r = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                       capture_output=True, check=True)
    a = np.frombuffer(r.stdout, np.uint8).reshape(-1, H, W, 3)
    if len(a) < n:
        raise RuntimeError(f"{path}: {len(a)} frames < {n}")
    return a[:n]


def _musetalk_cwd():
    os.chdir("/opt/MuseTalk")
    if not os.path.exists("models"):
        os.symlink(MODELS, "models")
    if "/opt/MuseTalk" not in sys.path:
        sys.path.insert(0, "/opt/MuseTalk")
    if "/root/hyb" not in sys.path:
        sys.path.insert(0, "/root/hyb")


# ------------------------------------------------------------------------------------------- our live voice
# 7 Dec (3-minute lesson video): the sentences are spoken by the deployed live voice service exactly as the LMS backend
# calls it (backend/src/services/ourVoice.ts on lms-test-live): POST {ENARA_VOICE_URL}/tts/stream with the Bearer token
# (Modal secret enara-voice-auth, the token the service itself checks; read here, never printed), voice m, lang ar,
# pcm_16000, max_seconds = expectedMaxSeconds(text). Nothing on lms-test changes: the service is only called.
VOICE_URL = "https://enaraai--enara-voice-tts.us-east.modal.run"  # deploy/lms-test.flags.json ENARA_VOICE_URL
VOICE_MOOD = {"warm": "gentle", "calm": "calm", "happy": "happy", "curious": "curious", "excited": "excited"}
vimg = modal.Image.debian_slim(python_version="3.11")


def _max_seconds(text):  # ourVoice.expectedMaxSeconds
    import re
    letters = len(re.sub(r"\s+", " ", re.sub("[ً-ْٰـ]", "", text)).strip())
    return min(60, max(3, math.ceil(2 + letters * 0.14)))


@app.function(image=vimg, cpu=1.0, memory=1024, timeout=900, max_containers=1,
              secrets=[modal.Secret.from_name("enara-voice-auth")])
def voice(lines: list) -> dict:
    import concurrent.futures
    import urllib.request
    tok = os.environ.get("ENARA_VOICE_TOKEN", "")
    if len(tok) < 32:
        return {"error": "voice token missing"}
    hdr = {"Authorization": "Bearer " + tok, "Content-Type": "application/json"}
    out, t0 = {}, time.time()
    try:  # warmOurVoice: wake a container first
        rq = urllib.request.Request(VOICE_URL + "/warm", data=b"", headers=hdr, method="POST")
        with urllib.request.urlopen(rq, timeout=300) as r:
            w = json.loads(r.read())
        out["warm"] = {k: w.get(k) for k in ("load_s", "gpu", "model", "engine", "snapshot")}
    except Exception as e:  # noqa: BLE001
        out["warm_error"] = type(e).__name__ + " " + str(e)[:200]
    out["warm_s"] = round(time.time() - t0, 1)

    def one(i):
        ln, err = lines[i], ""
        body = {"text": ln["text"], "voice": "m", "lang": "ar", "mood": VOICE_MOOD.get(ln["mood"], ""),
                "format": "pcm_16000", "max_seconds": _max_seconds(ln["text"])}
        for _ in range(3):
            t = time.time()
            try:
                rq = urllib.request.Request(VOICE_URL + "/tts/stream", data=json.dumps(body).encode(), headers=hdr,
                                            method="POST")
                with urllib.request.urlopen(rq, timeout=240) as r:
                    model, eng, pcm = r.headers.get("X-Voice-Model"), r.headers.get("X-Voice-Engine"), r.read()
                cap = int(body["max_seconds"] * 32000)  # the backend cuts the stream at the same length
                return {"i": i, "pcm": pcm[:min(len(pcm), cap) // 2 * 2], "model": model, "engine": eng,
                        "gen_s": round(time.time() - t, 1), "audio_s": round(len(pcm) / 32000, 2), "cut": len(pcm) > cap,
                        "voice_mood": body["mood"], "max_seconds": body["max_seconds"]}
            except Exception as e:  # noqa: BLE001
                err = type(e).__name__ + " " + str(e)[:200]
                time.sleep(3)
        return {"i": i, "error": err}

    with concurrent.futures.ThreadPoolExecutor(4) as ex:
        out["lines"] = list(ex.map(one, range(len(lines))))
    out["wall_s"] = round(time.time() - t0, 1)
    print("MTL_VOICE " + json.dumps({k: v for k, v in out.items() if k != "lines"}), flush=True)
    return out


# ------------------------------------------------------------------------------------------- CPU prep
BROW_UP =[[70, 63, 105, 66, 107], [336, 296, 334, 293, 300]]
BROW_LO = [[46, 53, 52, 65, 55], [276, 283, 282, 295, 285]]
LID = [[159, 158, 160], [386, 385, 387]]


@app.function(image=img, cpu=8.0, memory=16384, volumes={"/work": vol, "/hw": hw}, timeout=1500, max_containers=1)
def prep() -> dict:
    """CPU only (no GPU): MuseTalk weights to our volume (pinned revisions), then per clip frame of today's teacher:
    MediaPipe face track, MuseTalk's mouth box, its blend mask (face parsing, 'jaw' mode), the paste region and the
    eyebrow geometry. Saved to /work/mat/lib.npz; returns a summary and a debug still."""
    import cv2
    import numpy as np
    t0 = time.time()
    out = {}
    _musetalk_cwd()
    import lips
    lips.MODELS = MODELS
    from huggingface_hub import snapshot_download
    try:
        lips.fetch_weights()
        snapshot_download("madebyollin/taesd", revision=TAESD_REV)
        vol.commit()
    except Exception as e:  # noqa: BLE001
        return {"error": "weights: " + repr(e)[:800]}
    out["weights_s"] = round(time.time() - t0, 1)
    out["weights"] = {p.name: round(p.stat().st_size / 1e6, 1) for p in Path(MODELS).rglob("*") if p.is_file()}
    print("MTL prep weights", out["weights_s"], flush=True)
    from musetalk.utils.blending import get_image_prepare_material
    from musetalk.utils.face_parsing import FaceParsing
    fp = FaceParsing(left_cheek_width=90, right_cheek_width=90)
    import torch
    torch.set_num_threads(8)
    rows = []  # per library frame
    for ci, (g, n) in enumerate(zip(GESTURES, LENS)):
        tc = time.time()
        fr = _read_clip(f"{BODY}/g_{g}.mp4", n)
        ft = lips.FaceTrack()
        lms = [ft.landmarks(f) for f in fr]
        ok = np.array([lm is not None for lm in lms])
        if not ok.any():
            return {"error": f"no face in clip {g}"}
        boxes = np.array([lips.musetalk_box(lm) if lm is not None else np.full(4, np.nan) for lm in lms])
        yaw = np.array([((lm[1, 0] - lm[234, 0]) / max(lm[454, 0] - lm[234, 0], 1e-3) - 0.5) * 2 if lm is not None
                        else np.nan for lm in lms])
        good = boxes[ok]
        med = np.median(good, 0)
        mw, mh = med[2] - med[0], med[3] - med[1]
        for i in range(n):
            if ok[i]:
                w_, h_ = boxes[i, 2] - boxes[i, 0], boxes[i, 3] - boxes[i, 1]
                if not (0.6 * mw < w_ < 1.6 * mw and 0.6 * mh < h_ < 1.6 * mh):
                    ok[i] = False
        geo = np.full((n, 13), np.nan)  # box 4, brow L (bx, by, wb, ey), brow R, iod... (box 0-3, L 4-7, R 8-11, iod 12)
        for i in range(n):
            if ok[i]:
                lm = lms[i]
                geo[i, :4] = boxes[i]
                for s in range(2):
                    pts = lm[BROW_UP[s] + BROW_LO[s]]
                    geo[i, 4 + 4 * s:8 + 4 * s] = [pts[:, 0].mean(), pts[:, 1].mean(),
                                                   pts[:, 0].max() - pts[:, 0].min(), lm[LID[s], 1].mean()]
                geo[i, 12] = np.linalg.norm(lm[[33, 133]].mean(0) - lm[[362, 263]].mean(0))
        for c in range(13):  # fill lost frames from neighbours, then smooth over 5 frames
            v = geo[:, c]
            m = ~np.isnan(v)
            geo[:, c] = np.interp(np.arange(n), np.nonzero(m)[0], v[m])
            pad = np.pad(geo[:, c], 2, mode="edge")
            geo[:, c] = np.convolve(pad, np.ones(5) / 5, mode="valid")
        al = lips.mouth_alpha(ok, yaw)
        for i in range(n):
            f = fr[i][..., ::-1].copy()  # BGR, as MuseTalk
            x1, y1, x2, y2 = [int(round(v)) for v in geo[i, :4]]
            x1, y1, x2, y2 = max(0, x1), max(0, y1), min(W, x2), min(H, y2)
            mask, cbox = get_image_prepare_material(f, [x1, y1, x2, y2], fp=fp, mode="jaw")
            rows.append({"ci": ci, "fi": i, "box": (x1, y1, x2, y2), "cbox": tuple(int(v) for v in cbox), "mask": mask,
                         "alpha": float(al[i]), "ok": bool(ok[i]), "yaw": float(np.nan_to_num(yaw[i])),
                         "brow": geo[i, 4:12].reshape(2, 4).copy(), "iod": float(geo[i, 12])})
        print("MTL prep clip", g, n, "ok", int(ok.sum()), round(time.time() - tc, 1), flush=True)
        if ci == 1:
            dbg_frame = fr[30].copy()
    side = max(max(r["cbox"][2] - r["cbox"][0], r["cbox"][3] - r["cbox"][1]) for r in rows)
    RS = int(math.ceil(side / 16) * 16)
    N = len(rows)
    reg = np.zeros((N, 2), np.int32)
    mreg = np.zeros((N, RS, RS), np.uint8)
    for k, r in enumerate(rows):
        xs, ys, xe, ye = r["cbox"]
        rx = int(min(max((xs + xe) / 2 - RS / 2, 0), W - RS)) // 2 * 2
        ry = int(min(max((ys + ye) / 2 - RS / 2, 0), H - RS)) // 2 * 2
        reg[k] = (rx, ry)
        mk = r["mask"]
        # the mask covers cbox (may stick out of the frame); paste its overlap with the region
        ax0, ay0 = max(xs, rx), max(ys, ry)
        ax1, ay1 = min(xe, rx + RS, xs + mk.shape[1]), min(ye, ry + RS, ys + mk.shape[0])
        if ax1 > ax0 and ay1 > ay0:
            mreg[k, ay0 - ry:ay1 - ry, ax0 - rx:ax1 - rx] = mk[ay0 - ys:ay1 - ys, ax0 - xs:ax1 - xs]
    Path("/work/mat").mkdir(exist_ok=True)
    np.savez_compressed("/work/mat/lib.npz",
                        box=np.array([r["box"] for r in rows], np.int32), cbox=np.array([r["cbox"] for r in rows], np.int32),
                        reg=reg, RS=np.array(RS), mask=mreg, alpha=np.array([r["alpha"] for r in rows], np.float32),
                        ok=np.array([r["ok"] for r in rows]), yaw=np.array([r["yaw"] for r in rows], np.float32),
                        brow=np.stack([r["brow"] for r in rows]).astype(np.float32),
                        iod=np.array([r["iod"] for r in rows], np.float32), lens=np.array(LENS))
    vol.commit()
    bw = np.array([r["box"][2] - r["box"][0] for r in rows])
    bh = np.array([r["box"][3] - r["box"][1] for r in rows])
    out.update(frames=N, ok=int(sum(r["ok"] for r in rows)), RS=RS, box_w=[int(bw.min()), int(np.median(bw)), int(bw.max())],
               box_h=[int(bh.min()), int(np.median(bh)), int(bh.max())],
               alpha_lt1=int(sum(r["alpha"] < 0.99 for r in rows)), iod_med=round(float(np.median([r["iod"] for r in rows])), 1),
               reg_x=[int(reg[:, 0].min()), int(reg[:, 0].max())], reg_y=[int(reg[:, 1].min()), int(reg[:, 1].max())],
               total_s=round(time.time() - t0, 1))
    # debug still: the explain clip frame 30, mouth box, region, blend mask (red) and brow points (green)
    k = LENS[0] + 30
    r = rows[k]
    im = dbg_frame.copy()
    rx, ry = reg[k]
    ov = im[ry:ry + RS, rx:rx + RS].astype(np.float32)
    ov[..., 0] = ov[..., 0] * (1 - mreg[k] / 510) + 255 * mreg[k] / 510
    im[ry:ry + RS, rx:rx + RS] = ov.astype(np.uint8)
    cv2.rectangle(im, r["box"][:2], r["box"][2:], (255, 255, 0), 1)
    cv2.rectangle(im, (int(rx), int(ry)), (int(rx + RS), int(ry + RS)), (0, 128, 255), 1)
    for s in range(2):
        bx, by, wb, ey = r["brow"][s]
        cv2.line(im, (int(bx - wb / 2), int(by)), (int(bx + wb / 2), int(by)), (0, 255, 0), 1)
        cv2.line(im, (int(bx - wb / 4), int(ey)), (int(bx + wb / 4), int(ey)), (0, 255, 255), 1)
    crop = im[max(0, ry - 40):ry + RS + 40, max(0, rx - 40):rx + RS + 40]
    crop = cv2.resize(crop, None, fx=3, fy=3, interpolation=cv2.INTER_NEAREST)
    ok_, png = cv2.imencode(".png", crop[..., ::-1])
    print("MTL_PREP " + json.dumps(out), flush=True)
    return {"summary": out, "png": png.tobytes()}


# ------------------------------------------------------------------------------------------- GPU renderer
def _logo_boxes(w, h):  # modal_live.LogoI420 boxes (top-right, 75 px at 1080p, 16 px margin, opacity 0.55)
    import numpy as np
    from PIL import Image
    s = h / 1080
    ev = lambda v: max(2, int(round(v / 2)) * 2)  # noqa: E731
    im = Image.open("/root/logo.png").convert("RGBA")
    lh = ev(75 * s)
    lw = ev(im.width * lh / im.height)
    x0, y0 = w - lw - ev(16 * s), ev(16 * s)
    rgba = np.asarray(im.convert("RGBa").resize((lw, lh), Image.LANCZOS).convert("RGBA"), np.float32) / 255.0
    a = rgba[..., 3] * 0.55
    r, g, b = rgba[..., 0], rgba[..., 1], rgba[..., 2]
    yy = 16 + 219 * (0.299 * r + 0.587 * g + 0.114 * b)
    uu = 128 + 224 * (-0.168736 * r - 0.331264 * g + 0.5 * b)
    vv = 128 + 224 * (0.5 * r - 0.418688 * g - 0.081312 * b)
    half = lambda m: m.reshape(lh // 2, 2, lw // 2, 2).mean(axis=(1, 3))  # noqa: E731
    a2 = half(a)
    c2 = lambda c: half(c * a) / np.maximum(a2, 1e-6)  # noqa: E731
    return [(0, w, y0, x0, a, yy), (w * h, w // 2, y0 // 2, x0 // 2, a2, c2(uu)),
            (w * h * 5 // 4, w // 2, y0 // 2, x0 // 2, a2, c2(vv))], (x0, y0, lw, lh)


class Engine:
    """MuseTalk 1.5 for many students at once on one GPU (fp16). Library frames and their materials live on the GPU."""

    def __init__(self, log):
        import numpy as np
        import torch
        import torch.nn.functional as F
        self.torch, self.F, self.np = torch, F, np
        t = time.time()
        _musetalk_cwd()
        import lips
        lips.MODELS = MODELS
        self.mt = lips.MuseTalk(parsing=False)
        self.mt.load_tiny()
        self.mt.optimize(channels_last=True)  # cudnn.benchmark on: every bucket shape is tuned once at warm-up
        self.vae_sf = self.mt.vae.scaling_factor
        log["models_s"] = round(time.time() - t, 1)
        t = time.time()
        z = np.load("/work/mat/lib.npz")
        self.RS = RS = int(z["RS"])
        self.N = N = int(sum(LENS))
        self.off = np.concatenate([[0], np.cumsum(LENS)[:-1]]).astype(int)
        box, reg = z["box"], z["reg"]
        self.reg = reg
        frames = np.concatenate([_read_clip(f"{BODY}/g_{g}.mp4", n) for g, n in zip(GESTURES, LENS)])
        log["clips_s"] = round(time.time() - t, 1)
        t = time.time()
        dev = "cuda"
        # library frames as I420 on the GPU, logo burned in once (it is static)
        self.LIB = torch.empty((N, FB), dtype=torch.uint8, device=dev)
        self.REG = torch.empty((N, 3, RS, RS), dtype=torch.uint8, device=dev)
        for i in range(0, N, 32):
            x = torch.from_numpy(frames[i:i + 32]).to(dev).permute(0, 3, 1, 2).float().div(255)
            self.LIB[i:i + 32] = self.i420(x)
        lb, self.logo = _logo_boxes(W, H)
        for off, pw, ys, xs, al, col in lb:
            bh, bw = al.shape
            a = torch.from_numpy(al).float().to(dev)
            c = torch.from_numpy(col).float().to(dev)
            v = self.LIB[:, off + ys * pw:off + (ys + bh) * pw].view(N, bh, pw)[:, :, xs:xs + bw]
            v.copy_((v.float() * (1 - a) + c * a).round().clamp(0, 255).to(torch.uint8))
        for k in range(N):
            rx, ry = int(reg[k, 0]), int(reg[k, 1])
            self.REG[k] = torch.from_numpy(frames[k, ry:ry + RS, rx:rx + RS]).permute(2, 0, 1)
        # the region keeps the logo out (checked: logo box vs region)
        lx, ly, lw, lh = self.logo
        log["logo_overlaps_region"] = bool(((reg[:, 0] < lx + lw) & (reg[:, 0] + RS > lx) & (reg[:, 1] < ly + lh)).any())
        # MuseTalk latents (masked + reference) of each frame's 256 mouth crop, as lips.materials does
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
        # paste geometry: region pixel -> 128 px face crop coords (grid_sample), blend mask, brow field
        u = torch.arange(RS, device=dev, dtype=torch.float32) + 0.5
        bx = torch.from_numpy(box).float().to(dev)
        rg = torch.from_numpy(reg).float().to(dev)
        gx = ((rg[:, 0, None] + u[None] - bx[:, 0, None]) / (bx[:, 2] - bx[:, 0])[:, None]) * 2 - 1  # (N, RS)
        gy = ((rg[:, 1, None] + u[None] - bx[:, 1, None]) / (bx[:, 3] - bx[:, 1])[:, None]) * 2 - 1
        self.GRID = torch.stack([gx[:, None, :].expand(N, RS, RS), gy[:, :, None].expand(N, RS, RS)], -1).contiguous()
        self.MASK = (torch.from_numpy(z["mask"]).to(dev).float() / 255 * torch.from_numpy(z["alpha"]).to(dev)[:, None, None])[:, None]
        brow, iod = torch.from_numpy(z["brow"]).to(dev), torch.from_numpy(z["iod"]).to(dev)
        X = rg[:, 0, None] + u[None] - 0.5  # (N, RS) frame x of region columns
        Y = rg[:, 1, None] + u[None] - 0.5
        sm = lambda t_: t_.clamp(0, 1) ** 2 * (3 - 2 * t_.clamp(0, 1))  # noqa: E731
        field = torch.zeros((N, RS, RS), device=dev)
        for s in range(2):
            cx, cy, wb, ey = brow[:, s, 0], brow[:, s, 1], brow[:, s, 2], brow[:, s, 3]
            d = (ey - cy).clamp(min=4.0)
            ax = 1 - sm((((X - cx[:, None]).abs() / (0.5 * wb[:, None])) - 0.8) / 0.8)  # 1 to 0.8 half-width, 0 at 1.6
            up = 1 - sm((cy[:, None] - Y) / (2.2 * d[:, None]))  # forehead: 0 at 2.2 d above the brow
            dn = 1 - sm((Y - cy[:, None]) / (0.85 * d[:, None]))  # below: 0 just above the upper lid
            ay = torch.where(Y <= cy[:, None], up, dn)
            field = torch.maximum(field, ay[:, :, None] * ax[:, None, :])
        edge = sm(torch.minimum(u - 0.5, RS - 0.5 - u) / 6.0)  # no warp at the region border
        field = field * edge[None, :, None] * edge[None, None, :]
        self.BD = (field * BROW_K * iod[:, None, None] * 2 / RS).contiguous()  # normalised dy per brow unit
        self.BASE = torch.stack([(u * 2 / RS - 1)[None, :].expand(RS, RS), (u * 2 / RS - 1)[:, None].expand(RS, RS)], -1)
        self.state = {}
        self.timesteps = torch.tensor([0], device=dev)
        log["materials_s"] = round(time.time() - t, 1)
        log["RS"] = RS
        log["brow_px_per_unit_med"] = round(float((BROW_K * iod).median()), 3)
        self.pinned = torch.empty((16 * 4 + 8, FB), dtype=torch.uint8).pin_memory()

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

    def faces(self, lat, prompts, tiny):
        """lat (F, 8, 32, 32), prompts (F, 50, 384) -> (F, 3, 256, 256) RGB [0, 1] (padded to the bucket inside)."""
        torch = self.torch
        n = lat.shape[0]
        nb = int(math.ceil(n / BUCKET) * BUCKET)
        lat = self._pad(lat, nb).contiguous(memory_format=torch.channels_last)
        pe = self.mt.pe(self._pad(prompts, nb).to(self.mt.dtype))
        pred = self.mt.unet.model(lat, self.timesteps, encoder_hidden_states=pe).sample
        if tiny:
            img = self.mt.tiny.decode(pred.to(self.mt.dtype)).sample
        else:
            img = self.mt.vae.vae.decode((pred / self.vae_sf).to(self.mt.dtype).contiguous(memory_format=torch.channels_last)).sample
        return (img[:n].float() / 2 + 0.5).clamp(0, 1)

    def step(self, jobs, tiny=False, timing=True):
        """One tick for all students: jobs from Lesson.job. Returns (bytes of all frames, [frames per student], ms)."""
        torch, F, np = self.torch, self.F, self.np
        sync = torch.cuda.synchronize if timing else (lambda: None)
        ms = {}
        t0 = time.perf_counter()
        lib, al, bw, xf, owner = [], [], [], [], []
        for si, j in enumerate(jobs):
            for q in range(len(KEEP)):
                ci, fi, x_ = j["fr"][q]
                lib.append(int(self.off[int(ci)] + int(fi)))
                al.append(j["alpha"][q])
                bw.append(j["brow"][q])
                xf.append(float(x_))
                owner.append(si)
        nf = len(lib)
        live = [k for k in range(nf) if al[k] > 0]
        regk = [k for k in range(nf) if al[k] > 0 or abs(bw[k]) > 0.05]
        with torch.no_grad():
            libt = torch.tensor(lib, device="cuda")
            out = self.LIB.index_select(0, libt)  # (nf, FB) the clip frames as they are
            if live:
                ls = sorted({owner[k] for k in live})
                pos = {s: i for i, s in enumerate(ls)}
                segs = [jobs[s]["ctx"] for s in ls]
                nb = int(math.ceil(len(segs) / 2) * 2)
                mel = self.mt.log_mel(segs + [segs[-1]] * (nb - len(segs)))
                feat = self.mt.encode(mel)  # (nb, 1500, 5, 384)
                sync(); t1 = time.perf_counter(); ms["audio"] = (t1 - t0) * 1000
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
                face = self.faces(self.LAT.index_select(0, lt), prompts, tiny)
                sync(); t2 = time.perf_counter(); ms["net"] = (t2 - t1) * 1000
            else:
                t2 = time.perf_counter()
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
                    o = out[k]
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
                    out[k] = (S["cut"].float() * (1 - xf[k]) + out[k].float() * xf[k]).round().to(torch.uint8)
                else:
                    S["cut"] = None
                S["last"] = out[k]
            sync(); t3 = time.perf_counter(); ms["post"] = (t3 - t2) * 1000
            self.pinned[:nf].copy_(out)
        data = self.pinned[:nf].numpy().tobytes()
        t4 = time.perf_counter()
        ms.update(d2h=(t4 - t3) * 1000, wall=(t4 - t0) * 1000, live_frames=len(live), live=len({owner[k] for k in live}),
                  frames=nf, regions=len(regk), enc=nb if live else 0)
        return data, [len(KEEP)] * len(jobs), ms


@app.cls(image=img, gpu=GPU, cpu=8, memory=32768, volumes={"/work": vol, "/hw": hw}, timeout=3000, scaledown_window=60,
         secrets=[OFFLINE], max_containers=1, min_containers=0)
class MT:
    @modal.enter()
    def boot(self):
        import threading
        import traceback
        self.t_start = time.time()
        self.boot_error, self.gpu, self.boot_log = None, [], {}
        threading.Thread(target=self._gpu_sampler, daemon=True).start()
        print("MTL boot: enter", flush=True)
        try:  # never raise from enter (a raise restarts the container in a loop, unseen): keep the error, answer with it
            import concurrent.futures
            # ONE thread does all GPU work for the container's life: PyTorch keeps its tuned-kernel cache per thread,
            # so warm-up on one thread and steps on another re-tuned every shape live (runs 5 and 6: 400-600 ms ticks
            # in the first 3 s of each level)
            self.gx = concurrent.futures.ThreadPoolExecutor(1)
            self.pool = _pool()
            self.eng = self.gx.submit(Engine, self.boot_log).result()
            self.gx.submit(self._warm).result()
        except Exception:  # noqa: BLE001
            self.boot_error = traceback.format_exc()[-3000:]
            print("MTL_BOOT_ERROR " + self.boot_error, flush=True)
            return
        self.boot_log["boot_s"] = round(time.time() - self.t_start, 1)
        print("MTL_BOOT " + json.dumps(self.boot_log), flush=True)

    def _warm(self):
        """Tune every bucket shape once (UNet, both decoders, whisper batches) so no tick meets a new shape live."""
        import numpy as np
        torch = self.eng.torch
        t = time.time()
        ls = [Lesson(i, 60, self.pool, LENS) for i in range(16)]
        kk = 40
        jobs = []
        for q in ls:
            for k in range(kk):
                j = q.job(k)
            jobs.append(j)
        for j in jobs:  # force every frame live for the warm-up
            j["alpha"] = [1.0] * 4
            j["ctx"] = np.random.default_rng(0).standard_normal(CTX).astype(np.float32) * 0.05
        for tiny in (False, True):
            for n in range(2, 17, 2):
                self.eng.step(jobs[:n], tiny)
        self.eng.state.clear()
        # then a realistic start: 16 students' first 16 s run through the step as fast as it goes (students starting
        # and stopping talk, partial-tick mouth fades, brows), so the shapes a live start meets are all seen once
        # (run 5: 10 students failed only on 400-600 ms ticks in the first 3.5 s of the level)
        t2 = time.time()
        slow = []
        for tiny in ((True, False) if os.environ.get("MTL_WARM_BOTH", "0") == "1" else (True,)):
            ls = [Lesson(i, 60, self.pool, LENS) for i in range(16)]
            for kk in range(80):
                m = self.eng.step([q.job(kk) for q in ls], tiny)[2]
                if m["wall"] > 250:
                    slow.append([kk, round(m["wall"]), m["live_frames"], m["regions"], m["enc"]])
        self.eng.state.clear()
        self.boot_log["warm_lesson_s"] = round(time.time() - t2, 1)
        self.boot_log["warm_lesson_slow_ticks"] = slow[:20]
        torch.cuda.synchronize()
        self.boot_log["warm_s"] = round(time.time() - t, 1)

    def _gpu_sampler(self):  # one nvidia-smi query per 0.5 s, stamped when it answers (no buffered pipe)
        import subprocess
        while True:
            t0 = time.time()
            try:
                r = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"],
                                   capture_output=True, text=True, timeout=5)
                u, m = (float(x) for x in r.stdout.strip().splitlines()[0].split(","))
                self.gpu.append((time.time(), u, m))
            except Exception:  # noqa: BLE001
                pass
            time.sleep(max(0.05, 0.5 - (time.time() - t0)))

    def _cost(self):
        return round((time.time() - self.t_start + 60) / 3600 * RATE, 3)

    @modal.method()
    def info(self, bench_on: bool = True) -> dict:
        """Boot probe: boot timings, plus a micro bench of one tick at 1..16 students all talking (both decoders)."""
        if self.boot_error:
            return {"boot_error": self.boot_error, "cost_usd": self._cost()}
        return self.gx.submit(self._info, bench_on).result()

    def _info(self, bench_on):
        import numpy as np
        bench = {}
        ls = [Lesson(i, 60, self.pool, LENS) for i in range(16)]
        jobs = []
        for q in ls:
            for k in range(30):
                j = q.job(k)
            j["alpha"] = [1.0] * 4
            j["brow"] = [5.0] * 4
            j["ctx"] = q.mix(j["ctx_beg"], j["ctx_beg"] + CTX)
            jobs.append(j)
        for tiny in ((False, True) if bench_on else ()):
            for n in (1, 4, 8, 13, 16):
                r = [self.eng.step(jobs[:n], tiny)[2] for _ in range(4)][1:]
                bench[f"{'taesd' if tiny else 'sdvae'}_{n}"] = {k: round(float(np.median([x[k] for x in r])), 1)
                                                                for k in ("audio", "net", "post", "d2h", "wall")}
        self.eng.state.clear()
        out = {"cost_usd": self._cost(), "boot": self.boot_log, "bench_all_talking": bench,
               "gpu_mem_mb": max([m for (_t, _u, m) in self.gpu] or [0]), "up_s": round(time.time() - self.t_start)}
        out = json.loads(json.dumps(out, default=float))
        print("MTL_INFO " + json.dumps(out), flush=True)
        return out

    @modal.method()
    def video(self, secs_each: float = 9.0) -> dict:
        """About 30 s of today's video script (same sentences, gestures and clip schedule as avscale.video): the
        MuseTalk renders (full SD-VAE decoder and the tiny TAESD decoder), 1280x720 20 fps, plus their audio."""
        if self.boot_error:
            return {"meta": {"boot_error": self.boot_error}}
        return self.gx.submit(self._video, secs_each).result()

    def _video(self, secs_each):
        import subprocess
        import wave

        import numpy as np
        t0 = time.time()
        segs, t, marks = [], 0.3, []
        for lg in LANGS:
            a0, used = t, 0.0
            for s in self.pool[lg]:
                segs.append({"start": int(t * 16000), "a16": s["a16"], "mood": s["mood"], "gesture": s["gesture"]})
                t += len(s["a16"]) / 16000 + 0.12
                used += len(s["a16"]) / 16000
                if used >= secs_each - 1.0:
                    break
            t += 0.4
            marks.append((lg, round(a0, 2), round(t, 2)))
        n_ch = int(t * 16000) // AV_CHUNK + 1
        files, meta = {}, {"secs": round(t, 2), "chunks": n_ch, "marks": marks}
        for tiny in (False, True):
            tag = "taesd" if tiny else "sdvae"
            ln = Lesson(70, t, None, LENS, script=segs)
            self.eng.state.clear()
            ms, brows, alph = [], [], []
            with open(f"/tmp/{tag}.yuv", "wb") as f:
                for kk in range(n_ch):
                    j = ln.job(kk)
                    brows += j["brow"]
                    alph += j["alpha"]
                    data, _n, m = self.eng.step([j], tiny)
                    ms.append(m["wall"])
                    f.write(data)
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}",
                            "-r", "20", "-i", f"/tmp/{tag}.yuv", "-c:v", "libx264", "-preset", "veryfast", "-crf", "15",
                            "-pix_fmt", "yuv420p", f"/tmp/{tag}.mp4"], check=True)
            files[f"musetalk_{tag}.mp4"] = Path(f"/tmp/{tag}.mp4").read_bytes()
            meta[tag] = {"tick_ms": _q(ms), "brow_max": round(float(max(brows)), 2), "brow_mean": round(float(np.mean(brows)), 2),
                         "mouth_on_share": round(float(np.mean([a > 0 for a in alph])), 3)}
        audio = np.zeros(n_ch * AV_CHUNK, np.float32)
        for s in segs:
            audio[s["start"]:s["start"] + len(s["a16"])] = s["a16"]
        with wave.open("/tmp/audio.wav", "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
            w.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())
        files["audio.wav"] = Path("/tmp/audio.wav").read_bytes()
        self.eng.state.clear()
        meta.update(wall_s=round(time.time() - t0, 1), cost_usd=self._cost())
        meta = json.loads(json.dumps(meta, default=float))  # plain types only (the caller has no numpy)
        print("MTL_VIDEO " + json.dumps(meta), flush=True)
        return {"meta": meta, "files": files}

    @modal.method()
    def lesson(self, lines: list, pcms: list) -> dict:
        """The 3-minute lesson: our live voice's sentences (pcm 16 kHz) one after another with a short pause each, each
        with its mood (brows) and gesture (clip schedule), through the same per-tick Engine.step as the live path
        (fast TAESD decoder, one student), 1280x720 20 fps, the logo burned in; H.264 + AAC."""
        if self.boot_error:
            return {"meta": {"boot_error": self.boot_error}}
        return self.gx.submit(self._lesson, lines, pcms).result()

    def _lesson(self, lines, pcms):
        import subprocess
        import wave

        import numpy as np
        t0 = time.time()
        segs, t, marks = [], 0.8, []
        for ln, b in zip(lines, pcms):
            a = np.frombuffer(b, np.int16).astype(np.float32) / 32768.0
            segs.append({"start": int(t * 16000), "a16": a, "mood": ln["mood"], "gesture": ln["gesture"]})
            marks.append([round(t, 2), round(t + len(a) / 16000, 2), ln["mood"], ln["gesture"]])
            t += len(a) / 16000 + float(ln.get("pause", 1.0))
        n_ch = int((t + 0.4) * 16000) // AV_CHUNK + 1
        audio = np.zeros(n_ch * AV_CHUNK, np.float32)
        for s in segs:
            audio[s["start"]:s["start"] + len(s["a16"])] = s["a16"]
        with wave.open("/tmp/lesson.wav", "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
            w.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())
        ff = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}",
                               "-r", "20", "-i", "pipe:0", "-i", "/tmp/lesson.wav", "-map", "0:v", "-map", "1:a",
                               "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
                               "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-movflags", "+faststart", "/tmp/lesson.mp4"],
                              stdin=subprocess.PIPE)
        ln_ = Lesson(70, t, None, LENS, script=segs)
        self.eng.state.clear()
        ms, brows, alph, clips = [], [], [], []
        for kk in range(n_ch):
            j = ln_.job(kk)
            brows += j["brow"]
            alph += j["alpha"]
            clips += [GESTURES[f[0]] for f in j["fr"]]
            data, _n, m = self.eng.step([j], True)
            ms.append(m["wall"])
            ff.stdin.write(data)
        ff.stdin.close()
        rc = ff.wait()
        self.eng.state.clear()
        cs = {g: round(clips.count(g) / 20, 1) for g in GESTURES}
        meta = {"secs": round(n_ch * 0.2, 2), "frames": n_ch * 4, "ticks": n_ch, "ffmpeg_rc": rc, "tick_ms": _q(ms),
                "brow_max": round(float(max(brows)), 2), "brow_mean": round(float(np.mean(brows)), 2),
                "mouth_on_share": round(float(np.mean([a > 0 for a in alph])), 3), "clip_secs": cs, "marks": marks,
                "wall_s": round(time.time() - t0, 1), "cost_usd": self._cost()}
        meta = json.loads(json.dumps(meta, default=float))
        print("MTL_LESSON " + json.dumps({k: v for k, v in meta.items() if k != "marks"}), flush=True)
        files = {"lesson_3min_water_cycle.mp4": Path("/tmp/lesson.mp4").read_bytes()} if rc == 0 else {}
        return {"meta": meta, "files": files}

    @modal.method()
    async def level(self, n: int, secs: float = 60.0, delay: float = 0.35, cap_usd: float = 99.0, tiny: bool = False) -> dict:
        """n students at once for secs seconds, judged as avscale.level: 20 fps, no hand-over gap over 200 ms,
        underruns (a tick's frames later than due by > 40 ms) under 5 per student per minute."""
        import asyncio

        import numpy as np
        if self.boot_error:
            return {"boot_error": self.boot_error, "budget_stop": True, "cost_usd": self._cost()}
        if self._cost() + (secs + 30) / 3600 * RATE > cap_usd:
            return {"budget_stop": True, "cost_usd": self._cost(), "cap_usd": cap_usd}
        ls = [Lesson(i, secs, self.pool, LENS) for i in range(n)]
        self.eng.state.clear()
        steps = []
        for q in ls:
            q.pq = asyncio.Queue()

        async def publish(q, i):
            while True:
                it = await q.pq.get()
                if it is None:
                    return
                tk, fut = it
                try:
                    data, _ns, _m = await asyncio.wait_for(asyncio.shield(fut), 30)
                except Exception as e:  # noqa: BLE001
                    q.err = repr(e)[:200]
                    return
                mv = memoryview(data)
                d = tk - time.time()
                if d > 0:
                    await asyncio.sleep(d)
                elif d < -0.04:
                    q.late += 1
                    q.late_max = max(q.late_max, round(-d * 1000))
                    if len(q.late_at) < 40:
                        q.late_at.append([round(tk - T0, 1), round(-d * 1000)])
                for jj in range(4):
                    d = tk + jj * 0.05 - time.time()
                    if d > 0:
                        await asyncio.sleep(d)
                    _f = bytes(mv[(i * 4 + jj) * FB:(i * 4 + jj + 1) * FB])  # handed over (copied) as the live worker does
                    q.ft.append(time.time())

        pubs = [asyncio.ensure_future(publish(q, i)) for i, q in enumerate(ls)]
        nt = int(secs / 0.2)
        T0 = time.time() + 0.5
        loop = asyncio.get_running_loop()

        def run(js):
            r = self.eng.step(js, tiny)
            r[2]["at"] = round(time.time() - T0, 2)
            steps.append(r[2])
            return r

        for kk in range(nt):
            tk = T0 + kk * 0.2
            d = tk - time.time()
            if d > 0:
                await asyncio.sleep(d)
            js = [q.job(kk) for q in ls]
            fut = loop.run_in_executor(self.gx, run, js)  # the container's one GPU thread, one tick at a time
            for q in ls:
                q.pq.put_nowait((tk + delay, fut))
        for q in ls:
            q.pq.put_nowait(None)
        await asyncio.gather(*pubs)
        t1 = time.time()
        per = []
        for q in ls:
            v = np.array([x for x in q.ft if x >= T0 + delay + 1.0])
            g = np.diff(v) if len(v) > 1 else np.array([0.0])
            per.append({"idx": q.idx, "fps": round((len(v) - 1) / max(1e-3, v[-1] - v[0]), 2) if len(v) > 1 else 0.0,
                        "frames": int(len(v)), "late": q.late, "late_per_min": round(q.late / (secs / 60), 2),
                        "late_max_ms": q.late_max, "gaps_over_200ms": int((g > 0.2).sum()),
                        "gaps_over_100ms": int((g > 0.1).sum()), "gap_max_ms": round(float(g.max()) * 1000),
                        "teacher_share": round(q.teach_s / secs, 3), "late_at": q.late_at[:12], "err": getattr(q, "err", None)})
        gs = [u for (tt, u, _m) in self.gpu if T0 + 2 <= tt <= t1]
        lv = [s for s in steps if s["live"]]
        step = {"tick_ms": _q([s["wall"] for s in steps]), "tick_ms_live": _q([s["wall"] for s in lv]),
                "per_student_ms": _q([s["wall"] / s["live"] for s in lv]), "audio_ms": _q([s.get("audio") for s in lv]),
                "net_ms": _q([s.get("net") for s in lv]), "post_ms": _q([s.get("post") for s in steps]),
                "d2h_ms": _q([s.get("d2h") for s in steps]), "talking_students": _q([s["live"] for s in steps]),
                "slow_ticks": [{k: (round(v, 1) if isinstance(v, float) else v) for k, v in s.items()} for s in steps
                               if s["wall"] > 200][:20]}
        fps_min = min(p["fps"] for p in per)
        lpm = max(p["late_per_min"] for p in per)
        g200 = sum(p["gaps_over_200ms"] for p in per)
        why = [w for w, bad in (("fps", fps_min < 19.5), ("underruns", lpm >= 5), ("gaps", g200 > 0),
                                ("errors", any(p["err"] for p in per))) if bad]
        res = {"n": n, "secs": secs, "decoder": "taesd" if tiny else "sd-vae", "pass": not why, "fail_on": why,
               "fps_min": fps_min, "underruns_per_student_min_max": lpm, "underruns_total": sum(p["late"] for p in per),
               "gaps_over_200ms": g200, "gap_max_ms": max(p["gap_max_ms"] for p in per),
               "step_p95_ms": (step["tick_ms"] or {}).get("p95"), "step": step,
               "gpu_busy_pct": {"mean": round(float(np.mean(gs)), 1) if gs else None, "max": max(gs) if gs else None},
               "gpu_mem_mb": max([m for (tt, _u, m) in self.gpu if T0 <= tt <= t1] or [0]),
               "egp_per_student_hour": round(RATE * EGP / n, 1), "usd_per_card_hour": round(RATE, 2),
               "cost_usd": self._cost(), "students": per}
        res = json.loads(json.dumps(res, default=float))  # plain types only (the caller has no numpy)
        print("MTL_LEVEL " + json.dumps({k: v for k, v in res.items() if k != "students"}), flush=True)
        return res
