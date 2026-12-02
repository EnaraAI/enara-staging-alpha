"""Diacritised Fusha text -> phonemes. ENARA's own rules (written from Arabic phonology; no third-party rule code).

Covers: the three short vowels, long vowels (ا/و/ي/ى as matres lectionis, dagger alif), sukun, shadda (gemination),
tanwin (vowel + n), the definite article with sun letters (assimilation) and moon letters, hamzat al-wasl
(silent in connected speech, ʔ + vowel after a pause), wāw al-jamāʿa's silent alif, diphthongs (aw, aj),
tā' marbūṭa (t, or h in pausal form), emphasis spread (pharyngealisation of vowels next to ص ض ط ظ inside the
word, blocked to the right by i/iː/j/ʃ). Input must be diacritised; letters without a vowel sign get none.
"""
from dataclasses import dataclass, field

FATHA, DAMMA, KASRA, SUKUN, SHADDA = "َ", "ُ", "ِ", "ْ", "ّ"
FATHATAN, DAMMATAN, KASRATAN = "ً", "ٌ", "ٍ"
DAGGER_ALIF, TATWEEL = "ٰ", "ـ"
DIACRITICS = {FATHA, DAMMA, KASRA, SUKUN, SHADDA, FATHATAN, DAMMATAN, KASRATAN, DAGGER_ALIF}
SHORT = {FATHA: "a", DAMMA: "u", KASRA: "i"}
TANWIN = {FATHATAN: "a", DAMMATAN: "u", KASRATAN: "i"}
PAUSE_PUNCT = set("،,.؟?!؛;:")

CONSONANTS = {
    "ب": "b", "ت": "t", "ث": "θ", "ج": "dʒ", "ح": "ħ", "خ": "x", "د": "d", "ذ": "ð", "ر": "r", "ز": "z",
    "س": "s", "ش": "ʃ", "ص": "sˤ", "ض": "dˤ", "ط": "tˤ", "ظ": "ðˤ", "ع": "ʕ", "غ": "ɣ", "ف": "f", "ق": "q",
    "ك": "k", "ل": "l", "م": "m", "ن": "n", "ه": "h", "و": "w", "ي": "j",
    "ء": "ʔ", "أ": "ʔ", "إ": "ʔ", "ؤ": "ʔ", "ئ": "ʔ",
}
SUN_LETTERS = set("تثدذرزسشصضطظلن")
EMPHATIC = {"sˤ", "dˤ", "tˤ", "ðˤ"}
SPREAD_BLOCKERS = {"i", "iː", "j", "ʃ"}
ALIF, ALIF_MADDA, ALIF_WASLA, ALIF_MAQSURA, TA_MARBUTA = "ا", "آ", "ٱ", "ى", "ة"


@dataclass
class Ph:
    sym: str               # IPA-like symbol; vowels a i u (+ ː), "_" = pause
    kind: str              # "C", "V" or "P"
    word: int = -1
    gem: bool = False      # shadda / assimilated sun letter
    emph: bool = False     # vowel coloured by an emphatic consonant (emphasis spread)
    glide: bool = False    # w / j as the second half of a diphthong
    src: str = ""          # the letter it came from
    t0: float = 0.0
    t1: float = 0.0
    extra: dict = field(default_factory=dict)

    @property
    def long(self):
        return self.sym.endswith("ː")

    @property
    def base(self):
        return self.sym.rstrip("ː")


def _units(word):
    """[(letter, set_of_diacritics)]; tatweel dropped."""
    out = []
    for ch in word:
        if ch == TATWEEL:
            continue
        if ch in DIACRITICS:
            if out:
                out[-1][1].append(ch)
            continue
        out.append((ch, []))
    return out


def _tokens(text):
    """Words with a pause flag after them (punctuation)."""
    toks = []
    for raw in text.split():
        w = raw
        pause = False
        while w and w[-1] in PAUSE_PUNCT:
            w, pause = w[:-1], True
        lead = False
        while w and w[0] in PAUSE_PUNCT:
            w, lead = w[1:], True
        if lead and toks:
            toks[-1] = (toks[-1][0], True)
        if w:
            toks.append((w, pause))
        elif pause and toks:
            toks[-1] = (toks[-1][0], True)
    return toks


def _is_article(units, i):
    """Undiacritised alif followed by lam that has sukun or precedes a shadda'd sun letter = definite article."""
    if i + 1 >= len(units) or units[i + 1][0] != "ل":
        return False
    if units[i][1]:
        return False
    lam_d = units[i + 1][1]
    if SUKUN in lam_d:
        return True
    if i + 2 < len(units) and units[i + 2][0] in SUN_LETTERS and SHADDA in units[i + 2][1] and not lam_d:
        return True
    return False


