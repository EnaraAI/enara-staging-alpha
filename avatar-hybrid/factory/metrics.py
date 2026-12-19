"""Factory stage f / g measures on a rendered or card-recorded teacher video (CPU, on the Actions runner). Videos are
read at the card's head window, 632 x 550 (the 1100 x 550 canvas cut around head_cx), so the teacher's calibration
(canvas px) maps 1:1 after the window's x offset. The ad hoc 8-9 Dec scripts made reusable:

  hair_tear   dense optical flow (Farneback) between consecutive frames, compared just inside and just outside
              (a) the 8 Dec ring (hairtear.py: the old ellipse 100 x 128 around the eye-line head centre, upper half,
              0.86 vs 1.14 of the radius) and (b) the teacher's own warp-mask edge (where the head mask's weight is
              between 0.1 and 0.9 on the person, 6 px either side along the mask's gradient). Tear = |flow in - flow
              out| px/frame; mean, p95, max and the worst frame. The whole-head mask fades only over the wall above
              the chin, so (b) samples the person only from the chin to neck_y (hair or a scarf below the chin).
  blinks      FaceMesh eye opening per frame (lid gap / eye width, both eyes); a blink = the opening below 0.6 x its
              median, closings < 0.3 s apart merged; count, per minute, gaps.
  head_dy     the head's vertical offset (phase correlation of the hair / forehead band) against the teacher's
              still canvas (the neutral pose; frame 0 when none is given: it already carries the drift), split into
              speaking / listening by the audio level (-42 dBFS, gaps < 0.3 s filled), as headdy.py (9 Dec). On the
              9 Dec demo renders: speaking mean +0.53 px before the zero-mean nod fix, +0.10 after (listening -0.07).
  hair_crops  4x crops of the hair at the frames of the largest drop, rise and tear (PNG).
  mouth       cardtest/hd_measure.py (silhouette band, mouth sharpness at 760 x 660): its fixed boxes sit on every
              factory teacher's face, because the canvas puts each face where today's teacher's is.

  python factory/metrics.py <video.mp4> <calib.json> <out_dir> [--tag name] [--canvas canvas.png]
                                                                    -> metrics_<tag>.json + 4x hair crops
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "hyb"))
WIN_W, WIN_H = 632, 550


def window_x0(head_cx, canvas_w=1100, w=WIN_W):
    ev = lambda v: int(round(v / 2)) * 2  # noqa: E731
    return ev(min(max(head_cx - w / 2, 0), canvas_w - w))


def read_video(path, w=WIN_W, h=WIN_H, gray=True):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", f"scale={w}:{h}", "-f", "rawvideo", "-pix_fmt",
                          "gray" if gray else "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w) if gray else np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


def fps_of(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout.strip() or "20/1"
    a, b = (r.split("/") + ["1"])[:2]
    return float(a) / max(1.0, float(b))


def read_audio(path):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
                       capture_output=True)
    return np.frombuffer(r.stdout, np.int16).astype(np.float32) / 32768 if r.returncode == 0 else np.zeros(0, np.float32)


def speaking(audio, n, fps, vad_db=-42.0, fill_s=0.3):
    if len(audio) == 0:
        return np.zeros(n, bool)
    hop = 16000 / fps
    db = np.array([20 * np.log10(np.sqrt((audio[int(i * hop):int((i + 1) * hop)] ** 2).mean() + 1e-12)) for i in range(n)])
    k = int(fill_s * fps)
    return np.convolve((db > vad_db).astype(float), np.ones(2 * k + 1), "same") > 0


def win_calib(calib, x0):
    """The calibration's head mask and boxes moved into the window's pixels."""
    hd = dict(calib["head"])
    hd["x"] = [hd["x"][0] - x0, hd["x"][1] - x0]
    hd["neck_x"] = [hd["neck_x"][0] - x0, hd["neck_x"][1] - x0]
    hd["center"] = [hd["center"][0] - x0, hd["center"][1]]
    e = calib["eyes"]
    return hd, [e[0] - x0, e[1], e[2] - x0, e[3]]


def hair_tear(G, calib, x0, person=None, step=1):
    import cv2
    import livemotion
    n, H, W = G.shape
    hd, _ = win_calib(calib, x0)
    cx, cy = hd["center"]
    neck_y = hd["neck_y"]
    ang = np.radians(np.arange(180, 361, 3))
    ring = [(np.stack([cx + k * 100 * np.cos(ang), cy + k * 128 * np.sin(ang)], 1)) for k in (0.86, 1.14)]
    m = livemotion.head_mask(H, W, hd)
    gy, gx = np.gradient(m)
    gn = np.hypot(gx, gy) + 1e-9
    pm = person if person is not None else (G[0] < 90)
    ys, xs = np.nonzero((m > 0.1) & (m < 0.9) & pm & (np.arange(H)[:, None] < neck_y))
    if len(xs) > 400:
        sel = np.linspace(0, len(xs) - 1, 400).astype(int)
        ys, xs = ys[sel], xs[sel]
    ux, uy = gx[ys, xs] / gn[ys, xs], gy[ys, xs] / gn[ys, xs]
    pin = np.stack([xs + 6 * ux, ys + 6 * uy], 1)
    pout = np.stack([xs - 6 * ux, ys - 6 * uy], 1)
    ok = ((pin[:, 0] >= 0) & (pin[:, 0] < W) & (pin[:, 1] >= 0) & (pin[:, 1] < H) & (pout[:, 0] >= 0) & (pout[:, 0] < W)
          & (pout[:, 1] >= 0) & (pout[:, 1] < H))
    pin, pout = pin[ok].astype(int), pout[ok].astype(int)
    R, E = [], []
    for k in range(step, n, step):
        fl = cv2.calcOpticalFlowFarneback(G[k - step], G[k], None, 0.5, 3, 15, 3, 5, 1.2, 0)
        t = []
        for a, b in zip(*ring):
            xi, yi, xo, yo = int(a[0]), int(a[1]), int(b[0]), int(b[1])
            if 0 <= yo < H and 0 <= xo < W and 0 <= yi < H and 0 <= xi < W and pm[yi, xi] and pm[yo, xo]:
                t.append(np.linalg.norm(fl[yi, xi] - fl[yo, xo]))
        R.append(float(np.mean(t)) if t else 0.0)
        E.append(float(np.linalg.norm(fl[pin[:, 1], pin[:, 0]] - fl[pout[:, 1], pout[:, 0]], axis=1).mean()) if len(pin) else 0.0)

    def summ(T):
        T = np.array(T) if T else np.zeros(1)
        return {"mean": round(float(T.mean()), 3), "p95": round(float(np.percentile(T, 95)), 3),
                "max": round(float(T.max()), 3), "frame_max": int(np.argmax(T)) * step + step}
    return {"ring": summ(R), "mask_edge": summ(E), "edge_points": int(len(pin))}


def blinks(path, fps, eyes_box=None):
    import mediapipe as mp
    F = read_video(path, gray=False)
    op = []
    with mp.solutions.face_mesh.FaceMesh(static_image_mode=False, max_num_faces=1, refine_landmarks=True,
                                         min_detection_confidence=0.3, min_tracking_confidence=0.3) as fm:
        for f in F:
            r = fm.process(np.ascontiguousarray(f))
            if not r.multi_face_landmarks:
                op.append(np.nan)
                continue
            L = np.array([[p.x * WIN_W, p.y * WIN_H] for p in r.multi_face_landmarks[0].landmark])
            e = lambda a, b, c, d: np.linalg.norm(L[a] - L[b]) / max(1.0, np.linalg.norm(L[c] - L[d]))  # noqa: E731
            op.append((e(159, 145, 33, 133) + e(386, 374, 362, 263)) / 2)
    op = np.array(op)
    med = float(np.nanmedian(op)) if np.isfinite(op).any() else 0.0
    closed = np.nan_to_num(op, nan=med) < 0.6 * med
    starts = [k for k in range(1, len(closed)) if closed[k] and not closed[k - 1]]
    merged = []
    for s in starts:
        if not merged or (s - merged[-1]) / fps >= 0.3:
            merged.append(s)
    dur = len(F) / fps
    gaps = np.diff(np.array(merged) / fps) if len(merged) > 1 else np.zeros(0)
    return {"count": len(merged), "secs": round(dur, 1), "per_min": round(len(merged) / max(1e-6, dur) * 60, 2),
            "times_s": [round(s / fps, 2) for s in merged], "gap_min_s": round(float(gaps.min()), 2) if len(gaps) else None,
            "open_median": round(med, 3), "face_found": round(float(np.isfinite(op).mean()), 3)}


def head_dy(G, audio, fps, calib, x0, ref=None):
    import cv2
    n, H, W = G.shape
    m = calib.get("measures") or {}
    top = int(max(0, m.get("hair_top", 50) - 10))
    y1 = int(m.get("eye_mid", [0, 190])[1] - 10)
    hx0, hx1 = [v - x0 for v in calib["head"]["x"]]
    hx0, hx1 = int(max(0, hx0 + calib["head"]["feather"] * 0.5)), int(min(W, hx1 - calib["head"]["feather"] * 0.5))
    ref = (G[0] if ref is None else ref)[top:y1, hx0:hx1].astype(np.float32)
    win = cv2.createHanningWindow((hx1 - hx0, y1 - top), cv2.CV_32F)
    dy = np.array([cv2.phaseCorrelate(ref, g[top:y1, hx0:hx1].astype(np.float32), win)[0][1] for g in G])
    s = speaking(audio, n, fps)
    out = {"band": [hx0, top, hx1, y1], "speak_frames": int(s.sum()), "frames": int(n), "ref": "canvas" if ref is not None else "frame0",
           "dy_max_step": round(float(np.abs(np.diff(dy)).max()), 2) if n > 1 else 0.0}
    if s.any():
        out.update(dy_speaking_mean=round(float(dy[s].mean()), 2),
                   dy_speaking_p5_p95=[round(float(np.percentile(dy[s], 5)), 2), round(float(np.percentile(dy[s], 95)), 2)],
                   dy_speaking_p95_abs=round(float(np.percentile(np.abs(dy[s]), 95)), 2))
    if (~s).any():
        out["dy_listening_mean"] = round(float(dy[~s].mean()), 2)
    return out, dy


def hair_crops(path, frames_idx, calib, x0, out_dir, tag):
    """4x crops of the hair (head band, hair top .. eye line) at the given frames -> PNG files."""
    import cv2
    F = read_video(path, gray=False)
    m = calib.get("measures") or {}
    top = int(max(0, m.get("hair_top", 50) - 20))
    y1 = int(m.get("eye_mid", [0, 190])[1])
    hx0, hx1 = [int(v - x0) for v in calib["head"]["x"]]
    hx0, hx1 = max(0, hx0 + 20), min(WIN_W, hx1 - 20)
    files = []
    for name, k in frames_idx.items():
        k = int(min(max(0, k), len(F) - 1))
        c = F[k, top:y1, hx0:hx1]
        big = cv2.resize(c, (c.shape[1] * 4, c.shape[0] * 4), interpolation=cv2.INTER_LANCZOS4)
        p = Path(out_dir) / f"hair4x_{tag}_{name}_f{k}.png"
        cv2.imwrite(str(p), big[..., ::-1])
        files.append(p.name)
    return files


def mouth(path, t0=2.0, t1=None):
    hm = HERE.parent / "cardtest" / "hd_measure.py"
    dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                               capture_output=True, text=True).stdout or 0)
    t1 = t1 or max(t0 + 2, dur - 1)
    r = subprocess.run([sys.executable, "-I", str(hm), str(path), str(t0), str(t1)], capture_output=True, text=True)
    ln = next((x for x in r.stdout.splitlines() if x.startswith("HDM ")), None)
    return json.loads(ln[4:]) if ln else {"error": (r.stderr or r.stdout)[-300:]}


def canvas_window(canvas_png, calib):
    """The teacher's still canvas cut to the head window, grey, 632 x 550: the neutral pose for head_dy."""
    import cv2
    import face as Fm
    g = cv2.cvtColor(Fm.load_rgb(canvas_png), cv2.COLOR_RGB2GRAY)
    x0 = window_x0(calib["head_box"]["head_cx"], g.shape[1])
    return cv2.resize(g[:WIN_H, x0:x0 + WIN_W], (WIN_W, WIN_H))


