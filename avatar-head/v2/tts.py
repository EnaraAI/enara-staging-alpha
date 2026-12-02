"""Runner side (CPU): Piper TTS with phoneme alignments -> wav + our timed phonemes (visemes g2p + timing).

    python avatar-head/v2/tts.py <voices dir> <out dir>

Writes, per teacher (f: ar_JO-kareem pitched up 3.5 semitones, as the LAM baseline; m2: as is):
  teacher_<t>_arv.wav / _phonemes.json        the gate sentence (same text as the LAM baseline and drive v1/v2)
  teacher_<t>_s2v_<kk>.wav / _phonemes.json   training-clip audio for Wan S2V: diacritised Fusha sentences that
                                              together cover every letter and every haraka (S2V_SENTENCES)
Audio is 16 kHz mono. Phoneme times are in seconds from the start of the wav.
"""
import json
import os
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent.parent))
from visemes import align, to_string, transcribe  # noqa: E402

AR_VIDEO = ("مَرْحَبًا بِكُمْ، سَنَتَعَلَّمُ الْيَوْمَ مَعًا كَيْفَ نَحُلُّ مُعَادَلَةً مِنَ الدَّرَجَةِ الثَّانِيَةِ "
            "خُطْوَةً بِخُطْوَةٍ.")
S2V_SENTENCES = [
    "أَهْلًا وَسَهْلًا بِكُمْ فِي دَرْسِ الْيَوْمِ، سَنَبْدَأُ بِمُرَاجَعَةٍ سَرِيعَةٍ.",
    "ذَهَبَ الطُّلَّابُ إِلَى الْمَكْتَبَةِ لِيَقْرَؤُوا كُتُبًا جَدِيدَةً عَنِ الْفَضَاءِ.",
    "ظَهَرَتْ نَتِيجَةُ الِاخْتِبَارِ، وَحَصَلَ خَالِدٌ عَلَى دَرَجَةٍ مُمْتَازَةٍ.",
    "صَدِيقِي يُحِبُّ الرِّيَاضِيَّاتِ، وَيَحُلُّ الْمَسَائِلَ الصَّعْبَةَ بِصَبْرٍ.",
    "ضَعُوا أَقْلَامَكُمْ عَلَى الطَّاوِلَةِ، وَانْظُرُوا إِلَى السَّبُّورَةِ مِنْ فَضْلِكُمْ.",
    "الشَّمْسُ تُشْرِقُ مِنَ الشَّرْقِ وَتَغْرُبُ فِي الْغَرْبِ كُلَّ يَوْمٍ.",
    "ثَلَاثَةٌ وَثَلَاثُونَ تُسَاوِي ثَلَاثَةً مَضْرُوبَةً فِي أَحَدَ عَشَرَ.",
    "غَدًا نَتَعَلَّمُ قَاعِدَةً جَدِيدَةً فِي النَّحْوِ، فَلَا تَنْسَوْا وَاجِبَاتِكُمْ.",
    "هَلْ تَعْرِفُونَ لِمَاذَا يَطْفُو الْخَشَبُ عَلَى سَطْحِ الْمَاءِ؟",
    "آمُلُ أَنْ تَكُونُوا قَدْ فَهِمْتُمُ الْفِكْرَةَ، فَإِنْ لَمْ تَفْهَمُوهَا فَاسْأَلُونِي.",
    "عِنْدَمَا نَقْرَأُ الشِّعْرَ بِصَوْتٍ عَالٍ نَنْطِقُ كُلَّ حَرْفٍ بِوُضُوحٍ.",
    "الْعِلْمُ نُورٌ، وَالْجَهْلُ ظَلَامٌ، وَالْمُعَلِّمُ يُضِيءُ الطَّرِيقَ.",
    "زَارَ الْأَطْفَالُ حَدِيقَةَ الْحَيَوَانِ وَرَأَوْا زَرَافَةً وَفِيلًا وَأَسَدًا.",
    "قَالَ الْمُعَلِّمُ: اُكْتُبُوا الْجُمْلَةَ بِخَطٍّ وَاضِحٍ وَجَمِيلٍ.",
    "سُؤَالُ الْيَوْمِ: كَمْ ضِلْعًا لِلْمُثَلَّثِ؟ وَكَمْ زَاوِيَةً لَهُ؟",
    "يَتَكَوَّنُ الْمَاءُ مِنْ ذَرَّتَيْنِ مِنَ الْهِيدْرُوجِينِ وَذَرَّةٍ مِنَ الْأُكْسُجِينِ.",
    "مَا أَجْمَلَ أَنْ نَتَعَاوَنَ وَنُسَاعِدَ بَعْضَنَا بَعْضًا فِي الْفَصْلِ!",
    "ظَنَنْتُ أَنَّ الْمَسْأَلَةَ صَعْبَةٌ، لَكِنَّهَا كَانَتْ سَهْلَةً جِدًّا.",
    "فِي الصَّبَاحِ الْبَاكِرِ يَشْرَبُ جَدِّي فِنْجَانًا مِنَ الْقَهْوَةِ الْعَرَبِيَّةِ.",
    "إِذَا ضَرَبْنَا خَمْسَةً فِي سِتَّةٍ فَالنَّاتِجُ ثَلَاثُونَ.",
    "تُوجَدُ فِي الْوَطَنِ الْعَرَبِيِّ صَحَارٍ وَاسِعَةٌ وَجِبَالٌ عَالِيَةٌ وَشَوَاطِئُ جَمِيلَةٌ.",
    "اِسْتَمِعُوا جَيِّدًا ثُمَّ أَجِيبُوا عَنِ الْأَسْئِلَةِ بِجُمَلٍ كَامِلَةٍ.",
    "لِنُرَاجِعِ الْحُرُوفَ: بَاءٌ، تَاءٌ، ثَاءٌ، جِيمٌ، حَاءٌ، خَاءٌ، دَالٌ، ذَالٌ.",
    "رَاءٌ، زَايٌ، سِينٌ، شِينٌ، صَادٌ، ضَادٌ، طَاءٌ، ظَاءٌ، عَيْنٌ، غَيْنٌ.",
    "فَاءٌ، قَافٌ، كَافٌ، لَامٌ، مِيمٌ، نُونٌ، هَاءٌ، وَاوٌ، يَاءٌ.",
    "أَحْسَنْتُمْ يَا أَبْطَالُ، أَرَاكُمْ غَدًا إِنْ شَاءَ اللَّٰهُ.",
]
SEMITONES = {"f": 3.5, "m2": 0.0}
GAP_S = 0.35
GROUP_MAX_S = 14.6  # S2V makes 5 s chunks (80 frames at 16 fps): ~3 full chunks per clip


