"""The prototype's 30 s board demo, spoken in fusha (Piper ar_JO-kareem; the female teacher pitched up 3.5 semitones,
as in the head path), turned into a compose() script and an SMPL-X sequence per teacher.

Order (avatar-pathb demo): greet -> write "المعادلة" then "x^2+3x=10" at [0.3, 0.2] -> point at x^2 -> look at
the student -> think -> hand-over zone -> listening. The next sentence waits until the board is free
(the prototype's Director waits for the hand). Words are timed from Piper's phoneme alignments.
"""
import json
import os
import subprocess
import wave

import numpy as np

SEMITONES = {"f": 3.5, "m2": 0.0}
TITLE_AT = (0.74, 0.20)   # right-anchored: Arabic title right of the equation, same line
EQ_AT = (0.30, 0.20)      # the prototype's [0.3, 0.2]
X2_AT = (0.318, 0.235)    # the x^2 term (filled in from the strokes)
ZONE = [0.72, 0.45, 0.97, 0.92]

LINES = [
    {"say": "أَهْلًا بِكَ! سَنَحُلُّ الْيَوْمَ مَعًا مُعَادَلَةً مِنَ الدَّرَجَةِ الثَّانِيَةِ.",
     "events": [(0, {"type": "look", "target": "student"})]},
    {"say": "هَذِهِ هِيَ الْمُعَادَلَةُ، أَكْتُبُهَا لَكَ عَلَى السَّبُّورَةِ.",
     "events": [(0, {"type": "write", "id": "t1", "text": "المعادلة", "at": TITLE_AT, "duration": 2.2}),
                (1, {"type": "write", "id": "eq1", "math": "x^2+3x=10", "at": EQ_AT, "duration": 3.0})]},
    {"say": "اُنْظُرْ إِلَى هَذَا الْحَدِّ، إِنَّهُ الْحَدُّ التَّرْبِيعِيُّ.",
     "events": [(0, {"type": "point", "at": "x2", "hold": 2.2})]},
    {"say": "هَلِ الْأَمْرُ وَاضِحٌ؟",
     "events": [(0, {"type": "look", "target": "student"})]},
    {"say": "حَسَنًا، دَعْنِي أُفَكِّرُ قَلِيلًا.", "pre": 1.0,
     "events": [(-1, {"type": "think", "dur": "utt+0.4"})]},
    {"say": "وَالْآنَ جَرِّبْ أَنْتَ: اُكْتُبِ الْخُطْوَةَ التَّالِيَةَ فِي هَذِهِ الْمِسَاحَةِ.",
     "events": [(2, {"type": "handover", "zone": ZONE, "dur": 1.8})]},
]
GAP = 0.35
TOTAL = 30.0
PUNCT = set("،,.!?؟:؛;")


def tts(text, voices_dir, semis, out_wav):
    """Piper (16 kHz mono after pitch shift); returns (duration_s, word (t0, t1) list)."""
    from piper import PiperVoice

    v = PiperVoice.load(os.path.join(voices_dir, "ar_JO-kareem-medium.onnx"), include_alignments=True)
    audio, al, sr = [], [], None
    for ch in v.synthesize(text, include_alignments=True):
        sr = ch.sample_rate
        audio.append(ch.audio_int16_array)
        al += [(a.phoneme, int(a.num_samples)) for a in (ch.phoneme_alignments or [])]
    pcm = np.concatenate(audio)
    raw = out_wav + ".raw.wav"
    with wave.open(raw, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    filt = []
    if semis:
        r = 2 ** (semis / 12)
        filt.append(f"asetrate={int(sr * r)},aresample={sr},atempo={1 / r:.4f}")
    filt.append("anull")
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", raw, "-af", ",".join(filt),
                    "-ac", "1", "-ar", "16000", out_wav], check=True)
    os.remove(raw)
    dur = len(pcm) / sr
    # word spans from the alignments: phonemes between spaces; drop punctuation/pause-only groups
    words, cur, t = [], [], 0.0
    for ph, n in al:
        d = n / sr
        if ph == " " or ph in PUNCT:
            if cur:
                words.append((cur[0][0], cur[-1][1]))
                cur = []
        elif ph not in ("^", "$", "_"):
            cur.append((t, t + d))
        t += d
    if cur:
        words.append((cur[0][0], cur[-1][1]))
    return dur, words, len(al)


