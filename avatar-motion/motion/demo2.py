"""Motion v2 demo (fusha, Piper ar_JO-kareem; f pitched up 3.5 semitones): the board fills itself, the teacher
presents. Order: greet -> «المعادلة» and x^2+3x=10 appear -> a parabola draws itself -> a circle highlights x^2 and
the teacher points at it -> looks at the student -> thinks -> the hand-over zone appears (presented) -> listening.

Board items carry a board-space box (x, y, w, h in 0..1 of the board, origin top-left, y down), a kind and their
content, so the assembly can render them with the visual spec; `ink` gives optional stroke timings (v1 format).
"""
import json
import os

import numpy as np

from .demo import SEMITONES, _read, _write, tts, word_list

# The FULL whiteboard of the v3 classroom plate (nothing is handwritten, so the whole board is used). From the
# assembly's v3 plate fit: inner board px [501.5, 218.8]-[1506.9, 637.8] at 357.24 px/m, mapped with the same linear
# fit as the 16:9 area (centre -0.2778, top 2.0062 m): x -2.078..0.736 m, y 0.870..2.043 m, wall plane z = 0.03.
# Board boxes below are (x, y, w, h) in 0..1 of THIS full board, origin top-left, y down.
V3_SCENE = {"board": {"center": [-0.671, 1.4562, 0.03], "width": 2.8144, "height": 1.1729,
                      "convention": "full whiteboard of the v3 plate (inner edge), uv origin top-left, y down"},
            "student": [-0.7945, 1.1435, 5.7928], "home": [0.95, 0.5]}

ITEMS = {
    "t1": {"kind": "text", "content": "المعادلة", "dir": "rtl", "box": [0.45, 0.085, 0.18, 0.12], "reveal": "type",
           "reveal_s": 1.0},
    "eq1": {"kind": "math", "content": "x^2+3x=10", "box": [0.08, 0.08, 0.32, 0.14], "reveal": "type",
            "reveal_s": 1.6, "parts": {"x^2": [0.08, 0.08, 0.065, 0.14]}},
    "g1": {"kind": "graph", "content": {"fn": "x^2+3x-10", "fn_py": "x**2+3*x-10", "x": [-6, 3], "y": [-13, 9], "axes": True,
                                        "marks": [[-5, 0], [2, 0]]},
           "box": [0.08, 0.32, 0.28, 0.58], "reveal": "draw", "reveal_s": 2.4},
    "h1": {"kind": "highlight", "content": {"target": "eq1", "part": "x^2", "shape": "circle"},
           "box": [0.072, 0.065, 0.08, 0.17], "reveal": "draw", "reveal_s": 0.6},
    "z1": {"kind": "zone", "content": {"label": "", "style": "dashed"}, "box": [0.66, 0.36, 0.28, 0.52],
           "reveal": "fade", "reveal_s": 0.6},
}

LINES = [
    {"say": "أَهْلًا بِكَ! سَنَحُلُّ الْيَوْمَ مَعًا مُعَادَلَةً.",
     "events": [(0, {"type": "look", "target": "student"})]},
    {"say": "هَذِهِ هِيَ الْمُعَادَلَةُ عَلَى السَّبُّورَةِ.",
     "events": [(0, {"type": "item", "id": "t1"}), (0, {"type": "item", "id": "eq1", "delay": 0.7}),
                (2, {"type": "point", "target": "eq1", "hold": 1.0})]},
    {"say": "وَهَذَا مُنْحَنَى الدَّالَّةِ يَرْتَسِمُ أَمَامَكَ.",
     "events": [(0, {"type": "item", "id": "g1"}), (1, {"type": "turn", "dur": 2.6})]},
    {"say": "اُنْظُرْ إِلَى هَذَا الْحَدِّ التَّرْبِيعِيِّ.",
     "events": [(0, {"type": "item", "id": "h1"}), (1, {"type": "point", "target": "x2", "hold": 1.6})]},
    {"say": "هَلِ الْأَمْرُ وَاضِحٌ؟", "events": [(0, {"type": "look", "target": "student"})]},
    {"say": "حَسَنًا، دَعْنِي أُفَكِّرُ قَلِيلًا.", "pre": 0.8, "events": [(-1, {"type": "think", "dur": "utt+0.5"})]},
    {"say": "وَالْآنَ جَرِّبْ أَنْتَ فِي هَذِهِ الْمِسَاحَةِ.",
     "events": [(2, {"type": "item", "id": "z1"}), (3, {"type": "point", "target": "z1", "hold": 1.0})]},
]
GAP = 0.35
TOTAL = 30.0


