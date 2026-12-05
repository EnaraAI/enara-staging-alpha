"""Session test from the server: join, start the session, wait for the teacher, two sentences, stop. No secret printed."""
import base64, hashlib, hmac, json, os, sys, time, urllib.request

env = dict(l.strip().split("=", 1) for l in open(os.path.expanduser("~/avatar-secrets/livekit.env")) if "=" in l)
SITE, LK = "https://avatar.84-13-140-120.sslip.io", "https://live.84-13-140-120.sslip.io"
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=")


def admin(room):
    now = int(time.time())
    m = b(b'{"alg":"HS256","typ":"JWT"}') + b"." + b(json.dumps({"iss": env["LIVEKIT_API_KEY"], "nbf": now - 10,
        "exp": now + 120, "video": {"roomAdmin": True, "room": room}}).encode())
    return (m + b"." + b(hmac.new(env["LIVEKIT_API_SECRET"].encode(), m, hashlib.sha256).digest())).decode()


def post(url, obj, tok=None):
    h = {"Content-Type": "application/json"}
    if tok:
        h["Authorization"] = "Bearer " + tok
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=json.dumps(obj).encode(), headers=h), timeout=30) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, {}


def teacher(room):
    c, p = post(LK + "/twirp/livekit.RoomService/ListParticipants", {"room": room}, admin(room))
    return [(x.get("identity"), len(x.get("tracks", []))) for x in p.get("participants", [])]


def say(room, clip):
    code, r = post(SITE + "/api/speak", {"room": room, "clip": clip})
    return f"{clip}: HTTP {code} ok={r.get('ok')} why={r.get('why')!r} worker={r.get('worker')}"


CHAR = os.environ.get("AV_CHAR") or json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                                                                   "run.json"))).get("server", {}).get("character_id", "")
room = json.load(urllib.request.urlopen(SITE + "/api/join", timeout=15))["room"]
t0 = time.time()
code, r0 = post(SITE + "/api/speak", {"room": room, "clip": "avs", **({"character_id": CHAR} if CHAR else {})})
print(f"avs ({CHAR or 'default teacher'}): HTTP {code} ok={r0.get('ok')} why={r0.get('why')!r} worker={r0.get('worker')}",
      flush=True)
while time.time() - t0 < 420:
    ps = teacher(room)
    if any(i == "teacher" and n >= 2 for i, n in ps):
        print(f"teacher in the room with 2 tracks after {time.time() - t0:.1f}s", flush=True)
        break
    time.sleep(1)
else:
    print("teacher never came", ps)
    sys.exit(0)
time.sleep(4)
for clip in ("avx:praise", "avx:focus"):
    print(say(room, clip), "| teacher:", teacher(room), flush=True)
    time.sleep(11)
print(say(room, "avx:stop"), flush=True)
time.sleep(4)
print("after stop:", teacher(room))
