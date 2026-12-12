"""enara-listen: ENARA's own listening for live lessons (owner's pick, 6 Dec 2026: Meta Omnilingual ASR, omniASR_LLM_1B).

The browser streams the student's microphone here over a websocket while the lesson is live:
    wss://<this app>/ws?t=<token>[&prompt=<lesson terms>][&detect=1]      binary PCM16 mono 16 kHz in; JSON out:
    {"type": "ready"} once, then {"type": "partial"|"final", "u", "text", "lag_ms", ...}; text {"type": "end"} forces a final.
The token is minted by the LMS server for one lesson (backend/src/services/ourListen.ts): "v1.<expiry>.<lang>.<session>.<sig>",
sig = HMAC-SHA256(service key, "v1.<expiry>.<lang>.<session>"). The service key is derived from the CI maintenance token
(.github/workflows/enara-listen.yml), so no secret is set by hand. lang: egy (Egyptian), msa (fusha), en, or none.

The engine is listen.py (the same file the avatar card runs): Silero VAD per stream, live partials while the student talks, and the
final decoded as soon as the student has been quiet 0.12 s and sent at 0.32 s. Since 7 Dec one container (one L40S) runs two
decode processes, each with its own copy of the model, and serves 6 lessons (listen.json; procs 1 = one process, 3 lessons); an open lesson keeps it up (an open websocket is a live input), and it shuts down 5 minutes after the last one closes.
POST /warm (Bearer service key) starts it at the lesson's start; GET /health is for checks (it starts the container too).
"""
import os
import sys
import time

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.environ.get("ENARA_LISTEN_APP", "enara-listen")
OMNI_CARD = "omniASR_LLM_1B"
app = modal.App(APP)


def _omni_download():
    from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
    ASRInferencePipeline(model_card=OMNI_CARD)


# The service's setting (7 Dec, owner GO): listen.json, read by listen.load_settings.
#   procs 2 : two decode processes on the L40S (each its own model copy and GPU thread), 6 students per card (scale test round 4)
#   procs 1 : the rollback: one process, 3 students per card. Change listen.json in a PR (the pipeline deploys it), or run the
#             enara-listen workflow by hand with procs = 1.
# preset (listen.PRESETS) and decode (fast = in-memory decode with the fast greedy loop; files = the decode before 7 Dec) are
# in the same file. A deploy by hand may override each with ENARA_LISTEN_PROCS / _PRESET / _DECODE; the values used are baked into
# the image, so the container runs exactly what was deployed.
sys.path.insert(0, HERE)
import listen as _listen  # noqa: E402  (numpy only at import)

S = _listen.load_settings()
PRESET, PROCS, DECODE, PER_CARD = S["preset"], S["procs"], S["decode"], S["per_card"]
EN = S["en"]  # the English lessons' pool (Whisper), its own class and address: listen.json "en"

image = (
    modal.Image.debian_slim(python_version="3.11")  # omnilingual-asr allows Python <= 3.12.0 only
    .apt_install("ffmpeg", "libsndfile1", "build-essential", "cmake", "clang", "libboost-all-dev", "zlib1g-dev",
                 "libbz2-dev", "liblzma-dev")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0")  # fairseq2n pins torch 2.8.0; torchaudio must match it
    .pip_install("omnilingual-asr==0.2.0", "torch==2.8.0", "torchaudio==2.8.0", "soundfile==0.13.1",
                 "pyarrow==20.0.0")  # fairseq2 keeps numpy 1.26; newer pyarrow needs numpy 2
    .env({"XDG_CACHE_HOME": "/models/cache", "FAIRSEQ2_CACHE_DIR": "/models/cache/fairseq2"})
    # run_function imports this file in the build container, and this file imports listen (8 Dec 2026: a fresh build on the new
    # workspace failed without it; the old workspace had the layer cached)
    .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py", copy=True)
    .add_local_file(os.path.join(HERE, "listen.json"), "/root/listen.json", copy=True)
    .run_function(_omni_download, gpu="L40S", timeout=1800)  # the weights are in the image: nothing downloads at start
    .pip_install("silero-vad==6.3", "packaging==24.2", "fastapi[standard]==0.115.6", "torch==2.8.0")
    .env({"ENARA_LISTEN_PRESET": PRESET, "ENARA_LISTEN_PROCS": str(PROCS), "ENARA_LISTEN_DECODE": DECODE,
          "ENARA_LISTEN_EN": "on" if EN["on"] else "off"})  # the container defines the same classes as this deploy
    .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py")
    .add_local_file(os.path.join(HERE, "listen.json"), "/root/listen.json")
)

# The English pool's image: Whisper (transformers) with its weights baked in, no Omnilingual.
WHISPER = _listen.MODELS[EN["model"]]


image_en = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("libsndfile1")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0", "numpy==1.26.4", "transformers==4.46.3", "silero-vad==6.3", "packaging==24.2",
                 "fastapi[standard]==0.115.6", "huggingface_hub", "soundfile==0.13.1")  # soundfile: the probe reads clips with it
    .env({"HF_HOME": "/models/hf"})
    # the weights are in the image: nothing downloads at start. A shell download, not run_function: run_function imports app.py in
    # the build container, where listen.py is not there yet (the first probe of this pool failed on that).
    .run_commands(*[f"python -c \"from huggingface_hub import snapshot_download as d; d('{repo}', revision='{rev}', "
                    f"allow_patterns=['*.json', '*.safetensors', '*.txt', '*.model'])\"" for repo, rev in sorted({WHISPER[0], WHISPER[1]})])
    .env({"ENARA_LISTEN_PRESET": PRESET, "ENARA_LISTEN_PROCS": str(PROCS), "ENARA_LISTEN_DECODE": DECODE,
          "ENARA_LISTEN_EN": "on" if EN["on"] else "off"})
    .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py")
    .add_local_file(os.path.join(HERE, "listen.json"), "/root/listen.json")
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


