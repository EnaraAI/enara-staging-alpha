"""Drive the DEPLOYED avatar-factory through its public API (runs in the workflow; the token never leaves Modal).

    python avatar-hybrid/factory_test.py selftest
    python avatar-hybrid/factory_test.py submit <photo> <name> <lang> <voice_id>
    python avatar-hybrid/factory_test.py wait <id> [minutes]     # prints each step as it changes, then fetches
    python avatar-hybrid/factory_test.py fetch <id>
    python avatar-hybrid/factory_test.py cancel <id> [minutes]   # stop a build for good, then wait until it says so
Outputs go to ./out.
"""
import json
import sys
import time
from pathlib import Path

import modal

APP = "avatar-factory"
out = Path("out")
out.mkdir(exist_ok=True)
base = modal.Function.from_name(APP, "api").get_web_url()
print("API", base, flush=True)
if sys.argv[1].startswith("["):  # one run.json row: ["build", photo, name, lang, voice, mins, cap?] / ["retry", id, mins, cap?]
    sys.argv = [sys.argv[0]] + [str(x) for x in json.loads(sys.argv[1])]
act = sys.argv[1]
if len(sys.argv) > 2 and sys.argv[2] == "last":  # the id of this job's last submit
    sys.argv[2] = json.loads(sorted(out.glob("submit_*.json"), key=lambda p: p.stat().st_mtime)[-1].read_text())["id"]
if act == "sleep":
    time.sleep(float(sys.argv[2]))


def fetch(cid):
    r = modal.Function.from_name(APP, "fetch").remote(base, cid)
    for n, b in r.pop("files").items():
        (out / f"{cid}_{n}").write_bytes(b)
    (out / f"{cid}.json").write_text(json.dumps(r, ensure_ascii=False, indent=1))
    rec = r["record"]
    print("FACTORY_RECORD", json.dumps({k: rec.get(k) for k in ("id", "state", "published", "cost_usd")}))
    for s in rec["steps"]:
        print(f"  {s['key']:12s} {s['state']:8s} {s['message_en'][:120]}", flush=True)
    return rec


if act == "tokshape":
    r = modal.Function.from_name(APP, "tokshape").remote()  # key names are masked so the log filter keeps the line
    r["factory_keys"] = [k.replace("TOKEN", "T_K") for k in r.get("factory_keys", [])]
    print("FACTORY_SHAPE", json.dumps(r))
elif act == "cancel":  # stop a build for good (the build loop cancels its GPU calls; /retry refuses it)
    r = modal.Function.from_name(APP, "post").remote(base, f"/characters/{sys.argv[2]}/cancel")
    print("FACTORY_POST cancel", json.dumps(r, ensure_ascii=False), flush=True)
    sys.argv = [sys.argv[0], "wait", sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "2"]
    act = "wait"
elif act in ("retry", "publish", "unpublish"):  # then wait for the result, like build
    q = f"?cap_usd={float(sys.argv[4])}" if act == "retry" and len(sys.argv) > 4 else ""  # explicit cap raise
    r = modal.Function.from_name(APP, "post").remote(base, f"/characters/{sys.argv[2]}/{act}{q}")
    print("FACTORY_POST", act, json.dumps(r, ensure_ascii=False), flush=True)
    if act == "retry":
        sys.argv = [sys.argv[0], "wait", sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "60"]
        act = "wait"
elif act == "authprobe":
    print("FACTORY_PROBE", json.dumps(modal.Function.from_name(APP, "authprobe").remote(base)))
elif act == "selftest":
    print("FACTORY_SELFTEST", json.dumps(modal.Function.from_name(APP, "selftest").remote(base), ensure_ascii=False))
elif act in ("submit", "build"):  # build = submit, then wait for the result and fetch it
    p = Path(sys.argv[2])
    cap = float(sys.argv[7]) if len(sys.argv) > 7 else 0.0  # optional lower cap for this test character
    r = modal.Function.from_name(APP, "submit").remote(base, p.read_bytes(), p.name, sys.argv[3], sys.argv[4],
                                                       sys.argv[5], "factory-test", cap)
    print("FACTORY_SUBMIT", json.dumps(r), flush=True)
    (out / f"submit_{r['id']}.json").write_text(json.dumps(r))
    if act == "build":
        sys.argv = [sys.argv[0], "wait", r["id"], sys.argv[6] if len(sys.argv) > 6 else "90"]
        act = "wait"
if act in ("wait", "fetch"):
    cid = sys.argv[2]
    if act == "wait":
        mins = float(sys.argv[3]) if len(sys.argv) > 3 else 80
        t0, seen = time.time(), {}
        f = modal.Function.from_name(APP, "fetch")
        while time.time() - t0 < mins * 60:
            try:
                rec = f.remote(base, cid, False)["record"]
            except Exception as e:  # noqa: BLE001  (a transient API error must not end the watch)
                print("fetch error", repr(e)[:200], flush=True)
                time.sleep(30)
                continue
            for s in rec["steps"]:
                if seen.get(s["key"]) != s["state"]:
                    seen[s["key"]] = s["state"]
                    print(f"{time.strftime('%H:%M:%S')} {s['key']} {s['state']} {s['message_en'][:160]}", flush=True)
            if rec["state"] in ("ready", "failed", "cancelled"):
                break
            time.sleep(30)
    fetch(cid)
