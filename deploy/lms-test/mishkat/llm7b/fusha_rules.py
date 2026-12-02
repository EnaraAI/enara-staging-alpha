# Mishkat 7B, round 3 labels (owner's fusha rule, engine-v3c / mapping v2): for Arabic, colloquial words are grammar errors and clear hamza /
# taa marbuta / alif maqsura misspellings are mechanics errors. Short answers: any such error -> that criterion 0. Essays: by the share s of
# sentences with an error of that kind: s < 0.5 -> 2, s < 0.9 -> 1, else 0. The result only CAPS a marker's level (never raises it).
# Spelling check: a word is a misspelling when it is rare or absent in a reference vocabulary of edited MSA text (the restored MOE book
# text) while one of its hamza/taa/alif corrections is common there. The vocabulary is built at run time; no book text is stored here.
import re, collections

COLLOQ = set(('عشان علشان مش مو مب ده دي دول دلوقتي بتاع كتير اوي ازاي إزاي فين ليه كده كدا عايز عاوز اللي اللى مافيش مفيش بقى احنا إحنا '
              'برضو برضه خالص شوية شويه زي ليش ايش إيش وش الحين أبغى ابغى نبغى يبغى تبغى أبي ابي نبي وين زين وايد يصير يصيرون تصير صار '
              'يعني بس هيك هلق شلون شنو چذي كذا_ كذي يمه يبه ترى').split())
AR = re.compile(r'[ء-ي]+')

AMBIG = {'علي', 'على'}   # Ali / ala: never a cap on its own
DEF = ('ال', 'وال', 'فال', 'بال', 'كال', 'لل')
def variants(w):
    out = set()
    if w.endswith('ه') and w.startswith(DEF): out.add(w[:-1] + 'ة')   # ه/ة only on definite words: without ال the ه may be a pronoun (كتابه)
    if w.endswith('ي'): out.add(w[:-1] + 'ى')
    if w.endswith('اء'): out.add(w[:-2] + 'أ')
    for pre in ('', 'ال', 'و', 'وال', 'ب', 'بال', 'ف', 'فال', 'ل', 'لل', 'ك'):
        if w.startswith(pre + 'ا') and len(w) > len(pre) + 2:
            for h in ('أ', 'إ', 'آ'): out.add(pre + h + w[len(pre) + 1:])
    for i, ch in enumerate(w[1:-1], 1):
        if ch == 'ي': out.add(w[:i] + 'ئ' + w[i + 1:])
        if ch == 'و': out.add(w[:i] + 'ؤ' + w[i + 1:])
        if ch == 'ا': out.add(w[:i] + 'أ' + w[i + 1:])
    more = set()
    for v in out:   # two edits (e.g. زايده -> زائدة)
        if v.endswith('ه') and v.startswith(DEF): more.add(v[:-1] + 'ة')
        for i, ch in enumerate(v[1:-1], 1):
            if ch == 'ي': more.add(v[:i] + 'ئ' + v[i + 1:])
    return (out | more) - {w}

class Checker:
    def __init__(self, texts):
        self.c = collections.Counter(w for t in texts for w in AR.findall(re.sub(r'[ً-ْـ]', '', t)))
    def misspelled(self, w):
        if w in AMBIG: return False
        if len(w) > 4 and w[0] in 'وفبل' and self._miss(w[1:]) and self.c.get(w, 0) < 2: return True
        return self._miss(w)
    def _miss(self, w):
        n = self.c.get(w, 0)
        if len(w) < 3: return False
        vs = variants(w)
        init = {v for v in vs if v[:1] in 'أإآ' or v[1:2] in 'أإآ' or v[2:3] in 'أإآ' or v[3:4] in 'أإآ'} if not w.startswith('ا') or True else set()
        init = {v for v in init if v.replace('أ', 'ا').replace('إ', 'ا').replace('آ', 'ا') == w}   # only the initial-alif hamza variants
        best_other = max((self.c.get(v, 0) for v in vs - init), default=0)
        best_init = max((self.c.get(v, 0) for v in init), default=0)
        ok_other = best_other >= 2 if n == 0 else best_other >= max(3, 1.5 * n)
        ok_init = n == 0 and best_init >= 6   # stronger evidence: many verbs correctly start with a plain (wasl) alif
        return ok_other or ok_init

def colloq(w):
    return w in COLLOQ or (len(w) > 3 and w[0] in 'وف' and w[1:] in COLLOQ)

def sentences(t):
    return [s for s in re.split(r'(?<=[.!؟?])\s+|\n+', t.strip()) if s.strip()]

def caps(answer, typ, checker):
    """The highest level allowed for grammar_accuracy and mechanics under the fusha rule, with the reasons found."""
    ss = sentences(answer) or [answer]
    g = [any(colloq(w) for w in AR.findall(s)) for s in ss]
    m = [any(checker.misspelled(w) for w in AR.findall(s)) for s in ss]
    found = {'colloquial': sorted({w for w in AR.findall(answer) if colloq(w)}), 'spelling': sorted({w for w in AR.findall(answer) if checker.misspelled(w)})}
    if typ != 'essay':
        return {'grammar_accuracy': 0 if any(g) else 1, 'mechanics': 0 if any(m) else 1}, found
    lv = lambda f: 2 if sum(f) / len(f) < 0.5 else (1 if sum(f) / len(f) < 0.9 else 0)
    return {'grammar_accuracy': lv(g) if any(g) else 2, 'mechanics': lv(m) if any(m) else 2}, found
