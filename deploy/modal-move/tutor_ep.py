"""The tutor model on the new workspace as a Modal Shared Endpoint (Model API, billed per token): pick DeepSeek V4.1 Flash 1017 (or the
closest DeepSeek in the library), create it once, make a proxy token (kept only in the Modal secret "tutor-llm-proxy", never printed),
then one short chat call. Prints names, hosts, HTTP codes and token counts only."""
import json, os, subprocess, sys, time, urllib.request, urllib.error

NAME = "deepseek-tutor"
WANT = ["deepseek-ai/DeepSeek-V4.1-Flash-1017", "deepseek-ai/DeepSeek-V4.1-Flash"]


def sh(*a, check=False):
    r = subprocess.run(["modal", *a], capture_output=True, text=True)
    if check and r.returncode:
        print("FAILED modal", a[:3], r.returncode, (r.stderr or r.stdout)[-400:]); sys.exit(1)
    return r


lib = sh("endpoint", "library", "--json").stdout
try:
    rows = json.loads(lib)
except Exception:
    rows = []
ds = [r for r in rows if "deepseek" in json.dumps(r).lower() and r.get("shared")]
print("LIBRARY_DEEPSEEK", json.dumps(ds)[:1500])
ids = [r.get("base_model_repo_id") or r.get("model") or r.get("id") or r.get("Model") or r.get("repo_id") for r in ds]
model = next((m for m in WANT if m in ids), None) or (ids[0] if ids else WANT[0])
print("MODEL", model)
# the proxy token: created once, straight into a Modal secret
if "tutor-llm-proxy" not in sh("secret", "list", "--json").stdout:
    t = json.loads(sh("workspace", "proxy-tokens", "create", "--name", "lms-test-tutor", "--json", check=True).stdout)
    tid = t.get("token_id") or t.get("id") or t.get("Token ID")
    tsec = t.get("token_secret") or t.get("secret") or t.get("Token Secret")
    vals = [v for v in (t.values() if isinstance(t, dict) else []) if isinstance(v, str)]
    tid = tid if str(tid).startswith("wk-") else next((v for v in vals if v.startswith("wk-")), None)
    tsec = tsec if str(tsec).startswith("ws-") else next((v for v in vals if v.startswith("ws-")), None)
    if not (tid and tsec):
        print("proxy token output not understood; keys:", sorted(t) if isinstance(t, dict) else type(t).__name__); sys.exit(1)
    print("::add-mask::" + str(tsec), flush=True)
    sh("secret", "create", "tutor-llm-proxy", "--force", f"MODAL_PROXY_TOKEN={tid}.{tsec}", check=True)
    print("proxy token made, kept in secret tutor-llm-proxy (keys:", sorted(t)[:6], ")")
    os.environ["PT"] = f"{tid}.{tsec}"
else:
    print("secret tutor-llm-proxy exists: no new token; the call check is skipped here")

# the token must be allowed into the environment the endpoint lives in ("main")
tl = sh("workspace", "proxy-tokens", "list", "--json").stdout
try:
    toks = json.loads(tl)
except Exception:
    toks = []
for t_ in toks if isinstance(toks, list) else []:
    if "lms-test-tutor" in json.dumps(t_):
        tid_ = next((v for v in t_.values() if isinstance(v, str) and v.startswith("wk-")), None)
        r = sh("workspace", "proxy-tokens", "allow", str(tid_), "main")
        print("ALLOW rc", r.returncode, (r.stdout + r.stderr)[-200:].replace(str(tid_), "wk-…"))
print("TOKENS", len(toks) if isinstance(toks, list) else "?", "listed; fields", sorted(toks[0]) if isinstance(toks, list) and toks else "")
have = sh("endpoint", "list", "--json").stdout
print("ENDPOINTS_BEFORE", have[:600])
if NAME not in have:
    r = sh("endpoint", "create", "--shared", "--name", NAME, "--model", model)
    print("CREATE rc", r.returncode, (r.stdout + r.stderr)[-600:])
info = json.loads(sh("endpoint", "info", NAME, "--json", check=True).stdout)
print("INFO", json.dumps({k: v for k, v in info.items() if "token" not in k.lower() and "secret" not in k.lower()})[:800])
url = next((v for k, v in info.items() if isinstance(v, str) and v.startswith("https://")), "")
for k in ("url", "URL", "web_url", "base_url"):
    if isinstance(info.get(k), str):
        url = info[k]
url = url.rstrip("/")
print("EP_URL", url)
open("ep_url.txt", "w").write(url)

if "PT" not in os.environ:
    sys.exit(0)
H = {"Authorization": "Bearer " + os.environ["PT"], "Content-Type": "application/json"}


def req(path, body=None):
    q = urllib.request.Request(url + path, data=None if body is None else json.dumps(body).encode(), headers=H,
                               method="GET" if body is None else "POST")
    t = time.time()
    try:
        with urllib.request.urlopen(q, timeout=120) as r:
            return r.status, json.loads(r.read()), round(time.time() - t, 2)
    except urllib.error.HTTPError as e:
        return e.code, {"err": e.read()[:300].decode(errors="replace")}, round(time.time() - t, 2)


c, m, s = req("/v1/models")
print("MODELS", c, json.dumps(m)[:400])
mid = (m.get("data") or [{}])[0].get("id") if c == 200 else model
c, r, s = req("/v1/chat/completions", {"model": mid, "max_tokens": 40, "messages": [
    {"role": "user", "content": "Reply with one short sentence: what is 7 times 8?"}]})
txt = ((r.get("choices") or [{}])[0].get("message") or {}).get("content") if c == 200 else None
print("CHAT", c, "model", mid, "secs", s, "usage", r.get("usage"), "reply", (txt or "")[:120], r.get("err", ""))
print("TUTOR_EP_RESULT", "ok" if c == 200 and txt else "FAILED")
