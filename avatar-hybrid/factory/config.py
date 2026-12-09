"""Teacher configs (avatar-hybrid/teachers/<id>.json), their validation, the stage plan, the cost estimate and the
budget guard of the teacher factory. Pure Python: no Modal, no network (the dry run and the tests use only this).

A teacher config:
  id            [a-z0-9_]{2,24}; the volume folder /work/factory/<id>, the apps avatar-fac-<id>-*
  character_id  "c_" + 12 hex = sha1("teacher:<id>")[:12] (what lessons send as character_id; "" = today's teacher)
  photo         repo path of the one photo           consent  "generated face ..." or "consent on file ..." (required)
  voice         {"gender": "m" | "f"}                 mode     "finetune" (per-teacher 1 h training) | "shared"
  stage         dry | check | all | footage | train | listen | eval | card | video | live | none
  caps_usd      per stage (footage, train, listen, eval, card, video) and "total"
  spent_usd     what earlier runs of this teacher spent (the guard adds the Modal bill of its apps)
  optional: footage / train overrides of teachers/_factory.json, shared_unet (mode shared), calib (written by publish)
"""
import hashlib
import json
import math
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
TEACHERS = HERE.parent / "teachers"
ORDER = ["photo", "calib", "footage", "train", "listen", "eval", "card", "video", "publish"]
LETTER = dict(zip(ORDER, "abcdefghi"))
# run order: e (listen) before d (train), because the training's checkpoint evals render through the teacher's own
# calmlive set, which e builds
GPU_STAGES = ["footage", "listen", "train", "eval", "card", "video"]
CAP_KEYS = ["footage", "train", "listen", "eval", "card", "video"]
STAGE_VALUES = ["dry", "check", "all", "live", "none"] + GPU_STAGES
TIMEOUT_MIN = {"footage": 90, "train": 95, "listen": 35, "eval": 40, "card": 70, "video": 15}


def factory_settings():
    return json.loads((TEACHERS / "_factory.json").read_text())


def character_id(tid):
    return "c_" + hashlib.sha1(f"teacher:{tid}".encode()).hexdigest()[:12]


def load(path):
    p = Path(path)
    if not p.is_absolute() and not p.exists():
        p = REPO / p
    return json.loads(p.read_text()), p


def validate(t, fs=None):
    """(errors, blockers): errors = the config is wrong (nothing runs); blockers = right, but a GPU stage cannot run yet
    (owner items: a missing voice reference, no shared UNet)."""
    fs = fs or factory_settings()
    err, blk = [], []
    tid = t.get("id", "")
    if not re.fullmatch(r"[a-z0-9_]{2,24}", tid or ""):
        err.append("id: 2-24 of a-z 0-9 _")
    if tid == "default":
        if t.get("stage") not in ("live", "none"):
            err.append("default is today's hand-built teacher: stage must be live / none")
        return err, blk
    if t.get("character_id") != character_id(tid):
        err.append(f"character_id must be {character_id(tid)} (sha1 of the id)")
    if t.get("stage") not in STAGE_VALUES:
        err.append(f"stage: one of {STAGE_VALUES}")
    if t.get("mode") not in ("finetune", "shared"):
        err.append("mode: finetune | shared")
    ph = t.get("photo") or ""
    if not ph or not (REPO / ph).is_file():
        err.append(f"photo not found in the repo: {ph!r}")
    elif Path(ph).suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
        err.append("photo: png / jpg / webp")
    c = (t.get("consent") or "").lower()
    if not (c.startswith("generated face") or c.startswith("consent on file")):
        err.append("consent: 'generated face ...' or 'consent on file ...' (no real person without consent)")
    g = (t.get("voice") or {}).get("gender")
    if g not in ("m", "f"):
        err.append("voice.gender: m | f")
    else:
        miss = [f"{lang}_{g}" for lang in ("ar", "en") if f"{lang}_{g}" not in fs["voices"]["available"]]
        if miss and t.get("mode") == "finetune":
            blk.append(f"footage: no {'/'.join(miss)} voice reference on enara-voice yet (owner: a female reference "
                       "must be recorded / chosen and published first)" if g == "f" else f"footage: voice {miss} missing")
        if miss:
            blk.append(f"eval: the demo is spoken by the teacher's voice ({'/'.join(miss)} missing)")
    caps = t.get("caps_usd") or {}
    if not isinstance(caps.get("total"), (int, float)):
        err.append("caps_usd.total: a number")
    for k in CAP_KEYS:
        if k in caps and not isinstance(caps[k], (int, float)):
            err.append(f"caps_usd.{k}: a number")
    if t.get("mode") == "shared" and not (t.get("shared_unet") or fs.get("shared_unet")):
        blk.append("train: mode shared needs the shared UNet (avatar-shared-train.yml, then _factory.json shared_unet)")
    if not isinstance(t.get("spent_usd", 0), (int, float)):
        err.append("spent_usd: a number")
    return err, blk


