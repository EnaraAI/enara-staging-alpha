# Round 2: per reading (A, B, C), its CER/WER and how far r3's marks on it are from r3's marks on the true text. Numbers only.
# Usage: compare2.py ocr2.json r3.jsonl summary2.json
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import qwk
ocr = json.load(open(sys.argv[1]))
by = {}
for l in open(sys.argv[2]):
    r = json.loads(l); by.setdefault(r['id'], {})[r['group']] = {c['id']: c['level_index'] for c in r['criteria']}
out = {'pages': 0, 'claude_spent_usd': ocr['spent_usd'], 'readings': {}}
for k in 'ABC':
    pairs = [(v['clean'], v[k]) for v in by.values() if 'clean' in v and k in v]
    out['pages'] = max(out['pages'], len(pairs))
    crit = list(pairs[0][0]) if pairs else []
    res = {'criteria': {}}
    for c in crit:
        ab = [(p[0][c], p[1][c]) for p in pairs if p[0][c] is not None and p[1][c] is not None]
        if not ab: continue
        a, b = zip(*ab)
        res['criteria'][c] = {'same_level_pct': round(100 * sum(x == y for x, y in ab) / len(ab), 1), 'mean_diff': round(sum(y - x for x, y in ab) / len(ab), 3), 'qwk': round(qwk(list(a), list(b), 3), 3)}
    for name, skip in (('total_all', set()), ('total_without_mechanics', {'mechanics'})):
        d = [sum(p[1][c] - p[0][c] for c in crit if c not in skip) for p in pairs if all(p[0][c] is not None and p[1][c] is not None for c in crit)]
        res[name] = {'n': len(d), 'mean_diff': round(sum(d) / max(1, len(d)), 3), 'mean_abs_diff': round(sum(abs(x) for x in d) / max(1, len(d)), 3), 'same_total_pct': round(100 * sum(x == 0 for x in d) / max(1, len(d)), 1)}
    ok = [r[k] for r in ocr['rows'] if 'ocr' in r.get(k, {})]
    m = lambda f: round(sum(x[f] for x in ok) / max(1, len(ok)), 4)
    res['ocr'] = {'pages': len(ok), 'cer': m('cer'), 'wer': m('wer'), 'cer_raw': m('cer_raw'), 'wer_raw': m('wer_raw')}
    out['readings'][k] = res
json.dump(out, open(sys.argv[3], 'w'), indent=1)
print('SUMMARY2', json.dumps(out))
