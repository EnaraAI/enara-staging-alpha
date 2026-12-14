# Quick comparison of encoders / features for semantic_similarity: for each score, the share of copies caught when the innocent
# pair false-alarm rate is held at 1 in 1,000 and 1 in 10,000 (thresholds set on the innocent pairs themselves, per language).
# Pairs of near-identical long answers in the real corpora (word 3-gram overlap >= 0.9, 12+ words) are left out of the innocent
# side: they are almost certainly real copying in those datasets (identical typos included), not innocent work.
# Usage: python3 compare_features.py <pairs.json> [<pairs.json> ...]
import json, sys
import numpy as np

for f in sys.argv[1:]:
    d = json.load(open(f)); LV = len(d['columns'])  # positives: features, then level, job
    print('==', d.get('embedding'), f)
    for lang in ['ar', 'en']:
        I = [r for r in d['innocent'] if r[1] == lang and r[7] >= 8 and not (r[6] >= 0.9 and r[7] >= 12 and not r[0].startswith('msim'))]
        unknown = sum(1 for r in d['innocent'] if r[1] == lang and r[7] >= 12 and r[6] >= 0.9 and not r[0].startswith('msim'))
        P = [r for r in d['positives'] if r[1] == lang and r[7] >= 8]
        if not I or not P: continue
        cos = lambda r: r[4]; ex = lambda r: r[5]; lex = lambda r: r[6]
        scores = {'rare': lambda r: r[10], 'rareExcess': lambda r: r[11], 'rare+rareExcess': lambda r: r[10] + r[11], 'cos+excess+rare+rareEx': lambda r: r[4] + r[5] + r[10] + r[11], 'excess+rareEx': lambda r: r[5] + r[11], 'cos': cos, 'excess': ex, 'lex': lex, 'cos+excess': lambda r: r[4] + r[5], 'excess+lex/2': lambda r: r[5] + r[6] / 2, 'cos+excess+lex/2': lambda r: r[4] + r[5] + r[6] / 2}
        out = []
        for name, s in scores.items():
            si = np.array([s(r) for r in I]);
            for fpr in [1e-3, 1e-4]:
                t = np.quantile(si, 1 - fpr)
                det = {lv: np.mean([s(r) > t for r in P if r[LV] == lv]) for lv in ['light', 'paraphrase', 'heavy', 'blend']}
                out.append(f"{name}@{fpr:g}: " + ' '.join(f"{k[:4]} {v*100:.0f}%" for k, v in det.items()))
        print(f' {lang}: innocent pairs {len(I)} (left out as probable real copying: {unknown}), copies {len(P)}')
        for o in out: print('   ', o)
