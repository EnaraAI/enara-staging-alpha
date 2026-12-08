"""Head motion per clip and the rhythm pieces of the motion set (motion plan 2a; no compute: runs on the CI runner).
usage: motion_pieces.py lib.npz meta.json motion_gen.json  (meta.json is rewritten with "pieces" and "motion")
Per clip, from the MuseTalk materials: face-box centre (head) range p2..p98 and mean frame step, px at the 1100x550
canvas; brow lift = (eye line - brow centre) / eye distance. Pieces: nod = the frame 6 before each downward head
peak (more than half the clip's largest dip below the start pose, at least 1.5 px) of the nod clips; brow (the question cue) = the frame 6 before the brow-lift peak of the brow clip."""
import json
import sys

import numpy as np

z = np.load(sys.argv[1])
meta = json.load(open(sys.argv[2]))
cfg = json.load(open(sys.argv[3]))
pc = cfg.get("pieces_from", {"nod": ["s_nod"], "brow": ["s_nodbrow"]})
names, lens = meta["names"], meta["lens"]
off = np.concatenate([[0], np.cumsum(lens)[:-1]]).astype(int)
motion, pieces = {}, {"nod": [], "brow": []}
for ci, (nm, o, n) in enumerate(zip(names, off, lens)):
    b = z["box"][o:o + n].astype(float)
    br = z["brow"][o:o + n].astype(float)
    cx, cy = (b[:, 0] + b[:, 2]) / 2, (b[:, 1] + b[:, 3]) / 2
    lift = ((br[:, :, 3] - br[:, :, 1]).mean(1)) / np.maximum(z["iod"][o:o + n], 1)
    rg = lambda v: round(float(np.percentile(v, 98) - np.percentile(v, 2)), 2)  # noqa: E731
    motion[nm] = {"head_dx_range": rg(cx), "head_dy_range": rg(cy),
                  "head_step": round(float(np.abs(np.diff(cx)).mean() + np.abs(np.diff(cy)).mean()), 3),
                  "brow_lift_range": round(float(lift.max() - lift.min()), 3)}
    if nm in pc["nod"]:
        d = cy - cy[:3].mean()  # down from the start pose
        th = max(1.5, 0.5 * float(d.max()))
        for f in range(3, n - 3):
            if d[f] > th and d[f] == d[max(0, f - 8):f + 9].max() and d[f] > d[f - 1]:
                if not pieces["nod"] or pieces["nod"][-1][0] != ci or f - 6 - pieces["nod"][-1][1] >= 15:
                    pieces["nod"].append([ci, max(0, f - 6)])  # one piece per nod (plateaus of the integer boxes)
    if nm in pc["brow"]:
        f = int(np.argmax(lift))
        pieces["brow"].append([ci, max(0, f - 6)])
meta["pieces"], meta["motion"] = pieces, motion
json.dump(meta, open(sys.argv[2], "w"))
for k, v in motion.items():
    print(f"MOTION {k:<10} " + json.dumps(v))
print("PIECES " + json.dumps(pieces))
