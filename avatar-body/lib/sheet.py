"""Metrics on held-out frames + one comparison sheet per subject (ground truth | methods side by side)."""
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import torch

sys.path.insert(0, "/opt/enara")
from lib import body  # noqa: E402
from lib.common import W, load_subject, log  # noqa: E402

METHODS = [("gart", "GART"), ("g3da", "3DGS-Avatar"), ("exav", "ExAvatar"), ("exav_lbs", "ExAvatar (LBS part)"),
           ("exav_baked", "ExAvatar baked (browser file)")]


def mesh_render(verts, faces, K, H, Wd):
    """Painter's-algorithm Lambert render of a mesh (reference column for novel poses: there is no photo)."""
    img = np.full((H, Wd, 3), 255, np.uint8)
    v = verts
    uv = np.stack([v[:, 0] / v[:, 2] * K[0, 0] + K[0, 2], v[:, 1] / v[:, 2] * K[1, 1] + K[1, 2]], 1)
    tri = v[faces]
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-9
    shade = np.clip(-n[:, 2], 0, 1) * 0.75 + 0.2
    order = np.argsort(-tri[:, :, 2].mean(1))
    for f in order:
        if shade[f] <= 0.2:
            continue
        c = int(200 * shade[f])
        cv2.fillConvexPoly(img, np.round(uv[faces[f]] * 4).astype(np.int32), (c, c, int(c * 0.95)), lineType=cv2.LINE_AA, shift=2)
    return img


def crop_box(mask, pad=0.06, square=False):
    ys, xs = np.where(mask > 0)
    if len(xs) == 0:
        return 0, 0, mask.shape[1], mask.shape[0]
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    p = int(pad * max(x1 - x0, y1 - y0))
    return max(0, x0 - p), max(0, y0 - p), min(mask.shape[1], x1 + p), min(mask.shape[0], y1 + p)


def metrics(sid, device="cuda"):
    import lpips
    from skimage.metrics import structural_similarity
    d, z, info = load_subject(sid)
    lp = lpips.LPIPS(net="vgg").to(device)
    te = np.where(~z["train"])[0]
    res = {}
    for m, _ in METHODS:
        rd = W / "results" / m / sid / "test"
        if not rd.exists():
            continue
        ps, ss, ls = [], [], []
        for i in te:
            p = rd / f"{i:05d}.png"
            if not p.exists():
                continue
            gt = cv2.imread(str(d / f"images/{i:05d}.jpg")).astype(np.float32) / 255
            mk = cv2.imread(str(d / f"masks/{i:05d}.png"), cv2.IMREAD_GRAYSCALE)
            a = (mk.astype(np.float32) / 255)[..., None]
            gt = gt * a + (1 - a)
            pr = cv2.imread(str(p)).astype(np.float32) / 255
            if pr.shape != gt.shape:
                pr = cv2.resize(pr, (gt.shape[1], gt.shape[0]))
            x0, y0, x1, y1 = crop_box(mk)
            g, q = gt[y0:y1, x0:x1], pr[y0:y1, x0:x1]
            mse = float(((g - q) ** 2).mean())
            ps.append(10 * np.log10(1 / max(mse, 1e-10)))
            ss.append(structural_similarity(g, q, channel_axis=2, data_range=1.0))
            with torch.no_grad():
                tg = torch.tensor(g[..., ::-1].copy()).permute(2, 0, 1)[None].to(device) * 2 - 1
                tq = torch.tensor(q[..., ::-1].copy()).permute(2, 0, 1)[None].to(device) * 2 - 1
                ls.append(float(lp(tg, tq)))
        if ps:
            res[m] = dict(psnr=float(np.mean(ps)), ssim=float(np.mean(ss)), lpips=float(np.mean(ls)), n=len(ps))
    return res


