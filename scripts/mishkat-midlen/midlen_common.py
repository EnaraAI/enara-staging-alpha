# Mid-length round: read the evaluation output (eval.jsonl from midlen_ft.py) into {adapter: {group: {id: {trait: (level, probs, unreadable)}}}}.
import json
import numpy as np


def load_eval(path):
    E, meta = {}, {'val': {}, 'chosen': None}
    for l in open(path):
        d = json.loads(l)
        if 'val' in d: meta['val'][d['val']] = d['score']
        elif 'chosen' in d: meta['chosen'] = d['chosen']
        elif 'rows' in d:
            g = E.setdefault(d['adapter'], {}).setdefault(d['group'], {})
            for r in d['rows']:
                g[r['id']] = {}
                for c in r['criteria']:
                    lv = c['level_index']
                    if lv is None:   # no level digit at all: argmax of the probabilities, else the top level (counted in meta)
                        lv = int(np.argmax(c['probs'])) if c['probs'] else len(c['probs'] or [0, 0, 0]) - 1
                        meta.setdefault('no_level', {}).setdefault(f"{d['adapter']}:{d['group']}", 0)
                        meta['no_level'][f"{d['adapter']}:{d['group']}"] += 1
                    g[r['id']][c['id']] = (lv, c['probs'], c['unreadable'])
        elif 'meta' in d or 'done' in d or 'error' in d: meta.update({k: v for k, v in d.items()})
    return E, meta


def expected(c):
    lv, p, _ = c
    return float(np.dot(p, range(len(p)))) if p else float(lv)
