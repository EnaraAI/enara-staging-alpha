"""The teacher factory's orchestrator (.github/workflows/avatar-factory.yml calls it; every subcommand works locally).

  plan  --teacher T --out O     stages a + b on THIS machine's CPU (photo check + crop + canvas, auto-calibration),
                                then the plan of every other stage with its estimate, cap and timeout. Never imports
                                Modal and never calls it (the dry run): asserted at the end.
  guard --teacher T --stage S   the Modal budget guard on the new workspace: the bill of this teacher's apps + the
                                stage's estimate must fit the stage cap and the total cap (exit 1 = BUDGET_STOP).
  run   --teacher T --stage S --out O   one GPU stage, through the Modal CLI (the reused scripts: genfoot via
                                factory/modal_teacher.py, mt_hd.py, mt_ft.py, modal_live.py's card test); refuses when the
                                teacher's stage is dry / check. Writes /work/factory/<id>/done/<stage>.json at the end.
  done  --teacher T --stage S   exit 0 if that stage's done marker is on the volume (the "all" run resumes).
  eval-measure / video          runner-side parts of stages f and h (CPU).
No secret is read or printed (the Modal CLI reads its token from the environment; its output is filtered).
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
AH = HERE.parent
REPO = AH.parent
sys.path.insert(0, str(HERE))
import config as C  # noqa: E402

VOL = "avatar-hybrid-work"
FILTER = ("token", "secret", "password")


def say(*a):
    print(*a, flush=True)


def cairo_now():
    t = time.gmtime(time.time() + 2 * 3600)  # Cairo, UTC+2 in December
    return time.strftime("%I:%M %p", t).lstrip("0")


def gh_output(**kv):
    p = os.environ.get("GITHUB_OUTPUT")
    if p:
        with open(p, "a") as f:
            for k, v in kv.items():
                f.write(f"{k}={v}\n")


def sh(cmd, env=None, timeout=None, check=True, quiet=False):
    """A command with its output streamed through the secret filter; returns (rc, the kept lines)."""
    say("$ " + " ".join(cmd) if isinstance(cmd, list) else "$ " + cmd)
    pr = subprocess.Popen(cmd, env={**os.environ, **(env or {})}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, shell=isinstance(cmd, str))
    lines, t0 = [], time.time()
    for ln in pr.stdout:
        if any(w in ln.lower() for w in FILTER) or ln.lstrip().startswith(("├", "└", "│")):
            continue
        lines.append(ln.rstrip())
        if not quiet:
            print(ln.rstrip()[:3000], flush=True)
        if any(k in ln for k in ("Runner failed", "crash-looping", "failed during startup")):
            pr.kill()
            say("FAIL_FAST " + ln.strip()[:300])
            raise SystemExit(3)
        if timeout and time.time() - t0 > timeout:
            pr.kill()
            say(f"TIMEOUT after {timeout} s")
            raise SystemExit(4)
    rc = pr.wait()
    if check and rc != 0:
        raise SystemExit(rc)
    return rc, lines


def teacher(path):
    t, p = C.load(path)
    return t, p


# ------------------------------------------------------------------------------------------------ plan (CPU, no Modal)
def cmd_plan(a):
    import calib
    import photo
    t, tp = teacher(a.teacher)
    fs = C.factory_settings()
    od = Path(a.out) / t["id"]
    od.mkdir(parents=True, exist_ok=True)
    err, blk = C.validate(t, fs)
    if t.get("stage") in ("live", "none"):
        say(f"FACTORY {t['id']}: stage {t['stage']}: nothing to run")
        gh_output(stages="[]", run_gpu="false", teacher=t["id"], stage=t["stage"])
        return 0
    rep = cal = None
    if not err:
        rep = photo.run(REPO / t["photo"], od, fs.get("photo_bars"))
        say("PHOTO_CHECK " + json.dumps({"ok": rep["ok"], "failed": rep.get("failed"), "warnings": rep["warnings"]}))
        for k, v in rep["checks"].items():
            say(f"  {'ok  ' if v['ok'] else ('warn' if v.get('warn_only') else 'FAIL')} {k}: {v['value']} (bar {v['bar']})")
        if rep.get("canvas"):
            cal = calib.run(od / "canvas.png", od)
            say("CALIB " + json.dumps({k: cal[k] for k in ("head", "eyes", "head_box", "flags")}))
    pl = C.plan(t, fs, cal, rep)
    (od / "plan.json").write_text(json.dumps(pl, indent=1, ensure_ascii=False))
    txt = C.plan_text(pl)
    (od / "plan.txt").write_text(txt + "\n")
    say(txt)
    if cal is not None:
        (od / "character.json").write_text(json.dumps(pl["character_block"], indent=1))
    ok = not err and rep is not None and rep["ok"]
    runs = C.stages_to_run(t) if ok and not blk_hits(blk, C.stages_to_run(t)) else []
    gh_output(stages=json.dumps(runs), run_gpu="true" if runs else "false", teacher=t["id"], stage=t["stage"],
              mode=t["mode"])
    assert "modal" not in sys.modules, "the plan must never load Modal"
    say(f"DRY_RUN_GUARD modal imported: {'modal' in sys.modules}; Modal calls made: 0")
    if not ok:
        say("FACTORY STOP: " + ("; ".join(err) if err else f"photo check failed: {rep and rep.get('failed')}"))
        return 1
    if runs == [] and C.stages_to_run(t):
        say("FACTORY STOP: blocked: " + "; ".join(blk))
        return 1
    return 0


def blk_hits(blk, runs):
    return [b for b in blk if b.split(":")[0] in runs]


# ------------------------------------------------------------------------------------------------ budget guard
def bill_rows(day):
    r = subprocess.run(["modal", "billing", "report", "--for", day, "--json"], capture_output=True, text=True)
    try:
        d = json.loads(r.stdout)
    except Exception:  # noqa: BLE001
        return None
    return d if isinstance(d, list) else d.get("data", d.get("rows", []))


def cmd_guard(a):
    t, _ = teacher(a.teacher)
    if t.get("stage") in ("dry", "check"):
        say("GUARD refused: dry / check never runs a Modal stage")
        return 1
    rows = []
    for day in ("today", "yesterday"):
        r = bill_rows(day)
        if r is None:
            say(f"BUDGET_STOP the Modal bill ({day}) is not readable")
            return 1
        rows += r
    ok, line = C.guard(t, a.stage, rows)
    say(line)
    return 0 if ok else 1


# ------------------------------------------------------------------------------------------------ volume helpers
def vol_put(local, remote):
    sh(["modal", "volume", "put", "--force", VOL, str(local), remote.replace("/work", "", 1)], quiet=True)


def vol_get(remote, local):
    Path(local).parent.mkdir(parents=True, exist_ok=True)
    return sh(["modal", "volume", "get", "--force", VOL, remote.replace("/work", "", 1), str(local)], check=False,
              quiet=True)[0] == 0


def vol_ls(remote):
    rc, lines = sh(["modal", "volume", "ls", VOL, remote.replace("/work", "", 1)], check=False, quiet=True)
    return lines if rc == 0 else []


def mark_done(t, stage, info, od):
    p = Path(od) / f"done_{stage}.json"
    p.write_text(json.dumps({"stage": stage, "teacher": t["id"], "at_cairo": cairo_now(), **info}, indent=1, default=str))
    vol_put(p, f"{C.paths(t)['done']}/{stage}.json")


def cmd_done(a):
    t, _ = teacher(a.teacher)
    hit = any(f"{a.stage}.json" in ln for ln in vol_ls(C.paths(t)["done"]))
    say(f"DONE_MARKER {t['id']} {a.stage}: {'present (skip)' if hit else 'absent (run)'}")
    return 0 if hit else 1


def inputs(t, od):
    """Stage a / b outputs (the plan job's artifact, in od) up to the teacher's input folder on the volume."""
    P = C.paths(t)
    for f in ("crop.png", "canvas.png", "calib.json", "check.json", "character.json"):
        if (od / f).exists():
            vol_put(od / f, f"{P['input']}/{f}")


def modal_run(script, args, env, timeout):
    return sh(["modal", "run", str(script), *args], env=env, timeout=timeout)


# ------------------------------------------------------------------------------------------------ stages
def st_footage(t, fs, od, so):
    P = C.paths(t, fs)
    f = {**fs["footage"], **(t.get("footage") or {})}
    fp = C.footage_plan(t, fs)
    texts = json.loads((HERE / "texts.json").read_text())["footage"]
    langs, used = ["fusha", "egy", "en"], {"fusha": 0, "egy": 0, "en": 0}
    per_clip = max(3, round(fp["clip_s"] / 4.2))  # ~4.2 s per sentence incl. the gap
    clips = []
    for k in range(fp["clips"]):
        lg = langs[k % 3]
        pool = texts[lg]
        ss = [pool[(used[lg] + i) % len(pool)] for i in range(per_clip)]
        used[lg] += per_clip
        clips.append({"name": f"c{k:02d}", "lang": lg, "sentences": ss})
    crop = json.loads((od / "check.json").read_text())["crop"]
    spec = {"teacher": t["id"], "gender": t["voice"]["gender"], "foot": P["foot"], "crop_vol": f"{P['input']}/crop.png",
            "crop_size": crop["size"], "resolution": f["resolution"], "segments": int(f["segments"]),
            "parallel": int(f["parallel"]), "prompt": f["prompt"], "qc_rules": f["qc_rules"], "clips": clips,
            "est_clip_usd": round(fp["clip_s"] * float(f["usd_per_video_s"]), 3),
            "cap_usd": float((t.get("caps_usd") or {}).get("footage", fp["usd"] * 1.3)) - float(f["tts_usd"]) - float(f["qc_usd"])}
    sp = so / "spec_footage.json"
    sp.write_text(json.dumps(spec, ensure_ascii=False, indent=1))
    modal_run(HERE / "modal_teacher.py::factory_main", ["--spec", str(sp), "--out", str(so)],
              {"FAC_STAGE": "footage", "FAC_APP": P["apps"]["foot"]}, C.TIMEOUT_MIN["footage"] * 60 - 120)
    r = json.loads((so / "footage.json").read_text())
    vol_put(so / "footage.json", f"{P['root']}/footage.json")
    return {"pass": r["pass"], "secs_pass": r["secs_pass"], "usd": r["usd"]}


def st_listen(t, fs, od, so):
    P = C.paths(t, fs)
    L = fs["listen"]
    chk = json.loads((od / "check.json").read_text())
    cal = json.loads((od / "calib.json").read_text())
    spec = {"teacher": t["id"], "foot": P["foot"], "crop_vol": f"{P['input']}/crop.png", "canvas_vol": f"{P['input']}/canvas.png",
            "canvas_png": f"{P['input']}/canvas.png", "crop_size": chk["crop"]["size"],
            "crop_st": [chk["crop"]["scale"], chk["crop"]["tx"], chk["crop"]["ty"]],
            "canvas_st": [chk["canvas"]["scale"], chk["canvas"]["tx"], chk["canvas"]["ty"]],
            "calm_dir": P["calm_dir"], "head_cx": cal["head_box"]["head_cx"], "head_h": cal["head_box"]["head_h"],
            "eyes": cal["eyes"], "frames": int(L["frames"]), "action": L["action"], "common": L["common"],
            "scene": "Real video, head and shoulders shot of the person in the first frame, in front of the same plain wall, facing the camera, soft even studio light. ",
            "cap_usd": float((t.get("caps_usd") or {}).get("listen", 0.6)), "est_usd": float(L["usd"])}
    sp = so / "spec_listen.json"
    sp.write_text(json.dumps(spec, indent=1))
    modal_run(HERE / "modal_teacher.py::factory_main", ["--spec", str(sp), "--out", str(so)],
              {"FAC_STAGE": "listen", "FAC_APP": P["apps"]["foot"]}, 20 * 60)
    lr = json.loads((so / "listen.json").read_text())
    blink = lr["canvas"]["blink"]
    still = {"src": P["calm_dir"], "set": P["set"], "blink": blink, "eyes": cal["eyes"]}
    env = {"MT_HD_APP": P["apps"]["set"]}
    modal_run(AH / "mt_hd.py::main", ["--mode", "still", "--out", str(so), "--params", json.dumps(still)], env, 10 * 60)
    modal_run(AH / "mt_hd.py::main", ["--mode", "chainprep", "--out", str(so), "--params",
                                      json.dumps({"scale": 1.25, "set": P["set"]})], env, 20 * 60)
    return {"blink": blink, "hd_dir": P["hd_dir"], "hd_mat": P["hd_mat"], "usd": lr.get("usd")}


def best_checkpoint(res):
    """mt_ft eval results {tag: result} -> (tag, table rows): the best by the held-out clips' mean speaking LSE-C,
    then mouth sharpness; the released UNet's row ("base") is the reference, never picked."""
    rows = []
    for tag, r in res.items():
        clips = [v for v in r.values() if isinstance(v, dict) and "sync" in v]
        if not clips:
            continue
        sp = [c["sync"].get("speech_lse_c_mean") for c in clips if c["sync"].get("speech_lse_c_mean") is not None]
        mo = [c.get("pic", {}).get("mouth_lapvar_760") for c in clips if c.get("pic", {}).get("mouth_lapvar_760") is not None]
        rows.append({"tag": tag, "unet": r.get("unet"), "speech_lse_c": round(sum(sp) / len(sp), 3) if sp else None,
                     "mouth": round(sum(mo) / len(mo), 1) if mo else None})
    cand = [x for x in rows if x["tag"] != "base" and x["speech_lse_c"] is not None]
    best = max(cand, key=lambda x: (x["speech_lse_c"], x["mouth"] or 0)) if cand else None
    return best, rows


def st_train(t, fs, od, so):
    P = C.paths(t, fs)
    tr = {**fs["train"], **(t.get("train") or {})}
    if not (so / "footage.json").exists():
        vol_get(f"{P['root']}/footage.json", so / "footage.json")
    good = json.loads((so / "footage.json").read_text())["pass"]
    if len(good) < 3:
        say(f"FACTORY STOP train: only {len(good)} talking clips passed QC")
        raise SystemExit(2)
    base = json.loads((AH / "mt_ft.json").read_text())
    held = good[-int(tr["held_out"]):]
    cfg = {"stage": "train", "clips": good, "held_out": held, "shift_s": float(tr["shift_s"]),
           "scorer_sha": base["scorer_sha"], "hd_dir": P["hd_dir"], "hd_mat": P["hd_mat"], "baseline": True,
           "train": {**base["train"], "cap_s": int(tr["cap_s"]), "ckpt_every_s": int(tr["ckpt_every_s"])},
           "collect_tags": [], "collect_mp4": False}
    cp = so / "mt_ft_teacher.json"
    cp.write_text(json.dumps(cfg, indent=1))
    env = {"MTFT_APP": P["apps"]["ft"], "MTFT_GF": P["foot"], "MTFT_ROOT": P["mtft"]}
    modal_run(AH / "mt_ft.py", ["--stage", "prep", "--cfg", str(cp), "--out", str(so)], env, 25 * 60)
    modal_run(AH / "mt_ft.py", ["--stage", "train", "--cfg", str(cp), "--out", str(so)], env, (int(tr["cap_s"]) + 900))
    res = {p.stem[5:]: json.loads(p.read_text()) for p in so.glob("eval_*.json")}
    best, rows = best_checkpoint(res)
    for r in rows:
        say(f"CKPT {r['tag']:<8} speaking LSE-C {r['speech_lse_c']} mouth {r['mouth']} {r['unet']}")
    if not best:
        say("FACTORY STOP train: no evaluated checkpoint")
        raise SystemExit(2)
    dst = C.unet_for(t, fs, best["tag"].lstrip("s"))
    sh(["modal", "volume", "cp", VOL, best["unet"].replace("/work", "", 1), dst.replace("/work", "", 1)])
    say(f"BEST {best['tag']} -> {dst}")
    return {"best": best, "best_unet": dst, "table": rows, "held_out": held}


def trained_unet(t, fs, od):
    """The teacher's UNet for stages f-h: shared = the shared one; finetune = the one stage d chose."""
    if t.get("mode") == "shared":
        return C.unet_for(t, fs)
    p = od / "train" / "done_train.json"
    if not p.exists():
        vol_get(f"{C.paths(t, fs)['done']}/train.json", p)
    u = json.loads(p.read_text()).get("best_unet") if p.exists() else None
    if not u:
        say("FACTORY STOP: no trained UNet recorded (stage d not done)")
        raise SystemExit(2)
    return u


def st_eval(t, fs, od, so):
    P = C.paths(t, fs)
    cal = json.loads((od / "calib.json").read_text())
    blk = C.character_block(t, cal, fs, unet=trained_unet(t, fs, od))
    spec = {"teacher": t["id"], "gender": t["voice"]["gender"], "hd_dir": P["hd_dir"], "hd_mat": P["hd_mat"],
            "listen_s": float(fs["eval"]["listen_s"]), "demo": json.loads((HERE / "texts.json").read_text())["demo"],
            "variants": [{"name": "before", "unet": "", "live_motion": blk["live_motion"]},
                         {"name": "after", "unet": blk["unet"], "live_motion": blk["live_motion"]}]}
    sp = so / "spec_eval.json"
    sp.write_text(json.dumps(spec, ensure_ascii=False, indent=1))
    modal_run(HERE / "modal_teacher.py::factory_main", ["--spec", str(sp), "--out", str(so)],
              {"FAC_STAGE": "eval", "FAC_APP": P["apps"]["eval"]}, 25 * 60)
    for f in ("render_before.mp4", "render_after.mp4", "demo_parts.json", "demo.wav"):  # kept for a later video run
        if (so / f).exists():
            vol_put(so / f, f"{P['eval']}/{f}")
    return eval_measure(t, fs, od, so)


def sync_parts(video, parts, sn, sc, workdir):
    """SyncNet (the live check's scorer, pinned) per demo part: {part: {speech_lse_c, offset, lse_c}}."""
    out = {}
    for p in parts:
        d = Path(workdir) / p["name"]
        d.mkdir(parents=True, exist_ok=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(p["t0"]), "-t", str(p["secs"]), "-i", str(video), "-c:v",
                        "libx264", "-crf", "14", "-c:a", "aac", str(d / "lesson.mp4")], check=True)
        dur = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(d / "lesson.mp4")],
                             capture_output=True, text=True).stdout.strip()
        (d / "video.json").write_text(json.dumps({"stream_seconds": float(dur or 0), "stream_size": "clip"}))
        subprocess.run([sys.executable, "syncjobs.py", str(d)], cwd=sc, capture_output=True)
        subprocess.run([sys.executable, "-I", "syncnet_eval.py", str(sn), str(d / "sync_jobs.json"), str(d / "sync.json")],
                       cwd=sc, capture_output=True)
        try:
            rows = json.loads((d / "sync.json").read_text())
        except Exception:  # noqa: BLE001
            out[p["name"]] = {"error": "no score"}
            continue
        w = next((r for r in rows if r.get("label", "").endswith("whole recording")), {})
        sp = [r for r in rows if r.get("label", "").startswith("teacher speaks")]
        out[p["name"]] = {"speech_lse_c": round(sum(r["lse_c"] for r in sp) / len(sp), 3) if sp else None,
                          "lse_c": w.get("lse_c"), "offset": w.get("offset_frames")}
    return out


