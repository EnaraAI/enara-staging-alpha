"""volcopy.py get|put|check CHUNK.json DIR : one chunk of [volume, path] pairs from the old workspace to a volume of the same name
in the new one. get runs with the old token, put / check with the new token (env MODAL_TOKEN_*). Sizes only are printed."""
import json, os, sys
import modal

mode, chunk, root = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]


def files(vol, path):
    ents = modal.Volume.from_name(vol).listdir(path, recursive=True)
    return [e for e in ents if str(e.type).endswith("FILE") or getattr(e.type, "value", None) == 1]


if mode == "get":
    for vol, path in chunk:
        fs = files(vol, path)
        v = modal.Volume.from_name(vol)
        for e in fs:
            dst = os.path.join(root, vol, e.path.lstrip("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst, "wb") as f:
                v.read_file_into_fileobj(e.path, f)
        print("GOT", vol, path, len(fs), "files", round(sum(e.size for e in fs) / 1e6, 1), "MB", flush=True)
elif mode == "put":
    for vol in sorted({v for v, _ in chunk}):
        v = modal.Volume.from_name(vol, create_if_missing=True)
        base = os.path.join(root, vol)
        n = 0
        with v.batch_upload(force=True) as b:
            for d, _, fns in os.walk(base):
                for fn in fns:
                    p = os.path.join(d, fn)
                    b.put_file(p, "/" + os.path.relpath(p, base))
                    n += 1
        print("PUT", vol, n, "files", flush=True)
else:  # check: the new volume has every file of the chunk at the old size
    for vol, path in chunk:
        want = {}
        for d, _, fns in os.walk(os.path.join(root, vol)):
            for fn in fns:
                p = os.path.join(d, fn)
                want["/" + os.path.relpath(p, os.path.join(root, vol))] = os.path.getsize(p)
        have = {"/" + e.path.lstrip("/"): e.size for e in files(vol, path)}
        sel = {k: s for k, s in want.items() if k.startswith("/" + path.strip("/")) or path == "/"}
        bad = [k for k, s in sel.items() if have.get(k) != s]
        print("CHECK", vol, path, "ok" if not bad else f"MISMATCH {len(bad)}: {bad[:3]}", len(sel), "files", flush=True)
        if bad:
            raise SystemExit(1)
