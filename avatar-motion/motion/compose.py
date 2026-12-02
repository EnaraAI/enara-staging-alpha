"""compose(script) -> full-body SMPL-X parameters per frame at 30 fps for one lesson utterance (or several).

Layers, merged with the prototype's fixed priority:
  1. board actions (write with the pen tip on the ink via IK, point, present / hand-over) own the RIGHT arm;
  2. co-speech gestures (BEAT2 motion matching on prosody) drive the torso, the head and the free arm
     (both arms when the board does not need the right one);
  3. listening (Seamless head motion and nods), thinking, idle (breathing, weight shift) and stepping/turning;
  4. look rules: the student while talking, the board (pen tip) while writing, the target while pointing,
     the student's zone during a hand-over; neck/head share the turn, the eyes finish it.
The face (jaw, expression) is NOT made here: the head path supplies FLAME jaw/expression (see MOTION.md).

Script (dict, JSON-able):
  teacher   "f" | "m2" | dict of config.Teacher fields (betas from the body fit go here)
  audio     path to a wav, or {"samples": float array, "sr": int}; time 0 = sequence start
  words     [{"w": str, "t0": s, "t1": s}, ...] word timings on the same clock
  duration  seconds (default: the end of the audio / events + 0.5 s)
  start     {"at": "home" | [x, z], "yaw": rad | None}
  events    list of {"type": ..., "t": seconds | "word": index, ...}:
     write    {strokes: [[[u,v],...],...], id, duration (s, optional: else pen speed 0.5 m/s)}
     point    {at: [u,v], hold: s}
     look     {target: "student" | "board" | [u,v]}
     think    {dur: s}
     handover {zone: [u0,v0,u1,v1], dur: s}
     listen   {dur: s, student_voice: [[t0,t1],...] (optional)}
     goto     {at: "home" | "aside" | [x, z]}
     mood     passed through (face path)
Body actions (write, point, handover, goto) run one after another: one that is due while the body is busy
starts when it is free (like the prototype's Director waiting for the hand). events_out has the real times.
"""
import numpy as np

from . import rot as R
from .body import J, Body, find_model, smplx_params
from .config import FPS, TEACHERS, Board, Scene, Teacher, yaw_to_student
from .ik import look_angles, solve_arm, yaw_pitch_q

DEG = np.pi / 180


# ------------------------------------------------------------------------------------------------ assets
class Assets:
    def __init__(self, hmf, work_dir, tiny=False):
        from pathlib import Path
        self.model_path = find_model(hmf)
        w = Path(work_dir)
        sfx = "_tiny" if tiny else ""
        self.gesture_path = w / f"gesture_db{sfx}.npz"
        self.listen_path = w / f"listen_db{sfx}.npz"
        self.hands_path = w / f"hand_poses{sfx}.npz"
        self._g = self._l = self._h = None

    @property
    def gestures(self):
        if self._g is None and self.gesture_path.exists():
            from .gesture import GestureDB
            self._g = GestureDB(self.gesture_path)
        return self._g

    @property
    def listener(self):
        if self._l is None and self.listen_path.exists():
            from .listen import Listener
            self._l = Listener(self.listen_path)
        return self._l

    @property
    def hands(self):
        if self._h is None:
            self._h = dict(np.load(self.hands_path)) if self.hands_path.exists() else {}
        return self._h


def fit_height(body: Body, height):
    """betas with only beta[0] set so the neutral SMPL-X stands `height` metres tall."""
    best = (1e9, 0.0)
    for b0 in np.linspace(-4, 4, 161):
        body.set_betas([b0])
        best = min(best, (abs(body.height - height), b0))
    b = np.zeros(10)
    b[0] = best[1]
    body.set_betas(b)
    return b


