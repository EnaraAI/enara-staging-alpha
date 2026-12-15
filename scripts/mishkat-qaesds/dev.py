# QAES Mishkat-vs-DeepSeek (LMS track). Loader for the DEV set only: the 50 QAES essays of stage 1 (seed 20261215).
# It refuses to return anything for the held-back test essays. Data stay local / on the runner, never committed.
import json, os, sys, re
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mishkat-longessay'))
import common as C

TRAITS = C.TRAITS


def r3_probs(path, group, ids):
    out = {}
    for l in open(path):
        r = json.loads(l)
        if r['group'] != group: continue
        eid = r['id'].split(':', 1)[1]
        if eid not in ids: continue
        out[eid] = {c['id']: {'p': c['probs'], 'level': c['level']} for c in r['criteria']}
    return out


def words(t):
    return len(re.findall(r'\S+', t))


def load_dev(r3_path, v3b_path):
    Q = [q for q in C.load_qaes() if q['in50']]
    assert len(Q) == 50
    ids = {q['id'] for q in Q}
    P = r3_probs(r3_path, 'qaes', ids); PT = r3_probs(r3_path, 'qaes_tr50', ids)
    V = {str(r['id']): r for r in json.load(open(v3b_path))['results']}
    rows = []
    for q in Q:
        v = V.get(q['id']); vb = {t: (None if not v or v.get('status') != 'ok' or v['points'].get(t) is None else int(v['points'][t] + 0.5)) for t in TRAITS}
        rows.append({'id': q['id'], 'set': q['set'], 'w': words(q['text']), 'y': q['y'], 'h2': q['h2'], 'raw': q['raw'], 'r3': P.get(q['id']), 'r3tr': PT.get(q['id']), 'v3b': vb})
    return rows