def eval_measure(t, fs, od, so):
    import metrics
    cal = json.loads((od / "calib.json").read_text())
    parts = json.loads((so / "demo_parts.json").read_text())
    sn, sc = os.environ.get("FAC_SN"), os.environ.get("FAC_SC")
    res = {}
    for v in ("before", "after"):
        mp4 = so / f"render_{v}.mp4"
        if not mp4.exists():
            continue
        m = metrics.measure(mp4, cal, so, v, canvas=od / "canvas.png")
        m["sync"] = sync_parts(mp4, parts, sn, sc, so / f"sync_{v}") if sn and sc else {}
        res[v] = m
        rows = metrics.verdict(m, fs["bars"], m["sync"], gate_edge=any("hair_below_chin" in f for f in cal.get("flags", [])))
        ok, txt = metrics.verdict_text(rows)
        res[v]["verdict"] = {"pass": ok, "rows": rows}
        say(f"--- {v} ({'released UNet' if v == 'before' else 'teacher UNet'})\n{txt}")
    (so / "eval.json").write_text(json.dumps(res, indent=1, default=str))
    passed = bool(res.get("after", {}).get("verdict", {}).get("pass"))
    say(f"EVAL_VERDICT {t['id']}: {'PASS' if passed else 'FAIL'}")
    if not passed:
        raise SystemExit(5)
    return {"pass": passed}


