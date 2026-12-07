"""GitHub job side of the light avatar scout: calls the deployed test app avatar-light-scout.
usage: avlight_call.py cpucheck <out> | info <out> | level <n> <secs> <cap_usd> <out>
Exit 0 = done / level passes, 1 = the level fails, 2 = the budget stops it, 5 = boot error."""
import json
import os
import sys
from pathlib import Path

import modal

APP = os.environ.get("AVL_APP", "avatar-light-scout")
cmd, out = sys.argv[1], Path(sys.argv[-1])
out.mkdir(parents=True, exist_ok=True)
if cmd == "cpucheck":
    r = modal.Function.from_name(APP, "cpu_check").remote()
    (out / "cpucheck.json").write_text(json.dumps(r, indent=1))
    print("AVL_CPUCHECK_RESULT " + json.dumps(r))
    raise SystemExit(1 if r.get("error") else 0)
C = modal.Cls.from_name(APP, "Light")()
if cmd == "info":
    r = C.info.remote()
    jpg = r.pop("_jpg", b"")
    if jpg:
        (out / "gpu_still_zoom.jpg").write_bytes(jpg)
    (out / "info.json").write_text(json.dumps(r, indent=1))
    print("AVL_INFO " + json.dumps(r) + " jpg_bytes=%d" % len(jpg))
    raise SystemExit(5 if r.get("boot_error") else 0)
n, secs, cap = int(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4])
r = C.level.remote(n, secs, 0.35, cap)
(out / f"level_{n}.json").write_text(json.dumps(r, indent=1))
if r.get("budget_stop"):
    print("AVL_BUDGET_STOP " + json.dumps(r))
    raise SystemExit(2)
print("AVL_LEVEL " + json.dumps({k: v for k, v in r.items() if k != "students"}))
for s in r["students"]:
    print("AVL_STUDENT " + json.dumps(s))
raise SystemExit(0 if r["pass"] else 1)
