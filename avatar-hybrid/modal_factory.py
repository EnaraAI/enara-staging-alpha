"""Avatar character factory (Modal app "avatar-factory"): one photo in, a live-ready character out, automatically.

Contract: CONTRACT_AVATAR_FACTORY.md (5 Dec 2026). Web API (FastAPI, bearer token from the Modal secret
"avatar-factory-auth", key AVATAR_FACTORY_TOKEN) + one build job per character (one at a time; others queue).
Steps: photo_check -> start_frame -> face_live -> gestures -> logo -> preview. Each step writes its state and a check
image; the character is published automatically only when every step passed. Per-character cap $4 (list prices x 1.2).
The GPU work runs in the app "avatar-factory-gpu" (modal_hybrid.py deployed with HYB_STAGE=factory).
Storage: volume avatar-hybrid-work, /work/chars/{id}/, registry /work/chars/index.json. No secret is printed.
"""
import json
import math
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
GPU_APP = os.environ.get("FACTORY_GPU_APP", "avatar-factory-gpu")
IGN = ["**/__pycache__/**", "**/*.pyc"]

app = modal.App("avatar-factory")
work = modal.Volume.from_name("avatar-hybrid-work", create_if_missing=True)
auth = modal.Secret.from_name("avatar-factory-auth")
img = (modal.Image.debian_slim(python_version="3.11")
       .apt_install("ffmpeg", "fonts-dejavu-core")
       .pip_install("fastapi[standard]==0.115.12", "python-multipart==0.0.20", "Pillow==11.3.0", "numpy==2.2.6")
       .env({"FACTORY_BUILD": os.environ.get("GITHUB_SHA", "local")[:9]})
       .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
       .add_local_file(HERE / "inputs/brand/enara-logo.png", "/root/inputs/brand/enara-logo.png"))

# list prices per second (as modal_hybrid.Meter), per GPU function shape; wall time of each call is charged
RATE = {"H100": 0.001097 + 8 * 0.0000131 + 64 * 0.00000222, "L40S": 0.000542 + 8 * 0.0000131 + 64 * 0.00000222,
        "L4": 0.000222 + 8 * 0.0000131 + 64 * 0.00000222, "CPU": 8 * 0.0000131 + 16 * 0.00000222}
EST = {"start_frame": 0.45, "face_live": 0.08, "gestures": 2.5, "preview": 0.55}  # list $, checked before the step
# gestures = 8 clips (about 1.45 list) + the in-step retry of the usual 2-4 failed clips. The retry itself is checked
# again before it runs (GEST_RETRY_PER_CLIP each): when it would pass the cap the build stops with the passed clips
# kept, and only an explicit /retry with a raised cap continues (5 Dec: Salma's retry of 4 clips cost $1.20 real).
CANCEL = "cancel.json"  # marker beside meta.json, written by POST /characters/{id}/cancel; the build loop never
# overwrites it (it keeps meta in memory and rewrites meta.json on every charge), so a cancel always holds
GEST_RETRY_PER_CLIP = 0.32  # list $ per regenerated clip incl. RIFE + checks (4 clips: 1.0 list measured)


def reload():
    try:
        work.reload()
    except Exception:  # noqa: BLE001  (a file still open in this container: the state it has is used)
        pass


class StepFail(Exception):
    def __init__(self, why, detail=""):
        super().__init__(why)
        self.why, self.detail = why, detail


def _sys():
    sys.path.insert(0, "/root")
    from hyb import factory as fx
    return fx


