"""Live avatar worker on Modal (deployed app "avatar-live").

Step 2a: transport only. The gateway on the owner's server POSTs a short-lived publish-only LiveKit token; the worker
joins that room and plays a recorded clip as real-time video + audio tracks. No GPU yet. The LiveKit address is fixed
here, so a caller can only make the worker talk to the owner's LiveKit with a token minted by the owner's gateway.
"""
import os
from pathlib import Path

import modal

app = modal.App(os.environ.get("AV_APP_NAME", "avatar-live"))  # tests run as a separate ephemeral app name
LK_URL = "wss://live.84-13-140-120.sslip.io"
W = H = 576
FPS, SR = 16, 48000
OUT_FRAME, LEAD = 131, 0.5  # speech2.mp4: fade to the idle loop at frame 131; tell the page LEAD seconds before
LAND_S = 5.875  # idle loop time that matches the end of speech best (cond3 step-500 loop)

img = (modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg")
       .pip_install("livekit==1.3.0", "numpy==2.2.6", "fastapi[standard]==0.115.12")
       .add_local_file(str(Path(__file__).parent / "server/site/speech2.mp4"), "/root/clip1.mp4"))


@app.function(image=img, cpu=2, memory=2048, timeout=300, max_containers=2)
async def speak_clip(token: str, clip: str = "1") -> dict:
    import asyncio
    import json
    import subprocess
    import time

    import numpy as np
    from livekit import rtc

    t_in = time.time()
    ff = ["ffmpeg", "-loglevel", "error", "-i", "/root/clip1.mp4"]
    v = subprocess.run(ff + ["-an", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], capture_output=True).stdout
    a = subprocess.run(ff + ["-vn", "-ac", "1", "-ar", str(SR), "-f", "s16le", "-"], capture_output=True).stdout
    frames = np.frombuffer(v, np.uint8).reshape(-1, H, W, 4)
    room = rtc.Room()
    await room.connect(LK_URL, token)
    t_conn = time.time()
    vs, asrc = rtc.VideoSource(W, H), rtc.AudioSource(SR, 1)
    vt = rtc.LocalVideoTrack.create_video_track("teacher-video", vs)
    at = rtc.LocalAudioTrack.create_audio_track("teacher-audio", asrc)
    lp = room.local_participant
    await lp.publish_track(vt, rtc.TrackPublishOptions(
        source=rtc.TrackSource.SOURCE_CAMERA, simulcast=False,
        video_encoding=rtc.VideoEncoding(max_framerate=FPS, max_bitrate=1_500_000)))
    await lp.publish_track(at, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
    vs.capture_frame(rtc.VideoFrame(W, H, rtc.VideoBufferType.RGBA, frames[0].tobytes()))
    await asyncio.sleep(0.6)  # let the page subscribe before the first word
    t0 = time.time()

    async def video():
        told = False
        for i, f in enumerate(frames):
            d = t0 + i / FPS - time.time()
            if d > 0:
                await asyncio.sleep(d)
            vs.capture_frame(rtc.VideoFrame(W, H, rtc.VideoBufferType.RGBA, f.tobytes()))
            if not told and i >= OUT_FRAME - int(LEAD * FPS):
                told = True
                await lp.publish_data(json.dumps({"t": "land", "at": LAND_S, "lead": LEAD}).encode(), reliable=True)

    async def audio():
        n = SR // 50  # 20 ms
        pcm = np.frombuffer(a, np.int16)
        for i in range(0, len(pcm) - n + 1, n):
            await asrc.capture_frame(rtc.AudioFrame(pcm[i:i + n].tobytes(), SR, 1, n))
        await asrc.wait_for_playout()

    await asyncio.gather(video(), audio())
    await asyncio.sleep(0.4)
    await room.disconnect()
    return {"frames": len(frames), "connect_s": round(t_conn - t_in, 2), "play_s": round(time.time() - t0, 2)}


# ---------------------------------------------------------------------------------------------------------------
# Step 2b: the real model. Approved live setting: AURA 1.3B, L40S, 3 steps, tiny decoder, text encoder off the card,
# expr3 LoRA. The model runs in AURA's own venv as a child process that stays loaded; this process only moves frames.
AU_REV = "10c885c8e4c51629d119a8b0345657b0eff4e866"
HERE = Path(__file__).parent
work = modal.Volume.from_name("avatar-hybrid-work")
au_live = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libsndfile1")
    .pip_install("uv==0.9.5")
    .run_commands(f"git clone -q https://github.com/kyutai-labs/aura /opt/aura && cd /opt/aura && "
                  f"git checkout -q {AU_REV} && UV_PYTHON=/usr/local/bin/python3.11 uv sync --frozen && "
                  f"/opt/aura/.venv/bin/python -c 'import aura, torch; print(torch.__version__)'")
    .run_commands("cd /opt/aura && uv pip install --python /opt/aura/.venv/bin/python hf_transfer==0.1.9")
    .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
          "TOKENIZERS_PARALLELISM": "false"})
    .pip_install("livekit==1.3.0", "numpy==2.2.6", "fastapi[standard]==0.115.12")
    .add_local_file(str(HERE / "inputs/teacher_m2_portrait_sq.png"), "/root/inputs/teacher_m2_portrait_sq.png")
    .add_local_file(str(HERE / "inputs/demo_m2_v2.wav"), "/root/inputs/demo_m2_v2.wav")
    .add_local_file(str(HERE / "inputs/taehv/taehv.py"), "/root/inputs/taehv/taehv.py")
)
IMAGE_PNG, LORA = "/root/inputs/teacher_m2_portrait_sq.png", "/work/aura_ft/cond3/lora_500.safetensors"
SPEECH_S, TAIL_S = 8.0, 0.75
# cond3 (MEAD real actor + teacher clips) was trained with exactly these strings; the expression is switched by
# switching the prompt (no run-time cost)
EXPR = {
    "enc": "A man is talking to the camera. He is encouraging and pleased: a real warm smile while he talks, cheeks lifted, bright eyes.",
    "praise": "A man is talking to the camera. He is amazed and delighted: a big open smile, eyebrows raised, eyes wide and bright.",
    "curious": "A man is talking to the camera. He is curious, asking a question: eyebrows slightly raised, attentive open eyes.",
    "focus": "A man is talking to the camera. He is focused and serious: calm steady face, no smile, firm look.",
    "empathy": "A man is talking to the camera. He is gentle and caring: soft concerned eyes, inner brows slightly raised, no smile.",
}
LIVE_OUT = int(SPEECH_S * FPS) - 3 + 6  # first chunk is 13 frames; fade 6 frames (0.38 s) into the silent tail

