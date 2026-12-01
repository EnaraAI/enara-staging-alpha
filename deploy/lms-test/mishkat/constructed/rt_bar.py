# Mishkat retrain: the ship bar (docs/tutor/MISHKAT_RETRAIN_PLAN.md step 3), from numbers only.
# Usage: python rt_bar.py holdout-all.json report.json gpu-run.json v3b-summary.json mishkat-check.json out.json
import json, sys
import numpy as np

hold = {h['id']: h for h in json.load(open(sys.argv[1]))}
new = json.load(open(sys.argv[2])).get('holdoutRaw', {})
gpu = json.load(open(sys.argv[3])); old = (gpu.get('oldBundle') or {}).get('holdoutRaw', {})
v3b_rows = json.load(open(sys.argv[4]))['results']; v3b = {}
for ds in v3b_rows.values():
    for r in ds.get('perAnswer', []):
        if r.get('marks'): v3b[r['id']] = r['marks']
live = json.load(open(sys.argv[5]))  # the 1 Dec lms-test check: live v3b points for today's answers
for x in live['reports']['ar']['answers']:
    m = {c['code']: c.get('modelPoints', c['points']) for c in x['criteria']}
    v3b[f"check-{x['key']}"] = m
CR = ['grammar_accuracy', 'mechanics']
MAXV = {'essay': 2, 'short_answer': 1}
KIND_CRIT = {'hamza': 'mechanics', 'taa': 'mechanics', 'alif': 'mechanics', 'punct': 'mechanics', 'irab': 'grammar_accuracy', 'gender': 'grammar_accuracy', 'colloquial': 'grammar_accuracy'}
rnd = lambda v, mx: int(np.clip(np.rint(v), 0, mx))

def has_err(h):
    return bool(h.get('errors')) and h['errors'] != 'see note' or any(h['label'][c] < MAXV[h['type']] for c in CR)

res = {'n': len(hold), 'items': {}}
over, lowered_pairs, lowered_ok, drop_pairs, drop_ok = [], 0, 0, 0, 0
agree = {who: {c: [] for c in CR} for who in ('new', 'old', 'v3b')}
for hid, h in sorted(hold.items()):
    if hid not in new: continue
    mx = MAXV[h['type']]
    row = {'type': h['type'], 'label': h['label'], 'new': {c: rnd(new[hid][c], mx) for c in CR}, 'newRaw': {c: new[hid][c] for c in CR}}
    if hid in old: row['old'] = {c: rnd(old[hid][c], mx) for c in CR}
    if hid in v3b: row['v3b'] = {c: v3b[hid].get(c) for c in CR}
    for c in CR:
        agree['new'][c].append(row['new'][c] == h['label'][c])
        if 'old' in row: agree['old'][c].append(row['old'][c] == h['label'][c])
        if 'v3b' in row and row['v3b'][c] is not None: agree['v3b'][c].append(row['v3b'][c] == h['label'][c])
    if has_err(h):
        for c in CR:
            if row['new'][c] > h['label'][c]: over.append((hid, c, row['new'][c], h['label'][c]))
    # lowered: injected variant vs its clean source (raw score of the criterion that got errors)
    src = h.get('cleanId') and f"{h['cleanId']}-v0"
    if isinstance(h.get('errors'), list) and h['errors'] and src in new:
        for c in {KIND_CRIT[e['kind']] for e in h['errors']}:
            lowered_pairs += 1; lowered_ok += new[hid][c] < new[src][c]
            if h['label'][c] < hold[src]['label'][c]: drop_pairs += 1; drop_ok += row['new'][c] < rnd(new[src][c], mx)
    elif hid.startswith('check-') and has_err(h):  # today's answers with errors: the criterion whose label is below the top must be below the top
        for c in CR:
            if h['label'][c] < mx: lowered_pairs += 1; lowered_ok += row['new'][c] < mx; drop_pairs += 1; drop_ok += row['new'][c] < mx
    res['items'][hid] = row
share = lambda v: round(float(np.mean(v)), 3) if v else None
res['exact'] = {who: {c: share(v) for c, v in d.items()} for who, d in agree.items()}
res['bar'] = {
    '1_neverAboveTrueLabel': {'violations': len(over), 'examples': over[:10], 'pass': not over},
    '2_lowersOnErrors': {'pairs': lowered_pairs, 'lowered': lowered_ok, 'share': round(lowered_ok / max(1, lowered_pairs), 3), 'roundedDropWhereLabelDrops': f'{drop_ok}/{drop_pairs}',
                         'pass': lowered_ok / max(1, lowered_pairs) >= 0.9 and drop_ok == drop_pairs},
    '3_beatsV3b': {c: {'new': res['exact']['new'][c], 'v3b': res['exact']['v3b'][c]} for c in CR},
}
res['bar']['3_beatsV3b']['pass'] = all((res['exact']['new'][c] or 0) > (res['exact']['v3b'][c] or 0) for c in CR)
rep = json.load(open(sys.argv[2]))
hn = rep['types']['essay'].get('humanRecheck', {}).get('final_export', {}); ho = (gpu.get('oldBundle') or {}).get('humanRecheck', {})
res['bar']['4_lailaNoDrop'] = {c: {'new': (hn.get(c) or {}).get('qwk'), 'old': (ho.get(c) or {}).get('qwk')} for c in ('grammar_accuracy', 'vocabulary_range', 'mechanics')}
res['bar']['4_lailaNoDrop']['pass'] = all((v['new'] or 0) >= (v['old'] or 0) for k, v in res['bar']['4_lailaNoDrop'].items() if isinstance(v, dict))  # round 3: no tolerance
# Round 4 (owner): every clean short answer in the held-out set keeps 1/1 (hard check)
cs = [(hid, r['new']) for hid, r in res['items'].items() if r['type'] == 'short_answer' and r['label'] == {'grammar_accuracy': 1, 'mechanics': 1}]
bad = [(hid, n) for hid, n in cs if n != {'grammar_accuracy': 1, 'mechanics': 1}]
res['bar']['5_cleanShortKeep11'] = {'n': len(cs), 'scoredDown': bad, 'pass': not bad}
res['pass'] = all(b['pass'] for b in res['bar'].values())
json.dump(res, open(sys.argv[6], 'w'), indent=1, ensure_ascii=False)
print(json.dumps({k: v for k, v in res.items() if k != 'items'}, indent=1, ensure_ascii=False))
for hid in sorted(h for h in res['items'] if h.startswith('check-')):
    r = res['items'][hid]; print(hid, r['type'], 'label', r['label'], 'old', r.get('old'), 'new', r['new'], 'v3b', r.get('v3b'))
