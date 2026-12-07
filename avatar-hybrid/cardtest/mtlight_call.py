"""GitHub job side of the MuseTalk light test: calls the deployed test app avatar-light-musetalk.
usage: mtlight_call.py prep <out> | info <out> | video <out> | level <n> <secs> <cap_usd> <tiny 0|1> <out>
Exit 0 = done / level passes, 1 = the level fails, 2 = the budget stops it, 5 = boot error."""
import json
import os
import sys
from pathlib import Path

import modal

APP = os.environ.get("MTL_APP", "avatar-light-musetalk")
cmd, out = sys.argv[1], Path(sys.argv[-1])
out.mkdir(parents=True, exist_ok=True)
if cmd == "prep":
    r = modal.Function.from_name(APP, "prep").remote()
    if r.get("png"):
        (out / "prep_debug.png").write_bytes(r.pop("png"))
    (out / "prep.json").write_text(json.dumps(r, indent=1))
    print("MTL_PREP_RESULT " + json.dumps(r))
    raise SystemExit(1 if r.get("error") else 0)
C = modal.Cls.from_name(APP, "MT")()
if cmd == "info":
    try:
        bench_on = bool(json.loads(Path("avatar-hybrid/cardtest/mtlight.json").read_text()).get("bench", True))
    except Exception:  # noqa: BLE001
        bench_on = True
    r = C.info.remote(bench_on)
    (out / "info.json").write_text(json.dumps(r, indent=1))
    print("MTL_INFO " + json.dumps(r))
    raise SystemExit(5 if r.get("boot_error") else 0)
if cmd == "video":
    r = C.video.remote()
    for k, v in (r.get("files") or {}).items():
        (out / k).write_bytes(v)
    (out / "video.json").write_text(json.dumps(r["meta"], indent=1))
    print("MTL_VIDEO " + json.dumps(r["meta"]))
    raise SystemExit(0 if r.get("files") else 1)
n, secs, cap, tiny = int(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5] == "1"
r = C.level.remote(n, secs, 0.35, cap, tiny)
(out / f"level_{n}.json").write_text(json.dumps(r, indent=1))
if r.get("budget_stop"):
    print("MTL_BUDGET_STOP " + json.dumps(r))
    raise SystemExit(2)
print("MTL_LEVEL " + json.dumps({k: v for k, v in r.items() if k != "students"}))
raise SystemExit(0 if r["pass"] else 1)
