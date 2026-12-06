"""Live listening test page (6 Dec, owner GO on PLAN_LISTEN): talk, see what the model heard, live, then our tutor
model (tutor-gemma) answers and, when the voice service is set, speaks it with our voice.

Deployed app "stt-live". The page lives at /p/<key>; the key is random, kept in the Modal Dict stt-live-cfg (never in
the repo or the logs). Every container scales to zero when idle. No audio is stored.
"""
import asyncio
import json
import os
import time

import modal

app = modal.App("stt-live")
cfg = modal.Dict.from_name("stt-live-cfg", create_if_missing=True)
SR = 16000

WHISPER = {
    "turbo": "openai/whisper-large-v3-turbo",
    "v3": "openai/whisper-large-v3",
    "egy": "mohammedaly22/whisper-large-v3-turbo-egyptian-code-switching",
}
QWEN = {"qwen": "Qwen/Qwen3-ASR-1.7B"}


def _dl_cmd(repos, patterns):
    return ("python -c \"from huggingface_hub import snapshot_download as d; "
            f"[d(r, allow_patterns={patterns!r}) for r in {repos!r}]\"")


# Whisper (all three) and Qwen share one image and one card, so the page can keep them all warm on one GPU.
img_asr = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install("qwen-asr==0.0.6", "hf_transfer==0.1.9")  # brings transformers 4.57.6, which Whisper also runs on
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": "/models"})
    .run_commands(_dl_cmd(list(WHISPER.values()), ["*.json", "*.safetensors", "*.txt"]),
                  _dl_cmd(list(QWEN.values()), ["*"]))
)
img_web = (modal.Image.debian_slim(python_version="3.11").pip_install("fastapi[standard]==0.115.6", "httpx==0.28.1")
           .add_local_file(os.path.join(os.path.dirname(os.path.abspath(__file__)), "page.html"), "/root/page.html"))

GPU = "L40S"
IDLE = 300

# Our tutor model (the same weights and server as the live tutor's tutor-gemma app, modal_llm.py), served here as well
# because this page has no key for tutor-gemma: same volume, same vLLM, a random API key the page server holds.
img_llm = (
    modal.Image.from_registry("nvidia/cuda:12.9.0-devel-ubuntu22.04", add_python="3.12")
    .entrypoint([])
    .pip_install("vllm==0.34.0", "hf_transfer==0.1.9")
    .env({"PYTHONUNBUFFERED": "1", "HF_HOME": "/work/hf_llm", "HF_HUB_OFFLINE": "1"})
)
LLM_REPO, LLM_NAME = "google/gemma-4-31B-it-qat-w4a16-ct", "gemma-4-31b"


@app.function(image=img_llm, gpu="L40S", volumes={"/work": modal.Volume.from_name("avatar-hybrid-work")}, cpu=8,
              memory=32768, timeout=3600, min_containers=0, max_containers=1, scaledown_window=IDLE,
              secrets=[modal.Secret.from_name("stt-live-llm")])
@modal.concurrent(max_inputs=16)
@modal.web_server(8000, startup_timeout=1500)
def llm():
    import subprocess
    subprocess.Popen(["vllm", "serve", LLM_REPO, "--served-model-name", LLM_NAME, "--host", "0.0.0.0", "--port", "8000",
                      "--max-model-len", "8192", "--gpu-memory-utilization", "0.92",
                      "--limit-mm-per-prompt", '{"image": 0, "audio": 0}', "--api-key", os.environ["LLM_KEY"]])


@app.cls(image=img_asr, gpu=GPU, min_containers=0, max_containers=1, scaledown_window=IDLE, timeout=900,
         enable_memory_snapshot=True, experimental_options={"enable_gpu_snapshot": True})
