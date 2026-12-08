"""tutor-relay (8 Dec 2026, Modal move): the lms-test tutor model's address on the second Modal workspace.

The tutor model is a Modal Shared Endpoint (Model API, DeepSeek V4.1 Flash 1017, billed per token). It takes a Modal proxy token,
which Modal makes and only shows once, so it cannot be derived and would have to be set by hand on the LMS server. This small CPU
relay takes the LMS server's derived key instead (HMAC-SHA256(key = MAINTENANCE_CI_TOKEN, "tutor-llm/v1"), the same scheme as
enara-voice / enara-listen) and forwards OpenAI-style requests to the endpoint with the proxy token from the Modal secret
"tutor-llm-proxy". Scale to zero (no container while idle).

  GET  /v1/models              -> the one model, under TUTOR_MODEL (the name the LMS sends)
  POST /v1/chat/completions    -> forwarded (streamed when asked); "model" is replaced by the endpoint's own model id
  GET  /health                 -> ok (no auth, no upstream call)

Nothing from a request is logged (no prompt, no reply, no key). One line per request: the Cairo day's running count of requests
and tokens (from the reply's usage when the endpoint sends it), also kept in the Modal Dict "tutor-relay-usage" by day.
Deploy env: RELAY_UPSTREAM (the endpoint's https URL), RELAY_UPSTREAM_MODEL (its model id), RELAY_MODEL (the name the LMS uses).
"""
import os

import modal

UPSTREAM = os.environ.get("RELAY_UPSTREAM", "").rstrip("/")
UPSTREAM_MODEL = os.environ.get("RELAY_UPSTREAM_MODEL", "")
MODEL = os.environ.get("RELAY_MODEL", "deepseek-ai/DeepSeek-V4.1-Flash-1017")

image = (modal.Image.debian_slim(python_version="3.11")
         .pip_install("fastapi[standard]==0.115.12", "httpx==0.28.1")
         .env({"RELAY_UPSTREAM": UPSTREAM, "RELAY_UPSTREAM_MODEL": UPSTREAM_MODEL, "RELAY_MODEL": MODEL}))
app = modal.App("tutor-relay", image=image)
usage = modal.Dict.from_name("tutor-relay-usage", create_if_missing=True)


@app.function(cpu=0.25, memory=512, min_containers=0, scaledown_window=300, timeout=600, max_containers=3,
              secrets=[modal.Secret.from_name("tutor-llm-proxy"), modal.Secret.from_name("tutor-relay-auth")])
@modal.concurrent(max_inputs=64)
@modal.asgi_app()
def web():
    import datetime
    import hmac
    import json

    import httpx
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse, Response, StreamingResponse

    api = FastAPI()
    want = os.environ.get("TUTOR_RELAY_TOKEN", "").strip()
    up_h = {"Authorization": "Bearer " + os.environ.get("MODAL_PROXY_TOKEN", "").strip(), "Content-Type": "application/json"}
    client = httpx.AsyncClient(timeout=httpx.Timeout(300.0, connect=20.0))

    found = {"model": UPSTREAM_MODEL}

    async def upstream_model() -> str:  # the endpoint's own model id (its /v1/models), once per container
        if not found["model"]:
            try:
                j = (await client.get(UPSTREAM + "/v1/models", headers=up_h)).json()
                found["model"] = (j.get("data") or [{}])[0].get("id") or ""
            except Exception:  # noqa: BLE001
                pass
        return found["model"]

    def ok(r: Request) -> bool:
        got = (r.headers.get("authorization") or "").removeprefix("Bearer ").strip()
        return bool(want) and bool(got) and hmac.compare_digest(got.encode(), want.encode())

    async def count(prompt: int = 0, completion: int = 0, status: int = 200):
        day = (datetime.datetime.utcnow() + datetime.timedelta(hours=2)).strftime("%Y-%m-%d")  # Cairo (UTC+2)
        try:
            d = (await usage.get.aio(day)) or {"requests": 0, "errors": 0, "prompt_tokens": 0, "completion_tokens": 0}
            d["requests"] += 1
            d["errors"] += 0 if status < 400 else 1
            d["prompt_tokens"] += int(prompt or 0)
            d["completion_tokens"] += int(completion or 0)
            await usage.put.aio(day, d)
        except Exception:  # noqa: BLE001  (the counter never fails a request)
            d = {"requests": "?"}
        print("TUTOR_RELAY_DAY", day, json.dumps(d), "last", status, flush=True)

    @api.get("/health")
    async def health():
        return {"ok": True, "model": MODEL}

    @api.get("/upstream")
    async def upstream(r: Request):  # the endpoint answers with this workspace's proxy token (codes and model id only)
        if not ok(r):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        st = (await client.get(UPSTREAM + "/v1/models", headers=up_h)).status_code
        return {"upstream_models_http": st, "upstream_model": await upstream_model(), "host": UPSTREAM.split("//")[-1]}

    @api.get("/v1/models")
    async def models(r: Request):
        if not ok(r):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        return {"object": "list", "data": [{"id": MODEL, "object": "model", "owned_by": "enara"}]}

    @api.post("/v1/chat/completions")
    async def chat(r: Request):
        if not ok(r):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        try:
            body = await r.json()
        except Exception:  # noqa: BLE001
            return JSONResponse({"error": "bad json"}, status_code=400)
        body["model"] = (await upstream_model()) or body.get("model")
        url = UPSTREAM + "/v1/chat/completions"
        if not body.get("stream"):
            up = await client.post(url, headers=up_h, json=body)
            u = {}
            try:
                j = up.json()
                if isinstance(j, dict):
                    if j.get("model"):
                        j["model"] = MODEL
                    u = j.get("usage") or {}
                content = json.dumps(j).encode()
            except Exception:  # noqa: BLE001
                content = up.content
            await count(u.get("prompt_tokens"), u.get("completion_tokens"), up.status_code)
            return Response(content, status_code=up.status_code, media_type="application/json")

        req = client.build_request("POST", url, headers=up_h, json=body)
        up = await client.send(req, stream=True)
        if up.status_code >= 400:
            data = await up.aread()
            await up.aclose()
            await count(status=up.status_code)
            return Response(data, status_code=up.status_code, media_type="application/json")

        async def gen():
            tail = b""
            try:
                async for chunk in up.aiter_raw():  # passed through unchanged
                    tail = (tail + chunk)[-8192:]
                    yield chunk
            finally:
                await up.aclose()
                u = {}
                for ln in tail.decode(errors="replace").splitlines():  # the usage chunk, when the endpoint sends one
                    if ln.startswith("data: {") and '"usage"' in ln:
                        try:
                            u = json.loads(ln[6:]).get("usage") or u
                        except Exception:  # noqa: BLE001
                            pass
                await count((u or {}).get("prompt_tokens"), (u or {}).get("completion_tokens"), up.status_code)

        return StreamingResponse(gen(), status_code=up.status_code, media_type="text/event-stream")

    return api
