"""Live avatar worker on Modal (deployed app "avatar-live").

Step 2a: transport only. The gateway on the owner's server POSTs a short-lived publish-only LiveKit token; the worker
joins that room and plays a recorded clip as real-time video + audio tracks. No GPU yet. The LiveKit address is fixed
here, so a caller can only make the worker talk to the owner's LiveKit with a token minted by the owner's gateway.
"""
from pathlib import Path

import modal

app = modal.App("avatar-live")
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


@app.function(image=img, cpu=0.25, max_containers=2)
@modal.fastapi_endpoint(method="POST")
def speak(body: dict) -> dict:
    tok = str(body.get("token", ""))
    if not 20 < len(tok) < 2000:
        return {"ok": False}
    clip = str(body.get("clip", "1"))
    if clip.startswith("live"):  # the real model on the GPU; "live:smile" picks the expression
        ex = clip.partition(":")[2]
        Teacher().speak.spawn(tok, ex if ex in EXPR else "default")
        return {"ok": True, "mode": "live"}
    speak_clip.spawn(tok, str(body.get("clip", "1"))[:16])
    return {"ok": True, "mode": "clip"}
