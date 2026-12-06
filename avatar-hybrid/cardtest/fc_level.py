"""full-stack card test, one level: n students at once on the deployed test app enara-fullstack-card (one H100).
usage: python avatar-hybrid/cardtest/fc_level.py <n> <secs> <budget_usd> <rate_usd_h> <out_dir>
Exit 0 = the level passes, 1 = it fails (no bigger level), 2 = the budget stops before it. Prints FC_BOOT / FC_CASE."""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import modal  # noqa: E402

import modal_live as M  # noqa: E402

n, secs, budget, rate, out = int(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), Path(sys.argv[5])
out.mkdir(parents=True, exist_ok=True)
APP = "enara-fullstack-card"
L = modal.Cls.from_name(APP, "TeacherLoad")
fs = modal.Function.from_name(APP, "fs_room")
eng_cost = 0.0
if len(sys.argv) > 6 and sys.argv[6] not in ("", "L40S", "H100"):  # a card without avatar engines yet: build them first (timed)
    te = time.time()
    try:
        e_ = modal.Function.from_name(APP, "fc_engines").remote()
    except Exception as e:  # noqa: BLE001
        e_ = {"error": repr(e)[:500]}
    w_ = time.time() - te
    eng_cost = w_ / 3600 * float(sys.argv[7])
    M.livestate.put("fullcard:eng_cost", eng_cost)  # the later level jobs count it against the same budget
    print("FC_ENGINES " + json.dumps({**{k: v for k, v in e_.items() if k != "error"}, "wall_s": round(w_, 1),
                                      "cost_usd": round(eng_cost, 2)}), flush=True)
    (out / "engines.json").write_text(json.dumps(e_, indent=1))
    if e_.get("error"):
        print("FC_STOP the avatar engine build failed: " + e_["error"][-1500:], flush=True)
        raise SystemExit(1)
else:
    eng_cost = float(M.livestate.get("fullcard:eng_cost") or 0.0) if len(sys.argv) > 6 and sys.argv[6] == "later" else 0.0
budget -= eng_cost
tw = time.time()
try:  # wakes the card (all four parts start in its enter) or finds it up
    boot = L().stats.spawn().get(timeout=1500)
except Exception as e:  # noqa: BLE001
    print("FC_BOOT_FAILED " + repr(e)[:300], flush=True)
    raise SystemExit(1)
b = boot["boot"]
cost = lambda: (time.time() - b["t_start"]) / 3600 * rate  # noqa: E731  (this container's time so far)
(out / "boot.json").write_text(json.dumps(b, indent=1))
print("FC_BOOT " + json.dumps({**{k: v for k, v in b.items() if not k.endswith(("_log", "_errs"))}, "wait_s": round(time.time() - tw, 1),
                               "cost_usd": round(cost(), 2)}), flush=True)
if not (b.get("llm_ready") and b.get("tts_ready") and b.get("stt_ready") and b.get("slots")):
    print("FC_STOP a part did not start " + json.dumps({k: b.get(k) for k in ("llm_log", "tts_log", "stt_log")})[:3000], flush=True)
    (out / "boot.json").write_text(json.dumps(b, indent=1))
    raise SystemExit(1)
if cost() + (secs + 75) / 3600 * rate > budget:
    print("FC_BUDGET_STOP before %d students: card time so far $%.2f of $%.2f" % (n, cost(), budget), flush=True)
    raise SystemExit(2)
pre = json.loads(Path(__file__).resolve().parent.parent.joinpath("run.json").read_text())["fullcard"].get("stt_preset", {})
want = pre.get(str(n)) or pre.get("default")
have = b.get("stt_preset", "today")
if want and want != have:  # the listener's named setting for this level (restarted in the running card)
    r_ = L().stt_restart.remote(want)
    print("FC_STT_PRESET " + json.dumps({k: r_[k] for k in ("ok", "preset", "s")}), flush=True)
    have = want if r_["ok"] else "failed:" + want
tc = time.time()
hs = [fs.spawn(secs, i) for i in range(n)]
rs = []
for i, h in enumerate(hs):
    try:
        rs.append(h.get())
    except Exception as e:  # noqa: BLE001
        rs.append({"idx": i, "error": repr(e)[:300]})
sm = L().stats.remote(tc + 5, time.time())
summ = M._fc_summary(n, rs, sm["samples"])
summ["gpu_sm_pct_by_part"] = M._fc_parts(sm.get("pmon") or [])
summ["pmon_err"] = next((x["err"] for x in sm.get("pmon") or [] if x.get("err")), None)
summ.update(wall_s=round(time.time() - tc, 1), cost_usd=round(cost(), 2), container=b.get("task"), stt_preset=have)
(out / f"fc{n}.json").write_text(json.dumps({"n": n, "rooms": rs, "samples": sm["samples"], "pmon": sm.get("pmon"),
                                             "boot": {k: v for k, v in b.items()}, "summary": summ}, indent=1, ensure_ascii=False))
print("FC_CASE " + json.dumps(summ), flush=True)
sep = json.loads(Path(__file__).resolve().parent.parent.joinpath("run.json").read_text())["fullcard"].get("listen_separate")
go_on = summ["pass"] or (sep and summ["fail_on"] == ["listening"])  # the listener's long-turn cut-offs are judged on their own
raise SystemExit(0 if go_on else 1)