class Build:
    """One character's build: steps in order from `first`; state + cost in meta.json after every change."""

    def __init__(self, cid):
        self.fx = _sys()
        self.cid = cid
        self.D = self.fx.cdir(cid)
        self.P = self.D / "public"
        self.P.mkdir(parents=True, exist_ok=True)
        self.meta = self.fx.read_meta(cid)
        self.t_cpu = time.time()

    def save(self):
        self.fx.write_json(self.D / "meta.json", self.meta)
        self.fx.rebuild_index()
        work.commit()

    def step(self, key):
        return next(s for s in self.meta["steps"] if s["key"] == key)

    def charge(self, usd, what):
        self.meta["cost_usd"] = round(self.meta.get("cost_usd", 0.0) + usd * self.fx.REAL_X, 4)
        self.meta.setdefault("spend", []).append({"what": what, "usd": round(usd * self.fx.REAL_X, 4)})
        self.save()

    def cancelled(self):
        reload()
        return (self.D / CANCEL).exists()

    def wait(self, calls):
        """get() each spawned call, checking the cancel marker every 10 s; on cancel every call is cancelled (its
        container stops) and the step ends as "cancelled". Returns [(ok, result_or_exception)]."""
        fte = getattr(modal.exception, "FunctionTimeoutError", ())
        outs = []
        for c in calls:
            while True:
                try:
                    outs.append((True, c.get(timeout=10)))
                    break
                except Exception as e:  # noqa: BLE001
                    if (fte and isinstance(e, fte)) or "Timeout" not in type(e).__name__:
                        outs.append((False, e))  # the call itself failed (its own timeout included)
                        break
                    if self.cancelled():  # still running and the build was cancelled
                        for c2 in calls:
                            try:
                                c2.cancel()
                            except Exception:  # noqa: BLE001
                                pass
                        raise StepFail("cancelled")
        return outs

    def need(self, usd):
        if self.cancelled():
            raise StepFail("cancelled")
        if self.meta.get("cost_usd", 0.0) + usd * self.fx.REAL_X > self.meta.get("cap_usd", self.fx.CAP_USD):
            raise StepFail("cost cap")

    def call(self, kind, what, fn, *a, **k):
        """A remote call (a Function, spawned), charged by its wall time (cold start included); a cancel stops it."""
        if self.cancelled():
            raise StepFail("cancelled")
        t = time.time()
        try:
            ok, r = self.wait([fn.spawn(*a, **k)])[0]
            if not ok:
                raise r
            return r
        finally:
            self.charge((time.time() - t) * RATE[kind], what)

    def gpu(self, name):
        return modal.Function.from_name(GPU_APP, name)

    # ------------------------------------------------------------------ steps
    def photo_check(self):
        r = self.call("CPU", "photo_check", self.gpu("fac_photo"), self.meta["photo"], str(self.P))
        self.meta.setdefault("checks", {})["photo"] = r
        if not r.get("ok"):
            raise StepFail(r.get("why") or "error", json.dumps({k: r.get(k) for k in ("faces", "face_px", "yaw",
                                                                                     "pitch", "face_sharpness")}))
        return "photo_check.jpg", ""

    def start_frame(self):
        self.need(self.fx_est("start_frame"))
        r = self.call("H100", "start_frame", self.gpu("fac_start"),
                      {"photo": self.meta["photo"], "dir": str(self.D), "she": self.meta["gender"] == "female",
                       "seeds": [13, 14], "keep_mode": self.fx.KEEP_MODE})
        if r.get("error") or not r.get("cands"):
            raise StepFail("error", r.get("error", "no candidate"))
        cands = [{**c, "path": str(self.D / f"{c['name']}.png")} for c in r["cands"]]
        j = self.call("CPU", "start_judge", self.gpu("fac_judge"), self.meta["photo"], cands,
                      str(self.P / "start_frame.jpg"))
        seams = {c["name"]: c.get("seam") or {} for c in r["cands"]}
        for c in j["cands"]:
            c["seam"] = seams.get(c["name"], {})
        ok = [c for c in j["cands"] if (c.get("likeness") or 0) >= 0.6 and c.get("faces") == 1
              and c.get("face_over_body") and 0.6 <= c["face_over_body"] <= 2.2 and c["seam"].get("ok")]
        self.meta.setdefault("checks", {})["start_frame"] = {"cands": j["cands"], "align": r.get("log")}
        if not ok:
            best = max(j["cands"], key=lambda c: c.get("likeness") or 0)
            why = "likeness" if (best.get("likeness") or 0) < 0.6 else (
                "seam" if not any(c["seam"].get("ok") for c in j["cands"]) else "sharpness")
            raise StepFail(why, json.dumps({c["name"]: [c.get("likeness"), c.get("face_over_body"), c.get("hands"),
                                                        c["seam"]] for c in j["cands"]}))
        pick = max(ok, key=lambda c: (min(c.get("hands", 0), 2), c["likeness"]))
        reload()
        import shutil
        shutil.copy(self.D / f"{pick['name']}.png", self.D / "start.png")
        shutil.copy(self.D / f"{pick['name']}_plate.json", self.D / "plate.json")
        self.meta["start"] = {"pick": pick["name"], "likeness": pick["likeness"], "hands": pick["hands"],
                              "face_over_body": pick["face_over_body"], "seam": pick["seam"]}
        return "start_frame.jpg", f"likeness {pick['likeness']}, face/body {pick['face_over_body']}"

    def face_live(self):
        self.need(self.fx_est("face_live"))
        v = self.fx.VOICE[self.meta["voice_id"]]
        name = f"fac_{self.cid}_live"
        r = self.call("L40S", "face_live", self.gpu("av_run"), str(self.D / "portrait_sq.png"),
                      [{"name": name, "audio": v["ref"], "t0": v["ref_t"][0], "secs": min(6.0, v["ref_t"][1]),
                        "calib": True}], False)
        if r.get("error"):
            raise StepFail("error", str(r.get("error"))[-600:])
        jb = (r.get("jobs") or {}).get(name, {})
        cal = r.get("calib") or jb.get("calib") or {}
        mp4 = (r.get("files") or {}).get(f"whole/av_{name}.mp4")
        if mp4:
            (self.D / "face_live.mp4").write_bytes(mp4)
            self.sheet_from_video(self.D / "face_live.mp4", self.P / "face_live.jpg", 6, 220,
                                  f"live face (AVTR-1, 848x848): calib {cal}")
        lo, hi = cal.get("closed"), cal.get("open")
        self.meta.setdefault("checks", {})["face_live"] = {"calib": cal, "frames": jb.get("frames"),
                                                           "chunk_ms_p50": jb.get("chunk_ms_p50")}
        if lo is None or hi is None or abs(hi - lo) < 0.006 or (cal.get("corr_open_vs_loudness") or 0) < 0.1 \
                or not jb.get("frames"):
            raise StepFail("live_face", json.dumps(cal))
        self.meta["live"] = {"portrait": str(self.D / "portrait_sq.png"), "lo": lo, "hi": hi,
                             "voice_id": self.meta["voice_id"]}
        return "face_live.jpg", f"mouth range {lo:.4f}..{hi:.4f}, corr {cal.get('corr_open_vs_loudness')}"

    def gestures(self):
        fx = self.fx
        start, root = str(self.D / "start.png"), str(self.D)
        she = self.meta["gender"] == "female"
        Wan = modal.Cls.from_name(GPU_APP, "WanA14B")
        seeds = {n: s for n, s in fx.CLIPS.items() if n in fx.built_clips(self.meta)}  # an aliased gesture: not built
        rows = {}

        def gen(names):
            jobs = [{"name": n, "clip": n, "seed": seeds[n], "frames": fx.FRAMES16.get(n, fx.FRAMES16["_default"])}
                    for n in names]
            parts = [p for p in (jobs[0::2], jobs[1::2]) if p]
            t = time.time()
            if self.cancelled():
                raise StepFail("cancelled")
            calls = [Wan().gen_f.spawn(p, start, root, she) for p in parts]
            outs = []
            try:
                for ok, r in self.wait(calls):
                    outs += r if ok else [{"name": "?", "error": repr(r)[:400]}]
            finally:
                self.charge((time.time() - t) * RATE["H100"] * len(parts), f"gestures gen {len(names)}")
            return [o["name"] for o in outs if not o.get("error")], outs

        def check(names):
            rr = self.call("L4", "gestures rife", self.gpu("ab_rife"), [{"name": n} for n in names], root,
                           start)[0]
            fl = rr.get("files", {})
            jobs = [(str(self.D / "clips" / f"{n}.mp4"), start, "frontal", "chars") for n in names]
            if self.cancelled():
                raise StepFail("cancelled")
            t = time.time()
            cks = list(self.gpu("ab_check").starmap(jobs, return_exceptions=True))
            self.charge((time.time() - t) * RATE["CPU"], "gestures check")
            by = {j["name"]: j for j in rr["jobs"]}
            for n, c in zip(names, cks):
                c = {"hard": [], "check_error": repr(c)[:300]} if isinstance(c, Exception) else c
                j = by.get(n, {})
                hard = [h for h in c.get("hard", []) if not h.startswith("head yaw")]  # the head clamp handles yaw
                if j and not j.get("ok16"):
                    hard.append(f"hands break (16 fps) at {j['hands16']['bad'][:6]}")
                if j and not j.get("ok25"):
                    hard.append(f"hands break (25 fps) at {j['hands25']['bad'][:6]}")
                if j and j.get("ghost", {}).get("bad"):
                    hard.append(f"ghost of the resting hands at {j['ghost']['bad'][:6]}")
                rows[n] = {"ok": not hard, "hard": hard, "strip": fl.get(f"avbody3/clips/{n}_strip.jpg"),
                           "yaw_max_dev": c.get("yaw_max_dev"), "seed": seeds[n]}

        # a retry keeps the clips that already passed and makes only the failed ones again, each with a new seed
        prev = (self.meta.get("checks") or {}).get("gestures") or {}
        keep = [n for n in seeds if (prev.get(n) or {}).get("ok") and (self.D / "clips" / f"{n}.mp4").exists()]
        for n in keep:
            rows[n] = {**prev[n], "kept": True}
        for n in seeds:
            if n not in keep and (prev.get(n) or {}).get("seed"):
                seeds[n] = int(prev[n]["seed"]) + 100
        todo = [n for n in seeds if n not in keep]
        # the whole step (8 clips + a usual retry) on a first pass; only the missing clips when passed ones are kept
        self.need(GEST_RETRY_PER_CLIP * len(todo) if keep else self.fx_est("gestures"))
        got, outs = gen(todo)
        for o in outs:
            if o.get("error"):
                rows[o["name"]] = {"ok": False, "hard": [o["error"][:200]], "seed": seeds.get(o["name"])}
        if got:
            check(got)
        bad = [n for n in seeds if not rows.get(n, {}).get("ok")]
        retried = []
        if bad:  # one retry with a new seed, only if it cannot pass the cap
            try:
                self.need(GEST_RETRY_PER_CLIP * len(bad))
            except StepFail:
                self.gesture_sheet(rows, [])
                self.meta.setdefault("checks", {})["gestures"] = {n: {k: v for k, v in r.items() if k != "strip"}
                                                                  for n, r in rows.items()}
                raise StepFail("cost cap", f"retrying {', '.join(bad)} would pass the cap; passed clips kept")
            for n in bad:
                seeds[n] += 100
            retried = bad
            got2, outs2 = gen(bad)
            for o in outs2:
                if o.get("error"):
                    rows[o["name"]] = {"ok": False, "hard": [o["error"][:200]], "seed": seeds.get(o["name"])}
            if got2:
                check(got2)
        self.gesture_sheet(rows, retried)
        self.meta.setdefault("checks", {})["gestures"] = {n: {k: v for k, v in r.items() if k != "strip"}
                                                          for n, r in rows.items()}
        still = [n for n in seeds if not rows.get(n, {}).get("ok")]
        if still:
            raise StepFail("gestures", ", ".join(still))
        al = fx.gesture_alias(self.meta)
        return "gestures.jpg", (f"{len(seeds)}/{len(seeds)} ok, retried {retried or 'none'}"
                                + (f", alias {al}" if al else ""))

    def logo(self):
        import numpy as np
        from PIL import Image

        st = Image.open(self.D / "start.png").convert("RGB")
        pj = json.loads((self.D / "plate.json").read_text())
        canvas = self.plate_canvas(pj)
        canvas.paste(st, (pj["x0"], -4))
        a = self.logo_on(canvas)
        sq = Image.open(self.D / "portrait_sq.png").convert("RGB")
        b = self.logo_on(sq)
        cols = (lambda w, n: slice(w - n, w)) if self.fx.logo_spec()["pos"] == "top-right" else (lambda w, n: slice(0, n))
        da = np.abs(np.asarray(a, np.int16) - np.asarray(canvas, np.int16))[:140, cols(a.width, 300)].mean()
        db = np.abs(np.asarray(b, np.int16) - np.asarray(sq, np.int16))[:110, cols(b.width, 230)].mean()
        h = 420
        wa = int(a.width * h / a.height)
        sh = Image.new("RGB", (wa + h + 10, h), "white")
        sh.paste(a.resize((wa, h), Image.LANCZOS), (0, 0))
        sh.paste(b.resize((h, h), Image.LANCZOS), (wa + 10, 0))
        sh.save(self.P / "logo.jpg", quality=90)
        self.meta.setdefault("checks", {})["logo"] = {"changed_1080": round(float(da), 2),
                                                      "changed_live": round(float(db), 2)}
        if da < 0.5 or db < 0.5:
            raise StepFail("logo", f"{da:.2f} {db:.2f}")
        self.meta["logo"] = self.fx.logo_spec()
        return "logo.jpg", "on every frame (videos and the live stream)"

    def preview(self):
        fx = self.fx
        sys.path.insert(0, "/root")
        from hyb import gestures as gp

        self.need(self.fx_est("preview"))
        v = fx.VOICE[self.meta["voice_id"]]
        lang = "en" if self.meta["lang"] == "en" else "ar"
        sents = fx.PREVIEW_TEXT[lang]
        setn = f"fac_{self.cid}"
        jobs = [{"name": f"{setn}_{k}", "lang": lang, "exag": 0.5, "cfg": 0.5, "text": s} for k, s in enumerate(sents)]
        tts = self.call("L4", "preview tts", self.gpu("tts_run"), v["ref"], v["ref_t"], jobs,
                        {setn: [j["name"] for j in jobs]})
        ts = tts["sets"][setn]
        wav = ts["path"]
        self.meta.setdefault("live", {})["demo_wav"] = wav  # the live test's sentence, in this character's voice
        timeline = [[a, b] for _, a, b in ts["timeline"]]
        rows = gp.plan(sents, [None] * len(sents), timeline)
        secs = ts["secs"]
        n_total = int(math.ceil(secs * 25))
        L = lambda nm: fx.FRAMES25.get(nm, fx.FRAMES25["_default"])  # noqa: E731
        plan, t_ = [], 0
        starts = [int(round(r["start"] * 25)) for r in rows] + [n_total]

        def fill(upto):
            nonlocal t_
            while upto - t_ > 2:
                k = min(L("g_listen"), upto - t_ + (0 if not plan else 1))
                plan.append({"clip": "g_listen", "n": k, "label": "listen (gap)", "sentence": None})
                t_ += k - (1 if len(plan) > 1 else 0)
        for i, r in enumerate(rows):
            fill(starts[i])
            nm = fx.clip_of(self.meta, r["final"])
            k = min(L(nm), starts[i + 1] - t_ + (0 if not plan else 1))
            if k < 3:
                continue
            plan.append({"clip": nm, "n": k, "label": r["final"], "sentence": i + 1, "cut": k < L(nm)})
            t_ += k - (1 if len(plan) > 1 else 0)
        fill(n_total)
        tl = [[0.0 if i == 0 else round(max(0.0, r["start"] - 0.15), 2), fx.PRESETS[gp.PRESET[r["final"]]]]
              for i, r in enumerate(rows)]
        root = str(self.D)
        body = str(self.D / "body_preview.mp4")
        self.call("L4", "preview chain", self.gpu("ab_chain3"), plan, n_total, root, str(self.D / "clips"),
                  wav, body)
        f = self.call("L40S", "preview face", self.gpu("ab_face"),
                      {"body": body, "wav": wav, "tl": tl, "out": str(self.D / "face_preview.mp4"),
                       "frames": n_total, "lip_base": "start", "start": str(self.D / "start.png"),
                       "head_clamp_deg": fx.HEAD_CLAMP})
        if not f.get("out"):
            raise StepFail("preview", str(f.get("error"))[-400:])
        pj = json.loads((self.D / "plate.json").read_text())
        cp = self.call("L40S", "preview compose", self.gpu("ab_compose2"),
                       {"root": root, "face": f["out"], "x0": pj["x0"], "plate": pj, "tag": "preview",
                        "body": body, "start": str(self.D / "start.png"), "wav": wav, "target": [1.0, 1.3]})
        src = cp["demo"]
        reload()
        out = self.P / "preview.mp4"
        self.burn_logo(src, out)
        work.commit()
        sc = self.call("L4", "preview score", self.gpu("whole_score"), {"preview": str(out)},
                       str(self.D / "start.png"))
        res = (sc.get("results") or {}).get("preview", {})
        self.sheet_from_video(out, self.P / "preview.jpg", 4, 300, f"preview {secs:.1f} s: gestures "
                              f"{[r['final'] for r in rows]}, identity {res.get('id_cos_mean')}, sync {res.get('sync')}")
        fob = [v_.get("face_over_body") for v_ in (cp.get("sharpness", {}).get("demo") or {}).values()
               if v_.get("face_over_body")]
        chk = {"secs": secs, "plan": [r["final"] for r in rows], "identity": res.get("id_cos_mean"),
               "sync": res.get("sync"), "face_fail_frames": f.get("failed_frames"), "frames": f.get("frames"),
               "head_turn_max": f.get("head_turn_from_start_max"), "face_over_body": fob, "u": cp.get("u")}
        self.meta.setdefault("checks", {})["preview"] = chk
        self.meta["preview"] = "preview.mp4"
        bad = []
        if (res.get("id_cos_mean") or 0) < 0.6:
            bad.append(f"identity {res.get('id_cos_mean')}")
        if (f.get("failed_frames") or 0) > 0.05 * max(1, f.get("frames") or 1):
            bad.append(f"face missing in {f.get('failed_frames')} frames")
        if bad:
            raise StepFail("preview", "; ".join(bad))
        # live half-body data (5 Dec plan): the 8 clips composed at 1280x720 + per-frame face features
        try:
            lb = {"clips": str(self.D / "clips"), "start": str(self.D / "start.png"), "out": str(self.D / "live720"),
                  "plate": pj, "names": fx.built_clips(self.meta)}
            self.call("L40S", "live body compose", self.gpu("lb_compose"), lb)
            lf = self.call("L40S", "live body features", self.gpu("lb_feat"), {"dir": lb["out"], "names": lb["names"]})
            if not lf.get("error"):
                self.meta.setdefault("live", {})["body"] = lb["out"]
                if fx.gesture_alias(self.meta):  # the live worker plays the alias's clip for that gesture
                    self.meta["live"]["gesture_alias"] = fx.gesture_alias(self.meta)
            self.meta.setdefault("checks", {})["live_body"] = lf.get("clips") or lf.get("error")
        except Exception as e:  # noqa: BLE001  (head-only live still works without it)
            self.meta.setdefault("checks", {})["live_body"] = repr(e)[:300]
        return "preview.jpg", f"identity {res.get('id_cos_mean')}, sync {res.get('sync')}"

    # ------------------------------------------------------------------ helpers
    def fx_est(self, key):
        return EST.get(key, 0.1)

    def plate_canvas(self, pj):
        import numpy as np
        from PIL import Image
        c = np.array(pj["c"])
        yy, xx = np.mgrid[0:1088, 0:1920].astype(np.float64)
        p = np.stack([np.ones_like(xx), xx / 1920, yy / 1088], -1) @ c
        p += np.random.default_rng(0).normal(0, pj.get("sigma", 0.5), p.shape[:2])[..., None]
        return Image.fromarray(np.clip(p, 0, 255).astype(np.uint8)[4:1084])

    def logo_on(self, im):
        """The logo (hyb.factory.logo_spec: corner, height at 1080p scaled by the image height, opacity)."""
        from PIL import Image
        L = self.fx.logo_spec()
        lg = Image.open(L["png"]).convert("RGBA")
        k = im.height / 1080
        h = max(2, round(L["h_1080"] * k))
        lg = lg.resize((round(lg.width * h / lg.height), h), Image.LANCZOS)
        lg.putalpha(lg.getchannel("A").point(lambda v: int(v * L["opacity"])))
        side, top = round(L["side_1080"] * k), round(L["top_1080"] * k)
        out = im.convert("RGBA")
        out.alpha_composite(lg, (im.width - lg.width - side if L["pos"] == "top-right" else side, top))
        return out.convert("RGB")

    def burn_logo(self, src, dst):
        from PIL import Image
        L = self.fx.logo_spec()
        vh = int(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=height",
                                 "-of", "csv=p=0", str(src)], capture_output=True, text=True, check=True).stdout.split()[0])
        k = vh / 1080
        h = max(2, round(L["h_1080"] * k))
        logo = Image.open(L["png"]).convert("RGBA")
        logo = logo.resize((round(logo.width * h / logo.height), h), Image.LANCZOS)
        logo.putalpha(logo.getchannel("A").point(lambda v: int(v * L["opacity"])))
        logo.save("/tmp/logo_burn.png")
        side, top = round(L["side_1080"] * k), round(L["top_1080"] * k)
        x = f"W-w-{side}" if L["pos"] == "top-right" else str(side)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-i", "/tmp/logo_burn.png", "-filter_complex",
                        f"[0:v][1:v]overlay={x}:{top}:format=auto,format=yuv420p", "-c:v", "libx264", "-crf", "18",
                        "-preset", "medium", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(dst)],
                       check=True)

    def sheet_from_video(self, mp4, out_jpg, n, h, caption):
        from PIL import Image, ImageDraw
        dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                    str(mp4)], capture_output=True, text=True).stdout.strip() or 1)
        tiles = []
        for i in range(n):
            t = dur * (i + 0.5) / n
            png = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t:.2f}", "-i", str(mp4), "-frames:v", "1", "-f",
                                  "image2", "-c:v", "png", "-"], capture_output=True).stdout
            if png:
                import io
                im = Image.open(io.BytesIO(png)).convert("RGB")
                tiles.append(im.resize((int(im.width * h / im.height), h), Image.LANCZOS))
        if not tiles:
            return
        sh = Image.new("RGB", (sum(t.width for t in tiles), h + 22), "white")
        x = 0
        for t in tiles:
            sh.paste(t, (x, 22))
            x += t.width
        ImageDraw.Draw(sh).text((6, 5), caption[:200], fill=(0, 0, 0))
        sh.save(out_jpg, quality=90)

    def gesture_sheet(self, rows, retried):
        import io
        from PIL import Image, ImageDraw
        tiles = []
        for n in self.fx.built_clips(self.meta):
            r = rows.get(n, {})
            lab = f"{n}  seed {r.get('seed')}  {'OK' if r.get('ok') else 'FAIL: ' + '; '.join(r.get('hard', []))[:90]}" \
                  + ("  (retried)" if n in retried else "") + ("  (kept)" if r.get("kept") else "")
            if not r.get("strip") and (self.D / "clips" / f"{n}.mp4").exists():  # a clip kept from the first pass
                try:
                    r["strip"] = subprocess.run(
                        ["ffmpeg", "-v", "error", "-i", str(self.D / "clips" / f"{n}.mp4"), "-vf",
                         "select='not(mod(n\\,10))',scale=160:-2,tile=8x1", "-frames:v", "1", "-f", "image2",
                         "-c:v", "mjpeg", "-"], capture_output=True, check=True).stdout
                except Exception:  # noqa: BLE001
                    pass
            st = Image.open(io.BytesIO(r["strip"])).convert("RGB") if r.get("strip") else Image.new("RGB", (1280, 136),
                                                                                                     "grey")
            st = st.resize((1280, int(st.height * 1280 / st.width)))
            t = Image.new("RGB", (1280, st.height + 20), "white")
            t.paste(st, (0, 20))
            ImageDraw.Draw(t).text((4, 4), lab, fill=(0, 120, 0) if r.get("ok") else (200, 0, 0))
            tiles.append(t)
        sh = Image.new("RGB", (1280, sum(t.height for t in tiles)), "white")
        y = 0
        for t in tiles:
            sh.paste(t, (0, y))
            y += t.height
        sh.save(self.P / "gestures.jpg", quality=88)

    # ------------------------------------------------------------------ run
    def run(self, first=None):
        fx = self.fx
        keys = fx.KEYS
        i0 = keys.index(first) if first else 0
        if self.cancelled():
            self.meta["state"] = "cancelled"
            self.save()
            return self.meta
        self.meta["state"] = "running"
        self.save()
        for key in keys[i0:]:
            s = self.step(key)
            s.update(state="running", started_at=fx.now(), ended_at=None, message_ar="", message_en="")
            self.save()
            try:
                image, note = getattr(self, key)()
                s.update(state="ok", image=image, message_ar=fx.MSG["ok"][0] + (f" ({note})" if note else ""),
                         message_en=fx.MSG["ok"][1] + (f" ({note})" if note else ""), ended_at=fx.now())
                self.save()
            except Exception as e:  # noqa: BLE001
                why = e.why if isinstance(e, StepFail) else "error"
                detail = e.detail if isinstance(e, StepFail) else repr(e)[:400]
                ar, en = fx.MSG.get(why, fx.MSG["error"])
                img_ = {"photo_check": "photo_check.jpg", "start_frame": "start_frame.jpg",
                        "face_live": "face_live.jpg", "gestures": "gestures.jpg"}.get(key)
                s.update(state="cancelled" if why == "cancelled" else "failed", message_ar=ar,
                         message_en=en if why != "cost cap" else "cost cap", detail=detail, ended_at=fx.now(),
                         image=img_ if img_ and (self.P / img_).exists() else None)
                self.meta["state"] = "cancelled" if why == "cancelled" else "failed"
                self.save()
                print(f"FACTORY {self.cid} {key} FAILED {why} {detail[:300]}", flush=True)
                return self.meta
        self.charge((time.time() - self.t_cpu) * (0.0000131 + 2 * 0.00000222), "build job (CPU)")
        self.meta["state"] = "ready"
        self.meta["published"] = True  # every check passed: auto-publish
        self.meta["published_at"] = fx.now()
        self.save()
        print(f"FACTORY {self.cid} READY cost ${self.meta['cost_usd']}", flush=True)
        return self.meta


