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
Engine (config "engine", PLAN_COST_50EGP voice track):
  "batch"  (default) nano-vllm-voxcpm: sentences from different lessons share one forward pass (paged KV cache, CUDA graphs),
           so one card speaks for many lessons at once. The LoRA is folded into the weights once, when the image is built
           (W + strength * alpha/r * B @ A: the same math the single path runs in every layer at every step). Settings in
           config "batch": max_seqs (sentences in one pass), mem_util (share of the card for weights + KV cache),
           max_inputs / target_inputs (requests per container before Modal adds one), cpu, memory_mb.
  "single" the old path: VoxCPM at VOX_SHA, one sentence at a time per container (a lock), the LoRA applied per layer.
  The GPU memory snapshot ("snapshot") works with both: the batch engine runs in this process, driven by one thread that
  starts after the restore.
Switching = change "engine", run the enara-voice workflow (the LMS and its ElevenLabs fallback are the same for both).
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
ENGINE = os.environ.get("VOICE_ENGINE", CFG.get("engine", "batch"))  # "batch" | "single"
if ENGINE not in ("batch", "single"):
    raise ValueError(f"config engine must be batch or single, not {ENGINE!r}")
BATCH = {"max_seqs": 16, "mem_util": 0.7, "max_inputs": 16, "target_inputs": 10, "cpu": 4, "memory_mb": 16384,
         **(CFG.get("batch") or {})}
# Modal GPU memory snapshot (alpha): the loaded, compiled and warmed model is saved once per GPU type and later cold starts
# restore it instead of loading (about 2 minutes on L40S). Off unless config "snapshot" (or VOICE_SNAPSHOT=1) asks for it.
# Both engines: the batch engine runs inside this process (no worker process), so the snapshot holds it too.
SNAPSHOT = os.environ.get("VOICE_SNAPSHOT", "1" if CFG.get("snapshot") else "0") == "1"
NANO_SHA = "b839543f66a2d3f46550d551da266d9efbe612ac"  # a710128/nanovllm-voxcpm main, 12 Nov 2026 (v2.0.5 + 2 fixes)
FA_WHL = ("https://github.com/Dao-AILab/flash-attention/releases/download/v2.8.3/"
          "flash_attn-2.8.3+cu12torch2.8cxx11abiTRUE-cp311-cp311-linux_x86_64.whl")
MERGED = "/models/merged"  # batch engine: VoxCPM2 + the LoRA folded in, made at image build (_merge_lora)
REF_ALIGN = 2560  # VoxCPM2 patch_size x VAE chunk (samples at 16 kHz): reference clips are right-padded to it, as VoxCPM does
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


def _lora_src() -> str:
    return LORA if LORA.startswith("/") else f"{LORA_DIR}/{LORA}"


def _merge_lora():
    """Image build (batch engine): VoxCPM2 + the LoRA folded in at LORA_STRENGTH, written to MERGED (base weights if no LoRA).
    W' = W + strength * alpha/r * B @ A for every LoRA target: what the single path computes per layer at every step."""
    import torch
    from safetensors.torch import load_file, save_file
    src, dst = Path(f"{MODELS}/VoxCPM2"), Path(MERGED)
    dst.mkdir(parents=True, exist_ok=True)
    for f in src.iterdir():
        if f.name != "model.safetensors" and not (dst / f.name).exists():
            (dst / f.name).symlink_to(f)
    if not LORA:
        (dst / "model.safetensors").symlink_to(src / "model.safetensors")
        print("merge: base weights (no LoRA)", flush=True)
        return
    lp = Path(_lora_src())
    raw = json.loads((lp / "lora_config.json").read_text())
    cfg = raw.get("lora_config", raw)
    r, alpha = int(cfg["r"]), float(cfg["alpha"])
    sd = load_file(str(src / "model.safetensors"))
    lw = load_file(str(lp / "lora_weights.safetensors"))
    n = 0
    for k in [k for k in lw if k.endswith(".lora_A")]:
        base = k[: -len(".lora_A")]
        for p in ("base_model.model.", "model.", "module."):
            base = base[len(p):] if base.startswith(p) else base
        wk = base + ".weight"
        if wk not in sd:
            raise KeyError(f"LoRA target not in the VoxCPM2 weights: {wk}")
        a, b, w = lw[k].double(), lw[k[: -len(".lora_A")] + ".lora_B"].double(), sd[wk]
        sd[wk] = (w.double() + (LORA_STRENGTH * alpha / r) * (b @ a)).to(w.dtype).contiguous()
        n += 1
    if n == 0:
        raise RuntimeError(f"no LoRA tensors in {lp}")
    save_file(sd, str(dst / "model.safetensors"), metadata={"format": "pt"})
    print(f"merge: {LORA} at {LORA_STRENGTH:g} (r {r}, alpha {alpha:g}) folded into {n} layers", flush=True)