def voiced_span(y, sr):
    """Start/end (s) of speech in a TTS line and the internal pauses (>= 120 ms), from the RMS energy."""
    hop = sr // 100
    n = len(y) // hop
    e = np.sqrt(np.mean(y[:n * hop].reshape(n, hop) ** 2, axis=1) + 1e-12)
    db = 20 * np.log10(e)
    on = db > max(db.max() - 35, np.percentile(db, 20) + 6)
    idx = np.nonzero(on)[0]
    if not len(idx):
        return 0.05, len(y) / sr - 0.05, []
    a, b = idx[0], idx[-1]
    pauses, k = [], a
    while k <= b:
        if not on[k]:
            j = k
            while j <= b and not on[j]:
                j += 1
            if j - k >= 12:
                pauses.append((k / 100, j / 100))
            k = j
        else:
            k += 1
    return a / 100, (b + 1) / 100, pauses


def word_list(text, spans, dur, y=None, sr=16000):
    """Word times. Piper's alignments when the voice has them; otherwise (ar_JO-kareem has none) the voiced span
    of the line is split by letter count, with the detected pauses put at the punctuation."""
    toks = [w for w in text.split() if any(c not in PUNCT for c in w)]
    if len(spans) == len(toks):
        return [{"w": w, "t0": round(a, 3), "t1": round(b, 3)} for w, (a, b) in zip(toks, spans)]
    t0, t1, pauses = voiced_span(y, sr) if y is not None else (0.05, dur - 0.05, [])
    groups, cur = [], []
    for w in toks:
        cur.append(w)
        if w[-1] in PUNCT:
            groups.append(cur)
            cur = []
    if cur:
        groups.append(cur)
    # use the longest pauses as group boundaries when their number matches
    pauses = sorted(sorted(pauses, key=lambda p: p[0] - p[1])[:max(0, len(groups) - 1)])
    if len(pauses) != len(groups) - 1:
        groups, pauses = [toks], []
    bounds = [t0] + [x for p in pauses for x in p] + [t1]
    out = []
    for g, (ga, gb) in zip(groups, zip(bounds[0::2], bounds[1::2])):
        L = np.array([len(w.strip("".join(PUNCT))) for w in g], float) + 1.0
        e = np.concatenate([[0], np.cumsum(L)]) / L.sum() * (gb - ga) + ga
        out += [{"w": w, "t0": round(e[i], 3), "t1": round(e[i + 1] - 0.02, 3)} for i, w in enumerate(g)]
    return out


