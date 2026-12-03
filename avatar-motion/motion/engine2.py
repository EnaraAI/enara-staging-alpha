"""Motion v2: full-body SMPL-X from real motion only (the teacher presents; the board fills itself).

compose2(script, ...) -> SMPL-X at 30 fps for one lesson utterance. The body is stitched from real clips:

  * Base stream (talking and pauses): motion matching over ALL of BEAT2 (full body: legs, weight shifts, arms,
    hands). The utterance's prosody (energy, pitch movement, onsets, voicing; language-independent, so Arabic works)
    is cut into 40-frame windows every 20 frames; the top-K BEAT2 windows per step go through a Viterbi pass that
    also scores how smoothly neighbours join (all body joints over the 20-frame overlap); overlaps are cross-faded.
  * Action clips (Wan 2.2 reference clips -> GVHMR world-grounded SMPL-X): point (high / mid / far), step, turn,
    think and listen, placed at the event times and blended in and out over 0.5 s. A pointing clip is aligned so
    that its own apex lands on the event, held by slowing the clip near the apex, and its arm gets a light IK
    correction so the index aims at the board item (it never touches the board).
  * Root: the sources' own root motion (velocities in the body frame, scaled by pelvis height) is integrated; a
    slow correction keeps the teacher on the stand spot between intentional moves.
  * Feet: contact frames are detected on the result and each foot is locked in place with leg IK (no sliding);
    the lowest planted foot sits on the floor.
  * Head: light look corrections (student / board item), Seamless listening nods, eyes finish the gaze.
  * Hands: BEAT2's real hands in the base stream; GigaHands relaxed / point poses in the action clips.
"""
import numpy as np

from . import rot as R
from .audio import WIN, window_desc, prosody, speech_mask_from_words
from .body import J
from .compose import damp, smoothstep, yaw_to_student
from .config import FPS
from .fullbody import JOINTS, JPOS, heading
from .ik import look_angles, solve_arm, yaw_pitch_q

DEG = np.pi / 180
HOP = 20
FADE = 0.5


def wrap(a):
    return (a + np.pi) % (2 * np.pi) - np.pi


def lowpass(x, sec):
    """Zero-phase moving-average low-pass (edge padded)."""
    n = max(1, int(sec * FPS))
    k = np.hanning(n + 2)[1:-1]
    k /= k.sum()
    pad = n // 2 + 1
    xp = np.pad(x, [(pad, pad)] + [(0, 0)] * (x.ndim - 1), mode="edge")
    out = np.apply_along_axis(lambda v: np.convolve(v, k, mode="same"), 0, xp)
    return out[pad:pad + len(x)]


# --------------------------------------------------------------------------------------------- source tracks
class Source:
    """A contiguous run of source frames: local quats (n,51,4), root quats (n,4), pelvis (n,3) / pelvis height."""

    def __init__(self, q51, root, trans, hands=True):
        self.q = q51
        self.root = root
        self.trans = trans
        self.hands = hands

    @staticmethod
    def from_arrays(rv, root_rv, trans, hands=True):
        return Source(R.from_rotvec(rv.astype(np.float64)), R.from_rotvec(root_rv.astype(np.float64)),
                      trans.astype(np.float64), hands)

    def root_tracks(self):
        """Per frame: yaw velocity, horizontal velocity in the body frame, tilt (root without heading), height."""
        yaw = np.unwrap(heading(self.root))
        dyaw = np.diff(yaw, append=yaw[-1:])
        v = np.diff(self.trans, axis=0, append=self.trans[-1:])
        c, s = np.cos(-yaw), np.sin(-yaw)
        vl = np.stack([c * v[:, 0] + s * v[:, 2], np.zeros(len(v)), -s * v[:, 0] + c * v[:, 2]], -1)
        tilt = R.qmul(R.ry(-yaw), self.root)
        h = self.trans[:, 1] - np.median(self.trans[:, 1])
        return dyaw, vl, tilt, h


def time_map(n_out, n_src, apex_src=None, apex_out=None, slow=1.0):
    """Source frame (float) for every output frame: 1:1, optionally aligned on an apex and slowed around it."""
    t = np.arange(n_out, dtype=np.float64)
    if apex_src is None:
        return np.clip(t, 0, n_src - 1)
    d = t - apex_out
    k = np.where(np.abs(d) < 25, 1.0 / slow, 1.0)  # slower around the apex (holding the point)
    src = apex_src + np.cumsum(np.r_[0, k[1:]]) - np.cumsum(np.r_[0, k[1:]])[int(apex_out)]
    return np.clip(src, 0, n_src - 1)


