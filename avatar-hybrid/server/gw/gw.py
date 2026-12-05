"""Avatar gateway (owner's server). Standard library only.

GET  /api/join   -> a LiveKit room name + a viewer token (subscribe only, 1 hour)
POST /api/speak  -> asks the GPU worker on Modal to speak in that room (it gets a short publish-only token);
                    optional character_id = a published factory character (default: the current teacher);
                    per sentence (clip "avx[:expr]") optional gesture = listen|explain|emphasis|count|point|ask|praise|
                    encourage (missing/unknown = explain); "body": true on "avs" uses the half-body test worker
POST /api/speak  with audio (6 Dec, the live tutor contract): {room, seq, audio_b64, audio_mime, gesture?, text?, final?}
                    + Authorization: Bearer <AVATAR_FACTORY_TOKEN> -> the worker plays that audio in seq order
                    -> {ok, seq, duration_s, queue_depth}
POST /api/interrupt {room} + the same bearer -> drop queued sentences, stop the current one, listen
"avs" may carry "aspect": the page panel's w/h (0.5-2.0), the stream is cut / padded to it (logo after the cut)
                    up to 3 lessons at once per worker app (one GPU container each); a 4th "avs" gets 503 "all 3
                    teachers are busy" (never queued); a room that already has its teacher gets ok + "already"
Limits are per room (sentences 1500/h, GPU starts 10/h) plus the global GPU-start cap (40/h).
GET  /api/health -> ok
The LiveKit key stays here (env from ~/avatar-secrets/livekit.env); only short-lived tokens leave. The bearer is not
checked here (this server has no copy): it is passed to the Modal worker, which compares it with the Modal secret
avatar-factory-auth, and a mismatch comes back as 401. It is never logged.
"""
import base64, hashlib, hmac, http.client, json, os, re, secrets, ssl, threading, time, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

KEY, SEC, URL = os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"], os.environ["LIVEKIT_URL"]
WORKER = os.environ.get("AVATAR_WORKER_URL", "")
WORKER_BODY = os.environ.get("AVATAR_WORKER_BODY_URL", "")  # the half-body test worker (sessions that ask "body": true)
GESTURES = {"listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"}
BODY_DEFAULT = os.environ.get("AVATAR_BODY_DEFAULT", "0") == "1"  # 6 Dec owner: half-body for everyone ("body": false = head)
WORKER_LOAD = os.environ.get("AVATAR_WORKER_LOAD_URL", "")  # card-load test app (sessions that ask "load": true + bearer)
_room_worker = {}
MAX_SPEAKS_HOUR = int(os.environ.get("AVATAR_MAX_SPEAKS_HOUR", "40"))  # GPU starts, all rooms (cost cap, test link)
ROOM_STARTS_HOUR = 10    # GPU starts per room per hour (a lesson needs one; reconnects need a few)
ROOM_SAYS_HOUR = 1500    # sentences / interrupts per room per hour (a 1 h lesson: about 900 sentences at most)
# 6 Dec owner: up to 3 lessons at once. Limits are per room (one busy lesson never blocks another); the worker
# answers 503 when all its teachers are busy instead of queueing a lesson behind a running one.
_lock, _speaks, _says, _rooms = threading.Lock(), [], {}, {}
_starts = {}
MAX_BODY = 3_200_000  # 2 MB of audio as base64 + the JSON around it
MIMES = {"audio/wav": "audio/wav", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/mpeg": "audio/mpeg",
         "audio/mp3": "audio/mpeg"}
_pool, _pool_lock, _ctx = {}, threading.Lock(), ssl.create_default_context()


