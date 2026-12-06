"""Fix pass, step 1 (CPU): which clip frames to pre-render shapes on (head-pose clusters) and which moments of the
training audio give the mouth shapes. Writes inputs/reps.json for the GPU job."""
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA

PREP = Path(sys.argv[1])
P_POSES, K = int(sys.argv[2]) if len(sys.argv) > 2 else 20, 16
GEST = ["listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"]
G = json.loads((PREP / "lib/geom.json").read_text())
R0 = np.array(G["g_listen"]["R"][0]).reshape(3, 3)


def rotvec(R, hcl=12.0):  # the renderer's clamped head rotation relative to the start pose, as a rotation vector (deg)
    D = R0.T @ R
    th = np.degrees(np.arccos(np.clip((np.trace(D) - 1) / 2, -1, 1)))
    if th < 1e-3:
        return np.zeros(3)
    w = np.array([D[2, 1] - D[1, 2], D[0, 2] - D[2, 0], D[1, 0] - D[0, 1]]) / (2 * np.sin(np.radians(th)))
    return w * hcl * np.tanh(th / hcl)


rows, X = [], []
for ci, g in enumerate(GEST):
    for fi in range(G[f"g_{g}"]["n"]):
        rows.append((ci, fi))
        X.append(rotvec(np.array(G[f"g_{g}"]["R"][fi]).reshape(3, 3)))
X = np.array(X)
km = KMeans(P_POSES, n_init=10, random_state=0).fit(X)
reps = []
for p in range(P_POSES):
    idx = np.where(km.labels_ == p)[0]
    j = idx[np.argmin(np.linalg.norm(X[idx] - km.cluster_centers_[p], axis=1))]
    reps.append(list(map(int, rows[j])))
pose_of = {f"{rows[i][0]}:{rows[i][1]}": int(km.labels_[i]) for i in range(len(rows))}
spread = float(np.mean(np.linalg.norm(X - km.cluster_centers_[km.labels_], axis=1)))

# mouth moments: cluster the renderer's lower face on the frozen frame while it speaks the training audio
cap, P = cv2.VideoCapture(str(PREP / "frozen.mp4")), []
while True:
    ok, f = cap.read()
    if not ok:
        break
    P.append(cv2.resize(f[33 + 140:33 + 256, 637 + 80:637 + 210], (65, 58), interpolation=cv2.INTER_AREA))
P = np.array(P, np.float32).reshape(len(P), -1)
Z = PCA(24, random_state=0).fit_transform(P)
mk = KMeans(K, n_init=10, random_state=0).fit(Z)
tks, labels = [], mk.labels_.copy()
for k in range(K):
    idx = np.where(labels == k)[0]
    tks.append(int(idx[np.argmin(np.linalg.norm(Z[idx] - mk.cluster_centers_[k], axis=1))]))
out = {"reps": reps, "pose_of": pose_of, "pose_spread_deg": round(spread, 2), "tks": tks,
       "labels": labels.tolist(), "pose_rot_deg": np.round(km.cluster_centers_, 2).tolist()}
p = Path(__file__).resolve().parents[1] / "inputs" / "reps.json"
p.write_text(json.dumps(out))
print("poses", P_POSES, "mean spread deg", round(spread, 2), "reps", reps, "tks", tks)
