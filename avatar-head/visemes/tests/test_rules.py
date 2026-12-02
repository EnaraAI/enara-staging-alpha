"""Unit tests for the Arabic viseme rules (python -m unittest discover -s visemes/tests from avatar-head/)."""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))
from visemes import IDX, curves, nominal, text_to_arkit, transcribe  # noqa: E402
from visemes.timing import align, espeak_spans  # noqa: E402


def syms(text, **kw):
    return [p.sym for p in transcribe(text, **kw)]


def at(text, k, ch, **kw):
    """ARKit value of channel `ch` at the centre of phoneme k (nominal timing, no visual lead)."""
    phs = nominal(transcribe(text, **kw))
    a = curves(phs, fps=100, lead=0.0)
    i = int(round(100 * 0.5 * (phs[k].t0 + phs[k].t1)))
    return float(a[i, IDX[ch]])


class G2P(unittest.TestCase):
    def test_short_vowels_and_sukun(self):
        self.assertEqual(syms("كَتَبَ"), ["k", "a", "t", "a", "b", "a"])
        self.assertEqual(syms("قُلْ"), ["q", "u", "l"])
        self.assertEqual(syms("مِنْ"), ["m", "i", "n"])

    def test_long_vowels(self):
        self.assertEqual(syms("كِتَابٌ"), ["k", "i", "t", "aː", "b", "u", "n"])
        self.assertEqual(syms("يَقُولُ"), ["j", "a", "q", "uː", "l", "u"])
        self.assertEqual(syms("كَبِيرٌ"), ["k", "a", "b", "iː", "r", "u", "n"])
        self.assertEqual(syms("عَلَى"), ["ʕ", "a", "l", "aː"])
        self.assertEqual(syms("هَٰذَا"), ["h", "aː", "ð", "aː"])

    def test_shadda(self):
        phs = transcribe("عَلَّمَ")
        self.assertEqual([p.sym for p in phs], ["ʕ", "a", "l", "a", "m", "a"])
        self.assertTrue(phs[2].gem)
        nominal(phs)
        self.assertAlmostEqual(phs[2].t1 - phs[2].t0, 2 * (phs[4].t1 - phs[4].t0))

    def test_tanwin(self):
        self.assertEqual(syms("كِتَابٌ")[-2:], ["u", "n"])
        self.assertEqual(syms("مَرْحَبًا"), ["m", "a", "r", "ħ", "a", "b", "a", "n"])  # alif only carries fathatan
        self.assertEqual(syms("خُطْوَةٍ")[-3:], ["t", "i", "n"])

    def test_pausal_form(self):
        self.assertEqual(syms("خُطْوَةٍ.", pausal=True)[-3:], ["a", "h", "_"])
        self.assertEqual(syms("كِتَابًا.", pausal=True)[-3:], ["b", "aː", "_"])

    def test_sun_and_moon_letters(self):
        s = transcribe("الشَّمْسُ")
        self.assertEqual([p.sym for p in s], ["ʔ", "a", "ʃ", "a", "m", "s", "u"])
        self.assertTrue(s[2].gem)
        self.assertEqual(syms("الْقَمَرُ"), ["ʔ", "a", "l", "q", "a", "m", "a", "r", "u"])
        self.assertNotIn("l", syms("فِي الدَّرْسِ"))

    def test_hamzat_wasl(self):
        self.assertEqual(syms("بِكُمْ الْيَوْمَ")[3:6], ["u", "m", "l"])  # no glottal stop mid-sentence
        self.assertEqual(syms("بِكُمْ، الْيَوْمَ")[6:9], ["ʔ", "a", "l"])  # after a pause it is pronounced

    def test_diphthongs_and_waw_aljamaa(self):
        s = transcribe("يَوْمَ")
        self.assertEqual([p.sym for p in s], ["j", "a", "w", "m", "a"])
        self.assertTrue(s[2].glide)
        self.assertEqual(syms("كَيْفَ"), ["k", "a", "j", "f", "a"])
        self.assertEqual(syms("كَتَبُوا"), ["k", "a", "t", "a", "b", "uː"])

    def test_emphasis_spread(self):
        s = transcribe("صَبَاحٌ")
        self.assertTrue(all(p.emph for p in s if p.kind == "V"))
        self.assertFalse(any(p.emph for p in transcribe("سَبَاحٌ") if p.kind == "V"))
        blocked = transcribe("طِفْلٌ")  # i blocks the spread to the right
        self.assertFalse(blocked[1].emph)