if ENGINE == "batch":
    image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "git", "libsndfile1", "build-essential")  # Triton compiles its kernels at run time
        .pip_install("torch==2.8.0", "torchaudio==2.8.0", "torchcodec==0.7.0", "numpy==2.1.3", "soundfile==0.13.1",
                     "safetensors==0.6.2", "transformers==4.57.1", "librosa==0.11.0", "fastapi[standard]==0.115.12",
                     "soxr==0.5.0.post1", "lameenc==1.8.1", "hf_transfer==0.1.8", "huggingface_hub[hf_transfer]==0.36.0")
        .pip_install(FA_WHL)
        .pip_install(f"nano-vllm-voxcpm @ git+https://github.com/a710128/nanovllm-voxcpm@{NANO_SHA}")
        .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1", "VOICE_LORA": LORA, "VOICE_ENGINE": ENGINE,
              "VOICE_LORA_STRENGTH": str(LORA_STRENGTH), "VOICE_GPU": GPU, "ENARA_VOICE_APP": APP,
              "VOICE_BATCH_JSON": json.dumps(BATCH), "TOKENIZERS_PARALLELISM": "false",
              **({"VOICE_SNAPSHOT": "1", "TORCHINDUCTOR_COMPILE_THREADS": "1"} if SNAPSHOT else {})})
        .run_function(_prefetch)
        .run_function(_merge_lora, volumes={"/voice": modal.Volume.from_name("enara-voice", create_if_missing=True)})
    )
else:
    image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "git", "libsndfile1")
        .run_commands(
            f"git clone -q https://github.com/OpenBMB/VoxCPM /opt/VoxCPM && cd /opt/VoxCPM && git checkout -q {VOX_SHA}",
            "pip install -q /opt/VoxCPM",
        )
        .pip_install("fastapi[standard]==0.115.12", "soxr==0.5.0.post1", "lameenc==1.8.1", "hf_transfer==0.1.8",
                     "huggingface_hub[hf_transfer]")
        .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1", "VOICE_LORA": LORA, "VOICE_ENGINE": ENGINE,
              "VOICE_LORA_STRENGTH": str(LORA_STRENGTH), "VOICE_GPU": GPU, "ENARA_VOICE_APP": APP,
              # torch.compile with one thread: Modal's advice when compiling before a memory snapshot
              **({"VOICE_SNAPSHOT": "1", "TORCHINDUCTOR_COMPILE_THREADS": "1"} if SNAPSHOT else {})})
        .run_function(_prefetch)
    )
if os.environ.get("VOICE_BATCH_JSON"):  # inside the container: the batch settings the image was built with
    BATCH = json.loads(os.environ["VOICE_BATCH_JSON"])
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


_CLS = dict(cpu=BATCH["cpu"], memory=BATCH["memory_mb"]) if ENGINE == "batch" else dict(cpu=4, memory=32768)


@app.cls(gpu=GPU, timeout=900, scaledown_window=SCALEDOWN_S, max_containers=MAX_CONTAINERS,
         volumes={"/work": work, "/voice": voicevol}, secrets=[auth], **_CLS,
         **({"enable_memory_snapshot": True, "experimental_options": {"enable_gpu_snapshot": True}} if SNAPSHOT else {}))
@modal.concurrent(**({"max_inputs": BATCH["max_inputs"], "target_inputs": BATCH["target_inputs"]} if ENGINE == "batch"
                     else {"max_inputs": 4, "target_inputs": 2}))
