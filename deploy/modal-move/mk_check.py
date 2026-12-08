"""One real Mishkat grading call on the new workspace (cold start waited for). Prints HTTP codes, version, levels, timing; no token."""
import json, os, sys, time, urllib.request, urllib.error

URL, TOK = os.environ["MK_URL"].rstrip("/"), os.environ["MK_TOKEN"]


def call(path, body=None, auth=True, timeout=600):
    req = urllib.request.Request(URL + path, data=None if body is None else json.dumps(body).encode(),
                                 method="GET" if body is None else "POST",
                                 headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + TOK} if auth else {})})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}"), round(time.time() - t, 1)
    except urllib.error.HTTPError as e:
        return e.code, {}, round(time.time() - t, 1)
    except Exception as e:  # noqa: BLE001  (a cold start can outlast the read timeout)
        return 0, {"err": type(e).__name__}, round(time.time() - t, 1)


print("MK no token /grade:", call("/grade", {}, auth=False, timeout=120)[0])
print("MK warm:", call("/warm", {}, timeout=60)[0])
t0 = time.time()
while True:
    c, b, s = call("/health", timeout=120)
    if c == 200 and b.get("ok") and b.get("loadSec") is not None or time.time() - t0 > 1200:
        break
    time.sleep(10)
print("MK health:", c, b, "after", round(time.time() - t0), "s")
req = {"lang": "en", "type": "short_answer", "subject": "science", "grade_level": 7,
       "question": "Explain why we see lightning before we hear thunder.",
       "model_answer": "Light travels much faster than sound, so the flash reaches us before the sound of thunder.",
       "rubric": [{"id": "c1", "title": "Scientific explanation", "levels": [
           {"points": 0, "descriptor": "No relevant explanation."},
           {"points": 1, "descriptor": "Mentions speed but not which is faster."},
           {"points": 2, "descriptor": "States that light travels faster than sound."}]}],
       "answer": "Because light is much faster than sound, so the light reaches our eyes first and the sound comes later."}
for _ in range(3):
    c, b, s = call("/grade", req, timeout=600)
    if c == 200:
        break
    print("MK grade try:", c, b, s)
print("MK grade:", c, json.dumps(b)[:600], f"{s} s")
ok = c == 200 and b.get("criteria") and b["criteria"][0].get("level") is not None
print("MK_RESULT", "ok" if ok else "FAILED")
sys.exit(0 if ok else 1)
