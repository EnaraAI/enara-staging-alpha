# م0 level distribution: essays at each 0-2 level per trait in r3's training data. LAILA minus the 200 re-check essays is r3's only
# human-marked Arabic essay source with these five traits (build_sft.py laila_train); its labels are rebuilt here exactly. The whole
# training mix's label counts come from the round-4 data stats (claude/tutor-mishkat-7b-results-ft data-stats.json = r3's data plus
# source items and a second ELLIPSE copy), passed as an optional file. QAES human levels are shown for contrast only.
# Usage: python m0_levels.py OUT.json [data-stats.json]
import collections, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C

out_path = sys.argv[1]
laila = C.load_laila(); qaes = C.load_qaes()


def dist(rows):
    d = {}
    for t in C.TRAITS:
        c = collections.Counter(r['y'][t] for r in rows); n = sum(c.values())
        d[t] = {'counts': [c.get(i, 0) for i in range(3)], 'share': [round(c.get(i, 0) / n, 3) for i in range(3)]}
    return d


tr = [r for r in laila if not r['heldout']]
res = {'laila_train_all': {'n': len(tr), **dist(tr)},
       'laila_train_ge240w': {'n': sum(len(r['text'].split()) >= 240 for r in tr), **dist([r for r in tr if len(r['text'].split()) >= 240])},
       'laila_train_ge400w': {'n': sum(len(r['text'].split()) >= 400 for r in tr), **dist([r for r in tr if len(r['text'].split()) >= 400])},
       'laila_test200': {'n': sum(r['heldout'] for r in laila), **dist([r for r in laila if r['heldout']])},
       'qaes_all_human': {'n': len(qaes), **dist(qaes)}, 'qaes_50_human': {'n': sum(r['in50'] for r in qaes), **dist([r for r in qaes if r['in50']])}}
if len(sys.argv) > 2:
    lab = json.load(open(sys.argv[2]))['trainLabels']; mix = {}
    for t in C.TRAITS:
        cnt = [lab.get(f'{t}={i}', 0) for i in range(3)]; n = sum(cnt)
        mix[t] = {'counts': cnt, 'share': [round(x / n, 3) for x in cnt]}
    res['whole_training_mix_r4stats'] = mix
json.dump(res, open(out_path, 'w'), indent=1)
for k, v in res.items():
    print(k, v.get('n', ''), ' | '.join(f"{t[:5]} {v[t]['share']}" for t in C.TRAITS))