def sample(src: Source, f):
    i0 = np.floor(f).astype(int)
    i1 = np.minimum(i0 + 1, len(src.q) - 1)
    a = (f - i0)
    q = R.slerp(src.q[i0], src.q[i1], a[:, None])
    root = R.slerp(src.root[i0], src.root[i1], a)
    tr = src.trans[i0] * (1 - a[:, None]) + src.trans[i1] * a[:, None]
    return Source(q, root, tr, src.hands)


# --------------------------------------------------------------------------------------------- base stream
class Matcher:
    def __init__(self, db, stride=4, log=print):
        self.db = db
        n = db.n_beat
        st = np.arange(0, n - WIN, stride)
        same = db.clip[st] == db.clip[st + WIN - 1]
        sem = db.sem
        cs = np.concatenate([[0], np.cumsum((sem >= 1) & (sem <= 3))])
        deictic = (cs[st + WIN] - cs[st]) > 0
        self.starts = st[same & ~deictic]  # BEAT2's own pointing gestures point at the audience: not in the base
        self.desc = window_desc(db.feats, self.starts).astype(np.float32)
        log(f"matcher: {len(self.starts)} windows")
        key = [JPOS[j] for j in (J["spine1"], J["spine3"], J["neck"], J["l_shoulder"], J["r_shoulder"], J["l_elbow"],
                                 J["r_elbow"], J["l_wrist"], J["r_wrist"], J["l_hip"], J["r_hip"], J["l_knee"],
                                 J["r_knee"])]
        self.key = key

    def frames(self, i):
        db = self.db
        return Source.from_arrays(db.rv[i], db.root[i], db.trans[i])

    def retrieve(self, F, k=40, seed=0, w_join=3.0, w_rep=3.0):
        db = self.db
        T = len(F)
        rng = np.random.default_rng(seed)
        steps = list(range(0, max(1, T - WIN + HOP), HOP))
        D = window_desc(F, np.array(steps))
        cands, costs = [], []
        for d in D:
            dist = ((self.desc - d) ** 2).mean(-1) + rng.random(len(self.desc)) * 0.02
            top = np.argpartition(dist, k)[:k]
            cands.append(top)
            costs.append(dist[top])
        ov = WIN - HOP

        def pose(c, a, b):
            idx = self.starts[c][:, None] + np.arange(a, b)[None]
            rv = db.rv[idx][:, :, self.key].astype(np.float64)
            return R.from_rotvec(rv)

        acc = costs[0].copy()
        back = []
        for t in range(1, len(steps)):
            a, b = pose(cands[t - 1], HOP, WIN), pose(cands[t], 0, ov)
            dots = np.abs(np.einsum("iojq,kojq->ikoj", a, b)).clip(0, 1)
            join = (2 * np.arccos(dots)).mean((2, 3))
            sa, sb = self.starts[cands[t - 1]][:, None], self.starts[cands[t]][None]
            same = db.clip[sa] == db.clip[sb]
            natural = same & (sa + HOP == sb)
            near = same & (np.abs(sa + HOP - sb) < 300)
            tot = acc[:, None] + w_join * join * (~natural) + w_rep * (near & ~natural) + costs[t][None]
            back.append(np.argmin(tot, 0))
            acc = tot.min(0)
        path = [int(np.argmin(acc))]
        for bk in reversed(back):
            path.append(int(bk[path[-1]]))
        path = path[::-1]
        chosen = [int(self.starts[cands[t][p]]) for t, p in enumerate(path)]
        self.last = [(db.names[db.clip[c]], c) for c in chosen]
        # overlap-add (raised cosine) of local rotations and of the root velocity tracks
        q = np.tile(R.IDENT, (T, 51, 1))
        dyaw, vl, tilt, h = np.zeros(T), np.zeros((T, 3)), np.tile(R.IDENT, (T, 1)), np.zeros(T)
        for n_, (s, c) in enumerate(zip(steps, chosen)):
            src = self.frames(c + np.arange(WIN))
            dy, v, ti, hh = src.root_tracks()
            a, b = s, min(T, s + WIN)
            m = b - a
            if n_ == 0:
                q[a:b], dyaw[a:b], vl[a:b], tilt[a:b], h[a:b] = src.q[:m], dy[:m], v[:m], ti[:m], hh[:m]
                continue
            o = min(ov, m)
            w = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, o + 2)[1:-1])
            q[a:a + o] = R.slerp(q[a:a + o], src.q[:o], w[:, None])
            tilt[a:a + o] = R.slerp(tilt[a:a + o], ti[:o], w)
            for arr, new in ((dyaw, dy), (h, hh)):
                arr[a:a + o] = arr[a:a + o] * (1 - w) + new[:o] * w
                arr[a + o:b] = new[o:m]
            vl[a:a + o] = vl[a:a + o] * (1 - w[:, None]) + v[:o] * w[:, None]
            q[a + o:b], vl[a + o:b], tilt[a + o:b] = src.q[o:m], v[o:m], ti[o:m]
        return q, dyaw, vl, tilt, h


