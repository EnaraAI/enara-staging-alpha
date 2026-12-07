"""Real student clips for the enara-listen checks (CI only): fusha, Egyptian, English and two code-switch clips from the STT race
set (Modal volume stt-race-work; reading it uses no card). Writes <dir>/manifest.json and <dir>/<id>.wav.
Usage: python clips.py <dir>
"""
import json
import os
import subprocess
import sys


def get(src, dst):
    subprocess.run(["modal", "volume", "get", "stt-race-work", src, dst, "--force"], check=True, stdout=subprocess.DEVNULL)


def main():
    d = sys.argv[1]
    os.makedirs(d, exist_ok=True)
    get("sets/manifest.json", os.path.join(d, "all.json"))
    m = json.load(open(os.path.join(d, "all.json")))
    pick = []
    for st, n in (("fusha", 1), ("egy", 1), ("en", 1), ("mixed", 2)):
        pick += sorted([x for x in m if x["set"] == st and x["dur"] > 2.5], key=lambda x: x["dur"])[:n]
    for x in pick:
        get(f"sets/{x['set']}/{x['id']}.wav", os.path.join(d, f"{x['id']}.wav"))
    json.dump(pick, open(os.path.join(d, "manifest.json"), "w"), ensure_ascii=False)
    print("clips:", [(x["set"], round(x["dur"], 1)) for x in pick])


if __name__ == "__main__":
    main()
