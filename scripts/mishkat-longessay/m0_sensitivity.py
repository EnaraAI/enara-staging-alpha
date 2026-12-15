# م0 sensitivity, from the GPU job's output: does r3's mark move when the essay is damaged?
#   sens: 24 essays (12 QAES quick-test, 12 long LAILA calibration) with paragraphs shuffled, first half only, second half only.
#   corrupt: 60 corrupted essays per kind; r3's level on the damaged trait vs the known lower level, and vs its own mark on the original.
# Usage: python m0_sensitivity.py R3_PROBS.jsonl CORRUPTED.json OUT.json
import json, os, sys, collections
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C

r3_path, corr_path, out_path = sys.argv[1:4]
R = {json.loads(l)['id']: json.loads(l) for l in open(r3_path)}
corr = {c['id']: c for c in json.load(open(corr_path))}


def E(d, t):
    c = next(c for c in d['criteria'] if c['id'] == t)
    lv = c['level_index'] if c['level_index'] is not None or not c.get('probs') else int(np.argmax(c['probs']))   # unreadable JSON: the greedy digit = argmax
    return (float(np.dot(c['probs'], range(3))) if c.get('probs') else None), lv


res = {'sens': {}, 'corrupt': {}}
for base in ('qaes', 'calib'):
    for v in ('para_shuffle', 'first_half', 'second_half'):
        rows = [(k, d) for k, d in R.items() if k.startswith(f'sens:{base}:') and k.endswith(':' + v)]
        per = {}
        for t in C.TRAITS:
            dE, same, lower = [], 0, 0
            for k, d in rows:
                oid = k.split(':')[2]; o = R.get(f'{base}:{oid}')
                if not o: continue
                (e1, l1), (e0, l0) = E(d, t), E(o, t)
                if e1 is not None and e0 is not None: dE.append(e1 - e0)
                same += int(l1 == l0); lower += int(l1 is not None and l0 is not None and l1 < l0)
            per[t] = {'n': len(rows), 'mean_change_expected': round(float(np.mean(dE)), 3) if dE else None, 'same_level': same, 'lower_level': lower}
        res['sens'][f'{base}:{v}'] = per
for kind in sorted({c['kind'] for c in corr.values()}):
    rows = [(k, d) for k, d in R.items() if k.startswith('corrupt:') and corr[k.split(':', 1)[1]]['kind'] == kind]
    per = {}
    for t in corr[rows[0][0].split(':', 1)[1]]['damaged'] if rows else []:
        lv, known, drop = [], [], []
        for k, d in rows:
            c = corr[k.split(':', 1)[1]]; e1, l1 = E(d, t); lv.append(l1); known.append(c['y'][t])
            o = R.get(f"calib:{c['source_id']}")
            if o and e1 is not None:
                e0, _ = E(o, t)
                if e0 is not None: drop.append(e1 - e0)
        per[t] = {'n': len(rows), 'r3_levels': dict(collections.Counter(lv)), 'known_level': dict(collections.Counter(known)),
                  'share_at_or_below_known': round(float(np.mean([a is not None and a <= b for a, b in zip(lv, known)])), 3),
                  'mean_change_expected_vs_original': round(float(np.mean(drop)), 3) if drop else None, 'n_with_original': len(drop)}
    res['corrupt'][kind] = per
json.dump(res, open(out_path, 'w'), indent=1)
print(json.dumps(res, indent=1))