def st_card(t, fs, od, so):
    cal = json.loads((od / "calib.json").read_text())
    blk = C.character_block(t, cal, fs, unet=trained_unet(t, fs, od))
    env = {"AV_LOAD_CHAR": json.dumps(blk), "FAC_CASES": fs["card"]["cases"], "FAC_SECS": str(fs["card"]["secs"]),
           "FAC_OUT": str(so)}
    sh(["bash", str(HERE / "card_check.sh")], env=env, timeout=C.TIMEOUT_MIN["card"] * 60 - 120)
    import metrics
    out = {"rooms": {}}
    for rec in sorted((so / "load").glob("load*_room*.mp4"))[:2]:
        m = metrics.measure(rec, cal, so, rec.stem, crops=True, with_mouth=True, canvas=od / "canvas.png")
        out["rooms"][rec.stem] = {"hair_tear_max": m["hair_tear"]["ring"]["max"], "blinks": m["blinks"],
                                  "dy_speaking_mean": m["head_dy"].get("dy_speaking_mean")}
        say(f"CARD_REC {rec.stem}: {json.dumps(out['rooms'][rec.stem])}")
    (so / "card_measures.json").write_text(json.dumps(out, indent=1))
    return out


def st_video(t, fs, od, so):
    """Before / after side by side (released UNet | teacher UNet, same demo, same motion) + the 4x hair crops, the
    publish snippet, and a short summary; the run artifact holds them (and they can be copied to the scratchpad)."""
    ev = od / "eval"
    b, a = ev / "render_before.mp4", ev / "render_after.mp4"
    dst = so / f"avatar_{t['id']}_before_after.mp4"
    font = next((p for p in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",) if Path(p).exists()), None)
    lab = (lambda s: f",drawtext=fontfile={font}:text='{s}':x=12:y=12:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.5") if font else (lambda s: "")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(b), "-i", str(a), "-filter_complex",
                    f"[0:v]scale=632:550{lab('before: base model')}[l];[1:v]scale=632:550{lab('after: ' + t['id'])}[r];[l][r]hstack=inputs=2[v]",
                    "-map", "[v]", "-map", "1:a", "-c:v", "libx264", "-crf", "18", "-c:a", "aac", "-shortest", str(dst)], check=True)
    for f in ev.glob("hair4x_*.png"):
        shutil.copy(f, so / f.name)
    cal = json.loads((od / "calib.json").read_text())
    blk = C.character_block(t, cal, fs, unet=trained_unet(t, fs, od))
    (so / "publish_live_json_snippet.json").write_text(json.dumps({"musetalk": {"characters": {t["character_id"]: blk}}}, indent=1))
    (so / "teacher_calib_snippet.json").write_text(json.dumps({"calib": {k: cal[k] for k in ("head", "eyes", "head_box")}}, indent=1))
    say(f"VIDEO {dst.name} ({dst.stat().st_size // 1024} KB); publish snippet written (manual PR, owner approves)")
    return {"video": dst.name}