def measure(path, calib, out_dir, tag="after", crops=True, with_blinks=True, with_mouth=True, canvas=None):
    import face as Fm
    od = Path(out_dir)
    od.mkdir(parents=True, exist_ok=True)
    fps = fps_of(path)
    x0 = window_x0(calib["head_box"]["head_cx"], calib.get("measures", {}).get("canvas", [1100])[0])
    G = read_video(path)
    rgb0 = read_video(path, gray=False)[0]
    try:
        pm, _, _, _ = Fm.person(rgb0)
    except Exception:  # noqa: BLE001
        pm = None
    a = read_audio(path)
    res = {"video": Path(path).name, "fps": fps, "frames": int(len(G)), "window_x0": x0}
    res["hair_tear"] = hair_tear(G, calib, x0, pm)
    hdy, dy = head_dy(G, a, fps, calib, x0, canvas_window(canvas, calib) if canvas else None)
    res["head_dy"] = hdy
    if with_blinks:
        res["blinks"] = blinks(path, fps)
    if with_mouth:
        res["picture"] = mouth(path)
    if crops:
        fr = {"down": int(np.argmax(dy)), "up": int(np.argmin(dy)), "tear": res["hair_tear"]["ring"]["frame_max"]}
        res["hair_crops"] = hair_crops(path, fr, calib, x0, od, tag)
    (od / f"metrics_{tag}.json").write_text(json.dumps(res, indent=1))
    return res