class Voice:
    @modal.enter(snap=SNAPSHOT)
    def load(self):
        t = time.time()
        self.refs = {}
        for lang in ("ar", "en"):
            for g in ("m", "f"):
                p = f"{REFS}/{lang}_{g}_calm.wav"
                if Path(p).exists():
                    self.refs[(lang, g)] = p
        self.variant = (f"lora:{LORA}" + (f"@{LORA_STRENGTH:g}" if LORA_STRENGTH != 1.0 else "")) if LORA else "base"
        self.optimized = True
        if ENGINE == "batch":
            self._load_batch()
        else:
            self._load_single()
        self.load_s = round(time.time() - t, 1)
        print(f"enara-voice ready in {self.load_s}s on {GPU} ({ENGINE}, {self.variant}, sr {self.sr}, refs {sorted(self.refs)})",
              flush=True)
        self.restored = False

    def _load_single(self):
        from voxcpm import VoxCPM

        lp = _lora_path()
        kw = {"lora_weights_path": lp} if lp else {}
        try:
            self.m = VoxCPM.from_pretrained(f"{MODELS}/VoxCPM2", load_denoiser=False, optimize=True, **kw)
        except Exception as e:  # noqa: BLE001
            print("optimize off:", repr(e)[:200], flush=True)
            self.m = VoxCPM.from_pretrained(f"{MODELS}/VoxCPM2", load_denoiser=False, optimize=False, **kw)
            self.optimized = False
        self.sr = self.m.tts_model.sample_rate
        self.lock = threading.Lock()  # one generation at a time per model; others wait (RTF ~0.4: ~2 voices per card)
        for _ in self._chunks("مرحبا.", ("ar", "m")):  # warm-up (kernels, compile): not served
            pass

    def _load_batch(self):
        """nano-vllm-voxcpm's engine IN this process (one GPU, no tensor parallel: no worker process, no NCCL), so the GPU
        memory snapshot holds it like the single path's model. The engine is only driven by its own thread (_engine_loop,
        started after a restore); here, before any thread: load, CUDA graphs, the reference clips encoded once (right-padded
        to REF_ALIGN as VoxCPM pads them), and one warm-up sentence stepped by hand."""
        import io
        import queue

        import librosa
        import numpy as np
        import soundfile as sf
        from nanovllm_voxcpm.models.voxcpm2.server import VoxCPM2ServerImpl

        self.srv = VoxCPM2ServerImpl(MERGED, inference_timesteps=10, max_num_batched_tokens=8192,
                                     max_num_seqs=int(BATCH["max_seqs"]), max_model_len=4096,
                                     gpu_memory_utilization=float(BATCH["mem_util"]), enforce_eager=False, devices=[0])
        info = self.srv.get_model_info()
        self.sr, esr = int(info["output_sample_rate"]), int(info["encoder_sample_rate"])
        self.lat = {}
        for key, p in self.refs.items():
            y, _ = librosa.load(p, sr=esr, mono=True)
            y = np.pad(y, (0, (-len(y)) % REF_ALIGN))
            b = io.BytesIO()
            sf.write(b, y, esr, format="WAV", subtype="FLOAT")
            self.lat[key] = self.srv.encode_latents(b.getvalue(), "wav")
        self.srv.add_request("warm", PREFIX["calm"] + "مرحبا.", ref_audio_latents=self.lat.get(("ar", "m")), cfg_value=2.0)
        while not self.srv.is_finished():  # warm-up: not served
            self.srv.step()
        self.cmds, self.streams, self.engine_up = queue.Queue(), {}, False

    def _engine_loop(self):
        """The only thread that touches the engine: takes new sentences and cancels, runs one step for every running
        sentence at once (one forward pass for all lessons), hands each its newest audio chunk."""
        import queue
        import traceback
        while True:
            try:
                cmd = self.cmds.get(timeout=None if self.srv.is_finished() else 0)
            except queue.Empty:
                cmd = None
            while cmd is not None:
                kind, sid, arg = cmd
                try:
                    if kind == "add":
                        self.streams[sid] = arg["out"]
                        self.srv.add_request(sid, arg["text"], ref_audio_latents=arg["lat"], cfg_value=2.0)
                    else:
                        self.streams.pop(sid, None)
                        self.srv.cancel(sid)
                except Exception as e:  # noqa: BLE001
                    out = self.streams.pop(sid, None)
                    if out is not None:
                        out.put(e)
                try:  # new sentences arriving together join the same prefill
                    cmd = self.cmds.get(timeout=0.002)
                except queue.Empty:
                    cmd = None
            if self.srv.is_finished():
                continue
            try:
                for seq in self.srv.step():
                    out = self.streams.get(seq.seq_id)
                    if out is None:
                        continue
                    w = seq.custom_payload.generated_waveforms
                    if w:
                        out.put(w[-1])
                    if seq.is_finished:
                        out.put(None)
                        self.streams.pop(seq.seq_id, None)
            except Exception as e:  # noqa: BLE001  (fail every running sentence; the LMS falls back to ElevenLabs)
                print("enara-voice engine step failed:", traceback.format_exc()[-800:], flush=True)
                for sid, out in list(self.streams.items()):
                    out.put(e)
                    self.cmds.put(("cancel", sid, None))
                self.streams.clear()

    def _chunks(self, prompt: str, ref: tuple):
        """float32 audio chunks at self.sr as they are generated, from the configured engine. Closing the generator stops
        the sentence (the batch engine frees its slot)."""
        if ENGINE == "single":
            with self.lock:
                gen = self.m.generate_streaming(text=prompt, reference_wav_path=self.refs.get(ref), cfg_value=2.0,
                                                inference_timesteps=10)
                try:
                    yield from gen
                finally:
                    gen.close()
            return
        import queue
        import uuid
        out, sid, done = queue.Queue(), uuid.uuid4().hex, False
        self.cmds.put(("add", sid, {"text": prompt, "lat": self.lat.get(ref), "out": out}))
        try:
            while True:
                c = out.get(timeout=120)
                if c is None:
                    done = True
                    return
                if isinstance(c, Exception):
                    done = True
                    raise c
                yield c
        finally:
            if not done:
                self.cmds.put(("cancel", sid, None))

    @modal.enter(snap=False)
    def after_restore(self):
        """Runs on every container start after load (snapshot off) or after a restore (snapshot on): one short generation
        proves the (restored) model speaks, and its time is reported by /warm as restore_check_s."""
        t = time.time()
        self.restored = SNAPSHOT
        if ENGINE == "batch" and not self.engine_up:  # threads start after a restore, never inside the snapshot
            threading.Thread(target=self._engine_loop, name="voice-engine", daemon=True).start()
            self.engine_up = True
        for _ in self._chunks("مرحبا.", ("ar", "m")):
            pass
        self.restore_check_s = round(time.time() - t, 2)
        print(f"enara-voice start check {self.restore_check_s}s (snapshot {SNAPSHOT})", flush=True)

    def _gen(self, text: str, gender: str, mood: str, lang: str, fmt: str, max_seconds: float, stats: dict | None = None):
        """Yields encoded audio bytes as they are generated; stops at max_seconds of audio (the length guard)."""
        import numpy as np
        enc = _Encoder(fmt, self.sr)
        ref = (lang if lang in ("ar", "en") else "ar", "f" if gender == "f" else "m")
        prompt = PREFIX.get(mood or "neutral", "") + text
        limit = int(max_seconds * self.sr)
        made, t0, first = 0, time.perf_counter(), None
        cut = False
        gen = self._chunks(prompt, ref)
        try:
            for c in gen:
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
        print(json.dumps({"tts": {"engine": ENGINE, "chars": len(text), "mood": mood, "lang": lang, "fmt": fmt,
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
            return {"ok": True, "load_s": self.load_s, "gpu": GPU, "model": self.variant, "engine": ENGINE, "snapshot": SNAPSHOT,
                    "restore_check_s": self.restore_check_s}

        @api.get("/info")
        def info(authorization: str | None = Header(None)):
            check(authorization)
            return {"model": self.variant, "engine": ENGINE, "gpu": GPU, "load_s": self.load_s, "optimized": self.optimized, "sr": self.sr,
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
                                     media_type=mime, headers={"X-Voice-Model": self.variant, "X-Voice-Engine": ENGINE,
                                                                      "Cache-Control": "no-store"})

        @api.exception_handler(Exception)
        def boom(_req, exc):  # never echo internals or the token
            print("enara-voice error:", type(exc).__name__, str(exc)[:300], flush=True)
            return JSONResponse(status_code=500, content={"detail": "tts failed"})

        return api
