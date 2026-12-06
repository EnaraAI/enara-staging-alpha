"""enara-voice: ENARA's own voice on Modal (PLAN_VOICE_LIVE): VoxCPM2 text-to-speech for the live tutor, streamed.

One Modal app ("enara-voice") that will hold both halves of the tutor's voice:
  - Voice (this file, now): text -> speech, VoxCPM2 (openbmb, Apache-2.0), base weights or a LoRA from the fine-tune.
  - Listen (later, same app, its own class and its own web label "enara-voice-stt"): mic audio over a websocket -> partial
    transcripts and end of speech. Not built yet; the LMS config already keeps a separate STT address for it
    (backend/src/services/ourVoice.ts), and the same Bearer token covers both.

Web endpoint (label "<app>-tts", https://enaraai--enara-voice-tts.us-east.modal.run):
  GET  /health                   -> {"ok": true}                                   (no auth)
  POST /warm                     -> wakes a GPU container, returns once the model is loaded       (Bearer)
  GET  /info                     -> model variant, GPU, load time, voices, moods                  (Bearer)
  POST /tts/stream {text, voice, lang, mood, format, max_seconds}                                 (Bearer)
       voice  "m" | "f";  lang "ar" | "en" (picks the reference clip);  mood one of MOODS ("" = neutral)
       format "pcm_16000" (16 kHz 16-bit mono PCM, what the LMS's browser voice plays) | "mp3_22050_32" (the avatar room)
       max_seconds 1..60: the length guard; generation stops there (a known VoxCPM failure is to babble on).
       The body streams as it is generated. Headers: X-Voice-Model (base | lora:<path>).
Python callers inside Modal (e.g. the STT test page) use the class directly, no HTTP:
  modal.Cls.from_name("enara-voice", "Voice")().speak.remote_gen(text, gender="m", mood="calm", lang="ar",
                                                                fmt="pcm_16000", max_seconds=30)  -> bytes chunks
Text rules (the fine-tune's, F 6 Dec 2026): fusha fully diacritised, numbers and symbols written as words (the LMS does
both before calling: services/tashkeel.ts, services/fushaNumbers.ts); Egyptian and English as written. The mood prefix
goes right before the text with no space (PREFIX, the same table as the training in avatar-hybrid/modal_voxft.py).
Auth: "Authorization: Bearer <ENARA_VOICE_TOKEN>" (Modal secret "enara-voice-auth"), compared in constant time.
Cost: GPU only while a request or a warm container is alive; scales to zero SCALEDOWN_S after the last request.
Model choice: config.json "lora" ("" = base weights; else a checkpoint name on the "enara-voice" volume, /voice/lora/<name>)
and "lora_strength" (1.0 = as trained; 0.5 = half). Swapping in the fine-tune = change those two values, push.
"""
import hmac
import json
import os
import threading
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
try:
    CFG = json.loads((HERE / "config.json").read_text())
except Exception:  # noqa: BLE001  (inside the container the file is not there: the image env carries the values)
    CFG = {}
APP = os.environ.get("ENARA_VOICE_APP", "enara-voice")
GPU = os.environ.get("VOICE_GPU", CFG.get("gpu", "L40S"))
LORA = os.environ.get("VOICE_LORA", CFG.get("lora", ""))  # "" | a name under /voice/lora | an absolute checkpoint dir
LORA_STRENGTH = float(os.environ.get("VOICE_LORA_STRENGTH", str(CFG.get("lora_strength", 1.0))))
SCALEDOWN_S = int(os.environ.get("VOICE_SCALEDOWN_S", str(CFG.get("scaledown_s", 300))))
MAX_CONTAINERS = int(os.environ.get("VOICE_MAX_CONTAINERS", str(CFG.get("max_containers", 3))))
# Modal GPU memory snapshot (alpha): the loaded, compiled and warmed model is saved once per GPU type and later cold starts
# restore it instead of loading (about 2 minutes on L40S). Off unless config "snapshot" (or VOICE_SNAPSHOT=1) asks for it.
SNAPSHOT = os.environ.get("VOICE_SNAPSHOT", "1" if CFG.get("snapshot") else "0") == "1"
VOX_SHA = "300e4260b509066151d623dc9c0aa922cf82232b"  # OpenBMB/VoxCPM code, the commit the fine-tune trains and evals with
VOX_REV = "7936080b41163874f38610f46f438e2c0757f9fd"  # openbmb/VoxCPM2 weights
MODELS = "/models"
LORA_DIR = "/voice/lora"  # the "enara-voice" volume: published fine-tune checkpoints (avatar-hybrid/modal_voxft.py publish)
REFS = "/work/voice/refs"  # NileTTS SPEAKER_01 / SPEAKER_02 (Arabic), the English pair; calm clips, kept out of training