# --------------------------------------------------------------------------------------------- compose
def apex_of(src: Source, body, kind):
    """Frame of the clip's key moment: arm most extended (point) / hand highest near the head (think)."""
    q = np.tile(R.IDENT, (len(src.q), 55, 1))
    q[:, JOINTS] = src.q
    q[:, 0] = R.qmul(R.ry(-heading(src.root)), src.root)
    G, P = body.fk(q)
    if kind == "point":
        ext = np.linalg.norm(P[:, J["r_wrist"]] - P[:, J["r_shoulder"]], axis=-1) + \
            0.5 * (P[:, J["r_wrist"], 1] - P[:, J["r_shoulder"], 1])
        side = P[:, J["r_wrist"], 0] - P[:, J["pelvis"], 0]  # the board is on the teacher's right (-x)
        score = ext - 0.3 * np.clip(side, 0, None)
    else:
        score = np.maximum(P[:, J["l_wrist"], 1], P[:, J["r_wrist"], 1])
    score = lowpass(score, 0.3)
    return int(np.argmax(score)), float(score.max())


def compose2(script, db, matcher, body, scene, listener=None, hands=None, log=print):
    B = scene.board
    hands = hands or {}
    tc = script.get("teacher_cfg", {})
    seed = int(tc.get("seed", 0))
    # ---- audio and timing
    au = script.get("audio")
    import soundfile as sf
    y, sr = sf.read(str(au), dtype="float32", always_2d=False)
    if y.ndim > 1:
        y = y.mean(1)
    words = script.get("words", [])
    T = int(np.ceil(script.get("duration", len(y) / sr + 0.5) * FPS))
    F, voiced = prosody(y, sr, T)
    speak = speech_mask_from_words([(w["t0"], w["t1"]) for w in words], T) if words else voiced
    t = np.arange(T) / FPS
    # ---- base stream
    q51, dyaw, vl, tilt, hgt = matcher.retrieve(F, seed=seed)
    log(f"base: {len(matcher.last)} BEAT2 windows from {len({c[0] for c in matcher.last})} clips")
    hand_w = np.ones(T)  # 1 = the source has real hands (BEAT2)
    # ---- action clips
    acts = sorted(script.get("actions", []), key=lambda a: a["t"])
    items = {it["id"]: it for it in script.get("items", [])}
    teacher = tc.get("name", "m2")
    move_mask = np.zeros(T, bool)  # intentional root moves (no stand-spot correction)
    point_tracks = []
    look_events = []
    listen_w = np.zeros(T)
    think_w = np.zeros(T)

    def ref(name):
        for nm in (f"v2_{teacher}_{name}", f"v2_{'f' if teacher == 'm2' else 'm2'}_{name}"):
            if nm in db.refs:
                return nm
        return None

    def target_of(a):
        tg = a.get("target", "student")
        if a.get("target_uv") is not None:
            return B.to_world(a["target_uv"])
        if isinstance(tg, str) and tg in items:
            it = items[tg]
            ctr = it.get("point_at") or [it["box"][0] + it["box"][2] / 2, it["box"][1] + it["box"][3] / 2]
            return B.to_world(ctr)
        if isinstance(tg, (list, tuple)):
            return B.to_world(tg)
        return None

    def place(name, t0, dur, apex_src=None, apex_at=None, slow=1.0, fade=FADE):
        r = db.refs[name]
        src = Source.from_arrays(r["rv"], r["root"], r["trans"], hands=False)
        a, b = int(t0 * FPS), min(T, int((t0 + dur) * FPS))
        if b <= a + 2:
            return None
        f = time_map(b - a, len(src.q), apex_src, None if apex_at is None else int(apex_at * FPS) - a, slow)
        s = sample(src, f)
        w = np.zeros(T)
        n = b - a
        k = int(fade * FPS)
        ramp = np.ones(n)
        ramp[:k] = smoothstep(np.linspace(0, 1, k))
        ramp[-k:] = np.minimum(ramp[-k:], smoothstep(np.linspace(1, 0, k)))
        w[a:b] = ramp
        return a, b, s, w

    layers = []
    for act in acts:
        typ = act["type"]
        if typ == "point":
            T3 = target_of(act)
            hgt_rel = T3[1] - 1.45
            here = np.asarray(script.get("start", {}).get("at", (0.95, 0.5)), float)
            far = abs(T3[0] - here[0]) > 1.8
            order = (["point_far", "point_mid", "point_high"] if far else
                     (["point_high", "point_mid", "point_far"] if hgt_rel > 0.25 else ["point_mid", "point_high", "point_far"]))
            name, ap = None, None
            for kind in order:  # first clip (own teacher, then the other) whose pointing is clean
                for nm in (f"v2_{teacher}_{kind}", f"v2_{'f' if teacher == 'm2' else 'm2'}_{kind}"):
                    if nm not in db.refs:
                        continue
                    r = db.refs[nm]
                    src = Source.from_arrays(r["rv"], r["root"], r["trans"], hands=False)
                    a_, _ = apex_of(src, body, "point")
                    yaw_rel = np.unwrap(heading(src.root)) - heading(src.root[:5]).mean()
                    ok = 15 <= a_ <= len(src.q) - 20 and np.abs(yaw_rel).max() < 1.1
                    log(f"  candidate {nm}: apex {a_ / FPS:.2f}s, max turn {np.degrees(np.abs(yaw_rel).max()):.0f} deg"
                        f" -> {'ok' if ok else 'skip'}")
                    if ok:
                        name, ap = nm, a_
                        break
                if name:
                    break
            if not name:
                continue
            hold = float(act.get("hold", 1.5))
            pre = min(ap / FPS, 1.3)
            post = min((len(src.q) - ap) / FPS, 1.4)
            slow = float(np.clip(hold / 0.8, 1.0, 2.2))
            t0 = act["t"] - pre
            L = place(name, t0, pre + hold + post, apex_src=ap, apex_at=act["t"] + 0.25, slow=slow)
            if L:
                layers.append(L)
                move_mask[L[0]:L[1]] = True
                point_tracks.append((act["t"], act["t"] + hold, T3))
                look_events.append((act["t"] - 0.3, act["t"] + hold, T3, 0.8))
            log(f"point {act.get('target')}: clip {name}, apex {ap / FPS:.2f}s, slow x{slow:.1f}")
        elif typ in ("think", "listen", "step", "turn"):
            name = ref(typ)
            dur = float(act.get("dur", 2.0))
            if not name:
                continue
            if typ == "listen":
                # chain the listening clip (cross-faded) to the requested length
                t0 = act["t"]
                n = len(db.refs[name]["rv"]) / FPS
                while t0 < act["t"] + dur - 0.3:
                    L = place(name, t0, min(n, act["t"] + dur - t0))
                    if L:
                        layers.append(L)
                    t0 += n - FADE
                listen_w = np.maximum(listen_w, smoothstep((t - act["t"]) / 0.5) * (t < act["t"] + dur))
            else:
                if typ == "think":
                    r = db.refs[name]
                    src = Source.from_arrays(r["rv"], r["root"], r["trans"], hands=False)
                    ap, _ = apex_of(src, body, "think")
                    pre = min(ap / FPS, 1.0)
                    L = place(name, act["t"], dur, apex_src=ap, apex_at=act["t"] + pre,
                              slow=float(np.clip(dur / (len(src.q) / FPS), 1.0, 2.0)))
                    think_w = np.maximum(think_w, smoothstep((t - act["t"]) / 0.6) * (t < act["t"] + dur))
                else:
                    L = place(name, act["t"], dur)
                if L:
                    layers.append(L)
                    if typ in ("step", "turn"):
                        move_mask[L[0]:L[1]] = True
            log(f"{typ}: clip {name} at {act['t']:.2f}s for {dur:.1f}s")
        elif typ == "look":
            T3 = target_of(act)
            look_events.append((act["t"], act["t"] + float(act.get("dur", 1e9)), T3, 0.6))
    # ---- merge the layers into the base (rotations and root tracks)
    q = q51.copy()
    for a, b, s, w in layers:
        ww = w[a:b]
        q[a:b] = R.slerp(q[a:b], s.q, ww[:, None])
        dy, v, ti, hh = s.root_tracks()
        dyaw[a:b] = dyaw[a:b] * (1 - ww) + dy * ww
        vl[a:b] = vl[a:b] * (1 - ww[:, None]) + v * ww[:, None]
        tilt[a:b] = R.slerp(tilt[a:b], ti, ww)
        hgt[a:b] = hgt[a:b] * (1 - ww) + hh * ww
        hand_w[a:b] = hand_w[a:b] * (1 - ww)
    # ---- root: integrate, then keep the stand spot / facing between intentional moves
    hp = float(body.J[0, 1] - body.floor)
    start = np.asarray(script.get("start", {}).get("at", tc.get("home", (0.95, 0.5))), float)
    face0 = yaw_to_student(start, scene)
    yaw = face0 + np.cumsum(np.r_[0, dyaw[:-1]])
    pos = np.zeros((T, 2))
    p = start.copy()
    for i in range(T):
        pos[i] = p
        c, s_ = np.cos(yaw[i]), np.sin(yaw[i])
        v = vl[i] * hp
        p = p + np.array([c * v[0] + s_ * v[2], -s_ * v[0] + c * v[2]])
    # stand-spot / facing correction (slow), not during intentional moves; targets follow the moves
    tgt_p = np.zeros_like(pos)
    tgt_y = np.zeros(T)
    cur_p, cur_y = start.copy(), face0
    for i in range(T):
        if move_mask[i]:
            cur_p = pos[i].copy()
            cur_y = yaw[i]
            tgt_p[i], tgt_y[i] = pos[i], yaw[i]
        else:
            tgt_p[i] = cur_p
            tgt_y[i] = yaw_to_student(cur_p, scene) if i == 0 or not move_mask[i - 1] else cur_y
            cur_y = tgt_y[i]
    pos = pos - lowpass(pos - tgt_p, 3.0)
    yaw = yaw - lowpass(wrap(yaw - tgt_y), 3.0)
    # after a move, ease the facing back to the student
    face = np.array([yaw_to_student(pp, scene) for pp in pos])
    ease = lowpass((~move_mask).astype(float), 1.5)
    yaw = yaw + wrap(face - yaw) * np.clip(ease, 0, 1) * 0.6
    # ---- full pose
    Q = np.tile(R.IDENT, (T, 55, 1))
    Q[:, JOINTS] = q
    Q[:, 0] = R.qmul(R.ry(yaw), tilt)
    # hands: real BEAT2 hands in the base stream, GigaHands relaxed in the action clips (no hands from video)
    for side, sl in (("l", slice(25, 40)), ("r", slice(40, 55))):
        rel = hands.get(f"{side}_relaxed")
        if rel is not None:
            Q[:, sl] = R.slerp(np.broadcast_to(R.from_rotvec(rel.reshape(15, 3)), Q[:, sl].shape), Q[:, sl],
                               hand_w[:, None])
    transl = np.zeros((T, 3))
    transl[:, 0] = pos[:, 0] - body.J[0, 0]
    transl[:, 2] = pos[:, 1] - body.J[0, 2]
    transl[:, 1] = -body.floor + lowpass(hgt, 0.15) * hp
    # ---- pointing: light end-effector correction of the right arm towards the item, index straight
    if point_tracks:
        G, P = body.fk(Q, transl)
        w_pt = np.zeros(T)
        tgt = np.zeros((T, 3))
        for t0, t1, T3 in point_tracks:
            w = np.clip(np.minimum(smoothstep((t - (t0 - 0.35)) / 0.45), 1 - smoothstep((t - t1) / 0.45)), 0, 1)
            tgt[w > w_pt] = T3
            w_pt = np.maximum(w_pt, w)
        idx = np.nonzero(w_pt > 1e-3)[0]
        if len(idx):
            S = P[idx, J["r_shoulder"]]
            d = tgt[idx] - S
            dist = np.linalg.norm(d, axis=-1, keepdims=True)
            d /= dist
            arm = np.linalg.norm(body.bone[J["r_elbow"]]) + np.linalg.norm(body.bone[J["r_wrist"]])
            want = np.minimum(dist - 0.30, arm * 0.97)  # the index tip stays well short of the board
            Wt = S + d * want
            E = P[idx, J["r_elbow"]]
            pole = (E - S) - d * ((E - S) * d).sum(-1, keepdims=True) + np.array([0, -0.3, 0])
            Ht = R.frame_from(np.broadcast_to([-1.0, 0, 0], d.shape), np.broadcast_to([0, 1.0, 0], d.shape), d,
                              np.broadcast_to([0, 1.0, 0], d.shape))
            sol, reach = solve_arm(body, Q[idx], transl[idx], "r", Wt, pole, Ht)
            wv = w_pt[idx]
            for j in (J["r_shoulder"], J["r_elbow"], J["r_wrist"]):
                Q[idx, j] = R.slerp(Q[idx, j], sol[:, j], wv * 0.85)
            if "r_point" in hands:
                Q[idx, 40:55] = R.slerp(Q[idx, 40:55], np.broadcast_to(R.from_rotvec(hands["r_point"].reshape(15, 3)),
                                                                       (len(idx), 15, 4)), wv[:, None])
    # ---- feet: lock each foot while it is planted (no sliding), lowest planted foot on the floor
    Q, transl, foot_info = clean_feet(body, Q, transl, log=log)
    # ---- head: look corrections, listening nods, thinking, eyes
    G, P = body.fk(Q, transl)
    student = np.asarray(scene.student, float)
    look_pt = np.tile(student, (T, 1))
    look_w = np.full(T, 0.55)  # talking: a light pull towards the student (the clips' own head motion stays)
    for t0, t1, T3, wgt in sorted(look_events, key=lambda e: e[0]):
        if T3 is None:
            continue
        a, b = int(t0 * FPS), min(T, int(t1 * FPS))
        look_pt[a:b] = T3
        look_w[a:b] = wgt
    look_w = lowpass(look_w * (1 - think_w), 0.4)
    yaw_l, pitch_l = look_angles(G[:, J["spine3"]], P[:, J["head"]], look_pt)
    # the clips' own head direction (relative to the chest), so the correction only adds the difference
    fwd = R.qrot(R.qmul(R.qinv(G[:, J["spine3"]]), G[:, J["head"]]), np.array([0, 0, 1.0]))
    yaw_c = np.arctan2(fwd[:, 0], fwd[:, 2])
    pitch_c = np.arcsin(np.clip(fwd[:, 1], -1, 1))
    dy_ = np.clip(wrap(yaw_l - yaw_c), -60 * DEG, 60 * DEG) * look_w
    dp_ = np.clip(pitch_l - pitch_c, -20 * DEG, 15 * DEG) * look_w
    dy_, dp_ = lowpass(dy_, 0.25), lowpass(dp_, 0.25)
    Q[:, J["neck"]] = R.qmul(yaw_pitch_q(0.4 * dy_, 0.4 * dp_), Q[:, J["neck"]])
    Q[:, J["head"]] = R.qmul(yaw_pitch_q(0.6 * dy_, 0.6 * dp_), Q[:, J["head"]])
    gaze_off = np.zeros((T, 2))
    if listener is not None and listen_w.max() > 0:
        lq, gz = listener.synthesize(T, seed=seed, gain=1.3)
        Q[:, J["neck"]] = R.qmul(Q[:, J["neck"]], R.scale(lq[:, 1], listen_w))
        Q[:, J["head"]] = R.qmul(Q[:, J["head"]], R.scale(lq[:, 2], listen_w))
        gaze_off = gz * listen_w[:, None]
    G, P = body.fk(Q, transl)
    eye_c = (P[:, J["l_eye"]] + P[:, J["r_eye"]]) / 2
    think_pt = P[:, J["head"]] + np.array([0, 0.9, 0]) + R.qrot(G[:, 0], np.array([0.7, 0, 2.0]))
    lp = look_pt * (1 - think_w[:, None]) + think_pt * think_w[:, None]
    ey, ep = look_angles(G[:, J["head"]], eye_c, lp)
    ey = np.clip(lowpass(np.unwrap(ey), 0.1) + gaze_off[:, 0] * DEG, -30 * DEG, 30 * DEG)
    ep = np.clip(lowpass(ep, 0.1) + gaze_off[:, 1] * DEG, -20 * DEG, 20 * DEG)
    Q[:, J["l_eye"]] = Q[:, J["r_eye"]] = yaw_pitch_q(ey, ep)
    G, P = body.fk(Q, transl)
    state = np.full(T, "idle", dtype=object)
    state[lowpass(speak.astype(float), 0.3) > 0.5] = "talking"
    state[listen_w > 0.5] = "listening"
    state[think_w > 0.5] = "thinking"
    for t0, t1, _ in point_tracks:
        state[(t >= t0 - 0.2) & (t <= t1)] = "pointing"
    return {"q": Q, "transl": transl, "joints": P, "state": state, "look_target": lp, "feet": foot_info,
            "base_clips": sorted({c[0] for c in matcher.last}), "n_frames": T}


