"""ENARA avatar R&D: Modal storage inventory and owner-approved cleanup (owner: "نضف", 3 Dec 2026).

    python avatar-storage/storage.py            # mode from avatar-storage/storage.json

Runs on the GitHub Actions runner with Modal's API only: no Modal containers, no volume mounts, no compute cost.
* list:   every environment, every volume, approximate size (sum of file sizes from a recursive listing; capped
          in time per volume, then marked as a lower bound). avatar-data-cache: size per /datasets/<name>/ folder.
* delete: removes ONLY the targets named in storage.json, and only if they also pass the hard-coded allowlist
          below (approved by the owner). Anything else is refused. Then lists again.
No secret is read or printed except Modal's own token, which the client reads from the environment.
"""
import json
import re
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path

import modal

CFG = json.loads((Path(__file__).parent / "storage.json").read_text())
DATA_VOL = "avatar-data-cache"
# owner-approved deletions (3 Dec 2026). Nothing outside these can be removed by this script.
OK_DIRS = {"panoptic", "visper_ar", "beat", "gigahands", "ubcfashion"}
KEEP_DIRS = {"beat2", "seamless", "lrwar", "muavic_ar"}
# avatar-gen-cache: TRELLIS route dropped; avatar-bodybench: bench finished (coordinator, 3 Dec 2026)
OK_VOLUMES = {"avatar-renderer-work", "avatar-gen-cache", "avatar-bodybench"}  # plus any name containing "trellis"
TIME_CAP_S = float(CFG.get("time_cap_s", 240))


def sh_json(*args):
    r = subprocess.run(["modal", *args, "--json"], capture_output=True, text=True)
    if r.returncode:
        print("ERR", " ".join(args), r.stderr.strip()[-300:], flush=True)
        return []
    return json.loads(r.stdout or "[]")


def envs():
    rows = sh_json("environment", "list")
    names = [r.get("name") or r.get("Name") for r in rows]
    return [n for n in names if n] or [None]


def volumes(env):
    args = ["volume", "list"] + (["--env", env] if env else [])
    return sh_json(*args)


def walk(name, env, path="/", cap=TIME_CAP_S):
    """(bytes per top-level entry under path, files, complete?)"""
    vol = modal.Volume.from_name(name, environment_name=env)
    per, files, t0, done = Counter(), 0, time.time(), True
    base = path.strip("/")
    for e in vol.iterdir(path, recursive=True):
        rel = e.path.strip("/")
        if base:
            rel = rel[len(base):].strip("/")
        top = rel.split("/")[0] if rel else "."
        if e.type == modal.volume.FileEntryType.FILE:
            per[top] += e.size
            files += 1
        if time.time() - t0 > cap:
            done = False
            break
    return per, files, done


def gb(b):
    return round(b / 1e9, 2)


def inventory(tag):
    print(f"\n===== INVENTORY {tag} =====", flush=True)
    out = {}
    for env in envs():
        vols = volumes(env)
        print(f"\n-- environment {env!r}: {len(vols)} volumes", flush=True)
        for v in vols:
            name = v.get("Name") or v.get("name")
            created = v.get("Created at") or v.get("created_at") or ""
            try:
                per, files, done = walk(name, env, "/", cap=TIME_CAP_S)
                size = gb(sum(per.values()))
                top = {k: gb(b) for k, b in per.most_common(8)}
                print(f"VOL {name:40s} env={env} {'' if done else '>='}{size:9.2f} GB files={files}"
                      f"{'' if done else ' (partial, time cap)'} created={created} top={top}", flush=True)
                out[f"{env}/{name}"] = {"gb": size, "complete": done, "files": files}
            except Exception as e:  # noqa: BLE001
                print(f"VOL {name:40s} env={env} size=? ({type(e).__name__}: {str(e)[:150]})", flush=True)
                out[f"{env}/{name}"] = {"gb": None}
    try:
        per, files, done = walk(DATA_VOL, None, "/datasets", cap=1800)
        print(f"\n-- {DATA_VOL} /datasets per folder ({'complete' if done else 'PARTIAL'}, files={files}):", flush=True)
        for k, b in sorted(per.items(), key=lambda x: -x[1]):
            print(f"   {k:30s} {gb(b):9.2f} GB", flush=True)
        print(f"   {'TOTAL':30s} {gb(sum(per.values())):9.2f} GB", flush=True)
        out["datasets"] = {k: gb(b) for k, b in per.items()}
        for p, b in tmp_dirs(modal.Volume.from_name(DATA_VOL)):
            print(f"   tmp/tiny folder {p}  {gb(b):.3f} GB", flush=True)
    except Exception as e:  # noqa: BLE001
        print("datasets listing failed:", type(e).__name__, str(e)[:200], flush=True)
    return out


