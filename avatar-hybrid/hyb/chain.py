"""Clip graph: the live engine's choice of library clips for a timeline of lesson events, and the joins.

Every library clip starts in the neutral start pose (frame 0 is the start frame) and ends near it. A clip can also be
left early at an "exit": a frame whose pose distance to the start frame is small. Consecutive segments overlap by M
frames; the overlap is a crossfade with an optical-flow morph (RAFT), so a join is a short blend between two frames
that are both close to the neutral pose.

Event -> clip (motion json "actions"):
  point (target u < 0.4 left, < 0.65 mid, else right; the hand-over zone -> handover) -> arm extended AT the event time
  turn  -> the turn clip centred on the turn interval        think -> think clip, hand at chin ~0.8 s after t
  listen -> listen clip from t to the end
Gaps are filled with talk clips while there is speech (energy from the word timings) and idle clips in silence.
"""
import numpy as np

FPS = 25
M = 8  # overlap frames at a join
SOFT, SOFT_SHIFT = ("turn", "think", "listen"), 22


def category(name):
    base = name.rsplit("_s", 1)[0]
    for c in ("idle", "talk", "point_left", "point_mid", "point_right", "turn", "listen", "think", "handover"):
        if base.startswith(c):
            return c
    return base


def exits(info, thr=None, min_len=30, max_ext=15):
    """Frames where the clip may be left: pose close to the start (matte IoU distance in the clip's lowest 30%)
    and no arm stretched toward the board (arm extension <= max_ext px)."""
    d = np.asarray(info["dist"], float)
    n = len(d)
    ext = np.asarray(info.get("ext_px", [0] * n), float)
    if thr is None:
        thr = max(0.035, float(np.percentile(d, 30)))
    ks = [k for k in range(min_len, n) if d[k] <= thr and ext[k] <= max_ext]
    if n - 1 not in ks:
        ks.append(n - 1)
    return sorted(set(ks))


def speech_mask(words, n):
    m = np.zeros(n, bool)
    for w in words:
        m[int(w["t0"] * FPS):int(np.ceil(w["t1"] * FPS)) + 1] = True
    # bridge short pauses (< 0.5 s) inside a sentence
    idx = np.nonzero(m)[0]
    for a, b in zip(idx[:-1], idx[1:]):
        if 1 < b - a < 13:
            m[a:b] = True
    return m


