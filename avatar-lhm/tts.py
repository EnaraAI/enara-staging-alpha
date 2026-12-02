"""Piper TTS (free, local, MIT; the same tool as the expressive-shots harness) for the LAM gate-1 clips.

    python avatar-lhm/tts.py <voices dir> <out dir>

Writes teacher_<id>_ar.wav and teacher_<id>_en.wav (16 kHz mono, what Audio2Expression reads). Arabic is
fully vowelled Fusha (Piper's Arabic phonemiser needs the diacritics). Piper has only male Arabic voices,
so the female teacher's Arabic is ar_JO-kareem shifted up in pitch: SYNTHETIC, only to drive the lips.
"""
import os
import subprocess
import sys
import wave

from piper import PiperVoice

AR_F = "مَرْحَبًا يَا أَصْدِقَائِي. أَنَا مُعَلِّمَتُكُمْ، وَسَنَتَعَلَّمُ الْيَوْمَ مَعًا كَيْفَ نَحُلُّ هَذِهِ الْمُعَادَلَةَ خُطْوَةً بِخُطْوَةٍ."
AR_M = "مَرْحَبًا يَا أَصْدِقَائِي. أَنَا مُعَلِّمُكُمْ، وَسَنَتَعَلَّمُ الْيَوْمَ مَعًا كَيْفَ نَحُلُّ هَذِهِ الْمُعَادَلَةَ خُطْوَةً بِخُطْوَةٍ."
AR_VIDEO = ("مَرْحَبًا بِكُمْ، سَنَتَعَلَّمُ الْيَوْمَ مَعًا كَيْفَ نَحُلُّ مُعَادَلَةً مِنَ الدَّرَجَةِ الثَّانِيَةِ "
            "خُطْوَةً بِخُطْوَةٍ.")
EN = "Hello everyone, I'm your teacher. Today we'll solve this equation together, one step at a time."
CLIPS = {
    "teacher_f_ar": ("ar_JO-kareem-medium", AR_F, 3.5),
    "teacher_f_en": ("en_US-amy-medium", EN, 0),
    "teacher_m2_ar": ("ar_JO-kareem-medium", AR_M, 0),
    "teacher_m2_en": ("en_US-ryan-medium", EN, 0),
    "teacher_f_arv": ("ar_JO-kareem-medium", AR_VIDEO, 3.5),  # the owner's sentence for the Arabic video
    "teacher_m2_arv": ("ar_JO-kareem-medium", AR_VIDEO, 0),
}

voices_dir, out_dir = sys.argv[1], sys.argv[2]
os.makedirs(out_dir, exist_ok=True)
loaded = {}
for stem, (vname, text, semis) in CLIPS.items():
    v = loaded.setdefault(vname, PiperVoice.load(os.path.join(voices_dir, vname + ".onnx")))
    raw = os.path.join(out_dir, stem + ".raw.wav")
    with wave.open(raw, "wb") as wf:
        v.synthesize_wav(text, wf)
    sr = wave.open(raw).getframerate()
    filt = []
    if semis:
        r = 2 ** (semis / 12)
        filt.append(f"asetrate={int(sr * r)},aresample={sr},atempo={1 / r:.4f}")
    filt.append("apad=pad_dur=0.3")
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", raw, "-af", ",".join(filt),
                    "-ac", "1", "-ar", "16000", os.path.join(out_dir, stem + ".wav")], check=True)
    os.remove(raw)
    print("ok", stem, flush=True)