PREFIX = {"neutral": "", "calm": "(calm, slow and clear teaching tone)", "gentle": "(gentle, soft and kind tone)",
          "happy": "(happy, warm and praising tone)", "curious": "(curious, interested questioning tone)",
          "excited": "(excited, energetic and enthusiastic tone)", "sad": "(sad, low and quiet tone)",
          "worried": "(worried, nervous and hesitant tone)"}
FORMATS = {"pcm_16000": 16000, "mp3_22050_32": 22050}


def _prefetch():
    from huggingface_hub import snapshot_download
    snapshot_download("openbmb/VoxCPM2", revision=VOX_REV, local_dir=f"{MODELS}/VoxCPM2")


image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "git", "libsndfile1")
    .run_commands(
        f"git clone -q https://github.com/OpenBMB/VoxCPM /opt/VoxCPM && cd /opt/VoxCPM && git checkout -q {VOX_SHA}",
        "pip install -q /opt/VoxCPM",
    )
    .pip_install("fastapi[standard]==0.115.12", "soxr==0.5.0.post1", "lameenc==1.8.1", "hf_transfer==0.1.8",
                 "huggingface_hub[hf_transfer]")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1", "VOICE_LORA": LORA,
          "VOICE_LORA_STRENGTH": str(LORA_STRENGTH), "VOICE_GPU": GPU, "ENARA_VOICE_APP": APP,
          # torch.compile with one thread: Modal's advice when compiling before a memory snapshot
          **({"VOICE_SNAPSHOT": "1", "TORCHINDUCTOR_COMPILE_THREADS": "1"} if SNAPSHOT else {})})
    .run_function(_prefetch)
)
app = modal.App(APP, image=image)
work = modal.Volume.from_name("avatar-hybrid-work")
voicevol = modal.Volume.from_name("enara-voice", create_if_missing=True)
auth = modal.Secret.from_name("enara-voice-auth")


def _lora_path() -> str:
    """config "lora" -> the checkpoint dir to load; with "lora_strength" < 1 a /tmp copy whose LoRA B matrices are scaled
    (the update is B @ A, so this scales the fine-tune's whole effect; 0.5 = half strength)."""
    if not LORA:
        return ""
    src = LORA if LORA.startswith("/") else f"{LORA_DIR}/{LORA}"
    if LORA_STRENGTH == 1.0:
        return src
    import shutil

    from safetensors.torch import load_file, save_file
    dst = "/tmp/lora_scaled"
    shutil.copytree(src, dst, dirs_exist_ok=True)
    sd = load_file(f"{src}/lora_weights.safetensors")
    nb = [k for k in sd if "lora_b" in k.lower()]
    if not nb:
        raise RuntimeError("no LoRA B tensors in " + src)
    for k in nb:
        sd[k] = (sd[k].float() * LORA_STRENGTH).to(sd[k].dtype).contiguous()
    save_file(sd, f"{dst}/lora_weights.safetensors")
    return dst


