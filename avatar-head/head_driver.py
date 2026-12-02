"""Runs inside the Modal container. Stages: fetch (CPU), track, train, drive (GPU). See modal_head.py."""
import io
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, "/opt/enara")
import matte  # noqa: E402

LAM = Path("/cache/lam")
HEAD = Path("/head")
RGBA = "/opt/RGBAvatar"
VHAP = "/opt/VHAP"
TOOL = "/opt/enara/rgba_tool.py"
H_OUT = 1280
CROP = 704


def _find(root, pattern):
    hits = sorted(Path(root).rglob(pattern))
    return hits[0] if hits else None


PROGRESS = ("EPOCH", "Start ", "step ", "Annotate", "Saving", "Writing", "Traceback", "Error", "error", "{")


def _run(cmd, cwd=None, env=None, tail=4000, log=None):
    """Run a step, streaming its progress lines (so the Modal logs show where it is) and keeping all output."""
    t = time.time()
    p = subprocess.Popen(cmd, cwd=cwd, env={**os.environ, **(env or {})}, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True, bufsize=1)
    lines = []
    last = 0.0
    for line in p.stdout:
        lines.append(line)
        if any(k in line for k in PROGRESS) and time.time() - last > 5:
            print(f"[{time.time() - t:6.0f}s] {line.rstrip()[:200]}", flush=True)
            last = time.time()
    rc = p.wait()
    out = "".join(lines)
    if log is not None:
        log.append({"cmd": " ".join(map(str, cmd[:3])), "s": round(time.time() - t, 1), "rc": rc})
    if rc != 0:
        raise RuntimeError(f"{' '.join(map(str, cmd[:4]))} failed rc={rc}\n{out[-tail:]}")
    return out


