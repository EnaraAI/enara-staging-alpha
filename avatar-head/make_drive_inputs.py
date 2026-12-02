"""Runner side (CPU) of the gate-1 video: Piper TTS with phoneme alignments, then our Arabic viseme engine.

    python avatar-head/make_drive_inputs.py <voices dir> <out dir> <teacher>

Writes teacher_<t>_arv.wav (16 kHz mono; the same sentence, voice and pitch as the LAM gate-1 video in
avatar-lhm/tts.py), teacher_<t>_arv_visemes.npz (ARKit-52 at 30 fps, jaw/mouth only) and
teacher_<t>_arv_phonemes.json (our phonemes with times, plus espeak's, for checking).
Piper (and the espeak-ng inside it, GPL) runs in its own process here; our engine only reads its output.
Piper has no female Arabic voice: the female teacher uses ar_JO-kareem shifted up 3.5 semitones, exactly as the
LAM baseline did (synthetic; espeak-ng's own female variants are far more robotic).
"""
import json
import os
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from visemes import text_to_arkit, to_string  # noqa: E402

AR_VIDEO = ("مَرْحَبًا بِكُمْ، سَنَتَعَلَّمُ الْيَوْمَ مَعًا كَيْفَ نَحُلُّ مُعَادَلَةً مِنَ الدَّرَجَةِ الثَّانِيَةِ "
            "خُطْوَةً بِخُطْوَةٍ.")
SEMITONES = {"f": 3.5, "m2": 0.0}
FPS = 30


def main(voices_dir, out_dir, teacher):
    from piper import PiperVoice

    os.makedirs(out_dir, exist_ok=True)
    v = PiperVoice.load(os.path.join(voices_dir, "ar_JO-kareem-medium.onnx"), include_alignments=True)
    stem = f"teacher_{teacher}_arv"
    raw = os.path.join(out_dir, stem + ".raw.wav")
    al = []
    sr = None
    audio = []
    for ch in v.synthesize(AR_VIDEO, include_alignments=True):
        sr = ch.sample_rate
        audio.append(ch.audio_int16_array)
        al += [(a.phoneme, int(a.num_samples)) for a in (ch.phoneme_alignments or [])]
    pcm = np.concatenate(audio)
    with wave.open(raw, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    filt = []
    semis = SEMITONES[teacher]
    if semis:  # pitch up, same duration (timing unchanged)
        r = 2 ** (semis / 12)
        filt.append(f"asetrate={int(sr * r)},aresample={sr},atempo={1 / r:.4f}")
    filt.append("apad=pad_dur=0.3")
    wav = os.path.join(out_dir, stem + ".wav")
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", raw, "-af", ",".join(filt),
                    "-ac", "1", "-ar", "16000", wav], check=True)
    os.remove(raw)
    dur = len(pcm) / sr + 0.3
    n = int(np.ceil(dur * FPS))
    arkit, phs = text_to_arkit(AR_VIDEO, alignment=al, sample_rate=sr, fps=FPS, n_frames=n)
    np.savez(os.path.join(out_dir, stem + "_visemes.npz"), arkit=arkit, fps=FPS)
    Path(out_dir, stem + "_phonemes.json").write_text(json.dumps({
        "text": AR_VIDEO, "ours": to_string(phs), "audio_s": round(dur, 3),
        "timed": [[p.sym, round(p.t0, 3), round(p.t1, 3)] for p in phs],
        "espeak": [[a, n_] for a, n_ in al], "sample_rate": sr,
    }, ensure_ascii=False, indent=0))
    print("ok", stem, f"{dur:.2f}s", len(phs), "phonemes", arkit.shape, flush=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3])
