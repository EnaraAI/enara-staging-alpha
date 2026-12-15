# Corrupted essays (no hand marking, no model labels): made by script from good long LAILA essays outside the 200-essay test set
# (>= 250 words, final level 2 on all five traits). Each version damages one thing and gets a known lower level on the damaged trait(s);
# the other traits keep the source essay's human levels. Seeded, so the same essays come out on every machine.
#   mech_med   hamza dropped on ~40% of hamza words, taa marbuta -> ha on ~35%, alif maqsura/ya swapped on ~35%, half the punctuation gone
#              -> mechanics 1
#   mech_high  ~90% / 75% / 75%, all punctuation gone, letter slips in ~8% of words                       -> mechanics 0
#   gram_med   one agreement/case/colloquial error in ~35% of sentences                                     -> grammar 1
#   gram_high  one or two such errors in ~85% of sentences                                                  -> grammar 0
#   para_shuffle  paragraphs in random order (>= 3 paragraphs)                                             -> organisation 1
#   sent_shuffle  sentences in random order across the essay                                               -> organisation 0
#   no_conclusion the last paragraph removed (or the last 25% of sentences)                                -> organisation 1
#   offtopic_para a paragraph (~30% of the length) from an essay on another prompt inserted in the middle  -> task 1, organisation 1
#   offtopic_all  the whole text of a good essay on another prompt, under this prompt                      -> task 0 (language traits: that essay's)
#   prompt_copy   the prompt text pasted in, plus the essay's first two sentences                          -> task 0, organisation <= 1
import json, os, random, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import features as F

HAMZA = {'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ؤ': 'و', 'ئ': 'ي'}
SWAPS = [('الذي', 'التي'), ('التي', 'الذي'), ('هذا', 'هذه'), ('هذه', 'هذا'), ('هو', 'هي'), ('هي', 'هو'), ('كان', 'كانت'), ('كانت', 'كان'),
         ('يكون', 'تكون'), ('تكون', 'يكون'), ('ذلك', 'تلك'), ('تلك', 'ذلك'), ('الذين', 'الذي'), ('إن', 'أن'), ('أن', 'إن'), ('لم', 'لن'), ('لن', 'لم')]
COLLOQ_SUB = [('الذي', 'اللي'), ('التي', 'اللي'), ('ليس', 'مش'), ('لماذا', 'ليش'), ('الآن', 'الحين'), ('يريد', 'يبي'), ('كثيرا', 'وايد'), ('هكذا', 'هيك'), ('لأن', 'عشان')]
PUNCT = re.compile(r'[\.،,؛;:!؟\?]')


def mech(text, r, ph, pt, pa, pp, slip=0.0):
    out = []
    for tok in re.split(r'(\s+)', text):
        if not tok.strip(): out.append(tok); continue
        w = tok
        if any(h in w for h in HAMZA) and r.random() < ph: w = ''.join(HAMZA.get(ch, ch) for ch in w)
        if re.search('ة(?=\\W*$)', w) and r.random() < pt: w = re.sub('ة(?=\\W*$)', 'ه', w)
        if re.search('[ىي](?=\\W*$)', w) and r.random() < pa:
            w = re.sub('([ىي])(?=\\W*$)', lambda m: 'ي' if m.group(1) == 'ى' else 'ى', w)
        if slip and r.random() < slip and len(w) > 3:
            i = r.randrange(1, len(w) - 1); w = w[:i] + w[i + 1] + w[i] + w[i + 2:] if i + 1 < len(w) else w
        if pp and r.random() < pp: w = PUNCT.sub('', w)
        out.append(w)
    return ''.join(out)


def gram_sentence(s, r, k):
    ws = s.split(' ')
    for _ in range(k):
        idx = list(range(len(ws))); r.shuffle(idx); done = False
        for i in idx:
            core = ws[i].strip('.,،؛:!؟?')
            pre = 'و' if core.startswith('و') and core[1:] in dict(SWAPS) else ''
            base = core[len(pre):]
            if r.random() < 0.25:
                sub = dict(COLLOQ_SUB).get(base)
                if sub: ws[i] = ws[i].replace(core, pre + sub); done = True; break
            if base in dict(SWAPS): ws[i] = ws[i].replace(core, pre + dict(SWAPS)[base]); done = True; break
            if len(base) > 5 and base.endswith('ون'): ws[i] = ws[i].replace(core, pre + base[:-2] + 'ين'); done = True; break
            if len(base) > 5 and base.startswith('ال') and base.endswith('ين'): ws[i] = ws[i].replace(core, pre + base[:-2] + 'ون'); done = True; break
        if not done: break
    return ' '.join(ws)