LIVE_RUNNER = r"""
import dataclasses, json, os, sys, time, torch
out = os.fdopen(os.dup(1), "wb"); os.dup2(2, 1)  # frames go to the parent on the real stdout; every print goes to stderr
sys.path.insert(0, "/opt/aura")
from aura.pipeline import DEFAULT_PROMPT, Aura
image, lora = sys.argv[1:3]
EXPR = json.loads(sys.argv[4]); EXPR["default"] = DEFAULT_PROMPT
t = time.time(); aura = Aura("aura-1.3b", compile=True)
aura.cfg = dataclasses.replace(aura.cfg, denoising_steps=(1000, 745, 498))
sys.path.insert(0, "/root/inputs/taehv")
from taehv import TAEHV, StreamingTAEHV
_st = StreamingTAEHV(TAEHV("/work/taehv/taew2_1.pth").to(aura.device).half().eval())
def _tdec(latents, first):
    if first:
        _st.reset()
    with torch.autocast("cuda", dtype=torch.float16):
        fr, f = [], _st.decode(latents.permute(1, 0, 2, 3)[None].half())
        while f is not None:
            fr.append(f if f.ndim == 5 else f[:, None]); f = _st.decode()
    return (torch.cat(fr, 1)[0].permute(1, 0, 2, 3).float() * 2 - 1).clamp_(-1, 1)
aura.decode = _tdec
from safetensors.torch import load_file
sd = load_file(lora)
params = {n.replace("._orig_mod", ""): p for n, p in aura.model.named_parameters()}
for n in sorted({k[:-2] for k in sd if k.endswith(".A")}):
    a, b = sd[n + ".A"].to(aura.device).float(), sd[n + ".B"].to(aura.device).float()
    w = params[n + ".weight"]; w.data.add_((float(sd[n + ".scale"]) * (b @ a)).to(w.dtype))
_ctx = {q: aura.text_encoder([q], aura.device)[0] for q in EXPR.values()}
aura.text_encoder.model.to("cpu"); aura.text_encoder = lambda qs, dev: [_ctx[q] for q in qs]
import gc; gc.collect(); torch.cuda.empty_cache()
print("loaded", round(time.time() - t, 1), flush=True)
def run(wav, send, expr="default"):
    ms, t = [], time.time()
    for c in aura.generate(image, wav, EXPR.get(expr, DEFAULT_PROMPT)):
        fr = ((c.permute(1, 2, 3, 0) + 1) * 127.5).clamp_(0, 255).byte().cpu().numpy()
        ms.append(round((time.time() - t) * 1000)); t = time.time()
        if send:
            out.write(f"CH {fr.shape[0]} {fr.shape[1]} {fr.shape[2]}\n".encode()); out.write(fr.tobytes()); out.flush()
    return ms
print("warmup", run(sys.argv[3], False), flush=True)
out.write(b"READY\n"); out.flush()
for line in sys.stdin:
    job = json.loads(line); ms = run(job["wav"], True, job.get("expr", "default"))
    out.write(("END " + json.dumps(ms) + "\n").encode()); out.flush()
"""


@app.cls(image=au_live, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=900, scaledown_window=120,
         max_containers=1)
