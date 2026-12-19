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

# 6 Dec card-load test (owner): AV_LOAD=1 only in the separate test app avatar-live-load (N lessons on one card);
# unset everywhere else, so the production apps' images and classes are unchanged
AV_LOAD = os.environ.get("AV_LOAD", "0") == "1"
AV_LOAD_SLOTS = int(os.environ.get("AV_LOAD_SLOTS", "12"))
AV_LOAD_SHARED = os.environ.get("AV_LOAD_SHARED", "0") == "1"  # multi-lesson card: one model process for all slots
# 6 Dec owner (card voice test): the card-load test app can also run VoxCPM2 (and the listener) on the same card;
# test app only (AV_LOAD=1), never production
AV_LOAD_TTS = AV_LOAD and os.environ.get("AV_LOAD_TTS", "0") == "1"
AV_LOAD_STT = AV_LOAD and os.environ.get("AV_LOAD_STT", "0") == "1"
# 6 Dec owner (full-stack card test, app enara-fullstack-card only): the tutor brain (Gemma 4 31B, the same 4-bit model and
# vLLM as the app tutor-gemma) in the same container; AV_LOAD_LLM_UTIL = its share of the card's memory
AV_LOAD_LLM = AV_LOAD and os.environ.get("AV_LOAD_LLM", "0") == "1"
# split design (brain on its own card): no vLLM here; the saved real ENARA replies are replayed with a fixed brain delay
AV_LOAD_LLM_REPLAY = AV_LOAD_LLM and os.environ.get("AV_LOAD_LLM_REPLAY", "0") == "1"
AV_LOAD_LLM_DELAY_MS = int(os.environ.get("AV_LOAD_LLM_DELAY_MS", "650"))
# the voice speed-up (claude/lms-voice-cost): batched VoxCPM2 (nano-vllm-voxcpm, LoRA e1_s1400 folded in), same HTTP API
AV_LOAD_TTS_NANO = AV_LOAD_TTS and os.environ.get("AV_LOAD_TTS_NANO", "0") == "1"
# the card type of the test app (owner, 6 Dec: "why not a bigger card?"); its TensorRT engines are in /work/avtr1/<card>
AV_LOAD_GPU = os.environ.get("AV_LOAD_GPU", "L40S") if AV_LOAD else "L40S"
AV_LOAD_CPU, AV_LOAD_MEM = float(os.environ.get("AV_LOAD_CPU", "16")), int(os.environ.get("AV_LOAD_MEM", "65536"))
AV_LOAD_SCALEDOWN = int(os.environ.get("AV_LOAD_SCALEDOWN", "120"))
_LOAD_ENV = ({"AV_LOAD": "1", "AV_LOAD_SLOTS": str(AV_LOAD_SLOTS), "AV_LOAD_SHARED": "1" if AV_LOAD_SHARED else "0",
              "AV_LOAD_CPU": str(AV_LOAD_CPU), "AV_LOAD_MEM": str(AV_LOAD_MEM),
              "AV_LOAD_SCALEDOWN": str(AV_LOAD_SCALEDOWN),
              "AV_SPAN": os.environ.get("AV_SPAN", "1"), "AV_FPS_OUT": os.environ.get("AV_FPS_OUT", "25"),
              "AV_LOAD_PROFILE": os.environ.get("AV_LOAD_PROFILE", "0"),
              "AV_IDLE_CACHE": os.environ.get("AV_IDLE_CACHE", "0"), "AV_BATCH": os.environ.get("AV_BATCH", "0"),
              **({"AV_LOAD_TTS": "1"} if os.environ.get("AV_LOAD_TTS") == "1" else {}),
              **({"AV_LOAD_STT": "1"} if os.environ.get("AV_LOAD_STT") == "1" else {}),
              **({k_: os.environ[k_] for k_ in ("AV_LOAD_TTS_NANO", "AV_LOAD_TTS_NANO_UTIL", "AV_LOAD_TTS_NANO_SEQS")
                  if os.environ.get(k_)}),
              **({"AV_LOAD_LLM": "1", "AV_LOAD_LLM_UTIL": os.environ.get("AV_LOAD_LLM_UTIL", "0.45"),
                  "AV_LOAD_LLM_REPLAY": os.environ.get("AV_LOAD_LLM_REPLAY", "0"),
                  "AV_LOAD_LLM_ATTN": os.environ.get("AV_LOAD_LLM_ATTN", ""),
                  "AV_LOAD_LLM_DELAY_MS": os.environ.get("AV_LOAD_LLM_DELAY_MS", "650")}
                 if os.environ.get("AV_LOAD_LLM") == "1" else {}),
              **({"AV_LOAD_STT_ARGS": os.environ["AV_LOAD_STT_ARGS"]} if os.environ.get("AV_LOAD_STT_ARGS") else {}),
              **({"AV_LOAD_STT_FILE": os.environ["AV_LOAD_STT_FILE"]} if os.environ.get("AV_LOAD_STT_FILE") else {}),
              **({"AV_LOAD_GPU": AV_LOAD_GPU} if AV_LOAD_GPU != "L40S" else {})} if AV_LOAD else {})
# 6 Dec owner (PLAN_3_PER_CARD): AV_PER_CARD lessons share ONE card (one model process, models + gesture clips loaded
# once), all at AV_FPS_OUT 20 with SPAN off; AV_CARDS cards at most, so seats = AV_CARDS x AV_PER_CARD. AV_PER_CARD=1
# (the default) is today's worker exactly: one lesson per container, 25 fps, SPAN on (the rollback is this one setting).
AV_PER_CARD = 1 if AV_LOAD else max(1, int(os.environ.get("AV_PER_CARD", "1")))
AV_CARDS = max(1, int(os.environ.get("AV_CARDS", "3")))
_CARD_ENV = ({"AV_PER_CARD": str(AV_PER_CARD), "AV_CARDS": str(AV_CARDS), "AV_SPAN": os.environ.get("AV_SPAN", "0"),
              "AV_FPS_OUT": os.environ.get("AV_FPS_OUT", "20"), "AV_IDLE_CACHE": os.environ.get("AV_IDLE_CACHE", "0"),
              "AV_BATCH": os.environ.get("AV_BATCH", "0")} if AV_PER_CARD > 1 else {})
# 7 Dec owner GO (PLAN_MUSETALK_LIVE): the half-body card's model child. "musetalk" = MuseTalk 1.5 (avatar-hybrid/
# musetalk_live.py: fast TAESD decoder, every lesson of the card in one GPU step, brows from speech + expression) for
# the default teacher, which has MuseTalk materials; any other teacher, or a MuseTalk child that does not start, gets
# today's child. "liveportrait" (the default here) = today's LivePortrait + SPADE child exactly: the rollback.
AV_RENDERER = os.environ.get("AV_RENDERER", "liveportrait")
AV_MT = AV_RENDERER == "musetalk"
MT_REV = "c7513c27150a86d8c11222a5058940269fd06196"  # MuseTalk, the commit the light test used
MT_DIR = "/mtw"  # volume avatar-light-musetalk (read only): weights /mtw/musetalk/models, TAESD /mtw/hf, materials /mtw/mat
MT_VOLS = {MT_DIR: modal.Volume.from_name("avatar-light-musetalk").read_only()} if AV_MT else {}
AV_CARD_CPU = float(os.environ.get("AV_CARD_CPU", "8"))  # the multi-lesson card's CPU cores (LiveKit encodes every lesson)

img = (modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg")
       .pip_install("livekit==1.3.0", "numpy==2.2.6", "fastapi[standard]==0.115.12"))
img = (img.env({**_LOAD_ENV, **_CARD_ENV}) if (AV_LOAD or _CARD_ENV) else img).add_local_file(str(Path(__file__).parent / "server/site/speech2.mp4"),
                                                               "/root/clip1.mp4")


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
AV_STORE = f"/work/avtr1/{AV_LOAD_GPU}"  # weights + TensorRT engines for the card (L40S: the avtr stage of modal_hybrid.py)
def _mt_venv(im):  # AV_RENDERER=musetalk: MuseTalk 1.5 in its own venv (the light test's exact pins, Python 3.11)
    if not AV_MT:
        return im
    return im.run_commands(
        "python3 -m pip install -q uv==0.5.11 && uv venv -q --python-preference only-managed -p 3.11 /opt/mt && "
        "VIRTUAL_ENV=/opt/mt uv pip install -q --index-url https://download.pytorch.org/whl/cu121 torch==2.4.1 torchvision==0.19.1 && "
        "VIRTUAL_ENV=/opt/mt uv pip install -q diffusers==0.30.2 transformers==4.39.2 accelerate==0.28.0 huggingface_hub==0.30.2 "
        "numpy==1.26.4 opencv-python-headless==4.10.0.84 librosa==0.11.0 soundfile==0.12.1 einops==0.8.1 omegaconf==2.3.0 "
        "scipy==1.13.1 Pillow==10.4.0 && "
        f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && git checkout -q {MT_REV} && "
        "HF_HOME=/tmp/mthf /opt/mt/bin/python -c 'import torch, diffusers, transformers; print(torch.__version__, diffusers.__version__)' && "
        # /work is the volume's mount point: the image must leave it empty, else no container starts ("cannot mount
        # volume on non-empty path", 7 Dec run 2: the transformers import had written /work/hf)
        "rm -rf /tmp/mthf /work && mkdir -p /work",
        # 7 Dec owner GO (scale): TensorRT fp16 for the UNet + decoder (AV_MT_TRT=1 only); /work left empty again
        *(["VIRTUAL_ENV=/opt/mt uv pip install -q tensorrt-cu12==10.3.0 tensorrt-cu12-bindings==10.3.0 "
           "tensorrt-cu12-libs==10.3.0 onnx==1.16.2 && "
           "(/opt/mt/bin/python -c 'import tensorrt; print(\"TRT\", tensorrt.__version__)' || echo 'TRT import needs the GPU') && "
           "rm -rf /work && mkdir -p /work"]
          if os.environ.get("AV_MT_TRT") == "1" else []))


def _voice_venvs(im):  # the card voice test only: VoxCPM2 (and the listener) in their own venvs, own torch
    if AV_LOAD_TTS:
        im = im.run_commands("python3 -m venv /opt/vox && /opt/vox/bin/pip install -q git+https://github.com/OpenBMB/VoxCPM@300e4260b509066151d623dc9c0aa922cf82232b soundfile==0.12.1",
                              "HF_HOME=/tmp/hfc /opt/vox/bin/python -c \"from huggingface_hub import snapshot_download as d; d('openbmb/VoxCPM2', revision='7936080b41163874f38610f46f438e2c0757f9fd', local_dir='/opt/voxcpm2')\" && rm -rf /tmp/hfc")
    if AV_LOAD_STT and (HERE / "cardtest/stt/requirements.txt").exists():
        im = (im.add_local_file(str(HERE / "cardtest/stt/requirements.txt"), "/opt/stt_req.txt", copy=True)
              # Meta Omnilingual (omnilingual-asr 0.2.0 needs Python 3.11: uv's own 3.11 in /opt/stt, own torch 2.8 cu128)
              .apt_install("build-essential", "zlib1g-dev", "libbz2-dev", "liblzma-dev")
              # kenlm compiles against Python.h: uv's own Python keeps its headers under its install folder
              # (a system 3.11 has no headers here, so uv's managed 3.11 only; CPATH from that Python's own sysconfig)
              .run_commands("python3 -m pip install -q uv==0.5.11 && uv venv -q --python-preference only-managed -p 3.11 /opt/stt && "
                            "export CPATH=$(/opt/stt/bin/python -c 'import sysconfig; print(sysconfig.get_paths()[\"include\"])') && "
                            "ls $CPATH/Python.h && "
                            "VIRTUAL_ENV=/opt/stt uv pip install -q -r /opt/stt_req.txt")
              .run_commands("HF_HOME=/opt/stt/hf FAIRSEQ2_CACHE_DIR=/opt/stt/fs2 XDG_CACHE_HOME=/opt/stt/cache /opt/stt/bin/python -c \"from "
                            "omnilingual_asr.models.inference.pipeline import ASRInferencePipeline as P; "
                            "P(model_card='omniASR_LLM_1B')\"", gpu="L40S")
              .add_local_file(str(HERE / "cardtest/stt/listen.py"), "/opt/stt/listen.py", copy=True))
    if AV_LOAD_LLM:  # the full-stack card test: vLLM 0.34.0 (as tutor-gemma) in its own venv; nvcc + headers for its JIT kernels
        im = im.run_commands(
            "apt-get update -q && apt-get install -y -q curl gcc g++ && curl -fsSL -o /tmp/k.deb "
            "https://developer.download.nvidia.com/compute/cuda/repos/debian12/x86_64/cuda-keyring_1.1-1_all.deb && "
            "dpkg -i /tmp/k.deb && apt-get update -q && apt-get install -y -q cuda-nvcc-12-9 cuda-cudart-dev-12-9 cuda-crt-12-9 "
            "cuda-nvrtc-dev-12-9 && rm -f /tmp/k.deb",
            "python3 -m venv /opt/llm && /opt/llm/bin/pip install -q vllm==0.34.0 hf_transfer==0.1.9 && "
            "/opt/llm/bin/python -c \"import importlib.metadata as m, importlib.util as u, glob; "
            "print('vllm', m.version('vllm'), 'torch', m.version('torch'), glob.glob('/opt/llm/lib/python3.12/site-packages/vllm/_C*'))\"")
    if AV_LOAD_TTS_NANO:  # the voice speed-up: nano-vllm-voxcpm at the voice agent's pins (own venv, uv's 3.11)
        im = im.run_commands(
            "python3 -m pip install -q uv==0.5.11 && uv venv -q --python-preference only-managed -p 3.11 /opt/voxnano && "
            "VIRTUAL_ENV=/opt/voxnano uv pip install -q torch==2.8.0 torchaudio==2.8.0 numpy==2.1.3 soundfile==0.13.1 "
            "safetensors==0.6.2 transformers==4.57.1 huggingface_hub==0.36.0 librosa==0.11.0 aiohttp==3.10.10 "
            "https://github.com/Dao-AILab/flash-attention/releases/download/v2.8.3/"
            "flash_attn-2.8.3+cu12torch2.8cxx11abiTRUE-cp311-cp311-linux_x86_64.whl "
            "'nano-vllm-voxcpm @ git+https://github.com/a710128/nanovllm-voxcpm@b839543f66a2d3f46550d551da266d9efbe612ac' "
            "&& /opt/voxnano/bin/python -c 'import importlib.metadata as m; print(m.version(\"nano-vllm-voxcpm\"), m.version(\"flash_attn\"))'")
    if AV_LOAD_LLM and not AV_LOAD_LLM_REPLAY:  # B200: FlashInfer's JIT kernels include cublasLt.h (late layer: the rest stays cached)
        im = im.run_commands("apt-get update -q && apt-get install -y -q libcublas-dev-12-9 && ls /usr/local/cuda/include/cublasLt.h")
    if AV_LOAD_TTS or AV_LOAD_STT or AV_LOAD_LLM:  # /work is the volume's mount point: the image must leave it empty (else no container starts)
        im = im.run_commands("rm -rf /work && mkdir -p /work")
    return im


av_live = (_mt_venv(_voice_venvs(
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
    .run_commands("python3 -m pip install -q --target /opt/pyextra --no-deps spandrel==0.4.2 einops==0.8.1")))
    .env({"AV_BODY": os.environ.get("AV_BODY", "0"),  # "1" = live half-body (gesture clips); default head-only
          "AV_LOGO": os.environ.get("AV_LOGO", "1"),  # "0" at deploy time turns the burned-in logo off
          "AV_LOGO_ALPHA": os.environ.get("AV_LOGO_ALPHA", "0.55"),  # logo opacity, set at deploy time
          "AV_LOGO_HEIGHT_1080": os.environ.get("AV_LOGO_HEIGHT_1080", "75"),  # logo px tall at 1080p
          "AV_LOGO_MARGIN_1080": os.environ.get("AV_LOGO_MARGIN_1080", "16"),  # top and side margin, px at 1080p
          "AV_DELAY_S": os.environ.get("AV_DELAY_S", "0.35"),  # generate -> show slack per chunk (latency vs safety)
          "AV_AUDIO_LEAD_S": os.environ.get("AV_AUDIO_LEAD_S", "0"),  # voice handed to LiveKit this much before its frames
          "AV_FRAMING": os.environ.get("AV_FRAMING", "half_body"),  # "head": head and shoulders only (live.json framing)
          "AV_LOGO_POS": os.environ.get("AV_LOGO_POS", "top-right"), **_LOAD_ENV, **_CARD_ENV,  # top-left | top-right
          **({"AV_RENDERER": "musetalk", "AV_MT_GATHER_MS": os.environ.get("AV_MT_GATHER_MS", "40"),
                 "AV_MT_PHASES": os.environ.get("AV_MT_PHASES", "1"), "AV_MT_TRT": os.environ.get("AV_MT_TRT", "0"),
                 "AV_MT_CMP": os.environ.get("AV_MT_CMP", "0"),
                 "AV_MT_PIPE2": os.environ.get("AV_MT_PIPE2", "0"),
                 "AV_MT_HD": os.environ.get("AV_MT_HD", "0"),
                 "AV_MT_HD_SCALE": os.environ.get("AV_MT_HD_SCALE", "1.25"),
                 "AV_MT_STAB": os.environ.get("AV_MT_STAB", "0"),
                 # claude/lms-avatar-mt-finetune: the UNet the MuseTalk child loads (hyb/lips.py MT_UNET); "" = the
                 # released MuseTalk 1.5 UNet (today). live.json / musetalk_run.json "unet".
                 "MT_UNET": os.environ.get("AV_MT_UNET", ""),
                 "AV_MT_LISTEN": os.environ.get("AV_MT_LISTEN", "loop"),
                 "AV_MT_COLOR": os.environ.get("AV_MT_COLOR", "0"),
                 "AV_PROF": os.environ.get("AV_PROF", "0"),
                 "AV_MT_MOTION": os.environ.get("AV_MT_MOTION", ""),
                 "AV_MT_SET": os.environ.get("AV_MT_SET", ""),
                 "AV_MT_LIVE_MOTION": os.environ.get("AV_MT_LIVE_MOTION", "") or "{}",
                 # claude/lms-avatar-factory: published factory teachers (live.json musetalk.characters) and, on the
                 # test app only, the one unpublished teacher a card check loads; unset = the image as before
                 **({"AV_MT_CHARS": os.environ["AV_MT_CHARS"]} if os.environ.get("AV_MT_CHARS", "{}") not in ("", "{}") else {}),
                 **({"AV_LOAD_CHAR": os.environ["AV_LOAD_CHAR"]} if AV_LOAD and os.environ.get("AV_LOAD_CHAR") else {})}
             if AV_MT else {}),
          **({"AV_CARD_CPU": os.environ["AV_CARD_CPU"]} if os.environ.get("AV_CARD_CPU") else {})})
    .add_local_file(str(HERE / "inputs/brand/enara-logo.png"), "/root/inputs/brand/enara-logo.png")
    .add_local_file(str(HERE / "inputs/teacher_m2_portrait_sq.png"), "/root/inputs/teacher_m2_portrait_sq.png")
    .add_local_file(str(HERE / "inputs/demo_m2_v2.wav"), "/root/inputs/demo_m2_v2.wav")
)
if AV_MT:  # the MuseTalk child and its MuseTalk wrapper
    av_live = (av_live.add_local_file(str(HERE / "musetalk_live.py"), "/opt/mtlib/musetalk_live.py")
               .add_local_file(str(HERE / "hyb/lips.py"), "/opt/mtlib/lips.py")
               .add_local_file(str(HERE / "hyb/livemotion.py"), "/opt/mtlib/livemotion.py"))
    if os.environ.get("AV_MT_CMP") == "1":  # the eager vs TensorRT side-by-side audio (fusha, Egyptian, English)
        av_live = av_live.add_local_dir(str(HERE / "inputs/mtcmp"), "/opt/mtlib/mtcmp")
if AV_MT:
    @app.function(image=av_live, cpu=2, memory=4096, timeout=600, volumes={"/work": work, **MT_VOLS})
    def mt_check() -> dict:
        """CPU only (no GPU): the MuseTalk venv imports, the weights and materials are there, and the materials match
        the default teacher's gesture clips frame for frame."""
        import json
        import subprocess
        print("MT_CHECK_START", flush=True)
        code = (
            "import json, sys, subprocess, numpy as np; sys.path.insert(0, '/opt/mtlib'); import torch, diffusers, transformers, cv2, librosa; "
            "import lips; z = np.load('%s/mat/lib.npz'); "
            "n = [int(subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', "
            "'stream=nb_read_frames', '-of', 'csv=p=0', '%s/g_%%s.mp4' %% g], capture_output=True, text=True).stdout.strip() or 0) "
            "for g in %s]; "
            "print('MT_CHECK ' + json.dumps({'torch': torch.__version__, 'diffusers': diffusers.__version__, "
            "'lens': [int(x) for x in z['lens']], 'clip_frames': n, 'boxes': int(len(z['box'])), 'RS': int(z['RS']), "
            "'clips_ok': all(a >= b for a, b in zip(n, z['lens'])) and len(n) == len(z['lens'])}))"
        ) % (MT_DIR, BODY_DEFAULT, json.dumps(GESTURES))
        try:
            r = subprocess.run(["/opt/mt/bin/python", "-c", code], capture_output=True, text=True, cwd="/opt/MuseTalk",
                               env={**os.environ, "HF_HOME": f"{MT_DIR}/hf", "HF_HUB_OFFLINE": "1"}, timeout=420)
            out = {"rc": r.returncode, "err": r.stderr[-1500:]}
        except subprocess.TimeoutExpired as e:
            r = subprocess.CompletedProcess(e.cmd, -9, (e.stdout or b"").decode(errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or ""), "")
            out = {"rc": -9, "err": "the MuseTalk import / clip check took over 420 s"}
        print("MT_CHECK_SUB rc=%s" % out["rc"], flush=True)
        for ln in r.stdout.splitlines():
            if ln.startswith("MT_CHECK "):
                out.update(json.loads(ln[9:]))
        w = [str(p_) for p_ in Path(f"{MT_DIR}/musetalk/models").rglob("*") if p_.is_file()]
        out.update(weights=len(w), taesd=any("taesd" in str(p_) for p_ in Path(f"{MT_DIR}/hf").rglob("*")))
        # the 720p gesture clips are needed only without the HD head set (8 Dec Modal move: the new workspace has the
        # HD sets, not /work/livebody/default/g_*.mp4)
        _need720 = not (AV_MT_HD and AV_FRAMING == "head")
        out["ok"] = out["rc"] == 0 and (bool(out.get("clips_ok")) or not _need720) and out["weights"] > 0 and out["taesd"]
        if AV_MT_HD and AV_FRAMING == "head":  # the HD head set: its clip, meta and materials agree
            hd = _hd_set()
            out["hd_set"] = list(hd) if hd else None
            if hd:
                nf = int(subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries",
                                         "stream=nb_read_frames", "-of", "csv=p=0",
                                         f"{HD_DIR}/{json.loads(Path(HD_DIR, 'meta.json').read_text())['names'][0] if AV_MT_CHAIN else 'g_listen'}.mp4"],
                                        capture_output=True, text=True).stdout.strip() or 0)
                code_hd = ("import json, numpy as np; z = np.load('%s/%s/lib.npz'); print('MT_HD ' + json.dumps("
                           "{'lens': [int(x) for x in z['lens']], 'boxes': int(len(z['box'])), 'RS': int(z['RS']), "
                           "'size': [int(x) for x in z['size']]}))") % (MT_DIR, HD_MAT)
                r2 = subprocess.run(["/opt/mt/bin/python", "-c", code_hd], capture_output=True, text=True, timeout=120)
                z_ = next((json.loads(ln[6:]) for ln in r2.stdout.splitlines() if ln.startswith("MT_HD ")), {})
                out["hd"] = {"clip_frames": nf, **z_}
                out["ok"] = out["ok"] and bool(z_) and z_.get("size") == [hd[0], hd[1]] and nf >= (z_.get("lens", [10**9])[0] if AV_MT_CHAIN else sum(z_.get("lens", [10**9])))
            else:
                out["ok"] = False
        print("MT_CHECK_JSON " + json.dumps({k: v for k, v in out.items() if k != "err"}), flush=True)
        return out


if AV_LOAD_LLM and AV_LOAD_STT:  # the listener with named settings (claude/stt-live 3f3f0be58): today / fewer_partials / finals_only
    av_live = av_live.add_local_file(str(HERE / "cardtest/stt/listen_presets.py"), "/opt/stt/listen_presets.py")
if AV_LOAD_LLM:  # the full-stack card test: the 20 saved real ENARA tutor turns of 21 Nov (prompt + learner line)
    av_live = av_live.add_local_file(str(HERE / "cardtest/fullcard_prompts.json"), "/root/fc_prompts.json")
if AV_LOAD_LLM_REPLAY:  # the same 20 turns: the real ENARA reply text (21 Nov) + the brain's generation time at 2 students
    av_live = av_live.add_local_file(str(HERE / "cardtest/fullcard_replies.json"), "/root/fc_replies.json")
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
livestate = modal.Dict.from_name("avatar-live-state", create_if_missing=True)  # room -> sentences queued or on air
HEAD_EXPR = {"praise": "praise", "encourage": "enc", "ask": "curious"}  # head-only: a face for the sentence's gesture
AUDIO_MAX, AUDIO_PART = 2 * 1024 * 1024, 512 * 1024  # one sentence's audio; queue items stay well under Modal's limit
AV_CHUNK, AV_WIN = 3200, 6480  # 16 kHz samples: 200 ms of video per chunk; the model reads 405 ms (200 ms look-ahead)
AV_DELAY = float(os.environ.get("AV_DELAY_S", "0.35"))  # seconds between generating a chunk and showing it
# 7 Dec (MuseTalk live lip sync): LiveKit's audio source queues the voice before it plays, the frames go out at once, so on
# the learner's screen the mouth led the voice by 80-120 ms (SyncNet on a real lms-test lesson). The voice of each chunk is
# handed over this much earlier (the frames and AV_DELAY, the chunk budget, unchanged); per renderer in live.json.
AV_AUDIO_LEAD = max(0.0, min(float(os.environ.get("AV_AUDIO_LEAD_S", "0") or 0), AV_DELAY - 0.02))
AV_SESSIONS = 3  # 6 Dec owner: up to 3 lessons at once per app, one session per GPU container (min 0: paid only while used)
AV_SEATS = AV_CARDS * AV_PER_CARD if AV_PER_CARD > 1 else AV_SESSIONS  # lessons at once (the multi-lesson card: cards x 3)
AV_IDLE_END, AV_MAX_S = 120.0, 3720.0  # the session ends after 2 quiet minutes, or 62 minutes in total (6 Dec owner: a lesson is 1 hour)

# The official logo burned into every frame on the server, before LiveKit, so it is part of the video wherever the
# stream is shown. AV_LOGO_POS corner (default top-right), AV_LOGO_HEIGHT_1080 px tall at 1080p (default 75), AV_LOGO_MARGIN_1080 from the top and side (default 16),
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


def _logo_margin() -> float:
    try:
        return min(200.0, max(0.0, float(os.environ.get("AV_LOGO_MARGIN_1080", "16"))))
    except ValueError:
        return 16.0


