"""Runs inside the Modal GPU container (cwd /opt/LAM): LAM head from one portrait + Audio2Expression stills.

1. VHAP FLAME tracking of the portrait (LAM's own single-image tracker: face box, landmarks, matting, fit).
2. LAM-20K -> Gaussian head bound to the (subdivided) FLAME mesh.
3. Audio2Expression (streaming model, the one OpenAvatarChat uses) on the Piper TTS clips -> ARKit-52 weights
   at 30 fps. To drive LAM with them server-side, FLAME's expression basis is swapped for LAM's own
   ARKit-on-FLAME blendshapes (flame_assets/flame_arkit_bs.npy, the same 52 shapes the WebGL renderer uses),
   so `expr` = the 52 ARKit weights (+ zeros).
4. Stills only (no video): neutral front + 3/4, face close-up, 3 Arabic visemes (widest jaw opening, rounded
   lips, spread lips) + 1 English, and an 8-frame strip of one Arabic stretch (every 2nd frame, ~0.5 s).
The Gaussian head is saved to the Modal volume only (FLAME-derived; never returned).
"""
import io
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch

BG = 0.93
LAM_DIR = "model_zoo/lam_models/releases/lam/lam-20k/step_045500"
ARKIT = ["browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "cheekPuff",
         "cheekSquintLeft", "cheekSquintRight", "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft",
         "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight",
         "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight",
         "jawForward", "jawLeft", "jawOpen", "jawRight", "mouthClose", "mouthDimpleLeft", "mouthDimpleRight",
         "mouthFrownLeft", "mouthFrownRight", "mouthFunnel", "mouthLeft", "mouthLowerDownLeft",
         "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight", "mouthPucker", "mouthRight", "mouthRollLower",
         "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper", "mouthSmileLeft", "mouthSmileRight",
         "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft", "mouthUpperUpRight", "noseSneerLeft",
         "noseSneerRight", "tongueOut"]
IDX = {n: i for i, n in enumerate(ARKIT)}


def _png(im):
    from PIL import Image

    b = io.BytesIO()
    Image.fromarray(im).save(b, format="PNG")
    return b.getvalue()


def _find(root, pattern):
    hits = sorted(Path(root).rglob(pattern))
    return str(hits[0]) if hits else None


