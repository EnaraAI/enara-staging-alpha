"""ENARA lip-sync scorer (plan step r-m) on Modal: fetch pretrained SyncNet, prepare LRW-AR, fine-tune, evaluate, score.

    modal run avatar-sync/modal_sync.py --stage fetch|prep|train|score [--tiny N] [--steps S] --out DIR

* Launched from GitHub Actions (.github/workflows/avatar-sync.yml). Modal reads its token from the environment.
* Reads LRW-AR shards from the Modal Volume `avatar-data-cache` (/datasets/lrwar/shards, never written); writes
  only to our own Volume `avatar-sync-work` under /syncscore/ (mounted at /work; tiny runs: /work/syncscore/_tiny/),
  packed: a few files per shard, no per-clip or per-frame files. Small results (json, png) come back to --out for the
  Actions artifact.
* Every function prints `SPEND <stage> <usd>` (Modal list prices: L4 GPU, CPU cores, memory).
"""
import io
import json
import os
import sys
import time
from pathlib import Path

import modal

sys.path.insert(0, str(Path(__file__).parent))
APP = os.environ.get("SYNC_APP", "avatar-sync")
CPU_USD_PER_CORE_S = 0.0000131
MEM_USD_PER_GIB_S = 0.00000222
L4_USD_PER_S = 0.000222
W2L_REPO, W2L_FILE = "camenduru/Wav2Lip", "checkpoints/lipsync_expert.pth"
W2L_SHA256 = "9b9936c721696446eeed353032cab242a8cf0eed8c46cde540366f6ae5493be5"
N_SHARDS = 50

app = modal.App(APP)
data_vol = modal.Volume.from_name("avatar-data-cache")             # read only: never written here
vol = modal.Volume.from_name("avatar-sync-work", create_if_missing=True)  # our own outputs (data volume is at its file limit)
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install(
        "torch==2.4.1", "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "mediapipe==0.10.14",
        "librosa==0.10.2.post1", "soundfile==0.12.1", "scipy==1.13.1", "matplotlib==3.9.2",
        "huggingface_hub==0.34.4",
    )
    .env({"PYTHONUNBUFFERED": "1", "HF_HUB_DISABLE_TELEMETRY": "1"})
    .add_local_python_source("syncscore")
)
FN = dict(image=image, volumes={"/data": data_vol, "/work": vol})
DS = Path("/data/datasets/lrwar")
WORK0 = Path("/work/syncscore")


def work(tiny):
    w = WORK0 / "_tiny" if tiny else WORK0
    w.mkdir(parents=True, exist_ok=True)
    return w


class Meter:
    def __init__(self, cores, mem_gib, gpu_usd_s=0.0):
        self.t0, self.rate = time.time(), cores * CPU_USD_PER_CORE_S + mem_gib * MEM_USD_PER_GIB_S + gpu_usd_s

    def usd(self):
        return (time.time() - self.t0) * self.rate

    def sec(self):
        return time.time() - self.t0


# ----------------------------------------------------------------------------------------------- fetch
@app.function(**FN, cpu=2, memory=4096, timeout=1800)
def fetch(tiny: int = 0) -> dict:
    """Wav2Lip expert SyncNet from a public HF mirror (anonymous, once), converted to a plain state_dict."""
    import hashlib

    import torch
    from huggingface_hub import hf_hub_download

    from syncscore.core import build_model

    m = Meter(2, 4)
    dst = WORK0 / "pretrained"
    out = dst / "wav2lip_syncnet.pt"
    info = {"source": f"hf://{W2L_REPO}/{W2L_FILE}"}
    if not out.exists():
        p = Path(hf_hub_download(W2L_REPO, W2L_FILE, local_dir=str(dst / "hf")))
        sha = hashlib.sha256(p.read_bytes()).hexdigest()
        info["sha256_ok"] = sha == W2L_SHA256
        assert info["sha256_ok"], f"sha256 mismatch {sha}"
        ck = torch.load(p, map_location="cpu", weights_only=True)
        sd = ck.get("state_dict", ck)
        sd = {k.replace("module.", "", 1): v for k, v in sd.items()}
        net = build_model()
        missing, unexpected = net.load_state_dict(sd, strict=False)
        assert not unexpected and set(missing) <= {"logit_scale"}, (missing, unexpected)
        torch.save(net.state_dict(), out)
        info.update(global_step=ck.get("global_step"), keys=len(sd))
        vol.commit()
    else:
        info["cached"] = True
    net = build_model()
    net.load_state_dict(torch.load(out, map_location="cpu", weights_only=True))
    info.update(params_m=round(sum(p.numel() for p in net.parameters()) / 1e6, 2), path=str(out),
                bytes=out.stat().st_size, usd=round(m.usd(), 4), sec=round(m.sec(), 1))
    return info