class Teacher:
    @modal.enter()
    def load(self):
        import subprocess
        import time

        t = time.time()
        Path("/tmp/live_runner.py").write_text(LIVE_RUNNER)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", "0.5", "-t", "3", "-i", "/root/inputs/demo_m2_v2.wav",
                        "-ac", "1", "/tmp/warm.wav"], check=True)
        self.p = subprocess.Popen(["/opt/aura/.venv/bin/python", "/tmp/live_runner.py", IMAGE_PNG, LORA, "/tmp/warm.wav", __import__("json").dumps(EXPR)],
                                  cwd="/opt/aura", stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        line = self.p.stdout.readline()
        if line.strip() != b"READY":
            raise RuntimeError("model did not start")
        print("LIVE ready in", round(time.time() - t, 1), "s", flush=True)

    @modal.method()
    async def speak(self, token: str, expr: str = "default") -> dict:
        import asyncio
        import json
        import subprocess
        import time

        import numpy as np
        from livekit import rtc

        t_in = time.time()
        ff = ["ffmpeg", "-loglevel", "error", "-y", "-ss", "0.5", "-t", str(SPEECH_S), "-i", "/root/inputs/demo_m2_v2.wav",
              "-ac", "1", "-af", f"apad=pad_dur={TAIL_S}"]
        subprocess.run(ff + ["/tmp/u.wav"], check=True)
        pcm = np.frombuffer(subprocess.run(ff + ["-ar", str(SR), "-f", "s16le", "-"], capture_output=True).stdout, np.int16)
        q: asyncio.Queue = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def reader():  # blocking pipe reads in a thread; one queue item per frame, None at the end
            self.p.stdin.write((json.dumps({"wav": "/tmp/u.wav", "expr": expr}) + "\n").encode()); self.p.stdin.flush()
            while True:
                h = self.p.stdout.readline().split(None, 1)
                if not h or h[0] == b"END":
                    loop.call_soon_threadsafe(q.put_nowait, ("end", json.loads(h[1]) if h else [], time.time()))
                    return
                n, hh, ww = (int(x) for x in h[1].split())
                buf = np.frombuffer(self.p.stdout.read(n * hh * ww * 3), np.uint8).reshape(n, hh, ww, 3)
                now = time.time()
                for f in buf:
                    loop.call_soon_threadsafe(q.put_nowait, ("f", f, now))

        rd = loop.run_in_executor(None, reader)
        room = rtc.Room()
        await room.connect(LK_URL, token)
        t_conn = time.time()
        vs, asrc = rtc.VideoSource(W, H), rtc.AudioSource(SR, 1)
        vt = rtc.LocalVideoTrack.create_video_track("teacher-video", vs)
        at = rtc.LocalAudioTrack.create_audio_track("teacher-audio", asrc)
        lp = room.local_participant
        await lp.publish_track(vt, rtc.TrackPublishOptions(
            source=rtc.TrackSource.SOURCE_CAMERA, simulcast=False,
            video_encoding=rtc.VideoEncoding(max_framerate=FPS, max_bitrate=1_500_000)))
        await lp.publish_track(at, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
        kind, first, t_first = await q.get()  # first generated frame
        vs.capture_frame(rtc.VideoFrame(W, H, rtc.VideoBufferType.RGB24, first.tobytes()))
        await asyncio.sleep(max(0.35, 0.6 - (time.time() - t_conn)))  # small buffer + time for the page to subscribe
        t0 = time.time()
        st = {"late": 0, "late_max_ms": 0, "sent": 0, "chunk_ms": []}

        async def video():
            i, told, f = 0, False, first
            while True:
                d = t0 + i / FPS - time.time()
                if d > 0:
                    await asyncio.sleep(d)
                elif d < -0.03:
                    st["late"] += 1; st["late_max_ms"] = max(st["late_max_ms"], round(-d * 1000))
                if i <= LIVE_OUT + 6:
                    vs.capture_frame(rtc.VideoFrame(W, H, rtc.VideoBufferType.RGB24, f.tobytes())); st["sent"] += 1
                if not told and i >= LIVE_OUT - int(LEAD * FPS):
                    told = True
                    await lp.publish_data(json.dumps({"t": "land", "at": LAND_S, "lead": LEAD}).encode(), reliable=True)
                kind, f, _ = await q.get()
                if kind == "end":
                    st["chunk_ms"] = f
                    return
                i += 1

        async def audio():
            n = SR // 50
            for i in range(0, min(len(pcm), int((LIVE_OUT + 6) / FPS * SR)) - n + 1, n):
                await asrc.capture_frame(rtc.AudioFrame(pcm[i:i + n].tobytes(), SR, 1, n))
            await asrc.wait_for_playout()

        await asyncio.gather(video(), audio())
        await rd
        await asyncio.sleep(0.3)
        await room.disconnect()
        res = {"first_frame_s": round(t_first - t_in, 2), "connect_s": round(t_conn - t_in, 2),
               "start_play_s": round(t0 - t_in, 2), "expr": expr, **st}
        print("LIVE_JSON " + json.dumps(res), flush=True)
        return res


# ---------------------------------------------------------------------------------------------------------------
# Step 3: AVTR-1 (avaturn-live/avtr-1). Audio -> face motion -> LivePortrait-type renderer, TensorRT, 25 fps, 848x848.
# Measured on L40S: 67 ms per 200 ms of video. Expression = an offset on the expression keypoints (no training):
# LivePortrait smile slider + directions measured on MEAD actors (/work/avtr1/expr_dirs.json), ramped in and out.
AV_REV = "eb1e5a89ed7bec3debe712b090efd676b3a420bd"
AV_W = AV_H = 848
AV_FPS = 25
AV_STORE = "/work/avtr1/L40S"  # weights + TensorRT engines built for L40S by the avtr stage of modal_hybrid.py
av_live = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "ffmpeg", "curl", "ca-certificates", "libsndfile1", "libgl1", "libglib2.0-0")
    .run_commands("curl -fsSL https://pixi.sh/install.sh | PIXI_HOME=/opt/pixi PIXI_NO_PATH_UPDATE=1 bash && "
                  "/opt/pixi/bin/pixi --version")
    .run_commands(f"git clone -q https://github.com/avaturn-live/avtr-1 /opt/avtr1 && cd /opt/avtr1 && "
                  f"git checkout -q {AV_REV} && CONDA_OVERRIDE_CUDA=12.8 /opt/pixi/bin/pixi install --frozen "
                  f"-e renderer && CONDA_OVERRIDE_CUDA=12.8 /opt/pixi/bin/pixi run --frozen -e renderer python -c "
                  f"'import torch, tensorrt, onnxruntime; print(torch.__version__, tensorrt.__version__, "
                  f"onnxruntime.__version__)'")
    .env({"HF_HOME": "/work/hf", "PYTHONUNBUFFERED": "1", "CONDA_OVERRIDE_CUDA": "12.8", "AVTR1_LOCAL_STORAGE": AV_STORE})
    .pip_install("livekit==1.3.0", "numpy==2.2.6", "fastapi[standard]==0.115.12")
    .pip_install("pillow==11.1.0")
    .env({"AV_LOGO": os.environ.get("AV_LOGO", "1"),  # "0" at deploy time turns the burned-in logo off
          "AV_LOGO_ALPHA": os.environ.get("AV_LOGO_ALPHA", "0.55"),  # logo opacity, set at deploy time
          "AV_LOGO_HEIGHT_1080": os.environ.get("AV_LOGO_HEIGHT_1080", "75"),  # logo px tall at 1080p
          "AV_LOGO_POS": os.environ.get("AV_LOGO_POS", "top-right")})  # top-left | top-right
    .add_local_file(str(HERE / "inputs/brand/enara-logo.png"), "/root/inputs/brand/enara-logo.png")
    .add_local_file(str(HERE / "inputs/teacher_m2_portrait_sq.png"), "/root/inputs/teacher_m2_portrait_sq.png")
    .add_local_file(str(HERE / "inputs/demo_m2_v2.wav"), "/root/inputs/demo_m2_v2.wav")
)
AV_EXPR = {
    "enc": {"smile": 0.5},
    "praise": {"mead": {"happy/level_3": 0.7, "surprised/level_3": 0.3}},
    "curious": {"mead": {"surprised/level_3": 0.6}},
    "focus": {"mead": {"angry/level_1": 0.9}},
    "empathy": {"mead": {"sad/level_1": 1.0}},
}
AV_OUT = int(SPEECH_S * AV_FPS) + 10  # fade to the idle loop 0.4 s into the silent tail
# session mode: the teacher stays in the room; commands arrive on a queue (one partition per room)
cmdq = modal.Queue.from_name("avatar-live-cmd", create_if_missing=True)
AV_CHUNK, AV_WIN = 3200, 6480  # 16 kHz samples: 200 ms of video per chunk; the model reads 405 ms (200 ms look-ahead)
AV_DELAY = 0.35  # seconds between generating a chunk and showing it
AV_IDLE_END, AV_MAX_S = 120.0, 600.0  # the session ends after 2 quiet minutes, or 10 minutes in total (cost cap)

# The official logo burned into every frame on the server, before LiveKit, so it is part of the video wherever the
# stream is shown. AV_LOGO_POS corner (default top-right), AV_LOGO_HEIGHT_1080 px tall at 1080p (default 75; demo 110 px at 48/40, offsets scale),
# opacity AV_LOGO_ALPHA (default 0.55; the demo used 0.92), scaled by the stream height. Pre-blended once (alpha and alpha*colour per I420 plane); per frame one
# integer blend on the logo's box only.
LOGO_PNG = "/root/inputs/brand/enara-logo.png"
def _logo_alpha() -> float:
    try:
        return min(1.0, max(0.05, float(os.environ.get("AV_LOGO_ALPHA", "0.55"))))
    except ValueError:
        return 0.55