@app.function(image=img, volumes={"/work": work}, cpu=1, memory=2048, timeout=4 * 3600, max_containers=1,
              retries=0)
def build(cid: str, first: str = "") -> dict:
    """One build at a time (max_containers=1): other spawned builds wait in the queue."""
    reload()
    b = Build(cid)
    if b.meta is None:
        return {"error": "unknown id"}
    m = b.run(first or None)
    return {k: m.get(k) for k in ("id", "state", "published", "cost_usd")}


# ---------------------------------------------------------------------------------------------- web API
@app.function(image=img, volumes={"/work": work}, secrets=[auth], cpu=0.5, memory=1024, max_containers=2,
              scaledown_window=300)
@modal.concurrent(max_inputs=8)
@modal.asgi_app(requires_proxy_auth=False)
def api():
    import hmac
    import re

    from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
    from fastapi.responses import FileResponse

    fx = _sys()
    TOKEN = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()  # owned by builder B; read only. Empty -> 401 for all
    web = FastAPI(title="avatar-factory", docs_url=None, redoc_url=None, openapi_url=None)
    ID = re.compile(r"^c_[0-9a-f]{12}$")

    started = fx.now()

    def check(req: Request):
        h = req.headers.get("authorization", "")
        if not (len(TOKEN) >= 16 and h.startswith("Bearer ")
                and hmac.compare_digest(h[7:].strip().encode(), TOKEN.encode())):
            try:  # lengths only (never a value or hash), for the auth probe; on the volume, not in the response
                fx.write_json(fx.ROOT / "_authdiag.json", {"at": fx.now(), "api_started": started,
                                                           "api_key_len": len(TOKEN), "bearer": h.startswith("Bearer "),
                                                           "got_len": len(h[7:].strip())})
                work.commit()
            except Exception:
                pass
            raise HTTPException(401, "unauthorized")

    def load(cid):
        if not ID.match(cid):
            raise HTTPException(404, "not found")
        reload()
        m = fx.read_meta(cid)
        if m is None:
            raise HTTPException(404, "not found")
        return m

    @web.get("/healthz")  # no auth, no data: which API build answers and whether its key is loaded
    def healthz():
        return {"ok": True, "build": os.environ.get("FACTORY_BUILD", "?"), "started": started,
                "auth_ready": len(TOKEN) >= 16}

    @web.get("/voices", dependencies=[Depends(check)])
    def voices():
        return [{k: v[k] for k in ("voice_id", "label_ar", "label_en", "gender", "age", "langs")} for v in fx.VOICES]

    @web.post("/characters", dependencies=[Depends(check)])
    async def create(photo: UploadFile = File(...), name: str = Form(...), lang: str = Form(...),
                     voice_id: str = Form(...), created_by: str = Form(...), cap_usd: float | None = Form(None)):
        if lang not in ("ar", "en", "both"):
            raise HTTPException(400, "lang must be ar, en or both")
        if voice_id not in fx.VOICE:
            raise HTTPException(400, "unknown voice_id")
        name, created_by = name.strip()[:80], created_by.strip()[:80]
        if not name or not created_by:
            raise HTTPException(400, "name and created_by are required")
        data = await photo.read(15 * 1024 * 1024 + 1)
        if len(data) > 15 * 1024 * 1024:
            raise HTTPException(413, "photo larger than 15 MB")
        ext = ".jpg" if data[:3] == b"\xff\xd8\xff" else ".png" if data[:8] == b"\x89PNG\r\n\x1a\n" else None
        if ext is None:
            raise HTTPException(400, "photo must be a jpg or png")
        cid = "c_" + secrets.token_hex(6)
        d = fx.cdir(cid)
        d.mkdir(parents=True, exist_ok=True)
        (d / f"photo{ext}").write_bytes(data)
        meta = {"id": cid, "name": name, "lang": lang, "voice_id": voice_id, "created_by": created_by,
                "gender": fx.VOICE[voice_id]["gender"], "state": "queued", "published": False,
                "created_at": fx.now(), "cost_usd": 0.0, "photo": str(d / f"photo{ext}"),
                "cap_usd": min(fx.CAP_USD, cap_usd) if cap_usd and cap_usd > 0 else fx.CAP_USD,  # may only lower it
                "steps": fx.new_steps()}
        fx.write_json(d / "meta.json", meta)
        fx.rebuild_index()
        work.commit()
        build.spawn(cid)
        return {"id": cid, "state": "queued"}

    @web.get("/characters", dependencies=[Depends(check)])
    def list_all():
        reload()
        out = []
        if fx.ROOT.exists():
            for d in sorted(fx.ROOT.iterdir()):
                m = fx.read_meta(d.name) if d.is_dir() and ID.match(d.name) else None
                if m:
                    out.append(fx.summary(m))
        return sorted(out, key=lambda r: r["created_at"], reverse=True)

    @web.get("/characters/{cid}", dependencies=[Depends(check)])
    def one(cid: str):
        return fx.public(load(cid))

    @web.get("/characters/{cid}/files/{fname}", dependencies=[Depends(check)])
    def files(cid: str, fname: str):
        m = load(cid)
        if fname not in fx.served_names(m) or "/" in fname or fname.startswith("."):
            raise HTTPException(404, "not found")
        p = fx.cdir(cid) / "public" / fname
        if not p.exists():
            raise HTTPException(404, "not found")
        mt = "video/mp4" if fname.endswith(".mp4") else "image/jpeg"
        return FileResponse(p, media_type=mt)

    def set_pub(cid, on):
        m = load(cid)
        if on and not all(s["state"] == "ok" for s in m["steps"]):
            raise HTTPException(409, "every step must be ok before publishing")
        m["published"] = bool(on)
        m["published_at" if on else "unpublished_at"] = fx.now()
        fx.write_json(fx.cdir(cid) / "meta.json", m)
        fx.rebuild_index()
        work.commit()
        return fx.public(m)

    @web.post("/characters/{cid}/publish", dependencies=[Depends(check)])
    def publish(cid: str):
        return set_pub(cid, True)

    @web.post("/characters/{cid}/unpublish", dependencies=[Depends(check)])
    def unpublish(cid: str):
        return set_pub(cid, False)

    @web.post("/characters/{cid}/cancel", dependencies=[Depends(check)])
    def cancel(cid: str):
        """Stops a build for good: the marker makes the build loop cancel its GPU calls within about 10 s and end as
        "cancelled"; a cancelled build is never resumed (/retry refuses it, a queued build exits at once)."""
        m = load(cid)
        d = fx.cdir(cid)
        fx.write_json(d / CANCEL, {"at": fx.now(), "state_before": m["state"]})
        if m["state"] not in ("queued", "running"):  # nothing running: the record says so now
            m["state"], m["published"] = "cancelled", False
            fx.write_json(d / "meta.json", m)
            fx.rebuild_index()
        work.commit()
        return {"id": cid, "state": "cancelled" if m["state"] == "cancelled" else "cancelling"}

    @web.post("/characters/{cid}/retry", dependencies=[Depends(check)])
    def retry(cid: str, cap_usd: float | None = None):
        """cap_usd (optional): the build's new cost cap, the explicit OK to spend more after a "cost cap" stop
        (at least what is spent, at most FACTORY_CAP_MAX_USD)."""
        m = load(cid)
        if m["state"] in ("queued", "running"):
            raise HTTPException(409, "already building")
        if m["state"] == "cancelled" or (fx.cdir(cid) / CANCEL).exists():
            raise HTTPException(409, "cancelled: a cancelled build is never resumed")
        if cap_usd is not None:
            if not (m.get("cost_usd", 0.0) <= cap_usd <= fx.CAP_MAX_USD):
                raise HTTPException(400, f"cap_usd must be between the cost so far and {fx.CAP_MAX_USD}")
            m["cap_usd"] = round(float(cap_usd), 2)
        first = next((s["key"] for s in m["steps"] if s["state"] != "ok"), None)
        if first is None:
            raise HTTPException(409, "nothing to retry")
        hit = False
        for s in m["steps"]:
            hit = hit or s["key"] == first
            if hit:
                s.update(state="pending", message_ar="", message_en="", image=None, started_at=None, ended_at=None)
                s.pop("detail", None)
        m["state"], m["published"] = "queued", False
        fx.write_json(fx.cdir(cid) / "meta.json", m)
        fx.rebuild_index()
        work.commit()
        build.spawn(cid, first)
        return {"id": cid, "state": "queued", "from": first}

    return web


