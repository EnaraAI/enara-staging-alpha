# Per-encoder table for semantic_similarity (eval_written.ts pair files, one per encoder): the share of copies caught at each
# disguise level (light, reworded, disguised, half-blended) with the innocent false-alarm rate held fixed, so encoders are compared
# at the same false-alarm rate. Two operating points, each set on the DEV questions and reported on the TEST questions:
#   strict   the threshold just above every innocent dev pair (no dev false alarm), as the shipped "high"/"medium" bands
#   1/1000   the threshold at the dev innocent pairs' 99.9th percentile
# Features: the shipped score (excess + margin + 0.25 x rare-word excess) and the plain embedding excess (the encoder alone).
# Answers under 15 words are never flagged, as shipped; bands 15-39 and 40+ words.
# Usage: python3 enc_table.py <lang ar|en> <name=pairs.json> [<name=pairs.json> ...] [--sources src,src (innocent and copy sources)]
import json, sys
import numpy as np

lang = sys.argv[1]
args = [a for a in sys.argv[2:] if not a.startswith('--')]
srcs = None
if '--sources' in sys.argv: srcs = set(sys.argv[sys.argv.index('--sources') + 1].split(',')); args = [a for a in args if ',' not in a or '=' in a]
LEVELS = ['light', 'paraphrase', 'heavy', 'blend']  # shown as light, reworded, disguised, half-blended
SHOW = ['light', 'reworded', 'disguised', 'half-blended']
BANDS = [(15, 39), (40, 10**9)]
print(f'{"encoder":18} {"band":6} {"feat":6} {"point":7} {"innocent test":>15} ' + ' '.join(f'{l:>14}' for l in SHOW))
for spec in args:
    name, path = spec.split('=', 1)
    d = json.load(open(path)); C = d['columns']; ix = {c: i for i, c in enumerate(C)}; LV = len(C)
    src = lambda r: r[ix['cls']].split(':')[0]
    inn = [r for r in d['innocent'] if r[ix['lang']] == lang and (srcs is None or src(r) in srcs)]
    pos = [r for r in d['positives'] if r[ix['lang']] == lang and (srcs is None or src(r) in srcs)]
    for lo, hi in BANDS:
        I = [r for r in inn if lo <= r[ix['minWords']] <= hi]; P = [r for r in pos if lo <= r[ix['minWords']] <= hi]
        for feat in ['score', 'excess']:
            dev = np.array([r[ix[feat]] for r in I if r[ix['split']] == 'dev'])
            if not len(dev): continue
            for point, thr in [('strict', dev.max() + 1e-9), ('1/1000', float(np.quantile(dev, 0.999)))]:
                it = [r for r in I if r[ix['split']] == 'test']
                fa = sum(r[ix[feat]] >= thr for r in it)
                cells = []
                for l in LEVELS:
                    pl = [r for r in P if r[ix['split']] == 'test' and str(r[LV]).startswith(l)]
                    k = sum(r[ix[feat]] >= thr for r in pl)
                    cells.append(f'{k}/{len(pl)} {100 * k / max(1, len(pl)):3.0f}%'.rjust(14))
                print(f'{name:18} {f"{lo}-" if hi > 999 else f"{lo}-{hi}":6} {feat:6} {point:7} {f"{fa}/{len(it)}":>15} ' + ' '.join(cells))
