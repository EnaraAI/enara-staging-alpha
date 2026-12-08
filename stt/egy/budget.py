"""Budget guard for the Egyptian listening track (8 Dec 2026, owner GO on STT_EGY_PLAN.md: a hard cap of $15 more, new Modal
workspace). Run on the workflow runner with the new workspace's token in the environment, before every GPU stage:
    python stt/egy/budget.py --estimate 2.5      -> exit 0 and "BUDGET ok ..." or exit 3 and "BUDGET STOP ..."
    python stt/egy/budget.py --report            -> prints the running total only (exit 0)
Spend = Modal billing of every app named stt-egy* on this workspace since 8 Dec 2026 (UTC days, today partial). Before the GO
that was $2.98 (8 Dec, the round-3 run), so spend since the GO = total - 2.98. A stage starts only if
spend since GO + its estimate <= $15. If the billing cannot be read, or it reads less than the known pre-GO spend, the guard stops.
"""
import argparse
import datetime as dt
import json
import subprocess
import sys

START = dt.date(2026, 12, 8)
PRE_GO = 2.98
CAP = 15.0


def _report(args):
    p = subprocess.run(["modal", "billing", "report", *args, "--json"], capture_output=True, text=True, timeout=180)
    if p.returncode != 0:
        raise RuntimeError(f"modal billing report {' '.join(args)} failed (rc {p.returncode})")
    d = json.loads(p.stdout)
    rows = d if isinstance(d, list) else d.get("data", d.get("rows", []))
    tot = 0.0
    per = {}
    for r in rows:
        name = str(r.get("description") or r.get("object_name") or r.get("app_name") or "")
        if name.startswith("stt-egy"):
            c = float(r.get("cost") or 0)
            tot += c
            per[name] = per.get(name, 0.0) + c
    return tot, per


def spend():
    today = dt.datetime.now(dt.timezone.utc).date()
    tot, per = _report(["--for", "today"])
    if today > START:
        t2, p2 = _report(["--start", START.isoformat(), "--end", today.isoformat()])
        tot += t2
        for k, v in p2.items():
            per[k] = per.get(k, 0.0) + v
    return tot, per


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--estimate", type=float, default=0.0)
    ap.add_argument("--report", action="store_true")
    a = ap.parse_args()
    try:
        tot, per = spend()
    except Exception as e:  # noqa: BLE001
        print(f"BUDGET STOP: billing unreadable ({type(e).__name__}: {str(e)[:200]})", flush=True)
        sys.exit(0 if a.report else 3)
    since = tot - PRE_GO
    detail = ", ".join(f"{k} {v:.2f}" for k, v in sorted(per.items()))
    if a.report:
        print(f"BUDGET total since 8 Dec ${tot:.2f}; since the GO ${since:.2f} of ${CAP:.2f} ({detail})", flush=True)
        return
    if tot < PRE_GO - 0.5:
        print(f"BUDGET STOP: billing reads ${tot:.2f}, less than the known ${PRE_GO:.2f} before the GO: not trusted", flush=True)
        sys.exit(3)
    if since + a.estimate > CAP:
        print(f"BUDGET STOP: since the GO ${since:.2f} + this stage ${a.estimate:.2f} > cap ${CAP:.2f}", flush=True)
        sys.exit(3)
    print(f"BUDGET ok: since the GO ${since:.2f} + this stage ${a.estimate:.2f} <= cap ${CAP:.2f} ({detail})", flush=True)


if __name__ == "__main__":
    main()