def _logo_h() -> float:
    try:
        return min(200.0, max(30.0, float(os.environ.get("AV_LOGO_HEIGHT_1080", "75"))))
    except ValueError:
        return 75.0


# the demo's 110 px logo sat 48 px from the left and 40 px from the top; the offsets keep that ratio to the height
# (x is the side margin: from the left edge for top-left, from the right edge for top-right)
LOGO_REF = {"h": _logo_h(), "x": 48 * _logo_h() / 110, "y": 40 * _logo_h() / 110, "opacity": _logo_alpha(),
            "ref_h": 1080, "pos": "top-left" if os.environ.get("AV_LOGO_POS", "top-right") == "top-left" else "top-right"}


class LogoI420:
    def __init__(self, png: str, w: int, h: int, ref: dict = LOGO_REF):
        import numpy as np
        from PIL import Image

        s = h / ref["ref_h"]
        ev = lambda v: max(2, int(round(v / 2)) * 2)  # even sizes and offsets keep the 2x2 chroma blocks aligned
        im = Image.open(png).convert("RGBA")
        lh = ev(ref["h"] * s)
        lw = ev(im.width * lh / im.height)
        x0, y0 = ev(ref["x"] * s), ev(ref["y"] * s)
        if ref.get("pos", "top-right") == "top-right":
            x0 = w - lw - x0  # same margin from the right edge (all even, so chroma stays aligned)
        rgba = np.asarray(im.convert("RGBa").resize((lw, lh), Image.LANCZOS).convert("RGBA"), np.float32) / 255.0
        a = rgba[..., 3] * ref["opacity"]
        r, g, b = rgba[..., 0], rgba[..., 1], rgba[..., 2]
        yy = 16 + 219 * (0.299 * r + 0.587 * g + 0.114 * b)  # BT.601 limited range
        uu = 128 + 224 * (-0.168736 * r - 0.331264 * g + 0.5 * b)
        vv = 128 + 224 * (0.5 * r - 0.418688 * g - 0.081312 * b)
        half = lambda m: m.reshape(lh // 2, 2, lw // 2, 2).mean(axis=(1, 3))
        a2 = half(a)
        c2 = lambda c: half(c * a) / np.maximum(a2, 1e-6)  # colour under the averaged alpha
        self.boxes = []  # plane offset, plane width, top, left, box h, box w, (256 - alpha*256), colour*alpha*256 + 128
        for off, pw, ys, xs, al, col in ((0, w, y0, x0, a, yy),
                                        (w * h, w // 2, y0 // 2, x0 // 2, a2, c2(uu)),
                                        (w * h * 5 // 4, w // 2, y0 // 2, x0 // 2, a2, c2(vv))):
            a256 = np.round(al * 256).astype(np.uint16)
            self.boxes.append((off, pw, ys, xs, al.shape[0], al.shape[1], (256 - a256).astype(np.uint16),
                               (np.round(col * a256) + 128).astype(np.uint16)))
        self.size, self.pos, self.ms = (lw, lh), (x0, y0), []

    def __call__(self, frame) -> bytearray:
        import time

        import numpy as np

        t = time.perf_counter()
        out = bytearray(frame)
        buf = np.frombuffer(out, np.uint8)
        for off, pw, ys, xs, bh, bw, inv, pre in self.boxes:
            v = buf[off + ys * pw:off + (ys + bh) * pw].reshape(bh, pw)[:, xs:xs + bw]
            v[:] = (v * inv + pre) >> 8
        self.ms.append((time.perf_counter() - t) * 1000)
        return out

    def stats(self) -> dict:
        m = sorted(self.ms[-20000:]) or [0.0]
        return {"logo_frames": len(self.ms), "logo_ms_mean": round(sum(m) / len(m), 3),
                "logo_ms_p99": round(m[int(0.99 * (len(m) - 1))], 3), "logo_ms_max": round(m[-1], 3),
                "logo_size": list(self.size), "logo_pos": list(self.pos)}


AV_LIVE_RUNNER = r"""
import json, os, sys, time
out = os.fdopen(os.dup(1), "wb"); os.dup2(2, 1)  # frames go to the parent on the real stdout; prints go to stderr
from pathlib import Path
import cv2, numpy as np, soundfile as sf, torch
from avtr1_renderer.pipeline import Pipeline
from avtr1_renderer.types import Chunk, RenderOptions
import avtr1_renderer.components.liveportrait.motion_stitch as MS

portrait, dirs_json, presets, warm = sys.argv[1], sys.argv[2], json.loads(sys.argv[3]), sys.argv[4]
SR, FPS = 16000, 25
t = time.time()
im = cv2.imread(portrait)
h, w = im.shape[0] // 2 * 2, im.shape[1] // 2 * 2
pd = Path("/tmp/av_portraits"); pd.mkdir(exist_ok=True)
cv2.imwrite(str(pd / "teacher.png"), im[:h, :w])
pipe, reg = Pipeline.from_artifacts(avatar_ids=["teacher"], portraits_dir=pd, background_paths={}, out_size=(h, w))
av = reg["teacher"]
mg = pipe._motion_generator
win = (mg.chunk_size + mg.future_size) * mg.frame_len + mg.audio_shift
step = mg.chunk_size * mg.frame_len
DIRS = json.loads(Path(dirs_json).read_text()) if Path(dirs_json).exists() else {}
ZERO = torch.zeros((21, 3), dtype=torch.float32, device="cuda")
MOUTH, LO, HI, GATE = [6, 12, 14, 17, 19, 20], -0.01653, 0.00741, 0.3  # jaw-opening range measured on this portrait
if len(sys.argv) > 5:  # a factory character: its own jaw-opening range (measured by the factory's face_live step)
    _c = json.loads(sys.argv[5])
    LO, HI = float(_c.get("lo", LO)), float(_c.get("hi", HI))
EX = {"tl": None, "cur": ZERO, "n": 0}
_orig = MS._build_x_d_delta


def _delta_plus(motion, kp_info):
    d = _orig(motion, kp_info)
    if EX["tl"] is None:
        return d
    opening, offs = d[:, 19, 1], []
    for i in range(d.shape[0]):
        tgt = [x for f0, x in EX["tl"] if f0 <= EX["n"]][-1]
        EX["cur"] = EX["cur"] + (tgt - EX["cur"]) * 0.3
        offs.append(EX["cur"])
        EX["n"] += 1
    off = torch.stack(offs)
    off[:, 19, :] = 0
    g = GATE + (1.0 - GATE) * ((opening - LO) / (HI - LO)).clamp(0.0, 1.0)
    off[:, MOUTH, :] = off[:, MOUTH, :] * g[:, None, None]
    return d + off


MS._build_x_d_delta = _delta_plus


def target(ex):
    d = ZERO.clone()
    for i, c, k in ((20, 1, -0.01), (14, 1, -0.02), (17, 1, 0.0065), (17, 2, 0.003), (13, 1, -0.00275),
                    (16, 1, -0.00275), (3, 1, -0.0035), (7, 1, -0.0035)):
        d[i, c] += ex.get("smile", 0.0) * k
    for e, k in (ex.get("mead") or {}).items():
        if e in DIRS:
            d = d + k * torch.tensor(DIRS[e]["d"], dtype=torch.float32, device="cuda").view(21, 3)
    return d


TG = {k: target(v) for k, v in presets.items()}
OPT = RenderOptions(pixel_format="yuv_i420", bg_id="transparent", stream_frames=True)


def run(wav, expr, speech_s, send):
    a, sr = sf.read(wav, dtype="float32", always_2d=True)
    a = a.mean(axis=1)
    n = max(1, (len(a) + step - 1) // step)
    sil = np.zeros(win, np.float32)
    EX.update(tl=[(0, TG[expr]), (int(speech_s * FPS), ZERO)] if expr in TG else None, cur=ZERO, n=0)
    state, ms = None, []
    for i in range(n):
        x = a[i * step:i * step + win]
        x = np.pad(x, (0, win - len(x))) if len(x) < win else x
        t0 = time.time()
        state, it = pipe.process_chunk(av, Chunk(audio_speech=x, audio_listen=sil), state, OPT)
        fr = [f.data.tobytes() for f in it]
        ms.append(round((time.time() - t0) * 1000))
        if send:
            out.write(f"CH {len(fr)}\n".encode()); out.write(b"".join(fr)); out.flush()
    return ms


print("loaded", round(time.time() - t, 1), "warmup", run(warm, "enc", 2.0, False), flush=True)
out.write(b"READY\n"); out.flush()
# Two kinds of request on stdin (one JSON line each):
#   {"wav": ...}                      one whole utterance (old per-sentence mode)
#   {"chunk": 1, "expr": name, "reset": bool} followed by `win` float32 samples: ONE 5-frame chunk of a continuous
#   stream. The motion state is kept between chunks, so silence and speech are one unbroken video.
inp = sys.stdin.buffer
SIL = np.zeros(win, np.float32)
sstate = None
while True:
    line = inp.readline()
    if not line:
        break
    job = json.loads(line)
    if job.get("chunk"):
        x = np.frombuffer(inp.read(win * 4), np.float32)
        if job.get("reset"):
            sstate = None
            EX.update(tl=[(0, ZERO)], cur=ZERO, n=0)
        EX["tl"] = [(0, TG.get(job.get("expr"), ZERO))]  # the target of this chunk; the 30% per frame ramp smooths it
        sstate, it = pipe.process_chunk(av, Chunk(audio_speech=x, audio_listen=SIL), sstate, OPT)
        fr = [f.data.tobytes() for f in it]
        out.write(f"CH {len(fr)}\n".encode()); out.write(b"".join(fr)); out.flush()
        continue
    ms = run(job["wav"], job.get("expr", "default"), job.get("speech_s", 8.0), True)
    out.write(("END " + json.dumps(ms) + "\n").encode()); out.flush()
"""


CHAR_INDEX = "/work/chars/index.json"  # the character factory's registry (modal_factory.py)


def published_character(cid: str):
    """The live data of a PUBLISHED factory character, or None. Reads the registry fresh from the volume."""
    import json
    import re

    if not re.fullmatch(r"c_[0-9a-f]{12}", cid or ""):
        return None
    try:
        work.reload()
    except Exception:  # noqa: BLE001  (open files: the last committed state is still readable)
        pass
    try:
        rows = json.loads(Path(CHAR_INDEX).read_text()).get("characters", [])
    except Exception:  # noqa: BLE001
        return None
    for r in rows:
        if r.get("id") == cid and r.get("published") and (r.get("live") or {}).get("portrait"):
            lv = r["live"]
            if Path(lv["portrait"]).exists():
                return lv
    return None


@app.cls(image=av_live, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=900, scaledown_window=120,
         max_containers=1)
class TeacherAV:
    @modal.enter()
    def load(self):
        import json
        import subprocess
        import time

        t = time.time()
        Path("/tmp/av_live_runner.py").write_text(AV_LIVE_RUNNER)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", "0.5", "-t", "3", "-i", "/root/inputs/demo_m2_v2.wav",
                        "-ac", "1", "-ar", "16000", "/tmp/warm.wav"], check=True)
        self.p, self.char = None, None
        self._start("", None)
        print("AV LIVE ready in", round(time.time() - t, 1), "s", flush=True)
        self.logo = None
        if os.environ.get("AV_LOGO", "1") != "0":
            try:  # never let the logo stop the teacher from starting
                self.logo = LogoI420(LOGO_PNG, AV_W, AV_H)
            except Exception as e:  # noqa: BLE001
                print("logo off:", type(e).__name__, e, flush=True)
        self.brand = self.logo or (lambda f: f)

    def _start(self, cid, ch):
        """(Re)start the model child on a portrait: the current teacher (cid "") or a published factory character."""
        import json
        import subprocess

        if self.p is not None:
            try:
                self.p.stdin.close()
                self.p.wait(timeout=10)
            except Exception:  # noqa: BLE001
                self.p.kill()
        args = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "/tmp/av_live_runner.py",
                ch["portrait"] if ch else "/root/inputs/teacher_m2_portrait_sq.png", "/work/avtr1/expr_dirs.json",
                json.dumps(AV_EXPR), "/tmp/warm.wav"] + ([json.dumps({"lo": ch["lo"], "hi": ch["hi"]})] if ch else [])
        self.p = subprocess.Popen(args, cwd="/opt/avtr1", stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        while True:  # anything the launcher itself prints before the model is up is skipped
            line = self.p.stdout.readline()
            if not line:
                raise RuntimeError("model did not start")
            if line.strip() == b"READY":
                break
        self.char = cid

    def _use(self, cid):
        """Switch to a character before a session. Only published factory characters; "" = the current teacher."""
        import time

        ch = None
        if cid:
            ch = published_character(cid)
            if ch is None:
                return None
        if cid != self.char:
            t = time.time()
            self._start(cid, ch)
            print("AV LIVE switched to", cid or "default", "in", round(time.time() - t, 1), "s", flush=True)
        return ch or {}

    def _chunk(self, x, expr, reset):  # one 200 ms chunk through the child (about 70 ms), logo burned in
        import json

        import numpy as np

        fb = AV_W * AV_H * 3 // 2
        self.p.stdin.write((json.dumps({"chunk": 1, "expr": expr, "reset": reset}) + "\n").encode())
        self.p.stdin.write(x.astype(np.float32).tobytes())
        self.p.stdin.flush()
        h = self.p.stdout.readline().split()
        buf = self.p.stdout.read(int(h[1]) * fb)
        return [self.brand(buf[k:k + fb]) for k in range(0, len(buf), fb)]

    @modal.method()
    def logo_test(self, secs: float = 10.0, expr: str = "praise") -> dict:
        """Offline: the session's chunk path (speech, then silence) for `secs`, frames to an mp4; no LiveKit."""
        self._use("")
        import subprocess
        import time

        import numpy as np

        ff = ["ffmpeg", "-loglevel", "error", "-ss", "0.5", "-t", str(SPEECH_S), "-i", "/root/inputs/demo_m2_v2.wav",
              "-ac", "1"]
        sp16 = np.frombuffer(subprocess.run(ff + ["-ar", "16000", "-f", "f32le", "-"], capture_output=True).stdout,
                             np.float32)
        n = int(secs * 5)
        a = np.zeros(n * AV_CHUNK + AV_WIN, np.float32)
        a[AV_CHUNK * 2:AV_CHUNK * 2 + len(sp16)] = sp16[:len(a) - AV_CHUNK * 2]  # 0.4 s quiet, speech, quiet
        if self.logo:
            self.logo.ms.clear()
        frames, gen = [], []
        for k in range(n):
            t = time.time()
            frames += self._chunk(a[k * AV_CHUNK:k * AV_CHUNK + AV_WIN], expr if k >= 2 else "", k == 0)
            gen.append(round((time.time() - t) * 1000))
        raw = b"".join(bytes(f) for f in frames)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "-",
                        "/tmp/lt.wav"], input=(np.clip(a[:n * AV_CHUNK], -1, 1) * 32767).astype(np.int16).tobytes(),
                       check=True)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s",
                        f"{AV_W}x{AV_H}", "-r", str(AV_FPS), "-i", "-", "-i", "/tmp/lt.wav", "-c:v", "libx264", "-crf",
                        "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "/tmp/lt.mp4"], input=raw, check=True)
        stills = {}
        fb = AV_W * AV_H * 3 // 2
        for name, i in (("still_speaking", min(len(frames) - 1, 3 * AV_FPS)), ("still_idle", len(frames) - 1)):
            stills[name] = subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p",
                                           "-s", f"{AV_W}x{AV_H}", "-i", "-", "-frames:v", "1", "-f", "image2",
                                           "-c:v", "png", "-"], input=raw[i * fb:(i + 1) * fb],
                                          capture_output=True).stdout
        y = np.frombuffer(raw[:AV_W * AV_H], np.uint8)
        return {"frames": len(frames), "gen_ms_max": max(gen[2:] or [0]), "y_range_first_frame": [int(y.min()), int(y.max())],
                **(self.logo.stats() if self.logo else {"logo": "off"}),
                "mp4": Path("/tmp/lt.mp4").read_bytes(), **stills}

    @modal.method()
    async def session(self, token: str, room_name: str, character_id: str = "") -> dict:
        """The teacher joins once and stays: silence and speech are one continuous generated stream at 25 fps.
        character_id: a published factory character (optional; the default is the current teacher)."""
        import asyncio
        import json
        import subprocess
        import time

        import numpy as np
        from livekit import rtc

        t_in = time.time()
        loop0 = asyncio.get_running_loop()
        ch = await loop0.run_in_executor(None, self._use, character_id or "")
        if ch is None:
            print("AV_SESSION_JSON " + json.dumps({"error": "character not available", "character_id": character_id}),
                  flush=True)
            return {"error": "character not available"}
        src, t0s = (ch["demo_wav"], 0.4) if ch.get("demo_wav") else ("/root/inputs/demo_m2_v2.wav", 0.5)
        ff = ["ffmpeg", "-loglevel", "error", "-ss", str(t0s), "-t", str(SPEECH_S), "-i", src, "-ac", "1"]
        sp16 = np.frombuffer(subprocess.run(ff + ["-ar", "16000", "-f", "f32le", "-"], capture_output=True).stdout,
                             np.float32)
        sp48 = np.frombuffer(subprocess.run(ff + ["-ar", str(SR), "-f", "s16le", "-"], capture_output=True).stdout,
                             np.int16)
        loop = asyncio.get_running_loop()
        fb = AV_W * AV_H * 3 // 2

        step = self._chunk

        def seg(arr, start, a, b, dtype):  # stream samples [a, b): `arr` placed at `start`, silence elsewhere
            o = np.zeros(b - a, dtype)
            if arr is not None:
                lo, hi = max(a, start), min(b, start + len(arr))
                if hi > lo:
                    o[lo - a:hi - a] = arr[lo - start:hi - start]
            return o

        room = rtc.Room()
        await room.connect(LK_URL, token)
        t_conn = time.time()
        vs, asrc = rtc.VideoSource(AV_W, AV_H), rtc.AudioSource(SR, 1)
        vt = rtc.LocalVideoTrack.create_video_track("teacher-video", vs)
        at = rtc.LocalAudioTrack.create_audio_track("teacher-audio", asrc)
        lp = room.local_participant
        await lp.publish_track(vt, rtc.TrackPublishOptions(
            source=rtc.TrackSource.SOURCE_CAMERA, simulcast=False,
            video_encoding=rtc.VideoEncoding(max_framerate=AV_FPS, max_bitrate=2_500_000)))
        await lp.publish_track(at, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))

        cmds, stop = [], False

        async def poll():  # commands from the web endpoint
            while not stop:
                try:
                    got = await cmdq.get_many.aio(8, block=False, partition=room_name)
                except Exception:  # noqa: BLE001
                    got = []
                cmds.extend(got or [])
                await asyncio.sleep(0.12)

        pq: asyncio.Queue = asyncio.Queue()
        st = {"late": 0, "late_max_ms": 0, "chunks": 0, "gen_ms_max": 0, "says": 0, "say_lag_ms": []}

        async def publish():  # each chunk: 200 ms of audio + 5 frames, at their own times
            while True:
                item = await pq.get()
                if item is None:
                    return
                tk, frames, pcm = item
                d = tk - time.time()
                if d > 0:
                    await asyncio.sleep(d)
                elif d < -0.04:
                    st["late"] += 1; st["late_max_ms"] = max(st["late_max_ms"], round(-d * 1000))
                asyncio.ensure_future(asrc.capture_frame(rtc.AudioFrame(pcm.tobytes(), SR, 1, len(pcm))))
                for j, f in enumerate(frames):
                    d = tk + j / AV_FPS - time.time()
                    if d > 0:
                        await asyncio.sleep(d)
                    vs.capture_frame(rtc.VideoFrame(AV_W, AV_H, rtc.VideoBufferType.I420, f))

        tp, tpub = asyncio.ensure_future(poll()), asyncio.ensure_future(publish())
        t0, k, sp_start, sp_expr, last_cmd, why = time.time(), 0, None, "", time.time(), "idle"
        while True:
            d = t0 + k * 0.2 - time.time()
            if d > 0:
                await asyncio.sleep(d)
            now = time.time()
            if now - t0 > AV_MAX_S:
                why = "max"
                break
            if now - last_cmd > AV_IDLE_END and sp_start is None:
                break
            if sp_start is not None and k * AV_CHUNK >= sp_start + len(sp16):  # the sentence is over
                sp_start, sp_expr = None, ""
                await lp.publish_data(json.dumps({"t": "say", "on": False}).encode(), reliable=True)
            if cmds and sp_start is None:
                c = cmds.pop(0)
                cmds.clear()
                if c.get("stop"):
                    why = "stop"
                    break
                sp_start, sp_expr, last_cmd = k * AV_CHUNK, c.get("expr", ""), now
                st["says"] += 1
                st["say_lag_ms"].append(round((now - c.get("t", now)) * 1000))
                await lp.publish_data(json.dumps({"t": "say", "on": True, "expr": sp_expr}).encode(), reliable=True)
            a = k * AV_CHUNK
            tg = time.time()
            frames = await loop.run_in_executor(None, step, seg(sp16 if sp_start is not None else None, sp_start or 0,
                                                                a, a + AV_WIN, np.float32), sp_expr, k == 0)
            st["gen_ms_max"] = max(st["gen_ms_max"], round((time.time() - tg) * 1000)) if k > 2 else 0
            pcm = seg(sp48 if sp_start is not None else None, (sp_start or 0) * 3, a * 3, (a + AV_CHUNK) * 3, np.int16)
            pq.put_nowait((t0 + AV_DELAY + k * 0.2, frames, pcm))
            k += 1
        stop = True
        pq.put_nowait(None)
        await tpub
        tp.cancel()
        await asyncio.sleep(0.2)
        await room.disconnect()
        res = {"connect_s": round(t_conn - t_in, 2), "first_chunk_s": round(t0 - t_in, 2), "on_air_s": round(k * 0.2, 1),
               "end": why, **st, "chunks": k, "character": character_id or "default",
               **(self.logo.stats() if self.logo else {"logo": "off"})}
        print("AV_SESSION_JSON " + json.dumps(res), flush=True)
        return res

    @modal.method()
    async def speak(self, token: str, expr: str = "default") -> dict:
        import asyncio
        import json
        import subprocess
        import time

        import numpy as np
        from livekit import rtc

        self._use("")  # per-sentence mode: the current teacher
        t_in = time.time()
        ff = ["ffmpeg", "-loglevel", "error", "-y", "-ss", "0.5", "-t", str(SPEECH_S), "-i", "/root/inputs/demo_m2_v2.wav",
              "-ac", "1", "-af", f"apad=pad_dur={TAIL_S}"]
        subprocess.run(ff + ["-ar", "16000", "/tmp/u.wav"], check=True)
        pcm = np.frombuffer(subprocess.run(ff + ["-ar", str(SR), "-f", "s16le", "-"], capture_output=True).stdout, np.int16)
        q: asyncio.Queue = asyncio.Queue()
        loop = asyncio.get_running_loop()
        fb = AV_W * AV_H * 3 // 2  # one I420 frame

        def reader():  # blocking pipe reads in a thread; one queue item per frame, "end" at the end
            self.p.stdin.write((json.dumps({"wav": "/tmp/u.wav", "expr": expr, "speech_s": SPEECH_S}) + "\n").encode())
            self.p.stdin.flush()
            while True:
                h = self.p.stdout.readline().split(None, 1)
                if not h or h[0] == b"END":
                    loop.call_soon_threadsafe(q.put_nowait, ("end", json.loads(h[1]) if h else [], time.time()))
                    return
                buf, now = self.p.stdout.read(int(h[1]) * fb), time.time()
                for k in range(0, len(buf), fb):
                    loop.call_soon_threadsafe(q.put_nowait, ("f", self.brand(buf[k:k + fb]), now))

        rd = loop.run_in_executor(None, reader)
        room = rtc.Room()
        await room.connect(LK_URL, token)
        t_conn = time.time()
        vs, asrc = rtc.VideoSource(AV_W, AV_H), rtc.AudioSource(SR, 1)
        vt = rtc.LocalVideoTrack.create_video_track("teacher-video", vs)
        at = rtc.LocalAudioTrack.create_audio_track("teacher-audio", asrc)
        lp = room.local_participant
        await lp.publish_track(vt, rtc.TrackPublishOptions(
            source=rtc.TrackSource.SOURCE_CAMERA, simulcast=False,
            video_encoding=rtc.VideoEncoding(max_framerate=AV_FPS, max_bitrate=2_500_000)))
        await lp.publish_track(at, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
        kind, first, t_first = await q.get()  # first generated frame
        vs.capture_frame(rtc.VideoFrame(AV_W, AV_H, rtc.VideoBufferType.I420, first))
        await asyncio.sleep(max(0.35, 0.6 - (time.time() - t_conn)))  # small buffer + time for the page to subscribe
        t0 = time.time()
        st = {"late": 0, "late_max_ms": 0, "sent": 0, "chunk_ms": []}

        async def video():
            i, told, f = 0, False, first
            while True:
                d = t0 + i / AV_FPS - time.time()
                if d > 0:
                    await asyncio.sleep(d)
                elif d < -0.03:
                    st["late"] += 1; st["late_max_ms"] = max(st["late_max_ms"], round(-d * 1000))
                if i <= AV_OUT + 8:
                    vs.capture_frame(rtc.VideoFrame(AV_W, AV_H, rtc.VideoBufferType.I420, f)); st["sent"] += 1
                if not told and i >= AV_OUT - int(LEAD * AV_FPS):
                    told = True
                    await lp.publish_data(json.dumps({"t": "land", "at": LEAD, "lead": LEAD}).encode(), reliable=True)
                kind, f, _ = await q.get()
                if kind == "end":
                    st["chunk_ms"] = f
                    return
                i += 1

        async def audio():
            n = SR // 50
            for i in range(0, min(len(pcm), int((AV_OUT + 8) / AV_FPS * SR)) - n + 1, n):
                await asrc.capture_frame(rtc.AudioFrame(pcm[i:i + n].tobytes(), SR, 1, n))
            await asrc.wait_for_playout()

        await asyncio.gather(video(), audio())
        await rd
        await asyncio.sleep(0.3)
        await room.disconnect()
        cm = st.pop("chunk_ms")
        res = {"first_frame_s": round(t_first - t_in, 2), "connect_s": round(t_conn - t_in, 2),
               "start_play_s": round(t0 - t_in, 2), "expr": expr, **st, "chunks": len(cm),
               "chunk_ms_first": cm[:1], "chunk_ms_max_rest": max(cm[1:] or [0]),
               **(self.logo.stats() if self.logo else {"logo": "off"})}
        print("AV_LIVE_JSON " + json.dumps(res), flush=True)
        return res


@app.function(image=img, cpu=0.25, max_containers=2, volumes={"/work": work})
@modal.fastapi_endpoint(method="POST")
def speak(body: dict) -> dict:
    tok = str(body.get("token", ""))
    if not 20 < len(tok) < 2000:
        return {"ok": False}
    clip = str(body.get("clip", "1"))
    if clip == "avs":  # AVTR-1 session: the teacher joins the room and stays
        cid = str(body.get("character_id") or "")[:40]
        if cid and published_character(cid) is None:  # only published factory characters
            return {"ok": False, "why": "character not available"}
        TeacherAV().session.spawn(tok, str(body.get("room", ""))[:40], cid)
        return {"ok": True, "mode": "session", "character": cid or "default"}
    if clip.startswith("avx"):  # say one sentence in the running session; "avx:praise" picks the expression
        import time
        ex = clip.partition(":")[2]
        cmdq.put({"expr": ex if ex in AV_EXPR else "", "stop": ex == "stop", "t": time.time()},
                 partition=str(body.get("room", ""))[:40])
        return {"ok": True, "mode": "say"}
    if clip.startswith("av"):  # AVTR-1 on the GPU; "av:praise" picks the expression
        ex = clip.partition(":")[2]
        TeacherAV().speak.spawn(tok, ex if ex in AV_EXPR else "default")
        return {"ok": True, "mode": "av"}
    if clip.startswith("live"):  # the real model on the GPU; "live:smile" picks the expression
        ex = clip.partition(":")[2]
        Teacher().speak.spawn(tok, ex if ex in EXPR else "default")
        return {"ok": True, "mode": "live"}
    speak_clip.spawn(tok, str(body.get("clip", "1"))[:16])
    return {"ok": True, "mode": "clip"}


@app.local_entrypoint()
def logo_test(out: str = "out", secs: float = 10.0):
    """Offline logo check through the live chunk path (ephemeral app; the deployed app is not touched)."""
    import json

    r = TeacherAV().logo_test.remote(secs)
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    for k in ("mp4", "still_speaking", "still_idle"):
        (od / (f"logo_test_{secs:g}s.mp4" if k == "mp4" else f"logo_{k}.png")).write_bytes(r.pop(k))
    (od / "logo_test.json").write_text(json.dumps(r, indent=1))
    print("LOGO_TEST_JSON " + json.dumps(r))



@app.function(image=img, cpu=1, memory=2048, timeout=900)
async def av_watch(site: str, character_id: str = "") -> dict:
    """A real viewer of the live stream: joins through the public test page's gateway (subscribe-only token), starts
    a session (optionally with a factory character), takes screenshots of the received video while idle and while
    speaking, then stops the session. Returns PNGs + timings. No secret is used or printed."""
    import asyncio
    import json
    import subprocess
    import time
    import urllib.request

    from livekit import rtc

    j = json.load(urllib.request.urlopen(site + "/api/join", timeout=20))
    room_name = j["room"]

    def say(clip):
        body = {"room": room_name, "clip": clip}
        if character_id and clip == "avs":
            body["character_id"] = character_id
        rq = urllib.request.Request(site + "/api/speak", data=json.dumps(body).encode(),
                                    headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(rq, timeout=30) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            return {"ok": False, "http": e.code}

    room, latest, got, shots, res = rtc.Room(), {}, asyncio.Event(), {}, {"room": room_name}

    async def reader(track):
        async for ev in rtc.VideoStream(track):
            latest["f"], latest["n"] = ev.frame, latest.get("n", 0) + 1
            got.set()

    @room.on("track_subscribed")
    def _on(track, pub, participant):
        if track.kind == rtc.TrackKind.KIND_VIDEO:
            asyncio.ensure_future(reader(track))

    def snap(label):
        f = latest["f"].convert(rtc.VideoBufferType.RGBA)
        shots[label] = subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s",
                                       f"{f.width}x{f.height}", "-i", "-", "-frames:v", "1", "-f", "image2", "-c:v",
                                       "png", "-"], input=bytes(f.data), capture_output=True).stdout
        res.setdefault("frames_at", {})[label] = latest["n"]
        res["size"] = [f.width, f.height]

    await room.connect(j["url"], j["token"])
    t0 = time.time()
    res["start"] = await asyncio.to_thread(say, "avs")
    try:
        await asyncio.wait_for(got.wait(), 420)
    except asyncio.TimeoutError:
        res["error"] = "no video within 420 s"
        await room.disconnect()
        return {"res": res, "shots": shots}
    res["first_video_s"] = round(time.time() - t0, 1)
    await asyncio.sleep(4)
    snap("idle")
    res["say"] = await asyncio.to_thread(say, "avx:praise")
    for k in (1, 2, 3):
        await asyncio.sleep(1.5)
        snap(f"speaking_{k}")
    await asyncio.sleep(8)
    res["stop"] = await asyncio.to_thread(say, "avx:stop")
    await asyncio.sleep(3)
    res["frames_total"] = latest.get("n", 0)
    await room.disconnect()
    return {"res": res, "shots": shots}


@app.local_entrypoint()
def watch(out: str = "out", character_id: str = "", site: str = "https://avatar.84-13-140-120.sslip.io"):
    """Live stream screenshot test (ephemeral app; it only watches what the deployed app streams)."""
    import json

    r = av_watch.remote(site, character_id)
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    tag = character_id or "default"
    for k, b in r["shots"].items():
        (od / f"stream_{tag}_{k}.png").write_bytes(b)
    (od / f"stream_{tag}.json").write_text(json.dumps(r["res"], indent=1))
    print("AV_WATCH_JSON " + json.dumps(r["res"]))
