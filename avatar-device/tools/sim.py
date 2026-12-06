"""Python twin of the v2 compositor: composite clip frame + shapes, for checking the look without a browser."""
import json, sys, os
import cv2, numpy as np
import os; P = os.environ["PACK"]
m = json.load(open(f"{P}/manifest.json"))
AT = {k: cv2.imread(f"{P}/{m[k]['atlas']}").astype(np.float32) / 255 for k in ("lower", "upper")}
MK = {k: cv2.imread(f"{P}/{m[k]['mask']}", 0).astype(np.float32) / 255 for k in ("lower", "upper")}
_cache = {}
def frames(name):
    if name not in _cache:
        cap, F = cv2.VideoCapture(f"{P}/{m['clips'][name]['url']}"), []
        while True:
            ok, f = cap.read()
            if not ok: break
            F.append(f.astype(np.float32) / 255)
        _cache[name] = F
    return _cache[name]
def cell(k, pose, c):
    L = m[k]; cw, ch = L['cw'], L['ch']
    a = AT[k]; H, W = a.shape[:2]; cwp, chp = W / L['cols'], H / m['poses']
    x = a[int(round(pose * chp)):int(round((pose + 1) * chp)), int(round(c * cwp)):int(round((c + 1) * cwp))]
    return cv2.resize(x, (cw, ch), interpolation=cv2.INTER_AREA) + 0.035
def ratio(k, pose, idx, w, amt):
    n = cell(k, pose, 0); lr = sum(wi * np.log(cell(k, pose, i + 1) / n) for i, wi in zip(idx, w))
    mk = cv2.resize(MK[k], (n.shape[1], n.shape[0]))
    return np.exp(np.clip(lr * mk[..., None] * amt, -1.8, 1.3))
def comp(name, fi, mouth=None, expr=None, fi_geom=None):
    f = frames(name)[fi].copy(); g = m['geom'][name][fi if fi_geom is None else fi_geom]; pose = int(g[0])
    for k, o, spec, gate in (("upper", 7, expr, g[14]), ("lower", 1, mouth, g[13])):
        if not spec: continue
        n = cell(k, pose, 0); ls = sum(w * np.log(cell(k, pose, i + 1)) for i, w in spec) + (1 - sum(w for _, w in spec)) * np.log(n)
        mk = cv2.resize(MK[k], (n.shape[1], n.shape[0])) * gate
        A = np.array(g[o:o + 6], np.float32).reshape(2, 3); sz = (f.shape[1], f.shape[0])
        W = lambda x, b: cv2.warpAffine(x, A, sz, flags=cv2.INTER_LINEAR, borderValue=b)
        dl = W(np.clip((ls - np.log(n)) * mk[..., None], -1.8, 1.3), (0, 0, 0)); LS = W(ls, (0, 0, 0)); D = W(mk, 0)[..., None]
        lc = np.log(f + 0.035); o1 = lc + dl
        if os.environ.get("CLAMP", "1") == "1":
            T = lc * (1 - D) + LS * D; o1 = np.clip(o1, T - 0.22, T + 0.22)
        f = np.exp(o1) - 0.035
    return np.clip(f, 0, 1)