def plan(motion, lib, n_total):
    """motion: the demo json (actions, words). lib: {clip: {"n", "dist", "apex", "rank"}} (only usable clips).
    Returns segments [{clip, a, b (clip frames, end exclusive), t0 (timeline start), stretch, role}] and a report."""
    bycat = {}
    for k, v in sorted(lib.items(), key=lambda kv: kv[1].get("rank", 0)):
        bycat.setdefault(category(k), []).append(k)
    used = {}

    def pick(cat):
        c = bycat.get(cat) or []
        if not c:
            return None
        i = used.get(cat, 0)
        used[cat] = i + 1
        return c[i % len(c)]

    anchors = []
    for a in motion["actions"]:
        t = a["t"]
        if a["type"] == "point":
            u = a.get("target_uv", [0.5])[0]
            cat = "handover" if a["target"].startswith("z") else ("point_left" if u < 0.4 else
                                                                   "point_mid" if u < 0.65 else "point_right")
            clip = pick(cat) or pick("point_right" if cat == "handover" else "point_mid")
            land = t
        elif a["type"] == "turn":
            clip, land = pick("turn"), t + a.get("dur", 2.0) / 2
        elif a["type"] == "think":
            clip, land = pick("think"), t + 0.8
        elif a["type"] == "listen":
            clip, land = pick("listen"), t
        else:
            continue
        if clip is None:
            continue
        apex = lib[clip].get("apex") or 0
        if a["type"] == "listen":
            apex = 0
        start = int(round(land * FPS)) - int(apex) - (M if HOLD else 0)
        anchors.append({"clip": clip, "a": 0, "b": lib[clip]["n"], "t0": start, "role": a["type"], "event_t": t,
                        "target": a.get("target"), "apex": int(apex), "land_t": round(land, 3)})
    anchors.sort(key=lambda s: s["t0"])
    report = {"shifts": [], "truncations": []}
    # resolve overlaps: leave the earlier clip at an exit after its apex, else delay the later one
    for i in range(1, len(anchors)):
        p, q = anchors[i - 1], anchors[i]
        need_end = q["t0"] + M  # p must end (exclusive) by here for an M-frame overlap
        if p["t0"] + seglen(p) <= need_end:
            continue
        over = p["t0"] + seglen(p) - need_end
        if q["role"] in SOFT and over <= SOFT_SHIFT:  # a soft event (turn/think/listen) waits for the gesture
            q["t0"] += over
            report["shifts"].append({"clip": q["clip"], "role": q["role"], "frames": int(over)})
            continue
        ex = [k + 1 for k in exits(lib[p["clip"]]) if k + 1 > p["apex"] + 8 and p["t0"] + k + 1 <= need_end]
        if ex:
            report["truncations"].append({"clip": p["clip"], "from": p["b"], "to": max(ex)})
            p["b"] = max(ex)
        else:
            ex = [k + 1 for k in exits(lib[p["clip"]]) if k + 1 > p["apex"] + 8]
            p["b"] = min(ex) if ex else p["b"]
            d = p["t0"] + seglen(p) - need_end
            q["t0"] += d
            report["shifts"].append({"clip": q["clip"], "role": q["role"], "frames": int(d)})
    sp = speech_mask(motion["words"], n_total + 200)
    segs = []
    cur = 0  # timeline frame where the previous segment ended (exclusive)
    for anc in anchors + [None]:
        target = anc["t0"] if anc else n_total
        first = not segs
        gap = target - cur
        lo = 0 if first else M  # the filler overlaps the previous segment
        if anc is not None and gap + lo + M < 24:  # too short for a filler: join directly, move the anchor
            want_t0 = cur - (0 if first else M)
            if want_t0 != anc["t0"]:
                report["shifts"].append({"clip": anc["clip"], "role": anc["role"], "frames": int(want_t0 - anc["t0"])})
            anc["t0"] = want_t0
        elif gap > 0:
            cat = "talk" if sp[cur:max(cur + 1, target)].mean() > 0.35 else "idle"
            pool = bycat.get(cat) or bycat.get("idle") or bycat.get("talk")
            fills = None
            for pl in [pool] + [bycat[c] for c in ("idle", "talk") if bycat.get(c) and bycat[c] is not pool]:
                try:
                    fills = fill(lib, pl, gap, lo, M if anc else 0, open_end=anc is None, rot=used.get(cat, 0))
                    break
                except ValueError:
                    continue
            if fills is None:  # no filler fits: the shortest filler, then the anchor moves after it
                c = pool[used.get(cat, 0) % len(pool)]
                L = min(k + 1 for k in exits(lib[c]))
                fills = [(c, L, L)] if gap + lo + M > 0.6 * L else []
                end = cur - lo + (L - M if fills else 0)
                report["shifts"].append({"clip": anc["clip"], "role": anc["role"], "frames": int(end - anc["t0"])})
                anc["t0"] = end
            used[cat] = used.get(cat, 0) + len(fills)
            t = cur - lo
            for clip, L, take in fills:
                segs.append({"clip": clip, "a": 0, "b": int(L), "t0": int(t), "len": int(take),
                             "stretch": round(max(0.5, take - (M if HOLD and t > 0 else 0)) / L, 4) if anc else 1.0,
                             "role": cat,
                             "speech_frac": round(float(sp[max(t, 0):t + take].mean()), 2)})
                t += take - M
            cur = t + M
        if anc is None:
            break
        L = seglen(anc)
        segs.append({**anc, "len": L, "stretch": 1.0})
        cur = anc["t0"] + L
    # clip the tail at the timeline end
    out = []
    for s in segs:
        if s["t0"] >= n_total:
            break
        s["len"] = int(min(s["len"], n_total - s["t0"]))
        out.append(s)
    report["landing"] = [{"role": s["role"], "target": s.get("target"), "event_t": s["event_t"],
                          "apex_t": round((s["t0"] + s["apex"] + (M if HOLD and s["t0"] > 0 else 0)) / FPS, 3),
                          "land_t": s["land_t"],
                          "err_s": round((s["t0"] + s["apex"] + (M if HOLD and s["t0"] > 0 else 0)) / FPS - s["land_t"], 3)}
                         for s in out if "event_t" in s]
    return out, report


