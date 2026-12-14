# Threshold choice for semantic_similarity with one score per pair:  score = excess + MW * margin + k * rareExcess  (k in K), raised when
# score >= t and both answers have at least m words. Per language and per minimum length m:
#   - t is chosen on "dev" questions as the lowest value that flags at most the target share of innocent students
#     (high: none, medium: 0.2%, low: 1%) and at most the same share of "third-party" pairs (a copy with an uninvolved classmate);
#   - the rule is then reported on "test" questions: innocent students flagged (with a 95% upper bound), copies caught per level.
# Innocent pairs that are near-verbatim in the real corpora (word 3-gram overlap >= 0.9 and 12+ words, outside our own simulated
# classes) are reported apart: identical typos show these are real copying in the source datasets, so they are neither counted as
# false alarms nor as catches. Their number is printed so the reader can judge.
# Length bands: a pair belongs to the band of its shorter answer (8-14 words, 15-39, 40+); each band gets its own threshold and
# its own innocent-student count (students with at least one pair in that band).
# Optional second opinion (judge_pairs.mjs): innocent pairs DeepSeek judged "copied" (and, with JUDGE_DROP=copied,same_source, also
# "same_source") are set apart like the near-verbatim ones and reported separately.
# Also printed: "high+25%", the threshold set 25% above the highest innocent score on dev (a safety margin, still dev only).
# Usage: python3 sweep_score.py <pairs.json> <out.json> [<verdicts.json> <judge_labels.json>]
import json, sys, os
import numpy as np

d = json.load(open(sys.argv[1])); OUT = sys.argv[2]
LEVELS = ['light', 'paraphrase', 'heavy', 'blend']
TARGETS = {'high': 0.0, 'medium': 0.002, 'low': 0.01}
K = [float(x) for x in os.environ.get('AC_K', '0,0.25,0.5').split(',')]
MW = float(os.environ.get('AC_MW', '1'))
BANDS = [(8, 15), (15, 40), (40, 10**6)]
import os
DROP = set(os.environ.get('JUDGE_DROP', 'copied').split(','))

def arr(rows, pos=False):
    a = {k: np.array([r[i] for r in rows]) for k, i in [('cls', 0), ('lang', 1), ('kind', 2), ('split', 3), ('w', 7), ('a', 8), ('b', 9)]}
    ci = {c: i for i, c in enumerate(d['columns'])}
    for k, c in [('cos', 'cos'), ('ex', 'excess'), ('lex', 'lex'), ('rare', 'rare'), ('rex', 'rareExcess'), ('margin', 'margin')]: a[k] = np.array([r[ci[c]] for r in rows], dtype=np.float64)
    if pos: a['level'] = np.array([r[len(d['columns'])] for r in rows])
    a['real'] = (a['lex'] >= 0.9) & (a['w'] >= 12) & ~np.char.startswith(a['cls'].astype(str), 'msim')
    return a
I, T, P = arr(d['innocent']), arr(d['third']), arr(d['positives'], True)
I['judged'] = np.zeros(len(I['a']), dtype=bool)
if len(sys.argv) > 4:
    V = {v['id']: v['verdict'] for v in json.load(open(sys.argv[3]))['verdicts']}
    L = json.load(open(sys.argv[4]))
    bad = {tuple(sorted(l['pair'])) for i, l in L.items() if l['set'] == 'raised' and V.get(i) in DROP}
    I['judged'] = np.array([tuple(sorted((a, b))) in bad for a, b in zip(I['a'], I['b'])])
    print('innocent pairs set apart by the second opinion:', int(I['judged'].sum()), 'of', sum(1 for l in L.values() if l['set'] == 'raised'), 'judged', flush=True)
I['real'] = I['real'] | I['judged']
ids = {x: i for i, x in enumerate(sorted(set(I['a'].tolist()) | set(I['b'].tolist())))}
I['ai'] = np.array([ids[x] for x in I['a']]); I['bi'] = np.array([ids[x] for x in I['b']])

def upper(k, n, z=1.96):
    if n == 0: return float('nan')
    if k == 0: return 1 - 0.025 ** (1 / n)
    p = k / n; den = 1 + z * z / n; c = p + z * z / (2 * n); h = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5)
    return (c + h) / den

def score(A, k): return A['ex'] + MW * A['margin'] + k * A['rex']

def students_flagged(mask_all, hit):
    n = len(np.unique(np.concatenate([I['ai'][mask_all], I['bi'][mask_all]])))
    f = len(np.unique(np.concatenate([I['ai'][hit], I['bi'][hit]]))) if hit.any() else 0
    return f, n

def band(A, m): return (A['w'] >= m[0]) & (A['w'] < m[1])

