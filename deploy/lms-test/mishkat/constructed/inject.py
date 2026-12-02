# Mishkat retrain (owner go, 1 Dec 2026; docs/tutor/MISHKAT_RETRAIN_PLAN.md step 1): known errors injected into clean Modern Standard
# Arabic answers by CODE, and labels computed from the injected errors by the written mapping below (never a model's opinion).
# Constructed data: no learner wrote it. Usage: python inject.py clean-ar.json outdir
import json, random, re, sys, hashlib

SEED = 20261201
PUNCT = '،.؟!؛:'
SENT_RE = re.compile(r'(?<=[.!?؟])\s+')
ARABIC_DIAC = re.compile(r'[ً-ْـ]')

# ------------------------------------------------------------------ the mapping (labels from injected errors)
MECH_KINDS = {'hamza', 'taa', 'alif', 'punct'}
GRAM_KINDS = {'irab', 'gender', 'colloquial'}
SHORT_THRESHOLD = 1 / 6  # short answers: errors per word at which the answer becomes "hard to read / understand" (rubric 0/1)

# Mapping v2 (owner, 1 Dec 2026 evening: "toward the rubric wording", calibrated on LAILA; see data/mishkat-constructed/laila-calibration.json):
# essays, both criteria, by the share s of sentences with an error of that kind: s < 0.5 -> 2 (most sentences correct), s < 0.9 -> 1
# (many errors), s >= 0.9 -> 0 (errors in most sentences). Short answers: any error of that kind -> 0 (owner, 1 Dec 2026; this replaces
# the 23 Nov colloquial exception for short answers).
ESSAY_T1, ESSAY_T2 = 0.5, 0.9

def essay_label(n_sent, errs):
    """errs: list of (kind, sentence index). Essay mechanics/grammar on 0-2 by the share of sentences with an error of that kind."""
    out = {}
    for crit, kinds in (('mechanics', MECH_KINDS), ('grammar_accuracy', GRAM_KINDS)):
        share = len({s for k, s in errs if k in kinds}) / max(1, n_sent)
        out[crit] = 2 if share < ESSAY_T1 else 1 if share < ESSAY_T2 else 0
    return out

def short_label(n_words, errs):
    """Short answers 0/1: any error of that kind -> 0. The finer internal target: 1 clean; 0.45 for one error, 0.1 less per extra error."""
    lab, tgt = {}, {}
    for crit, kinds in (('mechanics', MECH_KINDS), ('grammar_accuracy', GRAM_KINDS)):
        n = sum(1 for k, _ in errs if k in kinds)
        lab[crit] = 0 if n else 1
        tgt[crit] = 1.0 if n == 0 else round(max(0.0, 0.45 - 0.1 * (n - 1)), 4)
    return lab, tgt

def relabel(rows):
    """Labels from each row's recorded errors under the current mapping (the injected text is unchanged)."""
    clean = {r['cleanId']: r for r in rows if r.get('plan') == 'clean'}
    for r in rows:
        if not isinstance(r.get('errors'), list): continue
        errs = [(e['kind'], e['sentence']) for e in r['errors']]
        if r['type'] == 'essay': r['label'] = essay_label(len(sentences(clean[r['cleanId']]['answer'])), errs); r['target'] = None
        else: r['label'], r['target'] = short_label(len(clean[r['cleanId']]['answer'].split()), errs)
        r['mapping'] = 'v2'
    return rows

# ------------------------------------------------------------------ injectors (each changes one token of one sentence)
def core(tok):
    """(prefix punct, word, suffix punct)"""
    m = re.match(r'^([' + PUNCT + r'"«(]*)(.*?)([' + PUNCT + r'"»)]*)$', tok, re.S)
    return m.group(1), m.group(2), m.group(3)

HAMZA = [('أ', 'ا'), ('إ', 'ا'), ('آ', 'ا'), ('ؤ', 'و'), ('ئ', 'ي')]
def inj_hamza(w, rng):
    opts = [(a, b) for a, b in HAMZA if a in w]
    if opts:
        a, b = rng.choice(opts); i = rng.choice([m.start() for m in re.finditer(a, w)]); return w[:i] + b + w[i + 1:]
    if len(w) >= 4 and w.endswith('اء'): return w[:-1]  # سماء -> سما
    return None