# ---------------------------------------------------------------------------------------------- test entrypoints
@app.function(image=img, volumes={"/work": work}, secrets=[auth], cpu=1, memory=2048, timeout=600)
def selftest(base: str) -> dict:
    """The deployed API end to end without the owner: 401 without the token, /voices, bad input, a character list.
    The token is read inside this container and never returned."""
    import urllib.error
    import urllib.request

    tok = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()

    def req(path, method="GET", auth_=True, data=None, ctype=None):
        h = {"Authorization": f"Bearer {tok}"} if auth_ else {}
        if ctype:
            h["Content-Type"] = ctype
        r = urllib.request.Request(base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r, timeout=60) as x:
                return x.status, x.read()[:2000].decode(errors="replace")
        except urllib.error.HTTPError as e:
            return e.code, e.read()[:300].decode(errors="replace")

    return {"no_auth_voices": req("/voices", auth_=False)[0], "voices": req("/voices"),
            "list": req("/characters")[0], "bad_id": req("/characters/zz")[0],
            "unknown": req("/characters/c_000000000000")[0]}


@app.function(image=img, volumes={"/work": work}, secrets=[auth], cpu=0.25, memory=256, timeout=120)
def authprobe(base: str) -> dict:
    """One authenticated GET /voices; on 401, the API's own diagnosis (key lengths only) from the volume."""
    import urllib.error
    import urllib.request
    tok = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()
    r = urllib.request.Request(base + "/voices", headers={"Authorization": f"Bearer {tok}"})
    try:
        with urllib.request.urlopen(r, timeout=60) as x:
            code = x.status
    except urllib.error.HTTPError as e:
        code = e.code
    time.sleep(2)
    reload()
    p = _sys().ROOT / "_authdiag.json"
    try:
        with urllib.request.urlopen(base + "/healthz", timeout=60) as x:
            hz = json.loads(x.read())
    except urllib.error.HTTPError as e:
        hz = e.code
    return {"healthz": hz, "status": code, "client_key_len": len(tok), "api_diag": json.loads(p.read_text()) if p.exists() else None}