def label(img, text, h=34):
    bar = np.full((h, img.shape[1], 3), 255, np.uint8)
    cv2.putText(bar, text, (6, h - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (20, 20, 20), 1, cv2.LINE_AA)
    return np.concatenate([bar, img], 0)


def fit_h(img, h):
    return cv2.resize(img, (max(1, int(img.shape[1] * h / img.shape[0])), h), interpolation=cv2.INTER_AREA)


def fit_box(img, bw, bh):
    """Scale img to fit inside bw x bh (keep aspect), centred on white."""
    h, w = img.shape[:2]
    s = min(bw / max(w, 1), bh / max(h, 1))
    r = cv2.resize(img, (max(1, int(w * s)), max(1, int(h * s))), interpolation=cv2.INTER_AREA)
    out = np.full((bh, bw, 3), 255, np.uint8)
    oy, ox = (bh - r.shape[0]) // 2, (bw - r.shape[1]) // 2
    out[oy:oy + r.shape[0], ox:ox + r.shape[1]] = r
    return out


def pad_w(img, w):
    if img.shape[1] >= w:
        return img[:, :w]
    p = np.full((img.shape[0], w - img.shape[1], 3), 255, np.uint8)
    return np.concatenate([img, p], 1)


def make_sheet(sid, met, stats, device="cuda"):
    d, z, info = load_subject(sid)
    H, Wd = int(z["H"]), int(z["W"])
    te = np.where(~z["train"])[0]
    pick = [te[int(f * (len(te) - 1))] for f in (0.15, 0.5, 0.85)]
    K = z["K"]
    names = [str(n) for n in z["novel_names"]]
    # SMPL-X meshes for the novel-pose reference column + hand zoom boxes
    lay = body.smplx_layer(device, len(names))
    f = lambda a: torch.tensor(np.asarray(a), dtype=torch.float32, device=device)
    with torch.no_grad():
        P = {k: f(z[f"novel_{k}"]) for k in ("go", "body", "lh", "rh", "jaw", "transl")}
        P["betas"] = f(z["smplx_betas"][:1])
        P["expr"] = torch.zeros(len(names), 10, device=device)
        o = body.smplx_forward(lay, P)
        NV, NJ = o.vertices.cpu().numpy(), o.joints.cpu().numpy()
        lay1 = body.smplx_layer(device, len(pick))
        Q = {k: f(z[f"smplx_{k}"][pick]) for k in ("go", "body", "lh", "rh", "jaw", "transl", "expr")}
        Q["betas"] = f(z["smplx_betas"][:1])
        TJ = body.smplx_forward(lay1, Q).joints.cpu().numpy()
    faces = lay.faces.astype(np.int64)
    proj = lambda p: np.array([p[0] / p[2] * K[0, 0] + K[0, 2], p[1] / p[2] * K[1, 1] + K[1, 2]])
    cols = [("gt", "Ground truth / pose")] + [(m, n) for m, n in METHODS if (W / "results" / m / sid).exists()]
    rows = []
    RH, GAP = 420, 10
    BW, HW = int(RH * 0.95), RH // 3
    TW = BW + HW
    for kind, key in [("test", i) for i in pick] + [("novel", n) for n in names]:
        tiles = []
        if kind == "test":
            gt = cv2.imread(str(d / f"images/{key:05d}.jpg"))
            mk = cv2.imread(str(d / f"masks/{key:05d}.png"), cv2.IMREAD_GRAYSCALE)
            a = (mk.astype(np.float32) / 255)[..., None]
            ref = (gt * a + 255 * (1 - a)).astype(np.uint8)
            box_mask = mk
            wr = proj(TJ[pick.index(key), 21])
        else:
            k = names.index(key)
            ref = mesh_render(NV[k], faces, K, H, Wd)
            box_mask = (ref.min(2) < 250).astype(np.uint8)
            wr = proj(NJ[k, 21])
        imgs = {"gt": ref}
        for m, _ in cols[1:]:
            p = W / "results" / m / sid / kind / (f"{key:05d}.png" if kind == "test" else f"{key}.png")
            im = cv2.imread(str(p)) if p.exists() else np.full((H, Wd, 3), 230, np.uint8)
            if im.shape[:2] != (H, Wd):
                im = cv2.resize(im, (Wd, H))
            imgs[m] = im
            box_mask = box_mask | (im.min(2) < 245).astype(np.uint8)
        x0, y0, x1, y1 = crop_box(box_mask, 0.04)
        # right-hand zoom (pointing / writing hand)
        hs = int(0.12 * max(y1 - y0, 1))
        hx0, hy0 = int(np.clip(wr[0] - hs, 0, Wd - 2 * hs)), int(np.clip(wr[1] - hs, 0, H - 2 * hs))
        for c, _ in cols:
            body_t = fit_box(imgs[c][y0:y1, x0:x1], BW, RH)
            hand_t = cv2.resize(imgs[c][hy0:hy0 + 2 * hs, hx0:hx0 + 2 * hs], (HW, HW))
            col = np.concatenate([body_t, np.concatenate(
                [hand_t, np.full((RH - HW, HW, 3), 255, np.uint8)], 0)], 1)
            tiles.append(col)
        sep = np.full((RH, GAP, 3), 255, np.uint8)
        rowimg = np.concatenate([sep] + sum([[t, sep] for t in tiles], []), 1)
        title = f"held-out frame {key}" if kind == "test" else f"novel pose: {key} (reference = SMPL-X pose, no photo)"
        rows.append(label(rowimg, title, 30))
    # header with method names + metrics
    w = max(r.shape[1] for r in rows)
    rows = [pad_w(r, w) for r in rows]
    head = np.full((70, w, 3), 255, np.uint8)
    for k, (m, n) in enumerate(cols):
        x = GAP + k * (TW + GAP)
        cv2.putText(head, n, (x, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (0, 0, 0), 2, cv2.LINE_AA)
        if m in met:
            s = met[m]
            st = stats.get(m, {})
            t = f"PSNR {s['psnr']:.2f} SSIM {s['ssim']:.3f} LPIPS {s['lpips']:.3f}"
            cv2.putText(head, t, (x, 48), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (40, 40, 40), 1, cv2.LINE_AA)
            if st.get("n_gauss"):
                cv2.putText(head, f"{st['n_gauss'] / 1000:.0f}k Gaussians, train {st.get('train_s', 0) / 60:.0f} min", (x, 65), cv2.FONT_HERSHEY_SIMPLEX, 0.42,
                            (90, 90, 90), 1, cv2.LINE_AA)
    title = np.full((44, w, 3), 255, np.uint8)
    cv2.putText(title, f"ENARA body bench j0 - subject {sid} ({info['cfg'].get('label', '')}) - right: right-hand zoom",
                (8, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2, cv2.LINE_AA)
    sheet = np.concatenate([title, head] + rows, 0)
    if sheet.shape[1] > 3000:
        sheet = cv2.resize(sheet, (3000, int(sheet.shape[0] * 3000 / sheet.shape[1])), interpolation=cv2.INTER_AREA)
    return sheet


def run(sids):
    out = {}
    allm = {}
    for sid in sids:
        if not (W / "subjects" / sid / "fits.npz").exists():
            continue
        met = metrics(sid)
        stats = {}
        for m, _ in METHODS:
            p = W / "results" / m / sid / "stats.json"
            if p.exists():
                stats[m] = json.loads(p.read_text())
        allm[sid] = {"metrics": met, "stats": stats}
        sheet = make_sheet(sid, met, stats)
        (W / "sheets").mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(W / "sheets" / f"sheet_{sid}.png"), sheet)
        out[f"sheet_{sid}.png"] = cv2.imencode(".png", sheet)[1].tobytes()
        log(sid, json.dumps(met))
    (W / "sheets" / "metrics.json").write_text(json.dumps(allm, indent=1, default=float))
    out["metrics.json"] = json.dumps(allm, indent=1, default=float).encode()
    return out