@modal.concurrent(max_inputs=8)
class Asr:
    """Whisper turbo, large-v3, the Egyptian fine-tune and Qwen3-ASR, all loaded once on one card (about 11 GB).
    The loaded card is snapshotted, so a cold start restores it instead of loading it again."""

    @modal.enter(snap=True)
    def load(self):
        import numpy as np
        import torch
        from qwen_asr import Qwen3ASRModel
        from transformers import GenerationConfig, WhisperForConditionalGeneration, WhisperProcessor
        base = "openai/whisper-large-v3-turbo"
        self.proc, self.w = {}, {}
        for k, repo in WHISPER.items():
            src = base if k == "egy" else repo  # the fine-tune ships no feature config
            self.proc[k] = WhisperProcessor.from_pretrained(src)
            m = WhisperForConditionalGeneration.from_pretrained(repo, torch_dtype=torch.float16).to("cuda").eval()
            if src != repo:
                m.generation_config = GenerationConfig.from_pretrained(base)
            self.w[k] = m
        self.q = Qwen3ASRModel.from_pretrained(QWEN["qwen"], dtype=torch.bfloat16, device_map="cuda:0",
                                               max_inference_batch_size=4, max_new_tokens=256)
        z = np.zeros(SR, dtype="float32")
        for k in self.w:
            self.whisper(k, z, None)  # first call compiles kernels
        self.q.transcribe(audio=(z, SR), language=None)

    def whisper(self, k, audio, lang):
        import torch
        feats = self.proc[k](audio, sampling_rate=SR, return_tensors="pt").input_features.to("cuda", torch.float16)
        kw = {"task": "transcribe", "max_new_tokens": int(min(200, 16 + 14 * len(audio) / SR))}
        if lang in ("ar", "en"):
            kw["language"] = lang
        with torch.inference_mode():
            ids = self.w[k].generate(feats, **kw)
        return self.proc[k].batch_decode(ids, skip_special_tokens=True)[0].strip()

    @modal.method()
    def transcribe(self, pcm: bytes, lang: str = "", model: str = "turbo"):
        import numpy as np
        t = time.time()
        a = np.frombuffer(pcm, dtype=np.int16).astype("float32") / 32768.0
        a = a[-30 * SR:]
        if model in QWEN:
            r = self.q.transcribe(audio=(a, SR), language={"ar": "Arabic", "en": "English"}.get(lang))
            text = (r[0].text or "").strip()
        else:
            text = self.whisper(model if model in self.w else "turbo", a, lang)
        return {"text": text, "gpu_ms": int((time.time() - t) * 1000)}

    @modal.method()
    def warm(self):
        return True

    @modal.method()
    def sleep(self):
        """The page's stop button: this card takes no more work and shuts down now."""
        import modal.experimental
        modal.experimental.stop_fetching_inputs()
        return True


# Meta Omnilingual ASR (owner asked for it, 6 Dec). The 1B LLM size: 7B is slower for a small gain on the Arabic
# leaderboard (28.3 vs 30.0 average WER). It does not stream, so the page sends it the utterance so far (the same
# re-decode as the others) and shows the real time to text. Its weights are baked into the image at build time.
OMNI = {"omni_egy": "arz_Arab", "omni_msa": "arb_Arab"}
OMNI_CARD = "omniASR_LLM_1B"


def _omni_download():
    from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
    ASRInferencePipeline(model_card=OMNI_CARD)


img_omni = (
    modal.Image.debian_slim(python_version="3.11")  # omnilingual-asr says Python <=3.12, which pip reads as 3.12.0 only
    .apt_install("ffmpeg", "libsndfile1", "build-essential", "cmake", "clang", "libboost-all-dev", "zlib1g-dev",
                 "libbz2-dev", "liblzma-dev")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0")  # fairseq2n 0.6 pins torch 2.8.0; torchaudio must match it
    .pip_install("omnilingual-asr==0.2.0", "torch==2.8.0", "torchaudio==2.8.0", "soundfile==0.13.1",
                 "pyarrow==20.0.0")  # fairseq2 keeps numpy 1.26; newer pyarrow needs numpy 2
    .env({"XDG_CACHE_HOME": "/models/cache", "FAIRSEQ2_CACHE_DIR": "/models/cache/fairseq2"})
    .run_function(_omni_download, gpu="L40S", timeout=1800)
)


