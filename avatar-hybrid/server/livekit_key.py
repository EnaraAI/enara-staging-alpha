"""Copy the LiveKit API key of the existing /opt/stack LiveKit into a private file for the avatar service.

Owner approved (4 Dec). Reads only; changes nothing in /opt/stack. Never prints the key or the secret: only where
it was found, lengths, and the HTTP status of one read-only check call.
"""
import base64, hashlib, hmac, json, os, re, subprocess, sys, time, urllib.request

C = "stack-livekit-1"
URL = "https://live.84-13-140-120.sslip.io"


def sh(*a):
    return subprocess.run(a, capture_output=True, text=True).stdout


def pairs(text):  # "key: secret" lines
    out = []
    for ln in text.splitlines():
        m = re.match(r"^\s*([A-Za-z0-9_\-]+)\s*:\s*[\"']?([A-Za-z0-9_\-+/=]{8,})[\"']?\s*$", ln)
        if m:
            out.append((m.group(1), m.group(2)))
    return out


def yaml_keys(text):
    m = re.search(r"^keys:\s*\n((?:[ \t]+.*\n?)+)", text, re.M)
    return pairs(m.group(1)) if m else []


def host_read(info, cpath):
    best = None
    for mt in info.get("Mounts", []):
        d = mt.get("Destination", "")
        if cpath == d or cpath.startswith(d.rstrip("/") + "/"):
            if best is None or len(d) > len(best["Destination"]):
                best = mt
    if not best:
        return ""
    src = best["Source"] + cpath[len(best["Destination"]):]
    dn, bn = os.path.dirname(src) or "/", os.path.basename(src)
    return sh("docker", "run", "--rm", "-v", f"{dn}:/m:ro", "alpine:3", "cat", f"/m/{bn}")


def main():
    info = json.loads(sh("docker", "inspect", C))[0]
    env = dict(e.split("=", 1) for e in info["Config"].get("Env", []) if "=" in e)
    args = (info.get("Path") and [info["Path"]] or []) + (info.get("Args") or [])
    found, where = [], ""
    if env.get("LIVEKIT_KEYS"):
        found, where = pairs(env["LIVEKIT_KEYS"]), "env LIVEKIT_KEYS"
    if not found and env.get("LIVEKIT_API_KEY") and env.get("LIVEKIT_API_SECRET"):
        found, where = [(env["LIVEKIT_API_KEY"], env["LIVEKIT_API_SECRET"])], "env LIVEKIT_API_KEY"
    if not found and env.get("LIVEKIT_CONFIG"):
        found, where = yaml_keys(env["LIVEKIT_CONFIG"]), "env LIVEKIT_CONFIG"
    if not found:
        for i, a in enumerate(args):
            for flag, fn in (("--config", yaml_keys), ("--key-file", pairs)):
                p = a.split("=", 1)[1] if a.startswith(flag + "=") else (args[i + 1] if a == flag and i + 1 < len(args) else None)
                if p and not found:
                    found, where = fn(host_read(info, p)), f"file given by {flag}"
            if a == "--keys" and i + 1 < len(args) and not found:
                found, where = pairs(args[i + 1]), "argument --keys"
    if not found:
        print("NOT FOUND. env names:", sorted(env), "| arg flags:", [a.split("=")[0] for a in args if a.startswith("-")],
              "| mounts:", [m.get("Destination") for m in info.get("Mounts", [])])
        return 1
    key, sec = found[0]
    d = os.path.expanduser("~/avatar-secrets")
    os.makedirs(d, mode=0o700, exist_ok=True)
    os.chmod(d, 0o700)
    f = os.path.join(d, "livekit.env")
    fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as o:
        o.write(f"LIVEKIT_URL={URL.replace('https', 'wss')}\nLIVEKIT_API_KEY={key}\nLIVEKIT_API_SECRET={sec}\n")
    os.chmod(f, 0o600)
    print(f"found in: {where}; pairs: {len(found)}; key length {len(key)}; secret length {len(sec)}")
    print("saved:", f, oct(os.stat(f).st_mode & 0o777), "dir", oct(os.stat(d).st_mode & 0o777))

    b = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=")
    now = int(time.time())
    msg = b(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()) + b"." + b(json.dumps(
        {"iss": key, "nbf": now - 10, "exp": now + 60, "video": {"roomList": True}}).encode())
    tok = (msg + b"." + b(hmac.new(sec.encode(), msg, hashlib.sha256).digest())).decode()
    rq = urllib.request.Request(URL + "/twirp/livekit.RoomService/ListRooms", data=b"{}",
                                headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(rq, timeout=15) as r:
            print("check ListRooms: HTTP", r.status, "| rooms now:", len(json.loads(r.read()).get("rooms", [])))
    except urllib.error.HTTPError as e:
        print("check ListRooms: HTTP", e.code)
    return 0


try:
    sys.exit(main())
except Exception as e:  # never print values
    print("FAILED:", type(e).__name__)
    sys.exit(1)
