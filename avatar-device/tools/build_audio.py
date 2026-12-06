"""Builds the 30 s test timeline (fusha, Egyptian, English; 10 s each) and the training audio (all other sentences)
from the real lms-test lesson audio (one wav per lesson = its sentences back to back)."""
import json, subprocess, sys
from pathlib import Path
import numpy as np

D = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "inputs"
SR = 16000
S = json.loads((D / "sentences.json").read_text())
EMO = {"praise": "happy", "ask": "curious", "encourage": "warm"}
# (lesson, turn, s, start s in the 30 s timeline, emotion tag the brain would write)
TEST = [("fusha", 1, 0, 0.4, "warm"), ("fusha", 1, 1, 2.0, "calm"), ("fusha", 1, 2, 5.8, "calm"),
        ("egyptian", 2, 0, 10.4, "excited"), ("egyptian", 2, 1, 12.8, "calm"), ("egyptian", 2, 2, 15.2, "curious"),
        ("english", 1, 0, 20.4, "warm"), ("english", 1, 1, 22.4, "calm"), ("english", 1, 2, 25.8, "curious")]


def load(name):
    r = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(D / f"{name}.flac"), "-ac", "1", "-ar", str(SR),
                        "-f", "f32le", "-"], capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.float32)


def save(a, p):
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-",
                    "-c:a", "flac", str(p)], input=np.clip(a, -1, 1).astype(np.float32).tobytes(), check=True)


A = {k: load(k) for k in S}
test = np.zeros(30 * SR, np.float32)
script, used = [], set()
for les, turn, s, t, emo in TEST:
    x = next(v for v in S[les] if v["turn"] == turn and v["s"] == s)
    a = A[les][int(x["a0"] * SR):int((x["a0"] + x["dur"]) * SR)]
    test[int(t * SR):int(t * SR) + len(a)] = a
    script.append({"t": t, "secs": round(len(a) / SR, 3), "gesture": x["gesture"], "emotion": emo, "lang": les,
                   "text": x["say"]})
    used.add((les, turn, s))
train, tidx = [np.zeros(int(0.4 * SR), np.float32)], []
for les, rows in S.items():
    for x in rows:
        if (les, x["turn"], x["s"]) in used:
            continue
        a = A[les][int(x["a0"] * SR):int((x["a0"] + x["dur"]) * SR)]
        tidx.append({"lang": les, "t": round(sum(len(v) for v in train) / SR, 3), "secs": round(len(a) / SR, 3)})
        train += [a, np.zeros(int(0.4 * SR), np.float32)]
train = np.concatenate(train)
train = np.concatenate([train, np.zeros((-len(train)) % 3200, np.float32)])
save(test, D / "test_30s.flac")
save(train, D / "train.flac")
(D / "test_script.json").write_text(json.dumps({"script": script, "train": tidx}, ensure_ascii=False, indent=1))
print("test 30 s; train", round(len(train) / SR, 1), "s,", len(tidx), "sentences")