# 6 Dec (owner): the logo sits up in the corner, AV_LOGO_MARGIN_1080 px (default 16) from the top and from the side
# at 1080p, scaled with the stream height (x is the side margin: from the left edge for top-left, from the right
# edge for top-right). Before: the demo's ratio (48 / 40 px for a 110 px logo, ~33 / 27 px at 75 px).
LOGO_REF = {"h": _logo_h(), "x": _logo_margin(), "y": _logo_margin(), "opacity": _logo_alpha(),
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


# 6 Dec smart screen: the page's video panel has its own aspect (w/h: ~0.87 desktop column, 1.0 phone, 1240/1080
# desktop layout). "aspect" on "avs" makes the worker cut each frame to it before LiveKit, or, when the gestures need
# more width than the cut has, keep their width and pad wall above the head; the logo is burned in after that, in the
# output's corner. No aspect = today's frame, unchanged.
BODY_SPAN = (323, 1110)  # x range (1280x720 body stream) of all 8 live gestures: point's arm left, ask's hand right
BODY_CX = 786  # the teacher's centre at rest
# 7 Dec owner: head and shoulders only (no hands). A fixed window of the 1280x720 body stream around the head, at the
# stream's own pixels (no scaling): head centre x 788, hair top about y 40, shoulders about y 330 (lms-test recording,
# 7 Dec 11:53 AM). The listen clip only (no gesture clips), so the head stays inside it. live.json "framing": "head" |
# "half_body" (today's frame, the switch back).
AV_FRAMING = os.environ.get("AV_FRAMING", "half_body")
HEAD_CX, HEAD_Y0, HEAD_H = 788, 0, 440
HEAD_ASPECT = 1.15  # the desktop panel's w/h, when the page sends no aspect
# 7 Dec owner (claude/lms-avatar-hd): the HD head set. The listen clip composed again at 1920x1080 from the same source
# with a temporally stable matte (mt_hd.py, hyb/hdmatte.py) and cut to a head canvas (meta.json: 1320x660, the 1080p
# frame's x 522..1842, rows 0..660), with its own MuseTalk materials (/mtw/mat_hd). Used only with framing "head" and
# AV_MT_HD=1 (musetalk_run.json / live.json "hd"); half_body keeps the 8 clips at 1280x720. The head window is the
# 720p one x1.5 (centre 1182 of 1920 = 660 of the canvas, 660 tall): about 760x660 for the desktop panel.
AV_MT_HD = os.environ.get("AV_MT_HD", "0") == "1"
# 7 Dec owner (5:30 PM): the head window's size as a multiple of the 720p one. 1.5 = the 1080p canvas (about 756x660
# out); 1.25 = that canvas scaled by 1.25/1.5 (1100x550, about 630x550 out: less to cut, brand and encode per lesson)
AV_MT_HD_SCALE = float(os.environ.get("AV_MT_HD_SCALE", "1.25") or 1.25)
_HD_SFX = "" if round(AV_MT_HD_SCALE, 3) == 1.5 else str(int(round(AV_MT_HD_SCALE * 100)))
HD_DIR, HD_MAT = f"/work/livebody/hd{_HD_SFX}", f"mat_hd{_HD_SFX}"  # clip folder on /work, materials folder on /mtw
# claude/lms-avatar-mt-finetune (plan step 2): AV_MT_LISTEN "chain" = the generated listening clips (mt_hd.py chain /
# chainprep: /work/livebody/hdchain125, /mtw/mat_hdchain125) played as a random chain instead of the one listen clip
# ping-pong; every clip starts and ends on the start pose, so a cut between clips is seamless. "loop" (default) = today.
AV_MT_CHAIN = os.environ.get("AV_MT_LISTEN", "loop") == "chain"
if AV_MT_CHAIN:
    HD_DIR, HD_MAT = f"/work/livebody/hdchain{_HD_SFX or '150'}", f"mat_hdchain{_HD_SFX or '150'}"
# AV_MT_LISTEN "calm" (8 Dec owner: "he still shakes his head"): ONE calm generated listening clip (the steadiest
# still_* of the chain set, mt_calm.yml) in place of today's listen clip, same layout (g_listen.mp4, one clip,
# ping-pong), so the card's work per step is the same as today's: /work/livebody/hdcalm125, /mtw/mat_hdcalm125.
if os.environ.get("AV_MT_LISTEN", "loop") == "calm":
    HD_DIR, HD_MAT = f"/work/livebody/hdcalm{_HD_SFX or '150'}", f"mat_hdcalm{_HD_SFX or '150'}"
# AV_MT_LISTEN "calmst" (8 Dec owner: the triple head jerks): the head-stabilised calm clip(s) (mt_calm.yml from the
# stabilised motion set: /work/livebody/hdcalmst125, /mtw/mat_hdcalmst125), played FORWARD one after another
# (ChainSched; one clip = a forward loop: it starts and ends on the start pose), so there is no ping-pong turnaround.
# calmlive (8 Dec owner): a still base (the start pose, only the eyes' blink from the clip: hdcalmlive125) played as
# "hold the still frame, blink at random 2-6 s" (StillSched); all head motion is made live in the MuseTalk child
# (hyb/livemotion.py: drift, roll, small nods, per lesson) from live.json musetalk.live_motion (AV_MT_LIVE_MOTION).
AV_MT_LIVE = os.environ.get("AV_MT_LISTEN", "loop") == "calmlive"
if os.environ.get("AV_MT_LISTEN", "loop") in ("calmst", "calmhm", "calmlock", "calmlive"):  # calmhm: only the head stabilised;
    # calmlock: the head locked to the start pose (8 Dec owner: "the head still sways"), shoulders untouched
    _cs = os.environ["AV_MT_LISTEN"]
    HD_DIR, HD_MAT = f"/work/livebody/hd{_cs}{_HD_SFX or '150'}", f"mat_hd{_cs}{_HD_SFX or '150'}"
    AV_MT_CHAIN = True
# AV_MT_LISTEN "motion" (motion plan step 1 / 2a, 8 Dec): a speaking set and a calm listening set in one HD set
# (/work/livebody/hdmotion125, /mtw/mat_hdmotion125; meta "roles" and "pieces"), played by MotionSched.
# AV_MT_MOTION "sets" = switch sets on speech start / end; "rhythm" = 2a, pieces chosen by the voice's rhythm.
AV_MT_SETS = os.environ.get("AV_MT_LISTEN", "loop") == "motion"
if AV_MT_SETS:
    _ms = os.environ.get("AV_MT_SET", "motion") or "motion"  # motion | motionst (head-stabilised, 8 Dec)
    HD_DIR, HD_MAT = f"/work/livebody/hd{_ms}{_HD_SFX or '150'}", f"mat_hd{_ms}{_HD_SFX or '150'}"
    AV_MT_CHAIN = True  # several clips: names / lens from the set's meta
HEAD_720 = (BW_720, BH_720, HEAD_CX, HEAD_Y0, HEAD_H) = (1280, 720, HEAD_CX, HEAD_Y0, HEAD_H)
# head framing: a calmer brow envelope (eye area twitch, 7 Dec owner) for either set
HEAD_BROWS = {"brow_attack": 0.2, "brow_release": 0.06, "brow_level_ema": 0.35}


def _hd_set():
    """(w, h, head centre x on the canvas, head window height) of the HD head set, or None when it is not there."""
    import json
    try:
        m = json.loads(Path(HD_DIR, "meta.json").read_text())
        first = m["names"][0] if AV_MT_CHAIN else "g_listen"
        if not (Path(HD_DIR, f"{first}.mp4").exists() and Path(MT_DIR, HD_MAT, "lib.npz").exists()):
            return None
        return (int(m["w"]), int(m["h"]), int(m.get("head_cx", 1182 - int(m["x0_1080"]))),
                int(m.get("head_h", int(round(HEAD_720[4] * 1.5 / 2)) * 2)))
    except Exception:  # noqa: BLE001
        return None


def head_box(w: int, h: int, aspect: float):
    """(out w, out h, x0, y0, pad_top): the head-and-shoulders window for a panel of `aspect`."""
    ev = lambda v: int(round(v / 2)) * 2  # noqa: E731  (I420: even sizes and offsets)
    aspect = min(max(float(aspect or HEAD_ASPECT), 0.5), 2.0)
    h2 = min(ev(HEAD_H), h - HEAD_Y0)
    w2 = min(ev(aspect * h2), w)
    if w2 < aspect * h2 - 1:  # a very wide panel: keep the width, take less height
        h2 = ev(w2 / aspect)
    return w2, h2, ev(min(max(HEAD_CX - w2 / 2, 0), w - w2)), HEAD_Y0, 0


def fit_box(w: int, h: int, aspect: float, span=None, cx=None):
    """(out w, out h, x0, y0, pad_top) of the window cut from a w x h frame for a panel of `aspect`."""
    ev = lambda v: int(round(v / 2)) * 2  # noqa: E731  (I420: even sizes and offsets)
    aspect = min(max(float(aspect), 0.5), 2.0)
    if span is None:  # head-only portrait: cut only (sides for a narrow panel; more from the chest than the top)
        if aspect <= w / h:
            w2 = min(w, ev(aspect * h))
            return w2, h, ev((w - w2) / 2), 0, 0
        h2 = min(h, ev(w / aspect))
        return w, h2, 0, ev((h - h2) * 0.25), 0
    lo, hi = max(0, span[0] - 12), min(w, span[1] + 12)
    w2 = ev(aspect * h)
    if w2 >= hi - lo:  # the gestures fit: cut, as centred on the teacher as they allow
        w2 = min(w2, w)
        x0 = min(max(cx - w2 / 2, hi - w2), lo)
        return w2, h, ev(min(max(x0, 0), w - w2)), 0, 0
    w2 = ev(hi - lo)  # too narrow for the arms: keep their width, pad wall above
    h2 = ev(w2 / aspect)
    return w2, h2, ev(min(lo, w - w2)), 0, h2 - h


class FitI420:
    """Cut / pad an I420 frame to the panel's aspect, then the logo in the new frame's corner."""

    def __init__(self, w, h, aspect, span=None, cx=None, logo=True, head=False):
        self.w, self.h = w, h
        self.ow, self.oh, self.x0, self.y0, self.pad = head_box(w, h, aspect) if head else fit_box(w, h, aspect, span, cx)
        self.size = (self.ow, self.oh)
        self.logo = None
        if logo and os.environ.get("AV_LOGO", "1") != "0":
            try:
                self.logo = LogoI420(LOGO_PNG, self.ow, self.oh)
            except Exception as e:  # noqa: BLE001
                print("logo (fit) off:", type(e).__name__, e, flush=True)

    def __call__(self, frame):
        import numpy as np

        w, h, ow, oh, x0, y0, pad = self.w, self.h, self.ow, self.oh, self.x0, self.y0, self.pad
        b = np.frombuffer(frame, np.uint8)
        ob = bytearray(ow * oh * 3 // 2)  # written in place (was np.empty + tobytes + bytearray: 2 extra copies)
        out = np.frombuffer(ob, np.uint8)
        planes = ((0, w, h, 0, ow, oh, 1), (w * h, w // 2, h // 2, ow * oh, ow // 2, oh // 2, 2),
                  (w * h * 5 // 4, w // 2, h // 2, ow * oh * 5 // 4, ow // 2, oh // 2, 2))
        for off, pw, ph, oo, qw, qh, d in planes:
            src = b[off:off + pw * ph].reshape(ph, pw)
            dst = out[oo:oo + qw * qh].reshape(qh, qw)
            p_, xs, ys = pad // d, x0 // d, y0 // d
            dst[p_:] = src[ys:ys + qh - p_, xs:xs + qw]
            if p_:
                dst[:p_] = src[ys:ys + 1, xs:xs + qw]  # the wall's top row, repeated up
        del out
        return self.logo(ob) if self.logo else ob

    def stats(self) -> dict:
        return {"fit": {"out": [self.ow, self.oh], "x0": self.x0, "y0": self.y0, "pad_top": self.pad},
                **(self.logo.stats() if self.logo else {"logo": "off"})}


VOX_SRV = r"""
# 6 Dec card voice test: VoxCPM2 on the avatar card (own venv /opt/vox), one model, one request at a time (the 3
# lessons queue on a lock, like one GPU stream). POST {text, lang, gender, mood} -> wav (48 kHz) + timings.
import base64, io, json, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np, soundfile as sf, torch
from voxcpm import VoxCPM
PREFIX = {"neutral": "", "calm": "(calm, slow and clear teaching tone)", "gentle": "(gentle, soft and kind tone)",
          "happy": "(happy, warm and praising tone)", "curious": "(curious, interested questioning tone)",
          "excited": "(excited, energetic and enthusiastic tone)"}
t0 = time.time()
LORA = "/voice/lora/e1_s1400"  # the live voice's fine-tune (round 2, full strength), as deploy/modal/enara-voice loads it
m = VoxCPM.from_pretrained("/opt/voxcpm2", load_denoiser=False, optimize=True,
                           **({"lora_weights_path": LORA} if __import__("os").path.isdir(LORA) else {}))
SR = m.tts_model.sample_rate
lock = threading.Lock()
def ref(lang, g):
    return "/work/voice/refs/%s_%s_calm.wav" % ("en" if lang == "en" else "ar", g if g in ("m", "f") else "m")
def synth(text, lang="ar", gender="m", mood="neutral"):
    t_in = time.time()
    with lock:
        t_go, first, ch = time.time(), None, []
        for c in m.generate_streaming(text=PREFIX.get(mood, "") + text, reference_wav_path=ref(lang, gender),
                                      cfg_value=2.0, inference_timesteps=10):
            if first is None:
                first = time.time()
            ch.append(np.asarray(c, dtype=np.float32).reshape(-1))
        t_end = time.time()
    w = np.concatenate(ch)
    return w, {"ttfa_ms": round((first - t_in) * 1000, 1), "queue_ms": round((t_go - t_in) * 1000, 1),
               "gen_ms": round((t_end - t_go) * 1000, 1), "audio_s": round(len(w) / SR, 3),
               "rtf": round((t_end - t_go) / max(1e-3, len(w) / SR), 3)}
for _ in range(2):
    synth("Hello, let's begin.", "en")
print("VOX_READY", "lora" if __import__("os").path.isdir(LORA) else "base", round(time.time() - t0, 1), "s", torch.cuda.max_memory_allocated() // 2**20, "MB", flush=True)
class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(b"ok")
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        try:
            w, info = synth(str(req.get("text", "")), str(req.get("lang", "ar")), str(req.get("gender", "m")),
                            str(req.get("mood", "neutral")))
            b = io.BytesIO()
            sf.write(b, w, SR, format="WAV", subtype="PCM_16")
            out = {"ok": True, "wav_b64": base64.b64encode(b.getvalue()).decode(), **info}
        except Exception as e:
            out = {"ok": False, "why": repr(e)[:300]}
        d = json.dumps(out).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(d))); self.end_headers()
        self.wfile.write(d)
ThreadingHTTPServer(("127.0.0.1", 8770), H).serve_forever()
"""


VOX_NANO_SRV = r"""
# full-stack card test, voice speed-up: VoxCPM2 batched (nano-vllm-voxcpm), many lessons' sentences in one pass. Our
# LoRA e1_s1400 folded into the weights first (the voice agent's merge, claude/lms-voice-cost). Same API as VOX_SRV.
import asyncio, base64, io, json, os, time
from pathlib import Path
import numpy as np, soundfile as sf, torch
from aiohttp import web
PREFIX = {"neutral": "", "calm": "(calm, slow and clear teaching tone)", "gentle": "(gentle, soft and kind tone)",
          "happy": "(happy, warm and praising tone)", "curious": "(curious, interested questioning tone)",
          "excited": "(excited, energetic and enthusiastic tone)"}
t0 = time.time()
def merge(dst):
    from safetensors.torch import load_file, save_file
    src, lp = Path("/opt/voxcpm2"), Path("/voice/lora/e1_s1400")
    raw = json.loads((lp / "lora_config.json").read_text()); cfg = raw.get("lora_config", raw)
    r, alpha = int(cfg["r"]), float(cfg["alpha"])
    sd = load_file(str(src / "model.safetensors")); lw = load_file(str(lp / "lora_weights.safetensors"))
    pre = ("base_model.model.", "model.", "module.")
    for k in [k for k in lw if k.endswith(".lora_A")]:
        base = k[: -len(".lora_A")]
        while base.startswith(pre):
            for p in pre:
                base = base[len(p):] if base.startswith(p) else base
        W = sd[base + ".weight"]
        A, B = lw[k].float().cuda(), lw[k[: -len(".lora_A")] + ".lora_B"].float().cuda()
        sd[base + ".weight"] = (W.float().cuda() + (alpha / r) * (B @ A)).to(W.dtype).cpu().contiguous()
    d = Path(dst); d.mkdir(parents=True, exist_ok=True)
    save_file(sd, str(d / "model.safetensors"), metadata={"format": "pt"})
    for f in src.iterdir():
        if f.name != "model.safetensors" and not (d / f.name).exists():
            (d / f.name).symlink_to(f)
    del sd, lw; torch.cuda.empty_cache()
async def main():
    merge("/tmp/merged")
    from nanovllm_voxcpm import VoxCPM
    import librosa
    pool = VoxCPM.from_pretrained(model="/tmp/merged", devices=[0], max_num_seqs=int(os.environ.get("AV_LOAD_TTS_NANO_SEQS", "16")),
                                  max_num_batched_tokens=8192, max_model_len=4096,
                                  gpu_memory_utilization=float(os.environ.get("AV_LOAD_TTS_NANO_UTIL", "0.13")), enforce_eager=False)
    await pool.wait_for_ready()
    info = await pool.get_model_info()
    SR = int(info.sample_rate if hasattr(info, "sample_rate") else info["sample_rate"])
    ESR = int(info.encoder_sample_rate if hasattr(info, "encoder_sample_rate") else info["encoder_sample_rate"])
    lat = {}
    for lang in ("ar", "en"):
        for g in ("m", "f"):
            y, _ = librosa.load("/work/voice/refs/%s_%s_calm.wav" % (lang, g), sr=ESR, mono=True)
            y = np.pad(y, (0, (-len(y)) % 2560)); b = io.BytesIO(); sf.write(b, y, ESR, format="WAV", subtype="FLOAT")
            lat[(lang, g)] = await pool.encode_latents(b.getvalue(), "wav")
    async def synth(text, lang="ar", gender="m", mood="neutral"):
        t_in, first, ch = time.time(), None, []
        agen = pool.generate(target_text=PREFIX.get(mood, "") + text, ref_audio_latents=lat[("en" if lang == "en" else "ar", gender if gender in ("m", "f") else "m")], cfg_value=2.0)
        try:
            async for c in agen:
                first = first or time.time()
                ch.append(np.asarray(c, dtype=np.float32).reshape(-1))
                if sum(len(x) for x in ch) > 30 * SR:
                    break
        finally:
            await agen.aclose()
        t_end = time.time(); w = np.concatenate(ch)
        return w, {"ttfa_ms": round((first - t_in) * 1000, 1), "queue_ms": 0.0, "gen_ms": round((t_end - t_in) * 1000, 1),
                   "audio_s": round(len(w) / SR, 3), "rtf": round((t_end - t_in) / max(1e-3, len(w) / SR), 3)}
    for _ in range(2):
        await synth("Hello, let's begin.", "en")
    print("VOX_READY nano-lora", round(time.time() - t0, 1), "s", flush=True)
    async def ok(req):
        return web.Response(text="ok")
    async def post(req):
        q = await req.json()
        try:
            w, info_ = await synth(str(q.get("text", "")), str(q.get("lang", "ar")), str(q.get("gender", "m")), str(q.get("mood", "neutral")))
            b = io.BytesIO(); sf.write(b, w, SR, format="WAV", subtype="PCM_16")
            out = {"ok": True, "wav_b64": base64.b64encode(b.getvalue()).decode(), **info_}
        except Exception as e:
            out = {"ok": False, "why": repr(e)[:300]}
        return web.json_response(out)
    a = web.Application(client_max_size=4 * 2**20); a.router.add_get("/", ok); a.router.add_post("/", post)
    rn = web.AppRunner(a); await rn.setup(); await web.TCPSite(rn, "127.0.0.1", 8770).start()
    await asyncio.Event().wait()
if __name__ == "__main__":  # the engine starts its worker with spawn: the worker re-imports this file
    asyncio.run(main())
"""


STU = r"""
# 6 Dec card listening test: one student turn -> the in-card listener (ws://127.0.0.1:8765), real-time 20 ms frames,
# then 1.5 s of silence (as a live mic keeps sending), then 0.3 s grace. Prints one JSON line: first text / final times and the text.
import asyncio, json, subprocess, sys, time
import websockets
async def main(path, lang):
    pcm = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", path, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
                         capture_output=True).stdout
    speech_s = len(pcm) / 32000
    pcm += bytes(int(1.5 * 32000))  # a real mic keeps streaming: the listener sees the silence after the speech
    ev, done = [], asyncio.Event()
    async with websockets.connect("ws://127.0.0.1:8765/ws?lang=" + lang, max_size=None) as ws:
        t0 = time.time()
        async def rx():
            async for m in ws:
                if isinstance(m, str):
                    e = json.loads(m)
                    e["t"] = round(time.time() - t0, 3)
                    ev.append(e)
                    if e.get("type") == "stats":
                        done.set()
                        return
        r = asyncio.create_task(rx())
        for i in range(0, len(pcm), 640):
            await ws.send(pcm[i:i + 640])
            dl = t0 + (i + 640) / 32000 - time.time()
            if dl > 0:
                await asyncio.sleep(dl)
        forced = False
        await asyncio.sleep(0.3)  # grace for the last final to arrive (1.8 s after the speech ends in all)
        if not any(e.get("type") == "final" and e["t"] > speech_s - 0.3 for e in ev):
            forced = True
            await ws.send(json.dumps({"type": "end"}))
            await asyncio.sleep(2.0)
        await ws.send(json.dumps({"type": "stats"}))
        try:
            await asyncio.wait_for(done.wait(), 5)
        except asyncio.TimeoutError:
            pass
        r.cancel()
    fin = [e for e in ev if e.get("type") == "final"]
    par = [e for e in ev if e.get("type") == "partial"]
    first = min([e["t"] for e in ev if e.get("type") in ("partial", "final")] or [None]) if ev else None
    print(json.dumps({"speech_s": round(speech_s, 2), "first_text_s": first, "partials": len(par), "finals": len(fin),
                      "final_after_end_ms": round((fin[-1]["t"] - speech_s) * 1000) if fin else None,
                      "final_lag_ms": [e.get("lag_ms") for e in fin], "partial_lag_ms": [e.get("lag_ms") for e in par],
                      "gpu_ms": [e.get("gpu_ms") for e in fin + par], "forced_end": forced,
                      "text": " ".join(e.get("text", "") for e in fin).strip(),
                      "stats": next((e for e in ev if e.get("type") == "stats"), None)}, ensure_ascii=False))
asyncio.run(main(sys.argv[1], sys.argv[2]))
"""


def _tts_call(c: dict) -> dict:
    """the card voice test: one sentence from the in-card VoxCPM2 server"""
    import json
    import urllib.request
    b = json.dumps({k: c.get(k) for k in ("text", "lang", "gender", "mood")}).encode()
    rq = urllib.request.Request("http://127.0.0.1:8770/", data=b, headers={"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(rq, timeout=120).read())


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


# ---------------------------------------------------------------------------------------------------------------
# Live half-body (5 Dec plan), behind AV_BODY (default off). The 8 gesture clips are composed once at 1280x720 with
# their per-frame LivePortrait source features (modal_hybrid.py lb_compose / lb_feat); live, each frame of the
# playing clip gets AVTR-1's lips/face retargeted onto its OWN face (head turn clamped to 12 degrees from the start
# pose), a light face restore, and the logo. The listen clip loops (ping-pong) between sentences.
AV_BODY = os.environ.get("AV_BODY", "0") == "1"
BW, BH = 1280, 720
GESTURES = ["listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"]
BODY_DEFAULT = "/work/livebody/default"

AV_BODY_RUNNER = r"""
import json, os, sys, time
out = os.fdopen(os.dup(1), "wb"); os.dup2(2, 1)
sys.path.insert(0, "/opt/pyextra")
from pathlib import Path
import cv2, imageio_ffmpeg, numpy as np, torch
import torch.nn.functional as F
from kornia.geometry.conversions import convert_affinematrix_to_homography
from kornia.geometry.transform.imgwarp import normalize_homography
from avtr1_renderer.pipeline import Pipeline
from avtr1_renderer.types import Chunk, RenderOptions
from avtr1_renderer.avatar_loader import Avatar, _kornia_warp_affine
from avtr1_renderer.components.liveportrait.motion_stitch import _transform_source
from avtr1_renderer.components.putback import putback_chunk
from avtr1_renderer.constants import LIPSYNC_COORDS
from avtr1_renderer.models.decoder import DecoderInput, DecoderOutput
from avtr1_renderer.models.stitch import StitchInput
from avtr1_renderer.models.warp import WarpInput

cfg = json.loads(sys.argv[1])
D, NAMES, HCL = Path(cfg["dir"]), cfg["names"], float(cfg.get("head_clamp", 12.0))
presets, dirs_json = cfg["presets"], cfg["dirs"]
H, W, SR, FPS = 720, 1280, 16000, 25
t_load = time.time()
pd = Path("/tmp/avb_portraits"); pd.mkdir(exist_ok=True)
cv2.imwrite(str(pd / "teacher.png"), cv2.imread(str(D / "start720.png")))
pipe, reg = Pipeline.from_artifacts(avatar_ids=["teacher"], portraits_dir=pd, background_paths={}, out_size=(H, W))
av0 = reg["teacher"]
mg = pipe._motion_generator
win = (mg.chunk_size + mg.future_size) * mg.frame_len + mg.audio_shift
from avtr1_renderer.avatar_loader import AvatarLoader
from avtr1_renderer.avtr1_artifact_manager import get_artifact_manager
_mgr = get_artifact_manager()
_LD = AvatarLoader(engine_files={k: _mgr.get_artifact_path(k) for k in (
    "insightface_det", "landmark106", "landmark203", "appearance_extractor", "motion_extractor")},
    out_h=H, out_w=W, max_dim=W)
MASK = torch.from_numpy(_LD._default_mask_hw).float().cuda()[None, None]
del _LD
LIP = list(LIPSYNC_COORDS)
BG = pipe._backgrounds["transparent"]
OPT = RenderOptions(pixel_format="yuv_i420", bg_id="transparent", stream_frames=True)


class KP:  # one frame's KPInfo slice
    def __init__(self, d, i):
        for k, v in d.items():
            setattr(self, k, v[i:i + 1])


LIB = []  # per clip: f_s (n, ...) fp16, kp dict, Mg (n, 2, 3), mask (n, 1, H, W) fp16, src uint8 (n, 3, H, W), crops
for k_, nm in enumerate(NAMES):
    if nm in NAMES[:k_]:  # a gesture alias: the same clip again (shared, loaded once)
        LIB.append(LIB[NAMES.index(nm)])
        continue
    ft = torch.load(D / f"{nm}.feat.pt")
    n = int(ft["n"])
    rd = imageio_ffmpeg.read_frames(str(D / f"{nm}.mp4"), pix_fmt="rgb24")
    next(rd)
    src = torch.stack([torch.from_numpy(np.frombuffer(b, np.uint8).reshape(H, W, 3).copy()) for b in rd])[:n]
    src = src.cuda().permute(0, 3, 1, 2).contiguous()
    M = ft["M"].cuda()
    Mg, masks, crops = [], [], []
    for i in range(n):
        Mt = M[i]
        masks.append(_kornia_warp_affine(MASK, Mt, H, W).clamp(0.0, 1.0).half())
        M3 = convert_affinematrix_to_homography(Mt[:2, :].unsqueeze(0))
        Mg.append(torch.linalg.inv(normalize_homography(M3, (512, 512), (H, W)))[:, :2, :].squeeze(0))
        Mn = ft["M"][i].numpy()
        c = Mn[:2] @ np.array([256.0, 256.0, 1.0])
        crops.append((float(c[0]), float(c[1]), float(np.hypot(*Mn[:2, 0]) * 512)))
    LIB.append({"n": n, "f_s": ft["f_s"].cuda(), "kp": {k: v.cuda() for k, v in ft["kp"].items()},
                "Mg": torch.stack(Mg).contiguous(), "mask": torch.stack(masks), "src": src, "crops": crops})
DIRS = json.loads(Path(dirs_json).read_text()) if Path(dirs_json).exists() else {}
ZERO = torch.zeros((21, 3), dtype=torch.float32, device="cuda")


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
R0 = av0.kp_info.R.reshape(3, 3).float()
E0 = (av0.kp_info.exp.view(1, 21, 3) @ av0.kp_info.R.transpose(-1, -2)).reshape(1, 63).clone()


def clamp_rot(R):
    Rm = R.reshape(3, 3).float()
    Dm = R0.T @ Rm
    c = ((torch.trace(Dm) - 1) / 2).clamp(-1.0, 1.0)
    th = torch.arccos(c)
    deg = float(th) * 57.29578
    if deg < 1e-3 or HCL <= 0:
        return R
    w = torch.stack([Dm[2, 1] - Dm[1, 2], Dm[0, 2] - Dm[2, 0], Dm[1, 0] - Dm[0, 1]]) / (2 * torch.sin(th))
    th2 = HCL * np.tanh(deg / HCL) / 57.29578
    K = torch.tensor([[0.0, -float(w[2]), float(w[1])], [float(w[2]), 0.0, -float(w[0])],
                      [-float(w[1]), float(w[0]), 0.0]], device=Rm.device)
    D2 = torch.eye(3, device=Rm.device) + np.sin(th2) * K + (1 - np.cos(th2)) * (K @ K)
    return (R0 @ D2).reshape(R.shape).to(R.dtype)


def clamp_rot_gpu(R):  # clamp_rot with no GPU->CPU waits (same maths; AV_BATCH only)
    if HCL <= 0:
        return R
    Rm = R.reshape(3, 3).float()
    Dm = R0.T @ Rm
    th = torch.arccos(((torch.trace(Dm) - 1) / 2).clamp(-1.0, 1.0))
    deg = th * 57.29578
    small = deg < 1e-3
    w = torch.stack([Dm[2, 1] - Dm[1, 2], Dm[0, 2] - Dm[2, 0], Dm[1, 0] - Dm[0, 1]]) / (
        2 * torch.where(small, torch.ones_like(th), torch.sin(th)))
    th2 = HCL * torch.tanh(deg / HCL) / 57.29578
    z = torch.zeros((), device=Rm.device)
    K = torch.stack([torch.stack([z, -w[2], w[1]]), torch.stack([w[2], z, -w[0]]), torch.stack([-w[1], w[0], z])])
    D2 = torch.eye(3, device=Rm.device) + torch.sin(th2) * K + (1 - torch.cos(th2)) * (K @ K)
    return torch.where(small, R, (R0 @ D2).reshape(R.shape).to(R.dtype))


BATCH = os.environ.get("AV_BATCH", "0") == "1"
if BATCH:
    clamp_rot = clamp_rot_gpu


SRM = None  # face restore: span2 (2xNomosUni SPAN) when available, else unsharp only
try:  # the renderer env has no torchvision; spandrel imports it only for LaMa / RestoreFormer, never for SPAN
    import torchvision  # noqa: F401
except ImportError:
    import types
    _tv, _tvt, _tvf = (types.ModuleType(n) for n in ("torchvision", "torchvision.transforms",
                                                     "torchvision.transforms.functional"))
    _tvf.InterpolationMode = type("InterpolationMode", (), {})
    _tvf.rotate = _tvf.normalize = lambda *a, **k: None
    _tv.transforms, _tvt.functional = _tvt, _tvf
    sys.modules.update({"torchvision": _tv, "torchvision.transforms": _tvt, "torchvision.transforms.functional": _tvf})
try:
    from spandrel import ModelLoader
    wf = Path("/work/post/2xNomosUni_span_multijpg.pth")
    if wf.exists():
        SRM = ModelLoader().load_from_file(str(wf)); SRM.model.half().cuda().eval()
except Exception as e:
    print("restore: span2 off", repr(e)[:200], flush=True)
if os.environ.get("AV_SPAN", "1") == "0":  # setting: SPAN face restore off (unsharp only)
    SRM = None
FPS_OUT = 20 if os.environ.get("AV_FPS_OUT", "25") == "20" else 25  # setting: frames per 200 ms chunk 5 (25) / 4 (20)
KEEP = [0, 1, 2, 4] if FPS_OUT == 20 else [0, 1, 2, 3, 4]
yy, xx = torch.meshgrid(torch.arange(H, device="cuda", dtype=torch.float32),
                        torch.arange(W, device="cuda", dtype=torch.float32), indexing="ij")
GEN = torch.Generator("cuda").manual_seed(0)


def gb(x, s):  # separable gaussian blur per channel
    k = int(4 * s) * 2 + 1
    t = torch.arange(k, device=x.device, dtype=x.dtype) - k // 2
    g = torch.exp(-t ** 2 / (2 * s * s)); g = g / g.sum()
    c = x.shape[1]
    x = F.conv2d(F.pad(x, (k // 2, k // 2, 0, 0), mode="replicate"), g.view(1, 1, 1, k).repeat(c, 1, 1, 1), groups=c)
    return F.conv2d(F.pad(x, (0, 0, k // 2, k // 2), mode="replicate"), g.view(1, 1, k, 1).repeat(c, 1, 1, 1), groups=c)


def restore(O, crop, u=0.3):
    cx, cy, side = crop
    fs = side / 2.4
    fy = cy + 0.1 * fs
    half = int(0.8 * fs) // 2 * 2
    xa, ya = max(0, int(cx) - half), max(0, int(fy) - half)
    xb, yb = min(W, int(cx) + half), min(H, int(fy) + half)
    xb, yb = xa + (xb - xa) // 4 * 4, ya + (yb - ya) // 4 * 4
    if xb - xa < 32 or yb - ya < 32:
        return O
    X = O[:, :, ya:yb, xa:xb]
    Y = X
    if SRM is not None:
        with torch.no_grad():
            Rr = SRM.model(F.interpolate(X, scale_factor=0.5, mode="area").half()).float().clamp(0, 1)
        if Rr.shape[-2:] != X.shape[-2:]:
            Rr = F.interpolate(Rr, size=X.shape[-2:], mode="bilinear", align_corners=False)
        Y = Rr
    Y = Y + u * (Y - gb(Y, 1.0))
    Y = Y + 1.0 / 255 * torch.randn((1, 1, *Y.shape[-2:]), device="cuda", generator=GEN)
    e = ((xx[ya:yb, xa:xb] - cx) / (0.46 * fs)) ** 2 + ((yy[ya:yb, xa:xb] - fy) / (0.62 * fs)) ** 2
    mk = ((1.15 - e.sqrt()) / 0.3).clamp(0, 1)[None, None]
    O = O.clone()
    O[:, :, ya:yb, xa:xb] = X * (1 - mk) + Y.clamp(0, 1) * mk
    return O


def i420(rgb):  # (1, 3, H, W) in [0, 1] -> I420 bytes (BT.601 limited range)
    r, g, b = rgb[0, 0], rgb[0, 1], rgb[0, 2]
    y = 16 + 65.481 * r + 128.553 * g + 24.966 * b
    u = 128 - 37.797 * r - 74.203 * g + 112.0 * b
    v = 128 + 112.0 * r - 93.786 * g - 18.214 * b
    u = F.avg_pool2d(u[None, None], 2)[0, 0]
    v = F.avg_pool2d(v[None, None], 2)[0, 0]
    return torch.cat([y.reshape(-1), u.reshape(-1), v.reshape(-1)]).round().clamp(0, 255).byte()


# AVTR-1's own neutral on silence (as the offline face path)
def cut(a, step):
    n = max(1, (len(a) + step - 1) // step)
    return [np.pad(a[i * step:i * step + win], (0, max(0, win - len(a[i * step:i * step + win])))) for i in range(n)]


step = mg.chunk_size * mg.frame_len
st0, neu = mg.initial_state(av0), []
for c in cut(np.zeros(3 * SR, np.float32), step):
    mo, st0 = mg.generate_chunk(Chunk(audio_speech=c, audio_listen=np.zeros_like(c)), av0, st0, OPT)
    neu.append(mo.exp)
neutral = torch.cat(neu)[10:].median(0).values
SIL = np.zeros(win, np.float32)
S = {"state": None, "cur": ZERO.clone(), "last": None, "cut_from": None}
SS = {0: S}  # one state per lesson (sid): several lessons can share this process and its models / clips


def _prep(x, expr, reset, frs, sid):  # one lesson's chunk up to the warp: motion, stitch (its own state)
    S = SS.setdefault(sid, {"state": None, "cur": ZERO.clone(), "last": None, "cut_from": None})
    frs = [frs[i] for i in KEEP if i < len(frs)]
    if reset:
        S.update(state=None, cur=ZERO.clone(), last=None, cut_from=None)
    if S["state"] is None:
        S["state"] = mg.initial_state(av0)
    mo, S["state"] = mg.generate_chunk(Chunk(audio_speech=x, audio_listen=SIL), av0, S["state"], OPT)
    tgt = TG.get(expr, ZERO)
    mexp = mo.exp[[i for i in KEEP if i < mo.exp.shape[0]]]
    n = min(len(frs), mexp.shape[0])
    xs, xd, fs = [], [], []
    for j in range(n):
        ci, fi = int(frs[j][0]), int(frs[j][1])
        L = LIB[ci]
        kp = KP(L["kp"], fi)
        S["cur"] = S["cur"] + (tgt - S["cur"]) * 0.3
        off = S["cur"].clone(); off[19, :] = 0
        e = (kp.exp.view(1, 21, 3) @ kp.R.transpose(-1, -2)).reshape(1, 63).clone()
        e[:, LIP] = E0[:, LIP] + (mexp[j] - neutral)
        e = e.view(1, 21, 3) + off[None]
        x_s = _transform_source(kp).contiguous()
        x_d = ((kp.kp.view(1, 21, 3) + e) @ clamp_rot(kp.R)) * kp.scale[..., None]
        x_d[:, :, 0:2] = x_d[:, :, 0:2] + kp.t[:, None, 0:2]
        x_d = pipe._stitch(StitchInput(kp_source=x_s, kp_driving=x_d.contiguous())).out
        xs.append(x_s); xd.append(x_d); fs.append(L["f_s"][fi:fi + 1].float())
    return S, frs, n, xs, xd, fs


def _finish(S, frs, n, wp):  # one lesson's chunk after the warp: decoder, putback, restore, crossfade, I420
    res = []
    for j in range(n):
        ci, fi, xf = int(frs[j][0]), int(frs[j][1]), float(frs[j][2])
        L = LIB[ci]
        face = torch.empty((1, 3, 512, 512), dtype=torch.float32, device="cuda")
        pipe._decoder(DecoderInput(feature=wp[j:j + 1]), out=DecoderOutput(output=face))
        face.clamp_(0.0, 1.0)
        avk = Avatar(id="f", kp_info=None, f_s=None, M_grid=L["Mg"][fi], mask=L["mask"][fi].float(),
                     source=L["src"][fi].float().div(255.0), no_matting=True)
        rgb, _ = putback_chunk(face, avk, BG, matting=pipe._matting)
        rgb = restore(rgb, L["crops"][fi])
        if xf < 1.0 and S["last"] is not None:  # a cut between clips: short crossfade from the last frame shown
            if S["cut_from"] is None:
                S["cut_from"] = S["last"]
            rgb = S["cut_from"] * (1 - xf) + rgb * xf
        else:
            S["cut_from"] = None
        S["last"] = rgb
        res.append(i420(rgb.clamp(0, 1)))
    return res


def render(x, expr, reset, frs, sid=0):  # one lesson's chunk (today's path)
    global S
    S, frs, n, xs, xd, fs = _prep(x, expr, reset, frs, sid)
    wp = pipe._warp(WarpInput(feature_3d=torch.cat(fs).contiguous(), kp_source=torch.cat(xs).contiguous(),
                              kp_driving=torch.cat(xd).contiguous())).out
    return torch.stack(_finish(S, frs, n, wp)).cpu().numpy().tobytes(), n


WARP_MAX = int(os.environ.get("AV_WARP_MAX", "40"))  # the warp engine takes up to 40 frames at once (about 18 ms for 5..40)


def _padded(ts):  # always WARP_MAX frames per warp call (the last frame repeated): ONE engine shape, warmed at start
    return torch.cat(ts + ts[-1:] * (WARP_MAX - len(ts))).contiguous()


def render_many(jobs):  # AV_BATCH: the speaking chunks of several lessons (distinct sids) with ONE warp call
    P = [_prep(*j) for j in jobs]
    XS, XD, FS = ([t for p in P for t in p[k]] for k in (3, 4, 5))
    wps = [pipe._warp(WarpInput(feature_3d=_padded(FS[a:a + WARP_MAX]), kp_source=_padded(XS[a:a + WARP_MAX]),
                                kp_driving=_padded(XD[a:a + WARP_MAX]))).out[:len(XS[a:a + WARP_MAX])]
           .clone() for a in range(0, len(XS), WARP_MAX)]  # a copy: the engine may reuse its output buffer
    wp = wps[0] if len(wps) == 1 else torch.cat(wps)
    res, o = [], 0
    for S_, frs, n, *_ in P:
        res.append((_finish(S_, frs, n, wp[o:o + n]), n))
        o += n
    allf = [t for r, _n in res for t in r]
    raw = torch.stack(allf).cpu().numpy().tobytes() if allf else b""
    fb, outs, o = H * W * 3 // 2, [], 0
    for _r, n in res:
        outs.append((raw[o * fb:(o + n) * fb], n))
        o += n
    return outs


# warm-up (TensorRT, allocator)
for k in range(3):
    render(SIL, "", k == 0, [[0, k * 5 + j, 1.0] for j in range(5)])
if BATCH:  # the batched warp's one shape (a new engine shape mid-lesson stalled every lesson for about 2 s)
    for k in range(3):
        render_many([(SIL, "", k == 0, [[0, k * 5 + j, 1.0] for j in range(5)], 999)])
    SS.pop(999, None)
S.update(state=None, last=None, cut_from=None)
if os.environ.get("AV_PROFILE") == "1":  # card-load test app only: where one chunk's GPU time goes, + batch sizes
    def _t(fn, reps=10):
        torch.cuda.synchronize(); t0 = time.perf_counter()
        for _ in range(reps):
            r_ = fn()
        torch.cuda.synchronize()
        return round((time.perf_counter() - t0) * 1000 / reps, 2), r_
    PR = {}
    L0 = LIB[0]
    st_ = mg.initial_state(av0)
    PR["motion_chunk"], _ = _t(lambda: mg.generate_chunk(Chunk(audio_speech=SIL, audio_listen=SIL), av0, st_, OPT))
    mo, _s = mg.generate_chunk(Chunk(audio_speech=SIL, audio_listen=SIL), av0, st_, OPT)
    kp = KP(L0["kp"], 0)
    x_s = _transform_source(kp).contiguous()
    x_d0 = ((kp.kp.view(1, 21, 3) + E0.view(1, 21, 3)) @ kp.R) * kp.scale[..., None]
    PR["stitch_1"], x_d = _t(lambda: pipe._stitch(StitchInput(kp_source=x_s, kp_driving=x_d0.contiguous())).out)
    for b in (2, 5, 10):
        try:
            PR[f"stitch_{b}"], _ = _t(lambda: pipe._stitch(StitchInput(kp_source=x_s.repeat(b, 1, 1).contiguous(),
                                                                     kp_driving=x_d0.repeat(b, 1, 1).contiguous())).out)
        except Exception as e:
            PR[f"stitch_{b}"] = "fail " + repr(e)[:120]
    f1 = L0["f_s"][0:1].float()
    for b in (1, 5, 10, 20, 40):
        try:
            PR[f"warp_{b}"], wp = _t(lambda: pipe._warp(WarpInput(feature_3d=f1.repeat(b, 1, 1, 1, 1).contiguous(),
                                                                kp_source=x_s.repeat(b, 1, 1).contiguous(),
                                                                kp_driving=x_d.repeat(b, 1, 1).contiguous())).out)
        except Exception as e:
            PR[f"warp_{b}"] = "fail " + repr(e)[:120]
    wp1 = pipe._warp(WarpInput(feature_3d=f1, kp_source=x_s, kp_driving=x_d)).out
    for b in (1, 2, 5, 10):
        try:
            fo = torch.empty((b, 3, 512, 512), dtype=torch.float32, device="cuda")
            wb = wp1.repeat(b, *([1] * (wp1.dim() - 1))).contiguous()
            PR[f"decoder_{b}"], _ = _t(lambda: pipe._decoder(DecoderInput(feature=wb), out=DecoderOutput(output=fo)))
        except Exception as e:
            PR[f"decoder_{b}"] = "fail " + repr(e)[:120]
    face = torch.rand((1, 3, 512, 512), dtype=torch.float32, device="cuda")
    avk = Avatar(id="f", kp_info=None, f_s=None, M_grid=L0["Mg"][0], mask=L0["mask"][0].float(),
                 source=L0["src"][0].float().div(255.0), no_matting=True)
    PR["putback_1"], rgb = _t(lambda: putback_chunk(face, avk, BG, matting=pipe._matting)[0])
    PR["restore_1"], rgb2 = _t(lambda: restore(rgb, L0["crops"][0]))
    # quality variants on a REAL face (this chunk's decoder output), each as a face crop png
    fr_ = torch.empty((1, 3, 512, 512), dtype=torch.float32, device="cuda")
    pipe._decoder(DecoderInput(feature=wp1), out=DecoderOutput(output=fr_)); fr_.clamp_(0.0, 1.0)
    base_ = putback_chunk(fr_, avk, BG, matting=pipe._matting)[0]
    _srm = SRM
    SRM = None
    PR["restore_unsharp_only_1"], v_uns = _t(lambda: restore(base_, L0["crops"][0]))
    SRM = _srm
    v_full = restore(base_, L0["crops"][0])
    v_half = F.interpolate(F.interpolate(v_full, scale_factor=0.75, mode="area"), size=(H, W), mode="bilinear",
                           align_corners=False)
    cx_, cy_, sd_ = L0["crops"][0]
    hh_ = int(sd_ * 0.45)
    ya_, yb_, xa_, xb_ = max(0, int(cy_) - hh_), min(H, int(cy_) + hh_), max(0, int(cx_) - hh_), min(W, int(cx_) + hh_)
    for nm_, v_ in (("full", v_full), ("unsharp_only", v_uns), ("no_restore", base_), ("res_960x540", v_half)):
        a_ = (v_[0, :, ya_:yb_, xa_:xb_].clamp(0, 1).permute(1, 2, 0).cpu().numpy() * 255).round().astype(np.uint8)
        a_ = cv2.resize(a_, (a_.shape[1] * 2, a_.shape[0] * 2), interpolation=cv2.INTER_NEAREST)
        cv2.imwrite(f"/tmp/prof_{nm_}.png", cv2.cvtColor(a_, cv2.COLOR_RGB2BGR))
    PR["i420_1"], y_ = _t(lambda: i420(rgb2.clamp(0, 1)))
    PR["to_cpu_5"], _ = _t(lambda: torch.stack([y_] * 5).cpu().numpy().tobytes())
    PR["render_chunk"], _ = _t(lambda: render(SIL, "", False, [[0, j, 1.0] for j in range(5)]), 5)
    SRM = None  # the same chunk with SPAN off (unsharp only)
    PR["render_chunk_nospan"], _ = _t(lambda: render(SIL, "", False, [[0, j, 1.0] for j in range(5)]), 5)
    SRM = _srm
    PR["wp_shape"] = list(wp1.shape)
    Path("/tmp/av_prof.json").write_text(json.dumps(PR))
    print("PROF_JSON " + json.dumps(PR), flush=True)
    S.update(state=None, last=None, cut_from=None)
# Idle cache (6 Dec owner plan, AV_IDLE_CACHE=1; off = today): while a lesson's teacher is settled in silence (more than
# IDLE_AFTER silent chunks, no expression, on the listen loop, no crossfade), each listen-loop frame is rendered once and
# kept (I420); after that, silent moments replay the kept frames with no GPU work. Speech, the first 0.6 s after it,
# gestures and cuts are always rendered live. One cache for all lessons of this process (same teacher, same clips).
IDLE_CACHE = os.environ.get("AV_IDLE_CACHE", "0") == "1"
IDLE_AFTER = int(os.environ.get("AV_IDLE_AFTER", "3"))
FRAME_B = H * W * 3 // 2
ICACHE, QUIET, ISTAT = {}, {}, {"hit": 0, "live": 0, "kept": 0}


def from_i420(b):  # I420 bytes -> (1, 3, H, W) in [0, 1] on the GPU (BT.601 limited range), for a crossfade's start
    a = torch.frombuffer(bytearray(b), dtype=torch.uint8).cuda().float()
    y = a[:H * W].view(H, W) - 16
    u = a[H * W:H * W + H * W // 4].view(H // 2, W // 2).repeat_interleave(2, 0).repeat_interleave(2, 1) - 128
    v = a[H * W + H * W // 4:].view(H // 2, W // 2).repeat_interleave(2, 0).repeat_interleave(2, 1) - 128
    r = 1.164 * y + 1.596 * v
    g = 1.164 * y - 0.392 * u - 0.813 * v
    b_ = 1.164 * y + 2.017 * u
    return (torch.stack([r, g, b_])[None] / 255.0).clamp(0, 1)


if BATCH and os.environ.get("AV_PROFILE") == "1":  # test app only: one batch of k speaking chunks vs k one by one
    BP, rs_ = {}, np.random.default_rng(0)
    for k_ in (1, 2, 3, 4, 6, 9):
        jb_ = [((rs_.standard_normal(win) * 0.05).astype(np.float32), "", True, [[0, j, 1.0] for j in range(5)], 900 + i_)
               for i_ in range(k_)]
        for rep_ in range(4):  # first pass warms the warp engine at this batch size
            torch.cuda.synchronize(); t0_ = time.perf_counter()
            render_many([(a, e, rep_ == 0, f, sd) for a, e, _r, f, sd in jb_])
            torch.cuda.synchronize()
            BP[f"batch_{k_}"] = round((time.perf_counter() - t0_) * 1000, 1)
        torch.cuda.synchronize(); t0_ = time.perf_counter()
        for a, e, _r, f, sd in jb_:
            render(a, e, False, f, sd)
        torch.cuda.synchronize()
        BP[f"serial_{k_}"] = round((time.perf_counter() - t0_) * 1000, 1)
    for i_ in range(900, 909):
        SS.pop(i_, None)
    print("BATCH_PROF " + json.dumps(BP), flush=True)
    _pf = Path("/tmp/av_prof.json")
    _pf.write_text(json.dumps({**(json.loads(_pf.read_text()) if _pf.exists() else {}), **BP}))
print("loaded", round(time.time() - t_load, 1), "idle_cache", IDLE_CACHE, "batch", BATCH, flush=True)
out.write(("READY " + json.dumps({"clips": [L["n"] for L in LIB]}) + "\n").encode()); out.flush()


def _decide(job, x):  # idle cache: a cache hit (bytes, n) or a live chunk (args, listen, kept frames)
    sid_, expr_ = int(job.get("sid", 0)), job.get("expr", "")
    kf = [job["fr"][i] for i in KEEP if i < len(job["fr"])]
    quiet = float(np.abs(x).max()) < 1e-4 if len(x) else True
    QUIET[sid_] = QUIET.get(sid_, 0) + 1 if quiet else 0
    st_ = SS.get(sid_)
    settled = (IDLE_CACHE and quiet and QUIET[sid_] > IDLE_AFTER and not job.get("reset") and expr_ == "" and
               st_ is not None and st_["state"] is not None and float(st_["cur"].abs().max()) < 2e-3)
    listen = settled and all(int(f[0]) == 0 and float(f[2]) >= 1.0 for f in kf)
    if listen and kf and all(int(f[1]) in ICACHE for f in kf):
        st_["last"] = from_i420(ICACHE[int(kf[-1][1])])  # a following cut crossfades from what was really shown
        st_["cut_from"] = None
        ISTAT["hit"] += 1
        return (b"".join(ICACHE[int(f[1])] for f in kf), len(kf)), None
    ISTAT["live"] += 1
    return None, ((x, expr_, bool(job.get("reset")), job["fr"], sid_), listen, kf)


def _keep(listen, kf, buf, n):  # settled silence on the listen loop: keep these frames for the next times
    if listen and n == len(kf):
        for j, f in enumerate(kf):
            if int(f[1]) not in ICACHE:
                ICACHE[int(f[1])] = buf[j * FRAME_B:(j + 1) * FRAME_B]
                ISTAT["kept"] += 1


if BATCH:  # AV_BATCH=1: every request waiting when the card is free is served together (one warp for all lessons)
    import select
    RB, JB = bytearray(), win * 4

    def _parse():
        got = []
        while True:
            i = RB.find(b"\n")
            if i < 0 or len(RB) < i + 1 + JB:
                return got
            got.append((json.loads(bytes(RB[:i])), np.frombuffer(bytes(RB[i + 1:i + 1 + JB]), np.float32).copy()))
            del RB[:i + 1 + JB]

    def read_jobs():  # at least one request (waits), plus every other one already sent
        while True:
            while select.select([0], [], [], 0)[0]:
                b = os.read(0, 1 << 22)
                if not b:
                    return _parse() or None
                RB.extend(b)
            got = _parse()
            if got:
                return got
            b = os.read(0, 1 << 22)
            if not b:
                return None
            RB.extend(b)

    BSTAT = {"batches": 0, "live_chunks": 0, "max_batch": 0}
    while True:
        jobs = read_jobs()
        if jobs is None:
            break
        torch.cuda.synchronize(); t0 = time.perf_counter()
        done, pend, sent = [None] * len(jobs), [], 0

        def flush():
            if pend:
                outs = render_many([a for _i, a, _l, _k in pend])
                BSTAT["batches"] += 1; BSTAT["live_chunks"] += len(pend)
                BSTAT["max_batch"] = max(BSTAT["max_batch"], len(pend))
                for (i, _a, l_, k_), (buf, n) in zip(pend, outs):
                    _keep(l_, k_, buf, n)
                    done[i] = (buf, n)
                pend.clear()

        for i, (job, x) in enumerate(jobs):
            sid_ = int(job.get("sid", 0))
            if any(a[4] == sid_ for _i, a, _l, _k in pend) or job.get("nospan"):
                flush()  # the same lesson twice: its earlier chunk first (its state); nospan: offline, alone
            if job.get("nospan"):
                _srm_keep, SRM = SRM, None
                done[i] = render(x, job.get("expr", ""), bool(job.get("reset")), job["fr"], sid_)
                SRM = _srm_keep
                continue
            hit, live = _decide(job, x)
            if hit is not None:
                done[i] = hit
            else:
                pend.append((i, *live))
            while sent < len(done) and done[sent] is not None:  # answers go back in the order asked
                ms = (time.perf_counter() - t0) * 1000
                out.write(f"CH {done[sent][1]} {ms:.1f}\n".encode()); out.write(done[sent][0]); sent += 1
            out.flush()
        flush()
        ms = (time.perf_counter() - t0) * 1000
        while sent < len(done):
            out.write(f"CH {done[sent][1]} {ms:.1f}\n".encode()); out.write(done[sent][0]); sent += 1
        out.flush()
        if BSTAT["batches"] and BSTAT["batches"] % 500 == 0:
            print("BATCH " + json.dumps({**BSTAT, **ISTAT}), file=sys.stderr, flush=True)
    sys.exit(0)
inp = sys.stdin.buffer
while True:
    line = inp.readline()
    if not line:
        break
    job = json.loads(line)
    x = np.frombuffer(inp.read(win * 4), np.float32)
    torch.cuda.synchronize(); t0 = time.perf_counter()
    _srm_keep = SRM
    if job.get("nospan"):  # offline comparison only: this chunk with SPAN off (unsharp only)
        SRM = None
    sid_, expr_ = int(job.get("sid", 0)), job.get("expr", "")
    kf = [job["fr"][i] for i in KEEP if i < len(job["fr"])]
    quiet = float(np.abs(x).max()) < 1e-4 if len(x) else True
    QUIET[sid_] = QUIET.get(sid_, 0) + 1 if quiet else 0
    st_ = SS.get(sid_)
    settled = (IDLE_CACHE and quiet and QUIET[sid_] > IDLE_AFTER and not job.get("reset") and expr_ == "" and
               st_ is not None and st_["state"] is not None and float(st_["cur"].abs().max()) < 2e-3)
    listen = settled and all(int(f[0]) == 0 and float(f[2]) >= 1.0 for f in kf)
    if listen and kf and all(int(f[1]) in ICACHE for f in kf):  # idle cache: the listen loop's kept frames, no GPU work
        buf, n = b"".join(ICACHE[int(f[1])] for f in kf), len(kf)
        st_["last"] = from_i420(ICACHE[int(kf[-1][1])])  # a following cut crossfades from what was really shown
        st_["cut_from"] = None
        ISTAT["hit"] += 1
    else:
        buf, n = render(x, expr_, bool(job.get("reset")), job["fr"], sid_)
        ISTAT["live"] += 1
        if listen and n == len(kf):  # settled silence on the listen loop: keep these frames for the next times
            for j, f in enumerate(kf):
                if int(f[1]) not in ICACHE:
                    ICACHE[int(f[1])] = buf[j * FRAME_B:(j + 1) * FRAME_B]
                    ISTAT["kept"] += 1
    SRM = _srm_keep
    ms = (time.perf_counter() - t0) * 1000
    if (ISTAT["hit"] + ISTAT["live"]) % 500 == 0:
        print("IDLE_CACHE " + json.dumps(ISTAT), file=sys.stderr, flush=True)
    out.write(f"CH {n} {ms:.1f}\n".encode()); out.write(buf); out.flush()
"""


# claude/lms-avatar-motion (8 Dec, plan step 1: why the card falls behind): AV_PROF=1 records, for the card's process,
# every Python garbage-collection pause >= 5 ms (generation, ms, wall time) and every event-loop stall >= 30 ms (a 10 ms
# sampler that wakes late), printed as PARENT_PROF at the end of each lesson. Off by default (no cost).
_PROF = {"on": False, "gc": [], "lag": [], "t0": None}


def _prof_start(loop):
    import asyncio
    import gc as _gc
    import time
    if _PROF["on"] or os.environ.get("AV_PROF", "0") != "1":
        return
    _PROF.update(on=True, t0=time.time())
    st_ = {}

    def cb(phase, info):
        if phase == "start":
            st_["t"] = time.perf_counter()
        elif "t" in st_:
            ms = (time.perf_counter() - st_.pop("t")) * 1000
            if ms >= 5 and len(_PROF["gc"]) < 400:
                _PROF["gc"].append([round(time.time() - _PROF["t0"], 2), info.get("generation"), round(ms, 1),
                                    info.get("collected", 0)])
    _gc.callbacks.append(cb)

    async def sampler():
        while True:
            t = time.perf_counter()
            await asyncio.sleep(0.01)
            lag = (time.perf_counter() - t - 0.01) * 1000
            if lag >= 30 and len(_PROF["lag"]) < 400:
                _PROF["lag"].append([round(time.time() - _PROF["t0"], 2), round(lag, 1)])
    loop.create_task(sampler())


def _prof_dump(tag):
    import json
    if not _PROF["on"]:
        return
    g, l_ = _PROF["gc"], _PROF["lag"]
    print("PARENT_PROF " + json.dumps({"tag": tag, "gc_n": len(g), "gc_ms_max": max([x[2] for x in g] + [0]),
                                     "gc_ms_sum": round(sum(x[2] for x in g), 1), "gc_gen2": sum(1 for x in g if x[1] == 2),
                                     "lag_n": len(l_), "lag_ms_max": max([x[1] for x in l_] + [0]),
                                     "gc": g[:10], "lag": l_[:16]}), flush=True)


def _pct(v, key):
    import numpy as np
    if not v:
        return {}
    a = np.array(v, np.float64)
    return {f"{key}_p50": round(float(np.percentile(a, 50)), 1), f"{key}_p95": round(float(np.percentile(a, 95)), 1),
            f"{key}_max": round(float(a.max()), 1), f"{key}_n": len(v)}


# the test script: (time s, gesture, expression preset, sentence seconds)
BODY_SCRIPT = [[0.6, "explain", "", 3.2], [5.0, "point", "", 3.0], [9.4, "count", "", 3.2], [14.0, "praise", "praise", 2.8],
               [18.4, "ask", "curious", 3.0], [22.8, "emphasis", "", 3.0], [27.0, "encourage", "enc", 2.6]]


class BodySched:
    """Which clip frame each output frame shows. A sentence starts its gesture at its first audio sample; between
    sentences the listen clip loops ping-pong. All clips start and end at the shared start pose; a switch that is not
    at that pose crossfades over 4 frames."""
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
            if self.c == 0:  # listen: ping-pong
                if not 0 <= self.i + self.d < self.lens[0]:
                    self.d = -self.d
                self.i += self.d
            else:
                self.i += 1
                if self.i >= self.lens[self.c]:  # the gesture is over: back to listening (same pose)
                    self.c, self.i, self.d = 0, 0, 1
        return fr


class ChainSched:
    """AV_MT_LISTEN chain (head framing, HD chain set): the listening clips one after another in random order (never
    the same clip twice in a row), always forward. Every clip starts and ends on the start pose, so the cut between
    two clips is seamless and a sentence start does not restart anything (the mouth is drawn on whatever plays)."""

    def __init__(self, lens, seed=None):
        import random
        self.lens, self.rng = lens, random.Random(seed)
        self.c, self.i = self.rng.randrange(len(lens)), 0

    def start(self, gesture):
        pass

    def next5(self):
        fr = []
        for _ in range(5):
            fr.append([self.c, self.i, 1.0])
            self.i += 1
            if self.i >= self.lens[self.c]:
                nxt = self.rng.randrange(len(self.lens) - 1) if len(self.lens) > 1 else 0
                self.c, self.i = (nxt + (nxt >= self.c) if len(self.lens) > 1 else 0), 0
        return fr


class MotionSched:
    """Two sets in one library (motion plan step 1): calm listening clips while the teacher is silent, speaking clips
    while he talks, each set chained in random order. Every clip starts and ends on the start pose; a switch of set
    (speech start / end) goes to the new set's clip start with the 4-frame crossfade (none when already at the pose).
    rhythm (step 2a, CPU only): while speaking, a stressed syllable (a 20 ms energy jump of 6 dB over the running
    level after >= 150 ms of lower level) jumps to a nod piece, a question sentence (expr curious / gesture ask) to a
    brow-raise piece, a pause (>= 0.4 s quiet inside speech) to a calm clip; at most one piece per 1.2 s. A piece is
    (clip, first frame); the clip then plays on to its end (back at the start pose)."""
    XF = (0.25, 0.5, 0.75, 1.0)

    def __init__(self, lens, roles, pieces=None, rhythm=False, seed=None):
        import random
        self.lens, self.rng, self.rhythm = lens, random.Random(seed), rhythm
        self.sets = {"listen": list(roles.get("listen") or [0]), "speak": list(roles.get("speak") or roles.get("listen") or [0])}
        self.pieces = pieces or {}
        self.mode, self.talking, self.xf = "listen", False, []
        self.c, self.i = self.rng.choice(self.sets["listen"]), 0
        self.lvl, self.low, self.quiet, self.since, self.q_cue = -40.0, 0, 0, 99, False
        self.log = {"switch": 0, "nod": 0, "brow": 0, "pause": 0}

    def _go(self, c, i=0):
        at_pose = self.i == 0 or self.i >= self.lens[self.c] - 1
        self.xf = [] if (at_pose and i == 0) else list(self.XF)
        self.c, self.i = c, i

    def _pick(self, mode):
        pool = [x for x in self.sets[mode] if x != self.c] or self.sets[mode]
        return self.rng.choice(pool)

    def start(self, gesture):  # a sentence starts (BodySched interface): speech is on
        self.talking = True

    def cue(self, expr, gesture):  # the sentence's expression / gesture: a question raises the brows (rhythm)
        self.q_cue = self.rhythm and (expr == "curious" or gesture == "ask")

    def audio(self, x):  # the chunk's 16 kHz samples (look-ahead included: only the first 200 ms are used)
        if not (self.rhythm and self.mode == "speak"):
            return
        import numpy as np
        x = np.asarray(x[:3200], np.float32)
        ev = None
        for k in range(len(x) // 320):
            seg = x[k * 320:(k + 1) * 320]
            db = 20 * np.log10(float(np.sqrt((seg * seg).mean())) + 1e-6)
            if db < -42:
                self.quiet += 1
                self.low += 1
                continue
            if db > self.lvl + 6 and self.low >= 8:
                ev = ev or "nod"
            self.low = self.low + 1 if db < self.lvl + 2 else 0
            self.lvl += 0.05 * (db - self.lvl)
            if self.quiet >= 20:
                ev = "pause"
            self.quiet = 0
        if self.quiet >= 20 and ev is None:
            ev = "pause"
        self.since += 1
        if self.q_cue and self.since >= 6 and self.pieces.get("brow"):  # a question: the brow raise first
            ev, self.q_cue = "brow", False
        if ev and self.since >= 6:
            pcs = self.pieces.get(ev) or []
            if ev == "pause":
                self._go(self._pick("listen"), 0)
            elif pcs:
                c, f0 = pcs[self.rng.randrange(len(pcs))]
                self._go(int(c), int(f0))
            else:
                return
            self.since = 0
            self.log[ev] += 1

    def next5(self):
        want = "speak" if self.talking else "listen"
        if want != self.mode:
            self.mode = want
            self._go(self._pick(want), 0)
            self.log["switch"] += 1
        fr = []
        for _ in range(5):
            xf = self.xf.pop(0) if self.xf else 1.0
            fr.append([self.c, self.i, xf])
            self.i += 1
            if self.i >= self.lens[self.c]:
                self.c, self.i = self._pick(self.mode), 0
        return fr


class StillSched:
    """calmlive: hold the still frame (library frame 0); at random 2-6 s gaps (livemotion.BlinkTimer) play the blink
    segment [b0..b1] once and go back to the still frame. The head's motion is added by the MuseTalk child."""

    def __init__(self, lens, blink, cfg, seed=0):
        import sys as _sys
        _sys.path.insert(0, str(Path(__file__).resolve().parent / "hyb"))
        _sys.path.insert(0, "/opt/mtlib")
        import livemotion
        self.lens, (self.b0, self.b1) = lens, (int(blink[0]), int(blink[1]))
        self.bt, self.i, self.t = livemotion.BlinkTimer(cfg, seed), 0, 0.0

    def start(self, gesture):
        pass

    def next5(self):
        fr = []
        for _ in range(5):
            if self.i == 0 and self.bt.due(self.t):
                self.i = self.b0
            fr.append([0, self.i, 1.0])
            self.i = self.i + 1 if 0 < self.i < self.b1 else 0
            self.t += 0.04
        return fr


def _sched(self):
    st_ = getattr(self, "mt_still", None)
    if st_:
        return StillSched(self.lens, st_["blink"], st_["cfg"], seed=int(getattr(self, "sid", 0) or 0))
    mm = getattr(self, "mt_motion", None)
    if mm:
        return MotionSched(self.lens, mm.get("roles") or {}, mm.get("pieces"), rhythm=os.environ.get("AV_MT_MOTION") == "rhythm")
    return ChainSched(self.lens) if getattr(self, "mt_chain", False) else BodySched(self.lens)


CHAR_INDEX = "/work/chars/index.json"  # the character factory's registry (modal_factory.py)


def _mt_chars():
    """claude/lms-avatar-factory: MuseTalk teachers made by the teacher factory (avatar-hybrid/factory). live.json
    musetalk.characters {character_id: block} reaches the app as AV_MT_CHARS (deploy_body.sh); a block
    (factory/config.py character_block) = the teacher's own calmlive HD set (hd_dir, hd_mat), UNet, head window
    (head_cx, head_h) and live_motion with HIS calibrated head mask. Publishing = a small PR adding the block (the
    owner approves). AV_LOAD_CHAR (test app avatar-live-load4f only): one unpublished block the factory's card check
    loads as the card's teacher. Neither set (today) = {} and nothing changes."""
    import json
    import re
    try:
        d = json.loads(os.environ.get("AV_MT_CHARS") or "{}")
    except Exception:  # noqa: BLE001
        d = {}
    if AV_LOAD and os.environ.get("AV_LOAD_CHAR"):
        try:
            c_ = json.loads(os.environ["AV_LOAD_CHAR"])
            d[c_["id"]] = c_
        except Exception:  # noqa: BLE001
            pass
    return {k: v for k, v in d.items() if isinstance(v, dict) and re.fullmatch(r"c_[0-9a-f]{12}", k) and v.get("hd_dir")}


MT_CHARS = _mt_chars() if AV_MT else {}


def _test_cid():
    import json
    try:
        c_ = json.loads(os.environ.get("AV_LOAD_CHAR") or "{}").get("id", "") if AV_LOAD else ""
    except Exception:  # noqa: BLE001
        c_ = ""
    return c_ if c_ in MT_CHARS else ""


TEST_CID = _test_cid()  # the factory card check's teacher ("" everywhere else: lessons without a character = today's)


def _hd_set_at(d, mat):
    """(w, h, head centre x, head window height) of a factory teacher's HD set, or None when it is not there."""
    import json
    try:
        m = json.loads(Path(d, "meta.json").read_text())
        if not (Path(d, f"{m['names'][0]}.mp4").exists() and Path(MT_DIR, mat, "lib.npz").exists()):
            return None
        return int(m["w"]), int(m["h"]), int(m["head_cx"]), int(m["head_h"])
    except Exception:  # noqa: BLE001
        return None


def published_character(cid: str):
    """The live data of a PUBLISHED factory character, or None. Reads the registry fresh from the volume."""
    import json
    import re

    if cid and cid in MT_CHARS:  # a factory MuseTalk teacher (live.json musetalk.characters, or the card check's)
        return {"musetalk": MT_CHARS[cid], "portrait": MT_CHARS[cid].get("portrait")}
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


def _child_start(self, cid, ch):
    """(Re)start the model child on a portrait: the current teacher (cid "") or a published factory character."""
    import json
    import subprocess

    if self.p is not None:
        try:
            self.p.stdin.close()
            self.p.wait(timeout=10)
        except Exception:  # noqa: BLE001
            self.p.kill()
    bdir = ((ch or {}).get("body") if ch else BODY_DEFAULT) if AV_BODY else None
    if bdir and not Path(bdir, "g_listen.feat.pt").exists():
        bdir = None  # no body library for this teacher: head-only
    self.renderer = "liveportrait"
    global BW, BH, HEAD_CX, HEAD_H
    BW, BH, HEAD_CX, HEAD_H = HEAD_720[0], HEAD_720[1], HEAD_720[2], HEAD_720[4]  # the 720p clips unless the HD set loads
    mt_ch = (ch or {}).get("musetalk") if AV_MT else None  # a factory teacher: his own set, UNet and head mask
    hd_dir, hd_mat = (mt_ch["hd_dir"], mt_ch["hd_mat"]) if mt_ch else (HD_DIR, HD_MAT)
    hd = (_hd_set() if (AV_MT and AV_MT_HD and AV_FRAMING == "head" and bdir == BODY_DEFAULT and not cid) else None)
    if mt_ch:
        hd = _hd_set_at(hd_dir, hd_mat) if (AV_MT_HD and AV_FRAMING == "head") else None
        if hd is None:
            raise RuntimeError(f"factory teacher {cid}: HD head framing off or set not on the volumes ({hd_dir})")
        hd = (hd[0], hd[1], int(mt_ch.get("head_cx") or hd[2]), int(mt_ch.get("head_h") or hd[3]))
    elif AV_MT and AV_MT_HD and AV_FRAMING == "head" and hd is None:
        print("AV_RENDERER musetalk: HD head set asked for but not on the volumes, the 720p clips instead", flush=True)
    if hd:
        BW, BH, HEAD_CX, HEAD_H = hd
    self.mt_chain = bool(hd and (AV_MT_CHAIN or mt_ch))
    _hm = json.loads(Path(hd_dir, "meta.json").read_text()) if self.mt_chain else {}
    hd_names = _hm["names"] if self.mt_chain else ["g_listen"]
    self.mt_motion = ({"roles": {k: [hd_names.index(n) for n in v if n in hd_names] for k, v in (_hm.get("roles") or {}).items()},
                       "pieces": _hm.get("pieces")} if (hd and AV_MT_SETS and not mt_ch) else None)
    mt_cfg = ({"dir": hd_dir, "names": hd_names, "mat": f"{MT_DIR}/{hd_mat}/lib.npz", "w": BW, "h": BH, "face_px": 256}
              if hd else {"dir": bdir, "names": [f"g_{g}" for g in GESTURES], "mat": f"{MT_DIR}/mat/lib.npz"})
    if AV_FRAMING == "head":
        mt_cfg.update(HEAD_BROWS)
        # 7 Dec owner (6:20 PM): the head stays put (the library frames moved with the face; AV_MT_STAB=1 = on, off by default: run 47865249942 added jitter)
        mt_cfg["stab"] = os.environ.get("AV_MT_STAB", "0") == "1"
    # claude/lms-avatar-mt-finetune: the generated lower face colour-matched to the library frame (LAB, skin ring)
    _cm = os.environ.get("AV_MT_COLOR", "0")  # 0 = off (today); 1 / local = low-frequency LAB match; global = mean / std
    mt_cfg["color_match"] = False if _cm in ("0", "") else ("global" if _cm == "global" else "local")
    self.mt_still = None
    if hd and (AV_MT_LIVE or mt_ch):  # calmlive: the child makes the head's micro-motion (live.json musetalk.live_motion)
        mt_cfg["live_motion"] = mt_ch["live_motion"] if mt_ch else json.loads(os.environ.get("AV_MT_LIVE_MOTION") or "{}")
        self.mt_still = {"blink": _hm.get("blink") or [1, max(1, int(_hm["lens"][0]) - 1)], "cfg": mt_cfg["live_motion"]}
    if (AV_MT and os.environ.get("AV_FPS_OUT") == "20"
            and (mt_ch or (bdir == BODY_DEFAULT and not cid and Path(MT_DIR, "mat/lib.npz").exists()))):
        try:  # MuseTalk 1.5 for the default teacher; today's child below if it does not start
            t_ = __import__("time").time()
            nles = max(AV_PER_CARD, AV_LOAD_SLOTS if AV_LOAD else 1)
            ring = {}
            if MT_PIPE2:  # frames come back through a shared-memory ring (memfd, handed to the child)
                import mmap
                slots = MT_RING * nles
                fd = os.memfd_create("mt_ring")
                os.ftruncate(fd, slots * 4 * BW * BH * 3 // 2)
                self.mt_mm = mmap.mmap(fd, slots * 4 * BW * BH * 3 // 2)
                ring = {"shm_fd": fd, "shm_slots": slots}
            self.p = subprocess.Popen(
                [os.environ.get("AV_MT_PY", "/opt/mt/bin/python"), os.environ.get("AV_MT_CHILD", "/opt/mtlib/musetalk_live.py"), json.dumps({
                    **mt_cfg,
                    "models": f"{MT_DIR}/musetalk/models", "lessons": nles, **ring,
                    "gather_ms": float(os.environ.get("AV_MT_GATHER_MS", "40"))})],
                cwd=os.environ.get("AV_MT_CWD", "/opt/MuseTalk"), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                pass_fds=(ring["shm_fd"],) if ring else (),
                env={**os.environ, "HF_HOME": f"{MT_DIR}/hf", "HF_HUB_OFFLINE": "1", "PYTHONUNBUFFERED": "1",
                     **({"MT_UNET": mt_ch.get("unet") or ""} if mt_ch else {})})
            if ring:
                os.close(ring["shm_fd"])
            while True:
                line = self.p.stdout.readline()
                if not line:
                    raise RuntimeError("MuseTalk child did not start")
                if line.startswith(b"READY {"):
                    self.mode, self.lens = "body", json.loads(line[6:])["clips"]
                    break
            self.mt_pipe = _CardPipe(self.p, self.mt_mm, ring["shm_slots"]) if ring else None
            self.char, self.renderer = cid, "musetalk"
            self.mt_set = (f"teacher {mt_ch.get('teacher', cid)}" if mt_ch else f"hd x{AV_MT_HD_SCALE:g}") if hd else "720"
            print("AV_RENDERER musetalk ready in", round(__import__("time").time() - t_, 1), "s, clips", self.lens,
                  "set", self.mt_set, f"{BW}x{BH}", flush=True)
            return
        except Exception as e:  # noqa: BLE001
            print("AV_RENDERER musetalk failed, today's child instead:", type(e).__name__, str(e)[:300], flush=True)
            try:
                self.p.kill()
            except Exception:  # noqa: BLE001
                pass
            self.p = None
            BW, BH, HEAD_CX, HEAD_H = HEAD_720[0], HEAD_720[1], HEAD_720[2], HEAD_720[4]
            if mt_ch:  # a factory teacher has no LivePortrait files: the lesson fails cleanly
                raise
    if bdir:
        Path("/tmp/av_body_runner.py").write_text(AV_BODY_RUNNER)
        args = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "/tmp/av_body_runner.py",
                # a character's gesture alias (e.g. encourage -> praise): that slot loads the other gesture's clip
                json.dumps({"dir": bdir, "names": [f"g_{((ch or {}).get('gesture_alias') or {}).get(g, g)}" for g in GESTURES],
                            "presets": AV_EXPR,
                            "dirs": "/work/avtr1/expr_dirs.json", "head_clamp": 12})]
    else:
        args = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "/tmp/av_live_runner.py",
                ch["portrait"] if ch else "/root/inputs/teacher_m2_portrait_sq.png", "/work/avtr1/expr_dirs.json",
                json.dumps(AV_EXPR), "/tmp/warm.wav"] + ([json.dumps({"lo": ch["lo"], "hi": ch["hi"]})] if ch else [])
    self.p = subprocess.Popen(args, cwd="/opt/avtr1", stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    while True:  # anything the launcher itself prints before the model is up is skipped
        line = self.p.stdout.readline()
        if not line:
            raise RuntimeError("model did not start")
        if line.strip() == b"READY":
            self.mode, self.lens = "head", None
            break
        if line.startswith(b"READY {"):
            self.mode, self.lens = "body", json.loads(line[6:])["clips"]
            break
    self.char = cid

def _child_use(self, cid):
    """Switch to a character before a session. Only published factory characters; "" = the current teacher (on the
    factory's card check: the teacher under test)."""
    import time

    cid = cid or TEST_CID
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

def _child_chunk(self, x, expr, reset, brand=None):  # one 200 ms chunk through the child (about 70 ms), logo burned in
    import json

    import numpy as np

    fb = AV_W * AV_H * 3 // 2
    self.p.stdin.write((json.dumps({"chunk": 1, "expr": expr, "reset": reset}) + "\n").encode())
    self.p.stdin.write(x.astype(np.float32).tobytes())
    self.p.stdin.flush()
    h = self.p.stdout.readline().split()
    buf = self.p.stdout.read(int(h[1]) * fb)
    return [(brand or self.brand)(buf[k:k + fb]) for k in range(0, len(buf), fb)]

class _BodyPipe:
    """AV_BATCH=1: several lessons send their chunks to the shared child without waiting for each other (the child
    serves all waiting chunks together); answers come back in the order asked, and a reader thread hands them out."""

    def __init__(self, p):
        import collections
        import threading

        self.p, self.wl, self.q = p, threading.Lock(), collections.deque()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        fb = BW * BH * 3 // 2
        try:
            while True:
                h = self.p.stdout.readline().split()
                if not h:
                    break
                buf = self.p.stdout.read(int(h[1]) * fb)
                w = self.q.popleft()
                w[1] = (h, buf)
                w[0].set()
        except Exception as e:  # noqa: BLE001
            print("body pipe:", type(e).__name__, e, flush=True)
        finally:
            while self.q:
                self.q.popleft()[0].set()

    def send(self, head, x):
        import threading

        w = [threading.Event(), None]
        with self.wl:
            self.q.append(w)
            self.p.stdin.write(head)
            self.p.stdin.write(x)
            self.p.stdin.flush()
        return w

    @staticmethod
    def wait(w):
        if not w[0].wait(30) or w[1] is None:
            raise RuntimeError("body child gave no answer")
        return w[1]


_BODY_PIPES = {}
MT_PHASES = max(1, int(os.environ.get("AV_MT_PHASES", "1") or 1))  # MuseTalk card clock slots (live.json musetalk.phases)
_MT_PH = {}  # lesson sid -> its phase slot on this card


MT_PIPE2 = os.environ.get("AV_MT_PIPE2", "0") == "1"  # 7 Dec owner GO: the parent's fast path (below)
MT_LEAD = float(os.environ.get("AV_MT_LEAD_S", "0.04"))  # a lesson makes its chunk this long before its tick
MT_RING = 8  # shared-memory reply slots per lesson seat


class _CardPipe:
    """AV_MT_PIPE2 (7 Dec owner GO, MuseTalk 13 per card): the card's link to its MuseTalk child, off the event loop.
    - A sender thread on the card clock: lessons drop their chunk for tick tk (made MT_LEAD early); the thread sends
      every chunk of the oldest tick in ONE write as soon as all the card's lessons have dropped theirs, or at tk.
    - Frames come back through shared memory (a memfd ring the child writes; the pipe carries one header line per
      chunk with its slot): the parent reads views, no frame bytes through the pipe.
    - Its tick lateness (send time - tk) is kept for the stats."""

    def __init__(self, p, mm, slots):
        import collections
        import threading
        self.p, self.mm, self.slots = p, mm, slots
        self.cv = threading.Condition()
        self.box, self.q, self.seen = [], collections.deque(), {}
        self.lag = collections.deque(maxlen=5000)
        threading.Thread(target=self._send, daemon=True).start()
        threading.Thread(target=self._read, daemon=True).start()

    def drop(self, sid, tk, head, x):
        import threading
        w = [threading.Event(), None]
        with self.cv:
            self.box.append((tk, sid, head, x, w))
            self.cv.notify()
        return w

    def _send(self):
        import time
        while True:
            with self.cv:
                while not self.box:
                    self.cv.wait()
                while True:
                    n = min(b[0] for b in self.box)
                    now = time.time()
                    act = {s_ for s_, ts in self.seen.items() if now - ts < 1.0}
                    have = {b[1] for b in self.box if b[0] <= n + 1e-3}
                    if act <= have or now >= n:
                        break
                    self.cv.wait(min(n - now, 0.05))
                take = [b for b in self.box if b[0] <= n + 1e-3]
                self.box = [b for b in self.box if b[0] > n + 1e-3]
                now = time.time()
                for tk, sid, _h, _x, w in take:
                    self.seen[sid] = now
                    self.lag.append((now - tk) * 1000)
                    self.q.append(w)
            try:
                self.p.stdin.write(b"".join(h + x for _tk, _s, h, x, _w in take))
                self.p.stdin.flush()
            except Exception as e:  # noqa: BLE001
                print("card pipe send:", type(e).__name__, e, flush=True)
                for *_r, w in take:
                    w[0].set()

    def _read(self):
        cb = 4 * BW * BH * 3 // 2
        try:
            while True:
                h = self.p.stdout.readline().split()
                if not h:
                    break
                sl = int(h[3])
                w = self.q.popleft()
                w[1] = (h, memoryview(self.mm)[sl * cb:(sl + 1) * cb])
                w[0].set()
        except Exception as e:  # noqa: BLE001
            print("card pipe read:", type(e).__name__, e, flush=True)
        finally:
            while self.q:
                self.q.popleft()[0].set()

    def stats(self):
        v = sorted(self.lag)
        q = lambda f: round(v[min(len(v) - 1, int(len(v) * f))], 1) if v else None  # noqa: E731
        return {"send_after_tick_ms_p50": q(0.5), "send_after_tick_ms_p95": q(0.95), "send_after_tick_ms_max": q(1.0),
                "send_n": len(v)}


def _mt_phase_take(sid):
    """The least-used phase slot among the card's running lessons (sid's own earlier slot not counted)."""
    _MT_PH.pop(sid, None)
    use = [0] * MT_PHASES
    for v in _MT_PH.values():
        use[v % MT_PHASES] += 1
    ph = min(range(MT_PHASES), key=lambda i: (use[i], i))
    _MT_PH[sid] = ph
    return ph


def _body_batched(self):  # AV_BATCH=1 and this lesson shares the card's one body child
    return os.environ.get("AV_BATCH") == "1" and getattr(self, "plock", None) is not None


def _child_body_send(self, x, expr, reset, fr, brand=None):
    """AV_BATCH: send one chunk to the shared child now (in order); returns a function that waits for its frames.
    A lesson can then ask for its next chunk on time while this one is still being made (no round-trip stall)."""
    import json

    import numpy as np

    fb = BW * BH * 3 // 2
    with self.plock:
        bp = _BODY_PIPES.get(id(self.p))
        if bp is None or bp.p is not self.p:
            bp = _BODY_PIPES[id(self.p)] = _BodyPipe(self.p)
    w = bp.send((json.dumps({"expr": expr, "reset": reset, "fr": fr, "sid": getattr(self, "sid", 0),
                             "ph": getattr(self, "mt_ph", 0), "tk": getattr(self, "mt_tk", None)}) + "\n").encode(),
                x.astype(np.float32).tobytes())

    def frames():
        h, buf = bp.wait(w)
        self.body_ms.append(float(h[2]))
        mv, b_ = memoryview(buf), (brand or self.brand_body)  # slices without copies (the brand copies once)
        return [f if isinstance(f, (bytes, bytearray)) else bytes(f) for f in (b_(mv[k:k + fb]) for k in range(0, len(buf), fb))]
    return frames


def _child_chunk_body(self, x, expr, reset, fr, brand=None):  # one 200 ms chunk (5 clip frames) through the body child
    import json

    import numpy as np

    import contextlib

    fb = BW * BH * 3 // 2
    if _body_batched(self):  # a shared child, batched
        return _child_body_send(self, x, expr, reset, fr, brand)()
    with (getattr(self, "plock", None) or contextlib.nullcontext()):  # a child shared by several lessons
        self.p.stdin.write((json.dumps({"expr": expr, "reset": reset, "fr": fr, "sid": getattr(self, "sid", 0),
                                        **({"nospan": True} if getattr(self, "nospan", False) else {})}) + "\n").encode())
        self.p.stdin.write(x.astype(np.float32).tobytes())
        self.p.stdin.flush()
        h = self.p.stdout.readline().split()
        buf = self.p.stdout.read(int(h[1]) * fb)
    self.body_ms.append(float(h[2]))
    return [(brand or self.brand_body)(buf[k:k + fb]) for k in range(0, len(buf), fb)]


@app.cls(image=av_live, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=3900, scaledown_window=120,
         max_containers=AV_SESSIONS, min_containers=0)  # timeout > AV_MAX_S: a call is cut at its timeout; no
# @modal.concurrent: one input (one lesson) per container, so a new room gets a free or a new container, never a busy one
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
        self.p, self.char, self.body_ms = None, None, []
        self._start("", None)
        print("AV LIVE ready in", round(time.time() - t, 1), "s", flush=True)
        self.logo = None
        if os.environ.get("AV_LOGO", "1") != "0":
            try:  # never let the logo stop the teacher from starting
                self.logo = LogoI420(LOGO_PNG, AV_W, AV_H)
            except Exception as e:  # noqa: BLE001
                print("logo off:", type(e).__name__, e, flush=True)
        self.brand = self.logo or (lambda f: f)
        self.brand_body = (lambda f: f)
        if self.logo is not None:
            try:
                self.logo_body = LogoI420(LOGO_PNG, BW, BH)
                self.brand_body = self.logo_body
            except Exception as e:  # noqa: BLE001
                print("logo (body) off:", type(e).__name__, e, flush=True)

    # the model child and its chunk calls (module functions, shared with the card-load test's slots)
    _start, _use, _chunk, _chunk_body = _child_start, _child_use, _child_chunk, _child_chunk_body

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
    def body_test(self, secs: float = 30.0, character_id: str = "", script: list | None = None,
                  nospan: bool = False) -> dict:
        """Offline replay of the session's body path (same child, scheduler, chunking, logo), no LiveKit: sentences
        with gestures at the script's times; returns an mp4 (with the audio) and the timings."""
        import subprocess
        import time

        import numpy as np

        t_in = time.time()
        ch = self._use(character_id or "")
        if ch is None or self.mode != "body":
            return {"error": f"body mode not available (mode {getattr(self, 'mode', None)})"}
        ttl = time.time() - t_in
        self.nospan = bool(nospan)
        src, t0s = (ch["demo_wav"], 0.4) if ch.get("demo_wav") else ("/root/inputs/demo_m2_v2.wav", 0.5)
        sp16 = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-ss", str(t0s), "-t", str(SPEECH_S),
                                             "-i", src, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                                            capture_output=True).stdout, np.float32)
        script = script or BODY_SCRIPT
        n = int(secs * 5)
        a = np.zeros(n * AV_CHUNK + AV_WIN, np.float32)
        starts = {}
        for t, g, ex, ln in script:
            k = int(round(t * 5))
            L = min(len(sp16), int(ln * 16000))
            if k < n:
                a[k * AV_CHUNK:k * AV_CHUNK + L] = sp16[:L][:len(a) - k * AV_CHUNK]
                starts[k] = (g, ex, L)
        sched = _sched(self)
        self.body_ms, wall, frames, expr, end = [], [], [], "", -1
        t_first = None
        for k in range(n):
            if k in starts:
                g, expr, L = starts[k]
                sched.start(g)
                end = k * AV_CHUNK + L
            elif k * AV_CHUNK >= end:
                expr = ""
            tw = time.time()
            frames += self._chunk_body(a[k * AV_CHUNK:k * AV_CHUNK + AV_WIN], expr, k == 0, sched.next5())
            wall.append((time.time() - tw) * 1000)
            if t_first is None:
                t_first = time.time() - t_in
        self.nospan = False
        raw = b"".join(bytes(f) for f in frames)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ar", "16000", "-ac", "1", "-i", "-",
                        "/tmp/bt.wav"], input=a[:n * AV_CHUNK].tobytes(), check=True)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s",
                        f"{BW}x{BH}", "-r", str(AV_FPS), "-i", "-", "-i", "/tmp/bt.wav", "-c:v", "libx264", "-crf",
                        "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "/tmp/bt.mp4"], input=raw, check=True)
        return {"frames": len(frames), "size": [BW, BH], "switch_s": round(ttl, 1),
                "first_chunk_s": round(t_first, 2), **_pct(self.body_ms[3:], "child_ms"),
                **_pct(wall[3:], "chunk_ms_with_logo"), "script": script,
                **(self.logo_body.stats() if getattr(self, "logo_body", None) else {}),
                "mp4": Path("/tmp/bt.mp4").read_bytes()}

    @modal.method()
    async def session(self, token: str, room_name: str, character_id: str = "", aspect: float = 0.0,
                      seat: int = -1) -> dict:
        """The teacher joins once and stays (the body is _session_run, shared with the card-load test's slots)."""
        return await _session_run(self, token, room_name, character_id, aspect, seat)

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


def _authed(body: dict) -> bool:
    """The live tutor's bearer (passed on by the gateway) against the Modal secret avatar-factory-auth (owned by
    builder B; read only). Empty secret -> nobody is let in."""
    import hmac

    want = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()
    got = str(body.get("auth") or "").strip()
    return bool(want) and bool(got) and hmac.compare_digest(got.encode(), want.encode())


async def _session_run(self, token: str, room_name: str, character_id: str = "", aspect: float = 0.0,
                       seat: int = -1, seat_key: str = "") -> dict:
    """The teacher joins once and stays: silence and speech are one continuous generated stream at 25 fps.
    character_id: a published factory character (optional; the default is the current teacher). aspect: the
    page panel's w/h (optional; FitI420), else today's frame. seat_key: a multi-lesson card's seat
    ("cseat:<card>:<i>", claimed by the endpoint's _claim_card_seat)."""
    import asyncio
    import json
    import subprocess
    import time

    import numpy as np
    from livekit import rtc

    t_in = time.time()
    seat_key = seat_key or (f"seat:{seat}" if 0 <= seat < AV_SESSIONS else "")  # claimed by the endpoint (_claim_seat)

    def beat():  # the seat's heartbeat: "live", this room (and its teacher: lessons on one card share one teacher)
        if seat_key:
            asyncio.ensure_future(livestate.put.aio(seat_key, {"room": room_name, "t": time.time(), "state": "live",
                                                               "char": character_id or ""}))

    async def free_seat():  # only if the seat is still this room's (a stale seat may have been reclaimed)
        if not seat_key:
            return
        try:
            v = await livestate.get.aio(seat_key)
            if isinstance(v, dict) and v.get("room") == room_name:
                await livestate.pop.aio(seat_key)
        except Exception:  # noqa: BLE001
            pass
    beat()
    loop0 = asyncio.get_running_loop()
    ch = await loop0.run_in_executor(None, self._use, character_id or "")
    if ch is None:
        print("AV_SESSION_JSON " + json.dumps({"error": "character not available", "character_id": character_id}),
              flush=True)
        await free_seat()
        return {"error": "character not available"}
    src, t0s = (ch["demo_wav"], 0.4) if ch.get("demo_wav") else ("/root/inputs/demo_m2_v2.wav", 0.5)
    ff = ["ffmpeg", "-loglevel", "error", "-ss", str(t0s), "-t", str(SPEECH_S), "-i", src, "-ac", "1"]

    def demo():  # off the event loop: on a multi-lesson card the other lessons' chunks run on this loop meanwhile
        return (np.frombuffer(subprocess.run(ff + ["-ar", "16000", "-f", "f32le", "-"], capture_output=True).stdout,
                              np.float32),
                np.frombuffer(subprocess.run(ff + ["-ar", str(SR), "-f", "s16le", "-"], capture_output=True).stdout,
                              np.int16))
    sp16, sp48 = await loop0.run_in_executor(None, demo)
    loop = asyncio.get_running_loop()
    body = self.mode == "body"
    VW, VH = (BW, BH) if body else (AV_W, AV_H)
    head = body and AV_FRAMING == "head"  # head and shoulders: always cut, the page's aspect or the desktop panel's
    fit = (await loop0.run_in_executor(None, lambda: FitI420(VW, VH, aspect, BODY_SPAN if body else None, BODY_CX,
                                                             head=head))
           if (aspect or head) else None)
    if fit:
        VW, VH = fit.size
    sched = _sched(self) if body else None
    self.body_ms = []
    gest_log = []

    def step(x, expr, reset):
        if body:
            return self._chunk_body(x, expr, reset, sched.next5(), fit)
        return self._chunk(x, expr, reset, fit)

    nolk = token == "NOLK"  # full-stack card test: frames made and paced exactly as live, then a counting sink (no WebRTC)
    if nolk:
        room = vs = lp = _NoLK()
        asrc = _NoLKAudio()
        asyncio.ensure_future(livestate.put.aio("up:" + room_name, time.time()))
    else:
        room = rtc.Room()
        await room.connect(LK_URL, token)
    t_conn = time.time()
    if not nolk:
        vs, asrc = rtc.VideoSource(VW, VH), rtc.AudioSource(SR, 1)
        vt = rtc.LocalVideoTrack.create_video_track("teacher-video", vs)
        at = rtc.LocalAudioTrack.create_audio_track("teacher-audio", asrc)
        lp = room.local_participant
        await lp.publish_track(vt, rtc.TrackPublishOptions(
            source=rtc.TrackSource.SOURCE_CAMERA, simulcast=False,
            video_encoding=rtc.VideoEncoding(max_framerate=AV_FPS, max_bitrate=3_500_000 if body else 2_500_000)))
        await lp.publish_track(at, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))

    # 6 Dec (live tutor contract): sentences of the tutor's own TTS audio ("audio" items, in parts) play in seq
    # order on a sample timeline (the next one starts where the last ended, so a reply flows), with the lips
    # driven by that audio and the same audio on the track; "interrupt" drops what is queued and mutes what is
    # already generated; "stop" ends the session at once. The demo's "avx" sentences still play the demo wav.
    cmds, pending, parts, segs = [], {}, {}, []
    ctl = {"stop": False, "epoch": 0, "intr": 0, "last_seq": -1, "last_cmd": time.time(), "depth": None}

    def decode(data):  # any wav / mp3 -> 16 kHz float (the lips) + SR int16 (the track), sample-aligned
        ff = ["ffmpeg", "-loglevel", "error", "-i", "pipe:0", "-ac", "1"]
        p16 = subprocess.Popen(ff + ["-ar", "16000", "-f", "f32le", "-"], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE)
        o48 = subprocess.run(ff + ["-ar", str(SR), "-f", "s16le", "-"], input=data, capture_output=True).stdout
        o16 = p16.communicate(data)[0]
        a16, a48 = np.frombuffer(o16, np.float32), np.frombuffer(o48, np.int16)
        n = min(len(a16), len(a48) // (SR // 16000))
        return a16[:n].copy(), a48[:n * (SR // 16000)].copy()

    def put_depth():
        dep = len(pending) + sum(1 for s in segs if s.get("seq") is not None)
        if dep != ctl["depth"]:
            ctl["depth"] = dep
            asyncio.ensure_future(livestate.put.aio(room_name, dep))

    tlock = asyncio.Lock()

    async def tts_item(c):  # the card voice test (AV_LOAD_TTS): text -> the in-card VoxCPM2 -> a sentence, in order
        import base64
        async with tlock:
            intr = ctl["intr"]
            try:
                r = await loop.run_in_executor(None, _tts_call, c)
                assert r.get("ok"), r.get("why")
                a16, a48 = await loop.run_in_executor(None, decode, base64.b64decode(r["wav_b64"]))
            except Exception as e:  # noqa: BLE001
                st["tts_err"] = st.get("tts_err", 0) + 1
                print("tts failed:", type(e).__name__, str(e)[:200], flush=True)
                return
            st.setdefault("tts", []).append({k: r.get(k) for k in ("ttfa_ms", "queue_ms", "gen_ms", "audio_s", "rtf")}
                                            | {"lang": c.get("lang"), "mood": c.get("mood"),
                                               "post_to_ready_ms": round((time.time() - c.get("t", time.time())) * 1000)})
            seq = int(c["seq"])
            if intr != ctl["intr"] or seq <= ctl["last_seq"] or len(a16) < 800:
                st["stale"] += 1
                return
            pending[seq] = {"seq": seq, "a16": a16, "a48": a48, "gesture": c.get("gesture") or "",
                            "final": bool(c.get("final")), "t_post": c.get("t", time.time()), "t_ready": time.time(),
                            "intr": ctl["intr"]}
            put_depth()

    async def stt_item(c):  # the card listening test (AV_LOAD_STT): a recorded student turn -> the in-card listener
        import json as js
        t_ = time.time()
        try:
            pr = await asyncio.create_subprocess_exec("/opt/stt/bin/python", "/tmp/stu.py", "/sttw/sets/" + c["clip"] + ".wav",
                                                      c.get("lang") or "ar", stdout=asyncio.subprocess.PIPE,
                                                      stderr=asyncio.subprocess.PIPE)
            o, e = await asyncio.wait_for(pr.communicate(), 90)
            r = js.loads(o.decode().strip().splitlines()[-1])
        except Exception as e_:  # noqa: BLE001
            st["stt_err"] = st.get("stt_err", 0) + 1
            print("stt failed:", type(e_).__name__, str(e_)[:200], flush=True)
            r = {"error": repr(e_)[:200]}
        try:
            ref = next((m_["ref"] for m_ in js.loads(Path("/sttw/sets/manifest.json").read_text())
                        if m_.get("set") + "/" + m_.get("id") == c["clip"]), "")
        except Exception:  # noqa: BLE001
            ref = ""
        st.setdefault("stt", []).append({"clip": c["clip"], "lang": c.get("lang"), "ref": ref,
                                         "wall_s": round(time.time() - t_, 2), **r})
        await livestate.put.aio("stt:" + room_name, len(st["stt"]))

    async def poll():  # commands from the web endpoint (blocking get: a sentence is seen as soon as it is queued)
        while not ctl["stop"]:
            try:
                got = await cmdq.get_many.aio(16, block=True, timeout=1.0, partition=room_name)
            except Exception:  # noqa: BLE001
                got = []
                await asyncio.sleep(0.05)
            for c in got or []:
                if c.get("t", 0) < t_in - 5:  # left in this room's queue by an earlier session
                    continue
                ctl["last_cmd"] = time.time()
                kind = c.get("kind")
                if kind == "interrupt":
                    ctl["intr"] += 1
                    ctl["epoch"] += 1  # mutes the audio already generated for the stopped sentence
                    pending.clear()
                    cmds.clear()
                    st["interrupts"] += 1
                elif kind == "audio":
                    P = parts.setdefault(c["id"], {})
                    P[c["i"]] = c["data"]
                    if len(P) < c["n"]:
                        continue
                    data = b"".join(P[i] for i in range(c["n"]))
                    del parts[c["id"]]
                    seq = int(c["seq"])
                    if seq <= ctl["last_seq"]:
                        st["stale"] += 1
                        continue
                    try:
                        a16, a48 = await loop.run_in_executor(None, decode, data)
                    except Exception as e:  # noqa: BLE001
                        print("sentence decode failed:", type(e).__name__, flush=True)
                        a16 = []
                    if len(a16) < 800:
                        st["bad_audio"] += 1
                        continue
                    pending[seq] = {"seq": seq, "a16": a16, "a48": a48, "gesture": c.get("gesture") or "",
                                    "final": bool(c.get("final")), "t_post": c.get("t", time.time()),
                                    "t_ready": time.time(), "intr": ctl["intr"]}
                    put_depth()
                elif kind == "tts" and AV_LOAD_TTS:  # the card voice test: a sentence as text
                    asyncio.ensure_future(tts_item(c))
                elif kind == "stt" and AV_LOAD_STT:  # the card listening test: a student turn
                    asyncio.ensure_future(stt_item(c))
                elif c.get("stop"):
                    ctl["stop"] = True
                    ctl["epoch"] += 1
                else:
                    cmds.append(c)

    pq: asyncio.Queue = asyncio.Queue()
    _prof_start(__import__("asyncio").get_event_loop())
    st = {"late": 0, "late_max_ms": 0, "chunks": 0, "gen_ms_max": 0, "says": 0, "say_lag_ms": [], "sentences": [],
          "interrupts": 0, "stale": 0, "bad_audio": 0, "late_at": []}

    aq: asyncio.Queue = asyncio.Queue()

    async def audio_out():  # AV_AUDIO_LEAD > 0: each chunk's voice goes to LiveKit AV_AUDIO_LEAD before its frames
        while True:
            item = await aq.get()
            if item is None:
                return
            ta, pcm, ep = item
            d = ta - time.time()
            if d > 0:
                await asyncio.sleep(d)
            if ep != ctl["epoch"]:  # interrupted or stopped after this chunk was made: its sound is cut
                pcm = np.zeros_like(pcm)
            asyncio.ensure_future(asrc.capture_frame(rtc.AudioFrame(pcm.tobytes(), SR, 1, len(pcm))))

    async def publish():  # each chunk: 200 ms of audio + 5 frames, at their own times
        while True:
            item = await pq.get()
            if item is None:
                return
            tk, frames, pcm, ep = item
            if asyncio.isfuture(frames):  # AV_BATCH: this chunk's frames, asked for on time
                try:
                    frames = await frames
                except Exception as e:  # noqa: BLE001
                    print("body chunk failed:", type(e).__name__, e, flush=True)
                    ctl["stop"] = True
                    return
            if ep != ctl["epoch"]:  # interrupted or stopped after this chunk was made: its sound is cut
                pcm = np.zeros_like(pcm)
            d = tk - time.time()
            if d > 0:
                await asyncio.sleep(d)
            elif d < -0.04:
                st["late"] += 1; st["late_max_ms"] = max(st["late_max_ms"], round(-d * 1000))
                if len(st["late_at"]) < 80:  # when (s into the lesson) and how late (ms): where underruns come from
                    st["late_at"].append([round(tk - t0, 1), round(-d * 1000)])
            if not AV_AUDIO_LEAD:  # else audio_out() has handed this chunk's voice over already
                asyncio.ensure_future(asrc.capture_frame(rtc.AudioFrame(pcm.tobytes(), SR, 1, len(pcm))))
            for j, f in enumerate(frames):
                d = tk + j * 0.2 / max(1, len(frames)) - time.time()
                if d > 0:
                    await asyncio.sleep(d)
                vs.capture_frame(rtc.VideoFrame(VW, VH, rtc.VideoBufferType.I420, f))

    def mix(a, b, key, r):  # the timeline's samples [a, b) (16 kHz units), r = samples per 16 kHz sample
        o = np.zeros((b - a) * r, np.float32 if key == "a16" else np.int16)
        for s in segs:
            lo, hi = max(a, s["start"]), min(b, s["start"] + s["n"])
            if hi > lo:
                o[(lo - a) * r:(hi - a) * r] = s[key][(lo - s["start"]) * r:(hi - s["start"]) * r]
        return o

    R48 = SR // 16000
    fast = body and _body_batched(self) and getattr(self, "mt_pipe", None) is not None  # AV_MT_PIPE2
    if fast:  # 7 Dec owner GO: this lesson's frames are fetched, branded and pushed on its own thread, off the loop
        import queue as queue_
        import threading
        tq = queue_.Queue()

        def pusher():
            fb = BW * BH * 3 // 2
            br = fit or self.brand_body
            while True:
                item = tq.get()
                if item is None:
                    return
                tk, w, pcm, ep = item
                if not w[0].wait(30) or w[1] is None:
                    print("body chunk failed: no answer", flush=True)
                    ctl["stop"] = True
                    return
                h, mv = w[1]
                self.body_ms.append(float(h[2]))
                frames = [br(mv[j * fb:(j + 1) * fb]) for j in range(int(h[1]))]  # copies out of the ring
                del mv
                frames = [f if isinstance(f, (bytes, bytearray)) else bytes(f) for f in frames]
                if ep != ctl["epoch"]:
                    pcm = np.zeros_like(pcm)
                d = tk - time.time()
                if d > 0:
                    time.sleep(d)
                elif d < -0.04:
                    st["late"] += 1
                    st["late_max_ms"] = max(st["late_max_ms"], round(-d * 1000))
                    if len(st["late_at"]) < 80:
                        st["late_at"].append([round(tk - t0, 1), round(-d * 1000)])
                if not AV_AUDIO_LEAD:  # else audio_out() has handed this chunk's voice over already
                    asyncio.run_coroutine_threadsafe(asrc.capture_frame(rtc.AudioFrame(pcm.tobytes(), SR, 1, len(pcm))), loop)
                for j, f in enumerate(frames):
                    d = tk + j * 0.2 / max(1, len(frames)) - time.time()
                    if d > 0:
                        time.sleep(d)
                    vs.capture_frame(rtc.VideoFrame(VW, VH, rtc.VideoBufferType.I420, f))
        tpush = threading.Thread(target=pusher, daemon=True)
        tpush.start()
        tp, tpub = asyncio.ensure_future(poll()), None
    else:
        tp, tpub = asyncio.ensure_future(poll()), asyncio.ensure_future(publish())
    taud = asyncio.ensure_future(audio_out()) if AV_AUDIO_LEAD else None
    t0, k, why, intr_seen, talking = time.time(), 0, "idle", 0, False
    if body and _body_batched(self) and getattr(self, "renderer", "") == "musetalk":
        # 7 Dec (MuseTalk scale): every lesson of the card on one 200 ms card clock (the wall clock's 200 ms grid,
        # shared by the card's lessons), so the child serves all of a tick's chunks in ONE batched step
        # 7 Dec (owner GO): AV_MT_PHASES slots on that clock, 200 ms / P apart; a lesson takes the least-used slot, so
        # each step serves about 1/P of the card's lessons (shorter steps, same delay_s)
        self.mt_ph = _mt_phase_take(getattr(self, "sid", 0))
        t0 = (int(t0 / 0.2) + 1) * 0.2 + self.mt_ph * 0.2 / MT_PHASES
    while True:
        d = t0 + k * 0.2 - (MT_LEAD if fast else 0.0) - time.time()  # fast: the chunk is made MT_LEAD before its tick
        if d > 0:
            await asyncio.sleep(d)
        now = time.time()
        a = k * AV_CHUNK
        if now - t0 > AV_MAX_S:
            why = "max"
            break
        if ctl["stop"]:
            why = "stop"
            break
        if ctl["intr"] != intr_seen:  # barge-in: drop the sentence on air, back to listening
            intr_seen = ctl["intr"]
            segs.clear()
            if body:
                sched.start("listen")
        segs[:] = [s for s in segs if s["start"] + s["n"] > a]
        tail = max((s["start"] + s["n"] for s in segs), default=a)
        if now - ctl["last_cmd"] > AV_IDLE_END and not segs and not pending:
            break
        new = None
        if tail < a + AV_CHUNK:  # nothing on air past this chunk: the next sentence may start in it
            for s_ in sorted(pending):
                it = pending[s_]
                if it["intr"] != intr_seen:
                    pending.pop(s_)
                    continue
                if s_ <= ctl["last_seq"]:
                    pending.pop(s_)
                    st["stale"] += 1
                    continue
                if s_ != ctl["last_seq"] + 1 and now - it["t_ready"] < 0.3:  # a gap: give the missing one 0.3 s
                    break
                new = pending.pop(s_)
                break
            if new is None and cmds:  # the demo shape: one slice of the demo wav
                c = cmds.pop(0)
                cmds.clear()
                try:  # optional sentence length (test scripts); the default is the whole demo sentence
                    ln = min(len(sp16), int(max(1.0, float(c.get("secs") or SPEECH_S)) * 16000))
                except (TypeError, ValueError):
                    ln = len(sp16)
                ln = min(ln, len(sp48) // R48)
                new = {"seq": None, "a16": sp16[:ln], "a48": sp48[:ln * R48], "gesture": c.get("gesture") or "",
                       "expr": c.get("expr", ""), "t_post": c.get("t", now), "t_ready": now, "final": True}
        if new is not None:
            start = max(a, tail)
            new.update(start=start, n=len(new["a16"]))
            if new["seq"] is not None:
                new["expr"] = HEAD_EXPR.get(new["gesture"], "")
            segs.append(new)
            if new["seq"] is not None:
                ctl["last_seq"] = new["seq"]
            if body:  # the gesture starts with the sentence's first audio (the chunk it starts in)
                g = new["gesture"] if new["gesture"] in GESTURES else "explain"
                if hasattr(sched, "cue"):  # MotionSched: the sentence's expression / gesture (2a)
                    sched.cue(new.get("expr", ""), new.get("gesture", ""))
                if head:  # head and shoulders: the calm listen clip throughout (the sentence's expression still moves the brows)
                    g = "listen"
                sched.start(g)
                gest_log.append(g)
            on_air = t0 + AV_DELAY + start / 16000
            st["says"] += 1
            st["say_lag_ms"].append(round((on_air - new["t_post"]) * 1000))
            if new["seq"] is not None:
                st["sentences"].append({"seq": new["seq"], "s": round(new["n"] / 16000, 2), "gesture": new["gesture"],
                                        "final": new["final"],
                                        "queued_to_ready_ms": round((new["t_ready"] - new["t_post"]) * 1000),
                                        "queued_to_air_ms": round((on_air - new["t_post"]) * 1000)})
            await lp.publish_data(json.dumps({"t": "say", "on": True, "seq": new["seq"], "expr": new["expr"],
                                              "gesture": new["gesture"] if body else ""}).encode(), reliable=True)
            talking = True
        elif talking and not segs and not pending:
            talking = False
            await lp.publish_data(json.dumps({"t": "say", "on": False}).encode(), reliable=True)
        put_depth()
        if k % 50 == 0:  # the seat's heartbeat (10 s)
            beat()
        cur = next((s for s in segs if s["start"] <= a + AV_CHUNK // 2 < s["start"] + s["n"]), None)
        if body and hasattr(sched, "audio"):  # MotionSched: speech on / off and the chunk's voice (CPU only)
            sched.talking = bool(cur)
            sched.audio(mix(a, a + AV_CHUNK, "a16", 1))
        tg = time.time()
        if fast:  # dropped for the card's sender thread (one write per tick for the whole card)
            tk_ = round(t0 + k * 0.2, 3)
            head = (json.dumps({"expr": cur["expr"] if cur else "", "reset": k == 0, "fr": sched.next5(),
                                "sid": getattr(self, "sid", 0), "ph": 0, "tk": tk_}) + "\n").encode()
            w = self.mt_pipe.drop(getattr(self, "sid", 0), tk_, head, mix(a, a + AV_WIN, "a16", 1).astype(np.float32).tobytes())
            pcm48 = mix(a, a + AV_CHUNK, "a48", R48)
            if AV_AUDIO_LEAD:  # the voice AV_AUDIO_LEAD before its frames (lip sync on screen, #280)
                aq.put_nowait((t0 + AV_DELAY + k * 0.2 - AV_AUDIO_LEAD, pcm48, ctl["epoch"]))
            tq.put((t0 + AV_DELAY + k * 0.2, w, pcm48, ctl["epoch"]))
            k += 1
            continue
        if body and _body_batched(self):  # AV_BATCH: ask now, the frames are awaited by publish (several in flight)
            self.mt_tk = round(t0 + k * 0.2, 3)  # this chunk's card-clock tick: the MuseTalk child steps per tick
            frames = loop.run_in_executor(None, _child_body_send(self, mix(a, a + AV_WIN, "a16", 1),
                                                                 cur["expr"] if cur else "", k == 0, sched.next5(), fit))
        else:
            frames = await loop.run_in_executor(None, step, mix(a, a + AV_WIN, "a16", 1), cur["expr"] if cur else "",
                                                k == 0)
        st["gen_ms_max"] = max(st["gen_ms_max"], round((time.time() - tg) * 1000)) if k > 2 else 0
        pcm48 = mix(a, a + AV_CHUNK, "a48", R48)
        if AV_AUDIO_LEAD:
            aq.put_nowait((t0 + AV_DELAY + k * 0.2 - AV_AUDIO_LEAD, pcm48, ctl["epoch"]))
        pq.put_nowait((t0 + AV_DELAY + k * 0.2, frames, pcm48, ctl["epoch"]))
        k += 1
    ctl["stop"] = True
    _MT_PH.pop(getattr(self, "sid", 0), None)
    if fast:
        tq.put(None)
        await loop.run_in_executor(None, tpush.join)
        st.update(self.mt_pipe.stats())
        print("PARENT_TICK " + json.dumps(self.mt_pipe.stats()), flush=True)
    else:
        pq.put_nowait(None)
        await tpub
    if taud is not None:
        aq.put_nowait(None)
        await taud
    tp.cancel()
    try:
        await livestate.pop.aio(room_name)
    except Exception:  # noqa: BLE001
        pass
    await free_seat()
    await asyncio.sleep(0.2)
    await room.disconnect()
    res = {"connect_s": round(t_conn - t_in, 2), "first_chunk_s": round(t0 - t_in, 2), "on_air_s": round(k * 0.2, 1),
           "end": why, **st, "chunks": k, "character": character_id or "default", "mode": self.mode,
           "fps_out": os.environ.get("AV_FPS_OUT", "25"), "span": os.environ.get("AV_SPAN", "1"),
           "per_card": AV_PER_CARD, "seat_key": seat_key, "renderer": getattr(self, "renderer", None) or "liveportrait",
           "mt_set": getattr(self, "mt_set", None), "canvas": [BW, BH] if body else None,
           "container": os.environ.get("MODAL_TASK_ID", "?"),
           "size": [VW, VH], "first_frame_s": round(t0 + AV_DELAY - t_in, 2), "gestures": gest_log,
           **({"motion": sched.log} if body and hasattr(sched, "log") else {}),
           **(room.stats(t0 + AV_DELAY + 1.0) if nolk else {}),
           **(_pct(self.body_ms[3:], "chunk_ms") if body else {}),
           **(fit.stats() if fit else (getattr(self, "logo_body", None) if body else self.logo).stats()
              if (getattr(self, "logo_body", None) if body else self.logo) else {"logo": "off"})}
    print("AV_SESSION_JSON " + json.dumps(res), flush=True)
    _prof_dump(getattr(self, "sid", 0))
    try:  # for the proof recorder: the worker's own numbers (late chunks, queue -> air); it pops them
        await livestate.put.aio("res:" + room_name, res)
    except Exception:  # noqa: BLE001
        pass
    return res


class _NoLK:
    """full-stack card test (enara-fullstack-card): stands in for the LiveKit room + video source. Every frame the
    lesson makes is still built as a VideoFrame and handed over on time; this keeps the hand-over times, so the
    lesson's real output frame rate and gaps are measured where they are made (no WebRTC encode)."""

    def __init__(self):
        import time
        self.vt, self.time = [], time.time
        self.local_participant = self

    async def disconnect(self):
        pass

    async def publish_data(self, *a, **k):
        pass

    def capture_frame(self, f):
        self.vt.append(self.time())

    def stats(self, t_from: float) -> dict:
        import numpy as np
        v = np.array([x for x in self.vt if x >= t_from])
        if len(v) < 2:
            return {"src_fps": 0.0, "src_frames": int(len(v))}
        g = np.diff(v)
        return {"src_fps": round((len(v) - 1) / max(1e-3, v[-1] - v[0]), 2), "src_frames": int(len(v)),
                "src_gaps_over_100ms": int((g > 0.1).sum()), "src_gaps_over_200ms": int((g > 0.2).sum()),
                "src_gap_max_ms": round(float(g.max()) * 1000)}


class _NoLKAudio:
    async def capture_frame(self, f):
        pass


class _Slot:
    """Card-load test: one lesson's own model child in the shared container (the same child start / chunk code and
    logo as TeacherAV, so _session_run drives it exactly like a production container)."""
    _start, _use, _chunk, _chunk_body = _child_start, _child_use, _child_chunk, _child_chunk_body

    def __init__(self, i, share=None):
        self.i, self.p, self.char, self.body_ms, self.busy = i, None, None, [], False
        self.sid = i
        self.logo = self.logo_body = None
        try:
            self.logo = LogoI420(LOGO_PNG, AV_W, AV_H)
            self.logo_body = LogoI420(LOGO_PNG, BW, BH)
        except Exception as e:  # noqa: BLE001
            print("logo off:", type(e).__name__, e, flush=True)
        self.brand = self.logo or (lambda f: f)
        self.brand_body = self.logo_body or (lambda f: f)
        if share is not None:  # AV_LOAD_SHARED: this lesson uses the first slot's child (models + clips loaded once)
            import threading
            share.plock = share.__dict__.get("plock") or threading.Lock()
            self.p, self.char, self.mode, self.lens, self.plock = share.p, share.char, share.mode, share.lens, share.plock
            self.renderer = getattr(share, "renderer", "liveportrait")
            self.mt_pipe = getattr(share, "mt_pipe", None)
            self.mt_set = getattr(share, "mt_set", None)
            for k_ in ("mt_chain", "mt_motion", "mt_still"):  # the clip-set mode (8 Dec fix: calmlive blink loop)
                setattr(self, k_, getattr(share, k_, None))
        else:
            self._start(TEST_CID, published_character(TEST_CID) if TEST_CID else None)  # TEST_CID: factory card check


def _fwd(name):  # a multi-lesson card's slot reads / writes the card's one model child
    return property(lambda s: getattr(s.card, name, None), lambda s, v: setattr(s.card, name, v))


class _CardSlot:
    """One lesson on a multi-lesson card (TeacherCard): its own seat, renderer state (sid) and logo, the card's ONE
    model child (models + gesture clips loaded once). The child serves one teacher at a time, so a lesson for another
    teacher is refused while lessons run here (the endpoint sends it to another card first)."""
    _start, _chunk, _chunk_body = _child_start, _child_chunk, _child_chunk_body
    p, char, mode, lens, plock = _fwd("p"), _fwd("char"), _fwd("mode"), _fwd("lens"), _fwd("plock")
    renderer = _fwd("renderer")
    mt_pipe = _fwd("mt_pipe")
    mt_set = _fwd("mt_set")
    # 8 Dec fix (live bug: calmlive blinked every 0.48 s): the card's clip-set mode must reach every lesson slot,
    # else a slot's _sched() falls back to BodySched and ping-pongs the 12-frame still clip (its blink included)
    mt_chain = _fwd("mt_chain")
    mt_motion = _fwd("mt_motion")
    mt_still = _fwd("mt_still")

    def __init__(self, card, i):
        self.card, self.i, self.sid, self.busy, self.body_ms = card, i, i, False, []
        self.logo = self.logo_body = None
        try:
            self.logo = LogoI420(LOGO_PNG, AV_W, AV_H)
            self.logo_body = LogoI420(LOGO_PNG, BW, BH)
        except Exception as e:  # noqa: BLE001
            print("logo off:", type(e).__name__, e, flush=True)
        self.brand = self.logo or (lambda f: f)
        self.brand_body = self.logo_body or (lambda f: f)

    def _use(self, cid):
        with self.card.ulock:
            others = [s_ for s_ in self.card.slots if s_ is not self and s_.busy]
            if others and ((cid or TEST_CID) != (self.card.char or "") or self.card.mode != "body"):
                print("CARD refused", cid or "default", "while", len(others), "lesson(s) of",
                      self.card.char or "default", "run here", flush=True)
                return None  # another teacher (or a head-only teacher, one lesson per child) while lessons run here
            return _child_use(self, cid)

    def _chunk(self, x, expr, reset, brand=None):  # head-only teacher: one lesson per card (see _use)
        with self.card.plock:
            return _child_chunk(self, x, expr, reset, brand)


if AV_PER_CARD > 1:
    @app.cls(image=av_live, gpu="L40S", volumes={"/work": work, **MT_VOLS}, cpu=AV_CARD_CPU, memory=32768, timeout=3900,
             scaledown_window=120, max_containers=1, min_containers=0)
    @modal.concurrent(max_inputs=AV_PER_CARD + 2)
    class TeacherCard:
        """6 Dec owner (PLAN_3_PER_CARD): one card = one container (max 1 per card number) serving up to AV_PER_CARD
        lessons of one teacher at AV_FPS_OUT 20, SPAN off, one model process. The endpoint picks the card (same
        teacher first, then an empty card) and its seat; a lesson that fails frees its own seat and never stops the
        others (each lesson is its own task; only the child's pipe is shared, under a lock)."""
        card: int = modal.parameter(default=0)

        @modal.enter()
        def load(self):
            import subprocess
            import threading
            import time

            t = time.time()
            Path("/tmp/av_live_runner.py").write_text(AV_LIVE_RUNNER)
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", "0.5", "-t", "3", "-i",
                            "/root/inputs/demo_m2_v2.wav", "-ac", "1", "-ar", "16000", "/tmp/warm.wav"], check=True)
            self.p, self.char, self.mode, self.lens = None, None, None, None
            self.plock, self.ulock, self.slock = threading.Lock(), threading.Lock(), threading.Lock()
            _child_start(self, "", None)
            self.slots = [_CardSlot(self, i) for i in range(AV_PER_CARD)]
            print("CARD", self.card, "ready in", round(time.time() - t, 1), "s, mode", self.mode, "renderer",
                  getattr(self, "renderer", "liveportrait"), "lessons",
                  AV_PER_CARD, "fps", os.environ.get("AV_FPS_OUT"), "span", os.environ.get("AV_SPAN"), flush=True)

        @modal.method()
        def ping(self) -> dict:
            """Wake-up only (clip "avw"): the container's start (@enter) loads the teacher; nothing else runs."""
            return {"card": self.card, "ready": True}

        @modal.method()
        async def session(self, token: str, room_name: str, character_id: str = "", aspect: float = 0.0,
                          seat_key: str = "") -> dict:
            import json

            with self.slock:
                slot = next((s_ for s_ in self.slots if not s_.busy), None)
                if slot is not None:
                    slot.busy = True
            if slot is None:
                print("CARD", self.card, "no free lesson for", room_name, flush=True)
                await _free_seat(seat_key, room_name)
                return {"error": "card full"}
            try:
                r = await _session_run(slot, token, room_name, character_id, aspect, -1, seat_key)
                r.update(card=self.card, slot=slot.i)
                return r
            except Exception as e:  # noqa: BLE001  (this lesson only; the card and its other lessons go on)
                print("AV_SESSION_JSON " + json.dumps({"error": type(e).__name__, "detail": str(e)[:300],
                                                       "card": self.card, "slot": slot.i}), flush=True)
                await _free_seat(seat_key, room_name)
                return {"error": type(e).__name__}
            finally:
                slot.body_ms = []
                slot.busy = False


async def _free_seat(seat_key: str, room: str):
    if not seat_key:
        return
    try:
        v = await livestate.get.aio(seat_key)
        if isinstance(v, dict) and v.get("room") == room:
            await livestate.pop.aio(seat_key)
    except Exception:  # noqa: BLE001
        pass


LLM_REPO = "google/gemma-4-31B-it-qat-w4a16-ct"  # the same weights as the app tutor-gemma (volume avatar-hybrid-work)


def _llm_models() -> str:
    import urllib.request
    try:
        return urllib.request.urlopen("http://127.0.0.1:8000/v1/models", timeout=5).read().decode()
    except Exception:  # noqa: BLE001
        return ""


_FC_PROMPTS = []


async def _llm_turn(i: int, max_tokens: int = 100) -> dict:
    import json
    import time

    import httpx
    if not _FC_PROMPTS:
        _FC_PROMPTS.extend(json.loads(Path("/root/fc_prompts.json").read_text()))
    p = _FC_PROMPTS[i % len(_FC_PROMPTS)]
    body = {"model": "gemma-4-31b", "max_tokens": max_tokens, "temperature": 0.3, "stream": True,
            "stream_options": {"include_usage": True},
            "chat_template_kwargs": {"thinking": False, "enable_thinking": False},
            "messages": [{"role": "system", "content": p["prompt"]}, {"role": "user", "content": p["learner"]}]}
    t0, first, txt, usage, err = time.time(), None, [], {}, None
    try:
        async with httpx.AsyncClient(timeout=60) as c:
            async with c.stream("POST", "http://127.0.0.1:8000/v1/chat/completions", json=body) as r:
                if r.status_code != 200:
                    err = "http %d %s" % (r.status_code, (await r.aread())[:200])
                else:
                    async for line in r.aiter_lines():
                        if not line.startswith("data: ") or line == "data: [DONE]":
                            continue
                        d = json.loads(line[6:])
                        if d.get("usage"):
                            usage = d["usage"]
                        for ch in d.get("choices") or []:
                            t_ = (ch.get("delta") or {}).get("content")
                            if t_:
                                if first is None:
                                    first = time.time()
                                txt.append(t_)
    except Exception as e:  # noqa: BLE001
        err = repr(e)[:200]
    t1 = time.time()
    return {"i": i % len(_FC_PROMPTS), "id": p.get("id"), "ttft_ms": round((first - t0) * 1000) if first else None,
            "total_ms": round((t1 - t0) * 1000), "in_tok": usage.get("prompt_tokens"),
            "out_tok": usage.get("completion_tokens"), "text": "".join(txt), "error": err}


def _gpu_now():
    import subprocess
    try:
        o = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True, timeout=10).stdout.strip().split(",")
        return {"util": float(o[0]), "mem_mb": float(o[1]), "mem_total_mb": float(o[2])}
    except Exception:  # noqa: BLE001
        return {}


def _cpu_secs():
    """CPU seconds used so far by every process in the container (/proc/<pid>/stat utime + stime)."""
    tot = 0.0
    hz = os.sysconf("SC_CLK_TCK")
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                f = open(f"/proc/{d}/stat").read().rsplit(")", 1)[1].split()
                tot += (int(f[11]) + int(f[12])) / hz
            except Exception:  # noqa: BLE001
                pass
    return tot


if AV_LOAD:
    @app.cls(image=av_live, gpu=AV_LOAD_GPU, cpu=AV_LOAD_CPU,
             volumes={"/work": work, **MT_VOLS, **({"/sttw": modal.Volume.from_name("stt-race-work").read_only()} if AV_LOAD_STT else {}),
                      **({"/voice": modal.Volume.from_name("enara-voice")} if AV_LOAD_TTS else {})}, memory=AV_LOAD_MEM, timeout=3600,
             scaledown_window=AV_LOAD_SCALEDOWN, max_containers=1)
    @modal.concurrent(max_inputs=AV_LOAD_SLOTS * (3 if AV_LOAD_LLM else 1) + 4)
    class TeacherLoad:
        """6 Dec card-load test: up to AV_LOAD_SLOTS lessons at once on ONE L40S, each with its own model child (the
        production worker has one lesson and one child per container). A sampler records GPU load / memory and the
        container's CPU every second. Never raises from enter (a slot that cannot start ends the pool there)."""

        @modal.enter()
        def load(self):
            import json
            import threading
            import time
            from concurrent.futures import ThreadPoolExecutor

            t = time.time()
            if os.environ.get("AV_LOAD_PROFILE") == "1":  # the children profile one chunk at start (test app only)
                os.environ["AV_PROFILE"] = "1"
            Path("/tmp/av_live_runner.py").write_text(AV_LIVE_RUNNER)
            try:
                import subprocess
                subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", "0.5", "-t", "3", "-i",
                                "/root/inputs/demo_m2_v2.wav", "-ac", "1", "-ar", "16000", "/tmp/warm.wav"], check=True)
            except Exception as e:  # noqa: BLE001
                print("warm wav:", e, flush=True)
            self.samples, self.boot, self.slots = [], {"gpu_before": _gpu_now(), "t_start": t,
                                                        "task": os.environ.get("MODAL_TASK_ID", "?")}, []
            self.lock = threading.Lock()

            def sampler():
                c0, t0 = _cpu_secs(), time.time()
                while True:
                    time.sleep(1.0)
                    c1, t1 = _cpu_secs(), time.time()
                    g = _gpu_now()
                    self.samples.append({"t": round(t1, 2), "cores": round((c1 - c0) / max(1e-3, t1 - t0), 2),
                                         "gpu_util": g.get("util"), "gpu_mem_mb": g.get("mem_mb"),
                                         "load1": os.getloadavg()[0]})
                    c0, t0 = c1, t1
            threading.Thread(target=sampler, daemon=True).start()
            if AV_LOAD_LLM:  # the full-stack card test: GPU busy per part (nvidia-smi pmon; best effort, every 3 s)
                self.pmon = []

                def part(pid):
                    try:
                        c = open(f"/proc/{pid}/cmdline", "rb").read().replace(b"\0", b" ").decode(errors="ignore")
                    except Exception:  # noqa: BLE001
                        return "pid%s" % pid
                    return ("brain" if "vllm" in c or "VLLM" in c else "voice" if "vox_srv" in c else
                            "listen" if "listen.py" in c or "stu.py" in c else "avatar" if "av_live_runner" in c or "pixi" in c
                            or "renderer" in c else c[:40])

                def pmon():
                    import subprocess as sp_
                    while True:
                        try:
                            o = sp_.run(["nvidia-smi", "pmon", "-c", "1", "-s", "um"], capture_output=True, text=True,
                                        timeout=10).stdout
                            row = {"t": round(time.time(), 1)}
                            for ln in o.splitlines():
                                f = ln.split()
                                if not f or f[0].startswith("#") or len(f) < 5:
                                    continue
                                pr = part(f[1])
                                sm = float(f[3]) if f[3].replace(".", "").isdigit() else 0.0
                                row[pr] = round(row.get(pr, 0.0) + sm, 1)
                            self.pmon.append(row)
                        except Exception as e:  # noqa: BLE001
                            self.pmon.append({"t": round(time.time(), 1), "err": repr(e)[:80]})
                        time.sleep(3.0)
                threading.Thread(target=pmon, daemon=True).start()
            if AV_LOAD_LLM_REPLAY:  # split design: the brain is on its own card; replies are replayed in fs_room
                self.boot.update(llm_ready=True, llm_mode="replay", llm_delay_ms=AV_LOAD_LLM_DELAY_MS)
            elif AV_LOAD_LLM:  # the full-stack card test: the brain first (vLLM takes its memory share while the card is empty)
                import subprocess
                import urllib.request
                tv = time.time()
                self.llm = subprocess.Popen(
                    ["/opt/llm/bin/vllm", "serve", LLM_REPO, "--served-model-name", "gemma-4-31b", "--host", "127.0.0.1",
                     "--port", "8000", "--max-model-len", "8192", "--gpu-memory-utilization",
                     os.environ.get("AV_LOAD_LLM_UTIL", "0.45"), "--limit-mm-per-prompt", '{"image": 0, "audio": 0}',
                     "--max-num-seqs", "32",
                     # B200: FlashInfer's TRT-LLM attention JIT needs CUDA headers this image lacks; Triton attention as tutor-gemma
                     *(["--attention-backend", os.environ["AV_LOAD_LLM_ATTN"]] if os.environ.get("AV_LOAD_LLM_ATTN") else [])],
                    stdout=open("/tmp/llm.log", "w"), stderr=subprocess.STDOUT,
                    env={**os.environ, "HF_HOME": "/work/hf_llm", "HF_HUB_OFFLINE": "1",
                         # Humming's NVRTC kernels do not build in this image on Hopper: Machete / Marlin (prebuilt) instead
                         "VLLM_DISABLED_KERNELS": "HummingLinearKernel",
                         "VLLM_USE_FLASHINFER_SAMPLER": "0",  # its JIT needs CUDA headers this image does not carry
                         "PATH": "/opt/llm/bin:" + os.environ.get("PATH", "")})  # as tutor-gemma (its own caches in /root)
                while time.time() - tv < 1200 and self.llm.poll() is None:
                    try:
                        urllib.request.urlopen("http://127.0.0.1:8000/v1/models", timeout=2).read()
                        break
                    except Exception:  # noqa: BLE001
                        time.sleep(2)
                log = Path("/tmp/llm.log").read_text()[-3000:]
                self.boot.update(llm_ready=self.llm.poll() is None and "gemma" in _llm_models(),
                                 llm_wait_s=round(time.time() - tv, 1), llm_log=log[-600:], gpu_after_llm=_gpu_now())
                print("LLM_BOOT", json.dumps({k: self.boot[k] for k in ("llm_ready", "llm_wait_s", "gpu_after_llm")}),
                      flush=True)
                if not self.boot["llm_ready"]:
                    print("LLM_LOG_TAIL", log[-2500:], flush=True)
            if AV_LOAD_TTS:  # the card voice test: VoxCPM2 on the same card, its own process + venv (never raises)
                import subprocess
                if AV_LOAD_TTS_NANO:
                    Path("/tmp/vox_srv.py").write_text(VOX_NANO_SRV)
                    self.vox = subprocess.Popen(["/opt/voxnano/bin/python", "/tmp/vox_srv.py"], stdout=open("/tmp/vox.log", "w"),
                                                stderr=subprocess.STDOUT)
                    tn = time.time()
                    while time.time() - tn < 900 and self.vox.poll() is None and "VOX_READY" not in Path("/tmp/vox.log").read_text():
                        time.sleep(2)
                    print("VOX_NANO", round(time.time() - tn, 1), "s", Path("/tmp/vox.log").read_text()[-300:], flush=True)
                else:
                    Path("/tmp/vox_srv.py").write_text(VOX_SRV)
                    self.vox = subprocess.Popen(["/opt/vox/bin/python", "/tmp/vox_srv.py"], stdout=open("/tmp/vox.log", "w"),
                                                stderr=subprocess.STDOUT)
            if AV_LOAD_STT:  # the card listening test: the listener, its own process + venv (never raises)
                import subprocess
                Path("/tmp/stu.py").write_text(STU)
                self.stt = subprocess.Popen(["/opt/stt/bin/python", os.environ.get("AV_LOAD_STT_FILE", "/opt/stt/listen.py"),
                                             "serve", "--port", "8765",
                                             *os.environ.get("AV_LOAD_STT_ARGS", "").split()],
                                            stdout=open("/tmp/stt.log", "w"), stderr=subprocess.STDOUT,
                                            env={**os.environ, "FAIRSEQ2_CACHE_DIR": "/opt/stt/fs2",
                                                 "XDG_CACHE_HOME": "/opt/stt/cache"})

            def mk(i):
                time.sleep(0.5 * (i % 4))  # the children rewrite the same runner file at start: not all at once
                try:
                    return _Slot(i)
                except Exception as e:  # noqa: BLE001
                    print("slot", i, "failed:", type(e).__name__, str(e)[:200], flush=True)
                    return None
            if AV_LOAD_SHARED:  # one child for all lessons (the multi-lesson card): settings AV_SPAN, AV_FPS_OUT
                s0 = mk(0)
                got = [s0] + ([_Slot(i, share=s0) for i in range(1, AV_LOAD_SLOTS)] if s0 is not None else [])
            else:
                with ThreadPoolExecutor(4) as ex:  # 4 at a time: the children load their models in parallel
                    got = list(ex.map(mk, range(AV_LOAD_SLOTS)))
            self.slots = [s_ for s_ in got if s_ is not None]
            self.boot.update(slots=len(self.slots), wanted=AV_LOAD_SLOTS, boot_s=round(time.time() - t, 1),
                             shared=AV_LOAD_SHARED, span=os.environ.get("AV_SPAN", "1"),
                             fps=os.environ.get("AV_FPS_OUT", "25"),
                             gpu_after=_gpu_now(), mode=self.slots[0].mode if self.slots else None,
                             renderer=getattr(self.slots[0], "renderer", None) if self.slots else None,
                             mt_set=getattr(self.slots[0], "mt_set", None) if self.slots else None, canvas=[BW, BH])
            if AV_LOAD_TTS:
                import urllib.request
                tv = time.time()
                while time.time() - tv < 900 and self.vox.poll() is None:
                    try:
                        urllib.request.urlopen("http://127.0.0.1:8770/", timeout=2).read()
                        break
                    except Exception:  # noqa: BLE001
                        time.sleep(2)
                log = Path("/tmp/vox.log").read_text()[-1500:] if Path("/tmp/vox.log").exists() else ""
                self.boot.update(tts_ready=self.vox.poll() is None and "VOX_READY" in log,
                                 tts_wait_s=round(time.time() - tv, 1), tts_log=log[-400:], gpu_after_tts=_gpu_now())
            if AV_LOAD_STT:
                tv = time.time()
                while time.time() - tv < 600 and self.stt.poll() is None and "listening on" not in Path("/tmp/stt.log").read_text():
                    time.sleep(2)
                log = Path("/tmp/stt.log").read_text()[-1500:]
                self.boot.update(stt_ready=self.stt.poll() is None and "listening on" in log,
                                 stt_wait_s=round(time.time() - tv, 1), stt_log=log[-400:], gpu_after_stt=_gpu_now())
            if AV_LOAD_LLM:  # the full-stack card test: each part's log on the volume + its error lines in the boot record
                import re as re_
                import shutil
                Path("/work/fullcard/logs").mkdir(parents=True, exist_ok=True)
                for f_ in ("llm", "vox", "stt"):
                    if Path(f"/tmp/{f_}.log").exists():
                        shutil.copy(f"/tmp/{f_}.log", f"/work/fullcard/logs/{f_}.log")
                        ln = [x for x in Path(f"/tmp/{f_}.log").read_text(errors="ignore").splitlines()
                              if re_.search(r"(?i)error|exception|raise |memory|cuda|fail|killed", x)]
                        self.boot[f_ + "_errs"] = ln[-40:]
                try:
                    work.commit()
                except Exception as e:  # noqa: BLE001
                    print("commit", e, flush=True)
            if AV_LOAD_STT:
                self.boot["stt_preset"] = (os.environ.get("AV_LOAD_STT_ARGS", "").split("--preset")[-1].split() or ["today"])[0] \
                    if "--preset" in os.environ.get("AV_LOAD_STT_ARGS", "") else "today"
            self.boot["av_batch"] = os.environ.get("AV_BATCH", "0")
            if os.environ.get("AV_MT_TRT") == "1":  # the TensorRT engine the child built: kept for the next boots
                try:
                    work.commit()
                except Exception as e:  # noqa: BLE001
                    print("commit", e, flush=True)
            print("LOAD_BOOT", json.dumps(self.boot), flush=True)

        @modal.method()
        async def session(self, token: str, room_name: str, character_id: str = "", aspect: float = 0.0,
                          seat: int = -1) -> dict:
            with self.lock:
                slot = next((s_ for s_ in self.slots if not s_.busy), None)
                if slot is not None:
                    slot.busy = True
            if slot is None:
                print("LOAD_NO_SLOT", room_name, flush=True)
                return {"error": "no free slot"}
            try:
                r = await _session_run(slot, token, room_name, character_id, aspect, -1)
                r["slot"] = slot.i
                return r
            finally:
                slot.body_ms = []
                slot.busy = False

        @modal.method()
        def profile(self) -> dict:
            import json
            p_ = Path("/tmp/av_prof.json")
            return {"boot": self.boot, "prof": json.loads(p_.read_text()) if p_.exists() else None,
                    "crops": {q.stem: q.read_bytes() for q in Path("/tmp").glob("prof_*.png")}}

        @modal.method()
        def mtcmp(self) -> dict:
            """the MuseTalk child's eager vs TensorRT comparison (AV_MT_CMP=1): mp4s made at boot"""
            return {q.name: q.read_bytes() for q in Path("/tmp/mtcmp").glob("*.mp4")}

        @modal.method()
        def stt_restart(self, preset: str = "fewer_partials") -> dict:
            """the full-stack card test: restart the in-card listener with a named setting between two levels"""
            import subprocess
            import time
            if getattr(self, "stt", None) is not None and self.stt.poll() is None:
                self.stt.terminate()
                try:
                    self.stt.wait(20)
                except Exception:  # noqa: BLE001
                    self.stt.kill()
            t = time.time()
            self.stt = subprocess.Popen(["/opt/stt/bin/python", "/opt/stt/listen_presets.py", "serve", "--port", "8765",
                                         "--preset", preset], stdout=open("/tmp/stt.log", "w"), stderr=subprocess.STDOUT,
                                        env={**os.environ, "FAIRSEQ2_CACHE_DIR": "/opt/stt/fs2", "XDG_CACHE_HOME": "/opt/stt/cache"})
            while time.time() - t < 300 and self.stt.poll() is None and "listening on" not in Path("/tmp/stt.log").read_text():
                time.sleep(1)
            ok = self.stt.poll() is None and "listening on" in Path("/tmp/stt.log").read_text()
            self.boot["stt_preset"] = preset if ok else "failed:" + preset
            return {"ok": ok, "preset": preset, "s": round(time.time() - t, 1), "log": Path("/tmp/stt.log").read_text()[-300:]}

        @modal.method()
        async def llm(self, i: int, max_tokens: int = 100) -> dict:
            """the full-stack card test: one tutor turn from a saved real ENARA prompt (21 Nov), streamed from the
            in-card Gemma; first token and total time measured here, on the card"""
            return await _llm_turn(i, max_tokens)

        @modal.method()
        def stats(self, t0: float = 0.0, t1: float = 0.0) -> dict:
            s_ = [x for x in self.samples if (not t0 or x["t"] >= t0) and (not t1 or x["t"] <= t1)]
            pm = [x for x in getattr(self, "pmon", []) if (not t0 or x["t"] >= t0) and (not t1 or x["t"] <= t1)]
            return {"boot": self.boot, "samples": s_, "busy": sum(1 for x in self.slots if x.busy), "pmon": pm}


SEAT_STARTING_S, SEAT_LIVE_S = 180.0, 40.0  # a seat with no heartbeat for this long is free (cold start ~30 s)


def _seat_fresh(v, now):
    return isinstance(v, dict) and now - float(v.get("t", 0)) < (
        SEAT_STARTING_S if v.get("state") == "starting" else SEAT_LIVE_S)


def _claim_seat(d, room: str, now: float, n: int = AV_SESSIONS):
    """Atomic seat claim on the shared state d (a modal.Dict): seats "seat:0".."seat:{n-1}", one lesson each.
    Returns (seat, "already") when this room holds one, (seat, None) when it got a free one, (None, None) when all
    are busy. A free seat is taken with put(skip_if_exists=True), so two rooms never get the same seat; a stale seat
    (no heartbeat) is reclaimed by exactly one caller, the one that wins the lock key of that stale holder."""
    seats = [d.get(f"seat:{i}") for i in range(n)]
    for i, v in enumerate(seats):
        if _seat_fresh(v, now) and v.get("room") == room:
            return i, "already"
    mine = {"room": room, "t": now, "state": "starting"}
    for i, v in enumerate(seats):
        key = f"seat:{i}"
        if v is None:
            if d.put(key, mine, skip_if_exists=True):
                return i, None
            v = d.get(key)  # taken a moment ago by another room
        if v is not None and not _seat_fresh(v, now):
            if d.put(f"{key}:reclaim:{v.get('room')}:{v.get('t')}", now, skip_if_exists=True):
                d.put(key, mine)
                return i, None
    return None, None


def _claim_card_seat(d, room: str, char: str, now: float, cards: int = AV_CARDS, per: int = AV_PER_CARD):
    """Atomic seat claim on a multi-lesson card: seats "cseat:<card>:<i>". Returns (card, key, "already") when this room
    holds one, (card, key, None) when it got one, (None, None, None) when all are busy. Same teacher first (the
    fullest such card, so lessons pack and fewer cards run), then an empty card; a card never mixes teachers (its one
    model process serves one). Free seats are taken with put(skip_if_exists=True); a stale seat is reclaimed by
    exactly one caller; after a claim the card is re-read and a seat that raced with another teacher is given back."""
    keys = [[f"cseat:{c}:{i}" for i in range(per)] for c in range(cards)]
    vals = {k: d.get(k) for row in keys for k in row}
    for c, row in enumerate(keys):
        for k in row:
            v = vals[k]
            if _seat_fresh(v, now) and v.get("room") == room:
                return c, k, "already"
    live = {c: [vals[k] for k in keys[c] if _seat_fresh(vals[k], now)] for c in range(cards)}
    same = sorted((c for c in range(cards) if live[c] and len(live[c]) < per
                   and all((v.get("char") or "") == char for v in live[c])), key=lambda c: -len(live[c]))
    empty = [c for c in range(cards) if not live[c]]
    mine = {"room": room, "t": now, "state": "starting", "char": char}
    for c in same + empty:
        for k in keys[c]:
            v, got = vals[k], False
            if v is None:
                got = bool(d.put(k, mine, skip_if_exists=True))
            elif not _seat_fresh(v, now):
                if d.put(f"{k}:reclaim:{v.get('room')}:{v.get('t')}", now, skip_if_exists=True):
                    d.put(k, mine)
                    got = True
            if not got:
                continue
            others = [d.get(x) for x in keys[c] if x != k]
            if any(_seat_fresh(o, now) and (o.get("char") or "") != char and o.get("room") != room for o in others):
                try:  # another teacher took this card a moment ago: give the seat back, try the next card
                    if (d.get(k) or {}).get("room") == room:
                        d.pop(k)
                except Exception:  # noqa: BLE001
                    pass
                break
            return c, k, None
    return None, None, None


def _duration(data: bytes, mime: str) -> float:
    import io
    import subprocess
    import wave

    if mime == "audio/wav":
        try:
            with wave.open(io.BytesIO(data)) as w:
                return w.getnframes() / float(w.getframerate())
        except Exception:  # noqa: BLE001  (not plain PCM: decode it)
            pass
    try:
        out = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", "pipe:0", "-ac", "1", "-ar", "8000", "-f", "s16le",
                              "-"], input=data, capture_output=True, timeout=10).stdout
        return len(out) / 16000.0
    except Exception:  # noqa: BLE001
        return 0.0


@app.function(image=img, cpu=0.25, max_containers=2, volumes={"/work": work}, scaledown_window=300,
              secrets=[modal.Secret.from_name("avatar-factory-auth")])
@modal.concurrent(max_inputs=16)
@modal.fastapi_endpoint(method="POST")
def speak(body: dict) -> dict:
    # 7 Dec owner (option b): the LMS server wakes a teacher card when a learner opens the call screen, so the card is
    # (nearly) up by the time the call starts. Bearer only (the LMS server's AVATAR_FACTORY_TOKEN); no room, no token, no GPU
    # work beyond the card's own start (it scales down again after scaledown_window if no lesson comes).
    if str(body.get("clip", "")) == "avw":
        if not _authed(body):
            return {"ok": False, "http": 401, "why": "unauthorized"}
        if AV_PER_CARD > 1:
            TeacherCard(card=0).ping.spawn()
            return {"ok": True, "warm": "card 0"}
        return {"ok": True, "warm": "none"}
    tok = str(body.get("token", ""))
    if not 20 < len(tok) < 2000:
        return {"ok": False}
    clip = str(body.get("clip", "1"))
    if clip in ("avq", "avi"):  # 6 Dec live tutor contract: a sentence of the tutor's TTS audio / an interrupt
        import base64
        import time
        import uuid

        if not _authed(body):
            return {"ok": False, "http": 401, "why": "unauthorized"}
        room = str(body.get("room", ""))[:40]
        if clip == "avi":
            cmdq.put({"kind": "interrupt", "t": time.time()}, partition=room)
            return {"ok": True, "interrupted": True}
        try:
            seq = int(body.get("seq"))
            data = base64.b64decode(str(body.get("audio_b64") or ""), validate=True)
        except (TypeError, ValueError):
            return {"ok": False, "http": 400, "why": "bad seq or audio_b64"}
        mime = "audio/mpeg" if str(body.get("audio_mime")) == "audio/mpeg" else "audio/wav"
        if not data:
            return {"ok": False, "http": 400, "why": "empty audio"}
        if len(data) > AUDIO_MAX:
            return {"ok": False, "http": 413, "why": "audio over 2 MB"}
        g = str(body.get("gesture") or "").lower()[:16]
        t, sid = time.time(), uuid.uuid4().hex[:12]
        n = (len(data) + AUDIO_PART - 1) // AUDIO_PART
        cmdq.put_many([{"kind": "audio", "id": sid, "i": i, "n": n, "seq": seq, "mime": mime, "t": t,
                        "gesture": g if g in GESTURES else "", "final": body.get("final") is True,
                        "data": data[i * AUDIO_PART:(i + 1) * AUDIO_PART]} for i in range(n)], partition=room)
        print(f"sentence {room} seq {seq} {len(data)} B {mime} gesture {g or '-'} final {body.get('final') is True} "
              f"text {str(body.get('text') or '')[:160]!r}", flush=True)
        try:
            depth = int(livestate.get(room, 0) or 0) + 1
        except Exception:  # noqa: BLE001
            depth = None
        return {"ok": True, "seq": seq, "duration_s": round(_duration(data, mime), 2), "queue_depth": depth}
    if clip == "avs" and AV_LOAD:  # the card-load test app: every lesson goes to the one shared card (bearer only)
        if not _authed(body):
            return {"ok": False, "http": 401, "why": "unauthorized"}
        try:
            asp = float(body.get("aspect") or 0)
            asp = asp if 0.5 <= asp <= 2.0 else 0.0
        except (TypeError, ValueError):
            asp = 0.0
        TeacherLoad().session.spawn(tok, str(body.get("room", ""))[:40], "", asp)
        return {"ok": True, "mode": "session", "load": True}
    if clip == "avs":  # AVTR-1 session: the teacher joins the room and stays
        cid = str(body.get("character_id") or "")[:40]
        if cid and published_character(cid) is None:  # only published factory characters
            return {"ok": False, "why": "character not available"}
        try:  # the page panel's w/h (smart screen); missing / bad = today's frame
            asp = float(body.get("aspect") or 0)
            asp = asp if 0.5 <= asp <= 2.0 else 0.0
        except (TypeError, ValueError):
            asp = 0.0
        import time
        room = str(body.get("room", ""))[:40]
        if AV_PER_CARD > 1:  # the multi-lesson card (PLAN_3_PER_CARD): seats = cards x AV_PER_CARD, same teacher first
            try:
                card, key, already = _claim_card_seat(livestate, room, cid, time.time())
            except Exception as e:  # noqa: BLE001  (the shared state cannot be read: card 0, unseated)
                print("card seat claim failed:", type(e).__name__, flush=True)
                card, key, already = 0, "", None
            if already:
                return {"ok": True, "mode": "session", "already": True, "seat": key, "card": card,
                        "character": cid or "default"}
            if card is None:
                return {"ok": False, "http": 503, "why": f"all {AV_SEATS} teachers are busy", "busy": AV_SEATS}
            TeacherCard(card=card).session.spawn(tok, room, cid, asp, key)
            return {"ok": True, "mode": "session", "seat": key, "card": card, "character": cid or "default",
                    **({"aspect": asp} if asp else {})}
        try:
            seat, already = _claim_seat(livestate, room, time.time())
        except Exception as e:  # noqa: BLE001  (the shared state cannot be read: start anyway, unseated)
            print("seat claim failed:", type(e).__name__, flush=True)
            seat, already = -1, None
        if already:  # this room already has its teacher: no second GPU
            return {"ok": True, "mode": "session", "already": True, "seat": seat, "character": cid or "default"}
        if seat is None:  # all seats busy: never queue a lesson behind a running one
            return {"ok": False, "http": 503, "why": f"all {AV_SESSIONS} teachers are busy", "busy": AV_SESSIONS}
        TeacherAV().session.spawn(tok, room, cid, asp, seat)
        return {"ok": True, "mode": "session", "seat": seat, "character": cid or "default", **({"aspect": asp} if asp else {})}
    if clip.startswith("avx"):  # say one sentence in the running session; "avx:praise" picks the expression
        import time
        ex = clip.partition(":")[2]
        g = str(body.get("gesture") or "").lower()[:16]  # body mode: one of GESTURES; anything else = explain
        cmdq.put({"expr": ex if ex in AV_EXPR else "", "stop": ex == "stop", "t": time.time(),
                  "gesture": g if g in GESTURES else "explain", "secs": body.get("secs")},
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
def rooms(out: str = "out", n: int = 3, body: bool = False, extra_after_s: float = 30.0,
          site: str = "https://avatar.84-13-140-120.sslip.io"):
    """6 Dec: n lessons at once (each a real viewer in its own room: start, idle, one sentence, stop), then one
    more room asks for a teacher while they run (expected: 503, all busy, not queued)."""
    import json
    import time
    import urllib.request

    t0 = time.time()
    hs = [av_watch.spawn(site, "", body) for _ in range(n)]
    time.sleep(extra_after_s)
    j = json.load(urllib.request.urlopen(site + "/api/join", timeout=20))
    rq = urllib.request.Request(site + "/api/speak", data=json.dumps({"room": j["room"], "clip": "avs", "body": body}).encode(),
                                headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(rq, timeout=30) as r:
            extra = {"http": r.status, **json.loads(r.read() or b"{}")}
    except urllib.error.HTTPError as e:
        extra = {"http": e.code, **json.loads(e.read() or b"{}")}
    extra["at_s"] = round(time.time() - t0, 1)
    print("ROOMS_EXTRA " + json.dumps(extra), flush=True)
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    allr = {"extra_room": extra, "rooms": []}
    for i, h in enumerate(hs):
        r = h.get()
        for k, v in r.get("shots", {}).items():
            (od / f"room{i}_{k}.png").write_bytes(v)
        allr["rooms"].append(r["res"])
        print(f"ROOMS_{i} " + json.dumps(r["res"]), flush=True)
    (od / "rooms.json").write_text(json.dumps(allr, indent=1))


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



@app.local_entrypoint()
def body_test(out: str = "out", secs: float = 30.0, character_id: str = ""):
    """Offline half-body replay through the live code path (ephemeral app; deploy-time AV_BODY=1)."""
    import json

    r = TeacherAV().body_test.remote(secs, character_id)
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    if r.get("mp4"):
        (od / f"body_test_{character_id or 'default'}.mp4").write_bytes(r.pop("mp4"))
    (od / f"body_test_{character_id or 'default'}.json").write_text(json.dumps(r, indent=1))
    print("BODY_TEST_JSON " + json.dumps(r))


@app.function(image=img, cpu=1, memory=2048, timeout=900)
async def av_watch(site: str, character_id: str = "", body: bool = False) -> dict:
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
        b = {"room": room_name, "clip": clip}
        if character_id and clip == "avs":
            b["character_id"] = character_id
        if body and clip == "avs":
            b["body"] = True
        rq = urllib.request.Request(site + "/api/speak", data=json.dumps(b).encode(),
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
    for _ in range(20):  # the session's own result (which container served it, its first frame time)
        try:
            wr = await livestate.get.aio("res:" + room_name)
        except Exception:  # noqa: BLE001
            wr = None
        if wr:
            res["worker"] = {k: wr.get(k) for k in ("container", "first_frame_s", "connect_s", "late", "chunks", "end",
                                                    "mode", "size")}
            await livestate.pop.aio("res:" + room_name)
            break
        await asyncio.sleep(0.5)
    return {"res": res, "shots": shots}


@app.function(image=img, cpu=2, memory=4096, timeout=900)
async def av_record(site: str, secs: float = 30.0, character_id: str = "", body: bool = True,
                    script: list | None = None, aspect: float = 0.0) -> dict:
    """A real viewer records `secs` of the live stream (video + audio, as received from LiveKit) while a script of
    sentences with gestures is sent through the gateway. No secret is used or printed."""
    import asyncio
    import json
    import subprocess
    import time
    import urllib.request

    import numpy as np
    from livekit import rtc

    script = script or BODY_SCRIPT
    j = json.load(urllib.request.urlopen(site + "/api/join", timeout=20))
    room_name = j["room"]

    def say(clip, **kw):
        b = {"room": room_name, "clip": clip, **kw}
        if character_id and clip == "avs":
            b["character_id"] = character_id
        if body and clip == "avs":
            b["body"] = True
        if aspect and clip == "avs":  # the smart-screen panel's w/h
            b["aspect"] = aspect
        rq = urllib.request.Request(site + "/api/speak", data=json.dumps(b).encode(),
                                    headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(rq, timeout=30) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            return {"ok": False, "http": e.code}

    room, st, got = rtc.Room(), {"rec": False, "vf": 0, "size": None}, asyncio.Event()
    vf = open("/tmp/rec.yuv", "wb")
    pcm = []

    async def vreader(track):
        async for ev in rtc.VideoStream(track):
            f = ev.frame
            got.set()
            if st["rec"]:
                i4 = f.convert(rtc.VideoBufferType.I420)
                st["size"] = (i4.width, i4.height)
                vf.write(bytes(i4.data))
                st["vf"] += 1

    async def areader(track):
        async for ev in rtc.AudioStream(track, sample_rate=48000, num_channels=1):
            if st["rec"]:
                pcm.append(bytes(ev.frame.data))

    @room.on("track_subscribed")
    def _on(track, pub, participant):
        if track.kind == rtc.TrackKind.KIND_VIDEO:
            asyncio.ensure_future(vreader(track))
        elif track.kind == rtc.TrackKind.KIND_AUDIO:
            asyncio.ensure_future(areader(track))

    res = {"room": room_name}
    await room.connect(j["url"], j["token"])
    t0 = time.time()
    res["start"] = await asyncio.to_thread(say, "avs")
    try:
        await asyncio.wait_for(got.wait(), 420)
    except asyncio.TimeoutError:
        await room.disconnect()
        return {"res": {**res, "error": "no video within 420 s"}}
    res["first_video_s"] = round(time.time() - t0, 2)
    await asyncio.sleep(1.0)
    st["rec"], tr = True, time.time()
    sent = []
    for t, g, ex, ln in script:
        d = tr + t - time.time()
        if d > 0:
            await asyncio.sleep(d)
        r = await asyncio.to_thread(say, f"avx:{ex}" if ex else "avx", gesture=g, secs=ln)
        sent.append({"t": round(time.time() - tr, 2), "gesture": g, "ok": r.get("ok")})
    d = tr + secs - time.time()
    if d > 0:
        await asyncio.sleep(d)
    st["rec"] = False
    res["stop"] = await asyncio.to_thread(say, "avx:stop")
    await room.disconnect()
    vf.close()
    w, h = st["size"] or (0, 0)
    dur = time.time() - tr
    res.update(sent=sent, video_frames=st["vf"], size=[w, h], rec_s=round(dur, 1),
               recv_fps=round(st["vf"] / max(1e-3, secs), 1))
    if not st["vf"]:
        return {"res": res}
    Path("/tmp/rec.pcm").write_bytes(b"".join(pcm))
    fps = st["vf"] / secs
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{w}x{h}",
                    "-r", f"{fps:.3f}", "-i", "/tmp/rec.yuv", "-f", "s16le", "-ar", "48000", "-ac", "1", "-i",
                    "/tmp/rec.pcm", "-c:v", "libx264", "-crf", "18", "-r", "25", "-c:a", "aac", "-shortest",
                    "/tmp/rec.mp4"], check=True)
    return {"res": res, "mp4": Path("/tmp/rec.mp4").read_bytes()}


@app.function(image=img, cpu=2, memory=4096, timeout=900, volumes={"/work": work},
              secrets=[modal.Secret.from_name("avatar-factory-auth")])
async def av_tutor(site: str, body: bool = False, secs: float = 30.0, gap: float = 1.2, fmt: str = "wav",
                   aspect: float = 0.0) -> dict:
    """6 Dec live tutor proof, step 2: a real viewer records the LiveKit stream while this job plays the LMS's part
    with the contract calls: the tutor's sentences (real Gemma replies + real TTS, /work/tutorproof from step 1) are
    POSTed one reply at a time (seq increasing, final on a reply's last sentence) with the bearer from the Modal secret
    avatar-factory-auth (read only, never printed), then one barge-in (/api/interrupt) and the stop. Latency = POST ->
    the sentence's first sound at this viewer (audio and video leave the worker in the same chunk)."""
    import asyncio
    import base64
    import json
    import subprocess
    import time
    import urllib.parse
    import urllib.request

    import numpy as np
    from livekit import rtc

    auth = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()
    sents = json.loads(Path("/work/tutorproof/sentences.json").read_text())
    wavs = [Path("/work/tutorproof/" + x["file"]).read_bytes() for x in sents]
    mime = "audio/wav"
    if fmt == "mp3":  # what ElevenLabs gives as mp3_22050_32: about 8x smaller than 16 kHz 16-bit WAV
        wavs = [subprocess.run(["ffmpeg", "-loglevel", "error", "-i", "pipe:0", "-ac", "1", "-ar", "22050", "-b:a", "32k",
                                "-f", "mp3", "-"], input=w_, capture_output=True, check=True).stdout for w_ in wavs]
        mime = "audio/mpeg"
    res0 = {"audio_fmt": mime, "audio_bytes": [len(w_) for w_ in wavs]}
    j = json.load(urllib.request.urlopen(site + "/api/join", timeout=20))
    room_name = j["room"]
    import http.client
    import threading
    host = urllib.parse.urlsplit(site).netloc
    conn = {"c": None}
    lock = threading.Lock()

    def call(path, b, bearer=True):  # one kept-alive HTTPS connection, as an LMS server's HTTP client keeps
        data = json.dumps(b).encode()
        hd = {"Content-Type": "application/json", **({"Authorization": "Bearer " + auth} if bearer else {})}
        with lock:
            for attempt in (0, 1):
                t = time.time()
                if conn["c"] is None:
                    conn["c"] = http.client.HTTPSConnection(host, timeout=30)
                try:
                    conn["c"].request("POST", path, body=data, headers=hd)
                    r = conn["c"].getresponse()
                    raw, code = r.read(), r.status
                    break
                except (http.client.HTTPException, OSError):
                    conn["c"].close()
                    conn["c"] = None
                    if attempt:
                        return {"http": 0, "ms": round((time.time() - t) * 1000), "ok": False, "why": "connection"}
        try:
            out = json.loads(raw or b"{}")
        except ValueError:
            out = {}
        return {"http": code, "ms": round((time.time() - t) * 1000), **out}

    room, st, got = rtc.Room(), {"rec": False, "vf": 0, "size": None}, asyncio.Event()
    vf = open("/tmp/rec.yuv", "wb")
    pcm, pts, vts = [], [], []  # received audio (48 kHz), each audio / video frame's arrival time

    async def vreader(track):
        async for ev in rtc.VideoStream(track):
            got.set()
            if st["rec"]:
                i4 = ev.frame.convert(rtc.VideoBufferType.I420)
                st["size"] = (i4.width, i4.height)
                vf.write(bytes(i4.data))
                vts.append(time.time())
                st["vf"] += 1

    async def areader(track):
        async for ev in rtc.AudioStream(track, sample_rate=48000, num_channels=1):
            if st["rec"]:
                pcm.append(np.frombuffer(bytes(ev.frame.data), np.int16).copy())
                pts.append(time.time())

    @room.on("track_subscribed")
    def _on(track, pub, participant):
        if track.kind == rtc.TrackKind.KIND_VIDEO:
            asyncio.ensure_future(vreader(track))
        elif track.kind == rtc.TrackKind.KIND_AUDIO:
            asyncio.ensure_future(areader(track))

    res = {"room": room_name, "mode": "body" if body else "head", "sentences": sents, **res0}
    await room.connect(j["url"], j["token"])
    t0 = time.time()
    res["start"] = await asyncio.to_thread(call, "/api/speak", {"room": room_name, "clip": "avs",
                                                               **({"body": True} if body else {}),
                                                               **({"aspect": aspect} if aspect else {})})
    try:
        await asyncio.wait_for(got.wait(), 420)
    except asyncio.TimeoutError:
        await room.disconnect()
        return {"res": {**res, "error": "no video within 420 s"}}
    res["first_video_s"] = round(time.time() - t0, 2)
    res["unauth"] = await asyncio.to_thread(call, "/api/interrupt", {"room": room_name}, False)  # must be 401
    await asyncio.sleep(1.5)
    st["rec"], tr = True, time.time()
    posts, seq = [], 0
    replies = sorted({x["reply"] for x in sents})
    for r_ in replies:
        idx = [k for k, x in enumerate(sents) if x["reply"] == r_]
        for n_, k in enumerate(idx):
            b = {"room": room_name, "seq": seq, "audio_b64": base64.b64encode(wavs[k]).decode(),
                 "audio_mime": mime, "gesture": sents[k]["gesture"], "text": sents[k]["text"],
                 **({"final": True} if n_ == len(idx) - 1 else {})}
            t = time.time()
            r = await asyncio.to_thread(call, "/api/speak", b)
            posts.append({"seq": seq, "reply": r_, "first_of_reply": n_ == 0, "t_post": t, "gesture": sents[k]["gesture"],
                          "secs": sents[k]["secs"], **{kk: r.get(kk) for kk in ("http", "ms", "gw_ms", "ok", "duration_s", "queue_depth", "why")}})
            seq += 1
        await asyncio.sleep(sum(sents[k]["secs"] for k in idx) + gap)
    # barge-in: the first reply again (new seq numbers), interrupted 1.5 s into it
    idx = [k for k, x in enumerate(sents) if x["reply"] == replies[0]]
    for n_, k in enumerate(idx):
        r = await asyncio.to_thread(call, "/api/speak", {"room": room_name, "seq": seq, "audio_b64": base64.b64encode(wavs[k]).decode(),
                                                         "audio_mime": mime, "gesture": sents[k]["gesture"]})
        posts.append({"seq": seq, "reply": "barge", "first_of_reply": n_ == 0, "t_post": time.time(), "http": r.get("http"),
                      "ok": r.get("ok"), "queue_depth": r.get("queue_depth")})
        seq += 1
    await asyncio.sleep(1.5)
    t_int = time.time()
    res["interrupt"] = await asyncio.to_thread(call, "/api/interrupt", {"room": room_name})
    d = max(tr + secs, time.time() + 2.5) - time.time()
    await asyncio.sleep(d)
    st["rec"] = False
    res["stop"] = await asyncio.to_thread(call, "/api/speak", {"room": room_name, "clip": "avx:stop"})
    await room.disconnect()
    vf.close()
    for _ in range(30):  # the session's own result (late chunks = underruns, queue -> air per sentence)
        try:
            wr = await livestate.get.aio("res:" + room_name)
        except Exception:  # noqa: BLE001
            wr = None
        if wr:
            res["worker"] = wr
            try:
                await livestate.pop.aio("res:" + room_name)
            except Exception:  # noqa: BLE001
                pass
            break
        await asyncio.sleep(0.5)
    # first sound after each POST (sentences start 50 ms after their own beginning: TTS lead kept)
    a = np.concatenate(pcm).astype(np.float32) if pcm else np.zeros(0, np.float32)
    fl = np.array([len(x) for x in pcm])
    rms = np.array([float(np.sqrt(np.mean(x.astype(np.float32) ** 2))) for x in pcm]) if pcm else np.zeros(0)
    tp = np.array(pts)
    thr = 300.0

    def onset(t_from):
        ok = np.nonzero((tp >= t_from) & (rms > thr))[0]
        return float(tp[ok[0]]) if len(ok) else None

    lat = []
    for p_ in posts:
        if p_["first_of_reply"] and p_["reply"] != "barge":
            o = onset(p_["t_post"])
            p_["post_to_sound_ms"] = round((o - p_["t_post"]) * 1000) if o else None
            if o:
                lat.append(p_["post_to_sound_ms"])
    q = np.nonzero((tp >= t_int) & (rms > thr))[0]
    quiet = np.nonzero((tp >= t_int) & (rms <= thr))[0]
    res["interrupt_to_silence_ms"] = round((float(tp[quiet[0]]) - t_int) * 1000) if len(quiet) else None
    res["sound_after_interrupt_ms"] = round((float(tp[q[-1]]) - t_int) * 1000) if len(q) else 0
    for p_ in posts:
        p_["t_post"] = round(p_["t_post"] - tr, 3)
    res.update(posts=posts, latency_ms=sorted(lat), latency_p50_ms=(sorted(lat)[len(lat) // 2] if lat else None),
               video_frames=st["vf"], size=list(st["size"] or (0, 0)), rec_s=round(time.time() - tr, 1),
               t_interrupt=round(t_int - tr, 3), audio_frames=len(pcm), rms_thr=thr)
    if not st["vf"]:
        return {"res": res}
    w, h = st["size"]
    Path("/tmp/rec.pcm").write_bytes(a.astype(np.int16).tobytes())
    # the video's own frame rate from its arrival times, and the audio shifted so both start where they arrived
    fps = (len(vts) - 1) / max(vts[-1] - vts[0], 1e-3) if len(vts) > 1 else 25.0
    a0 = float(tp[0] - fl[0] / 48000) if len(tp) else vts[0]
    off = a0 - vts[0]
    res.update(recv_fps=round(fps, 2), audio_minus_video_start_ms=round(off * 1000))
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{w}x{h}",
                    "-r", f"{fps:.3f}", "-i", "/tmp/rec.yuv", "-itsoffset", f"{off:.3f}", "-f", "s16le", "-ar", "48000",
                    "-ac", "1", "-i", "/tmp/rec.pcm", "-c:v", "libx264", "-crf", "18", "-r", "25", "-c:a", "aac",
                    "-shortest", "/tmp/rec.mp4"], check=True)
    np.save("/tmp/apts.npy", np.stack([tp - tr, fl]).astype(np.float64))
    res["video_t"] = [round(v - tr, 3) for v in vts[::25]]
    return {"res": res, "mp4": Path("/tmp/rec.mp4").read_bytes(), "apts": Path("/tmp/apts.npy").read_bytes()}


STU_TURNS = [  # the card listening test: student turns on the volume stt-race-work (the STT bench's own clips)
    ("fusha/fusha_0007", "msa"), ("en/en_0076", "en"), ("mixed/mixed_0000", "ar"), ("kids/kids_0000", "en"),
    ("fusha/fusha_0010", "msa"), ("en/en_0079", "en"), ("mixed/mixed_0002", "ar"), ("kids/kids_0001", "en"),
    ("egy/egy_0001", "ar"), ("fusha/fusha_0016", "msa"), ("en/en_0080", "en"), ("mixed/mixed_0003", "ar"),
    ("kids/kids_0002", "en")]


def _tts_replies() -> list:
    """the card voice test: tutor-length replies (2-3 sentences, fusha / Egyptian / English / mixed, a mood each)
    from the voice bake-off sentences (fusha fully diacritised; sentences with digits left out)."""
    import json
    S = json.loads(Path("/work/voice/ft/eval_sentences.json").read_text())
    by = {x["sid"]: x for x in S["base"]}
    plan = [("f01 f04 f06", "calm"), ("e01 e03 e10", "happy"), ("n01 n05 n06", "calm"), ("m01 m03 m05", "neutral"),
            ("e02 e04 e08", "gentle"), ("n03 n07", "happy"), ("f05 f08 f09", "calm"), ("n04 n08", "curious"),
            ("f10 f12 f13", "neutral"), ("e05 e07 e09", "curious"), ("m02 m04 n10", "excited"), ("f11 f15 f07", "gentle")]
    return [[{"text": by[i]["text"], "lang": "en" if by[i]["set"] == "en" else "ar", "mood": mo,
              "gesture": "explain" if j else "praise" if mo in ("happy", "excited") else "ask" if mo == "curious"
              else "explain"} for j, i in enumerate(ids.split())] for ids, mo in plan]


@app.function(image=img, cpu=float(os.environ.get("AV_VIEWER_CPU", "4")), memory=4096, timeout=1200, volumes={"/work": work},
              secrets=[modal.Secret.from_name("avatar-factory-auth")])
async def av_load_room(site: str, secs: float = 180.0, rec_s: float = 0.0, gap: float = 1.2, idx: int = 0,
                       prod: bool = False, tts: bool = False, stt: bool = False, speak_ratio: float = 0.0) -> dict:
    """6 Dec card-load test: one lesson on the shared card (avatar-live-load), driven like the LMS (av_tutor): the
    gateway's "avs" with "load": true + the bearer, then the tutor's real TTS replies (/work/tutorproof) POSTed one
    sentence at a time at normal pace for `secs`, then the stop. A real LiveKit viewer receives audio + video the
    whole time; rec_s > 0 also records the first rec_s seconds of speech. POST -> first sound per reply."""
    import asyncio
    import base64
    import http.client
    import json
    import subprocess
    import threading
    import time
    import urllib.parse
    import urllib.request

    import numpy as np
    from livekit import rtc

    auth = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()
    sents = json.loads(Path("/work/tutorproof/sentences.json").read_text())
    wavs = [Path("/work/tutorproof/" + x["file"]).read_bytes() for x in sents]
    replies = sorted({x["reply"] for x in sents})
    j = json.load(urllib.request.urlopen(site + "/api/join", timeout=20))
    room_name = j["room"]
    host = urllib.parse.urlsplit(site).netloc
    conn, lock = {"c": None}, threading.Lock()

    def call(path, b):
        data = json.dumps(b).encode()
        hd = {"Content-Type": "application/json", "Authorization": "Bearer " + auth}
        with lock:
            for attempt in (0, 1):
                t = time.time()
                if conn["c"] is None:
                    conn["c"] = http.client.HTTPSConnection(host, timeout=30)
                try:
                    conn["c"].request("POST", path, body=data, headers=hd)
                    r = conn["c"].getresponse()
                    raw, code = r.read(), r.status
                    break
                except (http.client.HTTPException, OSError):
                    conn["c"].close()
                    conn["c"] = None
                    if attempt:
                        return {"http": 0, "ms": round((time.time() - t) * 1000), "ok": False, "why": "connection"}
        try:
            out = json.loads(raw or b"{}")
        except ValueError:
            out = {}
        return {"http": code, "ms": round((time.time() - t) * 1000), **out}

    room, got = rtc.Room(), asyncio.Event()
    st = {"rec": False, "vf": 0, "size": None, "vall": 0}
    vf = open("/tmp/rec.yuv", "wb")
    pcm, pts, vts, vall = [], [], [], []

    async def vreader(track):
        async for ev in rtc.VideoStream(track):
            got.set()
            vall.append(time.time())
            if st["rec"]:
                i4 = ev.frame.convert(rtc.VideoBufferType.I420)
                st["size"] = (i4.width, i4.height)
                vf.write(bytes(i4.data))
                vts.append(time.time())
                st["vf"] += 1

    async def areader(track):
        async for ev in rtc.AudioStream(track, sample_rate=48000, num_channels=1):
            x = np.frombuffer(bytes(ev.frame.data), np.int16)
            pts.append(time.time())
            pcm.append(x.copy() if st["rec"] else np.array([int(np.sqrt(np.mean(x.astype(np.float32) ** 2)))], np.int16))

    @room.on("track_subscribed")
    def _on(track, pub, participant):
        if track.kind == rtc.TrackKind.KIND_VIDEO:
            asyncio.ensure_future(vreader(track))
        elif track.kind == rtc.TrackKind.KIND_AUDIO:
            asyncio.ensure_future(areader(track))

    res = {"room": room_name, "idx": idx}
    await room.connect(j["url"], j["token"])
    t0 = time.time()
    for attempt in range(4):  # the gateway's link to the worker can drop a request (502 RemoteDisconnected): asked again
        res["start"] = await asyncio.to_thread(call, "/api/speak", {"room": room_name, "clip": "avs", "body": True,
                                                                   **({} if prod else {"load": True})})
        if res["start"].get("http") == 200:
            break
        res.setdefault("start_retries", []).append(res["start"])
        await asyncio.sleep(1.5 + attempt)
    try:
        await asyncio.wait_for(got.wait(), 600)
    except asyncio.TimeoutError:
        await room.disconnect()
        return {"res": {**res, "error": "no video within 600 s"}}
    res["first_video_s"] = round(time.time() - t0, 2)
    await asyncio.sleep(1.0 + 0.37 * (idx % 8))  # rooms do not all speak on the same beat
    st["rec"], tr = rec_s > 0, time.time()
    lags, c0 = [], os.times()  # 7 Dec: is the viewer itself the bottleneck? its event loop's stalls and its own CPU

    async def lagmon():
        while True:
            t_ = time.perf_counter()
            await asyncio.sleep(0.05)
            d_ = time.perf_counter() - t_ - 0.05
            if d_ > 0.08:
                lags.append((time.time() - d_, time.time()))
    lagtask = asyncio.ensure_future(lagmon())
    posts, seq, k = [], 0, idx
    while tts and time.time() - tr < secs:  # the card voice test: the tutor's replies as text, voiced on the card
        R = _tts_replies()
        rep = R[k % len(R)]
        k += 1
        for n_, x in enumerate(rep):
            t = time.time()
            await cmdq.put.aio({"kind": "tts", "text": x["text"], "lang": x["lang"], "mood": x["mood"], "gender": "m",
                                "seq": seq, "t": t, "gesture": x["gesture"],
                                **({"final": True} if n_ == len(rep) - 1 else {})}, partition=room_name)
            posts.append({"seq": seq, "first_of_reply": n_ == 0, "t_post": t, "http": 200, "lang": x["lang"]})
            seq += 1
        seen, tw = False, time.time()
        while time.time() - tw < 90:  # until the reply has played (queue depth up, then back to 0)
            try:
                d_ = await livestate.get.aio(room_name)
            except Exception:  # noqa: BLE001
                d_ = None
            seen = seen or bool(d_)
            if seen and not d_ or (not seen and time.time() - tw > 30):
                break
            await asyncio.sleep(0.25)
        if stt:  # the card listening test: a recorded student turn into the card's listener, then wait for its result
            cl, lg = STU_TURNS[(k + idx * 4) % len(STU_TURNS)]
            try:
                n0 = await livestate.get.aio("stt:" + room_name) or 0
            except Exception:  # noqa: BLE001
                n0 = 0
            await cmdq.put.aio({"kind": "stt", "clip": cl, "lang": lg, "t": time.time()}, partition=room_name)
            tw = time.time()
            while time.time() - tw < 60:
                try:
                    if (await livestate.get.aio("stt:" + room_name) or 0) > n0:
                        break
                except Exception:  # noqa: BLE001
                    pass
                await asyncio.sleep(0.25)
            await asyncio.sleep(0.5)
        else:
            await asyncio.sleep(gap + 1.5)  # the student's turn
        if st["rec"] and time.time() - tr > rec_s:
            st["rec"] = False
    while not tts and time.time() - tr < secs:
        r_ = replies[k % len(replies)]
        k += 1
        ids = [i for i, x in enumerate(sents) if x["reply"] == r_]
        for n_, i in enumerate(ids):
            b = {"room": room_name, "seq": seq, "audio_b64": base64.b64encode(wavs[i]).decode(), "audio_mime": "audio/wav",
                 "gesture": sents[i]["gesture"], "text": sents[i]["text"], **({"final": True} if n_ == len(ids) - 1 else {})}
            t = time.time()
            r = await asyncio.to_thread(call, "/api/speak", b)
            posts.append({"seq": seq, "first_of_reply": n_ == 0, "t_post": t, "http": r.get("http"), "ms": r.get("ms"),
                          "gw_ms": r.get("gw_ms")})
            seq += 1
        said_s = sum(sents[i]["secs"] for i in ids)
        # speak_ratio (6 Dec cost plan): the student's turn after each reply, so the teacher speaks that share of the time
        await asyncio.sleep(said_s + gap + (said_s * (1 / speak_ratio - 1) if 0 < speak_ratio < 1 else 0))
        if st["rec"] and time.time() - tr > rec_s:
            st["rec"] = False
    st["rec"] = False
    await asyncio.sleep(2.0)
    res["stop"] = await asyncio.to_thread(call, "/api/speak", {"room": room_name, "clip": "avx:stop"})
    t_end = time.time()
    await room.disconnect()
    vf.close()
    for _ in range(40):
        try:
            wr = await livestate.get.aio("res:" + room_name)
        except Exception:  # noqa: BLE001
            wr = None
        if wr:
            res["worker"] = wr
            try:
                await livestate.pop.aio("res:" + room_name)
            except Exception:  # noqa: BLE001
                pass
            break
        await asyncio.sleep(0.5)
    rms = np.array([float(x[0]) if len(x) == 1 else float(np.sqrt(np.mean(x.astype(np.float32) ** 2))) for x in pcm])
    tp = np.array(pts)
    thr = 300.0
    lat = []
    for p_ in posts:
        if p_["first_of_reply"]:
            ok = np.nonzero((tp >= p_["t_post"]) & (rms > thr))[0]
            if len(ok):
                p_["post_to_sound_ms"] = round((float(tp[ok[0]]) - p_["t_post"]) * 1000)
                lat.append(p_["post_to_sound_ms"])
        p_["t_post"] = round(p_["t_post"] - tr, 3)
    va = np.array([v for v in vall if tr <= v <= t_end])
    gaps = np.diff(va) if len(va) > 1 else np.zeros(0)
    lagtask.cancel()
    c1 = os.times()
    gi = [i for i in range(len(gaps)) if gaps[i] > 0.2]
    stall = [i for i in gi if any(a_ < va[i + 1] and b_ > va[i] for a_, b_ in lags)]
    res.update(viewer_cpu_cores=round((c1.user - c0.user + c1.system - c0.system) / max(1e-3, t_end - tr), 2),
               loop_stalls_over_80ms=len(lags), loop_stall_max_ms=round(max([(b_ - a_) * 1000 for a_, b_ in lags] or [0])),
               gaps_with_viewer_stall=len(stall), gaps_in_rec_window=sum(1 for i in gi if va[i] - tr < rec_s + 1))
    res.update(posts=posts, latency_ms=sorted(lat), secs=round(t_end - tr, 1), t_speak0=tr, t_end=t_end,
               recv_fps=round((len(va) - 1) / max(1e-3, va[-1] - va[0]), 2) if len(va) > 1 else 0,
               video_gaps_over_200ms=int((gaps > 0.2).sum()), video_gap_max_ms=round(float(gaps.max()) * 1000) if len(gaps) else None,
               post_http_bad=sum(1 for p_ in posts if p_.get("http") != 200))
    res = json.loads(json.dumps(res, default=lambda o: o.item() if hasattr(o, "item") else str(o)))  # no numpy types
    if not st["vf"]:
        return {"res": res}
    w, h = st["size"]
    a = np.concatenate([x for x in pcm if len(x) > 1]).astype(np.int16)
    tpr = np.array([t for t, x in zip(pts, pcm) if len(x) > 1])
    fl0 = next(len(x) for x in pcm if len(x) > 1)
    Path("/tmp/rec.pcm").write_bytes(a.tobytes())
    fps = (len(vts) - 1) / max(vts[-1] - vts[0], 1e-3) if len(vts) > 1 else 25.0
    off = float(tpr[0] - fl0 / 48000) - vts[0]
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{w}x{h}",
                    "-r", f"{fps:.3f}", "-i", "/tmp/rec.yuv", "-itsoffset", f"{off:.3f}", "-f", "s16le", "-ar", "48000",
                    "-ac", "1", "-i", "/tmp/rec.pcm", "-c:v", "libx264", "-crf", "20", "-r", "25", "-c:a", "aac",
                    "-shortest", "/tmp/rec.mp4"], check=True)
    res.update(rec_fps=round(fps, 2), rec_frames=st["vf"], size=[w, h])
    return {"res": res, "mp4": Path("/tmp/rec.mp4").read_bytes()}


@app.local_entrypoint()
def cardload(out: str = "out", cases: str = "1,8,12", secs: float = 180.0, rec_s: float = 20.0,
             site: str = "https://avatar.84-13-140-120.sslip.io", app_name: str = "avatar-live-load", tts: bool = False,
             stt: bool = False, secs_more: float = 0.0, speak_ratio: float = 0.0):
    """6 Dec card-load test: for each case n, n lessons at once on ONE L40S (the deployed test app avatar-live-load),
    each a real LiveKit viewer + the LMS's calls; 2 rooms record rec_s seconds. Then the card's own GPU / CPU samples
    for the speaking window. Nothing in avatar-live / avatar-live-body is used except the shared gateway."""
    import json
    import time

    L = modal.Cls.from_name(app_name, "TeacherLoad")
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    t = time.time()
    try:  # wakes the card (all slots start in its enter) before any room asks; a card that cannot start ends the test
        boot = L().stats.spawn().get(timeout=900)
    except Exception as e:  # noqa: BLE001
        print("CARD_BOOT_FAILED " + repr(e)[:300], flush=True)
        raise SystemExit(1)
    print("CARD_BOOT " + json.dumps({**boot["boot"], "wall_s": round(time.time() - t, 1)}), flush=True)
    allc = {"boot": boot["boot"], "cases": []}
    try:  # a test app deployed with AV_LOAD_PROFILE=1: the child's stage and batch timings
        pr_ = L().profile.remote().get("prof")
        if pr_:
            allc["prof"] = pr_
            print("CARD_PROF " + json.dumps(pr_), flush=True)
    except Exception as e:  # noqa: BLE001
        print("CARD_PROF_FAILED " + repr(e)[:200], flush=True)
    for ci, n in enumerate([int(x) for x in cases.split(",") if x.strip()]):
        tc = time.time()
        secs_n = secs if (ci == 0 or not secs_more) else secs_more
        hs = [av_load_room.spawn(site, secs_n, rec_s if (i < 2 or tts) else 0.0, 1.2, i, False, tts, stt, speak_ratio)
              for i in range(n)]
        rs = []
        for i, h in enumerate(hs):
            try:
                r = h.get()
            except Exception as e:  # noqa: BLE001
                r = {"res": {"idx": i, "error": repr(e)[:300]}}
            if r.get("mp4"):
                (od / f"load{n}_room{i}.mp4").write_bytes(r["mp4"])
            rs.append(r["res"])
        t0 = max([x.get("t_speak0", 0) for x in rs] + [0])
        t1 = min([x.get("t_end", time.time()) for x in rs] + [time.time()])
        sm = L().stats.remote(t0, t1)
        case = {"n": n, "rooms": rs, "samples": sm["samples"], "wall_s": round(time.time() - tc, 1)}
        (od / f"load{n}.json").write_text(json.dumps(case, indent=1))
        ws = [x.get("worker") or {} for x in rs]
        lat = sorted(v for x in rs for v in x.get("latency_ms", []))
        p95s = [w.get("chunk_ms_p95") for w in ws if w.get("chunk_ms_p95") is not None]
        p50s = sorted(w.get("chunk_ms_p50") for w in ws if w.get("chunk_ms_p50") is not None)
        sv = sm["samples"]

        def pick(key):
            v = [x[key] for x in sv if x.get(key) is not None]
            return {"mean": round(sum(v) / len(v), 1), "max": round(max(v), 1)} if v else None
        summ = {"n": n, "rooms_ok": sum(1 for x in rs if x.get("worker") and not x.get("error")),
                "errors": [x.get("error") for x in rs if x.get("error")],
                "renderer": sorted({str((x.get("worker") or {}).get("renderer")) for x in rs}), "secs": secs_n,
                "chunk_ms_p50_median": p50s[len(p50s) // 2] if p50s else None,
                "chunk_ms_p95_worst": max(p95s) if p95s else None,
                "underruns_total": sum(w.get("late", 0) for w in ws), "late_max_ms": max([w.get("late_max_ms", 0) for w in ws] + [0]),
                "post_to_sound_p50": lat[len(lat) // 2] if lat else None,
                "post_to_sound_p95": lat[min(len(lat) - 1, int(len(lat) * 0.95))] if lat else None,
                "recv_fps_min": min([x.get("recv_fps", 0) for x in rs] + [99]),
                "video_gaps_over_200ms": sum(x.get("video_gaps_over_200ms", 0) for x in rs),
                "gpu_util": pick("gpu_util"), "gpu_mem_mb": pick("gpu_mem_mb"), "cpu_cores": pick("cores"),
                "load1": pick("load1"),
                "post_http_bad": sum(x.get("post_http_bad", 0) for x in rs)}
        tt = [t_ for w in ws for t_ in (w.get("tts") or [])]
        if tt:  # the card voice test: the in-card VoxCPM2's own timings (first audio counts the queue on the card)

            def pq_(key):
                v = sorted(t_[key] for t_ in tt if t_.get(key) is not None)
                return {"p50": v[len(v) // 2], "p95": v[min(len(v) - 1, int(len(v) * 0.95))], "max": v[-1]} if v else None
            summ.update(tts_sentences=len(tt), tts_err=sum(w.get("tts_err", 0) for w in ws), tts_ttfa_ms=pq_("ttfa_ms"),
                        tts_queue_ms=pq_("queue_ms"), tts_rtf=pq_("rtf"), tts_post_to_ready_ms=pq_("post_to_ready_ms"),
                        boot_tts={k_: allc["boot"].get(k_) for k_ in ("tts_ready", "tts_wait_s", "gpu_after", "gpu_after_tts")})
        ss = [t_ for x in rs for t_ in ((x.get("worker") or {}).get("stt") or [])]
        if ss:  # the card listening test: first text after the student starts, final after they stop

            def pq2(v):
                v = sorted(x for x in v if x is not None)
                return {"p50": v[len(v) // 2], "p95": v[min(len(v) - 1, int(len(v) * 0.95))], "max": v[-1]} if v else None
            summ.update(stt_turns=len(ss), stt_err=sum(1 for t_ in ss if t_.get("error")),
                        stt_forced=sum(1 for t_ in ss if t_.get("forced_end")),
                        stt_first_text_s=pq2([t_.get("first_text_s") for t_ in ss]),
                        stt_final_after_end_ms=pq2([t_.get("final_after_end_ms") for t_ in ss]),
                        stt_final_lag_ms=pq2([v for t_ in ss for v in (t_.get("final_lag_ms") or [])]),
                        boot_stt={k_: allc["boot"].get(k_) for k_ in ("stt_ready", "stt_wait_s", "gpu_after_stt")})
        allc["cases"].append(summ)
        print("CARD_CASE " + json.dumps(summ), flush=True)
        und_ = summ["underruns_total"] / max(1, n) / (max(1.0, secs_n) / 60)
        if summ["rooms_ok"] < n or und_ >= 5:  # 7 Dec: stop at the first level the card does not hold (saves the card)
            print(f"CARD_STOP level {n} does not hold ({und_:.1f} underruns/student/min, {summ['rooms_ok']}/{n} rooms)", flush=True)
            break
        if summ["rooms_ok"] < n or summ["recv_fps_min"] < 15 or summ["underruns_total"] > 20 * n:  # this many does not hold
            print(f"CARD_STOP case {n} does not hold: no bigger case", flush=True)
            break
        time.sleep(8)
    (od / "cardload.json").write_text(json.dumps(allc, indent=1))


# 6 Dec (owner): the same per-stage profile on bigger cards. Each card needs its own TensorRT engines (tied to the GPU
# model): built once into /work/avtr1/<card> and kept for reuse. Test app / ephemeral runs only (AV_LOAD=1).
GPU_RATE = {"L40S": 0.000542, "H100": 0.001097, "H200": 0.001261, "B200": 0.001736}  # Modal list $/s per GPU
GPU_CPU, GPU_MEM = 8, 32  # cores, GiB (as production): + 8 * 0.0000131 + 32 * 0.00000222 $/s


AV_ENGINE_CHECK = r"""
import ctypes, json
import tensorrt as trt
from avtr1_renderer.avtr1_artifact_manager import get_artifact_manager, get_trt_engine_path, get_storage_root
mgr = get_artifact_manager()
try:
    ctypes.CDLL(str(mgr.storage_path("warp_plugin")))
except Exception as e:
    print("plugin not loaded:", e)
lg = trt.Logger(trt.Logger.ERROR)
trt.init_libnvinfer_plugins(lg, "")
rt = trt.Runtime(lg)
res = {}
for k in ("decoder", "warp_network", "stitch_network", "modnet", "hubert_lbs", "avtr1_encode", "avtr1_decode"):
    p = get_trt_engine_path(k)
    ok = False
    if p.is_file():
        try:
            ok = rt.deserialize_cuda_engine(p.read_bytes()) is not None
        except Exception:
            ok = False
        if not ok:
            p.unlink()
    res[k] = ok
n = get_storage_root() / "avtr1_normalizer.safetensors"
ok = False
if n.is_file():
    try:
        from safetensors.torch import load_file
        load_file(str(n))
        ok = True
    except Exception:
        n.unlink()
res["normalizer"] = ok
print("ENGCHK " + json.dumps(res), flush=True)
"""


def _gpu_prof_impl(tag: str) -> dict:
    import json
    import shutil
    import subprocess
    import time

    t_in = time.time()
    try:
        livestate.put(f"gpuprof:{tag}", {"started": t_in})
    except Exception:  # noqa: BLE001
        pass
    name = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
                          capture_output=True, text=True).stdout.strip()
    gk = next((k for k in ("B200", "H200", "H100", "L40S") if k in name), tag)
    store = Path(f"/work/avtr1/{gk}")
    out = {"gpu": name, "card": gk}
    work.reload()
    if not (store / "engines_ok.txt").exists():
        t = time.time()
        # weights are the same for every GPU; engines never come from another card's folder
        shutil.copytree("/work/avtr1/dl", store, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns("*.engine", "engines_ok.txt"))
        out["copy_s"] = round(time.time() - t, 1)
        t = time.time()
        env_ = {**os.environ, "AVTR1_LOCAL_STORAGE": str(store)}
        py_ = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python"]
        # an engine left by a stopped earlier build is kept only if TensorRT loads it on this card (a cut-off or
        # wrong-card file fails and is deleted); only the missing ones are built, each committed when written
        Path("/tmp/av_engchk.py").write_text(AV_ENGINE_CHECK)
        c_ = subprocess.run(py_ + ["/tmp/av_engchk.py"], capture_output=True, text=True, cwd="/opt/avtr1", env=env_)
        chk = next((json.loads(x[7:]) for x in c_.stdout.splitlines() if x.startswith("ENGCHK ")), None)
        if chk is None:
            out["error"] = "engine check: " + (c_.stdout + c_.stderr)[-2500:]
            return out
        out["reused"] = sorted(k for k, v in chk.items() if v)
        out["check_s"] = round(time.time() - t, 1)
        ren = [a for k, a in (("decoder", "decoder"), ("warp_network", "warp"), ("modnet", "modnet"),
                              ("stitch_network", "stitch")) if not chk.get(k)]
        steps = ([["scripts/build_renderer_engines.py", *ren]] if ren else []) + \
            ([["scripts/build_avtr1_engines.py"]] if not all(chk.get(k) for k in ("avtr1_encode", "avtr1_decode",
                                                                                 "normalizer")) else []) + \
            ([["scripts/build_hubert_engine.py"]] if not chk.get("hubert_lbs") else [])
        out["build_steps"] = {}
        for st in steps:
            t1 = time.time()
            r = subprocess.run(py_ + st, capture_output=True, text=True, cwd="/opt/avtr1", env=env_)
            out["build_steps"][" ".join(st)[8:]] = round(time.time() - t1, 1)
            if r.returncode != 0:
                out["build_s"] = round(time.time() - t, 1)
                out["error"] = (r.stdout + r.stderr)[-2500:]
                return out
            work.commit()
        out["build_s"] = round(time.time() - t, 1)
        (store / "engines_ok.txt").write_text(name)
        work.commit()
    else:
        out["build_s"] = 0.0
    t = time.time()
    Path("/tmp/av_body_runner.py").write_text(AV_BODY_RUNNER)
    Path("/tmp/av_prof.json").unlink(missing_ok=True)
    args = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "/tmp/av_body_runner.py",
            json.dumps({"dir": BODY_DEFAULT, "names": [f"g_{g}" for g in GESTURES], "presets": AV_EXPR,
                        "dirs": "/work/avtr1/expr_dirs.json", "head_clamp": 12})]
    p_ = subprocess.Popen(args, cwd="/opt/avtr1", stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          env={**os.environ, "AV_PROFILE": "1", "AVTR1_LOCAL_STORAGE": str(store)})
    ready = False
    while True:
        line = p_.stdout.readline()
        if not line:
            break
        if line.startswith(b"READY"):
            ready = True
            break
    try:
        p_.stdin.close()
        p_.wait(timeout=20)
    except Exception:  # noqa: BLE001
        p_.kill()
    out["profile_s"] = round(time.time() - t, 1)
    pf = Path("/tmp/av_prof.json")
    if ready and pf.exists():
        out["prof"] = json.loads(pf.read_text())
    else:
        out["error"] = "profile: " + (p_.stderr.read() or b"").decode(errors="replace")[-2500:]
    out["wall_s"] = round(time.time() - t_in, 1)
    return out


if AV_LOAD:
    _GPK = dict(image=av_live, volumes={"/work": work}, cpu=GPU_CPU, memory=GPU_MEM * 1024, timeout=3600,
                scaledown_window=2, retries=0)

    @app.function(gpu="H100", **_GPK)
    def gpu_prof_h100() -> dict:
        return _gpu_prof_impl("H100")

    @app.function(gpu="H200", **_GPK)
    def gpu_prof_h200() -> dict:
        return _gpu_prof_impl("H200")

    @app.function(gpu="B200", **_GPK)
    def gpu_prof_b200() -> dict:
        return _gpu_prof_impl("B200")

    _GP = {"H100": gpu_prof_h100, "H200": gpu_prof_h200, "B200": gpu_prof_b200}

    def _fc_engines_impl() -> dict:
        """Full-card test: build the avatar's TensorRT engines for this card once (kept in /work/avtr1/<card>), timed."""
        import json
        import shutil
        import subprocess
        import time
        name = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
                              capture_output=True, text=True).stdout.strip()
        gk = next((k for k in ("B200", "H200", "H100", "L40S") if k in name), "?")
        store = Path(f"/work/avtr1/{gk}")
        out = {"gpu": name, "card": gk, "t_start": time.time()}
        work.reload()
        if (store / "engines_ok.txt").exists():
            out["build_s"] = 0.0
            return out
        t = time.time()
        shutil.copytree("/work/avtr1/dl", store, dirs_exist_ok=True, ignore=shutil.ignore_patterns("*.engine", "engines_ok.txt"))
        out["copy_s"] = round(time.time() - t, 1)
        env_ = {**os.environ, "AVTR1_LOCAL_STORAGE": str(store)}
        py_ = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python"]
        Path("/tmp/av_engchk.py").write_text(AV_ENGINE_CHECK)
        c_ = subprocess.run(py_ + ["/tmp/av_engchk.py"], capture_output=True, text=True, cwd="/opt/avtr1", env=env_)
        chk = next((json.loads(x[7:]) for x in c_.stdout.splitlines() if x.startswith("ENGCHK ")), None)
        if chk is None:
            out["error"] = "engine check: " + (c_.stdout + c_.stderr)[-2500:]
            return out
        out["reused"] = sorted(k for k, v in chk.items() if v)
        ren = [a_ for k, a_ in (("decoder", "decoder"), ("warp_network", "warp"), ("modnet", "modnet"),
                                ("stitch_network", "stitch")) if not chk.get(k)]
        steps = ([["scripts/build_renderer_engines.py", *ren]] if ren else []) + \
            ([["scripts/build_avtr1_engines.py"]] if not all(chk.get(k) for k in ("avtr1_encode", "avtr1_decode", "normalizer")) else []) + \
            ([["scripts/build_hubert_engine.py"]] if not chk.get("hubert_lbs") else [])
        out["build_steps"] = {}
        for st in steps:
            t1 = time.time()
            r = subprocess.run(py_ + st, capture_output=True, text=True, cwd="/opt/avtr1", env=env_)
            out["build_steps"][" ".join(st)[8:]] = round(time.time() - t1, 1)
            work.commit()
            if r.returncode != 0:
                out["error"] = (r.stdout + r.stderr)[-2500:]
                break
        out["build_s"] = round(time.time() - t, 1)
        if "error" not in out:
            (store / "engines_ok.txt").write_text(name)
            work.commit()
        return out

    @app.function(gpu=AV_LOAD_GPU, **_GPK)
    def fc_engines() -> dict:
        return _fc_engines_impl()

    def _kill_app_containers() -> list:
        """Stop every container of this (ephemeral) app and wait until the container list shows none left."""
        import json
        import subprocess
        import time

        try:
            aid = app.app_id
        except Exception:  # noqa: BLE001
            aid = None
        left = []
        for _ in range(12):
            try:
                cl = json.loads(subprocess.run(["modal", "container", "list", "--json"], capture_output=True,
                                               text=True, timeout=60).stdout or "[]")
            except Exception:  # noqa: BLE001
                cl = []
            left = [c.get("container_id") or c.get("Container ID") for c in cl
                    if aid and (c.get("app_id") or c.get("App ID")) == aid]
            if not left:
                break
            for c in left:
                subprocess.run(["modal", "container", "stop", c], input="y\n", capture_output=True, text=True,
                               timeout=60)
            time.sleep(10)
        print("CONTAINERS_LEFT " + json.dumps({"app_id": aid, "left": left}), flush=True)
        return left

    @app.local_entrypoint()
    def gpuprof(out: str = "out", cards: str = "H100,H200,B200", cap_usd: float = 2.8, start_wait_s: float = 240.0,
                shared: bool = False, card_cap: float = 0.0):
        """Build the engines (if missing) + the per-stage profile on each card, in order. Stops a card that does not
        start within start_wait_s, and everything once the list-price spend estimate would reach cap_usd."""
        import json
        import time

        od = Path(out)
        od.mkdir(parents=True, exist_ok=True)
        spent, res = 0.0, {}

        def others(mine):  # shared=True: the cards measured in parallel share one cap (their estimates, via livestate)
            if not shared:
                return 0.0
            tot = 0.0
            for c_ in GPU_RATE:
                if c_ in (mine, "L40S"):
                    continue
                try:
                    v_ = livestate.get(f"gpuprof_spend:{c_}")
                    if v_ is not None:
                        tot += float(v_["usd"])
                        continue
                    st_ = livestate.get(f"gpuprof:{c_}")  # a card run by an older driver: from its start, max 30 min
                    if st_:
                        r_ = GPU_RATE[c_] + GPU_CPU * 0.0000131 + GPU_MEM * 0.00000222
                        tot += min(time.time() - st_["started"], 1800) * r_
                except Exception:  # noqa: BLE001
                    pass
            return tot
        for g in [c.strip() for c in cards.split(",") if c.strip()]:
            rate = GPU_RATE[g] + GPU_CPU * 0.0000131 + GPU_MEM * 0.00000222
            if spent >= cap_usd:
                res[g] = {"skipped": f"spend estimate ${spent:.2f} reached the cap"}
                continue
            for k_ in (f"gpuprof:{g}", f"gpuprof_spend:{g}"):
                try:
                    livestate.pop(k_)
                except Exception:  # noqa: BLE001
                    pass
            t0 = time.time()
            h = _GP[g].spawn()
            started, r = None, None
            while True:
                try:
                    r = h.get(timeout=5)
                    break
                except Exception as e:  # noqa: BLE001
                    if "Timeout" not in type(e).__name__:
                        r = {"error": repr(e)[:500]}
                        break
                if started is None:
                    try:
                        v = livestate.get(f"gpuprof:{g}")
                        started = v["started"] if v else None
                    except Exception:  # noqa: BLE001
                        pass
                    if started is None and time.time() - t0 > start_wait_s:
                        h.cancel()
                        r = {"error": f"not available: no {g} container started within {start_wait_s:.0f} s"}
                        break
                mine = spent + (time.time() - t0) * rate  # from the spawn: container start is billed too
                if shared:
                    try:
                        livestate.put(f"gpuprof_spend:{g}", {"usd": mine, "t": time.time()})
                    except Exception:  # noqa: BLE001
                        pass
                if mine + others(g) >= cap_usd:
                    h.cancel()
                    r = {"error": f"cancelled: combined spend estimate reached ${cap_usd}"}
                    break
                if card_cap and mine - spent >= card_cap:
                    h.cancel()
                    r = {"error": f"cancelled: this card's estimate reached its cap ${card_cap}"}
                    break
            run_s = time.time() - t0
            r = {**(r or {}), "containers_left": _kill_app_containers()}
            usd = run_s * rate
            spent += usd
            if shared:
                try:
                    livestate.put(f"gpuprof_spend:{g}", {"usd": spent, "t": time.time(), "done": True})
                except Exception:  # noqa: BLE001
                    pass
            r = {**r, "queue_s": round((started or time.time()) - t0, 1), "run_s": round(run_s, 1),
                 "usd_list": round(usd, 3), "build_usd_list": round((r or {}).get("build_s", 0) * rate, 3),
                 "rate_per_h": round(rate * 3600, 2)}
            res[g] = r
            print(f"GPU_PROF {g} " + json.dumps(r), flush=True)
            (od / "gpuprof.json").write_text(json.dumps(res, indent=1))
        print("GPU_PROF_SPENT " + json.dumps({"usd_list": round(spent, 3)}), flush=True)


@app.local_entrypoint()
def spancmp(out: str = "out", secs: float = 15.0, script: str = ""):
    """The same sentences and audio through the live body path twice on one L40S container: today's quality (SPAN
    restore) and SPAN off (unsharp only). Ephemeral app: its container stops when this returns."""
    import json

    sc = json.loads(script) if script else None
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    t = TeacherAV()
    for tag, ns in (("span", False), ("nospan", True)):
        r = t.body_test.remote(secs, "", sc, ns)
        if r.get("mp4"):
            (od / f"cmp_{tag}.mp4").write_bytes(r.pop("mp4"))
        (od / f"cmp_{tag}.json").write_text(json.dumps(r, indent=1))
        print(f"SPANCMP {tag} " + json.dumps({k: v for k, v in r.items() if k != "script"}), flush=True)


@app.local_entrypoint()
def cardprof(out: str = "out"):
    """6 Dec: one lesson's 200 ms chunk, stage by stage, + batch sizes + quality-variant face crops (the test app
    avatar-live-load deployed with AV_LOAD_PROFILE=1; production untouched)."""
    import json

    r = modal.Cls.from_name("avatar-live-load", "TeacherLoad")().profile.remote()
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    for k, v in (r.pop("crops") or {}).items():
        (od / f"{k}.png").write_bytes(v)
    (od / "cardprof.json").write_text(json.dumps(r, indent=1))
    print("CARD_PROF " + json.dumps(r))


@app.local_entrypoint()
def tutor_proof(out: str = "out", modes: str = "head", secs: float = 30.0, fmts: str = "wav", aspects: str = "",
                site: str = "https://avatar.84-13-140-120.sslip.io"):
    """The live tutor proof (step 2) for head and / or body mode (ephemeral app; it only watches and calls the
    gateway like the LMS does)."""
    import json

    ms = [m for m in modes.split(",") if m in ("head", "body")]
    fl = (fmts.split(",") * len(ms))[:len(ms)]  # per mode, in order
    al = [float(a or 0) for a in (aspects.split(",") if aspects else [])] + [0.0] * len(ms)
    hs = {m: av_tutor.spawn(site, m == "body", secs, 1.2, fl[i], al[i]) for i, m in enumerate(ms)}
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    for m, h in hs.items():
        r = h.get()
        if r.get("mp4"):
            (od / f"tutor_{m}_{secs:g}s.mp4").write_bytes(r["mp4"])
            (od / f"tutor_{m}_apts.npy").write_bytes(r["apts"])
        (od / f"tutor_{m}.json").write_text(json.dumps(r["res"], indent=1, ensure_ascii=False))
        print("TUTOR_PROOF_JSON " + json.dumps({k: v for k, v in r["res"].items() if k != "sentences"}, ensure_ascii=False))


@app.local_entrypoint()
def record(out: str = "out", secs: float = 30.0, character_id: str = "", body: bool = True,
           site: str = "https://avatar.84-13-140-120.sslip.io", script: str = "", aspect: float = 0.0):
    """30 s recording of the real LiveKit stream with mixed gestures (ephemeral app; it only watches). script: JSON
    [[t, gesture, expr, secs], ...] (default BODY_SCRIPT)."""
    import json

    r = av_record.remote(site, secs, character_id, body, json.loads(script) if script else None, aspect)
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    tag = f"{'body' if body else 'head'}_{character_id or 'default'}"
    if r.get("mp4"):
        (od / f"stream_{tag}_{secs:g}s.mp4").write_bytes(r["mp4"])
    (od / f"stream_{tag}.json").write_text(json.dumps(r["res"], indent=1))
    print("RECORD_JSON " + json.dumps(r["res"]))


@app.local_entrypoint()
def watch(out: str = "out", character_id: str = "", site: str = "https://avatar.84-13-140-120.sslip.io",
          modes: str = "head"):
    """Live stream screenshot test (ephemeral app; it only watches what the deployed app streams).
    modes: head | body | head,body (a body session goes to the half-body test worker)."""
    import json

    ms = [m for m in modes.split(",") if m in ("head", "body")]
    hs = {m: av_watch.spawn(site, character_id, m == "body") for m in ms}
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    for m, h in hs.items():
        r = h.get()
        tag = f"{m}_{character_id or 'default'}"
        for k, b in r["shots"].items():
            (od / f"stream_{tag}_{k}.png").write_bytes(b)
        (od / f"stream_{tag}.json").write_text(json.dumps(r["res"], indent=1))
        print("AV_WATCH_JSON " + json.dumps({"mode": m, **r["res"]}))


@app.local_entrypoint()
def card3proof(out: str = "out", n: int = 3, secs: float = 180.0, rec_s: float = 20.0, stagger: float = 0.0,
               site: str = "https://avatar.84-13-140-120.sslip.io"):
    """6 Dec owner (PLAN_3_PER_CARD): n real lessons at once through the live gateway on the production half-body
    worker (avatar-live-body, multi-lesson card), each a real LiveKit viewer (4 CPUs) and the LMS's calls (the
    tutor's real TTS sentences) for `secs`; every lesson records its first rec_s seconds of speech. Then one more
    lesson for another teacher is NOT started (only the default teacher is published here)."""
    import json
    import time

    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    t = time.time()
    hs = []
    for i in range(n):  # stagger > 0: lessons join a card that is already teaching (the usual case in a school)
        if i and stagger:
            time.sleep(stagger)
        hs.append(av_load_room.spawn(site, secs, rec_s, 1.2, i, True))
    rs = []
    for i, h in enumerate(hs):
        try:
            r = h.get()
        except Exception as e:  # noqa: BLE001
            r = {"res": {"idx": i, "error": repr(e)[:300]}}
        if r.get("mp4"):
            (od / f"lesson{i + 1}.mp4").write_bytes(r["mp4"])
        rs.append(r["res"])
    ws = [x.get("worker") or {} for x in rs]
    lat = sorted(v for x in rs for v in x.get("latency_ms", []))
    summ = {"n": n, "wall_s": round(time.time() - t, 1),
            "lessons_ok": sum(1 for x in rs if x.get("worker") and not x.get("error") and not (x.get("worker") or {}).get("error")),
            "errors": [x.get("error") or (x.get("worker") or {}).get("error") for x in rs
                       if x.get("error") or (x.get("worker") or {}).get("error")],
            "starts": [x.get("start") for x in rs],
            "containers": sorted({w.get("container") for w in ws if w.get("container")}),
            "cards": [w.get("card") for w in ws], "slots": [w.get("slot") for w in ws],
            "fps_out": [w.get("fps_out") for w in ws], "span": [w.get("span") for w in ws],
            "renderer": [w.get("renderer") for w in ws],
            "underruns": [w.get("late", 0) for w in ws], "underruns_total": sum(w.get("late", 0) for w in ws),
            "late_at": [w.get("late_at", [])[:20] for w in ws],
            "late_max_ms": max([w.get("late_max_ms", 0) for w in ws] + [0]),
            "chunk_ms_p95": [w.get("chunk_ms_p95") for w in ws],
            "post_to_sound_p50": lat[len(lat) // 2] if lat else None,
            "post_to_sound_p95": lat[min(len(lat) - 1, int(len(lat) * 0.95))] if lat else None,
            "viewer_recv_fps": [x.get("recv_fps") for x in rs],
            "viewer_gaps_over_200ms": [x.get("video_gaps_over_200ms") for x in rs],
            "viewer_gap_max_ms": [x.get("video_gap_max_ms") for x in rs],
            "first_video_s": [x.get("first_video_s") for x in rs],
            "post_http_bad": sum(x.get("post_http_bad", 0) for x in rs),
            "t_start_utc": time.strftime("%H:%M:%S", time.gmtime(t)), "t_end_utc": time.strftime("%H:%M:%S", time.gmtime())}
    (od / "card3proof.json").write_text(json.dumps({"summary": summ, "rooms": rs}, indent=1, default=str))
    print("CARD3_SUMMARY " + json.dumps(summ, default=str), flush=True)


# ---------------------------------------------------------------------------------------------------------------
# 6 Dec owner: the FULL live-lesson stack on ONE card (test app enara-fullstack-card only; nothing else is touched).
# One container holds the brain (Gemma 4 31B, vLLM), the voice (VoxCPM2 + LoRA e1_s1400), the listener (Omnilingual 1B)
# and the avatar (half body, idle cache). Each simulated student: a real recorded speech clip (Egyptian / fusha /
# English) streams into the listener as the mic -> a saved real ENARA tutor prompt (21 Nov) goes to the brain -> the
# brain's reply is voiced on the card -> the avatar speaks it. The teacher speaks about 45% of the time.
FC_SETS = (("egy", "ar"), ("fusha", "msa"), ("en", "en"))


def _fc_sentences(text: str) -> list:
    import re
    t = re.sub(r"\[\[.*?\]\]", " ", text or "")
    t = re.sub(r"[*_#`>]+", " ", t)
    out = [x.strip() for x in re.split(r"(?<=[.!?؟])\s+|\n+", t) if len(x.strip()) > 1]
    return out[:6] or ["Good. Let's keep going."]


if AV_LOAD_LLM:
    @app.function(image=img.add_local_file(str(HERE / "cardtest/fullcard_replies.json"), "/root/fc_replies.json")
                  if AV_LOAD_LLM_REPLAY else img, cpu=1, memory=2048, timeout=1800,
                  volumes={"/sttw": modal.Volume.from_name("stt-race-work").read_only()})
    async def fs_room(secs: float = 120.0, idx: int = 0, speak_ratio: float = 0.45) -> dict:
        import asyncio
        import json
        import re
        import time
        import uuid
        import wave

        man = json.loads(Path("/sttw/sets/manifest.json").read_text())
        reps = json.loads(Path("/root/fc_replies.json").read_text()) if AV_LOAD_LLM_REPLAY else []
        by = {}
        for m_ in man:
            by.setdefault(m_.get("set"), []).append(m_["id"])
        clips = []
        for j in range(12):  # Egyptian, fusha, English in turn
            for s_, lg in FC_SETS:
                ids = sorted(by.get(s_) or [])
                if ids:
                    clips.append((s_ + "/" + ids[(j * 5 + idx * 3) % len(ids)], lg))

        def dur(cl):
            try:
                with wave.open("/sttw/sets/" + cl + ".wav") as w:
                    return w.getnframes() / float(w.getframerate())
            except Exception:  # noqa: BLE001
                return 4.0
        room = "av-" + uuid.uuid4().hex[:12]
        L = TeacherLoad()
        h = await L.session.spawn.aio("NOLK", room, "", 0.0)
        t_req = time.time()
        while time.time() - t_req < 300 and not await livestate.get.aio("up:" + room):
            await asyncio.sleep(0.5)
        res = {"room": room, "idx": idx, "first_up_s": round(time.time() - t_req, 1), "turns": []}
        await asyncio.sleep(0.5 + 0.4 * (idx % 10))  # students do not all speak on the same beat
        tr, seq, k = time.time(), 0, idx * 2
        teach_s = stud_s = 0.0
        while time.time() - tr < secs:
            tu = {"k": k}
            # 1) the student speaks: a real recorded clip streams into the listener in real time
            cl, lg = clips[k % len(clips)]
            n0 = await livestate.get.aio("stt:" + room) or 0
            ts = time.time()
            await cmdq.put.aio({"kind": "stt", "clip": cl, "lang": lg, "t": ts}, partition=room)
            while time.time() - ts < 90 and (await livestate.get.aio("stt:" + room) or 0) <= n0:
                await asyncio.sleep(0.2)
            th = time.time()
            tu.update(clip=cl, clip_s=round(dur(cl), 2), listen_wall_s=round(th - ts, 2))
            # 2) the brain answers (a saved real ENARA prompt, ~3.5k tokens in, up to 100 out)
            if AV_LOAD_LLM_REPLAY:  # split design: the reply as if from the brain card (fixed first-token delay + its generation time)
                p_ = reps[(idx * 7 + k) % len(reps)]
                await asyncio.sleep((AV_LOAD_LLM_DELAY_MS + p_["gen_ms"]) / 1000)
                r = {"id": p_["id"], "ttft_ms": AV_LOAD_LLM_DELAY_MS, "total_ms": AV_LOAD_LLM_DELAY_MS + p_["gen_ms"], "text": p_["text"]}
            else:
                try:
                    r = await L.llm.remote.aio(idx * 7 + k, 100)
                except Exception as e:  # noqa: BLE001
                    r = {"error": repr(e)[:200], "text": ""}
            tb = time.time()
            tu["llm"] = {x: r.get(x) for x in ("id", "ttft_ms", "total_ms", "in_tok", "out_tok", "error")}
            tu["llm"]["call_ms"] = round((tb - th) * 1000)
            # 3) the voice speaks the reply, sentence by sentence; the avatar says it
            ss = _fc_sentences(r.get("text", ""))
            for n_, x in enumerate(ss):
                ar = bool(re.search(r"[؀-ۿ]", x))
                await cmdq.put.aio({"kind": "tts", "text": x, "lang": "ar" if ar else "en", "mood": "calm",
                                    "gender": "m", "seq": seq, "t": time.time(),
                                    "gesture": "praise" if n_ == 0 and re.search(r"(?i)yes|great|good|well done", x)
                                    else "explain", **({"final": True} if n_ == len(ss) - 1 else {})},
                                    partition=room)
                seq += 1
            seen, t_on, tw = False, None, time.time()
            while time.time() - tw < 120:  # until the reply has played (queue depth up, then back to 0)
                d_ = await livestate.get.aio(room)
                if d_ and not seen:
                    seen, t_on = True, time.time()
                if (seen and not d_) or (not seen and time.time() - tw > 40):
                    break
                await asyncio.sleep(0.2)
            te = time.time()
            said = (te - t_on) if t_on else 0.0
            teach_s += said
            stud_s += te - ts - said
            tu.update(sentences=len(ss), reply_chars=sum(len(x) for x in ss), heard_to_on_air_ms=round(((t_on or te) - th) * 1000),
                      speak_s=round(said, 2))
            res["turns"].append(tu)
            k += 1
            want = teach_s * (1 - speak_ratio) / speak_ratio - stud_s - dur(clips[k % len(clips)]) - 2.0
            if want > 0:  # the student thinks before the next turn: the teacher speaks about 45% of the time
                pad = min(want, max(0.0, secs - (time.time() - tr)))
                await asyncio.sleep(pad)
                stud_s += pad
        res["teacher_share"] = round(teach_s / max(1e-3, teach_s + stud_s), 3)
        await cmdq.put.aio({"kind": "x", "stop": True, "t": time.time()}, partition=room)
        try:
            res["worker"] = await asyncio.wait_for(h.get.aio(), 120)
        except Exception as e:  # noqa: BLE001
            res["error"] = "worker: " + repr(e)[:200]
        try:
            await livestate.pop.aio("res:" + room)
            await livestate.pop.aio("up:" + room)
        except Exception:  # noqa: BLE001
            pass
        res["secs"] = round(time.time() - tr, 1)
        return json.loads(json.dumps(res, default=lambda o: o.item() if hasattr(o, "item") else str(o)))  # plain JSON


def _fc_q(v):
    v = sorted(x for x in v if x is not None)
    return {"p50": v[len(v) // 2], "p95": v[min(len(v) - 1, int(len(v) * 0.95))], "max": v[-1], "n": len(v)} if v else None


def _fc_summary(n: int, rs: list, sv: list) -> dict:
    ws = [x.get("worker") or {} for x in rs]
    tt = [t_ for w in ws for t_ in (w.get("tts") or [])]
    ss = [t_ for w in ws for t_ in (w.get("stt") or [])]
    ll = [t_["llm"] for x in rs for t_ in x.get("turns", [])]

    def pick(key):
        v = [x[key] for x in sv if x.get(key) is not None]
        return {"mean": round(sum(v) / len(v), 1), "max": round(max(v), 1)} if v else None
    errs = ([x.get("error") for x in rs if x.get("error")] + [w.get("error") for w in ws if w.get("error")]
            + [t_.get("error") for t_ in ll if t_.get("error")])
    s = {"n": n, "students_ok": sum(1 for x in rs if x.get("worker") and not x.get("error")),
         "turns": len(ll), "errors": len(errs), "error_list": errs[:5],
         "tts_err": sum(w.get("tts_err", 0) for w in ws), "stt_err": sum(1 for t_ in ss if t_.get("error")),
         "avatar_fps_min": min([w.get("src_fps", 0) for w in ws] + [99]) if ws else 0,
         "avatar_underruns_max": max([w.get("late", 0) for w in ws] + [0]),
         "avatar_underruns_total": sum(w.get("late", 0) for w in ws),
         "avatar_gaps_over_200ms": sum(w.get("src_gaps_over_200ms", 0) for w in ws),
         "avatar_chunk_ms_p95_worst": max([w.get("chunk_ms_p95") or 0 for w in ws] + [0]),
         "voice_first_audio_ms": _fc_q([t_.get("ttfa_ms") for t_ in tt]), "voice_rtf": _fc_q([t_.get("rtf") for t_ in tt]),
         "voice_sentences": len(tt),
         "listen_final_after_end_ms": _fc_q([t_.get("final_after_end_ms") for t_ in ss]),
         "listen_lost_ends": sum(1 for t_ in ss if t_.get("forced_end") or not t_.get("finals")),
         "listen_turns": len(ss),
         "brain_ttft_ms": _fc_q([t_.get("ttft_ms") for t_ in ll]), "brain_total_ms": _fc_q([t_.get("total_ms") for t_ in ll]),
         "brain_in_tok": _fc_q([t_.get("in_tok") for t_ in ll]), "brain_out_tok": _fc_q([t_.get("out_tok") for t_ in ll]),
         "heard_to_teacher_sound_ms": _fc_q([t_.get("heard_to_on_air_ms") for x in rs for t_ in x.get("turns", [])]),
         "teacher_share": _fc_q([x.get("teacher_share") for x in rs]),
         "gpu_util": pick("gpu_util"), "gpu_mem_mb": pick("gpu_mem_mb"), "cpu_cores": pick("cores")}
    q = lambda d, k_="p95": (d or {}).get(k_)  # noqa: E731
    why = []
    if s["students_ok"] < n or s["errors"] or s["tts_err"] or s["stt_err"]:
        why.append("errors")
    if s["avatar_fps_min"] < 19.5 or s["avatar_underruns_max"] > 3 or s["avatar_gaps_over_200ms"]:
        why.append("avatar")
    if not s["voice_sentences"] or (q(s["voice_first_audio_ms"]) or 9e9) >= 1000 or (q(s["voice_rtf"]) or 9) >= 1:
        why.append("voice")
    if not s["listen_turns"] or (q(s["listen_final_after_end_ms"]) or 9e9) >= 1500 or s["listen_lost_ends"]:
        why.append("listening")
    if not s["turns"] or (q(s["brain_ttft_ms"]) or 9e9) >= 1000:
        why.append("brain")
    s["pass"], s["fail_on"] = not why, why
    return s


def _fc_parts(pm: list) -> dict:
    tot = {}
    for r in pm:
        for k_, v in r.items():
            if k_ not in ("t", "err"):
                tot[k_] = tot.get(k_, 0.0) + v
    return {k_: round(v / max(1, len(pm)), 1) for k_, v in sorted(tot.items(), key=lambda x: -x[1])}


if AV_LOAD_LLM:
    @app.local_entrypoint()
    def fullcard(out: str = "out", cases: str = "1", secs: float = 120.0, budget_usd: float = 2.0,
                 rate_usd_h: float = 5.37, spent_usd: float = 0.0, keep_going: bool = False):
        """the full-stack card test: for each case n, n students at once on the ONE card; stops at the first level that
        fails (unless keep_going), and before a level whose cost would pass the budget (card $/h x container time)."""
        import json
        import time

        od = Path(out)
        od.mkdir(parents=True, exist_ok=True)
        tb = time.time()
        cost = lambda: spent_usd + (time.time() - tb) / 3600 * rate_usd_h  # noqa: E731
        try:
            boot = TeacherLoad().stats.spawn().get(timeout=1500)
        except Exception as e:  # noqa: BLE001
            print("FC_BOOT_FAILED " + repr(e)[:300] + " cost_usd %.2f" % cost(), flush=True)
            raise SystemExit(1)
        b = dict(boot["boot"])
        print("FC_BOOT " + json.dumps({**{k_: v for k_, v in b.items() if not k_.endswith("_log")},
                                       "wall_s": round(time.time() - tb, 1), "cost_usd": round(cost(), 2)}), flush=True)
        allc = {"boot": b, "cases": []}
        if not (b.get("llm_ready") and b.get("tts_ready") and b.get("stt_ready") and b.get("slots")):
            print("FC_STOP a part did not start", {k_: b.get(k_) for k_ in ("llm_log", "tts_log", "stt_log")}, flush=True)
            (od / "fullcard.json").write_text(json.dumps(allc, indent=1))
            raise SystemExit(1)
        for n in [int(x) for x in cases.split(",") if x.strip()]:
            if cost() + (secs + 75) / 3600 * rate_usd_h > budget_usd:
                print("FC_BUDGET_STOP before %d students: spent %.2f of %.2f" % (n, cost(), budget_usd), flush=True)
                break
            tc = time.time()
            hs = [fs_room.spawn(secs, i) for i in range(n)]
            rs = []
            for i, h in enumerate(hs):
                try:
                    rs.append(h.get())
                except Exception as e:  # noqa: BLE001
                    rs.append({"idx": i, "error": repr(e)[:300]})
            sm = TeacherLoad().stats.remote(tc + 5, time.time())
            summ = _fc_summary(n, rs, sm["samples"])
            summ["gpu_sm_pct_by_part"] = _fc_parts(sm.get("pmon") or [])
            summ["pmon_err"] = next((x["err"] for x in sm.get("pmon") or [] if x.get("err")), None)
            summ.update(wall_s=round(time.time() - tc, 1), cost_usd=round(cost(), 2))
            (od / f"fc{n}.json").write_text(json.dumps({"n": n, "rooms": rs, "samples": sm["samples"], "summary": summ},
                                                      indent=1, ensure_ascii=False))
            allc["cases"].append(summ)
            print("FC_CASE " + json.dumps(summ), flush=True)
            if not summ["pass"] and not keep_going:
                print(f"FC_STOP {n} students fail on {summ['fail_on']}: no bigger level", flush=True)
                break
        (od / "fullcard.json").write_text(json.dumps(allc, indent=1))
        print("FC_END cost_usd %.2f" % cost(), flush=True)
