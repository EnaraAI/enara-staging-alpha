"""Promo speech (claude/lms-promo-video-run; copied from demo/demo_tts.py, plus one wav per sentence).
Demo speech with the LIVE voice (enara-voice on the new workspace: VoxCPM2 + LoRA e1_s1400, the male reference),
called the way lessons call it: sentence by sentence, mood from the sentence (backend ourVoice.moodOf without a
gesture), max_seconds from its length (ourVoice.expectedMaxSeconds), pcm_16000. Writes <out>/<part>.wav (16 kHz)
and prints one line per sentence. usage: python demo_tts.py demo.json out"""
import json
import re
import sys
import wave

import modal

C = json.load(open(sys.argv[1]))
out = sys.argv[2]


def mood(s):
    s = re.sub("[ً-ْٰ]", "", s)
    if re.search(r"[?؟]\s*$", s):
        return "curious"
    if re.search(r"(أحسنت|ممتاز|رائع|برافو|شاطر|well done|great job|excellent|perfect|awesome)", s, re.I):
        return "happy"
    if re.search(r"(لا بأس|مش مشكلة|حاول مرة|جرب تاني|no problem|try again|that's okay)", s, re.I):
        return "gentle"
    return "calm"


def max_s(s):
    letters = len(re.sub(r"\s+", " ", re.sub("[ً-ْٰـ]", "", s)).strip())
    return min(60, max(3, -(-(2 * 100 + letters * 14) // 100)))


V = modal.Cls.from_name("enara-voice", "Voice")()
for part in C["parts"]:
    pcm = b""
    done = []
    for s in part["sentences"]:
        m = mood(s)
        b = b"".join(V.speak.remote_gen(s, gender="m", mood=m, lang=part["lang"], fmt="pcm_16000", max_seconds=float(max_s(s))))
        pcm += b
        with wave.open(f"{out}/{part['name']}_{len(done):02d}.wav", "wb") as w1:
            w1.setnchannels(1)
            w1.setsampwidth(2)
            w1.setframerate(16000)
            w1.writeframes(b)
        done.append(s)
        print(f"TTS {part['name']} {m:<8} {len(b) / 32000:5.2f}s  {s[:60]}", flush=True)
    with wave.open(f"{out}/{part['name']}.wav", "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(pcm)
    print(f"TTS_PART {part['name']} {len(pcm) / 32000:.2f}s", flush=True)
