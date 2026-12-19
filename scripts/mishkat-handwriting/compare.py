# Handwriting test, step 4: how far r3's marks on Claude's reading are from its marks on the true text, per criterion (numbers only).
# Usage: python -I compare.py ocr.json r3.jsonl summary.json
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import qwk

ocr = json.load(open(sys.argv[1]))
rows = [json.loads(l) for l in open(sys.argv[2])]
by = {}
for r in rows: by.setdefault(r['id'], {})[r['group']] = {c['id']: c['level_index'] for c in r['criteria']}
pairs = [(v['clean'], v['ocr']) for v in by.values() if 'clean' in v and 'ocr' in v]
crit = list(pairs[0][0].keys()) if pairs else []
out = {'pages': len(pairs), 'criteria': {}}
for c in crit:
    a = [p[0][c] for p in pairs if p[0][c] is not None and p[1][c] is not None]
    b = [p[1][c] for p in pairs if p[0][c] is not None and p[1][c] is not None]
    if not a: continue
    out['criteria'][c] = {'n': len(a), 'same_level_pct': round(100 * sum(x == y for x, y in zip(a, b)) / len(a), 1),
                          'mean_abs_diff': round(sum(abs(x - y) for x, y in zip(a, b)) / len(a), 3),
                          'mean_diff_ocr_minus_clean': round(sum(y - x for x, y in zip(a, b)) / len(a), 3),
                          'qwk': round(qwk(a, b, 3), 3)}


def totals(skip):
    d = [sum(p[1][c] - p[0][c] for c in crit if c not in skip) for p in pairs if all(p[0][c] is not None and p[1][c] is not None for c in crit)]
    return {'n': len(d), 'mean_diff': round(sum(d) / max(1, len(d)), 3), 'mean_abs_diff': round(sum(abs(x) for x in d) / max(1, len(d)), 3),
            'same_total_pct': round(100 * sum(x == 0 for x in d) / max(1, len(d)), 1), 'max': len(crit) * 2 - 2 * len(skip)}
out['total_all'] = totals(set())
out['total_without_mechanics'] = totals({'mechanics'})
ok = [x for x in ocr['rows'] if 'ocr' in x]
mean = lambda k: round(sum(x[k] for x in ok) / max(1, len(ok)), 4)
out['ocr'] = {'model': 'claude-opus-5-5', 'pages': len(ok), 'errors': len(ocr['rows']) - len(ok), 'cer': mean('cer'), 'wer': mean('wer'),
              'cer_raw': mean('cer_raw'), 'wer_raw': mean('wer_raw'), 'claude_spent_usd': ocr['spent_usd'],
              'served_by': sorted({x['served_by'] for x in ok})}
json.dump(out, open(sys.argv[3], 'w'), indent=1)
print('SUMMARY', json.dumps(out))
