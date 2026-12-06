"""enara-listen: ENARA's own listening for live lessons (owner's pick, 6 Dec 2026: Meta Omnilingual ASR, omniASR_LLM_1B).

The browser streams the student's microphone here over a websocket while the lesson is live:
    wss://<this app>/ws?t=<token>      binary PCM16 mono 16 kHz in; JSON out:
    {"type": "ready"} once, then {"type": "partial"|"final", "u", "text", "lag_ms", ...}; text {"type": "end"} forces a final.
The token is minted by the LMS server for one lesson (backend/src/services/ourListen.ts): "v1.<expiry>.<lang>.<session>.<sig>",
sig = HMAC-SHA256(service key, "v1.<expiry>.<lang>.<session>"). The service key is derived from the CI maintenance token
(.github/workflows/enara-listen.yml), so no secret is set by hand. lang: egy (Egyptian), msa (fusha), en, or none.

The engine is listen.py (the same file the avatar card runs): Silero VAD per stream, a partial every 0.8 s of speech, and the
final decoded as soon as the student has been quiet 0.12 s and sent at 0.32 s. One container holds the model once and serves many
lessons; an open lesson keeps it up (an open websocket is a live input), and it shuts down 5 minutes after the last one closes.
POST /warm (Bearer service key) starts it at the lesson's start; GET /health is for checks (it starts the container too).
"""
import os
import time

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.environ.get("ENARA_LISTEN_APP", "enara-listen")
OMNI_CARD = "omniASR_LLM_1B"
app = modal.App(APP)


def _omni_download():
    from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
    ASRInferencePipeline(model_card=OMNI_CARD)


# Listening setting (6 Dec): "fewer_partials" = partials every 1.6 s on the last 6 s + the short piece after a pause decoded with
# its context (no more lost sentence ends). Switch back to the settings before 6 Dec: run the enara-listen workflow by hand with
# preset = today (it redeploys with ENARA_LISTEN_PRESET=today). Names: listen.PRESETS.
PRESET = os.environ.get("ENARA_LISTEN_PRESET") or "fewer_partials"

image = (
    modal.Image.debian_slim(python_version="3.11")  # omnilingual-asr allows Python <= 3.12.0 only
    .apt_install("ffmpeg", "libsndfile1", "build-essential", "cmake", "clang", "libboost-all-dev", "zlib1g-dev",
                 "libbz2-dev", "liblzma-dev")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0")  # fairseq2n pins torch 2.8.0; torchaudio must match it
    .pip_install("omnilingual-asr==0.2.0", "torch==2.8.0", "torchaudio==2.8.0", "soundfile==0.13.1",
                 "pyarrow==20.0.0")  # fairseq2 keeps numpy 1.26; newer pyarrow needs numpy 2
    .env({"XDG_CACHE_HOME": "/models/cache", "FAIRSEQ2_CACHE_DIR": "/models/cache/fairseq2"})
    .run_function(_omni_download, gpu="L40S", timeout=1800)  # the weights are in the image: nothing downloads at start
    .pip_install("silero-vad==6.3", "packaging==24.2", "fastapi[standard]==0.115.6", "torch==2.8.0")
    .env({"ENARA_LISTEN_PRESET": PRESET})
    .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py")
)

LANGS = {"egy": "ar", "msa": "msa", "en": "en", "none": ""}
MAX_LESSON_S = 3 * 3600  # one websocket never outlives a lesson
IDLE_CLOSE_S = 15 * 60   # nothing heard for 15 minutes: the tab was left open; close it so the GPU can stop


def check_token(tok: str, key: str, now: float):
    """The token's (lang, session) when its signature is right and it has not expired, else None."""
    import hashlib
    import hmac
    parts = (tok or "").split(".")
    if len(parts) != 5 or parts[0] != "v1" or not key:
        return None
    body, sig = ".".join(parts[:4]), parts[4]
    want = hmac.new(key.encode(), body.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(want, sig):
        return None
    try:
        exp = int(parts[1])
    except ValueError:
        return None
    if exp < now or parts[2] not in LANGS:
        return None
    return parts[2], parts[3]


@app.cls(image=image, gpu="L40S", min_containers=0, max_containers=2, scaledown_window=300, timeout=MAX_LESSON_S + 600,
         secrets=[modal.Secret.from_name("enara-listen-auth")])
# Measured 6 Dec (stt-omni-bench, one L40S): one live student keeps the card ~29% busy (a partial every 0.8 s of speech), 3 at
# once ~79% with the final still ~1 s after they stop; memory stays ~11 GB whatever the count. So 3 lessons per container, a
# second container for more (lms-test: at most 2, so 6-8 live students), plus room for /warm and /health.
@modal.concurrent(max_inputs=5, target_inputs=3)
class Listen:
    @modal.enter()
    def load(self):
        import sys
        sys.path.insert(0, "/root")
        from listen import Listener
        t = time.time()
        self.L = Listener("omni", preset=os.environ.get("ENARA_LISTEN_PRESET") or "fewer_partials")
        self.load_s = round(time.time() - t, 1)
        self.key = os.environ.get("ENARA_LISTEN_TOKEN", "")

    @modal.asgi_app()
    def web(self):
        import asyncio
        import hmac
        import json

        from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
        from fastapi.responses import JSONResponse

        api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
        L = self.L

        @api.get("/health")
        async def health():
            return {"ok": True, "model": OMNI_CARD, "preset": L.preset}

        @api.post("/warm")
        async def warm(req: Request):
            auth = req.headers.get("authorization", "")
            if not self.key or not hmac.compare_digest(auth, f"Bearer {self.key}"):
                return JSONResponse({"error": "unauthorized"}, status_code=401)
            return {"ok": True, "ready": True, "load_s": self.load_s}

        @api.websocket("/ws")
        async def ws(sock: WebSocket, t: str = ""):
            who = check_token(t, self.key, time.time())
            if not who:
                await sock.close(code=4401)
                return
            await sock.accept()
            out: asyncio.Queue = asyncio.Queue()
            s = L.stream(LANGS[who[0]], on_event=out.put_nowait)
            opened = last = time.time()

            async def sender():
                while True:
                    await sock.send_text(json.dumps(await out.get(), ensure_ascii=False))
            tx = asyncio.create_task(sender())
            await sock.send_text(json.dumps({"type": "ready"}))
            try:
                while True:
                    try:
                        m = await asyncio.wait_for(sock.receive(), timeout=60)
                    except asyncio.TimeoutError:
                        m = None
                    now = time.time()
                    if now - opened > MAX_LESSON_S or now - last > IDLE_CLOSE_S:
                        break
                    if m is None:
                        continue
                    if m.get("type") == "websocket.disconnect":
                        break
                    if m.get("bytes"):
                        last = now
                        s.push(m["bytes"])
                    elif m.get("text"):
                        try:
                            c = json.loads(m["text"])
                        except ValueError:
                            continue
                        if c.get("type") == "end":
                            await s.end()
            except WebSocketDisconnect:
                pass
            finally:
                await asyncio.sleep(0)
                tx.cancel()
                try:
                    await sock.close()
                except Exception:
                    pass

        return api
