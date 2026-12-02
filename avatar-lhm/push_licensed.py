"""Operator side of modal_recv.py: push the licensed files from a local folder to the receiver, in chunks.

    python avatar-lhm/push_licensed.py <folder with the files> <receiver url>

Prints only names, chunk numbers and HTTP status codes; never the contents.
"""
import sys
import urllib.request
from pathlib import Path

CHUNK = 24 * 1024 * 1024
NAMES = ["SMPLX_NEUTRAL.npz", "SMPLX_MALE.npz", "SMPLX_FEMALE.npz", "FLAME2023Open.zip"]


def main(folder: str, url: str):
    for name in NAMES:
        data = (Path(folder) / name).read_bytes()
        total = (len(data) + CHUNK - 1) // CHUNK
        for i in range(total):
            req = urllib.request.Request(
                f"{url.rstrip('/')}/?name={name}&part={i}&total={total}",
                data=data[i * CHUNK:(i + 1) * CHUNK], method="POST",
                headers={"Content-Type": "application/octet-stream"},
            )
            with urllib.request.urlopen(req, timeout=300) as r:
                print(name, f"{i + 1}/{total}", r.status, r.read().decode()[:120], flush=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