@app.cls(image=img_omni, gpu=GPU, min_containers=0, max_containers=1, scaledown_window=IDLE, timeout=1800)
@modal.concurrent(max_inputs=4)
class Omni:
    @modal.enter()
    def load(self):
        import numpy as np
        from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
        self.p = ASRInferencePipeline(model_card=OMNI_CARD)
        self.run(np.zeros(SR, dtype="float32"), "arz_Arab")

    def run(self, a, code):
        import uuid

        import soundfile as sf
        path = f"/tmp/{uuid.uuid4().hex}.wav"
        sf.write(path, a, SR)
        try:
            return (self.p.transcribe([path], lang=[code], batch_size=1)[0] or "").strip()
        finally:
            os.remove(path)

    @modal.method()
    def transcribe(self, pcm: bytes, lang: str = "", model: str = ""):
        import numpy as np
        t = time.time()
        a = np.frombuffer(pcm, dtype=np.int16).astype("float32") / 32768.0
        a = a[-39 * SR:]  # the model takes 40 s at most
        return {"text": self.run(a, lang or "arz_Arab"), "gpu_ms": int((time.time() - t) * 1000)}

    @modal.method()
    def warm(self):
        return True

    @modal.method()
    def sleep(self):
        """The page's stop button: this card takes no more work and shuts down now."""
        import modal.experimental
        modal.experimental.stop_fetching_inputs()
        return True


MODELS = set(WHISPER) | set(QWEN) | set(OMNI)


def asr(key):
    return Omni() if key in OMNI else Asr()


def asr_group(key):
    return "omni" if key in OMNI else "asr"


def asr_lang(model, lang):
    """The page's language choice, in the code each model wants."""
    if model in OMNI:
        return "eng_Latn" if lang == "en" else OMNI[model]
    return lang


SYSTEM = (
    "أنت مدرّس ودود في منصة إينارا التعليمية تتحدث مع طالب صوتيًا. أجب بجملة أو جملتين قصيرتين فقط، بلغة الطالب: "
    "إن تكلّم بالعربية فأجب بعربية فصحى بسيطة مشكولة تشكيلًا كاملًا على كل حرف، وإن تكلّم بالإنجليزية فأجب بالإنجليزية. "
    "اكتب الأرقام والرموز كلمات، ولا تستخدم الرموز التعبيرية. "
    "ابدأ ردّك دائمًا بوسم شعور واحد بين قوسين مربعين من هذه: [happy] [gentle] [calm] [curious] [excited]."
)


@app.function(image=img_web, min_containers=0, scaledown_window=IDLE, timeout=3600,
              secrets=[modal.Secret.from_name("stt-live-proxy"), modal.Secret.from_name("stt-live-llm")])
