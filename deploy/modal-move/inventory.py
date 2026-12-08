"""Sizes of exactly the volume paths the live services read (read only; old workspace). Prints totals per path."""
import json, sys
import modal

paths = json.load(open(sys.argv[1]))["paths"]
for vol, path in paths:
    try:
        ents = modal.Volume.from_name(vol).listdir(path, recursive=True)
    except Exception as e:  # noqa: BLE001
        print("INV", vol, path, "unreadable", type(e).__name__, str(e)[:120]); continue
    files = [e for e in ents if int(getattr(e.type, "value", e.type)) == 1 or str(e.type).endswith("FILE")]
    tot = sum(e.size for e in files)
    print("INV", vol, path, f"files {len(files)}", f"{tot/1e6:.1f} MB")
    big = sorted(files, key=lambda e: -e.size)[:6]
    for e in big:
        print("   ", e.path, f"{e.size/1e6:.1f} MB")
