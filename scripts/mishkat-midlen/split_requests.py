# Takes the stage-1 request batch (build_gpu_requests.py: the exact requests the LMS sends) and keeps the evaluation sets of the mid-length
# round: laila_test (the 200 re-check essays), exams (the 50 Egyptian short answers), qaes50 (QAES quick-test essays, reference only).
# Usage: python split_requests.py REQUESTS.jsonl OUT_DIR
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mishkat-longessay'))
import common as C

src, out = sys.argv[1:3]; os.makedirs(out, exist_ok=True)
q50 = {f'qaes:{i}' for i in C.SAMPLES['qaes50']['ids']}
keep = {'laila_test': [], 'exams': [], 'qaes50': []}
for l in open(src):
    d = json.loads(l)
    if d['group'] in ('laila_test', 'exams'): keep[d['group']].append(d)
    elif d['group'] == 'qaes' and d['id'] in q50: keep['qaes50'].append(d)
assert (len(keep['laila_test']), len(keep['exams']), len(keep['qaes50'])) == (200, 50, 50), {k: len(v) for k, v in keep.items()}
for k, v in keep.items():
    with open(f'{out}/{k}.jsonl', 'w') as f:
        for d in v: f.write(json.dumps(d, ensure_ascii=False) + '\n')
print({k: len(v) for k, v in keep.items()})