def fill(lib, clips, gap, lo, hi, open_end=False, rot=0, smin=0.85, smax=1.18):
    """Filler segments for a gap: [(clip, clip_len L, timeline_len take)]; consecutive fillers overlap by M,
    the first overlaps the previous segment by lo, the last the next anchor by hi. Stretch take/L in [smin, smax]."""
    import itertools

    order = clips[rot % len(clips):] + clips[:rot % len(clips)]
    opts = {c: [k + 1 for k in exits(lib[c])][::3] + [lib[c]["n"]] for c in order}
    best = None
    for k in range(1, 5):
        W = gap + lo + hi + (k - 1) * M
        seq = [order[i % len(order)] for i in range(k)]
        if open_end:
            Ls = []
            rem = W
            for c in seq:
                L = max(opts[c])
                Ls.append(L)
                rem -= L - M
            if rem <= M:
                takes = Ls[:-1] + [Ls[-1] - max(0, -rem + M)]
                return list(zip(seq, Ls, takes))
            continue
        for Ls in itertools.product(*[sorted(set(opts[c])) for c in seq]):
            st = W / sum(Ls)
            if not (smin <= st <= smax):
                continue
            score = abs(np.log(st)) + 0.02 * k
            if best is None or score < best[0]:
                takes = [int(round(L * st)) for L in Ls]
                takes[-1] += W - sum(takes)
                best = (score, list(zip(seq, Ls, takes)))
        if best is not None:
            return best[1]
    raise ValueError(f"cannot fill a gap of {gap} frames")


HOLD = True  # the incoming clip holds its frame 0 (= the start frame) while the outgoing clip fades into it


def seglen(s):
    """Timeline length of a whole segment: its clip frames, + the M hold frames if it follows another segment."""
    return s["b"] - s["a"] + (M if HOLD and s["t0"] > 0 else 0)


def frame_index(seg, i):
    """Clip frame (float) for the i-th frame of a segment (stretch > 1 slows the segment down). With HOLD, a
    segment that follows another one shows its frame 0 for the M overlap frames, then plays: the blend is always
    between two near-neutral poses, never against the incoming clip's first motion (which ghosted the face)."""
    if HOLD and seg.get("t0", 0) > 0:
        i = max(0, i - M)
    return seg["a"] + min(i / seg.get("stretch", 1.0), seg["b"] - seg["a"] - 1)


def timeline_sources(segs, n_total):
    """Per timeline frame: list of (seg index, clip frame float, weight)."""
    src = [[] for _ in range(n_total)]
    for j, s in enumerate(segs):
        for i in range(s["len"]):
            t = s["t0"] + i
            if 0 <= t < n_total:
                src[t].append([j, frame_index(s, i), 1.0])
    for t in range(n_total):
        if len(src[t]) == 2:  # overlap: ramp from the earlier segment to the later one
            (ja, fa, _), (jb, fb, _) = src[t]
            sb = segs[jb]
            k = t - sb["t0"]
            w = (k + 1) / (M + 1)
            src[t] = [[ja, fa, 1 - w], [jb, fb, w]]
        elif len(src[t]) > 2:
            src[t] = src[t][-2:]
            src[t][0][2], src[t][1][2] = 0.5, 0.5
    return src
