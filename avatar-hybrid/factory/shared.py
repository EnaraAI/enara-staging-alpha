"""The shared MuseTalk UNet (AVATAR_SHARED_MODEL_PLAN): one UNet trained on several teachers' footage, then judged on
a teacher it never saw (and on today's teacher, who must not get worse). Config: avatar-hybrid/teachers/_shared.json.
Run by .github/workflows/avatar-shared-train.yml; built, NOT run (owner 9 Dec: no spend).

  plan  --cfg _shared.json --out O     (no Modal) the data set it would build, the mt_ft config, the cost vs the cap
  run   --cfg _shared.json --out O --stage prep|train|eval|all    through mt_ft.py (MTFT_ROOT = the shared root)
After a pass and the owner's approval, its best checkpoint goes to teachers/_factory.json "shared_unet" (a PR), and
teachers in mode "shared" use it with no per-teacher training (about $1 each).
"""
import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
AH = HERE.parent
sys.path.insert(0, str(HERE))


def mtft_cfg(S, qc_pass=None):
    """The mt_ft.py config of the shared run. qc_pass: {teacher id: [clips that passed the footage QC]} (from the
    volume at run time; the plan shows placeholders)."""
    base = json.loads((AH / "mt_ft.json").read_text())
    clips = []
    for t in S["teachers"]:
        names = t["clips"] if isinstance(t["clips"], list) else (qc_pass or {}).get(t["id"], [f"<{t['id']} qc_pass>"])
        clips += [{"name": c, "gf": t["foot"], "out": f"{t['id']}_{c}"} for c in names]
    H = S["held_out"]
    tr = S["train"]
    return {"stage": "train", "clips": clips, "held_out": [{"name": c, "gf": H["foot"]} for c in H["clips"]],
            "val": ["default_c12", "default_c13"], "shift_s": float(tr["shift_s"]), "scorer_sha": base["scorer_sha"],
            "hd_dir": H["hd_dir"], "hd_mat": H["hd_mat"], "baseline": True,
            "train": {**base["train"], "cap_s": int(tr["cap_s"]), "ckpt_every_s": int(tr["ckpt_every_s"])},
            **({"init_unet": tr["init_unet"]} if tr.get("init_unet") else {}), "collect_tags": [], "collect_mp4": False}


def plan(S):
    c = mtft_cfg(S)
    est = sum(S["est_usd"].values())
    n_fixed = sum(len(t["clips"]) for t in S["teachers"] if isinstance(t["clips"], list))
    L = [f"SHARED PLAN stage {S['stage']}: {len(S['teachers'])} teachers "
         f"({', '.join(t['id'] for t in S['teachers'])}), held-out face {S['held_out']['id']}",
         f"  data: {n_fixed} fixed clips + the QC-passed clips of "
         f"{sum(1 for t in S['teachers'] if not isinstance(t['clips'], list))} factory teachers; val {c['val']}",
         f"  train: mt_ft.py recipe, {S['train']['cap_s'] // 60} min H100, checkpoint every {S['train']['ckpt_every_s'] // 60} min, "
         f"each evaluated on {S['held_out']['id']} ({S['held_out']['hd_dir']}); app {S['app']}, root {S['root']}",
         f"  eval: best checkpoint vs released UNet on {S['held_out']['id']}; today's teacher on it "
         f"({', '.join(e['name'] for e in S['also_eval'])}); bar LSE-C >= {S['bar']['speech_lse_c_min']}, "
         f"mouth >= {S['bar']['mouth_lapvar_760_min']}, today's drop <= {S['bar']['today_lse_c_drop_max']}",
         f"  estimate ${est:.2f} ({json.dumps(S['est_usd'])}) + spent ${S.get('spent_usd', 0):.2f} vs cap ${S['task_cap_usd']:.2f}"
         f" -> {'fits' if est + S.get('spent_usd', 0) <= S['task_cap_usd'] else 'DOES NOT FIT'}",
         "  needs first (owner): the 3 generated faces approved, each a factory teacher run with stage footage; "
         "the held-out face with stage listen"]
    return "\n".join(L), c


def run(S, stage, out):
    import run as R  # the factory's Modal CLI helpers (only here: never in plan)
    o = Path(out)
    o.mkdir(parents=True, exist_ok=True)
    qp = {}
    for t in S["teachers"]:
        if not isinstance(t["clips"], list):
            p = o / f"footage_{t['id']}.json"
            if not R.vol_get(f"/work/factory/{t['id']}/footage.json", p):
                R.say(f"SHARED STOP: {t['id']} has no footage on the volume (run its factory footage stage first)")
                raise SystemExit(2)
            qp[t["id"]] = json.loads(p.read_text())["pass"]
    c = mtft_cfg(S, qp)
    cp = o / "mt_ft_shared.json"
    cp.write_text(json.dumps(c, indent=1))
    env = {"MTFT_APP": S["app"], "MTFT_ROOT": S["root"]}
    for st in (["prep", "train"] if stage == "all" else [stage] if stage in ("prep", "train") else []):
        R.modal_run(AH / "mt_ft.py", ["--stage", st, "--cfg", str(cp), "--out", str(o)], env, 3 * 3600)
    if stage in ("train", "eval", "all"):
        res = {p.stem[5:]: json.loads(p.read_text()) for p in o.glob("eval_*.json")}
        best, rows = R.best_checkpoint(res)
        for r in rows:
            R.say(f"SHARED_CKPT {r['tag']:<8} held-out speaking LSE-C {r['speech_lse_c']} mouth {r['mouth']}")
        if best:
            for e in S["also_eval"]:  # today's teacher on the best shared checkpoint (and on his own UNet as the reference)
                ce = {**c, "hd_dir": e["hd_dir"], "hd_mat": e["hd_mat"], "held_out": [{"name": x, "gf": e["foot"]} for x in e["clips"]],
                      "eval": {f"{e['name']}_shared": best["unet"], f"{e['name']}_own": json.loads((AH / "teachers" / "_factory.json").read_text())["live_unet"]}}
                ep = o / f"mt_ft_eval_{e['name']}.json"
                ep.write_text(json.dumps(ce, indent=1))
                R.modal_run(AH / "mt_ft.py", ["--stage", "eval", "--cfg", str(ep), "--out", str(o / e["name"])], env, 3600)
            (o / "shared_best.json").write_text(json.dumps({"best": best, "table": rows}, indent=1))
            R.say(f"SHARED_BEST {best['tag']} {best['unet']}: owner decides; then _factory.json shared_unet (a PR)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["plan", "run"])
    ap.add_argument("--cfg", default=str(AH / "teachers" / "_shared.json"))
    ap.add_argument("--stage", default="")
    ap.add_argument("--out", default="out/shared")
    a = ap.parse_args()
    S = json.loads(Path(a.cfg).read_text())
    txt, c = plan(S)
    print(txt, flush=True)
    Path(a.out).mkdir(parents=True, exist_ok=True)
    (Path(a.out) / "mt_ft_shared_plan.json").write_text(json.dumps(c, indent=1))
    if a.cmd == "plan" or S["stage"] == "dry":
        assert "modal" not in sys.modules
        print("DRY_RUN_GUARD modal imported: False; Modal calls made: 0", flush=True)
        return
    run(S, a.stage or S["stage"], a.out)


if __name__ == "__main__":
    main()