def post(url, data, timeout=20):
    """POST JSON over a kept-alive connection (one TLS handshake per connection, not per sentence: the worker is
    across the world). A reused connection the far side has closed is retried once on a new one."""
    u = urllib.parse.urlsplit(url)
    key = (u.scheme, u.netloc)
    for attempt in (0, 1):
        with _pool_lock:
            lst = _pool.setdefault(key, [])
            c = lst.pop() if lst else None
        fresh = c is None
        if fresh:
            c = (http.client.HTTPSConnection(u.netloc, timeout=timeout, context=_ctx) if u.scheme == "https"
                 else http.client.HTTPConnection(u.netloc, timeout=timeout))
        try:
            c.request("POST", u.path or "/", body=data, headers={"Content-Type": "application/json"})
            r = c.getresponse()
            out = (r.status, r.read())
        except TimeoutError:
            c.close()
            raise
        except (http.client.HTTPException, OSError):
            c.close()
            if fresh or attempt:
                raise
            continue
        with _pool_lock:
            if not r.will_close and len(_pool[key]) < 8:
                _pool[key].append(c)
            else:
                c.close()
        return out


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
        intr = self.path.startswith("/api/interrupt")
        if not (intr or self.path.startswith("/api/speak")):
            return self._out(404, {"ok": False})
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = -1
        if not 0 <= n <= MAX_BODY:
            self.close_connection = True
            return self._out(413, {"ok": False, "why": "body too large (audio max 2 MB)"})
        try:
            req = json.loads(self.rfile.read(n) or b"{}")
            assert isinstance(req, dict)
        except Exception:
            return self._out(400, {"ok": False, "why": "bad json"})
        h = self.headers.get("Authorization") or ""
        bearer = h[7:].strip() if h[:7].lower() == "bearer " else ""
        live = intr or "audio_b64" in req  # the live tutor's calls: the bearer is required
        if live and not bearer:
            return self._out(401, {"ok": False, "why": "unauthorized"})
        room = str(req.get("room", ""))
        if not re.fullmatch(r"av-[0-9a-f]{12}", room) or room not in _rooms:
            return self._out(400, {"ok": False, "why": "unknown room"})
        if not WORKER:
            return self._out(503, {"ok": False, "why": "worker not connected yet"})
        clip = "avi" if intr else "avq" if live else str(req.get("clip", "1"))[:16]
        cid = str(req.get("character_id") or "")
        if cid and not re.fullmatch(r"c_[0-9a-f]{12}", cid):  # a factory character (the worker checks it is published)
            return self._out(400, {"ok": False, "why": "bad character_id"})
        say = clip.startswith(("avx", "avq", "avi"))  # inside a running session: no new GPU, a separate larger limit
        load = clip == "avs" and req.get("load") is True and bool(WORKER_LOAD)
        if load and not bearer:  # the card-load test: bearer only, never from the public page
            return self._out(401, {"ok": False, "why": "unauthorized"})
        with _lock:
            now = time.time()
            for d in (_says, _starts):  # forget rooms quiet for an hour
                for k in [k for k, v in d.items() if not v or now - v[-1] > 3600]:
                    del d[k]
            if say:
                lst = _says.setdefault(room, [])
                lst[:] = [t for t in lst if now - t < 3600]
                if len(lst) >= ROOM_SAYS_HOUR:
                    return self._out(429, {"ok": False, "why": "hourly limit for this room reached"})
                lst.append(now)
            else:
                _speaks[:] = [t for t in _speaks if now - t < 3600]
                lst = _starts.setdefault(room, [])
                lst[:] = [t for t in lst if now - t < 3600]
                if len(lst) >= ROOM_STARTS_HOUR or (not load and len(_speaks) >= MAX_SPEAKS_HOUR):
                    return self._out(429, {"ok": False, "why": "hourly test limit reached"})
                lst.append(now)
                if not load:  # the load test's starts all go to one capped card (max_containers=1)
                    _speaks.append(now)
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
        if clip == "avq":  # one sentence of the tutor's own TTS audio
            try:
                extra["seq"] = int(req.get("seq"))
            except (TypeError, ValueError):
                return self._out(400, {"ok": False, "why": "bad seq"})
            mime = MIMES.get(str(req.get("audio_mime") or "audio/wav").lower())
            a64 = req.get("audio_b64")
            if not mime or not isinstance(a64, str) or not a64:
                return self._out(400, {"ok": False, "why": "audio_b64 + audio_mime audio/wav | audio/mpeg"})
            if len(a64) > 2_800_000:  # 2 MB of audio as base64 (+ a little slack)
                return self._out(413, {"ok": False, "why": "audio over 2 MB"})
            g = str(req.get("gesture") or "").lower()[:16]
            extra.update(audio_b64=a64, audio_mime=mime, final=req.get("final") is True, text=str(req.get("text") or "")[:500],
                         **({"gesture": g} if g in GESTURES else {}))
        if clip == "avs":
            _room_worker[room] = (WORKER_LOAD if load else
                                  WORKER_BODY if ((req.get("body") is True or (BODY_DEFAULT and req.get("body") is None))
                                                  and WORKER_BODY) else WORKER)
            try:  # smart screen: the page panel's w/h (0.5-2.0); the worker cuts / pads the stream to it
                a_ = float(req.get("aspect") or 0)
                if 0.5 <= a_ <= 2.0:
                    extra["aspect"] = round(a_, 4)
            except (TypeError, ValueError):
                pass
        worker = _room_worker.get(room, WORKER)
        body = json.dumps({"url": URL, "room": room, "token": token("teacher", room, 300, True),
                           "clip": clip, **({"character_id": cid} if cid else {}), **({"auth": bearer} if bearer else {}),
                           **extra}).encode()
        tw = time.time()
        try:
            st, raw = post(worker, body)
            w = json.loads(raw or b"{}") if st == 200 else {"ok": False, "why": f"worker HTTP {st}"}
        except Exception as e:
            return self._out(502, {"ok": False, "why": "worker: " + type(e).__name__})
        if clip in ("avq", "avi"):  # the contract's own response, as the worker gives it
            code = int(w.pop("http", 200 if w.get("ok") else 502))
            w["gw_ms"] = round((time.time() - tw) * 1000)  # this server -> the worker and back (diagnostics)
            return self._out(code, w)
        if clip == "avs" and "http" in w:  # 503: all teachers busy (the page can say so / try later)
            return self._out(int(w.pop("http")), {"ok": False, "why": w.get("why", "worker"), "worker": w})
        return self._out(200, {"ok": True, "worker": w})

    def log_message(self, fmt, *a):  # no query strings or tokens in logs
        print(self.command, self.path.split("?")[0], a[1] if len(a) > 1 else "", flush=True)


ThreadingHTTPServer((os.environ.get("AVATAR_BIND", "127.0.0.1"), 8787), H).serve_forever()