def audio2exp(wav_path, out_json):
    """LAM_Audio2Expression's own inference script, isolated in a subprocess (its package names are generic)."""
    weight = _find("/opt/A2E/pretrained_models/", "lam_audio2exp_streaming.tar")
    cmd = [
        sys.executable, "inference.py", "--config-file", "configs/lam_audio2exp_config_streaming.py", "--options",
        "save_path=/tmp/a2e_exp", f"weight={weight}", f"audio_input={wav_path}", "ex_vol=False",
        "movement_smooth=True", f"save_json_path={out_json}",
    ]
    r = subprocess.run(cmd, cwd="/opt/A2E", capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(out_json):
        raise RuntimeError(f"audio2exp failed: {r.stdout[-2000:]}\n{r.stderr[-3000:]}")
    d = json.loads(Path(out_json).read_text())
    names = d.get("names") or d["metadata"]["blendshape_names"]
    w = np.array([f["weights"] for f in d["frames"]], dtype=np.float32)
    order = [names.index(n) for n in ARKIT]
    return w[:, order]


def swap_expression_basis(fm, arkit_path, dev):
    """FLAME expression dirs -> 52 ARKit blendshapes (+ zero dirs), on the base and the subdivided mesh."""
    bs = torch.from_numpy(np.load(arkit_path).astype(np.float32))  # [52, V, 3]
    bs = bs.permute(1, 2, 0)  # [V, 3, 52]
    ns, ne = fm.n_shape_params, fm.n_expr_params
    sd = fm.shapedirs.detach().cpu().clone()  # [V, 3, ns+ne]
    sd[:, :, ns:ns + 52] = bs
    sd[:, :, ns + 52:ns + ne] = 0.0
    V = sd.shape[0]
    faces = fm.faces
    fm.faces = faces.cpu()  # upsample_mesh_cpu builds a CPU LongTensor from it
    try:
        ret = fm.upsample_mesh_cpu(fm.v_template.detach().cpu().float(), [sd.reshape(V, -1)])
    finally:
        fm.faces = faces
    sd_up = ret[1] if isinstance(ret, (list, tuple)) else ret
    sd_up = sd_up.reshape(fm.vertex_num_upsampled, 3, ns + ne)
    fm.shapedirs = sd.to(dev)
    fm.shapedirs_up = sd_up.contiguous().to(dev)
    # sanity numbers for the log: which region each key shape moves (mean |delta| and mean y of moved verts)
    vt = fm.v_template.detach().cpu().numpy()
    info = {}
    for n in ("jawOpen", "eyeBlinkLeft", "mouthPucker", "mouthSmileLeft"):
        dlt = np.linalg.norm(bs[:, :, IDX[n]].numpy(), axis=1)
        top = np.argsort(dlt)[-50:]
        info[n] = {"max_mm": round(float(dlt.max()) * 1000, 2), "moved_y": round(float(vt[top, 1].mean()), 4),
                   "moved_x": round(float(vt[top, 0].mean()), 4)}
    info["template_y_range"] = [round(float(vt[:, 1].min()), 4), round(float(vt[:, 1].max()), 4)]
    return info


def run(name: str, data: bytes, wavs: dict, cfg: dict, save_root: str) -> dict:
    from einops import rearrange
    from omegaconf import OmegaConf
    from PIL import Image
    from safetensors.torch import load_file
    from scipy.spatial.transform import Rotation

    t0 = time.time()
    dev = "cuda"
    tid = name
    log = {"gpu": torch.cuda.get_device_name(0)}
    files = {}
    os.makedirs(save_root, exist_ok=True)

    # ---- Audio2Expression first (seconds); a failure here should not waste the reconstruction
    ta = time.time()
    exprs = {}
    if cfg.get("mode") == "video":
        wavs = {k: v for k, v in wavs.items() if k.endswith("_arv")}
    for stem, wav in wavs.items():
        p = f"/tmp/{stem}.wav"
        Path(p).write_bytes(wav)
        exprs[stem] = audio2exp(p, f"/tmp/{stem}_bs.json")
        files[f"{tid}/{stem}.wav"] = wav
    log["a2e_s"] = round(time.time() - ta, 1)
    log["a2e_frames"] = {k: int(v.shape[0]) for k, v in exprs.items()}
    log["a2e_peak"] = {k: {n: round(float(v[:, IDX[n]].max()), 3) for n in ("jawOpen", "mouthFunnel", "mouthPucker",
                                                                           "mouthStretchLeft", "mouthSmileLeft")}
                       for k, v in exprs.items()}

    # ---- model
    cfg_train = OmegaConf.load("configs/inference/lam-20k-8gpu.yaml")
    from lam.models import ModelLAM

    model = ModelLAM(**cfg_train.model)
    ckpt = load_file(os.path.join(LAM_DIR, "model.safetensors"), device="cpu")
    sd = model.state_dict()
    n_loaded = 0
    for k, v in ckpt.items():
        if k in sd and sd[k].shape == v.shape:
            sd[k].copy_(v)
            n_loaded += 1
    log["lam_params_loaded"] = f"{n_loaded}/{len(sd)}"
    model.to(dev).eval()
    log["load_s"] = round(time.time() - t0, 1)

    # ---- FLAME tracking of the portrait (LAM's own pipeline)
    from tools.flame_tracking_single_image import FlameTrackingSingleImage

    tt = time.time()
    ft = FlameTrackingSingleImage(
        output_dir="/tmp/lam_track",
        alignment_model_path="./model_zoo/flame_tracking_models/68_keypoints_model.pkl",
        vgghead_model_path="./model_zoo/flame_tracking_models/vgghead/vgg_heads_l.trcd",
        human_matting_path="./model_zoo/flame_tracking_models/matting/stylematte_synth.pt",
        facebox_model_path="./model_zoo/flame_tracking_models/FaceBoxesV2.pth",
        detect_iris_landmarks=False,
    )
    raw = f"/tmp/lam_in/{tid}.png"
    os.makedirs(os.path.dirname(raw), exist_ok=True)
    Image.open(io.BytesIO(data)).convert("RGB").save(raw)
    assert ft.preprocess(raw) == 0, "flame tracking preprocess failed"
    assert ft.optimize() == 0, "flame tracking optimize failed"
    rc, out_dir = ft.export()
    assert rc == 0, "flame tracking export failed"
    log["tracking_s"] = round(time.time() - tt, 1)

    from lam.runners.infer.head_utils import prepare_motion_seqs, preprocess_image

    image_path = os.path.join(out_dir, "images/00000_00.png")
    mask_path = os.path.join(out_dir, "fg_masks/00000_00.png")
    image, _, _, shape_param = preprocess_image(
        image_path, mask_path=mask_path, intr=None, pad_ratio=0, bg_color=1.0, max_tgt_size=None,
        aspect_standard=1.0, enlarge_ratio=[1.0, 1.0], render_tgt_size=cfg_train.dataset.source_image_res,
        multiply=14, need_mask=True, get_shape_param=True,
    )
    files[f"{tid}/{tid}_lam_input.png"] = _png((image[0].permute(1, 2, 0).numpy() * 255).astype(np.uint8))
    # The tracked source frame gives the camera and the head pose; expressions are replaced below.
    seq = prepare_motion_seqs(
        os.path.join(out_dir, "flame_param"), None, save_root="/tmp/lam_tmp", fps=30, bg_color=1.0,
        aspect_standard=1.0, enlarge_ratio=[1.0, 1, 0], render_image_res=512, multiply=16, need_mask=False,
        vis_motion=False, shape_param=shape_param, test_sample=False, cross_id=False, src_driven=["src", "src"],
    )
    seq["flame_params"]["betas"] = shape_param.unsqueeze(0)
    fp = {k: v.to(dev) for k, v in seq["flame_params"].items()}
    c2w = seq["render_c2ws"][:, :1].to(dev)
    K = seq["render_intrs"][:, :1].clone().to(dev)
    log["source_cam"] = {"fx": round(float(K[0, 0, 0, 0]), 1), "cx": round(float(K[0, 0, 0, 2]), 1)}

    # ---- Gaussians (as in ModelLAM.infer_single_view, without rendering)
    tr = time.time()
    img = image.to(dev)
    with torch.no_grad():
        qp, fp = model.renderer.get_query_points(fp, device=torch.device(dev))  # needs a torch.device (.type)
        latent, feats = model.forward_latent_points(img, camera=None, query_points=qp)
        feats_bchw = rearrange(feats, "b (h w) c -> b c h w", h=int(math.sqrt(feats.shape[1])))
        gs_list, qp, fp, _ = model.renderer.forward_gs(
            gs_hidden_features=latent, query_points=qp, flame_data=fp,
            additional_features={"image_feats": feats, "image": img, "image_feats_bchw": feats_bchw},
        )
    log["recon_s"] = round(time.time() - tr, 1)
    g = gs_list[0]
    log["n_gaussians"] = int(g.xyz.shape[0]) if hasattr(g, "xyz") else None
    torch.save({k: (v.detach().cpu() if torch.is_tensor(v) else v) for k, v in vars(g).items()
                if torch.is_tensor(v) or isinstance(v, (int, float, bool))} | {"betas": shape_param.cpu()},
               f"{save_root}/{tid}_lam.pt")

    arkit_path = _find("model_zoo/human_parametric_models", "flame_arkit_bs.npy") or \
        _find("pretrained_models", "flame_arkit_bs.npy")
    log["arkit_bs"] = arkit_path
    log["arkit_check"] = swap_expression_basis(model.renderer.flame_model, arkit_path, dev)

    base = model.renderer.get_single_view_smpl_data(fp, 0)
    n_expr = base["expr"].shape[-1]

    def frame(arkit=None, yaw=0.0, pitch=0.0):
        f = {k: (v.clone() if torch.is_tensor(v) else v) for k, v in base.items()}
        e = torch.zeros_like(f["expr"])
        if arkit is not None:
            e[..., :52] = torch.from_numpy(np.asarray(arkit, np.float32)).to(dev)
        f["expr"] = e
        if "jaw_pose" in f:
            f["jaw_pose"] = torch.zeros_like(f["jaw_pose"])  # the jaw comes from ARKit jawOpen
        if yaw or pitch:
            r0 = Rotation.from_rotvec(f["rotation"].reshape(-1, 3)[0].cpu().numpy())
            r = (Rotation.from_euler("yx", [yaw, pitch]) * r0).as_rotvec()
            f["rotation"] = torch.tensor(r, dtype=torch.float32, device=dev).reshape(f["rotation"].shape)
        return f

    def render(f, zoom=1.0, size=1024):
        k = K.clone()
        s = size / float(k[0, 0, 0, 2] * 2)
        k[..., 0, 0] *= s * zoom
        k[..., 1, 1] *= s * zoom
        k[..., 0, 2] *= s
        k[..., 1, 2] *= s
        with torch.no_grad():
            res = model.renderer.forward_animate_gs(
                gs_list, qp, f, c2w, k, size, size, torch.full((1, 1, 3), BG, device=dev))
        im = res["comp_rgb"]
        while im.dim() > 3:
            im = im[0]
        if im.shape[0] == 3:
            im = im.permute(1, 2, 0)
        return (im.clamp(0, 1) * 255).to(torch.uint8).cpu().numpy()

    if cfg.get("mode") == "video":
        return video(tid, exprs, wavs, frame, render, log, files, t0)

    tv = time.time()
    files[f"{tid}/{tid}_lam_neutral_front.png"] = _png(render(frame()))
    files[f"{tid}/{tid}_lam_neutral_34.png"] = _png(render(frame(yaw=math.radians(32))))
    files[f"{tid}/{tid}_lam_face.png"] = _png(render(frame(), zoom=1.6))

    picks = {}
    for stem, w in exprs.items():
        lang = stem.rsplit("_", 1)[-1]
        jaw = w[:, IDX["jawOpen"]]
        rnd = w[:, IDX["mouthFunnel"]] + w[:, IDX["mouthPucker"]]
        spr = w[:, IDX["mouthStretchLeft"]] + w[:, IDX["mouthStretchRight"]] + \
            w[:, IDX["mouthSmileLeft"]] + w[:, IDX["mouthSmileRight"]]
        wanted = [("open", jaw), ("round", rnd), ("spread", spr)] if lang == "ar" else [("open", jaw)]
        used = []
        for lab, score in wanted:
            sc = score.copy()
            for u in used:
                sc[max(0, u - 6):u + 6] = -1
            i = int(np.argmax(sc))
            used.append(i)
            picks[f"{lang}_{lab}"] = (stem, i)
            files[f"{tid}/{tid}_lam_{lang}_viseme_{lab}_t{i / 30:.2f}s.png"] = _png(render(frame(w[i]), zoom=1.6))
        if lang == "ar":  # 8 frames, every 2nd, centred on the widest opening
            i0 = max(0, min(len(w) - 16, used[0] - 8))
            tiles = [render(frame(w[j]), zoom=1.6, size=384) for j in range(i0, i0 + 16, 2)]
            strip = np.concatenate(tiles, axis=1)
            files[f"{tid}/{tid}_lam_ar_strip_t{i0 / 30:.2f}-{(i0 + 15) / 30:.2f}s.png"] = _png(strip)
    log["picks"] = {k: {"clip": v[0], "frame": v[1], "t": round(v[1] / 30, 2),
                        "jawOpen": round(float(exprs[v[0]][v[1], IDX['jawOpen']]), 3)} for k, v in picks.items()}
    log["render_s"] = round(time.time() - tv, 1)
    log["peak_gpu_gb"] = round(torch.cuda.max_memory_allocated() / 1e9, 1)
    log["function_s"] = round(time.time() - t0, 1)
    print(json.dumps(log), flush=True)
    return {"files": files, "log": log}


def gentle_blinks(n, fps=30, every_s=3.6, amp=0.55, frames=5, seed=7):
    """Replaces Audio2Expression's random blinks (full closures smear LAM's eyelids): short, partial blinks."""
    rng = np.random.default_rng(seed)
    b = np.zeros(n, np.float32)
    t = int(fps * 1.2)
    while t < n - frames:
        for k in range(frames):
            b[t + k] = amp * math.sin(math.pi * (k + 1) / (frames + 1))
        t += int(fps * (every_s + rng.uniform(-0.8, 0.8)))
    return b


def video(tid, exprs, wavs, frame, render, log, files, t0, fps=30, size=720):
    """~10 s head-and-shoulders MP4 (H.264 + AAC) of the Arabic clip: A2E mouth, gentle blinks, small head motion."""
    stem = next(k for k in exprs if k.endswith("_arv"))
    w = exprs[stem].copy()
    n = len(w)
    blink = gentle_blinks(n, fps)
    w[:, IDX["eyeBlinkLeft"]] = blink
    w[:, IDX["eyeBlinkRight"]] = blink
    # small natural head motion (well inside +-15 deg): slow sway + nods that follow speech energy
    t = np.arange(n) / fps
    jaw = w[:, IDX["jawOpen"]]
    env = np.convolve(jaw, np.ones(9) / 9, mode="same")
    yaw = np.radians(4.0) * np.sin(2 * np.pi * t / 5.3) + np.radians(1.5) * np.sin(2 * np.pi * t / 2.1)
    pitch = np.radians(2.5) * env / max(1e-3, env.max()) * np.sin(2 * np.pi * t / 1.7) + np.radians(1.0) * np.sin(2 * np.pi * t / 4.1)
    log["video_head_deg_max"] = round(float(np.degrees(max(np.abs(yaw).max(), np.abs(pitch).max()))), 1)
    tv = time.time()
    out = f"/tmp/{tid}_lam_ar.mp4"
    wav = f"/tmp/{stem}.wav"
    ff = subprocess.Popen(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
         "-s", f"{size}x{size}", "-r", str(fps), "-i", "-", "-i", wav, "-c:v", "libx264", "-preset", "slow",
         "-crf", "17", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-shortest",
         "-movflags", "+faststart", out], stdin=subprocess.PIPE)
    for i in range(n):
        ff.stdin.write(np.ascontiguousarray(render(frame(w[i], yaw=float(yaw[i]), pitch=float(pitch[i])),
                                                   size=size)).tobytes())
    ff.stdin.close()
    if ff.wait() != 0:
        raise RuntimeError("ffmpeg failed")
    files[f"{tid}/{tid}_lam_ar.mp4"] = Path(out).read_bytes()
    files[f"{tid}/{tid}_lam_ar_frame_mid.png"] = _png(render(frame(w[n // 2]), size=size))
    log["video_frames"] = n
    log["video_s"] = round(n / fps, 2)
    log["video_render_s"] = round(time.time() - tv, 1)
    log["peak_gpu_gb"] = round(torch.cuda.max_memory_allocated() / 1e9, 1)
    log["function_s"] = round(time.time() - t0, 1)
    print(json.dumps(log), flush=True)
    return {"files": files, "log": log}