# Room per container (a card): PER_CARD lessons (3 per decode process), plus 2 for /warm and /health. A second container starts
# for more (lms-test: at most 2 cards). Decode processes need CPU for the VAD and the queue: the 2-process setting runs with the
# scale test's 6 cores and 12 GB (round 4); 1 process keeps the size it always had.
#   Measured 6 Dec (one process, one L40S): 3 students keep the card ~79 % busy with the final ~1 s after they stop.
#   Measured 7 Dec (two processes, chunked_lean, fast greedy loop): 6 students, final p95 1.48 s, WER 34.7 %, 0 lost tails.
SIZE = dict(cpu=6.0, memory=12288) if PROCS > 1 else {}


@app.cls(image=image, gpu="L40S", min_containers=0, max_containers=2, scaledown_window=300, timeout=MAX_LESSON_S + 600,
         secrets=[modal.Secret.from_name("enara-listen-auth")], **SIZE)
@modal.concurrent(max_inputs=PER_CARD + 2, target_inputs=PER_CARD)
class Listen:
    @modal.enter()
    def load(self):
        import sys
        sys.path.insert(0, "/root")
        from listen import DECODES, Listener
        t = time.time()
        self.L = Listener("omni", preset=PRESET, workers=PROCS, max_batch=4, **DECODES[DECODE])
        self.load_s = round(time.time() - t, 1)
        self.key = os.environ.get("ENARA_LISTEN_TOKEN", "")

    @modal.asgi_app()
    def web(self):
        L = self.L

        def health():
            alive = L.procs_alive()
            return {"ok": alive == PROCS, "engine": "omni", "model": OMNI_CARD, "preset": L.preset, "procs": PROCS,
                    "procs_alive": alive, "decode": DECODE, "per_card": PER_CARD,
                    "decodes": [p["decodes"] for p in L.proc_stats()] or [L.decodes]}
        return make_api(self, health)


def make_api(owner, health_body):
    """The service's web API (both pools): GET /health, POST /warm, the lesson websocket /ws?t=<token>[&prompt=<lesson terms>][&detect=1].
    detect=1 (English pool, English lessons; the LMS switch ourListenLangDetect): each piece's language is checked first and
    Arabic speech is written in Arabic (listen.lid_route). Without it: today's decode (English forced)."""
    import asyncio
    import hmac
    import json

    from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
    from fastapi.responses import JSONResponse

    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    L = owner.L

    @api.get("/health")
    async def health():
        body = health_body()
        return body if body["ok"] else JSONResponse(body, status_code=503)

    @api.post("/warm")
    async def warm(req: Request):
        auth = req.headers.get("authorization", "")
        if not owner.key or not hmac.compare_digest(auth, f"Bearer {owner.key}"):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        return {"ok": True, "ready": True, "load_s": owner.load_s}

    @api.websocket("/ws")
    async def ws(sock: WebSocket, t: str = "", prompt: str = "", detect: str = ""):
        who = check_token(t, owner.key, time.time())
        if not who:
            await sock.close(code=4401)
            return
        await sock.accept()
        out: asyncio.Queue = asyncio.Queue()
        s = L.stream(LANGS[who[0]], on_event=out.put_nowait, prompt=prompt[:400] or None,  # prompt, detect: Whisper only
                     detect=detect == "1")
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


if EN["on"]:
    # The English lessons' pool (owner, 7 Dec 2026): Whisper large-v3-turbo, chunked_lean_v2, EN["per_card"] lessons per card.
    #   Measured 7 Dec (claude/lms-stt-scale, all-English students, strict rules, 0 lost sentence ends): L4 15 and 20 students
    #   (final p95 0.57 / 0.77 s), L40S 25 and 30 (0.54 / 0.58 s); English WER 3.0-3.5 % normalised.
    @app.cls(image=image_en, gpu=EN["gpu"], min_containers=0, max_containers=EN["max_cards"], scaledown_window=300,
             timeout=MAX_LESSON_S + 600, secrets=[modal.Secret.from_name("enara-listen-auth")], cpu=2.0, memory=8192)
    @modal.concurrent(max_inputs=EN["per_card"] + 2, target_inputs=EN["per_card"])
    class ListenEn:
        @modal.enter()
        def load(self):
            import sys
            sys.path.insert(0, "/root")
            from listen import Listener
            t = time.time()
            self.L = Listener(EN["model"], preset=EN["preset"], max_batch=8)
            self.load_s = round(time.time() - t, 1)
            self.key = os.environ.get("ENARA_LISTEN_TOKEN", "")

        @modal.asgi_app()
        def web(self):
            L = self.L

            def health():
                return {"ok": True, "engine": "whisper", "model": WHISPER[0][0], "preset": L.preset, "per_card": EN["per_card"],
                        "gpu": EN["gpu"], "decodes": [L.decodes], "lid": True}  # lid: takes &detect=1 (language check)
            return make_api(self, health)