class Shapes(unittest.TestCase):
    def test_bilabials_close_the_lips(self):
        for word, k in (("بَابٌ", 0), ("مَا", 0), ("أَمَّا", 2)):
            self.assertLess(at(word, k, "jawOpen"), 0.04, word)
            self.assertGreater(at(word, k, "mouthPressLeft"), 0.25, word)

    def test_waw_and_damma_round(self):
        self.assertGreater(at("وَلَدٌ", 0, "mouthPucker"), 0.4)
        self.assertGreater(at("كُتُبٌ", 1, "mouthFunnel"), 0.3)
        self.assertGreater(at("يَقُولُ", 3, "mouthPucker"), at("كُتُبٌ", 1, "mouthPucker"))  # long > short

    def test_faa_lip_on_teeth(self):
        self.assertGreater(at("فَمٌ", 0, "mouthRollLower"), 0.35)
        self.assertLess(at("فَمٌ", 0, "jawOpen"), 0.08)

    def test_fatha_opens(self):
        self.assertGreater(at("كَتَبَ", 1, "jawOpen"), 0.25)
        self.assertGreater(at("كِتَابٌ", 3, "jawOpen"), at("كَتَبَ", 1, "jawOpen"))  # aː > a

    def test_kasra_and_yaa_spread(self):
        self.assertGreater(at("كِتَابٌ", 1, "mouthStretchLeft"), 0.2)
        self.assertGreater(at("كَبِيرٌ", 3, "mouthStretchLeft"), at("كِتَابٌ", 1, "mouthStretchLeft"))
        self.assertLess(at("كِتَابٌ", 1, "jawOpen"), at("كَتَبَ", 1, "jawOpen"))

    def test_emphatic_vowels_less_spread_more_round(self):
        self.assertLess(at("مِصْرُ", 1, "mouthStretchLeft"), at("مِسْرُ", 1, "mouthStretchLeft"))  # spread to the left
        self.assertGreater(at("صَارَ", 1, "mouthFunnel"), at("سَارَ", 1, "mouthFunnel"))

    def test_pharyngeal_opens_the_jaw(self):
        self.assertGreater(at("عَادَ", 1, "jawOpen"), at("كَادَ", 1, "jawOpen"))
        self.assertGreater(at("حَلَّ", 0, "jawOpen"), at("كَلَّ", 0, "jawOpen"))

    def test_geminate_bilabial_holds_longer(self):
        phs = nominal(transcribe("أَمَّا"))
        a = curves(phs, fps=100, lead=0.0)
        closed = (a[:, IDX["jawOpen"]] < 0.04) & (a[:, IDX["mouthPressLeft"]] > 0.25)
        phs2 = nominal(transcribe("أَمَا"))
        b = curves(phs2, fps=100, lead=0.0)
        closed2 = (b[:, IDX["jawOpen"]] < 0.04) & (b[:, IDX["mouthPressLeft"]] > 0.25)
        self.assertGreater(closed.sum(), closed2.sum())

    def test_output_is_mouth_only_and_bounded(self):
        a, _ = text_to_arkit("مَرْحَبًا بِكُمْ.", total_s=1.5)
        self.assertEqual(a.shape[1], 52)
        self.assertTrue((a >= 0).all() and (a <= 1).all())
        mouth = {i for n, i in IDX.items() if n.startswith(("jaw", "mouth", "tongue"))}
        self.assertEqual(float(np.abs(a[:, [i for i in range(52) if i not in mouth]]).max()), 0.0)
        self.assertLess(a[0, IDX["jawOpen"]], 0.05)  # starts at rest


class Timing(unittest.TestCase):
    # Piper/espeak output for "مَرْحَبًا بِكُمْ،" (sample counts at 22050 Hz), as recorded from ar_JO-kareem
    AL = [("^", 1792), ("m", 1024), ("ˈ", 1280), ("a", 1280), ("r", 1792), ("ħ", 2304), ("a", 1024), ("b", 1024),
          ("ˌ", 1280), ("a", 1024), ("n", 1792), (" ", 1280), ("b", 1536), ("i", 768), ("k", 1792), ("ˌ", 1280),
          ("u", 1536), ("m", 1280), (",", 5120), ("$", 1280)]

    def test_espeak_tokens_merge(self):
        spans, total = espeak_spans([("d", 512), ("ʒ", 512), ("a", 512), ("θ", 256), ("θ", 256), ("a", 256),
                                     ("ː", 256)], 512)
        self.assertEqual([s["sym"] for s in spans], ["dʒ", "a", "θ", "aː"])
        self.assertTrue(spans[2]["gem"])
        self.assertAlmostEqual(total, 5.0)

    def test_alignment_is_monotonic_and_complete(self):
        phs = align(transcribe("مَرْحَبًا بِكُمْ،"), self.AL, 22050)
        self.assertEqual([p.sym for p in phs][-1], "_")
        for a, b in zip(phs, phs[1:]):
            self.assertLessEqual(a.t0, a.t1)
            self.assertLessEqual(a.t1, b.t0 + 1e-9)
        self.assertAlmostEqual(phs[0].t0, (1792 + 0) / 22050, places=3)  # 'm' starts after the lead-in
        b = phs[5]
        self.assertEqual(b.sym, "b")
        self.assertGreater(b.t0, 0.3)


if __name__ == "__main__":
    unittest.main()
