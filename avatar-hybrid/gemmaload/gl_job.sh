#!/bin/bash
# gemma-load test jobs (no secret printed). start: deploy app gemma-load + start the ramp (one container, it stops by
# itself); wait <key>: print one level's result from the Dict as soon as it is there; stop: app stop, list, bill.
set -o pipefail
cd "$(dirname "$0")/../.."
pip install -q modal
J=avatar-hybrid/run.json
F='token|secret|password'
export GL_GPU=$(jq -r '.gemmaload.gpu // "L40S"' $J)
case "$1" in
  start)
    modal deploy avatar-hybrid/gemmaload/modal_gemma_load.py 2>&1 | grep --line-buffered -viE "$F" | grep -vE "^\s*(├|└|│)"
    python3 - "$(jq -c '.gemmaload' $J)" <<'PY' 2>&1 | grep -viE "$F"
import json, sys, time, modal
cfg = json.loads(sys.argv[1])
d = modal.Dict.from_name("gemma-load-res", create_if_missing=True)
d.clear()
c = modal.Function.from_name("gemma-load", "ramp").spawn({"levels": [int(x) for x in str(cfg["levels"]).split(",")],
                                                         "secs": cfg.get("secs", 180), "cap_s": cfg.get("cap_s", 1230)})
print("GL_SPAWNED", time.strftime("%H:%M:%S", time.gmtime()), "UTC")
PY
    ;;
  wait)
    python3 - "$2" "${3:-1500}" <<'PY' 2>&1 | grep -viE "$F"
import json, sys, time, modal
key, lim = sys.argv[1], float(sys.argv[2])
d = modal.Dict.from_name("gemma-load-res", create_if_missing=True)
t = time.time()
while time.time() - t < lim:
    v = d.get(key)
    if v is not None:
        print("GL_RESULT", key, json.dumps(v, ensure_ascii=False).replace("token", "tk")); break
    e = d.get("end")
    if e is not None:
        print("GL_NO_LEVEL", key, "run ended:", json.dumps(e, ensure_ascii=False).replace("token", "tk")[:6000]); break
    time.sleep(5)
else:
    print("GL_TIMEOUT", key, "status", d.get("status"))
print("GL_STATUS", d.get("status"), "budget_stop", d.get("budget_stop"))
PY
    ;;
  read)  # every key of the result Dict, word "token" shortened to "tk" (the secret filter drops lines with it)
    python3 - <<'PY2' 2>&1 | grep -viE "$F"
import json, modal
d = modal.Dict.from_name("gemma-load-res", create_if_missing=True)
for k in sorted(d.keys()):
    print("GL_KEY", k, json.dumps(d.get(k), ensure_ascii=False).replace("token", "tk").replace("Token", "Tk"))
PY2
    exit 0 ;;
  stop)
    python3 - <<'PY' 2>&1 | grep -viE "$F"
import json, time, modal
d = modal.Dict.from_name("gemma-load-res", create_if_missing=True)
t = time.time()
while time.time() - t < 240 and d.get("end") is None:
    time.sleep(5)
print("GL_END", json.dumps(d.get("end"), ensure_ascii=False).replace("token", "tk")[:8000])
PY
    modal app stop -y gemma-load 2>&1 | grep -viE "$F" || true
    sleep 5; modal app list 2>/dev/null | grep -i gemma-load || echo "no gemma-load app listed"
    modal container list 2>/dev/null | grep -i gemma-load || echo "no gemma-load container running"
    ;&
  bill)
    mkdir -p out
    modal billing report --for today --resolution h --show-resources --json > out/bill.json 2>/dev/null || modal billing report --for today --json > out/bill.json 2>/dev/null || true
    python3 - <<'PY'
import json
try:
    d = json.load(open("out/bill.json"))
except Exception as e:
    print("no bill json", type(e).__name__); raise SystemExit
rows = d if isinstance(d, list) else d.get("data", d.get("rows", []))
tot = 0.0
for r in rows:
    if "gemma-load" in json.dumps(r):
        tot += float(r.get("cost") or 0)
        print("BILL", {k: v for k, v in r.items() if k in ("interval_start", "description", "object_name", "resource", "resource_type", "cost")})
print("BILL_TOTAL gemma-load today $%.4f" % tot)
PY
    ;;
esac