def gram(text, r, share, kmax):
    parts = re.split(r'((?<=[\.\!\?؟])\s+|\n+)', text)
    return ''.join(gram_sentence(p, r, r.randint(1, kmax)) if p.strip() and r.random() < share else p for p in parts)


def make(sources, others, seed=C.SEED, per_source=3):
    r = random.Random(seed); out = []
    kinds = ['mech_med', 'mech_high', 'gram_med', 'gram_high', 'para_shuffle', 'sent_shuffle', 'no_conclusion', 'offtopic_para', 'offtopic_all', 'prompt_copy']
    for s in sources:
        P = F.paragraphs(s['text']); y0 = dict(s['y'])
        for kind in r.sample(kinds, per_source):
            y = dict(y0); text = None; damaged = []
            if kind == 'mech_med': text = mech(s['text'], r, 0.4, 0.35, 0.35, 0.5); y['mechanics'] = 1; damaged = ['mechanics']
            elif kind == 'mech_high': text = mech(s['text'], r, 0.9, 0.75, 0.75, 1.0, slip=0.08); y['mechanics'] = 0; damaged = ['mechanics']
            elif kind == 'gram_med': text = gram(s['text'], r, 0.35, 1); y['grammar_accuracy'] = 1; damaged = ['grammar_accuracy']
            elif kind == 'gram_high': text = gram(s['text'], r, 0.85, 2); y['grammar_accuracy'] = 0; damaged = ['grammar_accuracy']
            elif kind == 'para_shuffle':
                if len(P) < 3: continue
                q = P[:]
                while q == P: r.shuffle(q)
                text = '\n'.join(q); y['organisation'] = 1; damaged = ['organisation']
            elif kind == 'sent_shuffle':
                S = F.sentences(s['text']); r.shuffle(S); text = ' '.join(S); y['organisation'] = 0; damaged = ['organisation']
            elif kind == 'no_conclusion':
                if len(P) >= 2: text = '\n'.join(P[:-1])
                else:
                    S = F.sentences(s['text']); text = ' '.join(S[:max(1, int(len(S) * 0.75))])
                y['organisation'] = 1; damaged = ['organisation']
            elif kind == 'offtopic_para':
                o = r.choice([x for x in others if x['prompt_id'] != s['prompt_id']]); ow = o['text'].split()
                n = max(40, int(0.3 * len(s['text'].split()))); st = r.randrange(0, max(1, len(ow) - n)); ins = ' '.join(ow[st:st + n])
                mid = max(1, len(P) // 2); text = '\n'.join(P[:mid] + [ins] + P[mid:])
                y['task_completion'] = 1; y['organisation'] = min(y['organisation'], 1); damaged = ['task_completion', 'organisation']
            elif kind == 'offtopic_all':
                o = r.choice([x for x in sources if x['prompt_id'] != s['prompt_id']]); text = o['text']
                y = dict(o['y']); y['task_completion'] = 0; damaged = ['task_completion']
            elif kind == 'prompt_copy':
                S = F.sentences(s['text']); text = s['prompt'] + '\n' + ' '.join(S[:2])
                y['task_completion'] = 0; y['organisation'] = min(y['organisation'], 1); damaged = ['task_completion', 'organisation']
            out.append({'id': f"{s['id']}~{kind}", 'src': 'corrupt', 'source_id': s['id'], 'kind': kind, 'prompt_id': s['prompt_id'], 'prompt': s['prompt'],
                        'text': text, 'y': y, 'damaged': damaged})
    return out


if __name__ == '__main__':
    laila = C.load_laila(); tr = [x for x in laila if not x['heldout']]
    src = [x for x in tr if len(x['text'].split()) >= 250 and all(x['y'][t] == 2 for t in C.TRAITS)]
    out = make(src, tr)
    json.dump(out, open(sys.argv[1], 'w'), ensure_ascii=False)
    import collections
    print(len(src), 'sources;', len(out), 'corrupted;', dict(collections.Counter(o['kind'] for o in out)))