def inj_taa(w, rng):
    return w[:-1] + 'ه' if len(w) >= 3 and w.endswith('ة') else None
ALIF_YA = {'في': 'فى', 'الذي': 'الذى', 'التي': 'التى', 'لكي': 'لكى', 'كي': 'كى', 'إلي': None}
def inj_alif(w, rng):
    if len(w) >= 2 and w.endswith('ى'): return w[:-1] + 'ي'
    return ALIF_YA.get(w)
def inj_irab(w, rng):
    b = ARABIC_DIAC.sub('', w)
    if len(b) >= 4 and (w.endswith('ًا') or w.endswith('اً')) and not b.endswith('ءا'): return b[:-1]   # كتابًا -> كتاب
    stem = b[2:-2]  # sound masculine plural participles only: ال + م... + ون/ين (المعلمون <-> المعلمين), stem of 4+ letters
    if b.startswith('ال') and len(stem) >= 4 and stem[0] == 'م' and b.endswith('ون'): return b[:-2] + 'ين'
    if b.startswith('ال') and len(stem) >= 4 and stem[0] == 'م' and b.endswith('ين') and not b.endswith('يين'): return b[:-2] + 'ون'
    return None
COLLOQ = {'لماذا': 'ليش', 'ماذا': 'ايش', 'هذا': 'ده', 'هذه': 'دي', 'الآن': 'الحين', 'أريد': 'أبغى', 'نريد': 'نبغى', 'يريد': 'يبغى',
          'ليس': 'مو', 'لأن': 'عشان', 'لكن': 'بس', 'أين': 'وين', 'سوف': 'راح', 'يجب': 'لازم', 'فقط': 'بس', 'جيد': 'زين', 'نذهب': 'نروح',
          'يذهب': 'يروح', 'ذهبنا': 'رحنا', 'الذي': 'اللي', 'التي': 'اللي', 'الذين': 'اللي', 'هكذا': 'كذا', 'أيضًا': 'كمان', 'أيضا': 'كمان',
          'كثيرًا': 'وايد', 'كثيرا': 'وايد', 'نشاهد': 'نشوف', 'شاهدنا': 'شفنا', 'رأينا': 'شفنا', 'جدًا': 'مرة', 'جدا': 'مرة', 'لا يوجد': 'مافي',
          'نستطيع': 'نقدر', 'يستطيع': 'يقدر', 'تستطيع': 'تقدر', 'هناك': 'فيه', 'شيء': 'شي', 'جميل': 'حلو', 'جميلة': 'حلوة',
          'نحن': 'احنا', 'نعم': 'ايوه', 'الماء': 'الموية', 'كيف': 'شلون', 'ننظف': 'ننضف', 'نغلق': 'نسكر', 'يغلق': 'يسكر', 'أعطى': 'عطى'}

FEM_ADJ = set('كبيرة صغيرة جميلة جديدة كثيرة قليلة مهمة مفيدة عظيمة سريعة طويلة قصيرة واضحة صحيحة سليمة نظيفة قوية ضعيفة كاملة جيدة رائعة ممتعة'.split())
def is_fem_adj(w):
    b = w[2:] if w.startswith('ال') else w
    return not w.startswith('و') and not w.startswith('لل') and ((len(b) >= 4 and b.endswith('ية')) or b in FEM_ADJ)

def sentences(text): return [s for s in SENT_RE.split(text.strip()) if s]