def stages_to_run(t):
    """The GPU stages this push runs, in order (the CPU stages a and b always run first)."""
    st = t.get("stage")
    if st in ("dry", "check", "live", "none"):
        return []
    want = GPU_STAGES if st == "all" else [st]
    skip = {"footage", "train"} if t.get("mode") == "shared" else set()
    return [s for s in want if s not in skip]


def footage_plan(t, fs):
    f = {**fs["footage"], **(t.get("footage") or {})}
    clip_s = (93 + (int(f["segments"]) - 1) * 80) / 25
    n = max(1, math.ceil(float(f["minutes"]) * 60 / clip_s))
    return {"clips": n, "clip_s": round(clip_s, 2), "video_s": round(n * clip_s, 1), "segments": int(f["segments"]),
            "resolution": f["resolution"], "parallel": int(f["parallel"]),
            "usd": round(n * clip_s * float(f["usd_per_video_s"]) + float(f["tts_usd"]) + float(f["qc_usd"]), 2)}


def estimate(t, fs=None):
    """{stage: usd} for every stage of this teacher's mode (CPU stages 0; skipped stages 0)."""
    fs = fs or factory_settings()
    shared = t.get("mode") == "shared"
    tr = {**fs["train"], **(t.get("train") or {})}
    e = {"photo": 0.0, "calib": 0.0,
         "footage": 0.0 if shared else footage_plan(t, fs)["usd"],
         "train": 0.0 if shared else round(float(tr["usd"]) * float(tr["cap_s"]) / 3600 + float(tr["prep_usd"]), 2),
         "listen": round(float(fs["listen"]["usd"]) + float(fs["listen"]["set_usd"]), 2),
         "eval": float(fs["eval"]["usd"]),
         "card": round(float(fs["card"]["usd"]) + float(fs["card"]["trt_build_usd"]), 2),
         "video": 0.0, "publish": 0.0}
    return e


def paths(t, fs=None):
    fs = fs or factory_settings()
    tid = t["id"]
    root = f"{fs['volume_root']}/{tid}"
    sset = f"f_{tid}_calmlive"
    return {"root": root, "input": f"{root}/input", "foot": f"{root}/foot", "mtft": f"{root}/mtft", "eval": f"{root}/eval",
            "done": f"{root}/done", "calm_dir": f"/work/livebody/hdf_{tid}_calm125", "set": sset,
            "hd_dir": f"/work/livebody/hd{sset}125", "hd_mat": f"mat_hd{sset}125",
            "apps": {s: f"{fs['app_prefix']}-{tid.replace('_', '-')}-{s}" for s in ("foot", "ft", "set", "eval")}}


def unet_for(t, fs=None, step=None):
    """The UNet the teacher's character loads: shared = the shared UNet; finetune = its best checkpoint, copied to
    <mtft>/unet-<id>-s<step>.pth (recorded in done/train.json). The id and step are in the file name because the
    live child caches its TensorRT engine by the UNet's folder, file name and size (musetalk_live.build_trt): two
    teachers' 'best_unet.pth' would share one engine."""
    fs = fs or factory_settings()
    if t.get("mode") == "shared":
        return t.get("shared_unet") or fs.get("shared_unet") or ""
    return f"{paths(t, fs)['mtft']}/unet-{t['id']}-s{step if step is not None else '<step>'}.pth"


def character_block(t, calib, fs=None, unet=None):
    """What publish adds to live.json musetalk.characters[<character_id>] (and the card check loads as its test
    character): the teacher's own HD set, materials, UNet and live motion with HIS calibrated head mask."""
    fs = fs or factory_settings()
    p = paths(t, fs)
    lm = json.loads(json.dumps(fs["live_motion"]))
    lm["mask"] = {**calib["head"], "type": "head"}
    return {"id": t["character_id"], "teacher": t["id"], "hd_dir": p["hd_dir"], "hd_mat": p["hd_mat"],
            "unet": unet or unet_for(t, fs), "head_cx": calib["head_box"]["head_cx"], "head_h": calib["head_box"]["head_h"],
            "live_motion": lm, "portrait": f"{p['input']}/crop.png"}


