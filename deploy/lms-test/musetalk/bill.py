# Today's Modal bill of the apps a live lesson wakes (the teacher, our Gemma, the DeepSeek fallback, the voice, the
# listening), from `modal billing report`. "before" prints the totals; "after <before file>" prints them and the change.
# Usage: python bill.py before > b.txt ; python bill.py after b.txt
import json, re, subprocess, sys

PAT = re.compile(r"avatar-live-body|gemma|deepseek|enara-voice|enara-listen", re.I)


def totals():
    r = subprocess.run("modal billing report --for today --resolution h --json", shell=True, capture_output=True, text=True)
    try:
        d = json.loads(r.stdout)
    except ValueError:
        return {}
    rows = d if isinstance(d, list) else d.get("data", d.get("rows", []))
    t = {}
    for x in rows:
        name = str(x.get("description") or x.get("object_name") or "")
        if PAT.search(name):
            t[name] = t.get(name, 0.0) + float(x.get("cost") or 0)
    return t


now = totals()
if sys.argv[1] == "before":
    for k, v in sorted(now.items()):
        print(f"BILL {k} {v:.3f}")
else:
    before = {}
    for ln in open(sys.argv[2]):
        a = ln.split()
        if len(a) == 3 and a[0] == "BILL":
            before[a[1]] = float(a[2])
    tot = 0.0
    for k in sorted(set(now) | set(before)):
        dv = now.get(k, 0.0) - before.get(k, 0.0)
        tot += dv
        print(f"BILL_DELTA {k} +${dv:.3f} (today ${now.get(k, 0.0):.3f})")
    print(f"BILL_DELTA total for the lessons +${tot:.3f} (Modal's hourly report can lag)")
