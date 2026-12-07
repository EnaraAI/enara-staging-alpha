"""syncnet_eval.py: LSE-C / LSE-D / AV offset with the standard syncnet_python model (joonson/syncnet_python,
syncnet_v2.model), CPU only. Same steps as run_pipeline.py + SyncNetInstance.evaluate:
video -> 25 fps (frame repeat, like ffmpeg -r 25) -> S3FD face per frame -> median-smoothed box (k=13), crop_scale 0.4
-> 224x224 BGR -> 5-frame lip windows vs 0.2 s MFCC windows, vshift 15 -> offset, min dist (LSE-D), median-min (LSE-C).

usage: python -I syncnet_eval.py <dl_dir> <jobs.json> <out.json>
jobs.json: {"sources": {name: {"video": path, "vf": ffmpeg filter or "", "audio": path}},
            "evals": [{"label", "src", "a", "b", "audio_src"?, "audio_a"?, "shift_ms"?}]}
shift_ms > 0 delays the audio (silence in front) -- the sanity baseline."""
import json, math, subprocess, sys
from pathlib import Path
import numpy as np

DL = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(DL / "syncnet_python"))
import torch, cv2, python_speech_features  # noqa: E402
from scipy import signal  # noqa: E402
import detectors.s3fd as s3  # noqa: E402
from SyncNetModel import S  # noqa: E402

torch.set_num_threads(4)
FPS, SR, VSHIFT = 25, 16000, 15
WORK = Path(sys.argv[3]).resolve().parent / "work"; WORK.mkdir(exist_ok=True)


def frames25(video, vf):
    filt = (vf + "," if vf else "") + "fps=25"
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", video, "-vf", filt, "-f", "rawvideo", "-pix_fmt", "bgr24",
                          "-"], capture_output=True, check=True).stdout
    # frame size after the filter
    probe = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", video, "-vf", filt, "-frames:v", "1", "-f", "image2pipe",
                            "-vcodec", "png", "-"], capture_output=True, check=True).stdout
    im = cv2.imdecode(np.frombuffer(probe, np.uint8), cv2.IMREAD_COLOR)
    h, w = im.shape[:2]
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


def audio16(path):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(SR), "-f", "s16le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).copy()


