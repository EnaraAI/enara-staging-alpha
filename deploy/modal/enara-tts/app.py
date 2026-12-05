"""enara-tts: ENARA's own text-to-speech on Modal (SILMA TTS v1, fusha + English), for the live tutor.

One web endpoint (Modal app "enara-tts"):
  GET  /health                      -> {"ok": true}                    (no auth; note: it runs on the GPU container too)
  GET  /voices                      -> the voices and their reference text   (Bearer token)
  POST /warm                        -> wakes a GPU container and returns when the model is ready  (Bearer token)
  POST /tts   {"text", "voice", "speed"?, "nfe"?, "format"?}  -> audio bytes (Bearer token)
       voice  : "teacher_m" (man) | "teacher_f" (woman)
       speed  : 0.7..1.5 (default 1.0)      nfe: 8..32 (default 16; 8 is faster, a bit rougher)
       format : "wav" (default, 24 kHz mono 16-bit PCM) | "mp3" (24 kHz mono 64 kb/s)
       answer headers: X-Gen-Ms (generation time), X-Audio-Ms (length of the audio)
Auth: "Authorization: Bearer <ENARA_TTS_TOKEN>" (Modal secret "enara-tts-auth"); compared in constant time.
Language is detected by SILMA from the text itself (Arabic letters -> fusha with automatic tashkeel; Latin -> English).
Costs: GPU only while a request or a warm container is alive; scales to zero after SCALEDOWN_S of no requests.
Voices are the two teacher references that already exist in the repo (avatar-hybrid/inputs), no new cloning source.
"""
import hmac
import io
import os
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
APP = os.environ.get("ENARA_TTS_APP", "enara-tts")
GPU = os.environ.get("ENARA_TTS_GPU", "L4")
SCALEDOWN_S = int(os.environ.get("ENARA_TTS_SCALEDOWN_S", "300"))
MAX_CONTAINERS = int(os.environ.get("ENARA_TTS_MAX_CONTAINERS", "3"))
MODELS = "/models"

# voice id -> reference clip (seconds) and its exact words; an empty text is transcribed once (Whisper) and cached.
VOICES = {
    "teacher_m": {"label": "Teacher (man)", "gender": "male", "file": "teacher_m.wav", "t": [0.5, 7.5],
                  "text": "أهلا بك! سنحل اليوم معا معادلة. هذه هي المعادلة على السبورة."},
    "teacher_f": {"label": "Teacher (woman)", "gender": "female", "file": "teacher_f.wav", "t": [0.5, 6.0],
                  "text": "أهلا بك! سنحل اليوم معا معادلة. هذه هي المعادلة."},  # Whisper heard "أهلا مكة ..." (5 Dec)
}


def _prefetch():
    """Build time (CPU): model, vocoder, text normalisers and tashkeel into the image, so a cold start only loads."""
    from silma_tts.api import SilmaTTS

    SilmaTTS(device="cpu", hf_cache_dir=MODELS)


image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install("silma-tts==1.0.5", "fastapi[standard]==0.115.12")
    .env({"PYTHONUNBUFFERED": "1", "HF_HOME": MODELS + "/hf"})
    .run_function(_prefetch)
    .add_local_dir(HERE / "voices", "/voices")
)
app = modal.App(APP, image=image)
cache = modal.Volume.from_name("enara-tts-cache", create_if_missing=True)
auth = modal.Secret.from_name("enara-tts-auth")


@app.cls(gpu=GPU, cpu=2, memory=8192, timeout=600, scaledown_window=SCALEDOWN_S, max_containers=MAX_CONTAINERS,
         volumes={"/cache": cache}, secrets=[auth])