def _last_json(out):
    for line in reversed(out.strip().splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                return json.loads(line)
            except json.JSONDecodeError:
                pass
    return {}


def link_assets():
    """FLAME 2023 + masks (from LAM's assets in the avatar-lhm volume) where VHAP and RGBAvatar expect them."""
    flame = _find(LAM / "model_zoo/human_parametric_models/flame_vhap", "flame2023.pkl") or _find(LAM, "flame2023.pkl")
    masks = _find(LAM / "model_zoo/human_parametric_models/flame_vhap", "FLAME_masks.pkl") or _find(LAM, "FLAME_masks.pkl")
    assert flame and masks, "FLAME 2023 assets missing from the avatar-lhm volume"
    for dst, src in {f"{VHAP}/asset/flame/flame2023.pkl": flame, f"{VHAP}/asset/flame/FLAME_masks.pkl": masks,
                     f"{RGBA}/data/FLAME2023/flame2023.pkl": flame}.items():
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        if not os.path.lexists(dst):
            os.symlink(src, dst)
    a2e = "/opt/A2E/pretrained_models"
    if not os.path.islink(a2e):
        if os.path.isdir(a2e):
            shutil.rmtree(a2e)
        os.symlink(str(LAM / "a2e/pretrained_models"), a2e)
    return {"flame": str(flame), "masks": str(masks)}


def fetch(vol) -> dict:
    t = time.time()
    log = {"assets": link_assets()}
    try:  # import checks on CPU, before any GPU time
        import face_alignment  # noqa: F401
        import vhap.model.tracker  # noqa: F401
        import nvdiffrast.torch  # noqa: F401
    except (ImportError, OSError):
        raise
    except Exception as e:  # noqa: BLE001
        print(f"import check: non-import error on CPU (ok if CUDA-related): {e!r}")
    # fused_ssim picks its backend at import and needs a GPU (and RGBAvatar's `model` imports it): check files only
    _run([sys.executable, "-c", "import sys; sys.path.insert(0,'/opt/RGBAvatar'); import lpips, roma; "
          "import importlib.util as u; assert u.find_spec('fused_ssim_cuda'), 'fused-ssim CUDA ext missing'; "
          "import diff_gaussian_rasterization as d; assert hasattr(d, 'mesh_binding'); "
          "from submodules.flame import FLAME; from dataset import NeRSembleGADataset; import diff_renderer"],
         cwd=RGBA)
    _run([sys.executable, "-c", "import engines.infer, models"], cwd="/opt/A2E")
    log["imports"] = "ok (VHAP, face-alignment, RGBAvatar + its rasteriser, fused-ssim, Audio2Expression)"
    # face-alignment weights (s3fd + 2DFAN) into the head volume's TORCH_HOME, on CPU
    import face_alignment

    face_alignment.FaceAlignment(face_alignment.LandmarksType.TWO_HALF_D, face_detector="sfd", device="cpu")
    # the fixed ARKit-52 -> FLAME map
    ark = _find(LAM / "model_zoo", "flame_arkit_bs.npy") or _find(LAM, "flame_arkit_bs.npy")
    (HEAD / "assets").mkdir(parents=True, exist_ok=True)
    out = _run([sys.executable, TOOL, "arkit_map", "--arkit", str(ark), "--out", str(HEAD / "assets/arkit2flame.npz")],
               cwd=RGBA)
    log["arkit_map"] = _last_json(out)
    vol.commit()
    log["fetch_s"] = round(time.time() - t, 1)
    return log


# ------------------------------------------------------------------------------------------------------------
def _decode(data: bytes, y0=None):
    p = "/tmp/clip.mp4"
    Path(p).write_bytes(data)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    fr = np.frombuffer(raw, np.uint8).reshape(-1, H_OUT, CROP, 3)
    return fr


_JOB = {}


def _matte_one(k):
    """One frame: matte on the full frame, then crop; frames come from the parent via fork."""
    from PIL import Image

    j = _JOB
    f = j["fr"][k]
    y0, i = j["y0"], j["start"] + k
    a = matte.matte(f, j["bg"])[y0:y0 + CROP]
    Image.fromarray(f[y0:y0 + CROP]).save(j["seq"] / "images" / f"{i:06d}.jpg", quality=97)
    Image.fromarray((a * 255).round().astype(np.uint8)).save(j["seq"] / "alpha_maps" / f"{i:06d}.jpg", quality=98)


def prep(teacher, clips, cfg, root):
    """Frames (704x704 crop, same for all clips of a teacher) + chroma-key alpha in VHAP's monocular layout."""
    from PIL import Image

    seq = root / "seq"
    if seq.exists():
        shutil.rmtree(seq)
    (seq / "images").mkdir(parents=True)
    (seq / "alpha_maps").mkdir()
    names = list(clips)
    decoded = {n: _decode(clips[n]) for n in names}
    first = decoded[names[0]]
    bg0 = matte.fit_background(first[::20])
    top = matte.head_top(matte.matte(first[0], bg0))
    y0 = int(np.clip(top - cfg.get("crop_margin_top", 95), 0, H_OUT - CROP))
    meta = {"y0": y0, "clips": {}, "fps": 24}
    i = 0
    bg_crop = None
    for n in names:
        fr = decoded[n]
        bg = matte.fit_background(fr[::20])
        if bg_crop is None:
            bg_crop = bg[y0:y0 + CROP]
        start = i
        _JOB.update(fr=fr, bg=bg, y0=y0, seq=seq, start=start)
        import multiprocessing as mp

        with mp.get_context("fork").Pool(min(8, os.cpu_count() or 4)) as pool:
            pool.map(_matte_one, range(len(fr)), chunksize=4)
        i += len(fr)
        meta["clips"][n] = [start, i]
    np.save(seq / "bg.npy", np.clip(bg_crop, 0, 255).astype(np.uint8))
    meta["frames"] = i
    (root / "meta.json").write_text(json.dumps(meta))
    return meta


def split(export: Path, meta, hold_out):
    js = json.loads((export / "transforms.json").read_text())
    if hold_out in meta["clips"]:
        a, b = meta["clips"][hold_out]
    else:  # a single dev clip: hold out its last 20 %
        a, b = int(meta["frames"] * 0.8), meta["frames"]
    test = [f for f in js["frames"] if a <= f["timestep_index"] < b]
    train = [f for f in js["frames"] if not (a <= f["timestep_index"] < b)]
    for name, fr in (("train", train), ("test", test)):
        d = {k: v for k, v in js.items() if k != "frames"} | {"frames": fr}
        d["timestep_indices"] = [f["timestep_index"] for f in fr]
        (export / f"transforms_{name}.json").write_text(json.dumps(d))
    return {"train_frames": len(train), "test_frames": len(test), "test_range": [a, b]}


def track(teacher, clips, cfg, vol) -> dict:
    t0 = time.time()
    link_assets()
    root = HEAD / "data" / cfg["run"] / teacher
    root.mkdir(parents=True, exist_ok=True)
    log, steps, files = {}, [], {}
    meta = prep(teacher, clips, cfg, root)
    log["prep"] = {"frames": meta["frames"], "y0": meta["y0"], "clips": meta["clips"], "s": round(time.time() - t0, 1)}
    vol.commit()
    vt = cfg.get("vhap", {})
    out_dir = root / "track"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    cmd = [sys.executable, "vhap/track.py", "--data.root_folder", str(root), "--data.sequence", "seq",
           "--exp.output_folder", str(out_dir), "--data.landmark_source", "face-alignment",
           "--data.landmark_detector_njobs", str(vt.get("lmk_jobs", 4)),
           "--pipeline.lmk_global_tracking.num_epochs", str(vt.get("lmk_epochs", 30)),
           "--pipeline.rgb_global_tracking.num_epochs", str(vt.get("rgb_epochs", 30)),
           "--batch_size", str(vt.get("batch_size", 16))]
    tt = time.time()
    out = _run(cmd, cwd=VHAP, log=steps, tail=6000)
    log["vhap_track_s"] = round(time.time() - tt, 1)
    print(out[-3000:], flush=True)
    export = root / "export"
    if export.exists():
        shutil.rmtree(export)
    _run([sys.executable, "vhap/export_as_nerf_dataset.py", "--src_folder", str(out_dir), "--tgt_folder", str(export),
          "--background-color", "white"], cwd=VHAP, log=steps)
    log["split"] = split(export, meta, cfg["hold_out"].get(teacher, ""))
    vol.commit()
    # overlays: a few frames per clip
    picks = []
    for n, (a, b) in meta["clips"].items():
        picks += [a + (b - a) // 4, a + 3 * (b - a) // 4]
    picks = picks[:16]
    for k in range(0, len(picks), 4):
        p = f"/tmp/overlay_{k // 4}.png"
        _run([sys.executable, TOOL, "overlay", "--data", str(export), "--seq", str(root / "seq"),
              "--frames", ",".join(map(str, picks[k:k + 4])), "--out", p], cwd=RGBA, log=steps)
        files[f"{teacher}/tracking_overlay_{teacher}_{k // 4}.png"] = Path(p).read_bytes()
    log["steps"] = steps
    log["function_s"] = round(time.time() - t0, 1)
    return {"files": files, "log": log}


def _encrypt(path: Path) -> bytes:
    """AES-256 with a random key, the key wrapped with the operator's RSA public key (keys/ in the repo)."""
    key = os.urandom(32).hex()
    kf = Path("/tmp/k.txt")
    kf.write_text(key)
    enc = Path("/tmp/m.enc")
    subprocess.run(["openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-salt", "-in", str(path), "-out", str(enc),
                    "-pass", f"file:{kf}"], check=True)
    wk = subprocess.run(["openssl", "pkeyutl", "-encrypt", "-pubin", "-inkey", "/opt/enara/model_export_pub.pem",
                         "-pkeyopt", "rsa_padding_mode:oaep", "-in", str(kf)], check=True, capture_output=True).stdout
    kf.unlink()
    b = enc.read_bytes()
    enc.unlink()
    return len(wk).to_bytes(4, "big") + wk + b


def train(teacher, cfg, vol) -> dict:
    t0 = time.time()
    link_assets()
    root = HEAD / "data" / cfg["run"] / teacher
    export, seq = root / "export", root / "seq"
    files, log, steps = {}, {}, []
    mdir = HEAD / "models" / cfg["run"] / teacher
    variants = {"rgbavatar": cfg["rgba"]}
    if cfg.get("fallback2"):
        fb = json.loads(json.dumps(cfg["rgba"]))
        fb.setdefault("model", {})["use_blend"] = False
        fb["train"]["iteration"] = cfg["fallback2"].get("iteration", fb["train"]["iteration"])
        fb["train"]["recon"]["position_lr_max_steps"] = fb["train"]["iteration"]
        variants["static_fallback2"] = fb
    for name, c in variants.items():
        d = mdir / name
        d.mkdir(parents=True, exist_ok=True)
        cp = Path(f"/tmp/cfg_{name}.json")
        cp.write_text(json.dumps(c))
        out = _run([sys.executable, TOOL, "train", "--data", str(export), "--cfg", str(cp), "--out", str(d)],
                   cwd=RGBA, log=steps, tail=6000)
        log[name] = _last_json(out)
        print(out[-1500:], flush=True)
        vol.commit()
        tar = Path(f"/tmp/{teacher}_{name}.tar")
        subprocess.run(["tar", "cf", str(tar), "-C", str(d), "."], check=True)
        files[f"models/{teacher}_{name}.tar.enc"] = _encrypt(tar)
    labels = ",".join({"rgbavatar": "RGBAvatar", "static_fallback2": "Fallback 2 (no blendshapes)"}[n]
                      for n in variants)
    stem = f"/tmp/{teacher}_heldout_{cfg['hold_out'].get(teacher, 'tail')}"
    out = _run([sys.executable, TOOL, "test", "--data", str(export), "--seq", str(seq),
                "--models", ",".join(str(mdir / n) for n in variants), "--labels", labels, "--out", stem,
                "--fps", "24"], cwd=RGBA, log=steps)
    log["heldout"] = _last_json(out)
    files[f"{teacher}/{Path(stem).name}.mp4"] = Path(stem + ".mp4").read_bytes()
    files[f"{teacher}/{Path(stem).name}_sheet.png"] = Path(stem + "_sheet.png").read_bytes()
    log["steps"] = steps
    log["function_s"] = round(time.time() - t0, 1)
    return {"files": files, "log": log}


# ------------------------------------------------------------------------------------------------------------
ARKIT = json.loads('["browDownLeft","browDownRight","browInnerUp","browOuterUpLeft","browOuterUpRight","cheekPuff",'
                   '"cheekSquintLeft","cheekSquintRight","eyeBlinkLeft","eyeBlinkRight","eyeLookDownLeft",'
                   '"eyeLookDownRight","eyeLookInLeft","eyeLookInRight","eyeLookOutLeft","eyeLookOutRight",'
                   '"eyeLookUpLeft","eyeLookUpRight","eyeSquintLeft","eyeSquintRight","eyeWideLeft","eyeWideRight",'
                   '"jawForward","jawLeft","jawOpen","jawRight","mouthClose","mouthDimpleLeft","mouthDimpleRight",'
                   '"mouthFrownLeft","mouthFrownRight","mouthFunnel","mouthLeft","mouthLowerDownLeft",'
                   '"mouthLowerDownRight","mouthPressLeft","mouthPressRight","mouthPucker","mouthRight",'
                   '"mouthRollLower","mouthRollUpper","mouthShrugLower","mouthShrugUpper","mouthSmileLeft",'
                   '"mouthSmileRight","mouthStretchLeft","mouthStretchRight","mouthUpperUpLeft","mouthUpperUpRight",'
                   '"noseSneerLeft","noseSneerRight","tongueOut"]')
IDX = {n: i for i, n in enumerate(ARKIT)}
MOUTH = [i for i, n in enumerate(ARKIT) if n.startswith(("jaw", "mouth", "tongue", "cheekPuff"))]


def audio2exp(wav_path, out_json):
    """LAM_Audio2Expression's own inference script (as in avatar-lhm/lam_driver.py), in a subprocess."""
    weight = _find("/opt/A2E/pretrained_models/", "lam_audio2exp_streaming.tar")
    cmd = [sys.executable, "inference.py", "--config-file", "configs/lam_audio2exp_config_streaming.py", "--options",
           "save_path=/tmp/a2e_exp", f"weight={weight}", f"audio_input={wav_path}", "ex_vol=False",
           "movement_smooth=True", f"save_json_path={out_json}"]
    _run(cmd, cwd="/opt/A2E")
    d = json.loads(Path(out_json).read_text())
    names = d.get("names") or d["metadata"]["blendshape_names"]
    w = np.array([f["weights"] for f in d["frames"]], dtype=np.float32)
    return w[:, [names.index(n) for n in ARKIT]]


def gentle_blinks(n, fps=30, every_s=3.4, amp=0.9, frames=6, seed=7):
    import math

    rng = np.random.default_rng(seed)
    b = np.zeros(n, np.float32)
    t = int(fps * 1.1)
    while t < n - frames:
        for k in range(frames):
            b[t + k] = amp * math.sin(math.pi * (k + 1) / (frames + 1))
        t += int(fps * (every_s + rng.uniform(-0.8, 0.8)))
    return b


def merge(vis, a2e, fps=30, mouth_from_a2e=0.0):
    """Mouth/jaw from our Arabic viseme engine; brows, eyes, cheeks from Audio2Expression; gentle blinks."""
    n = max(len(vis), len(a2e))
    pad = lambda x: np.concatenate([x, np.repeat(x[-1:], n - len(x), 0)]) if len(x) < n else x  # noqa: E731
    vis, a2e = pad(vis), pad(a2e)
    w = a2e.copy()
    w[:, MOUTH] = vis[:, MOUTH] + mouth_from_a2e * a2e[:, MOUTH]
    b = gentle_blinks(n, fps)
    w[:, IDX["eyeBlinkLeft"]] = b
    w[:, IDX["eyeBlinkRight"]] = b
    return np.clip(w, 0, 1)


def head_motion(w, fps=30):
    t = np.arange(len(w)) / fps
    jaw = w[:, IDX["jawOpen"]]
    env = np.convolve(jaw, np.ones(9) / 9, mode="same")
    yaw = np.radians(3.5) * np.sin(2 * np.pi * t / 5.3) + np.radians(1.2) * np.sin(2 * np.pi * t / 2.1)
    pitch = np.radians(2.0) * env / max(1e-3, env.max()) * np.sin(2 * np.pi * t / 1.7) + \
        np.radians(0.8) * np.sin(2 * np.pi * t / 4.1)
    return yaw.astype(np.float32), pitch.astype(np.float32)


def drive(teacher, cfg, inputs, vol) -> dict:
    """inputs: teacher_<t>_<stem>.wav + teacher_<t>_<stem>_visemes.npz (ARKit-52 at 30 fps from the runner)."""
    t0 = time.time()
    link_assets()
    root = HEAD / "data" / cfg["run"] / teacher
    export, seq = root / "export", root / "seq"
    meta = json.loads((root / "meta.json").read_text())
    mrun = cfg["run"]
    files, log = {}, {}
    ref_clip = cfg.get("ref_clip", "idle")
    a, b = meta["clips"].get(ref_clip, meta["clips"][next(iter(meta["clips"]))])
    ref = a + int(cfg.get("ref_offset", 6))
    log["ref_frame"] = {"clip": ref_clip, "index": ref}
    for name, data in inputs.items():
        Path("/tmp", name).write_bytes(data)
    stems = sorted({n[:-len("_visemes.npz")] for n in inputs if n.endswith("_visemes.npz")})
    variants = cfg.get("drive_models", ["rgbavatar"])
    ark = _find(LAM / "model_zoo", "flame_arkit_bs.npy") or _find(LAM, "flame_arkit_bs.npy")
    modes = cfg.get("map_modes", [cfg.get("map_mode", "subspace")])  # direct | subspace | data | knn
    log["map_modes"] = modes
    for stem in stems:
        wav = f"/tmp/{stem}.wav"
        vis = np.load(f"/tmp/{stem}_visemes.npz")["arkit"].astype(np.float32)
        a2e = audio2exp(wav, f"/tmp/{stem}_a2e.json")
        w = merge(vis, a2e, mouth_from_a2e=cfg.get("mouth_from_a2e", 0.0))
        yaw, pitch = head_motion(w)
        np.savez(f"/tmp/{stem}_drive.npz", arkit=w, yaw=yaw, pitch=pitch)
        jaw = w[:, IDX["jawOpen"]]
        rnd = w[:, IDX["mouthFunnel"]] + w[:, IDX["mouthPucker"]]
        spr = w[:, IDX["mouthStretchLeft"]] + w[:, IDX["mouthSmileLeft"]]
        cls = w[:, IDX["mouthClose"]] + w[:, IDX["mouthPressLeft"]]
        stills = {"open": int(np.argmax(jaw)), "round": int(np.argmax(rnd)), "spread": int(np.argmax(spr)),
                  "closed": int(np.argmax(cls)), "rest": 2}
        log[stem] = {"frames": len(w), "stills": stills,
                     "peaks": {k: round(float(w[:, IDX[k]].max()), 3) for k in
                               ("jawOpen", "mouthFunnel", "mouthPucker", "mouthClose", "mouthStretchLeft")}}
        for mv, mode in [(mv, m) for mv in variants for m in modes]:
            map_args = [] if mode == "direct" else [
                "--arkit_bs", str(ark), "--map_mode", mode, "--pca_k", str(cfg.get("pca_k", 16)),
                "--reg", str(cfg.get("map_reg", 0.02)), "--clip_sigma", str(cfg.get("clip_sigma", 2.5))]
            v = mv if len(modes) == 1 else f"{mv}_{mode}"  # output label
            out_stem = f"/tmp/{stem}_{v}"
            out = _run([sys.executable, TOOL, "drive", "--data", str(export), "--seq", str(seq),
                        "--model", str(HEAD / "models" / mrun / teacher / mv), "--arkit", f"/tmp/{stem}_drive.npz",
                        "--map", str(HEAD / "assets/arkit2flame.npz"), "--wav", wav, "--out", out_stem,
                        "--ref", str(ref), "--stills", json.dumps(stills),
                        "--expr_gain", str(cfg.get("expr_gain", 1.0)), "--jaw_gain", str(cfg.get("jaw_gain", 1.0))]
                       + map_args, cwd=RGBA)
            log[stem][v] = _last_json(out)
            files[f"{teacher}/{stem}_{v}.mp4"] = Path(out_stem + ".mp4").read_bytes()
            for lab in stills:
                files[f"{teacher}/{stem}_{v}_still_{lab}.png"] = Path(f"{out_stem}_still_{lab}.png").read_bytes()
        files[f"{teacher}/{stem}_arkit_merged.npz"] = Path(f"/tmp/{stem}_drive.npz").read_bytes()
    log["function_s"] = round(time.time() - t0, 1)
    return {"files": files, "log": log}
