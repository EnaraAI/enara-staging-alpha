"""GitHub job side of the avatar scale test: calls the deployed test app avatar-scale-test.
usage: avscale_call.py video <out> | level <base|new> <n> <secs> <cap_usd> <out> | info
Exit 0 = done / level passes, 1 = the level fails (no bigger level), 2 = the budget stops it."""
import json
import os
import sys
from pathlib import Path

import modal

APP = os.environ.get("AVS_APP", "avatar-scale-test")
C = modal.Cls.from_name(APP, "AvScale")()
cmd = sys.argv[1]
if cmd == "volcheck":
    print("AVS_VOLCHECK_RESULT " + json.dumps(modal.Function.from_name(APP, "volcheck").remote(os.environ.get("AVS_GPU", "H100"))))
    raise SystemExit(0)
if cmd == "mbcheck":
    print("AVS_MBCHECK_RESULT " + json.dumps(modal.Function.from_name(APP, "mb_check").remote()))
    raise SystemExit(0)
if cmd == "decheck":
    print("AVS_DECCHECK_RESULT " + json.dumps(modal.Function.from_name(APP, "dec_check").remote()))
    raise SystemExit(0)
if cmd == "ping":
    import time
    t = time.time()
    print("AVS_PING_RESULT " + json.dumps(modal.Function.from_name(APP, "ping").remote()) + " call_s=%.1f" % (time.time() - t))
    raise SystemExit(0)
if cmd == "info":
    r = C.info.remote()
    print("AVS_INFO " + json.dumps(r))
    raise SystemExit(5 if r.get("boot_error") else 0)
out = Path(sys.argv[-1])
out.mkdir(parents=True, exist_ok=True)
if cmd == "video":
    r = C.video.remote()
    (out / "side_by_side.mp4").write_bytes(r["mp4"])
    (out / "video.json").write_text(json.dumps(r["meta"], indent=1, ensure_ascii=False))
    print("AVS_VIDEO " + json.dumps(r["meta"]) + " mp4_bytes=%d" % len(r["mp4"]))
    raise SystemExit(0 if r["mp4"] else 1)
mode, n, secs, cap = sys.argv[2], int(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5])
res = sys.argv[6] if len(sys.argv) > 7 else "today"
try:
    _cfg = json.loads(Path("avatar-hybrid/cardtest/avscale.json").read_text())
except Exception:  # noqa: BLE001
    _cfg = {}
r = C.level.remote(mode, n, secs, 0.35, cap, res, str(_cfg.get("rec", "")), float(_cfg.get("clip", 35)))
mp4 = r.pop("_mp4", b"")
if mp4:
    (out / f"students_side_by_side_{n}.mp4").write_bytes(mp4)
if r.get("video_meta"):
    print("AVS_RECVIDEO " + json.dumps(r["video_meta"])[:3000] + " mp4_bytes=%d" % len(mp4))
(out / f"{mode}{res}_{n}.json").write_text(json.dumps(r, indent=1, ensure_ascii=False))
if r.get("budget_stop"):
    print("AVS_BUDGET_STOP " + json.dumps(r))
    raise SystemExit(2)
print("AVS_LEVEL " + json.dumps({k: v for k, v in r.items() if k != "students"}))
for s in r["students"]:
    print("AVS_STUDENT " + json.dumps(s))
raise SystemExit(0 if (r["pass"] or mode == "base") else 1)