def apply(ss, kind, rng, used, busy=()):
    """One error of `kind` into the sentence list `ss` (changed in place; the original sentence split is kept, so a dropped full stop
    does not shift the sentence numbers). Prefers sentences not in `busy`. Returns the sentence index or None."""
    cand = []
    for si, s in enumerate(ss):
        toks = s.split(' ')
        if kind == 'punct':
            if (si, 'P') not in used and s.endswith('.'): cand.append((si, 'drop_stop', None))
            continue
        if kind == 'gender':
            for ti in range(len(toks) - 1):
                p1, w1, s1 = core(toks[ti]); p2, w2, s2 = core(toks[ti + 1])
                if (si, ti + 1) in used or (si, ti) in used or s1: continue
                if len(w1) >= 3 and w1.endswith('ة') and w1.startswith('ال') == w2.startswith('ال') and is_fem_adj(w2):
                    cand.append((si, 'gender', ti + 1))
                # demonstrative / relative pronoun that no longer agrees with its noun
                if (si, ti) not in used and (si, ti + 1) not in used and not s1 and w1 in ('هذه', 'هذا') and w2.startswith('ال') and (w2.endswith('ة') == (w1 == 'هذه')):
                    cand.append((si, 'swap', ti))
                if (si, ti + 1) not in used and w2 in ('التي', 'الذي') and len(w1) >= 3 and (w1.endswith('ة') == (w2 == 'التي')):
                    cand.append((si, 'swap', ti + 1))
            continue
        if kind == 'colloquial':
            for ti, t in enumerate(toks):
                p, w, sfx = core(t)
                if (si, ti) not in used and (si, ti - 1) not in used and COLLOQ.get(w): cand.append((si, 'colloq', ti))  # not after a swapped هذا/هذه
            continue
        if kind == 'irab':  # a verb after a particle loses its mood: أن يذهبوا -> أن يذهبون
            for ti in range(len(toks) - 1):
                p1, w1, s1 = core(toks[ti]); p2, w2, s2 = core(toks[ti + 1])
                if (si, ti + 1) not in used and not s1 and w1 in ('أن', 'لن', 'كي', 'لكي', 'لم', 'حتى', 'ألا', 'لئلا') and len(w2) >= 4 and w2.endswith('وا') and w2[0] in 'يتن':
                    cand.append((si, 'mood', ti + 1))
        fn = INJ[kind]
        for ti, t in enumerate(toks):
            p, w, sfx = core(t)
            if (si, ti) not in used and w and fn(w, random.Random(0)) is not None: cand.append((si, kind, ti))
    if not cand: return None
    free = [c for c in cand if c[0] not in busy]
    si, how, ti = rng.choice(free or cand); toks = ss[si].split(' ')
    if how == 'drop_stop': ss[si] = ss[si][:-1]; used.add((si, 'P'))
    elif how == 'drop_comma': toks[ti] = toks[ti][:-1]; ss[si] = ' '.join(toks); used.add((si, ti))
    else:
        p, w, sfx = core(toks[ti])
        SWAP = {'هذه': 'هذا', 'هذا': 'هذه', 'التي': 'الذي', 'الذي': 'التي'}
        nw = w[:-1] if how == 'gender' else SWAP[w] if how == 'swap' else w[:-1] + 'ن' if how == 'mood' else COLLOQ[w] if how == 'colloq' else INJ[how](w, rng)
        toks[ti] = p + nw + sfx; ss[si] = ' '.join(toks); used.add((si, ti))
    return si

INJ = {'hamza': inj_hamza, 'taa': inj_taa, 'alif': inj_alif, 'irab': inj_irab}

# Variant plans: per clean answer, 4 of these. Essays: the share of sentences that get an error (mech_heavy: two per sentence). Short
# answers: errors per word. Chosen so that the labels cover every level.
PLANS_ESSAY = [('mech', 0.2), ('mech', 0.5), ('gram', 0.4), ('mixed', 0.5), ('mech_heavy', 1.0), ('gram', 0.8), ('mixed', 1.0)]
PLANS_SHORT = [('mech', 0.07), ('gram', 0.07), ('mech', 0.2), ('gram', 0.2), ('mixed', 0.25), ('mech_heavy', 0.3), ('gram_heavy', 0.3), ('colloq', 0.05)]
KINDS = {'gram_all': ['irab', 'gender', 'colloquial'], 'mech': ['hamza', 'taa', 'alif', 'punct'], 'mech_heavy': ['hamza', 'taa', 'alif', 'punct'], 'gram': ['irab', 'gender', 'colloquial'], 'gram_heavy': ['irab', 'gender', 'colloquial'],
         'mixed': ['hamza', 'taa', 'alif', 'punct', 'irab', 'gender', 'colloquial'], 'colloq': ['colloquial']}