STAGES = {"footage": st_footage, "listen": st_listen, "train": st_train, "eval": st_eval, "card": st_card, "video": st_video}


def cmd_run(a):
    t, _ = teacher(a.teacher)
    fs = C.factory_settings()
    if t.get("stage") in ("dry", "check", "live", "none"):
        say(f"REFUSED: teacher stage {t.get('stage')} never runs a Modal stage")
        return 1
    err, blk = C.validate(t, fs)
    if err or blk_hits(blk, [a.stage]):
        say("REFUSED: " + "; ".join(err + blk_hits(blk, [a.stage])))
        return 1
    od = Path(a.out) / t["id"]
    so = od / a.stage
    so.mkdir(parents=True, exist_ok=True)
    if a.stage in ("footage", "listen"):
        inputs(t, od)
    t0 = time.time()
    say(f"STAGE {C.LETTER[a.stage]}. {a.stage} for {t['id']} starts {cairo_now()}")
    info = STAGES[a.stage](t, fs, od, so)
    info["minutes"] = round((time.time() - t0) / 60, 1)
    if a.stage != "video":
        mark_done(t, a.stage, info, so)
    say(f"STAGE {a.stage} done {cairo_now()}: {json.dumps(info, default=str)[:1500]}")
    return 0


def cmd_eval_measure(a):
    t, _ = teacher(a.teacher)
    od = Path(a.out) / t["id"]
    return 0 if eval_measure(t, C.factory_settings(), od, od / "eval").get("pass") else 5


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["plan", "guard", "run", "done", "eval-measure"])
    ap.add_argument("--teacher", required=True)
    ap.add_argument("--stage", default="")
    ap.add_argument("--out", default="out/factory")
    a = ap.parse_args()
    fn = {"plan": cmd_plan, "guard": cmd_guard, "run": cmd_run, "done": cmd_done, "eval-measure": cmd_eval_measure}[a.cmd]
    raise SystemExit(fn(a))


if __name__ == "__main__":
    main()
