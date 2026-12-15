# Builds the ONE request batch (runner only; texts never leave the runner and the ephemeral Modal job). Every request is a plain LMS
# request (client.ts contract), one per (variant, item). Output JSON lines {id: "<variant>|<source>|<item>", group: pick|sealed, req}.
# pick = the parts the variant is chosen on; sealed = held-out parts and LAILA-200, written to a separate file by the job and read only
# after the choice is committed. Usage: LE_DATA=... python rc_build.py OUT.jsonl
import collections, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rc_common as C

S = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'split.json')))
out = []
part_of = lambda src, i: 'pick' if i in set(S[src].get('pick', [])) else 'sealed'
q = {x['id']: x for x in C.load_qaes50()}
for src, ids in (('qaes', S['qaes']['pick'] + S['qaes']['held']),):
    for i in ids:
        for v in C.ESSAY_VARIANTS: out.append({'id': f'{v}|qaes|{i}', 'group': part_of('qaes', i), 'req': C.essay_request(v, q[i]['prompt_id'], q[i]['prompt'], q[i]['text'])})
L = {x['id']: x for x in C.load_laila()}
for src, ids in (('laila', S['laila']['pick'] + S['laila']['held']), ('laila200', S['laila200']['final'])):
    for i in ids:
        x = L[i]
        for v in C.ESSAY_VARIANTS: out.append({'id': f'{v}|{src}|{i}', 'group': 'sealed' if src == 'laila200' else part_of(src, i), 'req': C.essay_request(v, x['prompt_id'], x['prompt'], x['text'])})
E = {x['row']: x for x in C.load_egypt()}
for i in S['egypt']['pick'] + S['egypt']['held']:
    x = E[i]
    for v in C.SHORT_VARIANTS: out.append({'id': f'{v}|egypt|{i}', 'group': part_of('egypt', i), 'req': C.short_request(v, C.EGY_STEM, x['model'], x['answer'], 'social_studies')})
A = {x['id']: x for x in C.load_arasag()}
for i in S['arasag']['pick'] + S['arasag']['held']:
    x = A[i]
    for v in C.SHORT_VARIANTS: out.append({'id': f'{v}|arasag|{i}', 'group': part_of('arasag', i), 'req': C.short_request(v, x['q'], x['model'], x['answer'], 'computing')})
with open(sys.argv[1], 'w') as f:
    for o in out: f.write(json.dumps(o, ensure_ascii=False) + '\n')
print(len(out), 'requests', dict(collections.Counter((o['id'].split('|')[1], o['group']) for o in out)))
