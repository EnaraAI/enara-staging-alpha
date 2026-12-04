"""End-to-end check from the server: join -> speak -> watch the room until the teacher publishes. Prints no secret."""
import base64, hashlib, hmac, json, os, sys, time, urllib.request

CLIP = sys.argv[1] if len(sys.argv) > 1 else "1"
WAIT = float(sys.argv[2]) if len(sys.argv) > 2 else 75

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


j = json.load(urllib.request.urlopen(SITE + "/api/join", timeout=15))
room = j["room"]
t0 = time.time()
code, r = post(SITE + "/api/speak", {"room": room, "clip": CLIP})
print(f"speak: HTTP {code} {{'ok': {r.get('ok')}, 'why': {r.get('why')!r}, 'worker': {r.get('worker')}}} after {time.time() - t0:.2f}s")
seen, gone = None, None
while time.time() - t0 < WAIT:
    c, p = post(LK + "/twirp/livekit.RoomService/ListParticipants", {"room": room}, admin(room))
    ps = [(x.get("identity"), len(x.get("tracks", []))) for x in p.get("participants", [])]
    if seen is None and any(i == "teacher" and n >= 2 for i, n in ps):
        seen = time.time() - t0
        print(f"teacher publishing {ps} at {seen:.2f}s after the speak request")
    if seen is not None and not any(i == "teacher" for i, n in ps):
        gone = time.time() - t0
        print(f"teacher left at {gone:.2f}s (on air about {gone - seen:.1f}s)")
        break
    time.sleep(0.25)
if seen is None:
    print("teacher never appeared; last answer:", c, ps)