class TTS:
    @modal.enter()
    def load(self):
        import json
        import subprocess

        from silma_tts.api import SilmaTTS

        t = time.time()
        self.tts = SilmaTTS(hf_cache_dir=MODELS)
        self.refs = {}
        known = Path("/cache/ref_text.json")
        texts = json.loads(known.read_text()) if known.exists() else {}
        for vid, v in VOICES.items():
            dst = f"/tmp/{vid}.wav"
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(v["t"][0]), "-t",
                            str(v["t"][1] - v["t"][0]), "-i", f"/voices/{v['file']}", "-ac", "1", "-ar", "24000", dst],
                           check=True)
            text = v["text"] or texts.get(vid, "")
            if not text:
                text = self.tts.transcribe(dst)
                texts[vid] = text
                known.write_text(json.dumps(texts, ensure_ascii=False))
                cache.commit()
            self.refs[vid] = (dst, text)
        self.tts.infer(ref_file=self.refs["teacher_m"][0], ref_text=self.refs["teacher_m"][1], gen_text="مرحبا.",
                       seed=0, show_info=lambda *a: None)  # warm-up (kernels, tashkeel), not served
        self.load_s = round(time.time() - t, 1)
        print(f"enara-tts ready in {self.load_s}s on {GPU}", flush=True)

    @modal.asgi_app()
    def web(self):
        import subprocess

        import numpy as np
        import soundfile as sf
        from fastapi import FastAPI, Header, HTTPException
        from fastapi.responses import JSONResponse, Response
        from pydantic import BaseModel, Field

        token = os.environ.get("ENARA_TTS_TOKEN", "")
        api = FastAPI(title="enara-tts", docs_url=None, redoc_url=None, openapi_url=None)

        def check(authorization):
            given = (authorization or "").encode()
            if len(token) < 32 or not hmac.compare_digest(given, f"Bearer {token}".encode()):
                raise HTTPException(status_code=401, detail="unauthorized")

        class Req(BaseModel):
            text: str = Field(min_length=1, max_length=600)
            voice: str = "teacher_m"
            speed: float = Field(1.0, ge=0.7, le=1.5)
            nfe: int = Field(16, ge=8, le=32)
            format: str = "wav"
            seed: int = 0

        @api.get("/health")
        def health():
            return {"ok": True}

        @api.get("/voices")
        def voices(authorization: str | None = Header(None)):
            check(authorization)
            return {vid: {"label": v["label"], "gender": v["gender"], "langs": ["ar", "en"], "ref_text": self.refs[vid][1]}
                    for vid, v in VOICES.items()}

        @api.post("/warm")
        def warm(authorization: str | None = Header(None)):
            check(authorization)
            return {"ok": True, "load_s": self.load_s, "gpu": GPU}

        @api.post("/tts")
        def tts(req: Req, authorization: str | None = Header(None)):
            check(authorization)
            if req.voice not in self.refs:
                raise HTTPException(status_code=400, detail=f"voice must be one of {sorted(self.refs)}")
            if req.format not in ("wav", "mp3"):
                raise HTTPException(status_code=400, detail="format must be wav or mp3")
            import torch

            ref, ref_text = self.refs[req.voice]
            t = time.time()
            wav, sr, _ = self.tts.infer(ref_file=ref, ref_text=ref_text, gen_text=req.text, seed=req.seed,
                                        speed=req.speed, nfe_step=req.nfe, show_info=lambda *a: None)
            if torch.cuda.is_available():
                torch.cuda.synchronize()
            gen_ms = int((time.time() - t) * 1000)
            buf = io.BytesIO()
            sf.write(buf, np.asarray(wav, dtype=np.float32), sr, format="WAV", subtype="PCM_16")
            body, mime = buf.getvalue(), "audio/wav"
            if req.format == "mp3":
                body = subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "wav", "-i", "pipe:0", "-ac", "1",
                                       "-b:a", "64k", "-f", "mp3", "pipe:1"], input=body, capture_output=True,
                                      check=True).stdout
                mime = "audio/mpeg"
            return Response(content=body, media_type=mime,
                            headers={"X-Gen-Ms": str(gen_ms), "X-Audio-Ms": str(int(len(wav) / sr * 1000)),
                                     "X-Sample-Rate": str(sr), "Cache-Control": "no-store"})

        @api.exception_handler(Exception)
        def boom(_req, exc):  # never echo internals or the token
            print("enara-tts error:", type(exc).__name__, str(exc)[:300], flush=True)
            return JSONResponse(status_code=500, content={"detail": "tts failed"})

        return api