@app.function(image=img, secrets=[auth], cpu=0.25, memory=256, timeout=60)
def tokshape() -> dict:
    """The secret's shape only (never its value or a hash): is the key there, its length, surrounding whitespace."""
    import re
    raw = os.environ.get("AVATAR_FACTORY_TOKEN")
    keys = sorted(k for k in os.environ if "FACTORY" in k.upper())
    if raw is None:
        return {"present": False, "factory_keys": keys}
    st = raw.strip()
    return {"present": True, "len": len(raw), "stripped_len": len(st), "outer_ws": len(raw) != len(st),
            "charset": "urlsafe" if re.fullmatch(r"[A-Za-z0-9_\-]+", st or "-") else "other",
            "accepted_by_api": len(st) >= 16, "factory_keys": keys}


@app.function(image=img, volumes={"/work": work}, secrets=[auth], cpu=1, memory=2048, timeout=900)
def submit(base: str, data: bytes, fname: str, name: str, lang: str, voice_id: str, created_by: str,
           cap_usd: float = 0.0) -> dict:
    """Upload one test photo through the public API (multipart), as the LMS will. Token stays in this container."""
    import urllib.request
    import uuid

    tok = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()
    b = uuid.uuid4().hex
    parts = []
    fields = [("name", name), ("lang", lang), ("voice_id", voice_id), ("created_by", created_by)]
    for k, v in fields + ([("cap_usd", str(cap_usd))] if cap_usd else []):
        parts.append(f"--{b}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode())
    ct = "image/png" if fname.endswith(".png") else "image/jpeg"
    parts.append(f"--{b}\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"{fname}\"\r\n"
                 f"Content-Type: {ct}\r\n\r\n".encode() + data + b"\r\n")
    parts.append(f"--{b}--\r\n".encode())
    r = urllib.request.Request(base + "/characters", data=b"".join(parts), method="POST",
                               headers={"Authorization": f"Bearer {tok}",
                                        "Content-Type": f"multipart/form-data; boundary={b}"})
    with urllib.request.urlopen(r, timeout=120) as x:
        return json.loads(x.read())


@app.function(image=img, secrets=[auth], cpu=0.25, memory=256, timeout=120)
def post(base: str, path: str) -> dict:
    """One authenticated POST through the public API (retry / publish / unpublish), as the LMS will."""
    import urllib.error
    import urllib.request
    tok = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()
    r = urllib.request.Request(base + path, data=b"", method="POST", headers={"Authorization": f"Bearer {tok}"})
    try:
        with urllib.request.urlopen(r, timeout=60) as x:
            return {"status": x.status, "body": json.loads(x.read())}
    except urllib.error.HTTPError as e:
        return {"status": e.code, "body": e.read()[:300].decode(errors="replace")}


@app.function(image=img, volumes={"/work": work}, secrets=[auth], cpu=1, memory=2048, timeout=600)
def fetch(base: str, cid: str, with_files: bool = True) -> dict:
    """The record + every served file of one character, through the public API (for the reports)."""
    import urllib.request

    tok = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()

    def get(path):
        r = urllib.request.Request(base + path, headers={"Authorization": f"Bearer {tok}"})
        with urllib.request.urlopen(r, timeout=120) as x:
            return x.read()

    rec = json.loads(get(f"/characters/{cid}"))
    files = {}
    for n in [] if not with_files else sorted({s["image"] for s in rec["steps"] if s.get("image")} | ({rec["preview"]} if rec.get("preview")
                                                                            else set())):
        files[n] = get(f"/characters/{cid}/files/{n}")
    reload()
    meta = _sys().read_meta(cid) or {}
    return {"record": rec, "files": files, "checks": meta.get("checks"), "spend": meta.get("spend")}
