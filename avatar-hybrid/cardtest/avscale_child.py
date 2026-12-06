# avscale child (claude/lms-avatar-scale, 6 Dec owner plan "avatar cost", method 1). Appended at run time to the live
# body runner of modal_live.py (everything up to its warm-up), so the clip library, motion, stitch, warp, decoder,
# putback, restore and I420 maths are the same code as today. What changes here:
#   - one request per TICK for all lessons (the parent's global 200 ms clock), not one per lesson at its own time;
#   - motion (audio -> lips) runs on its own CUDA stream in its own thread, so tick k+1's motion overlaps tick k's
#     warp / decoder (the decoder is compute bound, the motion is many small kernels);
#   - frames go back through a shared memory ring (only a JSON line on the pipe); the logo is burned in on the GPU;
#   - the face is blended back only from the eyebrows to the chin (the rest of the frame is the clip itself);
#   - eyebrows move with the speech (louder syllables lift them) and with the sentence's mood tag.
import mmap
import queue
import threading
import traceback

SC = cfg.get("scale") or {}
REGION, BROWS, OVERLAP = bool(SC.get("region", 1)), bool(SC.get("brows", 1)), bool(SC.get("overlap", 1))
BROW_SCALE = float(SC.get("brow_scale", 1.0))
FB = H * W * 3 // 2
JB = win * 4
RING_N = int(SC["ring_frames"])
_rf = open(SC["ring"], "r+b")
RING = mmap.mmap(_rf.fileno(), RING_N * FB)
RNP = np.frombuffer(RING, np.uint8).reshape(RING_N, FB)
MAXF = int(SC.get("max_frames", 72))
STAGE = torch.empty((MAXF, FB), dtype=torch.uint8, device="cuda")
PIN = torch.empty((MAXF, FB), dtype=torch.uint8).pin_memory()
FACE = torch.empty((MAXF, 3, 512, 512), dtype=torch.float32, device="cuda")
IDLE_AFTER = int(os.environ.get("AV_IDLE_AFTER", "3"))
ICACHE, QUIET = {}, {}
ST = {"hit": 0, "live": 0, "kept": 0, "ticks": 0}
RP = [0]

# smaller face decoder (avscale_dec.py): feature (B, 256, S, S) -> face (B, 3, 8S, 8S), batch 1..5, then up to 512 for the
# same paste-back; per tick a mode (S, output height): (64, 720) = today's face size, (40, 720), (28, 480)
from dataclasses import dataclass as _dc  # noqa: E402

from avtr1_renderer.runtime.trt import TRTEngine  # noqa: E402


@_dc
class _DIn:
    feature: torch.Tensor


@_dc
class _DOut:
    output: torch.Tensor


DECS = {int(s_): TRTEngine.from_file(p_, _DIn, _DOut) for s_, p_ in (SC.get("dec_engines") or {}).items()}
H4, W4 = 480, 854
FB4 = H4 * W4 * 3 // 2
MODE_LAST = [(64, 720)]

# the logo, pre-blended per I420 plane by the parent's LogoI420 (same integer maths as the CPU path)
LOGO = []
if SC.get("logo"):
    _z = np.load(SC["logo"])
    for _i in range(int(_z["n"])):
        _g = [int(v) for v in _z[f"g{_i}"]]
        LOGO.append((*_g, torch.from_numpy(_z[f"inv{_i}"].astype(np.int32)).cuda(),
                     torch.from_numpy(_z[f"pre{_i}"].astype(np.int32)).cuda()))


LOGO4 = []
if SC.get("logo480"):
    _z = np.load(SC["logo480"])
    for _i in range(int(_z["n"])):
        _g = [int(v) for v in _z[f"g{_i}"]]
        LOGO4.append((*_g, torch.from_numpy(_z[f"inv{_i}"].astype(np.int32)).cuda(),
                      torch.from_numpy(_z[f"pre{_i}"].astype(np.int32)).cuda()))


def logo_gpu(st, boxes=None):  # st: (n, FB) uint8 rows of STAGE
    n_ = st.shape[0]
    for off, pw, ys, xs, bh, bw, inv, pre in (LOGO if boxes is None else boxes):
        v = st[:, off + ys * pw:off + (ys + bh) * pw].view(n_, bh, pw)[:, :, xs:xs + bw]
        v.copy_(((v.int() * inv + pre) >> 8).to(torch.uint8))


