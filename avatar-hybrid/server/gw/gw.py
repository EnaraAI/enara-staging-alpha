"""Avatar gateway (owner's server). Standard library only.

GET  /api/join   -> a LiveKit room name + a viewer token (subscribe only, 1 hour)
POST /api/speak  -> asks the GPU worker on Modal to speak in that room (it gets a short publish-only token);
                    optional character_id = a published factory character (default: the current teacher);
                    per sentence (clip "avx[:expr]") optional gesture = listen|explain|emphasis|count|point|ask|praise|
                    encourage (missing/unknown = explain); "body": true on "avs" uses the half-body test worker
GET  /api/health -> ok
The LiveKit key stays here (env from ~/avatar-secrets/livekit.env); only short-lived tokens leave.
"""
import base64, hashlib, hmac, json, os, re, secrets, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

KEY, SEC, URL = os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"], os.environ["LIVEKIT_URL"]
WORKER = os.environ.get("AVATAR_WORKER_URL", "")
WORKER_BODY = os.environ.get("AVATAR_WORKER_BODY_URL", "")  # the half-body test worker (sessions that ask "body": true)
GESTURES = {"listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"}
_room_worker = {}
MAX_SPEAKS_HOUR = int(os.environ.get("AVATAR_MAX_SPEAKS_HOUR", "40"))  # cost cap for the open test link
_lock, _speaks, _says, _rooms = threading.Lock(), [], [], {}


def _b(x):
    return base64.urlsafe_b64encode(x).rstrip(b"=")


def token(identity, room, ttl, publish):
    now = int(time.time())
    grant = {"room": room, "roomJoin": True, "canSubscribe": not publish, "canPublish": publish,
             "canPublishData": True}
    msg = _b(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()) + b"." + _b(json.dumps(
        {"iss": KEY, "sub": identity, "nbf": now - 10, "exp": now + ttl, "video": grant}).encode())
    return (msg + b"." + _b(hmac.new(SEC.encode(), msg, hashlib.sha256).digest())).decode()


class H(BaseHTTPRequestHandler):
    def _out(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/api/health"):
            return self._out(200, {"ok": True, "worker": bool(WORKER)})
        if self.path.startswith("/api/join"):
            room = "av-" + secrets.token_hex(6)
            with _lock:
                now = time.time()
                for k in [k for k, v in _rooms.items() if now - v > 3600]:
                    del _rooms[k]
                _rooms[room] = now
            return self._out(200, {"url": URL, "room": room, "token": token("student-" + secrets.token_hex(3), room, 3600, False)})
        self._out(404, {"ok": False})

    def do_POST(self):
        if not self.path.startswith("/api/speak"):
            return self._out(404, {"ok": False})
        try:
            req = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 4096)) or b"{}")
        except Exception:
            return self._out(400, {"ok": False, "why": "bad json"})
        room = str(req.get("room", ""))
        if not re.fullmatch(r"av-[0-9a-f]{12}", room) or room not in _rooms:
            return self._out(400, {"ok": False, "why": "unknown room"})
        if not WORKER:
            return self._out(503, {"ok": False, "why": "worker not connected yet"})
        clip = str(req.get("clip", "1"))[:16]
        cid = str(req.get("character_id") or "")
        if cid and not re.fullmatch(r"c_[0-9a-f]{12}", cid):  # a factory character (the worker checks it is published)
            return self._out(400, {"ok": False, "why": "bad character_id"})
        say = clip.startswith("avx")  # a sentence inside a running session: no new GPU, so a separate, larger limit
        with _lock:
            now = time.time()
            lst, cap = (_says, 600) if say else (_speaks, MAX_SPEAKS_HOUR)
            lst[:] = [t for t in lst if now - t < 3600]
            if len(lst) >= cap:
                return self._out(429, {"ok": False, "why": "hourly test limit reached"})
            lst.append(now)
        extra = {}
        if say:  # per sentence: the gesture (unknown or missing = explain, decided by the worker) + optional length
            g = str(req.get("gesture") or "").lower()[:16]
            if g in GESTURES:
                extra["gesture"] = g
            try:
                if req.get("secs") is not None:
                    extra["secs"] = min(8.0, max(1.0, float(req["secs"])))
            except (TypeError, ValueError):
                pass
        if clip == "avs":
            _room_worker[room] = WORKER_BODY if (req.get("body") is True and WORKER_BODY) else WORKER
        worker = _room_worker.get(room, WORKER)
        body = json.dumps({"url": URL, "room": room, "token": token("teacher", room, 300, True),
                           "clip": clip, **({"character_id": cid} if cid else {}), **extra}).encode()
        try:
            rq = urllib.request.Request(worker, data=body, headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(rq, timeout=20) as r:
                return self._out(200, {"ok": True, "worker": json.loads(r.read() or b"{}")})
        except Exception as e:
            return self._out(502, {"ok": False, "why": "worker: " + type(e).__name__})

    def log_message(self, fmt, *a):  # no query strings or tokens in logs
        print(self.command, self.path.split("?")[0], a[1] if len(a) > 1 else "", flush=True)


ThreadingHTTPServer((os.environ.get("AVATAR_BIND", "127.0.0.1"), 8787), H).serve_forever()