# ------------------------------------------------------------------------------------------------ prep
@app.function(**FN, cpu=1, memory=4096, timeout=3600)
def prep_shard(i: int, tiny: int = 0) -> dict:
    """One LRW-AR tar shard -> frames.npy (N, 56, 104, 3) uint8 lower-face patches, mel.npy (M, 80) f16, index."""
    import tarfile
    import tempfile

    import cv2
    import numpy as np
    import soundfile as sf

    from syncscore import core

    m = Meter(1, 4)
    shard = f"lrwar-{i:04d}"
    out = work(tiny) / "prep" / shard
    if (out / "index.json").exists():
        return {"shard": shard, "skipped": True, "usd": 0.0}
    out.mkdir(parents=True, exist_ok=True)
    groups = {}
    with tarfile.open(DS / "shards" / f"{shard}.tar") as tf:
        for mem in tf.getmembers():
            key, ext = mem.name.rsplit(".", 1)
            groups.setdefault(key, {})[ext] = tf.extractfile(mem).read()
    keys = sorted(groups)[: tiny or None]
    frames, mels, index, lipstat, preview = [], [], [], [], []
    f0 = m0 = 0
    x0, y0, side = core.FACE_BOX
    s = 96.0 / side
    with tempfile.TemporaryDirectory() as td:
        for k in keys:
            g = groups[k]
            meta = json.loads(g["json"])
            p = Path(td) / "c.mp4"
            p.write_bytes(g["mp4"])
            fr = core.read_crop_video(p)
            w, sr = sf.read(io.BytesIO(g["wav"]), dtype="float32", always_2d=True)
            mel = core.melspec(w.mean(1))
            n = len(fr)
            if n < core.T + 2:
                continue
            need = core.mel_start(n - core.T) + core.MEL_STEP
            if len(mel) < need:
                mel = np.concatenate([mel, np.full((need - len(mel), 80), -4, np.float32)])
            lips = np.load(io.BytesIO(g["npz"]))["lips"].astype(np.float32) * 256  # crop px
            u = s * (lips[..., 0] - x0) + core.MARGIN - core.MARGIN    # in the centred 48x96 patch
            v = s * (lips[..., 1] - y0) - 48
            ok = np.isfinite(u)
            lipstat.append([np.mean((u[ok] >= 0) & (u[ok] < 96) & (v[ok] >= 0) & (v[ok] < 48)),
                            float(np.nanmean(v)), float(np.nanmean(u))])
            if len(preview) < 6:
                c = cv2.resize(fr[n // 2], None, fx=2, fy=2, interpolation=cv2.INTER_NEAREST)
                preview.append(c)
            frames.append(fr)
            mels.append(mel.astype(np.float16))
            index.append({"key": k, "shard": shard, "word": meta.get("word"), "split": meta.get("split"), "source": meta.get("source"),
                          "f0": f0, "n": n, "m0": m0, "nm": len(mel)})
            f0 += n
            m0 += len(mel)
    np.save(out / "frames.npy", np.concatenate(frames))
    np.save(out / "mel.npy", np.concatenate(mels))
    (out / "index.json").write_text(json.dumps(index, ensure_ascii=False))
    vol.commit()
    ls = np.array(lipstat)
    res = {"shard": shard, "clips": len(index), "frames": f0,
           "splits": {sp: sum(1 for r in index if r["split"] == sp) for sp in {r["split"] for r in index}},
           "lips_in_patch": round(float(ls[:, 0].mean()), 4), "lips_v_mean": round(float(ls[:, 1].mean()), 1),
           "lips_u_mean": round(float(ls[:, 2].mean()), 1), "usd": m.usd()}
    if i == 0 and preview:
        res["preview_png"] = cv2.imencode(".png", np.concatenate(preview, 1))[1].tobytes()
    return res


def shard_ids(tiny):
    return [0, 25, 49] if tiny else list(range(N_SHARDS))


# ----------------------------------------------------------------------------------------------- train
def load_prep(tiny, device):
    """All prepared shards -> GPU uint8 frames, f16 mel, per-clip tables (numpy) with global offsets."""
    import numpy as np
    import torch

    idx, F, M = [], 0, 0
    dirs = [work(tiny) / "prep" / f"lrwar-{i:04d}" for i in shard_ids(tiny)]
    dirs = [d for d in dirs if (d / "index.json").exists()]
    metas = []
    for d in dirs:
        ix = json.loads((d / "index.json").read_text())
        fs = np.load(d / "frames.npy", mmap_mode="r").shape[0]
        ms = np.load(d / "mel.npy", mmap_mode="r").shape[0]
        metas.append((d, F, M))
        for r in ix:
            idx.append({**r, "f0": r["f0"] + F, "m0": r["m0"] + M})
        F += fs
        M += ms
    frames = torch.empty((F, 56, 104, 3), dtype=torch.uint8, device=device)
    mel = torch.empty((M, 80), dtype=torch.float16, device=device)
    for d, f, mm in metas:
        a = np.load(d / "frames.npy")
        frames[f:f + len(a)] = torch.from_numpy(a).to(device)
        b = np.load(d / "mel.npy")
        mel[mm:mm + len(b)] = torch.from_numpy(b).to(device)
        del a, b
    return idx, frames, mel


def eval_clips(model, clips, frames, mel, shifts=(0, 5, 10), bs=1024):
    """Full-clip offset search for each clip, at the given simulated audio delays."""
    import numpy as np
    import torch

    from syncscore import core

    model.eval()
    res = {s: [] for s in shifts}
    ar5 = torch.arange(core.T, device=frames.device)
    ar16 = torch.arange(core.MEL_STEP, device=frames.device)
    M = core.MARGIN
    for g in range(0, len(clips), 64):
        grp = clips[g:g + 64]
        fi, mi, cut = [], [], [0]
        for c in grp:
            W = c["n"] - core.T + 1
            st = np.arange(W)
            fi.append(c["f0"] + st)
            mi.append(c["m0"] + (16 * st) // 5)
            cut.append(cut[-1] + W)
        fi = torch.from_numpy(np.concatenate(fi)).to(frames.device)
        mi = torch.from_numpy(np.concatenate(mi)).to(frames.device)
        V, A = [], []
        with torch.no_grad(), torch.autocast("cuda", dtype=torch.bfloat16):
            for i in range(0, len(fi), bs):
                v = frames[fi[i:i + bs, None] + ar5][:, :, M:M + 48, M:M + 96]
                a = mel[mi[i:i + bs, None] + ar16].transpose(1, 2).unsqueeze(1).float()
                V.append(model.embed_face(core.to_face_tensor(v)).float())
                A.append(model.embed_audio(a).float())
        V = torch.cat(V).cpu().numpy()
        A = torch.cat(A).cpu().numpy()
        for j in range(len(grp)):
            for s in shifts:
                r = core.summarize(core.offset_curve(V[cut[j]:cut[j + 1]], A[cut[j]:cut[j + 1]], shift=s))
                res[s].append(r)
    return res


def metrics(res):
    import numpy as np

    out = {}
    for s, rows in res.items():
        rows = [r for r in rows if r["offset"] is not None]
        off = np.array([r["offset"] for r in rows])
        conf = np.array([r["confidence"] for r in rows])
        c0 = np.array([r["conf_at0"] if r["conf_at0"] is not None else np.nan for r in rows])
        dist = np.array([r["distance"] for r in rows])
        out[f"shift{s}"] = {
            "n": len(rows), "offset_acc_pm1": round(float(np.mean(np.abs(off - s) <= 1)), 4),
            "offset_exact": round(float(np.mean(off == s)), 4),
            "conf_mean": round(float(conf.mean()), 3), "conf_median": round(float(np.median(conf)), 3),
            "conf_at0_mean": round(float(np.nanmean(c0)), 3), "conf_at0_median": round(float(np.nanmedian(c0)), 3),
            "dist_mean": round(float(dist.mean()), 3)}
    return out


@app.function(**FN, gpu="L4", cpu=4, memory=24576, timeout=3 * 3600)
def train(tiny: int = 0, steps: int = 6000, bs: int = 256, lr: float = 1e-4, eval_every: int = 1000,
          max_min: float = 75.0) -> dict:
    import math
    import random

    import numpy as np
    import torch
    import torch.nn.functional as Fn

    from syncscore import core

    m = Meter(4, 24, L4_USD_PER_S)
    dev = "cuda"
    torch.manual_seed(0)
    random.seed(0)
    W = work(tiny)
    idx, frames, mel = load_prep(tiny, dev)
    print(f"loaded {len(idx)} clips, {frames.shape[0]} frames ({frames.numel() / 1e9:.1f} GB) in {m.sec():.0f}s",
          flush=True)
    splits = {sp: [c for c in idx if c["split"] == sp] for sp in ("train", "val", "test")}
    print({k: len(v) for k, v in splits.items()}, flush=True)
    if tiny:  # tiny shards may not hold every split
        for sp in ("val", "test"):
            splits[sp] = splits[sp] or idx[:20]
    train_c = splits["train"] or idx
    rng = np.random.default_rng(0)
    val_c = [splits["val"][i] for i in sorted(rng.choice(len(splits["val"]), min(400, len(splits["val"])),
                                                         replace=False))]
    # window tables
    cn = np.array([c["n"] for c in train_c])
    cf0 = torch.tensor([c["f0"] for c in train_c], device=dev)
    cm0 = torch.tensor([c["m0"] for c in train_c], device=dev)
    cnn = torch.tensor(cn, device=dev)
    wc = torch.from_numpy(np.repeat(np.arange(len(train_c)), cn - core.T + 1)).to(dev)
    ws = torch.from_numpy(np.concatenate([np.arange(n - core.T + 1) for n in cn])).to(dev)
    print(f"train windows {len(wc)}", flush=True)

    model = core.build_model()
    model.load_state_dict(torch.load(WORK0 / "pretrained" / "wav2lip_syncnet.pt", map_location="cpu",
                                     weights_only=True), strict=False)
    model = model.to(dev)
    log = {"pretrained": {}, "evals": [], "loss": []}
    t = time.time()
    log["pretrained"]["val"] = metrics(eval_clips(model, val_c, frames, mel, shifts=(0, 5)))
    print("pretrained val", json.dumps(log["pretrained"]["val"]), f"({time.time() - t:.0f}s)", flush=True)

    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    warm = min(200, steps // 10 + 1)
    sched = torch.optim.lr_scheduler.LambdaLR(
        opt, lambda k: min(1.0, (k + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(k, steps) / steps)))
    K = 8
    ar5 = torch.arange(core.T, device=dev)
    ar16 = torch.arange(core.MEL_STEP, device=dev)
    ar48 = torch.arange(48, device=dev)
    ar96 = torch.arange(96, device=dev)
    bidx = torch.arange(bs, device=dev)

    def audio(c, s):  # c, s: (...,) -> (..., 1, 80, 16)
        mi = cm0[c] + (16 * s) // 5
        return mel[mi[..., None] + ar16].transpose(-1, -2).unsqueeze(-3).float()

    best, best_state, step = -1.0, None, 0
    for step in range(1, steps + 1):
        model.train()
        j = torch.randint(0, len(wc), (bs,), device=dev)
        c, s = wc[j], ws[j]
        n = cnn[c]
        # video: random 48x96 crop inside the 56x104 patch, random flip, random gain
        oy = torch.randint(0, 2 * core.MARGIN + 1, (bs,), device=dev)
        ox = torch.randint(0, 2 * core.MARGIN + 1, (bs,), device=dev)
        fi = cf0[c][:, None] + s[:, None] + ar5                         # (B, 5)
        v = frames[fi[:, :, None, None], (oy[:, None] + ar48)[:, None, :, None],
                   (ox[:, None] + ar96)[:, None, None, :]]               # (B, 5, 48, 96, 3)
        flip = torch.rand(bs, device=dev) < 0.5
        v = torch.where(flip[:, None, None, None, None], v.flip(3), v)
        face = core.to_face_tensor(v) * (0.85 + 0.3 * torch.rand(bs, 1, 1, 1, device=dev))
        face = face.clamp(0, 1)
        # audio: aligned + K shifted from the same clip (|d| in 2..15, inside the clip)
        lo = torch.clamp(-s, min=-core.VSHIFT)
        hi = torch.clamp(n - core.T - s, max=core.VSHIFT)
        d = lo[:, None] + (torch.rand(bs, K, device=dev) * (hi - lo + 1)[:, None]).long()
        d = torch.minimum(d, hi[:, None])
        valid = d.abs() >= 2
        a_pos = audio(c, s)
        a_sh = audio(c[:, None].expand(bs, K), s[:, None] + d).reshape(bs * K, 1, 80, 16)
        with torch.autocast("cuda", dtype=torch.bfloat16):
            ev = model.embed_face(face).float()
            ea = model.embed_audio(torch.cat([a_pos, a_sh])).float()
        ep, esh = ea[:bs], ea[bs:].view(bs, K, -1)
        scale = model.logit_scale.exp().clamp(max=100)
        same = (c[:, None] == c[None, :]) & ~torch.eye(bs, dtype=torch.bool, device=dev)
        l_va = (scale * ev @ ep.T).masked_fill(same, -1e4)
        l_sh = (scale * torch.einsum("bd,bkd->bk", ev, esh)).masked_fill(~valid, -1e4)
        loss_v = Fn.cross_entropy(torch.cat([l_va, l_sh], 1), bidx)
        loss_a = Fn.cross_entropy((scale * ep @ ev.T).masked_fill(same, -1e4), bidx)
        loss = 0.5 * (loss_v + loss_a)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
        sched.step()
        if step % 50 == 0 or step == 1:
            acc = (torch.cat([l_va, l_sh], 1).argmax(1) == bidx).float().mean().item()
            log["loss"].append([step, round(loss.item(), 4), round(acc, 4), round(scale.item(), 2)])
            if step % 200 == 0 or step == 1:
                print(f"step {step} loss {loss.item():.4f} acc {acc:.3f} scale {scale.item():.1f} "
                      f"t {m.sec():.0f}s usd {m.usd():.3f}", flush=True)
        last = step == steps or m.sec() > max_min * 60
        if step % eval_every == 0 or last:
            ev_ = metrics(eval_clips(model, val_c, frames, mel, shifts=(0, 5)))
            sc = (ev_["shift0"]["offset_acc_pm1"] + ev_["shift5"]["offset_acc_pm1"]) / 2 \
                + 0.01 * ev_["shift0"]["conf_mean"]
            log["evals"].append({"step": step, "score": round(sc, 4), **ev_})
            print("val", step, json.dumps(ev_), flush=True)
            if sc > best:
                best = sc
                best_state = {k: v.detach().clone() for k, v in model.state_dict().items()}
                log["best_step"] = step
        if last:
            break
    log["steps_done"] = step
    model.load_state_dict(best_state)
    ck = W / "ckpt" / "syncnet_ar.pt"
    ck.parent.mkdir(parents=True, exist_ok=True)
    torch.save({k: v.cpu() for k, v in best_state.items()}, ck)
    vol.commit()
    # test: fine-tuned and pretrained
    out = {}
    test_res = eval_clips(model, splits["test"], frames, mel)
    out["finetuned"] = metrics(test_res)
    pre = core.build_model()
    pre.load_state_dict(torch.load(WORK0 / "pretrained" / "wav2lip_syncnet.pt", map_location="cpu",
                                   weights_only=True), strict=False)
    pre_res = eval_clips(pre.to(dev), splits["test"], frames, mel)
    out["pretrained"] = metrics(pre_res)
    arrays = {}
    for tag, rr in (("ft", test_res), ("pre", pre_res)):
        for s, rows in rr.items():
            for f in ("confidence", "conf_at0", "distance", "offset"):
                arrays[f"{tag}_s{s}_{f}"] = np.array([np.nan if r[f] is None else r[f] for r in rows], np.float32)
    buf = io.BytesIO()
    np.savez_compressed(buf, **arrays)
    (W / "eval").mkdir(exist_ok=True)
    (W / "eval" / "test_arrays.npz").write_bytes(buf.getvalue())
    log["test"] = out
    log["usd"] = round(m.usd(), 4)
    log["sec"] = round(m.sec(), 1)
    log["ckpt"] = str(ck)
    (W / "eval" / "train_log.json").write_text(json.dumps(log, indent=1))
    vol.commit()
    print("TEST", json.dumps(out), flush=True)
    return {"log": log, "test_arrays_npz": buf.getvalue()}


# ----------------------------------------------------------------------------------------------- score
@app.function(**FN, cpu=4, memory=8192, timeout=3600)
def score_videos(videos: dict, tiny: int = 0, n_anchor: int = 30) -> dict:
    """Score uploaded videos (name -> bytes) and n_anchor LRW-AR test clips (as mp4 with audio), with fine-tuned and pretrained
    weights; build the contact sheet."""
    import tempfile

    import numpy as np
    import torch

    import syncscore

    torch.set_num_threads(4)
    m = Meter(4, 8)
    W = work(tiny)
    cks = {"finetuned": W / "ckpt" / "syncnet_ar.pt", "pretrained": WORK0 / "pretrained" / "wav2lip_syncnet.pt"}
    models = {k: syncscore.load_model(p) for k, p in cks.items()}
    rows = []
    with tempfile.TemporaryDirectory() as td:
        items = []
        for name, b in videos.items():
            p = Path(td) / name
            p.write_bytes(b)
            items.append((name, p, "ours"))
        idx = []
        for i in shard_ids(tiny):
            f = W / "prep" / f"lrwar-{i:04d}" / "index.json"
            if f.exists():
                idx += json.loads(f.read_text())
        test = [c for c in idx if c["split"] == "test"] or idx
        rnd = np.random.default_rng(1)
        pick = [test[i] for i in sorted(rnd.choice(len(test), min(n_anchor, len(test)), replace=False))]
        # LRW-AR anchors through the full path: the shard's face-crop mp4 + wav muxed into one mp4 with audio
        import subprocess
        import tarfile

        for sh in sorted({c["shard"] for c in pick}):
            want = {c["key"] for c in pick if c["shard"] == sh}
            with tarfile.open(DS / "shards" / f"{sh}.tar") as tf:
                for mem in tf.getmembers():
                    k, ext = mem.name.rsplit(".", 1)
                    if k in want and ext in ("mp4", "wav"):
                        (Path(td) / f"a_{k}.{ext}").write_bytes(tf.extractfile(mem).read())
            for k in sorted(want):
                dst = Path(td) / f"anchor_{k}.mp4"
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(Path(td) / f"a_{k}.mp4"), "-i",
                                str(Path(td) / f"a_{k}.wav"), "-c:v", "copy", "-c:a", "aac", "-b:a", "128k",
                                "-shortest", str(dst)], check=True)
                items.append((k, dst, "anchor"))
        for name, p, kind in items:
            t = time.time()
            fr, mel, info = syncscore.prepare(p, Path(td) / "w")
            row = {"video": name, "kind": kind, "frames": None if fr is None else len(fr),
                   "face_frac": info.get("face_frac")}
            for k, mod in models.items():
                if fr is None:
                    row[k] = {"error": info.get("status")}
                    continue
                r = syncscore.score_arrays(mod, fr, mel, curve=(kind == "ours"))[0]
                row[k] = r
            row["sec"] = round(time.time() - t, 1)
            rows.append(row)
            if kind == "ours":
                print(json.dumps(row)[:600], flush=True)
    anchors = [r for r in rows if r["kind"] == "anchor" and "confidence" in r["finetuned"]]
    summ = {}
    for k in models:
        a = [r[k] for r in anchors if r[k]["confidence"] is not None]
        summ[k] = {"n": len(a), "conf_mean": round(float(np.mean([x["confidence"] for x in a])), 3),
                   "conf_sd": round(float(np.std([x["confidence"] for x in a])), 3),
                   "conf_at0_mean": round(float(np.mean([x["conf_at0"] for x in a if x["conf_at0"] is not None])), 3),
                   "dist_mean": round(float(np.mean([x["distance"] for x in a])), 3),
                   "offset_acc_pm1": round(float(np.mean([abs(x["offset"]) <= 1 for x in a])), 3)}
    res = {"videos": [r for r in rows if r["kind"] == "ours"], "anchors_raw": summ,
           "anchor_rows": [{"video": r["video"], **{k: r[k] for k in models}} for r in anchors]}
    arrays = W / "eval" / "test_arrays.npz"
    png = make_sheet(res, np.load(arrays) if arrays.exists() else None)
    (W / "eval" / "scores.json").write_text(json.dumps(res, indent=1))
    (W / "eval" / "contact_sheet.png").write_bytes(png)
    vol.commit()
    res["usd"] = round(m.usd(), 4)
    res["sec"] = round(m.sec(), 1)
    return {"scores": res, "png": png}


def make_sheet(res, arr):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    fig = plt.figure(figsize=(15, 9.5), dpi=110)
    fig.suptitle("ENARA Arabic lip-sync scorer (SyncNet fine-tuned on LRW-AR)", fontsize=14, x=0.02, ha="left")
    cols = {0: "#1b7f5c", 5: "#d08c00", 10: "#b33c3c"}
    if arr is not None:
        for j, (f, title) in enumerate((("conf_at0", "Sync confidence at offset 0 (penalises shifts)"),
                                        ("confidence", "LSE-C-style confidence (best offset)"))):
            ax = fig.add_axes([0.05 + 0.48 * j, 0.55, 0.42, 0.33])
            for s in (0, 5, 10):
                x = arr[f"ft_s{s}_{f}"]
                x = x[np.isfinite(x)]
                lab = "aligned" if s == 0 else f"audio +{s} frames"
                ax.hist(x, bins=50, alpha=0.55, color=cols[s], label=f"{lab} (median {np.median(x):.2f})",
                        density=True)
            ax.set_title(f"LRW-AR test clips: {title}", fontsize=10, loc="left")
            ax.set_xlabel("confidence")
            ax.legend(fontsize=8, frameon=False)
            ax.spines[["top", "right"]].set_visible(False)
    ax = fig.add_axes([0.02, 0.02, 0.96, 0.42])
    ax.axis("off")
    hdr = ["video", "confidence", "distance", "offset (frames)", "conf at 0", "conf at 0 per 1.2 s",
           "offset ok per seg", "pretrained conf"]
    cells = []
    a = res["anchors_raw"]
    if "finetuned" in a and a["finetuned"].get("n"):
        f, p = a["finetuned"], a["pretrained"]
        cells.append([f"LRW-AR news anchors (1.2 s test clips, n={f['n']}, mean)",
                      f"{f['conf_mean']:.2f} ± {f['conf_sd']:.2f}", f"{f['dist_mean']:.3f}",
                      f"{100 * f['offset_acc_pm1']:.0f}% at 0±1", f"{f['conf_at0_mean']:.2f}", f"{f['conf_at0_mean']:.2f}",
                      f"{100 * f['offset_acc_pm1']:.0f}%", f"{p['conf_mean']:.2f}"])
    for r in res["videos"]:
        f, p = r["finetuned"], r["pretrained"]
        if f.get("confidence") is None:
            cells.append([r["video"], f.get("error", "n/a")] + [""] * 6)
            continue
        cells.append([r["video"], f"{f['confidence']:.2f}", f"{f['distance']:.3f}", f"{f['offset']:+d}",
                      f"{f['conf_at0']:.2f}" if f["conf_at0"] is not None else "",
                      f"{f.get('conf_at0_seg') or float('nan'):.2f}", f"{100 * f.get('seg_offset_ok', 0):.0f}%",
                      f"{p['confidence']:.2f}"])
    t = ax.table(cellText=cells, colLabels=hdr, loc="upper center", cellLoc="center", colLoc="center",
                 colWidths=[0.30, 0.10, 0.08, 0.11, 0.08, 0.12, 0.11, 0.10])
    t.auto_set_font_size(False)
    t.set_fontsize(10)
    t.scale(1, 1.6)
    for (r, c), cell in t.get_celld().items():
        cell.set_edgecolor("#cccccc")
        if r == 0:
            cell.set_facecolor("#eeeeee")
            cell.set_text_props(weight="bold")
    ax.set_title("Scores of our videos (fine-tuned model). Rank / filter by 'conf at 0' (higher = better; ~0 = no "
                 "sync or shifted). offset > 0: audio later than mouth.", fontsize=10, loc="left")
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    return buf.getvalue()


# ----------------------------------------------------------------------------------------------- entry
@app.local_entrypoint()
def main(stage: str, tiny: int = 0, steps: int = 6000, eval_every: int = 1000, out: str = "out",
         inputs: str = "avatar-sync/inputs"):
    o = Path(out)
    o.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    if stage == "fetch":
        r = fetch.remote(tiny)
        usd = r["usd"]
        (o / "fetch.json").write_text(json.dumps(r, indent=1))
        print("FETCH", json.dumps(r))
    elif stage == "prep":
        rs, usd = [], 0.0
        for r in prep_shard.map(shard_ids(tiny), kwargs={"tiny": tiny}, return_exceptions=True):
            if isinstance(r, Exception):
                print("shard failed:", repr(r)[:400], flush=True)
                rs.append({"error": repr(r)[:400]})
                continue
            if "preview_png" in r:
                (o / "prep_preview.png").write_bytes(r.pop("preview_png"))
            usd += r["usd"]
            rs.append(r)
            print("shard", json.dumps(r), flush=True)
        (o / "prep.json").write_text(json.dumps(rs, indent=1))
        bad = [r for r in rs if "error" in r]
        print(f"PREP shards={len(rs)} failed={len(bad)} clips={sum(r.get('clips', 0) for r in rs)}")
        if bad:
            raise SystemExit(1)
    elif stage == "train":
        r = train.remote(tiny, steps, eval_every=eval_every)
        (o / "test_arrays.npz").write_bytes(r["test_arrays_npz"])
        (o / "train_log.json").write_text(json.dumps(r["log"], indent=1))
        usd = r["log"]["usd"]
        print("TRAIN", json.dumps({k: r["log"][k] for k in ("test", "best_step", "steps_done", "usd", "sec")}))
    elif stage == "score":
        vids = {p.name: p.read_bytes() for p in sorted(Path(inputs).glob("*.mp4"))}
        r = score_videos.remote(vids, tiny)
        (o / "scores.json").write_text(json.dumps(r["scores"], indent=1))
        (o / "contact_sheet.png").write_bytes(r["png"])
        usd = r["scores"]["usd"]
        print("SCORES", json.dumps({"anchors_raw": r["scores"]["anchors_raw"],
                                    "videos": [{"video": v["video"], **{k: {x: v[k].get(x) for x in (
                                        "confidence", "distance", "offset", "conf_at0")} for k in (
                                        "finetuned", "pretrained")}} for v in r["scores"]["videos"]]}))
    else:
        raise SystemExit(f"unknown stage {stage}")
    print(f"SPEND {stage} usd={usd:.4f} wall={time.time() - t0:.0f}s")
    (o / f"spend_{stage}.json").write_text(json.dumps({"stage": stage, "usd": usd, "wall": time.time() - t0}))
