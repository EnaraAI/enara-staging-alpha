# English essay test, scoring (numbers only): Mishkat r3 and Claude against the teachers' marks.
# Paid run started 19 Dec 2026 after a clean dry run (run 50486308474: 300 requests, checksums OK).
# ELLIPSE: four criteria on ENARA's 0-2 scale, mapped from the 1-5 trait scores as in every earlier ENARA ELLIPSE run
# (<=2.5 -> 0, 3-3.5 -> 1, >=4 -> 2; grammar = mean(Grammar, Syntax); vocabulary = mean(Vocabulary, Phraseology); organisation = Cohesion;
# mechanics = Conventions). Human-human = rater 1 vs rater 2, each mapped the same way. ASAP 2.0: holistic 1-6 -> 0-2 (<=2, 3-4, >=5).
# Also Spearman of each model against the raw human score (finer than 3 levels; Mishkat's expected level from its probabilities).
# Usage: python -I compare.py sample.json r3.jsonl claude.jsonl summary.json
import json, sys
from collections import defaultdict
sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))

E3 = lambda v: 0 if v <= 2.5 else (1 if v <= 3.5 else 2)
A3 = lambda v: 0 if v <= 2 else (1 if v <= 4 else 2)


def qwk(a, b, k=3):
    n = len(a)
    if n == 0: return None
    O = [[0] * k for _ in range(k)]
    for x, y in zip(a, b): O[x][y] += 1
    ha = [sum(O[i]) for i in range(k)]; hb = [sum(O[i][j] for i in range(k)) for j in range(k)]
    num = den = 0.0
    for i in range(k):
        for j in range(k):
            w = (i - j) ** 2 / (k - 1) ** 2; num += w * O[i][j]; den += w * ha[i] * hb[j] / n
    return round(1.0 if den == 0 else 1 - num / den, 3)


def rank(v):
    s = sorted(range(len(v)), key=lambda i: v[i]); r = [0.0] * len(v); i = 0
    while i < len(s):
        j = i
        while j + 1 < len(s) and v[s[j + 1]] == v[s[i]]: j += 1
        for k in range(i, j + 1): r[s[k]] = (i + j) / 2
        i = j + 1
    return r


def pearson(x, y):
    n = len(x)
    if n < 3: return None
    mx, my = sum(x) / n, sum(y) / n
    sx = sum((a - mx) ** 2 for a in x) ** .5; sy = sum((b - my) ** 2 for b in y) ** .5
    return None if sx == 0 or sy == 0 else round(sum((a - mx) * (b - my) for a, b in zip(x, y)) / (sx * sy), 3)


spear = lambda x, y: pearson(rank(x), rank(y))


def stats(m, h, raw=None, mexp=None):
    if not m: return {'n': 0}
    s = {'n': len(m), 'exact': round(sum(a == b for a, b in zip(m, h)) / len(m), 3) if m else None, 'qwk': qwk(m, h),
         'model_mean': round(sum(m) / len(m), 3) if m else None, 'human_mean': round(sum(h) / len(h), 3) if h else None,
         'over': round(sum(a > b for a, b in zip(m, h)) / len(m), 3) if m else None, 'under': round(sum(a < b for a, b in zip(m, h)) / len(m), 3) if m else None}
    if raw is not None: s['spearman_raw'] = spear(mexp if mexp is not None else m, raw)
    return s


sample = {x['id']: x for x in json.load(open(sys.argv[1]))}
r3 = {}
for l in open(sys.argv[2]):
    r = json.loads(l); r3[r['id']] = {c['id']: c for c in r['criteria']}
cl, clrows = {}, {}
for l in open(sys.argv[3]):
    r = json.loads(l)
    if 'criteria' in r: cl[r['id']] = {c['id']: c for c in r['criteria']}; clrows[r['id']] = r
if clrows:
    ok = list(clrows.values())
    print('CLAUDE_TOKENS mean in', round(sum(r['in_tok'] for r in ok) / len(ok)), 'mean out', round(sum(r['out_tok'] for r in ok) / len(ok)), 'max out', max(r['out_tok'] for r in ok),
          'stops', sorted({r['stop'] for r in ok}), 'cost/essay', round(sum(r['cost'] for r in ok) / len(ok), 4), 'n', len(ok))
