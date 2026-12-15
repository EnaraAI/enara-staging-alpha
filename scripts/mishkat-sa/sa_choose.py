# Mishkat short answers vs DeepSeek: every choice made on VALIDATION only (PLAN_SA.md), written to sa_choice.json and committed before
# the test job. Usage: python sa_choose.py VAL_EVAL.jsonl SPLIT.json OUT.json
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sa_lib as L

ev, sp, out = sys.argv[1:4]
P, meta = L.load_points(ev)
items = [x for x in json.load(open(sp))['items'] if x['set'] == 'val']
res = {name: L.choose(P[name], items) for name in P}
new = [k for k in res if k != 'r3']
ck = max(new, key=lambda k: res[k]['bestQwk']) if new else 'r3'
cfgs = {'r3 + cutoff': ('r3', res['r3']['cutoff']), 'r3 + SC': ('r3', res['r3']['sc']),
        'new LoRA + cutoff': (ck, res[ck]['cutoff']), 'new LoRA + SC': (ck, res[ck]['sc'])}
choice = {
    'checkpoint': ck, 'why': 'highest validation QWK over its K and cutoff options',
    'newBeatsR3OnVal': res[ck]['bestQwk'] > res['r3']['bestQwk'],
    'middleMarksJustified': ck.startswith('B') and res[ck]['bestQwk'] > max(res[k]['bestQwk'] for k in new if k.startswith('A')),
    'configs': {n: {'model': m, 'variants': c['variants'], 'tau': c['tau'], 'valQwk': c['val']['qwk']} for n, (m, c) in cfgs.items()},
    'r3AsToday': {'model': 'r3', 'variants': ['v3'], 'tau': 0.52, 'source': 'REPORT5 step 1'},
}
choice['primary'] = max(choice['configs'], key=lambda n: choice['configs'][n]['valQwk'])
choice['validation'] = {k: {'perVariant': {v: {'tau': x['tau'], 'qwk': round(x['val']['qwk'], 4)} for v, x in r['perVariant'].items()},
                            'K': {k2: {'variants': x['variants'], 'tau': x['tau'], 'qwk': round(x['val']['qwk'], 4), 'n': x['val']['n'], 'mid': x['val']['partial_mid'], 'bias': round(x['val']['bias'], 3)} for k2, x in r['K'].items()}}
                        for k, r in res.items()}
choice['meta'] = {k: v for k, v in meta.items() if k in ('shortReadCheck', 'gpuSec', 'usd')}
json.dump(choice, open(out, 'w'), indent=1)
print('| Model | ' + ' | '.join(L.VARS) + ' | K=1 | K=2 | K=3 | K=4 | K=5 |\n|---|' + '---|' * 10)
for k, r in choice['validation'].items():
    print(f'| {k} | ' + ' | '.join(f"{x['qwk']:.3f}" for x in r['perVariant'].values()) + ' | ' + ' | '.join(f"{x['qwk']:.3f} ({x['tau']})" for x in r['K'].values()) + ' |')
print(json.dumps({k: v for k, v in choice.items() if k != 'validation'}, indent=1))