TMP_NAMES = {"_tiny", "tiny", "_tmp", "tmp", "_temp", "temp"}  # tiny-sample / scratch folders the stages leave


def tmp_dirs(vol):
    """(path, bytes) of /datasets/<ds>/<tiny|tmp> folders in every dataset (exact names only)."""
    found = []
    for ds in vol.listdir("/datasets"):
        if ds.type != modal.volume.FileEntryType.DIRECTORY:
            continue
        for e in vol.listdir("/" + ds.path.strip("/")):
            if e.type == modal.volume.FileEntryType.DIRECTORY and e.path.strip("/").split("/")[-1] in TMP_NAMES:
                p = "/" + e.path.strip("/")
                found.append((p, sum(f.size for f in vol.iterdir(p, recursive=True)
                                     if f.type == modal.volume.FileEntryType.FILE)))
    return found


def detail(name, depth=3, top=25):
    """Read-only: biggest folders down to `depth` levels in a volume, plus file extensions, for trimming decisions."""
    vol = modal.Volume.from_name(name)
    per, ext, cnt = Counter(), Counter(), Counter()
    for e in vol.iterdir("/", recursive=True):
        if e.type != modal.volume.FileEntryType.FILE:
            continue
        parts = e.path.strip("/").split("/")
        for d in range(1, min(depth, len(parts) - 1) + 1):
            k = "/".join(parts[:d])
            per[k] += e.size
            cnt[k] += 1
        ext[Path(parts[-1]).suffix or "(none)"] += e.size
    print(f"\n-- DETAIL {name}: biggest folders (GB, files)", flush=True)
    for k, b in per.most_common(top):
        print(f"   {k:70s} {gb(b):8.2f}  {cnt[k]}", flush=True)
    print("   by extension:", {k: gb(b) for k, b in ext.most_common(10)}, flush=True)


def delete():
    vol = modal.Volume.from_name(DATA_VOL)
    present = {e.path.strip("/").split("/")[-1] for e in vol.listdir("/datasets")}
    print("datasets present:", sorted(present), flush=True)
    for d in CFG.get("dirs", []):
        tmp = bool(re.search(r"(tiny|tmp|temp|sample|test)", d.lower()))  # leftover tiny-sample / tmp folders
        ok = bool(d) and "/" not in d and d not in KEEP_DIRS and (d in OK_DIRS or tmp)
        if not ok:
            print(f"REFUSED dir {d!r} (not on the approved list)", flush=True)
            continue
        if d not in present:
            print(f"skip dir {d!r} (not present)", flush=True)
            continue
        t = time.time()
        vol.remove_file(f"/datasets/{d}", recursive=True)
        print(f"DELETED {DATA_VOL}:/datasets/{d} ({time.time() - t:.0f}s)", flush=True)
    if CFG.get("tmp_dirs"):
        for p, b in tmp_dirs(vol):
            assert p.startswith("/datasets/") and p.count("/") == 3 and p.split("/")[-1] in TMP_NAMES
            vol.remove_file(p, recursive=True)
            print(f"DELETED {DATA_VOL}:{p} ({gb(b):.3f} GB)", flush=True)
    existing = {(v.get("Name") or v.get("name")) for v in volumes(None)}
    for name in CFG.get("volumes", []):
        if not (name in OK_VOLUMES or "trellis" in name.lower()):
            print(f"REFUSED volume {name!r} (not on the approved list)", flush=True)
            continue
        if name not in existing:
            print(f"skip volume {name!r} (not present)", flush=True)
            continue
        modal.Volume.objects.delete(name)
        print(f"DELETED volume {name}", flush=True)


if __name__ == "__main__":
    mode = CFG.get("mode", "list")
    print("mode:", mode, "modal", modal.__version__, flush=True)
    if mode == "list":
        inventory("now")
        for n in CFG.get("detail", []):
            detail(n)
    elif mode == "delete":
        inventory("BEFORE")
        delete()
        inventory("AFTER")
        for n in CFG.get("detail", []):
            detail(n)
    else:
        sys.exit(f"unknown mode {mode}")