# ------------------------------------------------------------------------------------------------ helpers
def smoothstep(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def minjerk(x):
    x = np.clip(x, 0, 1)
    return 10 * x ** 3 - 15 * x ** 4 + 6 * x ** 5


def ramp(T, t0, t1, up=0.35, down=0.4, fps=FPS):
    """Weight track: 0 -> 1 over `up` s from t0, 1 until t1, -> 0 over `down` s."""
    t = np.arange(T) / fps
    return np.minimum(smoothstep((t - t0) / max(up, 1e-3)), 1 - smoothstep((t - t1) / max(down, 1e-3)))


def lerp_angle(a, b, t):
    d = (b - a + np.pi) % (2 * np.pi) - np.pi
    return a + d * t


def damp(x, tau, fps=FPS):
    """Critically damped-like follow: two cascaded one-pole low-pass filters with time constant tau (s), causal
    (the result lags like a real head/body would). Stable for any tau."""
    x = np.asarray(x, dtype=np.float64)
    a = 1 - np.exp(-1.0 / (max(tau, 1e-4) * fps))
    y = x.copy()
    for _ in range(2):
        z = y.copy()
        for i in range(1, len(z)):
            z[i] = z[i - 1] + a * (y[i] - z[i - 1])
        y = z
    return y


def noise1d(T, seed, period_s, fps=FPS):
    """Smooth value noise in [-1, 1]."""
    rng = np.random.default_rng(seed)
    n = int(T / (period_s * fps)) + 3
    k = rng.uniform(-1, 1, n)
    x = np.arange(T) / (period_s * fps)
    i = np.floor(x).astype(int)
    f = smoothstep(x - i)
    return k[i] * (1 - f) + k[i + 1] * f


# ------------------------------------------------------------------------------------------------ planner
class Planner:
    """Turns the event list into per-frame tracks: root position/yaw, arm modes and targets, look targets,
    hand-pose weights, state weights. Body actions are sequential."""

    def __init__(self, T, scene: Scene, teacher: Teacher, start_xz, start_yaw):
        self.T, self.sc, self.tc = T, scene, teacher
        self.board = scene.board
        self.root = np.tile(np.asarray(start_xz, float), (T, 1))
        self.yaw = np.full(T, float(start_yaw))
        self.moving = np.zeros(T)          # 1 while stepping/walking/turning (drives the legs)
        self.t_free = 0.0
        self.r_w = np.zeros(T)             # right-arm board-action weight
        self.r_mode = np.zeros(T, int)     # 0 none, 1 write, 2 point, 3 present
        self.r_target = np.zeros((T, 3))
        self.pen_down = np.zeros(T, bool)
        self.pen_w = np.zeros(T)           # pen grip weight (right hand)
        self.point_w = np.zeros(T)
        self.open_w = np.zeros(T)
        self.think_w = np.zeros(T)
        self.listen_w = np.zeros(T)
        self.look_kind = np.zeros(T, int)  # 0 student, 1 point/zone/board target (look_pt)
        self.look_pt = np.zeros((T, 3))
        self.look_override = np.zeros(T, bool)
        self.default_look = [(0.0, "student", None)]
        self.ink = []
        self.events_out = []
        self.zone = None

    # -- time helpers
    def f(self, t):
        return int(np.clip(round(t * FPS), 0, self.T))

    def pos_at(self, t):
        return self.root[min(self.f(t), self.T - 1)].copy(), float(self.yaw[min(self.f(t), self.T - 1)])

    def stand_for(self, uv):
        w = self.board.to_world(uv)
        so = self.tc.stand_offset
        return np.array([w[0] + so[0], self.board.center[2] + so[1]])

    # -- locomotion
    def move(self, t0, p1, yaw1, min_d=0.0):
        p0, y0 = self.pos_at(t0)
        p1 = np.asarray(p1, float)
        d = float(np.linalg.norm(p1 - p0))
        dyaw = abs((yaw1 - y0 + np.pi) % (2 * np.pi) - np.pi)
        if d < 0.04 and dyaw < 0.12:
            self._hold_from(t0, p1, yaw1)
            return t0
        if d < 0.45:  # side-step / small turn: no change of heading
            D = max(0.45 + d / 0.55, 0.3 + dyaw / 2.2, min_d)
            a, b = self.f(t0), self.f(t0 + D)
            s = minjerk(np.linspace(0, 1, b - a, endpoint=False) + 1.0 / max(1, b - a))
            self.root[a:b] = p0 + (p1 - p0) * s[:, None]
            self.yaw[a:b] = lerp_angle(y0, yaw1, smoothstep(np.linspace(0, 1, b - a)))
        else:
            D = max(0.7 + d / 0.85, min_d)
            a, b = self.f(t0), self.f(t0 + D)
            tau = np.linspace(0, 1, b - a)
            s = minjerk(tau)
            self.root[a:b] = p0 + (p1 - p0) * s[:, None]
            h = float(np.arctan2(p1[0] - p0[0], p1[1] - p0[1]))
            yy = np.where(tau < 0.25, lerp_angle(y0, h, smoothstep(tau / 0.25)),
                          np.where(tau < 0.7, h, lerp_angle(h, yaw1, smoothstep((tau - 0.7) / 0.3))))
            self.yaw[a:b] = yy
        self.moving[a:b] = np.maximum(self.moving[a:b], np.sin(np.linspace(0, np.pi, b - a)) ** 0.3)
        self._hold_from(t0 + D, p1, yaw1)
        return t0 + D

    def _hold_from(self, t, p, yaw):
        a = self.f(t)
        self.root[a:] = p
        self.yaw[a:] = yaw

    def face_student(self, t):
        p, _ = self.pos_at(t)
        return self.move(t, p, yaw_to_student(p, self.sc))

    def set_look(self, t0, t1, pts):
        a, b = self.f(t0), self.f(t1)
        if b <= a:
            return
        self.look_override[a:b] = True
        self.look_kind[a:b] = 1
        self.look_pt[a:b] = pts if np.ndim(pts) == 1 else pts[:b - a]

    # -- actions
    def write(self, ev, t):
        B = self.board
        strokes = [np.asarray(s, float) for s in ev["strokes"] if len(s) >= 1]
        first = strokes[0][0]
        prev = getattr(self, "last_write", None)
        chained = prev is not None and t - prev[0] < 0.8
        if chained:
            # the next element right after the previous one: keep the marker up and glide along the board
            t_prev_end, prev_tip = prev
            p0, y0 = self.pos_at(t)
            p1 = self.stand_for(first)
            D = 0.35 + float(np.linalg.norm(p1 - p0)) / 0.9
            a0, a1 = self.f(t_prev_end), self.f(t + D)
            s_ = minjerk(np.linspace(0, 1, max(1, a1 - self.f(t))))
            self.root[self.f(t):a1] = p0 + (p1 - p0) * s_[:, None]
            self.yaw[self.f(t):a1] = lerp_angle(y0, self.tc.write_yaw, s_)
            self.moving[self.f(t):a1] = np.maximum(self.moving[self.f(t):a1], 0.7)
            self._hold_from(t + D, p1, self.tc.write_yaw)
            pre_ = B.to_world(first) + B.normal * 0.03
            k = smoothstep(np.linspace(0, 1, max(1, a1 - a0)))[:, None]
            self.r_target[a0:a1] = prev_tip + (pre_ - prev_tip) * k
            self.r_mode[a0:a1] = 1
            self.r_w[a0:a1] = 1.0
            self.pen_w[a0:a1] = 1.0
            self.set_look(t_prev_end, t + D, self.r_target[a0:a1])
            t = t + D - 0.2
            t_raise = 0.2
        else:
            t = self.move(t, self.stand_for(first), self.tc.write_yaw)
            t_raise = 0.45
        # pen path (board uv + lift), speed fitted to the requested duration
        to_m = np.array([B.width, B.height])
        L = [float(np.linalg.norm(np.diff(s, axis=0) * to_m, axis=1).sum()) for s in strokes]
        hops = [float(np.linalg.norm((strokes[i + 1][0] - strokes[i][-1]) * to_m)) for i in range(len(strokes) - 1)]
        hop_t = [0.05 + h / 2.0 for h in hops]
        if ev.get("duration") and sum(hop_t) > 0.4 * ev["duration"]:  # many small strokes: quicker pen lifts
            k_ = 0.4 * ev["duration"] / sum(hop_t)
            hop_t = [max(0.033, h * k_) for h in hop_t]
        if ev.get("duration"):
            v = sum(L) / max(0.3, ev["duration"] - sum(hop_t))
            v = float(np.clip(v, 0.2, 1.4))
        else:
            v = 0.5
        uv, down = [], []
        for i, s in enumerate(strokes):
            seg = np.linalg.norm(np.diff(s, axis=0) * to_m, axis=1)
            cs = np.concatenate([[0], np.cumsum(seg)])
            n = max(2, int(np.ceil(cs[-1] / v * FPS)) + 1)
            tt = np.linspace(0, cs[-1], n)
            uv.append(np.stack([np.interp(tt, cs, s[:, 0]), np.interp(tt, cs, s[:, 1])], -1))
            down.append(np.ones(n, bool))
            if i < len(hops):
                n = max(1, int(round(hop_t[i] * FPS)))
                k = np.linspace(0, 1, n + 2)[1:-1]
                uv.append(strokes[i][-1] + (strokes[i + 1][0] - strokes[i][-1]) * smoothstep(k)[:, None])
                down.append(np.zeros(n, bool))
        uv = np.concatenate(uv)
        down = np.concatenate(down)
        lift = np.zeros(len(uv))
        # lift profile during hops (smooth)
        upm = (~down).astype(float)
        lift = np.convolve(upm, np.hanning(5) / np.hanning(5).sum(), mode="same") * self.tc.pen_lift
        tip = B.to_world(uv) + B.normal * (lift[:, None] + 0.002)
        a = self.f(t + t_raise)
        b = min(self.T, a + len(uv))
        n = b - a
        # approach: hand goes to the first point, 3 cm off the board
        a0 = self.f(t)
        pre = B.to_world(first) + B.normal * 0.03
        self.r_target[a0:a] = pre
        self.r_target[a:b] = tip[:n]
        self.pen_down[a:b] = down[:n]
        t_end = (a + n) / FPS
        self.r_target[b:] = tip[n - 1] + B.normal * 0.04
        self.r_mode[a0:b + int(0.5 * FPS)] = 1
        self.r_w = np.maximum(self.r_w, ramp(self.T, t - 0.1, t_end + 0.15, up=t_raise, down=0.4))
        self.pen_w = np.maximum(self.pen_w, ramp(self.T, t - 0.1, t_end + 0.2, up=0.3, down=0.35))
        self.set_look(t, t_end + 0.1, tip[np.clip(np.arange(self.f(t), self.f(t_end + 0.1)) - a, 0, n - 1)])
        # glide along the board with the ink (keep the pen within reach)
        so = self.tc.stand_offset
        x = self.root[a - 1, 0]
        z = self.root[a - 1, 1]
        xs = []
        vx = 0.0
        for i in range(n):
            want = tip[i, 0] + so[0]
            if abs(want - x) > 0.12 or vx != 0.0:
                step = np.clip(want - x, -0.6 / FPS, 0.6 / FPS)
                x += step
                vx = step if abs(want - x) > 0.02 else 0.0
            xs.append(x)
        xs = damp(np.array(xs), 0.12)
        self.root[a:b, 0] = xs
        self.root[b:, 0] = xs[-1]
        self.root[a:b, 1] = z
        sp = np.abs(np.gradient(xs)) * FPS
        self.moving[a:b] = np.maximum(self.moving[a:b], np.clip(sp / 0.25, 0, 1))
        # ink record: every stroke with the time each point is drawn
        ink_strokes, cur, cur_t = [], [], []
        for i in range(n):
            if down[i]:
                cur.append(uv[i].round(4).tolist())
                cur_t.append(round((a + i) / FPS, 3))
            elif cur:
                ink_strokes.append({"uv": cur, "t": cur_t})
                cur, cur_t = [], []
        if cur:
            ink_strokes.append({"uv": cur, "t": cur_t})
        self.ink.append({"id": ev.get("id", f"w{len(self.ink) + 1}"), "strokes": ink_strokes})
        self.last_write = (t_end, tip[n - 1] + B.normal * 0.03)
        self.t_free = t_end + 0.45
        return t, t_end + 0.45

    def point(self, ev, t):
        B = self.board
        T3 = B.to_world(ev["at"])
        p, _ = self.pos_at(t)
        if p[1] < 0.62:  # at the board after writing: step back so the arm points, not touches
            p = np.array([p[0] + 0.15, 0.80])
        yaw = lerp_angle(yaw_to_student(p, self.sc), float(np.arctan2(T3[0] - p[0], T3[2] - p[1])), 0.45)
        t1 = self.move(t, p, yaw)
        t1 = max(t1 - 0.25, t)  # the arm starts rising during the last part of the step
        hold = float(ev.get("hold", 1.6))
        a, b = self.f(t1), self.f(t1 + 0.35 + hold)
        self.r_mode[a:b + int(0.45 * FPS)] = np.where(self.r_mode[a:b + int(0.45 * FPS)] == 0, 2,
                                                      self.r_mode[a:b + int(0.45 * FPS)])
        self.r_target[a:b + int(0.45 * FPS)] = T3
        self.r_w = np.maximum(self.r_w, ramp(self.T, t1, t1 + 0.35 + hold, up=0.35, down=0.45))
        self.point_w = np.maximum(self.point_w, ramp(self.T, t1, t1 + 0.35 + hold, up=0.3, down=0.4))
        self.set_look(t, t1 + 0.35 + hold * 0.8, T3)
        t_end = t1 + 0.35 + hold + 0.45
        self.t_free = t_end
        return t1, t_end

    def handover(self, ev, t):
        z = ev.get("zone", [0.72, 0.42, 0.97, 0.92])
        self.zone = z
        Z = self.board.to_world([(z[0] + z[2]) / 2, (z[1] + z[3]) / 2])
        p, _ = self.pos_at(t)
        yaw = lerp_angle(yaw_to_student(p, self.sc), float(np.arctan2(Z[0] - p[0], Z[2] - p[1])), 0.35)
        t1 = self.move(t, p, yaw)
        dur = float(ev.get("dur", 1.6))
        a, b = self.f(t1), self.f(t1 + dur + 0.5)
        self.r_mode[a:b] = np.where(self.r_mode[a:b] == 0, 3, self.r_mode[a:b])
        self.r_target[a:b] = Z
        self.r_w = np.maximum(self.r_w, 0.8 * ramp(self.T, t1, t1 + dur, up=0.45, down=0.5))
        self.open_w = np.maximum(self.open_w, ramp(self.T, t1, t1 + dur, up=0.35, down=0.45))
        self.set_look(t1, t1 + dur, Z)
        t_end = t1 + dur + 0.5
        self.t_free = t_end
        return t1, t_end

    def goto(self, ev, t):
        at = ev.get("at", "home")
        if at == "home":
            p = np.asarray(self.tc.home, float)
        elif at == "aside":
            p0, _ = self.pos_at(t)
            p = np.array([p0[0] + 0.3, max(p0[1], 0.85)])
        else:
            p = np.asarray(at, float)
        t_end = self.move(t, p, yaw_to_student(p, self.sc))
        self.t_free = t_end
        return t, t_end

    def think(self, ev, t):
        dur = float(ev.get("dur", 1.8))
        self.think_w = np.maximum(self.think_w, ramp(self.T, t, t + dur, up=0.5, down=0.5))
        return t, t + dur

    def listen(self, ev, t):
        dur = float(ev.get("dur", self.T / FPS - t))
        self.listen_w = np.maximum(self.listen_w, ramp(self.T, t, t + dur, up=0.5, down=0.5))
        return t, t + dur


def plan(script, T, scene, teacher, words):
    start = script.get("start", {})
    at = start.get("at", "home")
    p0 = np.asarray(teacher.home if at == "home" else at, float)
    y0 = start.get("yaw")
    pl = Planner(T, scene, teacher, p0, yaw_to_student(p0, scene) if y0 is None else y0)
    evs = []
    for i, e in enumerate(script.get("events", [])):
        t = e.get("t")
        if t is None and "word" in e:
            k = int(e["word"])
            t = words[k]["t0"] if k < len(words) else (words[-1]["t1"] if words else 0.0)
        evs.append((float(t or 0.0), i, e))
    evs.sort(key=lambda x: (x[0], x[1]))
    body_actions = {"write", "point", "handover", "goto"}
    for t, i, e in evs:
        typ = e["type"]
        if typ in body_actions:
            t0 = max(t, pl.t_free)
            ts, te = getattr(pl, typ)(e, t0)
            # after point / hand-over: face the student again (prototype: back to the side stand point)
            if typ in ("point", "handover") and e.get("then", "home") == "home":
                te2 = pl.move(te - 0.3, np.asarray(teacher.home, float),
                              yaw_to_student(np.asarray(teacher.home, float), scene))
                pl.t_free = te = te2
            elif typ in ("point", "handover"):
                te = pl.face_student(te - 0.3)
                pl.t_free = te
        elif typ == "think":
            ts, te = pl.think(e, t)
        elif typ == "listen":
            ts, te = pl.listen(e, t)
        elif typ == "look":
            tg = e.get("target", "student")
            pl.default_look.append((t, tg, None))
            ts = te = t
        else:
            ts = te = t
        out = {k: v for k, v in e.items() if k != "strokes"}
        out.update({"type": typ, "t_req": round(t, 3), "t_start": round(ts, 3), "t_end": round(te, 3)})
        pl.events_out.append(out)
    return pl


# ------------------------------------------------------------------------------------------------ compose
RIGHT_ARM = [J["r_collar"], J["r_shoulder"], J["r_elbow"], J["r_wrist"]]
LEFT_ARM = [J["l_collar"], J["l_shoulder"], J["l_elbow"], J["l_wrist"]]
TORSO = [J["spine1"], J["spine2"], J["spine3"]]


def rest_pose(T):
    q = np.tile(R.IDENT, (T, 55, 1))
    q[:, J["l_shoulder"]] = R.qmul(R.rz(-1.22), R.ry(0.12))
    q[:, J["r_shoulder"]] = R.qmul(R.rz(1.22), R.ry(-0.12))
    q[:, J["l_elbow"]] = R.ry(-0.22)
    q[:, J["r_elbow"]] = R.ry(0.22)
    q[:, J["l_wrist"]] = R.rz(-0.08)
    q[:, J["r_wrist"]] = R.rz(0.08)
    return q


def pen_geometry(body, hand_pose_r):
    """Pen tip and axis in the right wrist's local frame, from the pen-grip finger pose (rest arm)."""
    q = np.tile(R.IDENT, (1, 55, 1))
    q[0, 40:55] = R.from_rotvec(hand_pose_r.reshape(15, 3))
    G, P = body.fk(q)
    w = P[0, J["r_wrist"]]
    tt = body.tip(G, P, "r_thumb")[0]
    ti = body.tip(G, P, "r_index")[0]
    tm = body.tip(G, P, "r_middle")[0]
    grip = (tt + ti + 0.5 * tm) / 2.5
    web = (P[0, J["r_index1"]] + P[0, J["r_thumb1"]]) / 2
    a = grip - web
    a /= np.linalg.norm(a)
    tip = grip + a * 0.025
    return tip - w, a


def compose(script, assets: Assets, scene: Scene = None, log=print):
    scene = scene or Scene()
    B = scene.board
    tc = script.get("teacher", "m2")
    if isinstance(tc, str):
        tc = TEACHERS[tc]
    elif isinstance(tc, dict):
        tc = Teacher(**tc)
    body = Body(assets.model_path)
    betas = np.asarray(tc.betas, float) if tc.betas is not None else fit_height(body, tc.height)
    body.set_betas(betas)
    # ---- audio, words, duration
    y, sr = None, 16000
    au = script.get("audio")
    if isinstance(au, dict):
        y, sr = np.asarray(au["samples"], np.float32), int(au["sr"])
    elif au:
        import soundfile as sf
        y, sr = sf.read(str(au), dtype="float32", always_2d=False)
        if y.ndim > 1:
            y = y.mean(1)
    words = script.get("words", [])
    dur = script.get("duration")
    if dur is None:
        ends = [len(y) / sr if y is not None else 0.0] + [w["t1"] for w in words]
        dur = max(ends) + 0.5
    T = int(np.ceil(dur * FPS))
    pl = plan(script, T, scene, tc, words)
    t = np.arange(T) / FPS
    hp = assets.hands
    relaxed_r = hp.get("r_relaxed", np.zeros(45))
    relaxed_l = hp.get("l_relaxed", np.zeros(45))
    # ---- speech + gestures
    from .audio import prosody, speech_mask_from_words
    if y is not None:
        F, voiced = prosody(y, sr, T)
    else:
        F, voiced = np.zeros((T, 6), np.float32), np.zeros(T, bool)
    speak = speech_mask_from_words([(w["t0"], w["t1"]) for w in words], T) if words else voiced
    w_talk = damp(speak.astype(float), 0.18).clip(0, 1)
    busy_r = pl.r_w.clip(0, 1)
    quiet = np.maximum(pl.think_w, pl.listen_w)
    wg_torso = w_talk * (1 - 0.45 * (pl.r_mode > 0)) * (1 - quiet)
    wg_left = w_talk * (1 - quiet)
    wg_right = w_talk * (1 - quiet)
    G_db = assets.gestures
    if G_db is not None and speak.any():
        gq = G_db.retrieve(F, prefer_left=busy_r, seed=tc.seed)
        log(f"gestures: {len(G_db.last_choice)} windows from {len({c[0] for c in G_db.last_choice})} BEAT2 clips")
    else:
        gq = rest_pose(T)  # no gesture database: the arms stay at rest
    # ---- base pose
    q = rest_pose(T)
    rest = q.copy()
    for j, wk in ((J["spine1"], 0.6), (J["spine2"], 0.8), (J["spine3"], 0.8)):
        q[:, j] = R.qmul(q[:, j], R.scale(gq[:, j], wk * wg_torso))
    for side, joints, wg in (("l", LEFT_ARM, wg_left), ("r", RIGHT_ARM, wg_right)):
        for j in joints:
            q[:, j] = R.slerp(rest[:, j], gq[:, j], wg)
    q[:, 25:40] = R.from_rotvec(relaxed_l.reshape(15, 3))
    q[:, 40:55] = R.from_rotvec(relaxed_r.reshape(15, 3))
    q[:, 25:40] = R.slerp(q[:, 25:40], gq[:, 25:40], wg_left[:, None] * 0.9)
    q[:, 40:55] = R.slerp(q[:, 40:55], gq[:, 40:55], wg_right[:, None] * 0.9)
    # ---- idle: breathing, weight shift
    br = np.sin(2 * np.pi * t / 4.2)
    q[:, J["spine2"]] = R.qmul(q[:, J["spine2"]], R.rx(-0.012 * br))
    q[:, J["spine3"]] = R.qmul(q[:, J["spine3"]], R.rx(-0.010 * br))
    for j, s in ((J["l_collar"], 1), (J["r_collar"], -1)):
        q[:, j] = R.qmul(q[:, j], R.rz(s * 0.012 * br))
    shift = noise1d(T, tc.seed + 7, 4.5) * (1 - pl.moving) * (1 - 0.6 * (pl.r_mode > 0))
    shift = damp(shift, 0.6)
    lat = 0.018 * shift  # pelvis sideways (m), feet stay
    roll = 1.6 * DEG * shift
    # ---- legs: steps while moving/turning
    spd = np.linalg.norm(np.gradient(pl.root, axis=0), axis=1) * FPS
    yawrate = np.abs(np.gradient(np.unwrap(pl.yaw))) * FPS
    act = np.clip(np.maximum(spd / 0.6, yawrate / 2.0), 0, 1) * np.clip(pl.moving * 3, 0, 1)
    act = damp(act, 0.08).clip(0, 1)
    phase = np.cumsum(np.maximum(spd / 0.75, yawrate * 0.5 / np.pi * 2.2) * act) * 2 * np.pi / FPS
    amp_h = 0.42 * act * np.clip(spd / 0.7, 0.35, 1)
    for side, sgn in (("l", 1.0), ("r", -1.0)):
        ph = phase + (0 if side == "l" else np.pi)
        hip = -amp_h * np.sin(ph)
        knee = 0.75 * act * np.clip(np.cos(ph - 0.4), 0, None) ** 1.5 + 0.03
        ank = 0.25 * act * np.sin(ph - 0.8)
        hroll = -lat / 0.85 * (1.0)
        q[:, J[f"{side}_hip"]] = R.qmul(R.rz(hroll - sgn * roll * 0.0), R.rx(hip))
        q[:, J[f"{side}_knee"]] = R.rx(knee + 0.02 * np.clip(sgn * shift, 0, None))
        q[:, J[f"{side}_ankle"]] = R.rx(ank)
    q[:, J["spine1"]] = R.qmul(R.rz(-roll * 0.6), q[:, J["spine1"]])
    # ---- root
    q[:, 0] = R.qmul(R.ry(pl.yaw), R.rz(roll))
    fw = np.stack([np.sin(pl.yaw), np.zeros(T), np.cos(pl.yaw)], -1)
    rt = np.stack([-np.cos(pl.yaw), np.zeros(T), np.sin(pl.yaw)], -1)  # the body's right (= -x at yaw 0)
    bob = -0.012 * act * (1 - np.cos(2 * phase)) / 2
    transl = np.stack([pl.root[:, 0], np.zeros(T), pl.root[:, 1]], -1) - np.array([body.J[0, 0], 0, body.J[0, 2]])
    transl[:, 1] = -body.floor + bob
    transl += rt * lat[:, None] * -1.0
    # ---- ground contact (legs only, so it can go before the arm IK): lowest foot joint on the floor
    G0, P0 = body.fk(q, transl)
    feet = [J["l_ankle"], J["r_ankle"], J["l_foot"], J["r_foot"]]
    rest_low = (body.J[feet, 1] - body.floor).min()
    low = P0[:, feet, 1].min(1)
    transl[:, 1] -= damp(low - rest_low, 0.03)
    # ---- right-arm board actions (IK)
    pen_tip_local, pen_axis_local = pen_geometry(body, hp.get("r_pen", relaxed_r))
    qa = q.copy()
    for j in RIGHT_ARM:
        qa[:, j] = R.slerp(q[:, j], rest[:, j], busy_r)
    idx = np.nonzero(busy_r > 1e-3)[0]
    qik = qa.copy()
    if len(idx):
        # right-hand finger poses for the action (before IK: the pen tip depends on them)
        fp = q[:, 40:55].copy()
        for key, wv in (("r_pen", pl.pen_w), ("r_point", pl.point_w), ("r_open", pl.open_w)):
            if key in hp:
                fp = R.slerp(fp, np.broadcast_to(R.from_rotvec(hp[key].reshape(15, 3)), fp.shape), wv[:, None])
        q[:, 40:55] = fp
        qa[:, 40:55] = fp
        sub = qa[idx]
        trs = transl[idx]
        Gs, Ps = body.fk(sub, trs)
        S = Ps[:, J["r_shoulder"]]
        tgt = pl.r_target[idx]
        mode = pl.r_mode[idx]
        up = np.array([0, 1.0, 0])
        n = B.normal
        fw_i, rt_i = fw[idx], rt[idx]
        pw = tc.elbow_pole
        pole = -up * pw[0] + rt_i * pw[1] - fw_i * pw[2]
        # write: pen axis into the board, tilted away from the shoulder side
        across = (S - tgt) * np.array([1, 0.5, 0])
        across /= np.linalg.norm(across, axis=-1, keepdims=True).clip(1e-6)
        a_w = -n * 0.85 - across * 0.5
        a_w /= np.linalg.norm(a_w, axis=-1, keepdims=True)
        b_w = n * 0.8 + across * 0.5 + up * 0.2
        H_write = R.frame_from(np.broadcast_to(pen_axis_local, a_w.shape), np.broadcast_to([0, 1.0, 0], a_w.shape), a_w, b_w)
        W_write = tgt - R.qrot(H_write, np.broadcast_to(pen_tip_local, a_w.shape))
        # point: index along shoulder->target, palm down, stop 12 cm short
        d_pt = tgt - S
        dist = np.linalg.norm(d_pt, axis=-1, keepdims=True)
        dpt = d_pt / dist.clip(1e-6)
        arm_len = np.linalg.norm(body.bone[J["r_elbow"]]) + np.linalg.norm(body.bone[J["r_wrist"]])
        hand_len = 0.17
        want = np.clip(dist - hand_len - 0.12, 0.15, arm_len * 0.97)
        W_point = S + dpt * want
        H_point = R.frame_from(np.broadcast_to([-1.0, 0, 0], dpt.shape), np.broadcast_to([0, 1.0, 0], dpt.shape), dpt,
                               up + 0 * dpt)
        # present (hand-over): open palm towards the zone, arm 85% extended, palm up-and-out
        dpr = dpt * np.array([1, 0.6, 1])
        dpr /= np.linalg.norm(dpr, axis=-1, keepdims=True)
        W_pres = S + dpr * arm_len * 0.82 + np.array([0, -0.05, 0])
        H_pres = R.frame_from(np.broadcast_to([-1.0, 0, 0], dpt.shape), np.broadcast_to([0, -1.0, 0], dpt.shape), dpr,
                              up * 0.7 + fw_i * 0.7)
        Wt = np.where((mode == 1)[:, None], W_write, np.where((mode == 2)[:, None], W_point, W_pres))
        Ht = np.where((mode == 1)[:, None], H_write, np.where((mode == 2)[:, None], H_point, H_pres))
        sol = sub
        for it in range(8):
            sol, reach = solve_arm(body, sub, trs, "r", Wt, pole, Ht, max_wrist=np.radians(95))
            if not (mode == 1).any():
                break
            Gk, Pk = body.fk(sol, trs)
            tip_now = Pk[:, J["r_wrist"]] + R.qrot(Gk[:, J["r_wrist"]], np.broadcast_to(pen_tip_local, a_w.shape))
            err = np.where((mode == 1)[:, None], tgt - tip_now, 0.0)
            if np.abs(err).max() < 1e-3:
                break
            Wt = Wt + err
        qik[idx] = sol
        if (mode == 1).any():
            m1 = mode == 1
            pd = pl.pen_down[idx]
            log(f"write IK (pen down): reach max {reach[pd].max() if pd.any() else 0:.2f}, "
                f"pen-tip error max {np.linalg.norm(err, axis=-1)[pd].max()*1000 if pd.any() else 0:.1f} mm")
        for j in RIGHT_ARM:
            q[:, j] = R.slerp(q[:, j], qik[:, j], busy_r)
    # ---- left hand to the chin while thinking
    if pl.think_w.max() > 0:
        idx = np.nonzero(pl.think_w > 1e-3)[0]
        sub = q[idx].copy()
        for j in LEFT_ARM:
            sub[:, j] = rest[idx, j]
        fist = hp.get("l_fist", relaxed_l)
        sub[:, 25:40] = R.from_rotvec(np.broadcast_to(fist.reshape(15, 3), (len(idx), 15, 3)))
        Gs, Ps = body.fk(sub, transl[idx])
        Hq = Gs[:, J["head"]]
        chin = Ps[:, J["head"]] + R.qrot(Hq, np.broadcast_to([0.0, -0.13, 0.11], (len(idx), 3)))
        up = np.array([0, 1.0, 0])
        Wt = chin + np.array([0, -0.04, 0]) + fw[idx] * 0.03
        pole = -up * 1.0 - rt[idx] * 0.6 - fw[idx] * 0.1
        Ht = R.frame_from(np.broadcast_to([1.0, 0, 0], Wt.shape), np.broadcast_to([0, 1.0, 0], Wt.shape),
                          up * 0.9 - rt[idx] * 0.4, fw[idx])
        sol, _ = solve_arm(body, sub, transl[idx], "l", Wt, pole, Ht)
        tw = pl.think_w[idx][:, None]
        for j in LEFT_ARM:
            q[idx, j] = R.slerp(q[idx, j], sol[:, j], tw)
        q[idx, 25:40] = R.slerp(q[idx, 25:40], sol[:, 25:40], tw[:, None])
    # ---- look (neck + head) + listening head motion + thinking tilt + eyes
    G1, P1 = body.fk(q, transl)
    student = np.asarray(scene.student, float)
    look_pt = np.tile(student, (T, 1))
    # default look targets over time (look events), then per-action overrides
    for (t0, tg, _) in pl.default_look:
        a = int(t0 * FPS)
        if tg == "student":
            look_pt[a:] = student
        elif tg == "board":
            look_pt[a:] = B.to_world([0.5, 0.4])
        else:
            look_pt[a:] = B.to_world(tg)
    ov = pl.look_override
    look_pt[ov] = pl.look_pt[ov]
    # during listening after a hand-over: the student's zone first, then the student with glances to the zone
    if pl.zone is not None:
        z = pl.zone
        Z = B.to_world([(z[0] + z[2]) / 2, (z[1] + z[3]) / 2])
        lw = pl.listen_w > 0.5
        if lw.any():
            a = int(np.argmax(lw))
            k = np.arange(T) - a
            zone_on = lw & ((k < 45) | ((k % 120) > 75))
            look_pt[zone_on & ~ov] = Z
    # thinking: up and to the side
    head_pos = P1[:, J["head"]]
    think_pt = head_pos + fw * 2.0 + np.array([0, 0.9, 0]) + rt * -0.7
    th = pl.think_w[:, None]
    look_pt = look_pt * (1 - th) + think_pt * th
    yaw_l, pitch_l = look_angles(G1[:, J["spine3"]], head_pos, look_pt)
    yaw_l = np.clip(yaw_l, -70 * DEG, 70 * DEG)
    pitch_l = np.clip(pitch_l, -25 * DEG, 15 * DEG)  # looking up: the head stops at 15 deg, the eyes do the rest
    yaw_h = damp(np.unwrap(yaw_l), 0.13)
    pitch_h = damp(pitch_l, 0.13)
    lq_neck = yaw_pitch_q(0.4 * yaw_h, 0.4 * pitch_h)
    lq_head = yaw_pitch_q(0.6 * yaw_h, 0.6 * pitch_h)
    gk = 0.75 * wg_torso
    q[:, J["neck"]] = R.qmul(lq_neck, R.scale(gq[:, J["neck"]], gk))
    q[:, J["head"]] = R.qmul(lq_head, R.scale(gq[:, J["head"]], gk))
    gaze_off = np.zeros((T, 2))
    if pl.listen_w.max() > 0 and assets.listener is not None:
        L = assets.listener
        sv = None
        for e in script.get("events", []):
            if e["type"] == "listen" and e.get("student_voice"):
                sv = np.zeros(T, bool)
                for a_, b_ in e["student_voice"]:
                    sv[int(a_ * FPS):int(b_ * FPS)] = True
        lq, gz = L.synthesize(T, seed=tc.seed, gain=float(script.get("listen_gain", 1.6)), student_voice=sv)
        lw = pl.listen_w
        q[:, J["spine3"]] = R.qmul(q[:, J["spine3"]], R.scale(lq[:, 0], lw * 0.6))
        q[:, J["neck"]] = R.qmul(q[:, J["neck"]], R.scale(lq[:, 1], lw))
        q[:, J["head"]] = R.qmul(q[:, J["head"]], R.scale(lq[:, 2], lw))
        gaze_off = gz * lw[:, None]
    if pl.think_w.max() > 0:
        q[:, J["head"]] = R.qmul(q[:, J["head"]], R.scale(R.qmul(R.rz(-0.10), R.rx(-0.05)), pl.think_w))
    # eyes: finish the turn the head did not do (clamped), plus small listening gaze motion
    G2, P2 = body.fk(q, transl)
    eye_c = (P2[:, J["l_eye"]] + P2[:, J["r_eye"]]) / 2
    ey, ep = look_angles(G2[:, J["head"]], eye_c, look_pt)
    ey = np.clip(damp(np.unwrap(ey), 0.05) + gaze_off[:, 0] * DEG, -30 * DEG, 30 * DEG)
    ep = np.clip(damp(ep, 0.05) + gaze_off[:, 1] * DEG, -20 * DEG, 20 * DEG)
    eq = yaw_pitch_q(ey, ep)
    q[:, J["l_eye"]] = eq
    q[:, J["r_eye"]] = eq
    G3, P3 = body.fk(q, transl)
    # ---- outputs
    pen_tip = P3[:, J["r_wrist"]] + R.qrot(G3[:, J["r_wrist"]], np.broadcast_to(pen_tip_local, (T, 3)))
    pen_axis = R.qrot(G3[:, J["r_wrist"]], np.broadcast_to(pen_axis_local, (T, 3)))
    ink_err = np.linalg.norm(pen_tip - pl.r_target, axis=-1)[pl.pen_down]
    if len(ink_err):
        log(f"pen tip on the ink: mean {ink_err.mean()*1000:.1f} mm, max {ink_err.max()*1000:.1f} mm "
            f"({len(ink_err)} frames)")
    params = smplx_params(q, transl, betas)
    state = np.full(T, "idle", dtype=object)
    state[w_talk > 0.5] = "talking"
    state[pl.listen_w > 0.5] = "listening"
    state[pl.think_w > 0.5] = "thinking"
    state[pl.r_mode == 2] = "pointing"
    state[(pl.r_mode == 1) & (pl.r_w > 0.5)] = "writing"
    state[(pl.r_mode == 3) & (pl.r_w > 0.4)] = "handover"
    state[pl.moving > 0.5] = "stepping"
    return {
        **params,
        "fps": FPS, "n_frames": T,
        "pen_tip": pen_tip.astype(np.float32), "pen_axis": pen_axis.astype(np.float32),
        "pen_visible": (pl.pen_w > 0.5), "pen_down": pl.pen_down,
        "look_target": look_pt.astype(np.float32), "state": state.astype(str),
        "joints": P3.astype(np.float32),
        "ink": pl.ink, "events_out": pl.events_out,
        "meta": {"convention": "SMPL-X neutral, use_pca=False, flat_hand_mean=True, 10 betas; y up, metres; "
                               "transl as in the smplx layer (world pelvis = J_pelvis(betas) + transl)",
                 "board": {"center": list(B.center), "width": B.width, "height": B.height,
                           "uv": "origin top-left, v down; plane z = center z, normal +z"},
                 "student": list(scene.student), "teacher": tc.name, "height_m": round(float(body.height), 3)},
    }


def plan_only(script, duration, scene: Scene = None):
    """Run only the event scheduler (cheap): real start/end times of the body actions."""
    scene = scene or Scene()
    tc = script.get("teacher", "m2")
    tc = TEACHERS[tc] if isinstance(tc, str) else (Teacher(**tc) if isinstance(tc, dict) else tc)
    return plan(script, int(np.ceil(duration * FPS)), scene, tc, script.get("words", []))
