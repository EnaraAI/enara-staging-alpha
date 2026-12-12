"""Real student clips for the Egyptian call (CI only): Egyptian and code-switch clips of 3 to 9 s from the STT race set (Modal
volume stt-race-work; reading it uses no card). Writes <dir>/manifest.json and <dir>/<id>.wav. Usage: python clips.py <dir>"""
import json, os, subprocess, sys

def get(src, dst):
    subprocess.run(["modal", "volume", "get", "stt-race-work", src, dst, "--force"], check=True, stdout=subprocess.DEVNULL)

d = sys.argv[1]
os.makedirs(d, exist_ok=True)
get("sets/manifest.json", os.path.join(d, "all.json"))
m = json.load(open(os.path.join(d, "all.json")))
pick = []
from collections import Counter
print("sets:", dict(Counter(x["set"] for x in m)), "egy durations:", sorted(round(x["dur"], 1) for x in m if x["set"] == "egy")[:12])
for st, n in (("egy", 2), ("mixed", 1)):
    pick += sorted([x for x in m if x["set"] == st and x["dur"] >= 2.5], key=lambda x: x["dur"])[:n]
for x in pick:
    get(f"sets/{x['set']}/{x['id']}.wav", os.path.join(d, f"{x['id']}.wav"))
json.dump(pick, open(os.path.join(d, "manifest.json"), "w"), ensure_ascii=False)
print("clips:", [(x["set"], round(x["dur"], 1)) for x in pick])