def bill_spent(rows, prefix):
    """Modal list cost of the apps whose name starts with prefix, from `modal billing report --json` rows."""
    tot = 0.0
    for r in rows or []:
        n = str(r.get("description") or r.get("object_name") or "")
        if n.startswith(prefix):
            tot += float(r.get("cost") or 0)
    return round(tot, 4)


def guard(t, stage, bill_rows, fs=None):
    """(ok, line): the run may start this stage only if the teacher's spend so far (the Modal bill of its apps, or
    spent_usd if that is more) + this stage's estimate fits the stage cap and the total cap."""
    fs = fs or factory_settings()
    est = estimate(t, fs)[stage]
    caps = t.get("caps_usd") or {}
    billed = bill_spent(bill_rows, f"{fs['app_prefix']}-{t['id'].replace('_', '-')}-")
    spent = max(billed, float(t.get("spent_usd", 0)))
    cap_s = float(caps.get(stage, est * 1.3))
    cap_t = float(caps["total"])
    ok = est <= cap_s and spent + est <= cap_t
    return ok, (f"BUDGET {t['id']} {stage}: spent ${spent:.2f} (bill ${billed:.2f}) + estimate ${est:.2f} vs stage cap "
                f"${cap_s:.2f}, total cap ${cap_t:.2f} -> {'ok' if ok else 'BUDGET_STOP'}")


def plan(t, fs=None, calib=None, photo=None):
    """The dry-run plan: every stage, what it would run, where, its estimate and cap, and the total."""
    fs = fs or factory_settings()
    err, blk = validate(t, fs)
    est = estimate(t, fs)
    caps = t.get("caps_usd") or {}
    p = paths(t, fs)
    shared = t.get("mode") == "shared"
    fp = footage_plan(t, fs)
    tr = {**fs["train"], **(t.get("train") or {})}
    run = set(stages_to_run({**t, "stage": "all"}))
    rows = [
        ("photo", "runner CPU", "factory/photo.py: MediaPipe face + pose + size + sharpness + plain wall; 544x704 crop "
         "(generators' start image) + 1100x550 canvas", True),
        ("calib", "runner CPU", "factory/calib.py: head warp mask, roll pivot, neck column, head_box, blink eye region",
         True),
        ("footage", "Modal H100 x<=%d + enara-voice" % fp["parallel"],
         f"genfoot talk: {fp['clips']} LongCat clips x {fp['clip_s']} s = {fp['video_s']} s at {fp['resolution']} "
         f"(head crop), our voice ({(t.get('voice') or {}).get('gender', '?')}), QC (facenet identity, flicker, mouth); "
         f"app {p['apps']['foot']} -> {p['foot']}", "footage" in run),
        ("train", "Modal CPU prep + H100", (f"skip: shared UNet {unet_for(t, fs) or '(none yet)'}" if shared else
         f"mt_ft prep (2-frame A/V offset fix, {tr['held_out']} clips held out) + train {int(tr['cap_s']) // 60} min, "
         f"checkpoint every {int(tr['ckpt_every_s']) // 60} min, each evaluated on an L4; best by held-out speaking "
         f"LSE-C; app {p['apps']['ft']} -> {p['mtft']}"), "train" in run),
        ("listen", "Modal H100 + CPU", f"one {fs['listen']['frames']}-frame Wan2.2 blink clip (genfoot Listen) -> canvas "
         f"clip {p['calm_dir']} -> calmlive still + blink (mt_hd still) {p['hd_dir']} -> MuseTalk materials "
         f"/mtw/{p['hd_mat']} (mt_hd chainprep)", True),
        ("eval", "Modal L4 + runner CPU", "offline render of the fixed Egyptian + English demo through the live child "
         "(speak_eval.py), base UNet (before) and the teacher's UNet (after); SyncNet, mouth sharpness, hair tear + 4x "
         "hair crops, blink count, speaking head dy; pass / fail vs _factory.json bars", True),
        ("card", "Modal L40S (avatar-live-load4f)", "card check: 13 lessons on one card with this teacher as the test "
         "character (AV_LOAD_CHAR), real LiveKit viewers; rooms, fps, underruns; hair tear + blinks on the recordings",
         True),
        ("video", "runner CPU", "before / after video (demo render, base vs teacher UNet, side by side) + 4x hair crops "
         "-> run artifacts", True),
        ("publish", "MANUAL", f"separate small PR adding {t.get('character_id')} to live.json musetalk.characters; the "
         "owner approves after the before / after video", False),
    ]
    out = {"teacher": t.get("id"), "mode": t.get("mode"), "stage": t.get("stage"), "errors": err, "blockers": blk,
           "runs_now": stages_to_run(t), "stages": []}
    tot = 0.0
    for name, where, what, active in rows:
        e = est[name] if active else 0.0
        tot += e
        out["stages"].append({"stage": f"{LETTER[name]}. {name}", "where": where, "what": what,
                              "runs_in_all": bool(active) and name != "publish", "estimate_usd": round(e, 2),
                              "cap_usd": caps.get(name), "timeout_min": TIMEOUT_MIN.get(name)})
    out["total_estimate_usd"] = round(tot, 2)
    other = "shared" if t.get("mode") == "finetune" else "finetune"
    out["other_mode"] = {"mode": other, "total_estimate_usd": round(sum(estimate({**t, "mode": other}, fs).values()), 2)}
    out["run_order"] = [f"{LETTER[s]}. {s}" for s in ["photo", "calib"] + stages_to_run({**t, "stage": "all"})]
    out["total_cap_usd"] = caps.get("total")
    out["fits_total_cap"] = isinstance(caps.get("total"), (int, float)) and tot <= float(caps["total"])
    over = [s["stage"] for s in out["stages"] if s["cap_usd"] is not None and s["estimate_usd"] > float(s["cap_usd"])]
    out["over_stage_caps"] = over
    if photo is not None:
        out["photo_check"] = {"ok": photo.get("ok"), "failed": photo.get("failed"), "warnings": photo.get("warnings")}
    if calib is not None:
        out["calib"] = {k: calib[k] for k in ("head", "eyes", "head_box", "flags") if k in calib}
        out["character_block"] = character_block(t, calib, fs)
    return out