def face_crops(name, video, vf, det):
    cache = WORK / f"crops_{name}.npy"
    if cache.exists():
        return np.load(cache), json.loads((WORK / f"crops_{name}.json").read_text())
    F = frames25(video, vf)
    boxes = []
    for f in F:
        bb = det.detect_faces(cv2.cvtColor(f, cv2.COLOR_BGR2RGB), conf_th=0.9, scales=[0.5])
        boxes.append(bb[np.argmax(bb[:, 4])][:4] if len(bb) else None)
    found = [i for i, b in enumerate(boxes) if b is not None]
    B = np.array([boxes[i] for i in found])
    Bi = np.stack([np.interp(np.arange(len(F)), found, B[:, k]) for k in range(4)], 1)  # fill misses
    s = signal.medfilt(np.maximum(Bi[:, 3] - Bi[:, 1], Bi[:, 2] - Bi[:, 0]) / 2, 13)
    y = signal.medfilt((Bi[:, 1] + Bi[:, 3]) / 2, 13); x = signal.medfilt((Bi[:, 0] + Bi[:, 2]) / 2, 13)
    out, cs = [], 0.4
    for i, f in enumerate(F):
        bs = s[i]; bsi = int(bs * (1 + 2 * cs))
        fr = np.pad(f, ((bsi, bsi), (bsi, bsi), (0, 0)), "constant", constant_values=(110, 110))
        my, mx = y[i] + bsi, x[i] + bsi
        face = fr[int(my - bs):int(my + bs * (1 + 2 * cs)), int(mx - bs * (1 + cs)):int(mx + bs * (1 + cs))]
        out.append(cv2.resize(face, (224, 224)))
    out = np.stack(out)
    meta = {"frames": len(F), "src_hw": list(F.shape[1:3]), "face_found": len(found), "face_px_med": float(np.median(s * 2))}
    np.save(cache, out); (WORK / f"crops_{name}.json").write_text(json.dumps(meta))
    cv2.imwrite(str(WORK / f"crop_{name}.jpg"), np.hstack(out[[50, len(out) // 2, len(out) - 50]]))
    return out, meta


@torch.no_grad()
def evaluate(net, crops, audio):
    n = min(len(crops), math.floor(len(audio) / 640))
    crops = crops[:n]
    mfcc = python_speech_features.mfcc(audio.astype(np.float64), SR).T  # (13, T) at 100 Hz
    cct = torch.from_numpy(mfcc[None, None]).float()
    imtv = torch.from_numpy(crops.transpose(3, 0, 1, 2)[None].astype(np.float32))  # 1,3,T,224,224 (BGR, 0-255)
    last = n - 5; imf, ccf = [], []
    for i in range(0, last, 20):
        r = range(i, min(last, i + 20))
        imf.append(net.forward_lip(torch.cat([imtv[:, :, v:v + 5] for v in r], 0)))
        ccf.append(net.forward_aud(torch.cat([cct[:, :, :, v * 4:v * 4 + 20] for v in r], 0)))
    imf, ccf = torch.cat(imf), torch.cat(ccf)
    win = 2 * VSHIFT + 1
    ccp = torch.nn.functional.pad(ccf, (0, 0, VSHIFT, VSHIFT))
    dists = torch.stack([torch.nn.functional.pairwise_distance(imf[[i]].repeat(win, 1), ccp[i:i + win])
                         for i in range(len(imf))], 1)
    md = dists.mean(1)
    mv, mi = torch.min(md, 0)
    return {"offset_frames": int(VSHIFT - mi), "lse_d": round(float(mv), 3), "lse_c": round(float(md.median() - mv), 3),
            "lse_d_at0": round(float(md[VSHIFT]), 3), "lse_c_at0": round(float(md.median() - md[VSHIFT]), 3),
            "n_frames": n, "dist_curve": [round(float(v), 3) for v in md]}


def main():
    jobs = json.loads(Path(sys.argv[2]).read_text())
    s3.PATH_WEIGHT = str(DL / "sfd_face.pth")
    det = s3.S3FD(device="cpu")
    net = S(num_layers_in_fc_layers=1024).eval()
    st = torch.load(DL / "syncnet_v2.model", map_location="cpu", weights_only=True)
    own = net.state_dict()
    for k, v in st.items():
        own[k].copy_(v)
    src, res = {}, []
    for name, d in jobs["sources"].items():
        crops, meta = face_crops(name, d["video"], d.get("vf", ""), det)
        src[name] = (crops, audio16(d["audio"]), meta)
        print(name, meta, flush=True)
    for e in jobs["evals"]:
        crops, _, _ = src[e["src"]]
        a, b = e.get("a", 0), e.get("b", len(crops) / FPS)
        aud = src[e.get("audio_src", e["src"])][1]
        aa = e.get("audio_a", a)
        sh = int(round(e.get("shift_ms", 0) * SR / 1000))
        if sh > 0:
            aud = np.concatenate([np.zeros(sh, np.int16), aud])
        seg_v = crops[int(round(a * FPS)):int(round(b * FPS))]
        seg_a = aud[int(round(aa * SR)):int(round((aa + (b - a)) * SR))]
        r = evaluate(net, seg_v, seg_a)
        r.update({k: e[k] for k in e}); res.append(r)
        print(f"{e['label']:<40} off {r['offset_frames']:+d}  LSE-D {r['lse_d']:.3f}  LSE-C {r['lse_c']:.3f}", flush=True)
    Path(sys.argv[3]).write_text(json.dumps(res, indent=1))


main()
