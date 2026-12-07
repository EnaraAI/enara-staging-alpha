"""Today's Modal bill for listening (enara-listen and its probe app), from Modal's own billing report. CI only; never fails.
Usage: python bill.py
"""
import collections
import json
import subprocess
import time


def main():
    time.sleep(60)  # the last minutes reach the report late
    r = subprocess.run(["modal", "billing", "report", "--for", "today", "--resolution", "h", "--json"], capture_output=True,
                       text=True)
    if r.returncode != 0:
        r = subprocess.run(["modal", "billing", "report", "--for", "today", "--json"], capture_output=True, text=True)
    try:
        d = json.loads(r.stdout)
    except ValueError:
        print("no billing report")
        return
    rows = d if isinstance(d, list) else d.get("data", d.get("rows", []))
    per = collections.Counter()
    for row in rows:
        name = str(row.get("description") or row.get("object_name") or row.get("app_name") or "")
        if name.startswith("enara-listen"):
            per[name] += float(row.get("cost") or 0)
            when = row.get("interval_start") or row.get("interval") or row.get("start") or ""
            print(f"HOUR {str(when)[:25]:25s} {float(row.get('cost') or 0):8.3f}  {name}")
    for k, v in per.most_common():
        print(f"BILL {v:8.3f}  {k}")
    print(f"TOTAL listening apps today: ${sum(per.values()):.3f}")


if __name__ == "__main__":
    main()