def verdict(m, bars, sync=None, gate_edge=False):
    """[(check, value, bar, ok)] of the offline eval against the 8-9 Dec bars; sync = {part: {speech_lse_c, offset}}.
    The hair-tear bar is gated on the 8 Dec ring (where the old ellipse tore: 0.53-0.58 on today's teacher before the
    whole-head mask, 0.29-0.39 after). The mask-edge tear samples the neck's fade, which stretches by design, so it is
    gated only when calibration found hair or a scarf below the chin (gate_edge); otherwise it is reported."""
    rows = []
    for part, s in (sync or {}).items():
        v = s.get("speech_lse_c")
        rows.append((f"speech LSE-C {part}", v, f">= {bars['speech_lse_c_min']}", v is not None and v >= bars["speech_lse_c_min"]))
        o = s.get("offset")
        rows.append((f"sync offset {part}", o, f"|off| <= {bars['sync_offset_abs_max']}", o is not None and abs(o) <= bars["sync_offset_abs_max"]))
    pic = m.get("picture") or {}
    v = pic.get("mouth_lapvar_760")
    rows.append(("mouth sharpness (lapvar 760)", v, f">= {bars['mouth_lapvar_760_min']}", v is not None and v >= bars["mouth_lapvar_760_min"]))
    v = pic.get("silhouette_band")
    rows.append(("silhouette shimmer", v, f"<= {bars['silhouette_band_max']}", v is not None and v <= bars["silhouette_band_max"]))
    ht = m["hair_tear"]
    v = ht["ring"]["max"]
    rows.append(("hair tear max (ring)", v, f"<= {bars['hair_tear_max']}", v <= bars["hair_tear_max"]))
    v = ht["mask_edge"]["max"]
    rows.append(("hair tear max (mask edge, hair below the chin)" if gate_edge else "neck stretch max (mask edge, reported)",
                 v, f"<= {bars['hair_tear_max']}" if gate_edge else "none", v <= bars["hair_tear_max"] or not gate_edge))
    b = m.get("blinks")
    if b:
        lo, hi = bars["blinks_per_min"]
        rows.append(("blinks per min", b["per_min"], f"{lo}..{hi}", lo <= b["per_min"] <= hi))
        g = b.get("gap_min_s")
        rows.append(("shortest blink gap s", g, f">= {bars['blink_gap_min_s']}", g is None or g >= bars["blink_gap_min_s"]))
    h = m["head_dy"]
    v = h.get("dy_speaking_mean")
    rows.append(("mean head dy while speaking px", v, f"|dy| <= {bars['speak_dy_mean_abs_max']}",
                 v is not None and abs(v) <= bars["speak_dy_mean_abs_max"]))
    v = h.get("dy_speaking_p95_abs")
    rows.append(("p95 |head dy| while speaking px", v, f"<= {bars['speak_dy_p95_abs_max']}",
                 v is not None and v <= bars["speak_dy_p95_abs_max"]))
    v = h.get("dy_max_step")
    rows.append(("max head step px/frame", v, f"<= {bars['dy_max_step_max']}", v is not None and v <= bars["dy_max_step_max"]))
    return rows


def verdict_text(rows):
    ok = all(r[3] for r in rows)
    return ok, "\n".join([f"EVAL {'PASS' if ok else 'FAIL'}"] +
                         [f"  {'ok  ' if r[3] else 'FAIL'} {r[0]}: {r[1]} (bar {r[2]})" for r in rows])


if __name__ == "__main__":
    tag = sys.argv[sys.argv.index("--tag") + 1] if "--tag" in sys.argv else "after"
    cv = sys.argv[sys.argv.index("--canvas") + 1] if "--canvas" in sys.argv else None
    c = json.loads(Path(sys.argv[2]).read_text())
    r = measure(sys.argv[1], c, sys.argv[3], tag, canvas=cv)
    print("METRICS " + json.dumps({k: r[k] for k in ("hair_tear", "head_dy", "blinks") if k in r}))