def _box_strokes(item_id, it):
    """Optional ink strokes (v1 format) inside the item's box."""
    from .strokes import text_strokes
    x, y, w, h = it["box"]
    if it["kind"] in ("text", "math"):
        math = it["kind"] == "math"
        rtl = it.get("dir") == "rtl"
        s = text_strokes(it["content"], (x + w, y) if rtl else (x, y), height=h, math=math)
        allp = np.concatenate(s)
        u0, u1 = allp[:, 0].min(), allp[:, 0].max()
        v0, v1 = allp[:, 1].min(), allp[:, 1].max()
        k = min(w / max(u1 - u0, 1e-6), h / max(v1 - v0, 1e-6)) * 0.95  # fit inside the box
        ou = (x + w - (u1 - u0) * k) if rtl else x
        s = [np.stack([ou + (p[:, 0] - u0) * k, y + (h - (v1 - v0) * k) / 2 + (p[:, 1] - v0) * k], -1) for p in s]
    elif it["kind"] == "graph":
        g = it["content"]
        x0, x1 = g["x"]
        y0, y1 = g["y"]
        X = np.linspace(x0, x1, 80)
        Y = eval(g["fn_py"], {"__builtins__": {}}, {"x": X})  # noqa: S307 (our own constant spec above)
        u = x + (X - x0) / (x1 - x0) * w
        v = y + (y1 - Y) / (y1 - y0) * h
        ax_v = y + (y1 - 0) / (y1 - y0) * h
        ax_u = x + (0 - x0) / (x1 - x0) * w
        s = [np.array([[x, ax_v], [x + w, ax_v]]), np.array([[ax_u, y + h], [ax_u, y]]), np.stack([u, v], -1)]
    elif it["kind"] == "highlight":
        a = np.linspace(0, 2 * np.pi, 48)
        s = [np.stack([x + w / 2 + w / 2 * np.cos(a), y + h / 2 + h / 2 * np.sin(a)], -1)]
    else:  # zone: a dashed rectangle
        c = [(x, y), (x + w, y), (x + w, y + h), (x, y + h), (x, y)]
        s = []
        for (a0, b0), (a1, b1) in zip(c[:-1], c[1:]):
            for k in range(12):
                if k % 2 == 0:
                    s.append(np.array([[a0 + (a1 - a0) * k / 12, b0 + (b1 - b0) * k / 12],
                                       [a0 + (a1 - a0) * (k + 1) / 12, b0 + (b1 - b0) * (k + 1) / 12]]))
    return [np.asarray(p, float) for p in s]


def ink_timing(strokes, t0, dur):
    L = [float(np.linalg.norm(np.diff(s, axis=0), axis=1).sum()) + 1e-3 for s in strokes]
    tot = sum(L)
    out, t = [], t0
    for s, l in zip(strokes, L):
        d = dur * l / tot
        n = len(s)
        out.append({"uv": np.round(s, 4).tolist(), "t": np.round(t + np.linspace(0, d, n), 3).tolist()})
        t += d
    return out