def transcribe(text, pausal=False):
    """Diacritised text -> list[Ph]. pausal=True applies waqf (drop final short vowel / tanwin, ة -> h) before
    pauses; Piper/espeak does not, so the default keeps the full forms to match the audio."""
    toks = _tokens(text)
    out = []
    after_pause = True  # utterance start counts as after a pause
    for wi, (word, pause) in enumerate(toks):
        units = _units(word)
        n = len(units)
        skip_lam = False
        gem_next = False
        for i, (ch, d) in enumerate(units):
            last = i == n - 1
            prev = out[-1] if out and out[-1].word == wi else None

            def vowel(sym):
                out.append(Ph(sym, "V", wi, src=ch))

            def lengthen():
                if out and out[-1].kind == "V" and not out[-1].long:
                    out[-1].sym += "ː"
                    return True
                return False

            def short_and_tanwin():
                for dd in d:
                    if dd in SHORT:
                        vowel(SHORT[dd])
                    elif dd in TANWIN:
                        vowel(TANWIN[dd])
                        out.append(Ph("n", "C", wi, src="tanwin"))
                    elif dd == DAGGER_ALIF:
                        if not lengthen():
                            vowel("aː")

            if ch in (ALIF, ALIF_WASLA):
                if i == 0 and (ch == ALIF_WASLA or not d):
                    if after_pause:  # hamzat al-wasl pronounced after a pause
                        out.append(Ph("ʔ", "C", wi, src=ch))
                        v = SHORT.get(next((x for x in d if x in SHORT), ""), None)
                        if v is None:
                            v = "a" if (n > 1 and units[1][0] == "ل") else "i"
                        vowel(v)
                    if _is_article(units, i):
                        skip_lam = units[i + 2][0] in SUN_LETTERS if i + 2 < n else False
                    continue
                if _is_article(units, i):  # بِالْ وَالْ فَالْ كَالْ
                    skip_lam = units[i + 2][0] in SUN_LETTERS if i + 2 < n else False
                    continue
                if d and any(x in SHORT or x in TANWIN for x in d):  # alif carrying a vowel = hamza seat
                    out.append(Ph("ʔ", "C", wi, src=ch))
                    short_and_tanwin()
                    continue
                if prev is not None and prev.src == "tanwin":  # بًا: the alif only carries fathatan
                    continue
                if last and prev is not None and prev.sym == "w" and prev.kind == "C" and i >= 1 and not units[i - 1][1]:
                    continue  # wāw al-jamāʿa: كَتَبُوا
                if prev is not None and prev.kind == "V" and prev.sym == "uː" and last:
                    continue  # كَتَبُوا written with damma before waw
                if not lengthen():
                    vowel("aː")
                continue
            if ch == ALIF_MADDA:
                out.append(Ph("ʔ", "C", wi, src=ch))
                vowel("aː")
                continue
            if ch == ALIF_MAQSURA:
                if prev is not None and prev.kind == "V" and prev.sym == "i":
                    lengthen()
                elif not lengthen():
                    vowel("aː")
                short_and_tanwin()
                continue
            if ch == TA_MARBUTA:
                has_v = any(x in SHORT or x in TANWIN for x in d)
                if (pausal and pause and last) or not has_v:
                    out.append(Ph("h", "C", wi, src=ch))
                    if not (pausal and pause and last):
                        short_and_tanwin()
                    continue
                out.append(Ph("t", "C", wi, src=ch))
                short_and_tanwin()
                continue
            if ch in ("و", "ي") and not d:
                long_v = "u" if ch == "و" else "i"
                if prev is not None and prev.kind == "V" and prev.sym == long_v:
                    lengthen()
                    continue
                if prev is not None and prev.kind == "V" and prev.base == "a":  # diphthong aw / aj
                    out.append(Ph(CONSONANTS[ch], "C", wi, glide=True, src=ch))
                    continue
            if ch in ("و", "ي") and SUKUN in d and prev is not None and prev.kind == "V" and prev.base == "a":
                out.append(Ph(CONSONANTS[ch], "C", wi, glide=True, src=ch))
                continue
            if ch == "ل" and skip_lam:
                skip_lam = False
                gem_next = True
                continue
            if ch in CONSONANTS:
                ph = Ph(CONSONANTS[ch], "C", wi, gem=(SHADDA in d) or gem_next, src=ch)
                gem_next = False
                out.append(ph)
                short_and_tanwin()
                continue
            # anything else (Latin, digits, unknown marks) is ignored
        # pausal form: drop the final short vowel / tanwin before a pause
        if pausal and pause and out and out[-1].word == wi:
            if out[-1].src == "tanwin":  # vowel + n
                out.pop()
                v = out.pop()
                if v.base == "a":
                    out.append(Ph("aː", "V", wi, src=v.src))  # -an -> -aa in waqf
            elif out[-1].kind == "V" and not out[-1].long:
                out.pop()
        if pause:
            out.append(Ph("_", "P", wi, src="pause"))
        after_pause = pause
    _emphasis_spread(out)
    return out


def _emphasis_spread(phs):
    for k, p in enumerate(phs):
        if p.sym not in EMPHATIC:
            continue
        j = k - 1
        while j >= 0 and phs[j].word == p.word:
            if phs[j].kind == "V":
                phs[j].emph = True
            j -= 1
        j = k + 1
        while j < len(phs) and phs[j].word == p.word:
            if phs[j].sym in SPREAD_BLOCKERS or phs[j].base in SPREAD_BLOCKERS:
                break
            if phs[j].kind == "V":
                phs[j].emph = True
            j += 1


def to_string(phs):
    s = []
    for p in phs:
        s.append(p.sym + ("ː" if p.gem else "") + ("ˤ" if p.emph and p.kind == "V" else ""))
    return " ".join(s)