def synth(v, text):
    al, audio, sr = [], [], None
    for ch in v.synthesize(text, include_alignments=True):
        sr = ch.sample_rate
        audio.append(ch.audio_int16_array)
        al += [(a.phoneme, int(a.num_samples)) for a in (ch.phoneme_alignments or [])]
    pcm = np.concatenate(audio)
    phs = transcribe(text)
    align(phs, al, sr)
    return pcm, sr, phs


def write(out_dir, stem, pcm, sr, semis, timed, texts):
    raw = os.path.join(out_dir, stem + ".raw.wav")
    with wave.open(raw, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    filt = []
    if semis:  # pitch up, same duration (timing unchanged)
        r = 2 ** (semis / 12)
        filt.append(f"asetrate={int(sr * r)},aresample={sr},atempo={1 / r:.4f}")
    filt.append("apad=pad_dur=0.3")
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", raw, "-af", ",".join(filt),
                    "-ac", "1", "-ar", "16000", os.path.join(out_dir, stem + ".wav")], check=True)
    os.remove(raw)
    Path(out_dir, stem + "_phonemes.json").write_text(json.dumps({
        "texts": texts, "audio_s": round(len(pcm) / sr + 0.3, 3), "timed": timed}, ensure_ascii=False, indent=0))


def timed_list(phs, offset):
    return [[p.sym + ("ː" if p.gem else "") + ("ˤ" if p.emph and p.kind == "V" else ""),
             round(p.t0 + offset, 3), round(p.t1 + offset, 3)] for p in phs]


def main(voices_dir, out_dir):
    from piper import PiperVoice

    os.makedirs(out_dir, exist_ok=True)
    v = PiperVoice.load(os.path.join(voices_dir, "ar_JO-kareem-medium.onnx"), include_alignments=True)
    pcm, sr, phs = synth(v, AR_VIDEO)
    print("gate sentence:", to_string(phs))
    sents = [synth(v, s) for s in S2V_SENTENCES]
    for t, semis in SEMITONES.items():
        write(out_dir, f"teacher_{t}_arv", pcm, sr, semis, timed_list(phs, 0.0), [AR_VIDEO])
        groups, cur, cur_s = [], [], 0.0
        for k, (p, s_, ph) in enumerate(sents):
            d = len(p) / s_
            if cur and cur_s + GAP_S + d > GROUP_MAX_S:
                groups.append(cur)
                cur, cur_s = [], 0.0
            cur.append(k)
            cur_s += d + (GAP_S if len(cur) > 1 else 0)
        groups.append(cur)
        for gi, g in enumerate(groups):
            parts, timed, off = [], [], 0.0
            for j, k in enumerate(g):
                p, s_, ph = sents[k]
                if j:
                    parts.append(np.zeros(int(GAP_S * s_), np.int16))
                    timed.append(["_", round(off, 3), round(off + GAP_S, 3)])
                    off += GAP_S
                parts.append(p)
                timed += timed_list(ph, off)
                off += len(p) / s_
            write(out_dir, f"teacher_{t}_s2v_{gi:02d}", np.concatenate(parts), sr, semis, timed,
                  [S2V_SENTENCES[k] for k in g])
        tot = sum(len(sents[k][0]) / sents[k][1] for k in range(len(sents))) + GAP_S * (len(sents) - len(groups))
        print(f"teacher {t}: {len(groups)} S2V clips, {tot:.1f}s of speech")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