# eyebrows to chin: the paste-back mask times a soft window in the 512 face crop (y from the brows down, x cheek to cheek)
def _win(n_, a0, a1, b0, b1):
    t_ = torch.arange(n_, device="cuda", dtype=torch.float32) * (512.0 / n_)
    up = ((t_ - a0) / (a1 - a0)).clamp(0, 1)
    dn = ((b1 - t_) / (b1 - b0)).clamp(0, 1)
    return (0.5 - 0.5 * torch.cos(np.pi * up)) * (0.5 - 0.5 * torch.cos(np.pi * dn))


RW = SC.get("region_box", [112, 148, 420, 456, 92, 128, 384, 420])
_mh, _mw = MASK.shape[-2:]
MASK_R = MASK * (_win(_mh, *RW[:4])[:, None] * _win(_mw, *RW[4:])[None, :])[None, None]
if REGION:
    _seen = set()
    for _nm, _L in zip(NAMES, LIB):
        if id(_L) in _seen:
            continue
        _seen.add(id(_L))
        _M = torch.load(D / f"{_nm}.feat.pt")["M"].cuda()
        _L["mask_r"] = torch.stack([_kornia_warp_affine(MASK_R, _M[i], H, W).clamp(0.0, 1.0).half()
                                    for i in range(_L["n"])])
    del _M

# eyebrows: LivePortrait's eyebrow slider (keypoints 1 and 2, 0.001 per unit); (base lift while talking, lift on stress)
BROW = torch.zeros((21, 3), dtype=torch.float32, device="cuda")
BROW[1, 1], BROW[2, 1] = 0.001, -0.001
MOODS = {"calm": (1.0, 3.0), "warm": (2.0, 4.0), "happy": (3.5, 5.0), "curious": (6.5, 5.0), "excited": (4.5, 8.0)}
MOODS.update(SC.get("moods") or {})
BS = {}


def _brows(x, B, mood, n):
    base, gain = MOODS.get(mood or "", MOODS["calm"])
    o = []
    for q in KEEP[:n]:
        seg = x[q * 640:q * 640 + 960]  # this frame's 40 ms + 20 ms ahead (brows lead the stressed syllable a little)
        db = 20.0 * np.log10(float(np.sqrt(np.mean(seg * seg))) + 1e-6)
        if db > -42.0:
            B["quiet"] = 0
            B["lvl"] += 0.04 * (db - B["lvl"])
        else:
            B["quiet"] += 1
        e_ = min(1.0, max(0.0, (db - B["lvl"]) / 6.0)) if B["quiet"] == 0 else 0.0
        tgt = (base + gain * e_) if B["quiet"] < 12 else 0.0  # about 0.6 s after the speech the brows settle
        B["b"] += (tgt - B["b"]) * (0.45 if tgt > B["b"] else 0.12)
        o.append(B["b"] * BROW_SCALE)
    return o


def _prep2(x, expr, reset, frs, sid, mood):  # _prep + eyebrows; region mode keeps the clip's own head turn
    S_ = SS.setdefault(sid, {"state": None, "cur": ZERO.clone(), "last": None, "cut_from": None})
    B = BS.setdefault(sid, {"lvl": -30.0, "b": 0.0, "quiet": 99})
    frs = [frs[i] for i in KEEP if i < len(frs)]
    if reset:
        S_.update(state=None, cur=ZERO.clone(), last=None, cut_from=None, hit=None, last_t=-1)
        B.update(lvl=-30.0, b=0.0, quiet=99)
    if S_["state"] is None:
        S_["state"] = mg.initial_state(av0)
    mo, S_["state"] = mg.generate_chunk(Chunk(audio_speech=x, audio_listen=SIL), av0, S_["state"], OPT)
    tgt = TG.get(expr, ZERO)
    mexp = mo.exp[[i for i in KEEP if i < mo.exp.shape[0]]]
    n = min(len(frs), mexp.shape[0])
    bro = _brows(x, B, mood, n) if BROWS else [0.0] * n
    xs, xd, fs = [], [], []
    for j in range(n):
        ci, fi = int(frs[j][0]), int(frs[j][1])
        L = LIB[ci]
        kp = KP(L["kp"], fi)
        S_["cur"] = S_["cur"] + (tgt - S_["cur"]) * 0.3
        off = S_["cur"].clone()
        off[19, :] = 0
        e = (kp.exp.view(1, 21, 3) @ kp.R.transpose(-1, -2)).reshape(1, 63).clone()
        e[:, LIP] = E0[:, LIP] + (mexp[j] - neutral)
        e = e.view(1, 21, 3) + off[None]
        if bro[j]:
            e = e + bro[j] * BROW[None]
        x_s = _transform_source(kp).contiguous()
        x_d = ((kp.kp.view(1, 21, 3) + e) @ (kp.R if REGION else clamp_rot(kp.R))) * kp.scale[..., None]
        x_d[:, :, 0:2] = x_d[:, :, 0:2] + kp.t[:, None, 0:2]
        x_d = pipe._stitch(StitchInput(kp_source=x_s, kp_driving=x_d.contiguous())).out
        xs.append(x_s); xd.append(x_d); fs.append(L["f_s"][fi:fi + 1].float())
    return S_, frs, n, xs, xd, fs


