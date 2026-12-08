"""List Modal volumes and the sizes of the folders we need (read only; no app runs)."""
import json, subprocess, sys

def run(args):
    r = subprocess.run(["modal", *args], capture_output=True, text=True)
    return r.stdout

vols = []
try:
    vols = [v.get("Name") or v.get("name") for v in json.loads(run(["volume", "list", "--json"]))]
except Exception as e:
    print("volume list failed", type(e).__name__)
print("VOLUMES", vols)
paths = json.load(open(sys.argv[1]))
for vol, dirs in paths.items():
    for d in dirs:
        try:
            rows = json.loads(run(["volume", "ls", "--json", vol, d]))
        except Exception:
            print("LS", vol, d, "unreadable"); continue
        for r in rows:
            print("LS", vol, r.get("Filename") or r.get("filename"), r.get("Type") or r.get("type"), r.get("Size") or r.get("size"))