def plan_text(pl):
    L = [f"FACTORY PLAN teacher {pl['teacher']} mode {pl['mode']} stage {pl['stage']} (runs now: "
         f"{', '.join(pl['runs_now']) or 'no Modal stage'})"]
    for s in pl["stages"]:
        cap = "-" if s["cap_usd"] is None else f"${s['cap_usd']:.2f}"
        L.append(f"  {s['stage']:<11} {'RUN ' if s['runs_in_all'] else 'skip'} ${s['estimate_usd']:>5.2f} cap {cap:>7} "
                 f"{('timeout ' + str(s['timeout_min']) + ' min') if s['timeout_min'] else '':<15} {s['where']}: {s['what']}")
    L.append(f"  TOTAL estimate ${pl['total_estimate_usd']:.2f} of cap ${pl['total_cap_usd']} "
             f"({'fits' if pl['fits_total_cap'] else 'DOES NOT FIT'})"
             + (f"; over stage caps: {pl['over_stage_caps']}" if pl["over_stage_caps"] else ""))
    L.append(f"  run order: {' -> '.join(pl['run_order'])} (e before d: the checkpoint evals render through the "
             "teacher's own calmlive set)" if "d. train" in pl["run_order"] else f"  run order: {' -> '.join(pl['run_order'])}")
    L.append(f"  mode {pl['other_mode']['mode']} would cost about ${pl['other_mode']['total_estimate_usd']:.2f}")
    for e in pl["errors"]:
        L.append(f"  ERROR {e}")
    for b in pl["blockers"]:
        L.append(f"  BLOCKED {b}")
    if "photo_check" in pl:
        L.append(f"  photo check: {'ok' if pl['photo_check']['ok'] else 'FAILED ' + str(pl['photo_check']['failed'])}"
                 + (f", warnings {pl['photo_check']['warnings']}" if pl["photo_check"]["warnings"] else ""))
    if "calib" in pl:
        L.append(f"  calib head {json.dumps(pl['calib']['head'])}")
        L.append(f"  calib eyes {pl['calib']['eyes']} head_box {pl['calib']['head_box']} flags {pl['calib']['flags']}")
    return "\n".join(L)