class _Encoder:
    """float32 chunks at the model's rate -> the asked format, chunk by chunk (no whole-sentence buffering)."""

    def __init__(self, fmt: str, sr_in: int):
        import soxr
        self.fmt, self.rate = fmt, FORMATS[fmt]
        self.rs = soxr.ResampleStream(sr_in, self.rate, 1, dtype="float32", quality="HQ")
        self.samples = 0
        self.mp3 = None
        if fmt.startswith("mp3"):
            import lameenc
            self.mp3 = lameenc.Encoder()
            self.mp3.set_bit_rate(32)
            self.mp3.set_in_sample_rate(self.rate)
            self.mp3.set_channels(1)
            self.mp3.set_quality(2)

    def _pcm16(self, y):
        import numpy as np
        return (np.clip(y, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()

    def push(self, chunk, last=False) -> bytes:
        import numpy as np
        y = self.rs.resample_chunk(np.asarray(chunk, dtype=np.float32).reshape(-1), last=last)
        self.samples += len(y)
        pcm = self._pcm16(y) if len(y) else b""
        if self.mp3 is None:
            return pcm
        out = bytes(self.mp3.encode(pcm)) if pcm else b""
        return out + (bytes(self.mp3.flush()) if last else b"")


@app.cls(gpu=GPU, cpu=4, memory=32768, timeout=900, scaledown_window=SCALEDOWN_S, max_containers=MAX_CONTAINERS,
         volumes={"/work": work, "/voice": voicevol}, secrets=[auth],
         **({"enable_memory_snapshot": True, "experimental_options": {"enable_gpu_snapshot": True}} if SNAPSHOT else {}))
@modal.concurrent(max_inputs=4, target_inputs=2)
class Voice:
    @modal.enter(snap=SNAPSHOT)
    def load(self):
        from voxcpm import VoxCPM

        t = time.time()
        lp = _lora_path()
        kw = {"lora_weights_path": lp} if lp else {}
        try:
            self.m = VoxCPM.from_pretrained(f"{MODELS}/VoxCPM2", load_denoiser=False, optimize=True, **kw)
            self.optimized = True
        except Exception as e:  # noqa: BLE001
            print("optimize off:", repr(e)[:200], flush=True)
            self.m = VoxCPM.from_pretrained(f"{MODELS}/VoxCPM2", load_denoiser=False, optimize=False, **kw)
            self.optimized = False
        self.sr = self.m.tts_model.sample_rate
        self.lock = threading.Lock()  # one generation at a time per model; others wait (RTF ~0.4: ~2 voices per card)
        self.refs = {}
        for lang in ("ar", "en"):
            for g in ("m", "f"):
                p = f"{REFS}/{lang}_{g}_calm.wav"
                if Path(p).exists():
                    self.refs[(lang, g)] = p
        # warm-up (kernels, compile): not served
        for _ in self.m.generate_streaming(text="مرحبا.", reference_wav_path=self.refs.get(("ar", "m")), cfg_value=2.0,
                                           inference_timesteps=10):
            pass
        self.variant = (f"lora:{LORA}" + (f"@{LORA_STRENGTH:g}" if LORA_STRENGTH != 1.0 else "")) if LORA else "base"
        self.load_s = round(time.time() - t, 1)
        print(f"enara-voice ready in {self.load_s}s on {GPU} ({self.variant}, sr {self.sr}, refs {sorted(self.refs)})",
              flush=True)
        self.restored = False

    @modal.enter(snap=False)
    def after_restore(self):
        """Runs on every container start after load (snapshot off) or after a restore (snapshot on): one short generation
        proves the restored model speaks, and its time is reported by /warm as restore_check_s."""
        t = time.time()
        self.restored = SNAPSHOT
        for _ in self.m.generate_streaming(text="مرحبا.", reference_wav_path=self.refs.get(("ar", "m")), cfg_value=2.0,
                                           inference_timesteps=10):
            pass
        self.restore_check_s = round(time.time() - t, 2)
        print(f"enara-voice start check {self.restore_check_s}s (snapshot {SNAPSHOT})", flush=True)

    def _gen(self, text: str, gender: str, mood: str, lang: str, fmt: str, max_seconds: float, stats: dict | None = None):
        """Yields encoded audio bytes as they are generated; stops at max_seconds of audio (the length guard)."""
        enc = _Encoder(fmt, self.sr)
        ref = self.refs.get((lang if lang in ("ar", "en") else "ar", "f" if gender == "f" else "m"))
        prompt = PREFIX.get(mood or "neutral", "") + text
        limit = int(max_seconds * self.sr)
        made, t0, first = 0, time.perf_counter(), None
        cut = False
        with self.lock:
            gen = self.m.generate_streaming(text=prompt, reference_wav_path=ref, cfg_value=2.0, inference_timesteps=10)
            try:
                for c in gen:
                    import numpy as np
                    c = np.asarray(c, dtype=np.float32).reshape(-1)
                    if made + len(c) > limit:
                        c, cut = c[: max(0, limit - made)], True
                    made += len(c)
                    b = enc.push(c)
                    if b:
                        first = first or time.perf_counter() - t0
                        yield b
                    if cut:
                        break
            finally:
                gen.close()
        tail = enc.push([], last=True)
        if tail:
            yield tail
        if stats is not None:
            stats.update(first_ms=round((first or 0) * 1000, 1), gen_ms=round((time.perf_counter() - t0) * 1000, 1),
                         audio_s=round(made / self.sr, 3), cut=cut)
        print(json.dumps({"tts": {"chars": len(text), "mood": mood, "lang": lang, "fmt": fmt,
                                  "first_ms": round((first or 0) * 1000, 1), "audio_s": round(made / self.sr, 2),
                                  "gen_s": round(time.perf_counter() - t0, 2), "cut": cut}}), flush=True)

    @modal.method(is_generator=True)
    def speak(self, text: str, gender: str = "m", mood: str = "", lang: str = "ar", fmt: str = "pcm_16000",
              max_seconds: float = 30.0):
        if fmt not in FORMATS:
            raise ValueError(f"fmt must be one of {sorted(FORMATS)}")
        yield from self._gen(text[:600], gender, mood, lang, fmt, max(1.0, min(60.0, max_seconds)))

    @modal.asgi_app(label=f"{APP}-tts")
    def web(self):
        from fastapi import FastAPI, Header, HTTPException
        from fastapi.responses import JSONResponse, StreamingResponse
        from pydantic import BaseModel, Field

        token = os.environ.get("ENARA_VOICE_TOKEN", "")
        api = FastAPI(title="enara-voice", docs_url=None, redoc_url=None, openapi_url=None)

        def check(authorization):
            given = (authorization or "").encode()
            if len(token) < 32 or not hmac.compare_digest(given, f"Bearer {token}".encode()):
                raise HTTPException(status_code=401, detail="unauthorized")

        class Req(BaseModel):
            text: str = Field(min_length=1, max_length=600)
            voice: str = Field("m", pattern="^(m|f)$")
            lang: str = Field("ar", pattern="^(ar|en)$")
            mood: str = ""
            format: str = "pcm_16000"
            max_seconds: float = Field(30.0, ge=1.0, le=60.0)

        @api.get("/health")
        def health():
            return {"ok": True}

        @api.post("/warm")
        def warm(authorization: str | None = Header(None)):
            check(authorization)
            return {"ok": True, "load_s": self.load_s, "gpu": GPU, "model": self.variant, "snapshot": SNAPSHOT,
                    "restore_check_s": self.restore_check_s}

        @api.get("/info")
        def info(authorization: str | None = Header(None)):
            check(authorization)
            return {"model": self.variant, "gpu": GPU, "load_s": self.load_s, "optimized": self.optimized, "sr": self.sr,
                    "voices": sorted(f"{l}_{g}" for l, g in self.refs), "moods": sorted(PREFIX), "formats": sorted(FORMATS)}

        @api.post("/tts/stream")
        def tts(req: Req, authorization: str | None = Header(None)):
            check(authorization)
            if req.format not in FORMATS:
                raise HTTPException(status_code=400, detail=f"format must be one of {sorted(FORMATS)}")
            if req.mood and req.mood not in PREFIX:
                raise HTTPException(status_code=400, detail=f"mood must be one of {sorted(PREFIX)}")
            mime = "audio/mpeg" if req.format.startswith("mp3") else "audio/L16; rate=16000; channels=1"
            return StreamingResponse(self._gen(req.text, req.voice, req.mood, req.lang, req.format, req.max_seconds),
                                     media_type=mime, headers={"X-Voice-Model": self.variant, "Cache-Control": "no-store"})

        @api.exception_handler(Exception)
        def boom(_req, exc):  # never echo internals or the token
            print("enara-voice error:", type(exc).__name__, str(exc)[:300], flush=True)
            return JSONResponse(status_code=500, content={"detail": "tts failed"})

        return api