def _from_np(a):  # cached I420 frame -> (1, 3, H, W) on the GPU, only when a cut needs it
    h_, w_ = (H4, W4) if len(a) == FB4 else (H, W)
    t_ = torch.from_numpy(a).cuda().float()
    y = t_[:h_ * w_].view(h_, w_) - 16
    u = t_[h_ * w_:h_ * w_ + h_ * w_ // 4].view(h_ // 2, w_ // 2).repeat_interleave(2, 0).repeat_interleave(2, 1) - 128
    v = t_[h_ * w_ + h_ * w_ // 4:].view(h_ // 2, w_ // 2).repeat_interleave(2, 0).repeat_interleave(2, 1) - 128
    r_ = (torch.stack([1.164 * y + 1.596 * v, 1.164 * y - 0.392 * u - 0.813 * v, 1.164 * y + 2.017 * u])[None]
          / 255.0).clamp(0, 1)
    return r_ if (h_, w_) == (H, W) else F.interpolate(r_, size=(H, W), mode="bilinear", align_corners=False)


def _last(S_):
    h_ = S_.get("hit")
    if h_ is not None and h_[0] > S_.get("last_t", -1) and h_[1] in ICACHE:
        S_["last"], S_["last_t"], S_["hit"] = _from_np(ICACHE[h_[1]]), h_[0], None
    return S_["last"]


def _decide(k, jobs, X):  # motion thread: per job a cache hit or a live chunk (motion + stitch done here)
    dec = []
    for i, jb in enumerate(jobs):
        x = X[i]
        sid = int(jb["sid"])
        kf = [jb["fr"][q] for q in KEEP if q < len(jb["fr"])]
        quiet = float(np.abs(x).max()) < 1e-4
        QUIET[sid] = QUIET.get(sid, 0) + 1 if quiet else 0
        st_, b_ = SS.get(sid), BS.get(sid)
        settled = (quiet and QUIET[sid] > IDLE_AFTER and not jb.get("reset") and not jb.get("expr") and st_ is not None
                   and st_["state"] is not None and float(st_["cur"].abs().max()) < 2e-3
                   and (b_ is None or abs(b_["b"]) < 0.05))
        listen = settled and all(int(f[0]) == 0 and float(f[2]) >= 1.0 for f in kf)
        if listen and kf and all(int(f[1]) in ICACHE for f in kf):
            st_["hit"] = (k, int(kf[-1][1]))
            ST["hit"] += 1
            dec.append(("hit", [int(f[1]) for f in kf]))
            continue
        ST["live"] += 1
        dec.append(("live", _prep2(x, jb.get("expr", ""), bool(jb.get("reset")), jb["fr"], sid, jb.get("mood", "")),
                    listen, kf))
    return dec


def _render(k, dec, ev_m, t_in, ms_m, sr, mode=(64, 720)):  # render thread: warp, decode, paste back, I420 + logo, ring
    t_r = time.time()
    SD, OH = mode
    fb_ = FB4 if OH == 480 else FB
    cnt = [len(d[1]) if d[0] == "hit" else d[1][2] for d in dec]
    tot = sum(cnt)
    slot0 = RP[0] if RP[0] + tot <= RING_N else 0
    RP[0] = slot0 + tot
    live, o = [], 0
    for d, c in zip(dec, cnt):
        if d[0] == "live" and c:
            live.append((d, o))
        o += c
    ms = {"motion": ms_m}
    if live:
        if sr is not None and ev_m is not None:
            sr.wait_event(ev_m)
        XS = [t_ for d, _o in live for t_ in d[1][3]]
        XD = [t_ for d, _o in live for t_ in d[1][4]]
        FS = [t_ for d, _o in live for t_ in d[1][5]]
        if sr is not None:
            for t_ in XS + XD + FS:
                t_.record_stream(sr)
        e0 = torch.cuda.Event(enable_timing=True); e0.record()
        wps = [pipe._warp(WarpInput(feature_3d=_padded(FS[a:a + WARP_MAX]), kp_source=_padded(XS[a:a + WARP_MAX]),
                                    kp_driving=_padded(XD[a:a + WARP_MAX]))).out[:len(XS[a:a + WARP_MAX])].clone()
               for a in range(0, len(XS), WARP_MAX)]
        wp = wps[0] if len(wps) == 1 else torch.cat(wps)
        e1 = torch.cuda.Event(enable_timing=True); e1.record()
        if SD == 64:
            for j in range(len(XS)):
                pipe._decoder(DecoderInput(feature=wp[j:j + 1].contiguous()), out=DecoderOutput(output=FACE[j:j + 1]))
        else:  # the smaller decoder: the warped feature area-resized to S x S, faces 8S, up to 512 for the paste-back
            wq = F.interpolate(wp, size=(SD, SD), mode="area")
            for a in range(0, len(XS), 5):
                b = min(5, len(XS) - a)
                fo = torch.empty((b, 3, 8 * SD, 8 * SD), dtype=torch.float32, device="cuda")
                DECS[SD](_DIn(feature=wq[a:a + b].contiguous()), out=_DOut(output=fo))
                FACE[a:a + b] = F.interpolate(fo, size=(512, 512), mode="bilinear", align_corners=False)
        e2 = torch.cuda.Event(enable_timing=True); e2.record()
        f_ = 0
        for d, so in live:
            S_, frs, n = d[1][0], d[1][1], d[1][2]
            for j in range(n):
                ci, fi, xf = int(frs[j][0]), int(frs[j][1]), float(frs[j][2])
                L = LIB[ci]
                face = FACE[f_ + j:f_ + j + 1].clamp(0.0, 1.0)
                avk = Avatar(id="f", kp_info=None, f_s=None, M_grid=L["Mg"][fi],
                             mask=(L["mask_r"] if REGION else L["mask"])[fi].float(),
                             source=L["src"][fi].float().div(255.0), no_matting=True)
                rgb, _ = putback_chunk(face, avk, BG, matting=pipe._matting)
                rgb = restore(rgb, L["crops"][fi])
                last = _last(S_)
                if xf < 1.0 and last is not None:
                    if S_["cut_from"] is None:
                        S_["cut_from"] = last
                    rgb = S_["cut_from"] * (1 - xf) + rgb * xf
                else:
                    S_["cut_from"] = None
                S_["last"], S_["last_t"] = rgb, k
                if OH == 480:
                    STAGE[so + j, :FB4] = i420(F.interpolate(rgb.clamp(0, 1), size=(H4, W4), mode="area"))
                else:
                    STAGE[so + j] = i420(rgb.clamp(0, 1))
            if OH == 480 and LOGO4:
                logo_gpu(STAGE[so:so + n, :FB4], LOGO4)
            elif OH != 480 and LOGO:
                logo_gpu(STAGE[so:so + n])
            f_ += n
        e3 = torch.cuda.Event(enable_timing=True); e3.record()
        PIN[:tot, :fb_].copy_(STAGE[:tot, :fb_], non_blocking=True)
        e4 = torch.cuda.Event(enable_timing=True); e4.record()
        e4.synchronize()
        ms.update(warp=round(e0.elapsed_time(e1), 2), dec=round(e1.elapsed_time(e2), 2), post=round(e2.elapsed_time(e3), 2),
                  d2h=round(e3.elapsed_time(e4), 2), frames=len(XS))
        for d, so in live:
            n = d[1][2]
            RNP[slot0 + so:slot0 + so + n, :fb_] = PIN[so:so + n, :fb_].numpy()
            if d[2] and n == len(d[3]):  # settled silence on the listen loop: keep these frames for the next times
                for j, f in enumerate(d[3]):
                    if int(f[1]) not in ICACHE:
                        ICACHE[int(f[1])] = RNP[slot0 + so + j, :fb_].copy()
                        ST["kept"] += 1
    o = 0
    for d, c in zip(dec, cnt):
        if d[0] == "hit":
            for j, fid in enumerate(d[1]):
                RNP[slot0 + o + j, :len(ICACHE[fid])] = ICACHE[fid]
        o += c
    t_o = time.time()
    ms.update(wait=round((t_r - t_in) * 1000, 1), wall=round((t_o - t_in) * 1000, 1), render=round((t_o - t_r) * 1000, 1))
    ST["ticks"] += 1
    out.write((json.dumps({"k": k, "slot0": slot0, "n": cnt, "ms": ms, "live": len(live),
                           "hit": sum(1 for d in dec if d[0] == "hit")}) + "\n").encode())
    out.flush()


def _tick_sync(k, jobs, X, t_in, mode=(64, 720)):  # no overlap: motion and render one after the other on one stream
    tm = time.time()
    dec = _decide(k, jobs, X)
    _render(k, dec, None, t_in, round((time.time() - tm) * 1000, 2), None, mode)


# warm-up on the real path (the warp's one padded shape, decoder, paste-back, ring), then the lessons' state is cleared
_rs = np.random.default_rng(1)
_modes = [(64, 720)] + [(s_, 720 if s_ >= 40 else 480) for s_ in sorted(DECS, reverse=True)]
for _m, _mode in enumerate(_modes):
    for _k in range(4):
        _jobs = [{"sid": 990 + q, "expr": "", "reset": _k == 0, "fr": [[0, _k * 5 + j, 1.0] for j in range(5)], "mood": "warm"}
                 for q in range(1 if _k < 3 else 3)]
        _tick_sync(-1 - _k - 10 * _m, _jobs, [(_rs.standard_normal(win) * 0.05).astype(np.float32) for _ in _jobs],
                   time.time(), _mode)
    ICACHE.clear()
for _s in list(SS):
    if _s >= 990:
        SS.pop(_s, None); BS.pop(_s, None); QUIET.pop(_s, None)
RP[0] = 0
ST.update(hit=0, live=0, kept=0, ticks=0)
S.update(state=None, last=None, cut_from=None)
torch.cuda.synchronize()
print("avscale child loaded", round(time.time() - t_load, 1), "region", REGION, "brows", BROWS, "overlap", OVERLAP, flush=True)
out.write(("READY " + json.dumps({"clips": [L["n"] for L in LIB], "crop0": list(LIB[0]["crops"][0]), "region": REGION,
                                  "decs": sorted(DECS),
                                  "brows": BROWS, "overlap": OVERLAP, "win": int(win), "mask_hw": [int(_mh), int(_mw)]}) + "\n").encode())
out.flush()

inp = sys.stdin.buffer


def _die(where):
    print("avscale child failed in", where, traceback.format_exc()[-3000:], file=sys.stderr, flush=True)
    os._exit(3)


if OVERLAP:
    SM, SR = torch.cuda.Stream(), torch.cuda.Stream()
    QM, QR = queue.Queue(), queue.Queue(maxsize=3)

    def _motion_loop():
        try:
            with torch.cuda.stream(SM):
                while True:
                    it = QM.get()
                    if it is None:
                        QR.put(None)
                        return
                    k, jobs, X, t_in, mode = it
                    em0 = torch.cuda.Event(enable_timing=True); em0.record()
                    dec = _decide(k, jobs, X)
                    em1 = torch.cuda.Event(enable_timing=True); em1.record()
                    QR.put((k, dec, em1, t_in, em0, mode))
        except Exception:  # noqa: BLE001
            _die("motion")

    def _render_loop():
        try:
            with torch.cuda.stream(SR):
                while True:
                    it = QR.get()
                    if it is None:
                        return
                    k, dec, em1, t_in, em0, mode = it
                    em1.synchronize()
                    _render(k, dec, em1, t_in, round(em0.elapsed_time(em1), 2), SR, mode)
        except Exception:  # noqa: BLE001
            _die("render")

    _tm = threading.Thread(target=_motion_loop, daemon=True); _tm.start()
    _tr = threading.Thread(target=_render_loop, daemon=True); _tr.start()

while True:
    line = inp.readline()
    if not line:
        break
    try:
        msg = json.loads(line)
        nj = len(msg["jobs"])
        raw = inp.read(nj * JB) if nj else b""
        X = [np.frombuffer(raw[i * JB:(i + 1) * JB], np.float32).copy() for i in range(nj)]
        t_in = time.time()
        mode = (int(msg.get("S", 64)), int(msg.get("oh", 720)))
        if mode != MODE_LAST[0]:  # a new face size / output: the kept idle frames are of the old one
            ICACHE.clear()
            MODE_LAST[0] = mode
        if OVERLAP:
            QM.put((int(msg["k"]), msg["jobs"], X, t_in, mode))
        else:
            _tick_sync(int(msg["k"]), msg["jobs"], X, t_in, mode)
    except Exception:  # noqa: BLE001
        _die("main")
if OVERLAP:
    QM.put(None)
    _tr.join(30)
print("avscale child done " + json.dumps(ST), flush=True)
