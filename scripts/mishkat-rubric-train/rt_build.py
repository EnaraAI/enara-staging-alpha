# Rubric training round (PLAN_RUBRIC_TRAIN.md): builds, on the Actions runner only (never committed), the training rows and the
# evaluation request sets. Texts stay on the runner and in the ephemeral Modal jobs.
#   rows  train-c4.jsonl: LAILA outside the 200 on the 4-criteria rubric (2,800), AR-ASAG trained questions content-only (1,000), AR-AES
#         content-only (500), ELLIPSE train on organisation/language/mechanics (300), and replay of r3's own rows from r3's builder
#         (LAILA 5 traits 500, AR-ASAG content 200, ELLIPSE 100). Never: QAES, the Egyptian set, LAILA-200, AR-ASAG held-out questions.
#   reqs  evaluation sets (one JSON line {id, req} each): qaes_e0/qaes_c4 (the 50 dev essays), laila200_e0/laila200_c4, egypt_s0/s6/c4
#         (the 200 held-out answers, dev questions 1/8/19/21), arasag_s0/s3/c4 (the 124 held-out answers), points-test (the 500
#         test answers' point requests, v3 wording only: the short-answer regression gate).
# Usage: python rt_build.py --sft DIR(build_sft.py at r3's commit) --baseline summary.json --priv DIR(points-test.jsonl) --rows DIR --reqs DIR
import argparse, collections, importlib.util, json, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rt_common as T
RC = T.RC
import common as C0   # mishkat-longessay: build_messages == the served prompt

N = {'laila': 2800, 'arasag': 1000, 'araes': 500, 'ellipse': 300, 'r-laila': 500, 'r-arasag': 200, 'r-ellipse': 100}
ap = argparse.ArgumentParser()
for k in ('sft', 'baseline', 'priv', 'rows', 'reqs'): ap.add_argument(f'--{k}', required=True)
a = ap.parse_args(); os.makedirs(a.rows, exist_ok=True); os.makedirs(a.reqs, exist_ok=True)
rs = random.Random(20261216)
spec = importlib.util.spec_from_file_location('build_sft', f'{a.sft}/build_sft.py'); bs = importlib.util.module_from_spec(spec)
sys.path.insert(0, a.sft); spec.loader.exec_module(bs)
S = json.load(open(os.path.join(T.HERE, '..', 'mishkat-rubric', 'split.json')))


def row(req, labels, codes, src, rid):
    return {'messages': C0.build_messages(req) + [{'role': 'assistant', 'content': T.c4_reply(labels, codes)}],
            'meta': {'src': src, 'split': 'train', 'id': rid, 'labels': {c: int(labels[c]) for c in codes}}}


def codes_for(base):
    if rs.random() < 0.7: return list(base)
    k = rs.randint(1, len(base)); sub = rs.sample(list(base), k); return sub


rows = []
# LAILA outside the 200 (Qatari CAST) on the 4 criteria
hold = RC.laila_heldout_ids(); P = RC.laila_prompts()
L = [r for r in RC.read_csv(os.path.join(RC.DATA, 'laila', 'essays_and_scores', 'all_essays_with_indivdual_rater_scores.csv')) if r['essay_id'] not in hold and len(r['essay']) <= 9000]
for r in rs.sample(L, N['laila']):
    y = T.cast_to_c4(r['relevance'], r['organization'], r['grammar'], r['vocabulary'], r['style'], r['mechanics']); cs = codes_for(T.CODES)
    rows.append(row(T.essay_req(P[int(r['prompt_id'])], r['essay'], cs), y, cs, 'c4-laila', r['essay_id']))
# AR-ASAG, the questions r3 trained on (content only)
A_all = []
import re
R = re.compile(r'^\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+\[\d+\]\s*(.+?)\s*$'); q = m = None; qi = -1
for line in open(os.path.join(RC.DATA, 'arasag.txt'), encoding='utf-8', errors='replace').read().splitlines():
    s = line.strip()
    if re.match(r'^(Question|السؤال)\s*[:：]', s): q = s.split(':', 1)[1].strip(); qi += 1; continue
    if re.match(r'^(Answer|الإجابة|الجواب)\s*[:：]', s): m = s.split(':', 1)[1].strip(); continue
    mm = R.match(line)
    if mm and mm.group(4).strip(): A_all.append({'i': len(A_all), 'q': q or '', 'model': m or '', 'qi': qi, 'mark': float(mm.group(3)), 'answer': mm.group(4)})
heldq = set(sorted({x['qi'] for x in A_all})[::10]); assert heldq == set(S['arasag']['questions'])
for x in rs.sample([x for x in A_all if x['qi'] not in heldq], N['arasag']):
    rows.append(row(T.short_req(x['q'], x['model'], x['answer']), {'content': T.key_to_content(x['mark'])}, ['content'], 'c4-arasag', f"arasag-{x['i']}"))
