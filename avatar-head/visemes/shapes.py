"""Timed phonemes -> ARKit-52 jaw/mouth weights per frame. ENARA's own viseme table and coarticulation.

Each phoneme has a mouth target (a few ARKit channels) and a dominance for the jaw and for the lips. Frame values
are dominance-weighted averages of nearby targets (Cohen-Massaro style), so weak consonants (t, d, k, ʔ, h ...)
take their lip shape from the surrounding vowels, while ب/م (closure), ف (lip on teeth) and و (rounding) win.
Afterwards hard constraints make sure closures really close. Context rules: emphasis spread (backed vowels:
less spread, a little rounding, more jaw), pharyngeal jaw opening (ع ح open the jaw and the next/previous
vowel), shadda (longer hold; firmer closure for geminate ب/م), long vowels (stronger target).
"""
import numpy as np

ARKIT = ["browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "cheekPuff",
         "cheekSquintLeft", "cheekSquintRight", "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft",
         "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight",
         "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight",
         "jawForward", "jawLeft", "jawOpen", "jawRight", "mouthClose", "mouthDimpleLeft", "mouthDimpleRight",
         "mouthFrownLeft", "mouthFrownRight", "mouthFunnel", "mouthLeft", "mouthLowerDownLeft",
         "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight", "mouthPucker", "mouthRight", "mouthRollLower",
         "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper", "mouthSmileLeft", "mouthSmileRight",
         "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft", "mouthUpperUpRight", "noseSneerLeft",
         "noseSneerRight", "tongueOut"]
IDX = {n: i for i, n in enumerate(ARKIT)}

# our channel names -> ARKit (symmetric channels drive both sides)
CH = {"jaw": ["jawOpen"], "press": ["mouthPressLeft", "mouthPressRight"], "funnel": ["mouthFunnel"],
      "pucker": ["mouthPucker"], "stretch": ["mouthStretchLeft", "mouthStretchRight"],
      "smile": ["mouthSmileLeft", "mouthSmileRight"], "rollLower": ["mouthRollLower"],
      "rollUpper": ["mouthRollUpper"], "upperUp": ["mouthUpperUpLeft", "mouthUpperUpRight"],
      "lowerDown": ["mouthLowerDownLeft", "mouthLowerDownRight"], "tongue": ["tongueOut"],
      "close": ["mouthClose"], "shrugUpper": ["mouthShrugUpper"]}
CHANNELS = list(CH)
LIP_CH = [c for c in CHANNELS if c not in ("jaw", "tongue")]

# viseme classes: (target, jaw dominance, lip dominance)
V = {
    "rest": ({}, 0.8, 0.8),
    "BMP": ({"jaw": 0.0, "press": 0.35, "rollLower": 0.08, "close": 0.0}, 1.6, 3.0),
    "F": ({"jaw": 0.05, "rollLower": 0.5, "upperUp": 0.22, "shrugUpper": 0.1}, 1.2, 2.5),
    "W": ({"jaw": 0.07, "funnel": 0.4, "pucker": 0.6}, 0.6, 2.2),
    "TH": ({"jaw": 0.13, "tongue": 0.3, "lowerDown": 0.12}, 0.9, 0.5),
    "S": ({"jaw": 0.04, "stretch": 0.18, "upperUp": 0.1, "lowerDown": 0.15}, 1.0, 0.6),
    "SH": ({"jaw": 0.07, "funnel": 0.32, "pucker": 0.15, "upperUp": 0.12}, 0.9, 1.5),
    "T": ({"jaw": 0.1, "lowerDown": 0.08}, 0.6, 0.15),
    "K": ({"jaw": 0.16}, 0.5, 0.1),
    "PHAR": ({"jaw": 0.32, "lowerDown": 0.15}, 1.2, 0.2),
    "GLOT": ({"jaw": 0.12}, 0.3, 0.05),
    "J": ({"jaw": 0.08, "stretch": 0.3, "smile": 0.15}, 0.5, 1.0),
    "a": ({"jaw": 0.38, "lowerDown": 0.2, "stretch": 0.05}, 1.0, 1.0),
    "aː": ({"jaw": 0.52, "lowerDown": 0.3, "stretch": 0.06}, 1.1, 1.0),
    "i": ({"jaw": 0.12, "stretch": 0.36, "smile": 0.2, "upperUp": 0.08}, 1.0, 1.0),
    "iː": ({"jaw": 0.1, "stretch": 0.46, "smile": 0.26, "upperUp": 0.1}, 1.1, 1.2),
    "u": ({"jaw": 0.14, "funnel": 0.4, "pucker": 0.45}, 1.0, 1.0),
    "uː": ({"jaw": 0.12, "funnel": 0.5, "pucker": 0.62}, 1.1, 1.3),
}
CONS_CLASS = {
    "b": "BMP", "m": "BMP", "f": "F", "w": "W", "θ": "TH", "ð": "TH", "ðˤ": "TH", "s": "S", "z": "S", "sˤ": "S",
    "ʃ": "SH", "dʒ": "SH", "t": "T", "d": "T", "tˤ": "T", "dˤ": "T", "n": "T", "l": "T", "r": "T",
    "k": "K", "q": "K", "x": "K", "ɣ": "K", "ħ": "PHAR", "ʕ": "PHAR", "ʔ": "GLOT", "h": "GLOT", "j": "J",
}
PHARYNGEAL = {"ħ", "ʕ"}