def evaluate(lang, split, m, k, t):
    mi = (I['lang'] == lang) & (I['split'] == split) & ~I['real'] & band(I, m)
    si = score(I, k)
    hi = mi & (si >= t)
    f, n = students_flagged(mi, hi)
    mt = (T['lang'] == lang) & (T['split'] == split) & band(T, m)
    ht = mt & (score(T, k) >= t)
    mp = (P['lang'] == lang) & (P['split'] == split) & band(P, m)
    hp = mp & (score(P, k) >= t)
    realm = (I['lang'] == lang) & (I['split'] == split) & I['real'] & band(I, m)
    return {'innocentStudents': [f, n], 'innocentPairs': [int(hi.sum()), int(mi.sum())], 'third': [int(ht.sum()), int(mt.sum())],
            'caught': {l: [int((hp & (P['level'] == l)).sum()), int((mp & (P['level'] == l)).sum())] for l in LEVELS},
            'realCopyingInCorpusRaised': [int((realm & (si >= t)).sum()), int(realm.sum())],
            'kinds': {kd: [int((hi & (I['kind'] == kd)).sum()), int((mi & (I['kind'] == kd)).sum())] for kd in ['short', 'essay']}}

out = {'embedding': d.get('embedding'), 'rules': []}
for lang in ['ar', 'en']:
    for m in BANDS:
        for k in K:
            mi = (I['lang'] == lang) & (I['split'] == 'dev') & ~I['real'] & band(I, m)
            si = score(I, k)
            cand = np.unique(np.round(si[mi], 4))
            cand = np.append(np.sort(cand), cand.max() + 1)
            levels = list(TARGETS.items()) + [('high+25%', None)]
            for lvl, tgt in levels:
                if tgt is None:  # the dev rule for "high" with a safety margin: 25% above the highest innocent score on dev
                    top = float(si[mi].max()) if mi.any() else 0
                    chosen = top * 1.25 if top > 0 else top + 0.05
                    dev = evaluate(lang, 'dev', m, k, chosen); test = evaluate(lang, 'test', m, k, chosen)
                    f, n = test['innocentStudents']; c = test['caught']
                    out['rules'].append({'lang': lang, 'strength': lvl, 'band': list(m), 'k': k, 't': round(chosen, 4), 'dev': dev, 'test': test, 'testStudentUpper95': upper(f, n)})
                    print(f"{lang} {lvl:8s} words {m[0]}-{min(m[1], 999) - 1} k={k} t={chosen:.4f} | TEST innocent students {f}/{n} (upper {upper(f, n) * 100:.2f}%), third {test['third'][0]}/{test['third'][1]}, "
                          f"corpus-copying raised {test['realCopyingInCorpusRaised'][0]}/{test['realCopyingInCorpusRaised'][1]} | caught " + ' '.join(f"{l[:4]} {c[l][0]}/{c[l][1]}" for l in LEVELS), flush=True)
                    continue
                def ok(t):
                    r = evaluate(lang, 'dev', m, k, t)
                    f, n = r['innocentStudents']
                    return (f == 0 if tgt == 0 else f / n <= tgt) and r['third'][0] / max(1, r['third'][1]) <= max(tgt, 0) * 2
                lo, hi = 0, len(cand) - 1  # flags only fall as t rises: bisect for the lowest threshold that meets the target on dev
                if not ok(cand[hi] + 1e-9): continue
                while lo < hi:
                    mid = (lo + hi) // 2
                    if ok(cand[mid] + 1e-9): hi = mid
                    else: lo = mid + 1
                chosen = float(cand[lo] + 1e-9)
                if chosen > cand[-2] + 1e-6: continue  # nothing can be raised
                dev = evaluate(lang, 'dev', m, k, chosen); test = evaluate(lang, 'test', m, k, chosen)
                f, n = test['innocentStudents']
                out['rules'].append({'lang': lang, 'strength': lvl, 'band': list(m), 'k': k, 't': round(chosen, 4), 'dev': dev, 'test': test, 'testStudentUpper95': upper(f, n)})
                c = test['caught']
                print(f"{lang} {lvl:8s} words {m[0]}-{min(m[1], 999) - 1} k={k} t={chosen:.4f} | TEST innocent students {f}/{n} (upper {upper(f, n) * 100:.2f}%), third {test['third'][0]}/{test['third'][1]}, "
                      f"corpus-copying raised {test['realCopyingInCorpusRaised'][0]}/{test['realCopyingInCorpusRaised'][1]} | caught " +
                      ' '.join(f"{l[:4]} {c[l][0]}/{c[l][1]}" for l in LEVELS), flush=True)
json.dump(out, open(OUT, 'w'), indent=1)