def build(teacher, voices_dir, out_dir, compose_fn=None, plan_fn=None, log=print):
    """Returns the compose() script (audio written to out_dir/demo_<teacher>.wav)."""
    from .strokes import text_strokes

    os.makedirs(out_dir, exist_ok=True)
    semis = SEMITONES[teacher]
    # strokes for the board content
    strokes = {}
    for ln in LINES:
        for _, e in ln["events"]:
            if e["type"] == "write":
                if "math" in e:
                    s = text_strokes(e["math"], e["at"], height=0.085, math=True)
                else:
                    s = text_strokes(e["text"], e["at"], height=0.075)
                strokes[e["id"]] = [x.tolist() for x in s]
    # the x^2 term: the first strokes of the equation (x and the superscript 2)
    eq = [np.asarray(s) for s in strokes["eq1"]]
    xs = np.concatenate(eq)
    u0 = xs[:, 0].min()
    x2 = np.concatenate([s for s in eq if s[:, 0].min() < u0 + 0.045])
    x2_at = [float(x2[:, 0].mean()), float(x2[:, 1].mean())]
    log(f"x^2 at {np.round(x2_at, 3).tolist()}")
    # speech: one wav per line, placed on the timeline
    sr = 16000
    pieces, words, events = [], [], []
    t = 0.4
    for k, ln in enumerate(LINES):
        wav = os.path.join(out_dir, f"_l{k}.wav")
        dur, spans, nal = tts(ln["say"], voices_dir, semis, wav)
        y, _ = _read(wav)
        wl = word_list(ln["say"], spans, dur, y, sr)
        log(f"line {k}: {dur:.2f}s, {len(wl)} words, speech {wl[0]['t0']:.2f}-{wl[-1]['t1']:.2f}s "
            f"({'piper alignments' if nal else 'energy + letters'})")
        if k > 0:
            # wait for the board (writing) to finish, like the prototype's Director
            script = {"teacher": teacher, "events": events, "duration": t + 40, "words": words}
            pl = plan_fn(script, t + 40)
            board_free = max([e["t_end"] for e in pl.events_out if e["type"] == "write"] + [0])
            t = max(t, board_free + 0.2)
        t += ln.get("pre", 0.0)
        pieces.append((t, y))
        for w in wl:
            words.append({"w": w["w"], "t0": round(w["t0"] + t, 3), "t1": round(w["t1"] + t, 3), "line": k})
        for wi, e in ln["events"]:
            e = dict(e)
            if wi < 0:
                e["t"] = round(t + wi, 3)
            else:
                e["t"] = round(t + (wl[min(wi, len(wl) - 1)]["t0"] if wl else 0), 3)
            if e.get("dur") == "utt+0.4":
                e["dur"] = round(-wi + dur + 0.4 if wi < 0 else dur + 0.4, 2)
            if e["type"] == "write":
                e["strokes"] = strokes[e["id"]]
                e.pop("text", None)
                e.pop("math", None)
            if e.get("at") == "x2":
                e["at"] = x2_at
            events.append(e)
        t += dur + GAP
    t_listen = t
    total = max(TOTAL, t_listen + 4.0)
    events.append({"type": "listen", "t": round(t_listen, 3), "dur": round(total - t_listen + 1, 2)})
    n = int(total * sr)
    mix = np.zeros(n, np.float32)
    for t0, y in pieces:
        a = int(t0 * sr)
        b = min(n, a + len(y))
        mix[a:b] += y[:b - a]
    wav = os.path.join(out_dir, f"demo_{teacher}.wav")
    _write(wav, mix, sr)
    for k in range(len(LINES)):
        os.remove(os.path.join(out_dir, f"_l{k}.wav"))
    return {"teacher": teacher, "audio": wav, "words": words, "duration": total,
            "start": {"at": "home"}, "events": events}


def _read(path):
    import soundfile as sf
    y, sr = sf.read(path, dtype="float32", always_2d=False)
    return y, sr


def _write(path, y, sr):
    import soundfile as sf
    sf.write(path, y, sr, subtype="PCM_16")


def save_sequence(res, path_npz, path_json, script):
    keys = ["global_orient", "body_pose", "jaw_pose", "leye_pose", "reye_pose", "left_hand_pose", "right_hand_pose",
            "transl", "betas", "pen_tip", "pen_axis", "pen_visible", "pen_down", "look_target", "state", "joints"]
    np.savez_compressed(path_npz, fps=res["fps"], **{k: res[k] for k in keys})
    side = {"fps": res["fps"], "n_frames": res["n_frames"], "meta": res["meta"], "ink": res["ink"],
            "events": res["events_out"], "words": script["words"], "audio": os.path.basename(script["audio"]),
            "duration": script["duration"]}
    with open(path_json, "w") as f:
        json.dump(side, f, ensure_ascii=False)