# AR-AES (Saudi university), content only, r3's task line
import pandas as pd
df = pd.read_csv(bs.get('https://huggingface.co/datasets/Rnghazawi-NLP/AR-AES/resolve/main/ARAES%20Dataset%20-%20Essays%20and%20Marks.csv', '/tmp/araes.csv')); df.columns = [c.strip() for c in df.columns]
df = df[df.Essay.apply(lambda e: isinstance(e, str) and bool(e.strip()))]
for _, r in df.sample(n=N['araes'], random_state=20261216).iterrows():
    y = {'content': T.araes_to_content((float(r.Final_Score_A) + float(r.Final_Score_B)) / 2)}
    req = T.short_req(f'مقرر: {r.Course_Name} — السؤال {r.Question_ID}', '', r.Essay); req.pop('model_answer'); req['type'] = 'essay'
    rows.append(row(req, y, ['content'], 'c4-araes', f'{r.Essay_ID}-{r.Question_ID}'))
# ELLIPSE train (English): organisation, language, mechanics; plus r3-format replay
e_tr, _ = bs.ellipse(a.baseline)
et = pd.read_csv('/tmp/ellipse/ELLIPSE_Final_github_train.csv', encoding_errors='replace')
for i in rs.sample(range(len(et)), N['ellipse']):
    r = et.iloc[i]; base = ['organisation', 'language', 'mechanics']; cs = codes_for(base)
    y = {'organisation': T.ell(r.Cohesion), 'language': T.ell((r.Grammar + r.Syntax + r.Vocabulary + r.Phraseology) / 4), 'mechanics': T.ell(r.Conventions)}
    req = T.essay_req(f'Write an essay on the topic: {r.prompt}', str(r.full_text), cs); req['lang'] = 'en'
    rows.append(row(req, y, cs, 'c4-ellipse', str(r.text_id_kaggle)))
# replay: r3's own rows (r3's builder, read-only), today's LMS formats
rl = [e for e in bs.laila_train(a.baseline) if str(e['meta']['id']) not in hold and len(e['messages'][1]['content']) <= 9000]
ra = [e for e in bs.arasag()[0] if e['meta']['split'] == 'train']
for src, pool, n in (('laila', rl, N['r-laila']), ('arasag', ra, N['r-arasag']), ('ellipse', e_tr, N['r-ellipse'])):
    for e in rs.sample(pool, n): e['meta']['src'] = src; rows.append(e)
assert not any(r['meta']['src'] == 'c4-laila' and r['meta']['id'] in hold for r in rows)
rs.shuffle(rows)
with open(f'{a.rows}/train-c4.jsonl', 'w') as f:
    for r in rows: f.write(json.dumps(r, ensure_ascii=False) + '\n')

# ---- evaluation sets ----
sets = collections.defaultdict(list)
add = lambda name, i, req: sets[name].append({'id': f'{name}:{i}', 'req': req})
for x in RC.load_qaes50():
    add('qaes_e0', x['id'], RC.essay_request('E0', x['prompt_id'], x['prompt'], x['text'])); add('qaes_c4', x['id'], T.essay_req(x['prompt'], x['text']))
LL = {x['id']: x for x in RC.load_laila()}
for i in S['laila200']['final']:
    x = LL[i]; add('laila200_e0', i, RC.essay_request('E0', x['prompt_id'], x['prompt'], x['text'])); add('laila200_c4', i, T.essay_req(x['prompt'], x['text']))
E = {x['row']: x for x in RC.load_egypt()}
for i in S['egypt']['held']:
    x = E[i]
    for v in ('S0', 'S6'): add(f'egypt_{v.lower()}', i, RC.short_request(v, RC.EGY_STEM, x['model'], x['answer'], 'social_studies'))
    add('egypt_c4', i, T.short_req(RC.EGY_STEM, x['model'], x['answer'], 'social_studies'))
AH = {x['id']: x for x in RC.load_arasag()}
for i in S['arasag']['held']:
    x = AH[i]
    for v in ('S0', 'S3'): add(f'arasag_{v.lower()}', i, RC.short_request(v, x['q'], x['model'], x['answer'], 'computing'))
    add('arasag_c4', i, T.short_req(x['q'], x['model'], x['answer']))
for l in open(f'{a.priv}/points-test.jsonl'):
    d = json.loads(l)
    if d['id'].split(':')[-1] == 'v3': sets['points-test'].append({'id': d['id'], 'req': d['req']})
for name, items in sets.items():
    with open(f'{a.reqs}/{name}.jsonl', 'w') as f:
        for it in items: f.write(json.dumps(it, ensure_ascii=False) + '\n')
stats = {'rows': dict(collections.Counter(r['meta']['src'] for r in rows)), 'n_rows': len(rows), 'sets': {k: len(v) for k, v in sets.items()},
         'labels': {c: collections.Counter(r['meta']['labels'].get(c) for r in rows if r['meta']['src'].startswith('c4-') and c in r['meta']['labels']) for c in T.CODES}}
json.dump(stats, open(f'{a.rows}/build-stats.json', 'w'), indent=1, default=str)
print(json.dumps(stats, default=str))