out = {'ellipse': {}, 'asap2': {}}
for st, crits, mp in (('ellipse', ['grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics'], E3), ('asap2', ['overall'], A3)):
    ids = [i for i, x in sample.items() if x['set'] == st]
    both = [i for i in ids if i in r3 and i in cl and all(r3[i][c]['level_index'] is not None and cl[i][c]['level_index'] is not None for c in crits)]
    out[st]['n_sample'] = len(ids); out[st]['n_both'] = len(both)
    allr3 = [i for i in ids if i in r3 and all(r3[i][c]['level_index'] is not None for c in crits)]
    out[st]['n_mishkat'] = len(allr3)
    for c in crits:
        Ha = [mp(sample[i]['human'][c]) for i in allr3]; Ma = [r3[i][c]['level_index'] for i in allr3]
        ea = [sum(k * p for k, p in enumerate(r3[i][c]['probs'])) if r3[i][c].get('probs') else r3[i][c]['level_index'] for i in allr3]
        out[st].setdefault('mishkat_all', {})[c] = {**stats(Ma, Ha, [sample[i]['human'][c] for i in allr3], ea),
                                                      'confusion': [[sum(1 for h, q in zip(Ha, Ma) if h == a and q == b) for b in range(3)] for a in range(3)]}
        if st == 'ellipse':
            R1 = [mp(sample[i]['rater1'][c]) for i in allr3]; R2 = [mp(sample[i]['rater2'][c]) for i in allr3]
            out[st]['mishkat_all'][c]['rater1_vs_rater2_qwk'] = qwk(R1, R2); out[st]['mishkat_all'][c]['vs_single_rater_qwk'] = [qwk(Ma, R1), qwk(Ma, R2)]
            out[st]['mishkat_all'][c]['rater1_vs_rater2_exact'] = round(sum(a == b for a, b in zip(R1, R2)) / len(R1), 3)
        ma = out[st]['mishkat_all'][c]; meda = sorted(sample[i]['words'] for i in allr3)[len(allr3) // 2]
        for name, sel in (('short', [j for j, i in enumerate(allr3) if sample[i]['words'] < meda]), ('long', [j for j, i in enumerate(allr3) if sample[i]['words'] >= meda])):
            ma[f'by_length_{name}'] = {'words_cut': meda, **stats([Ma[j] for j in sel], [Ha[j] for j in sel])}
        if st == 'asap2':
            for pn in sorted({sample[i]['prompt'] for i in allr3}):
                sel = [j for j, i in enumerate(allr3) if sample[i]['prompt'] == pn]
                ma.setdefault('by_prompt', {})[pn] = {'n': len(sel), 'qwk': qwk([Ma[j] for j in sel], [Ha[j] for j in sel]), 'exact': round(sum(Ma[j] == Ha[j] for j in sel) / len(sel), 3)}
        if not both: continue
        H = [mp(sample[i]['human'][c]) for i in both]; raw = [sample[i]['human'][c] for i in both]
        M = [r3[i][c]['level_index'] for i in both]; C = [cl[i][c]['level_index'] for i in both]
        mexp = [sum(k * p for k, p in enumerate(r3[i][c]['probs'])) if r3[i][c].get('probs') else M[j] for j, i in enumerate(both)]
        d = {'mishkat': stats(M, H, raw, mexp), 'claude': stats(C, H, raw), 'mishkat_vs_claude': {'exact': round(sum(a == b for a, b in zip(M, C)) / len(M), 3), 'qwk': qwk(M, C)}}
        if st == 'ellipse':
            R1 = [mp(sample[i]['rater1'][c]) for i in both]; R2 = [mp(sample[i]['rater2'][c]) for i in both]
            d['rater1_vs_rater2'] = {'exact': round(sum(a == b for a, b in zip(R1, R2)) / len(R1), 3), 'qwk': qwk(R1, R2),
                                     'spearman_raw': spear([sample[i]['rater1'][c] for i in both], [sample[i]['rater2'][c] for i in both])}
            d['mishkat_vs_single_rater_qwk'] = [qwk(M, R1), qwk(M, R2)]; d['claude_vs_single_rater_qwk'] = [qwk(C, R1), qwk(C, R2)]
        # by length (median split): where does each model go wrong?
        med = sorted(sample[i]['words'] for i in both)[len(both) // 2]
        for name, sel in (('short', [j for j, i in enumerate(both) if sample[i]['words'] < med]), ('long', [j for j, i in enumerate(both) if sample[i]['words'] >= med])):
            d[f'by_length_{name}'] = {'words_cut': med, 'mishkat': stats([M[j] for j in sel], [H[j] for j in sel]), 'claude': stats([C[j] for j in sel], [H[j] for j in sel])}
        if st == 'asap2':
            for pn in sorted({sample[i]['prompt'] for i in both}):
                sel = [j for j, i in enumerate(both) if sample[i]['prompt'] == pn]
                d.setdefault('by_prompt', {})[pn] = {'n': len(sel), 'mishkat_qwk': qwk([M[j] for j in sel], [H[j] for j in sel]), 'claude_qwk': qwk([C[j] for j in sel], [H[j] for j in sel])}
        # confusion matrices (rows human 0-2, cols model 0-2)
        cm = lambda P: [[sum(1 for h, p in zip(H, P) if h == a and p == b) for b in range(3)] for a in range(3)]
        d['confusion_mishkat'] = cm(M); d['confusion_claude'] = cm(C)
        out[st][c] = d
json.dump(out, open(sys.argv[4], 'w'), indent=1)
for st in out:
    print(st, 'n_both', out[st]['n_both'], 'n_mishkat', out[st]['n_mishkat'], 'of', out[st]['n_sample'])
    for c, d in out[st]['mishkat_all'].items():
        print(f"  MISHKAT_ALL {c:17s} " + json.dumps({k: v for k, v in d.items() if k != 'confusion'}) + ' confusion ' + json.dumps(d['confusion']))
    for c, d in out[st].items():
        if not isinstance(d, dict) or c == 'mishkat_all': continue
        hh = d.get('rater1_vs_rater2', {})
        print(f"  {c:17s} mishkat ex {d['mishkat']['exact']} qwk {d['mishkat']['qwk']} rho {d['mishkat']['spearman_raw']} mean {d['mishkat']['model_mean']} | "
              f"claude ex {d['claude']['exact']} qwk {d['claude']['qwk']} rho {d['claude']['spearman_raw']} mean {d['claude']['model_mean']} | human mean {d['mishkat']['human_mean']} | "
              f"r1vr2 ex {hh.get('exact')} qwk {hh.get('qwk')}")
