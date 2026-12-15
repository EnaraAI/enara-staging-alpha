"""anticheat-embed (anti-cheating track B, step 6): the embedding service for semantic_similarity on lms-test.

multilingual-e5-small at a pinned revision, on CPU, through research/anti-cheat/embed_core.py: the same model, text prefix, length
limit, mean pooling and normalisation as the accuracy test (docs/lms/ANTI_CHEAT_ACCURACY.md), so its thresholds hold. Scales to
zero (no container while idle); the model is baked into the image, so a cold start only loads it.

  POST /embed   {"texts": [str, ...]} (1..128 texts, each cut to 4,000 characters)
                -> {"model", "revision", "dim": 384, "count", "vectors": base64 of little-endian float32, count x dim}
  GET  /health  -> ok (no auth, no model call)

Auth: Bearer = HMAC-SHA256(key = MAINTENANCE_CI_TOKEN, "anticheat-embed/v1"), the same scheme as enara-voice / enara-listen; the
Modal secret "anticheat-embed-auth" holds it (set by .github/workflows/anticheat-embed.yml). Nothing from a request is logged or
stored: one line per request with the number of texts and the time taken.
"""
import pathlib

import modal

E5S = "intfloat/multilingual-e5-small"
E5S_REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3"  # embed_core.E5S_REVISION
# The shared embedding math, from the repository (only resolvable where the app is deployed from; in the container it is /root).
CORE = pathlib.Path(__file__).resolve().parents[3] / "research" / "anti-cheat" / "embed_core.py" if modal.is_local() else None


def _download():
    from huggingface_hub import snapshot_download
    snapshot_download(E5S, revision=E5S_REVISION, allow_patterns=["*.json", "*.safetensors", "*.model", "*.txt"])


image = (modal.Image.debian_slim(python_version="3.11")
         .pip_install("torch==2.5.1", index_url="https://download.pytorch.org/whl/cpu")
         .pip_install("transformers==4.46.3", "huggingface_hub==0.26.2", "numpy==1.26.4", "sentencepiece==0.2.0",
                      "fastapi[standard]==0.115.12")
         .env({"HF_HOME": "/models"})
         .run_function(_download)
         .env({"HF_HUB_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false"})
         )
if CORE is not None:
    image = image.add_local_file(str(CORE), "/root/embed_core.py")
app = modal.App("anticheat-embed", image=image)


# Frugal (owner, 15 Dec): CPU only, no warm container, one container at most, gone 60 s after the last request.
@app.function(cpu=1.0, memory=2048, min_containers=0, scaledown_window=60, timeout=300, max_containers=1,
              secrets=[modal.Secret.from_name("anticheat-embed-auth")])
@modal.concurrent(max_inputs=4)
@modal.asgi_app()
def web():
    import base64
    import hmac
    import os
    import sys
    import threading
    import time

    import numpy as np
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse

    sys.path.insert(0, "/root")
    from embed_core import Embedder

    api = FastAPI()
    want = os.environ.get("ANTICHEAT_EMBED_TOKEN", "").strip()
    emb = Embedder("e5s", revision=E5S_REVISION)
    lock = threading.Lock()  # one batch at a time per container (torch uses both cores)

    def ok(r: Request) -> bool:
        got = (r.headers.get("authorization") or "").removeprefix("Bearer ").strip()
        return bool(want) and bool(got) and hmac.compare_digest(got.encode(), want.encode())

    @api.get("/health")
    def health():
        return {"ok": True, "model": E5S, "revision": E5S_REVISION}

    @api.post("/embed")
    async def embed(r: Request):
        if not ok(r):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        try:
            body = await r.json()
        except Exception:  # noqa: BLE001
            return JSONResponse({"error": "bad json"}, status_code=400)
        texts = body.get("texts") if isinstance(body, dict) else None
        if not isinstance(texts, list) or not 1 <= len(texts) <= 128 or not all(isinstance(t, str) for t in texts):
            return JSONResponse({"error": "texts: 1 to 128 strings"}, status_code=400)
        texts = [t[:4000] for t in texts]
        t0 = time.time()
        with lock:
            v = emb.embed(texts)
        print("EMBED", len(texts), f"{time.time() - t0:.2f}s", flush=True)
        return {"model": E5S, "revision": E5S_REVISION, "dim": int(v.shape[1]), "count": int(v.shape[0]),
                "vectors": base64.b64encode(np.ascontiguousarray(v, dtype="<f4").tobytes()).decode()}

    return api
