"""Read-only check of one Modal workspace (the token pair in MODAL_TOKEN_ID / _SECRET). $0: no deploy, no container start.
Prints the workspace name, apps, volumes (+ top-level sizes of the live paths), secret names, and the web addresses of the
live functions (looked up by name, so no GPU wakes). Never prints a token."""
import asyncio, json, os, subprocess, sys
import modal
from modal.config import _lookup_workspace, config

label = sys.argv[1]
if not os.environ.get("MODAL_TOKEN_ID"):
    print(f"[{label}] no token in this secret pair"); raise SystemExit(0)
try:
    ws = asyncio.run(_lookup_workspace(config.get("server_url"), os.environ["MODAL_TOKEN_ID"], os.environ["MODAL_TOKEN_SECRET"])).username
except Exception as e:  # noqa: BLE001
    print(f"[{label}] WORKSPACE lookup failed: {type(e).__name__}: {str(e)[:200]}"); raise SystemExit(0)
print(f"[{label}] WORKSPACE {ws}")


def cli(*a):
    r = subprocess.run(["modal", *a, "--json"], capture_output=True, text=True)
    try:
        return json.loads(r.stdout or "[]")
    except Exception:  # noqa: BLE001
        return {"error": (r.stderr or r.stdout)[-300:]}


apps = cli("app", "list")
if isinstance(apps, list):
    for a in apps:
        print(f"[{label}] APP {a.get('Description') or a.get('Name') or a.get('description')} | {a.get('State') or a.get('state')} | tasks {a.get('Tasks') or a.get('tasks')} | created {a.get('Created at') or a.get('created_at')}")
else:
    print(f"[{label}] APP_LIST_ERROR {apps}")
vols = cli("volume", "list")
names = []
if isinstance(vols, list):
    for v in vols:
        n = v.get("Name") or v.get("name"); names.append(n)
        print(f"[{label}] VOLUME {n} | created {v.get('Created at') or v.get('created_at')}")
else:
    print(f"[{label}] VOLUME_LIST_ERROR {vols}")
secs = cli("secret", "list")
print(f"[{label}] SECRETS", [s.get("Name") or s.get("name") for s in secs] if isinstance(secs, list) else secs)

# the paths the live services read (metadata only)
want = [("avatar-hybrid-work", "/mtft/ckpt"), ("avatar-hybrid-work", "/livebody"), ("avatar-hybrid-work", "/mt_trt"),
        ("avatar-hybrid-work", "/chars"), ("avatar-hybrid-work", "/voice/refs"), ("avatar-light-musetalk", "/"),
        ("enara-voice", "/lora"), ("mishkat-7b-ft", "/r3"), ("mishkat-7b-hf", "/"), ("stt-race-work", "/sets"),
        ("stt-egy-ckpt", "/"), ("stt-egy-data", "/")]
for vol, p in want:
    if vol not in names:
        print(f"[{label}] PATH {vol}:{p} MISSING (no such volume)"); continue
    try:
        ents = modal.Volume.from_name(vol).listdir(p, recursive=True)
        fs = [e for e in ents if "FILE" in str(e.type) or int(getattr(e.type, "value", 0) or 0) == 1]
        print(f"[{label}] PATH {vol}:{p} files {len(fs)} {sum(e.size for e in fs)/1e6:.0f} MB")
    except Exception as e:  # noqa: BLE001
        print(f"[{label}] PATH {vol}:{p} unreadable {type(e).__name__}: {str(e)[:120]}")

# web addresses by lookup (no container start)
fns = [("avatar-live-body", "speak", None), ("avatar-live-load4f", "speak", None), ("enara-listen", None, "Listen"),
       ("enara-listen", None, "ListenEn"), ("enara-voice", None, "Voice"), ("mishkat-allam", None, "Mishkat"),
       ("tutor-relay", "web", None), ("avatar-factory", "web", None), ("tutor-gemma", "serve", None)]
for app, fn, cls in fns:
    try:
        if cls:
            u = modal.Cls.from_name(app, cls)().web.get_web_url()
        elif fn:
            u = modal.Function.from_name(app, fn).get_web_url()
        print(f"[{label}] URL {app} {fn or cls or ''} {u}")
    except Exception as e:  # noqa: BLE001
        print(f"[{label}] URL {app} {fn or cls or ''} not found ({type(e).__name__})")