def viseme_class(p):
    if p.kind == "P":
        return "rest"
    if p.kind == "V":
        return p.sym if p.sym in V else p.base
    return CONS_CLASS.get(p.sym, "T")


def targets(phs):
    """Per phoneme: (target dict, jaw dominance, lip dominance) after the context rules."""
    out = []
    for k, p in enumerate(phs):
        cls = viseme_class(p)
        tgt, dj, dl = V[cls]
        tgt = dict(tgt)
        if p.kind == "V":
            if p.emph:  # emphasis spread: backed vowel, less spread, some rounding, slightly more open
                tgt["stretch"] = tgt.get("stretch", 0) * 0.45
                tgt["smile"] = tgt.get("smile", 0) * 0.35
                tgt["funnel"] = tgt.get("funnel", 0) + 0.12
                tgt["jaw"] = tgt.get("jaw", 0) + 0.05
            nb = [phs[q] for q in (k - 1, k + 1) if 0 <= q < len(phs) and phs[q].word == p.word]
            if any(q.sym in PHARYNGEAL for q in nb):  # pharyngeal jaw opening
                tgt["jaw"] = tgt.get("jaw", 0) + 0.1
        if cls == "BMP" and p.gem:
            tgt["press"] = 0.5
        out.append((cls, tgt, dj, dl))
    return out


def curves(phs, fps=30, n_frames=None, lead=0.04, tau_min=0.03, tau_k=0.5, tau_max=0.06):
    """-> [T, 52] ARKit weights (jaw/mouth only). lead: visual lead over the audio in seconds."""
    if n_frames is None:
        n_frames = int(np.ceil((max(p.t1 for p in phs) if phs else 0) * fps)) + 1
    t = np.arange(n_frames) / fps + lead
    if phs:  # rest pose before the first and after the last phoneme
        from .g2p import Ph

        end = max(n_frames / fps + lead, phs[-1].t1) + 1.0
        phs = [Ph("_", "P", -1, t0=-1.0, t1=phs[0].t0)] + list(phs) + [Ph("_", "P", -2, t0=phs[-1].t1, t1=end)]
    tg = targets(phs)
    num = {c: np.zeros(n_frames) for c in CHANNELS}
    den_j = np.full(n_frames, 1e-6)
    den_l = np.full(n_frames, 1e-6)
    rest_w = 0.02  # a weak pull towards the rest pose everywhere
    for p, (cls, tgt, dj, dl) in zip(phs, tg):
        c = 0.5 * (p.t0 + p.t1)
        dur = max(1e-3, p.t1 - p.t0)
        tau = min(tau_max, max(tau_min, tau_k * dur))
        inside = np.abs(t - c) <= dur / 2
        w = np.exp(-np.maximum(0, np.abs(t - c) - dur / 2) / tau)  # flat inside the phoneme, decays outside
        w[inside] = 1.0
        wj, wl = dj * w, dl * w
        den_j += wj
        den_l += wl
        for ch in CHANNELS:
            v = tgt.get(ch, 0.0)
            if v:
                num[ch] += (wj if ch in ("jaw", "tongue") else wl) * v
    out = np.zeros((n_frames, 52), np.float32)
    vals = {}
    for ch in CHANNELS:
        den = den_j if ch in ("jaw", "tongue") else den_l
        vals[ch] = num[ch] / (den + rest_w)
    # hard constraints at the centre of closures / lip-teeth contacts
    for p, (cls, tgt, dj, dl) in zip(phs, tg):
        if cls not in ("BMP", "F"):
            continue
        c, dur = 0.5 * (p.t0 + p.t1), max(1e-3, p.t1 - p.t0)
        core = np.abs(t - c) <= max(0.5 / fps, 0.3 * dur)
        if cls == "BMP":
            vals["jaw"][core] = np.minimum(vals["jaw"][core], 0.02)
            vals["press"][core] = np.maximum(vals["press"][core], tgt["press"])
            for ch in ("funnel", "stretch", "lowerDown", "upperUp"):
                vals[ch][core] *= 0.3
        else:
            vals["rollLower"][core] = np.maximum(vals["rollLower"][core], 0.4)
            vals["jaw"][core] = np.minimum(vals["jaw"][core], 0.07)
            vals["lowerDown"][core] *= 0.2
    for ch, names in CH.items():
        for nme in names:
            out[:, IDX[nme]] = np.clip(vals[ch], 0, 1)
    return out
