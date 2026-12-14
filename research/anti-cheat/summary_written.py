# Final semantic_similarity numbers with the recommended thresholds, read from the levels the SHIPPED code gave every pair
# (eval_written.ts run with thresholds.json). Per language, on test questions (thresholds were chosen on dev) and on all questions:
#   innocent answers flagged (any of its pairs raised), with a 95% upper bound; near-verbatim pairs in the real corpora (word 3-gram
#   overlap >= 0.9, 12+ words: real copying in those datasets) shown apart; third-party pairs (a copy with an uninvolved classmate);
#   copies caught per copy level, overall and per length band.
# Usage: python3 summary_written.py <pairs.json> <out.json>
import json, sys

d = json.load(open(sys.argv[1])); C = {c: i for i, c in enumerate(d['columns'])}; LV = len(d['columns'])
LEVELS = ['light', 'paraphrase', 'heavy', 'blend']

def upper(k, n, z=1.96):
    if n == 0: return float('nan')
    if k == 0: return 1 - 0.025 ** (1 / n)
    p = k / n; den = 1 + z * z / n; c = p + z * z / (2 * n); h = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5)
    return (c + h) / den

real = lambda r: r[C['lex']] >= 0.9 and r[C['minWords']] >= 12 and not r[0].startswith('msim')
band = lambda w: '<15' if w < 15 else '15-39' if w < 40 else '40+'
out = {}
for lang in ['ar', 'en']:
    for split in ['test', 'all']:
        sel = lambda r: r[1] == lang and (split == 'all' or r[3] == split)
        I = [r for r in d['innocent'] if sel(r)]
        answers = {x for r in I for x in (r[C['a']], r[C['b']])}
        res = {'answers': len(answers), 'pairs': len(I)}
        for s in ['high', 'medium']:
            raised = [r for r in I if r[C['strength']] == s and not real(r)]
            f = {x for r in raised for x in (r[C['a']], r[C['b']])}
            res[s] = {'innocentAnswersFlagged': len(f), 'upper95': upper(len(f), len(answers)), 'pairs': len(raised),
                      'nearVerbatimCorpusPairsRaised': sum(1 for r in I if r[C['strength']] == s and real(r))}
        T = [r for r in d['third'] if sel(r)]
        res['thirdParty'] = {'pairs': len(T), 'raised': sum(1 for r in T if r[C['strength']])}
        P = [r for r in d['positives'] if sel(r)]
        res['caught'] = {lv: {s: [sum(1 for r in P if r[LV] == lv and r[C['strength']] == s), sum(1 for r in P if r[LV] == lv)] for s in ['high', 'medium']} for lv in LEVELS}
        res['caughtByBand'] = {b: {lv: [sum(1 for r in P if r[LV] == lv and band(r[C['minWords']]) == b and r[C['strength']]), sum(1 for r in P if r[LV] == lv and band(r[C['minWords']]) == b)] for lv in LEVELS} for b in ['<15', '15-39', '40+']}
        out[f'{lang}:{split}'] = res
        hi, me = res['high'], res['medium']
        print(f"{lang} {split:4s} answers {res['answers']} | high: innocent {hi['innocentAnswersFlagged']} (upper {hi['upper95'] * 100:.2f}%), corpus copies raised {hi['nearVerbatimCorpusPairsRaised']} | "
              f"medium: innocent {me['innocentAnswersFlagged']} (upper {me['upper95'] * 100:.2f}%), corpus copies raised {me['nearVerbatimCorpusPairsRaised']} | third {res['thirdParty']['raised']}/{res['thirdParty']['pairs']}")
        for b, v in res['caughtByBand'].items(): print(f"     caught (any level) words {b:5s}: " + ' '.join(f"{lv} {v[lv][0]}/{v[lv][1]}" for lv in LEVELS))
json.dump(out, open(sys.argv[2], 'w'), indent=1)