def variant(rec, plan, rng):
    ss = sentences(rec['answer']); typ = rec['type']; name, amount = plan; nw = len(rec['answer'].split())
    n_target = max(1, round(amount * len(ss))) * (2 if name in ('mech_heavy', 'gram_all') else 1) if typ == 'essay' else max(1, round(amount * nw))
    used, errs, tries = set(), [], 0
    while len(errs) < n_target and tries < n_target * (40 if name == 'gram_all' else 12):
        tries += 1; kind = rng.choice(KINDS[name])
        busy = set() if name == 'mech_heavy' else {s for _, s in errs}
        if name == 'gram_all' and len({s for _, s in errs}) >= len(ss): busy = set()
        si = apply(ss, kind, rng, used, busy)
        if si is not None: errs.append((kind, si))
    if not errs: return None
    if typ == 'essay': lab = essay_label(len(ss), errs); tgt = None
    else: lab, tgt = short_label(nw, errs)
    return {'answer': ' '.join(ss), 'errors': [{'kind': k, 'sentence': s} for k, s in errs], 'label': lab, 'target': tgt, 'plan': name}

def clean_label(rec):
    if rec['type'] == 'essay': return {'grammar_accuracy': 2, 'mechanics': 2}, None
    return {'grammar_accuracy': 1, 'mechanics': 1}, {'grammar_accuracy': 1.0, 'mechanics': 1.0}

def is_holdout(rec):
    """25 clean answers (and their variants) held out of training: a fixed hash of the id."""
    return int(hashlib.sha1(rec['id'].encode()).hexdigest(), 16) % 1000 < HOLD_PERMILLE[0]
HOLD_PERMILLE = [0]

def build(clean, n_hold=30, per=4):
    # choose the held-out clean answers by hash order: n_hold, half essays, half short answers
    order = sorted(clean, key=lambda r: hashlib.sha1(r['id'].encode()).hexdigest())
    hold = [r for r in order if r['type'] == 'essay'][: n_hold // 2 + n_hold % 2] + [r for r in order if r['type'] == 'short_answer'][: n_hold // 2]
    hold_ids = {r['id'] for r in hold}
    rng = random.Random(SEED); train, holdout = [], []
    for rec in clean:
        plans = PLANS_ESSAY if rec['type'] == 'essay' else PLANS_SHORT
        lab, tgt = clean_label(rec)
        base = {k: rec[k] for k in ('id', 'lang', 'type', 'subject', 'grade', 'stem')}
        rows = [{**base, 'id': rec['id'] + '-v0', 'cleanId': rec['id'], 'answer': rec['answer'], 'errors': [], 'label': lab, 'target': tgt, 'plan': 'clean'}]
        heavy = ('mech_heavy', 1.0) if rec['type'] == 'essay' else ('gram_heavy', 0.3)  # every answer gets one heavy variant
        chosen = [heavy] + rng.sample([p_ for p_ in plans if p_ != heavy], per - 1)
        for vi, plan in enumerate(chosen):
            v = variant(rec, plan, rng)
            if v and v['answer'] != rec['answer']: rows.append({**base, 'id': f"{rec['id']}-v{vi + 1}", 'cleanId': rec['id'], **v})
        for r in rows: r.update({'source': 'constructed', 'note': 'constructed: clean base by DeepSeek, errors injected by code, label from the written mapping'})
        (holdout if rec['id'] in hold_ids else train).extend(rows)
    return train, holdout

if __name__ == '__main__':
    clean = json.load(open(sys.argv[1])); out = sys.argv[2]
    import os; os.makedirs(out, exist_ok=True)
    train, holdout = build(clean)
    json.dump(train, open(f'{out}/constructed-ar.json', 'w'), ensure_ascii=False, indent=1)
    json.dump(holdout, open(f'{out}/holdout-ar.json', 'w'), ensure_ascii=False, indent=1)
    from collections import Counter
    def spread(rows):
        c = Counter()
        for r in rows:
            for k, v in r['label'].items(): c[(r['type'], k, v)] += 1
        return {f'{t}/{k}={v}': n for (t, k, v), n in sorted(c.items())}
    print(json.dumps({'clean': len(clean), 'train': len(train), 'holdout': len(holdout), 'holdoutInjected': sum(1 for r in holdout if r['errors']),
                      'trainSpread': spread(train), 'holdoutSpread': spread(holdout),
                      'errorKinds': Counter(e['kind'] for r in train + holdout for e in r['errors'])}, ensure_ascii=False, indent=1))
