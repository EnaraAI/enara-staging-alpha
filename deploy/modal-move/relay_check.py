"""tutor-relay on the new workspace: health, the upstream reachable, one plain and one streamed chat call. Codes, sizes, tokens only."""
import json, os, sys, time, urllib.request, urllib.error

URL, TOK = os.environ["RELAY_URL"].rstrip("/"), os.environ["RELAY_TOKEN"]


def call(path, body=None, auth=True, raw=False):
    q = urllib.request.Request(URL + path, data=None if body is None else json.dumps(body).encode(), method="GET" if body is None else "POST",
                               headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + TOK} if auth else {})})
    t = time.time()
    try:
        with urllib.request.urlopen(q, timeout=180) as r:
            d = r.read()
            return r.status, (d if raw else json.loads(d or b"{}")), round(time.time() - t, 2)
    except urllib.error.HTTPError as e:
        return e.code, e.read()[:300].decode(errors="replace"), round(time.time() - t, 2)


print("RELAY health", call("/health", auth=False))
print("RELAY no key", call("/v1/models", auth=False)[0])
print("RELAY upstream", call("/upstream"))
print("RELAY models", call("/v1/models"))
msg = [{"role": "system", "content": "You are a friendly tutor. Answer in one short sentence."},
       {"role": "user", "content": "What is 7 times 8?"}]
c, r, s = call("/v1/chat/completions", {"model": "deepseek-ai/DeepSeek-V4.1-Flash-1017", "max_tokens": 60, "messages": msg})
txt = ((r.get("choices") or [{}])[0].get("message") or {}).get("content") if isinstance(r, dict) else None
print("RELAY chat", c, s, "s", "usage", r.get("usage") if isinstance(r, dict) else r, "reply", (txt or "")[:100])
for attempt in range(3):
    time.sleep(3 + 5 * attempt)
    c2, r2, s2 = call("/v1/chat/completions", {"model": "deepseek-ai/DeepSeek-V4.1-Flash-1017", "max_tokens": 60, "stream": True, "messages": msg}, raw=True)
    print("RELAY stream try", attempt + 1, c2, (r2 if c2 != 200 else "")[:300])
    if c2 == 200:
        break
ev = [l for l in (r2.decode(errors="replace") if isinstance(r2, bytes) else str(r2)).splitlines() if l.startswith("data:")]
print("RELAY stream", c2, s2, "s", len(ev), "events, last", ev[-1][:60] if ev else "")
ok = c == 200 and bool(txt) and c2 == 200 and len(ev) > 2
print("RELAY_RESULT", "ok" if ok else "FAILED")
sys.exit(0 if ok else 1)