# --------------------------------------------------------------------------------------------- feet
def clean_feet(body, Q, transl, v_thr=0.15, log=print):
    """Detect planted feet (slow and low), lock each planted foot at its mean position with leg IK, keep the foot's
    world orientation, then put the lowest planted foot on the floor."""
    T = len(Q)
    G, P = body.fk(Q, transl)
    info = {}
    rest_ankle = body.J[J["l_ankle"], 1] - body.floor
    for side, leg, ank, ft in (("l", "ll", J["l_ankle"], J["l_foot"]), ("r", "rl", J["r_ankle"], J["r_foot"])):
        A = P[:, ank]
        sp = np.linalg.norm(np.gradient(A[:, [0, 2]], axis=0), axis=-1) * FPS
        low = P[:, ft, 1] < np.percentile(P[:, ft, 1], 20) + 0.05
        con = (lowpass(sp, 0.15) < v_thr) & low
        # contact intervals (ignore blips shorter than 4 frames)
        tgt = A.copy()
        w = np.zeros(T)
        i = 0
        n_int, slide_before = 0, []
        while i < T:
            if con[i]:
                j = i
                while j < T and con[j]:
                    j += 1
                if j - i >= 4:
                    m = A[i:j].mean(0)
                    slide_before.append(float(np.linalg.norm(A[i:j, [0, 2]] - m[[0, 2]], axis=-1).max()))
                    tgt[i:j] = m
                    w[i:j] = 1.0
                    n_int += 1
                i = j
            else:
                i += 1
        # soft edges (3 frames) so a lift-off does not pop
        w = np.clip(lowpass(w, 0.1) * 1.3, 0, 1) * (lowpass(w, 0.1) > 0.02)
        idx = np.nonzero(w > 1e-3)[0]
        if len(idx):
            for k in idx:  # inside a soft edge, aim between the free and the locked position
                if not con[k]:
                    near = idx[np.argmin(np.abs(idx - k))]
                    tgt[k] = A[k] * (1 - w[k]) + tgt[near] * w[k]
            G_foot_world = G[idx, ank]
            fwd = R.qrot(G[idx, 0], np.array([0, 0, 1.0]))
            sol, _ = solve_arm(body, Q[idx], transl[idx], leg, tgt[idx], fwd + np.array([0, 0.0, 0]))
            Gk, _ = body.fk(sol, transl[idx])
            knee = J["l_knee"] if side == "l" else J["r_knee"]
            sol[:, ank] = R.qmul(R.qinv(Gk[:, knee]), G_foot_world)
            for j in (J[f"{side}_hip"], knee, ank):
                Q[idx, j] = R.slerp(Q[idx, j], sol[:, j], w[idx])
        info[side] = {"contacts": n_int, "slide_before_mm": round(1000 * max(slide_before or [0]), 1)}
        G, P = body.fk(Q, transl)
    # ground: the lowest foot joint on the floor (smoothed)
    feet = [J["l_ankle"], J["r_ankle"], J["l_foot"], J["r_foot"]]
    rest_low = (body.J[feet, 1] - body.floor).min()
    low = P[:, feet, 1].min(1)
    transl[:, 1] -= lowpass(low - rest_low, 0.2)
    G, P = body.fk(Q, transl)
    for side, ank in (("l", J["l_ankle"]), ("r", J["r_ankle"])):
        A = P[:, ank]
        sp = np.linalg.norm(np.gradient(A[:, [0, 2]], axis=0), axis=-1) * FPS
        info[side]["planted_speed_p95_mm_s"] = round(float(np.percentile(sp[sp < 0.15], 95)) * 1000, 1) if (sp < 0.15).any() else None
    log(f"feet: {info}")
    return Q, transl, info