@modal.concurrent(max_inputs=50)
@modal.asgi_app()
def web():
    import httpx
    from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
    from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse

    api = FastAPI()
    state = {"key": None, "llm": None}
    page = open("/root/page.html", encoding="utf-8").read()
    key = os.environ.get("TUTOR_KEY", "")
    dot = key.find(".")
    # with a key for tutor-gemma (the live tutor's server) the page uses it; otherwise its own copy of the same model
    if key:
        hdr = {"Modal-Key": key[:dot], "Modal-Secret": key[dot + 1:]} if dot > 0 else {"Authorization": f"Bearer {key}"}
        llm_app = ("tutor-gemma", "serve")
    else:
        hdr = {"Authorization": f"Bearer {os.environ.get('LLM_KEY', '')}"}
        llm_app = ("stt-live", "llm")

    import hmac

    def ok(k):
        if state["key"] is None:
            raise HTTPException(503)
        if not hmac.compare_digest(str(k), state["key"]):
            raise HTTPException(404)

    async def boot():
        if not state.get("meter_on"):
            state["meter_on"] = True
            asyncio.create_task(meter_loop())
        if state["key"] is None:
            state["key"] = await cfg.get.aio("page_key")
        if state["llm"] is None:
            try:
                state["llm"] = (await asyncio.to_thread(
                    lambda: modal.Function.from_name(*llm_app).get_web_url())).rstrip("/")
            except Exception:
                pass

    def llm_url():
        return state["llm"] or ""

    # ---- spend guard (owner's hard cap, 6 Dec) ----------------------------------------------------------------
    # The real Modal bill for all stt apps today is written to cfg at deploy ("bill_total" at "bill_t"). From then on
    # this meter adds what the cards cost while they are up: a card counts as up from its first use until IDLE s after
    # its last use, at a rate above the L40S list price. At CAP the page stops for the day: no more warm pings, both
    # listening cards are told to shut down, and every route that would wake a card refuses.
    CAP, RATE_H = 12.80, 2.30  # owner raised today's cap to $13 at about 5 PM  # $/hour per GPU card, rounded up (GPU + CPU + memory)
    GROUPS = ("asr", "omni") + (("llm",) if llm_app[0] == "stt-live" else ())
    used = {g: 0.0 for g in GROUPS}  # last use time per card

    def touch(g):
        if g in used:
            used[g] = time.time()

    async def spent():
        """Real bill at deploy + metered card time since. Kept in cfg so a new web container carries on."""
        m = await cfg.get.aio("meter") or {}
        base = await cfg.get.aio("bill_total") or 0.0
        return round(base + m.get("usd", 0.0), 3)

    async def capped():
        if state.get("capped"):
            return True
        if await cfg.get.aio("capped"):
            state["capped"] = True
        return bool(state.get("capped"))

    async def meter_loop():
        step = 15
        while True:
            await asyncio.sleep(step)
            try:
                now = time.time()
                up = [g for g in GROUPS if used[g] and now - used[g] < IDLE + 30]
                m = await cfg.get.aio("meter") or {}
                if m.get("since") != await cfg.get.aio("bill_t"):
                    m = {"since": await cfg.get.aio("bill_t"), "usd": 0.20}  # margin: bill lag, cards still idling
                m["usd"] = m.get("usd", 0.0) + len(up) * RATE_H * step / 3600 + 0.10 * step / 3600  # + this web app
                await cfg.put.aio("meter", m)
                if not state.get("capped") and await spent() >= CAP:
                    state["capped"] = True
                    await cfg.put.aio("capped", True)
                    await stop_all()
            except Exception:
                pass

    async def stop_all():
        for g in ("asr", "omni"):
            if used.get(g) and time.time() - used[g] < IDLE + 30:
                try:
                    await (Omni() if g == "omni" else Asr()).sleep.spawn.aio()
                except Exception:
                    pass
            used[g] = 0.0
            wake[g]["ok_t"] = 0.0

    CAP_MSG = "انتهى رصيد التجربة لليوم"

    @api.middleware("http")
    async def _boot(request, call_next):
        await boot()
        return await call_next(request)

    @api.get("/p/{k}", response_class=HTMLResponse)
    async def home(k: str):
        ok(k)
        return HTMLResponse(page, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
                                           "X-Robots-Tag": "noindex"})

    # Keep-warm: the page calls /warm on open and every 60 s while it is on screen. Each call pings both listening
    # cards (one warm() call in flight per card), so switching models never cold-starts; they sleep 5 min after the
    # page closes. /status says per card whether it is ready, or for how many seconds it has been waking.
    wake = {g: {"pending": None, "ok_t": 0.0, "last_s": None} for g in ("asr", "omni")}

    def ping(group):
        w = wake[group]
        if w["pending"] is not None or state.get("capped"):
            return
        w["pending"] = time.time()
        touch(group)

        async def go():
            try:
                await (Omni() if group == "omni" else Asr()).warm.remote.aio()
                w["ok_t"], w["last_s"] = time.time(), round(time.time() - w["pending"], 1)
                touch(group)
            except Exception:
                pass
            finally:
                w["pending"] = None
        asyncio.create_task(go())

    def card_state(group):
        w, now = wake[group], time.time()
        if w["pending"] is not None and now - w["pending"] > 1.5:
            return {"ready": False, "waking_s": round(now - w["pending"])}
        return {"ready": now - w["ok_t"] < 240, "waking_s": 0, "last_wake_s": w["last_s"]}

    @api.post("/p/{k}/warm")
    async def warm(k: str, model: str = "turbo", tts: int = 1):
        ok(k)
        if model not in MODELS and model != "all":
            raise HTTPException(400)
        if await capped():
            return {"ok": False, "capped": True}
        ping(asr_group(model) if model in MODELS else "asr")  # only the card the page has selected: half the cost
        spec = await cfg.get.aio("tts_fn")
        if tts and spec and spec.get("warm_text") and time.time() - state.get("tts_warm_t", 0) > 240:
            state["tts_warm_t"] = time.time()

            async def warm_tts():
                try:
                    obj = modal.Cls.from_name(spec["app"], spec["cls"])()
                    async for _ in getattr(obj, spec["fn"]).remote_gen.aio(
                            **{spec.get("text_arg", "text"): spec["warm_text"], **(spec.get("fixed") or {}), "lang": "en"}):
                        pass
                except Exception:
                    pass
            asyncio.create_task(warm_tts())
        return {"ok": True}

    @api.post("/p/{k}/sleep")
    async def sleep(k: str):
        ok(k)
        slept = []
        for g in ("asr", "omni"):
            if card_state(g)["ready"] or wake[g]["pending"] is not None:  # only a card that is up: never start one
                await (Omni() if g == "omni" else Asr()).sleep.spawn.aio()
                slept.append(g)
            wake[g]["ok_t"] = 0.0
            if g in used:
                used[g] = time.time() - IDLE  # it shuts down now: stop metering it soon
        return {"slept": slept}

    @api.get("/p/{k}/status")
    async def status(k: str, model: str = "turbo"):
        ok(k)
        # the tutor card is never woken by the page being open; it counts as awake for 4.5 min after a reply
        if "tts_on" not in state or time.time() - state.get("tts_t", 0) > 30:
            state["tts_on"], state["tts_t"] = bool(await cfg.get.aio("tts_fn")), time.time()
        return {"capped": await capped(), "spent": await spent(), "cap": CAP,
                "llm": time.time() - state.get("llm_ok_t", 0) < 270, "tts": state["tts_on"],
                "asr": card_state(asr_group(model) if model in MODELS else "asr")}

    @api.websocket("/p/{k}/ws")
    async def ws(sock: WebSocket, k: str, model: str = "turbo", lang: str = ""):
        await boot()
        try:
            ok(k)
        except HTTPException:
            await sock.close(code=4404)
            return
        if model not in MODELS:
            await sock.close(code=4400)
            return
        if await capped():
            await sock.close(code=4402)
            return
        await sock.accept()
        touch(asr_group(model))
        m = asr(model)
        lang = asr_lang(model, lang)
        buf = bytearray()
        busy = {"on": False, "n": 0, "u": 0}

        async def partial():
            if busy["on"] or len(buf) - busy["n"] < int(0.3 * SR) * 2:
                return
            busy["on"] = True
            n, u = len(buf), busy["u"]
            try:
                touch(asr_group(model))
                r = await m.transcribe.remote.aio(bytes(buf), lang, model)
                if u == busy["u"]:
                    await sock.send_text(json.dumps({"type": "partial", "u": u, "text": r["text"], "gpu_ms": r["gpu_ms"],
                                                     "audio_s": round(n / 2 / SR, 2)}))
            finally:
                if u == busy["u"]:
                    busy["n"] = n
                busy["on"] = False

        async def ticker():
            while True:
                await asyncio.sleep(0.45)
                if buf:
                    asyncio.create_task(partial())

        tick = asyncio.create_task(ticker())
        try:
            while True:
                msg = await sock.receive()
                if msg.get("type") == "websocket.disconnect":
                    break
                if msg.get("bytes"):
                    buf.extend(msg["bytes"])
                elif msg.get("text"):
                    c = json.loads(msg["text"])
                    if c.get("type") == "end":
                        t = time.time()
                        audio, u = bytes(buf), busy["u"]
                        busy["u"] += 1
                        buf.clear()
                        busy["n"] = 0
                        r = (await m.transcribe.remote.aio(audio, lang, model)) if len(audio) > SR // 5 else {"text": "", "gpu_ms": 0}
                        await sock.send_text(json.dumps({"type": "final", "u": u, "text": r["text"], "gpu_ms": r["gpu_ms"],
                                                         "server_ms": int((time.time() - t) * 1000),
                                                         "audio_s": round(len(audio) / 2 / SR, 2)}))
        except WebSocketDisconnect:
            pass
        finally:
            tick.cancel()

    @api.post("/p/{k}/reply")
    async def reply(k: str, req: Request):
        ok(k)
        if await capped():
            return JSONResponse({"error": "capped"}, status_code=402)
        touch("llm")
        body = await req.json()
        hist = [h for h in body.get("history", [])[-8:] if h.get("role") in ("user", "assistant")]
        msgs = [{"role": "system", "content": SYSTEM}] + [{"role": h["role"], "content": str(h["content"])[:1500]}
                                                          for h in hist]
        payload = {"model": "gemma-4-31b", "messages": msgs, "stream": True, "max_tokens": 200, "temperature": 0.6,
                   "chat_template_kwargs": {"enable_thinking": False}}

        async def gen():
            try:
                async with httpx.AsyncClient(timeout=httpx.Timeout(300, connect=30), follow_redirects=True) as c:
                    async with c.stream("POST", llm_url() + "/v1/chat/completions", headers=hdr, json=payload) as r:
                        if r.status_code != 200:
                            yield json.dumps({"error": r.status_code}) + "\n"
                            return
                        async for line in r.aiter_lines():
                            if line.startswith("data: ") and line != "data: [DONE]":
                                d = json.loads(line[6:])
                                t = (d.get("choices") or [{}])[0].get("delta", {}).get("content")
                                if t:
                                    state["llm_ok_t"] = time.time()
                                    touch("llm")
                                    yield json.dumps({"t": t}) + "\n"
            except Exception as e:
                yield json.dumps({"error": type(e).__name__}) + "\n"

        return StreamingResponse(gen(), media_type="application/x-ndjson")

    async def _speak(body):
        spec = await cfg.get.aio("tts_fn")
        if not spec:
            raise HTTPException(503)
        a, f = spec["app"], spec["fn"]
        kw = {spec.get("text_arg", "text"): str(body.get("text", ""))[:600]}
        for src, dst in (spec.get("args") or {}).items():
            if body.get(src) not in (None, ""):
                kw[dst] = body[src]
        kw.update(spec.get("fixed") or {})
        if spec.get("cls"):
            fn = getattr(modal.Cls.from_name(a, spec["cls"])(), f)
        else:
            fn = modal.Function.from_name(a, f)

        async def gen():
            if spec.get("stream"):
                async for chunk in fn.remote_gen.aio(**kw):
                    yield chunk
            else:
                yield await fn.remote.aio(**kw)

        return StreamingResponse(gen(), media_type=spec.get("mime", "audio/mpeg"), headers={"Cache-Control": "no-store"})

    @api.post("/p/{k}/speak")
    async def speak(k: str, req: Request):
        ok(k)
        return await _speak(await req.json())

    @api.get("/p/{k}/speak")
    async def speak_get(k: str, text: str = "", gender: str = "m", mood: str = "", lang: str = "ar"):
        ok(k)  # GET so the audio element plays the stream as it arrives
        return await _speak({"text": text, "gender": gender, "mood": mood, "lang": lang})

    @api.get("/{rest:path}")
    async def nothing(rest: str):
        return JSONResponse({}, status_code=404)

    return api