def build2(teacher, voices_dir, out_dir, log=print):
    os.makedirs(out_dir, exist_ok=True)
    semis = SEMITONES[teacher]
    sr = 16000
    pieces, words, items, actions = [], [], [], []
    t = 0.4
    for k, ln in enumerate(LINES):
        wav = os.path.join(out_dir, f"_l{k}.wav")
        dur, spans, nal = tts(ln["say"], voices_dir, semis, wav)
        y, _ = _read(wav)
        os.remove(wav)
        wl = word_list(ln["say"], spans, dur, y, sr)
        t += ln.get("pre", 0.0)
        pieces.append((t, y))
        for w in wl:
            words.append({"w": w["w"], "t0": round(w["t0"] + t, 3), "t1": round(w["t1"] + t, 3), "line": k})
        for wi, e in ln["events"]:
            e = dict(e)
            te = t - ln.get("pre", 0.0) if wi < 0 else t + wl[min(wi, len(wl) - 1)]["t0"]
            te += e.pop("delay", 0.0)
            if e.get("dur") == "utt+0.5":
                e["dur"] = round(ln.get("pre", 0.0) + dur + 0.5, 2)
            e["t"] = round(te, 3)
            if e["type"] == "item":
                it = {"id": e["id"], **{k2: v for k2, v in ITEMS[e["id"]].items()}}
                it["t_start"] = e["t"]
                it["t_end"] = round(e["t"] + it["reveal_s"], 3)
                items.append(it)
            else:
                if e.get("target") == "x2":
                    e["target"] = "eq1.x^2"
                actions.append(e)
        log(f"line {k}: {dur:.2f}s at {t:.2f}s")
        t += dur + GAP
    total = max(TOTAL, t + 4.0)
    actions.append({"type": "listen", "t": round(t, 3), "dur": round(total - t, 2)})
    n = int(total * sr)
    mix = np.zeros(n, np.float32)
    for t0, y in pieces:
        a = int(t0 * sr)
        b = min(n, a + len(y))
        mix[a:b] += y[:b - a]
    wav = os.path.join(out_dir, f"demo_{teacher}_v2.wav")
    _write(wav, mix, sr)
    # the x^2 part box from the equation's own glyphs (the strokes are fitted to the item box)
    eqs = _box_strokes("eq1", ITEMS["eq1"])
    allp = np.concatenate(eqs)
    u0, u1 = allp[:, 0].min(), allp[:, 0].max()
    x2 = np.concatenate([p for p in eqs if p[:, 0].min() < u0 + 0.16 * (u1 - u0)])
    pb = [float(x2[:, 0].min() - 0.005), float(x2[:, 1].min() - 0.01), float(np.ptp(x2[:, 0]) + 0.01),
          float(np.ptp(x2[:, 1]) + 0.02)]
    pb = [round(v, 4) for v in pb]
    for it in items:
        if it["id"] == "eq1":
            it["parts"] = {"x^2": pb}
        if it["id"] == "h1":
            it["box"] = [round(pb[0] - 0.01, 4), round(pb[1] - 0.015, 4), round(pb[2] + 0.02, 4), round(pb[3] + 0.03, 4)]
    # pointing targets: the centre of the item, or of its sub-part (x^2 inside the equation)
    for it in items:
        it["center"] = [round(it["box"][0] + it["box"][2] / 2, 4), round(it["box"][1] + it["box"][3] / 2, 4)]
    item_ix = {it["id"]: it for it in items}
    point_items = []
    for a in actions:
        tg = a.get("target")
        if isinstance(tg, str) and "." in tg:
            iid, part = tg.split(".", 1)
            pb = item_ix[iid]["parts"][part]
            a["target_uv"] = [round(pb[0] + pb[2] / 2, 4), round(pb[1] + pb[3] / 2, 4)]
            point_items.append({"id": tg.replace("^", ""), "kind": "part", "box": pb, "point_at": a["target_uv"]})
            a["target"] = tg.replace("^", "")
        elif isinstance(tg, str) and tg in item_ix:
            a["target_uv"] = item_ix[tg]["center"]
    ink = [{"id": it["id"], "strokes": ink_timing(_box_strokes(it["id"], it), it["t_start"], it["reveal_s"])}
           for it in items if "t_start" in it]
    return {"teacher": teacher, "audio": wav, "words": words, "duration": round(total, 3),
            "start": {"at": V3_SCENE["home"]}, "items": items + point_items, "actions": actions, "ink": ink,
            "scene": V3_SCENE}


def save2(res, script, body_info, path_npz, path_json):
    from . import rot as R
    Q, T = res["q"], res["n_frames"]
    rv = R.to_rotvec(Q).astype(np.float32)
    np.savez_compressed(
        path_npz, fps=30, global_orient=rv[:, 0], body_pose=rv[:, 1:22].reshape(T, 63), jaw_pose=rv[:, 22],
        leye_pose=rv[:, 23], reye_pose=rv[:, 24], left_hand_pose=rv[:, 25:40].reshape(T, 45),
        right_hand_pose=rv[:, 40:55].reshape(T, 45), transl=res["transl"].astype(np.float32),
        betas=np.asarray(body_info["shape_param"], np.float32)[None], joints=res["joints"].astype(np.float32),
        look_target=res["look_target"].astype(np.float32), state=res["state"].astype(str),
        pen_visible=np.zeros(T, bool))
    side = {"fps": 30, "n_frames": T, "duration": script["duration"], "audio": os.path.basename(script["audio"]),
            "words": script["words"], "items": script["items"], "actions": script["actions"], "ink": script["ink"],
            "meta": {"version": "motion v2", "teacher": script["teacher"],
                     "convention": "SMPL-X, flat_hand_mean=True; y up, metres; transl as in the smplx layer with the "
                                   "body's own zero-pose joints (body_lbs.npz joints_zero_pose): world pelvis = "
                                   "joints_zero_pose[0] + transl",
                     "skeleton": body_info["source"], "betas": "shape_param (100) of the fitted body",
                     "board": {**script["scene"]["board"], "uv": "origin top-left, y down; plane z = center z"},
                     "student": script["scene"]["student"], "feet": res["feet"], "base_clips": len(res["base_clips"])},
            "events": [{"type": "item", "id": it["id"], "t_start": it.get("t_start"), "t_end": it.get("t_end")}
                       for it in script["items"] if "t_start" in it] + script["actions"]}
    with open(path_json, "w") as f:
        json.dump(side, f, ensure_ascii=False)
