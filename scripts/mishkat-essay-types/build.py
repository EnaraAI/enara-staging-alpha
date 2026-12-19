# Essay-type test, step 1 (CPU): LAILA's 200 held-out essays (r3 never trained on them) and all 195 QAES essays (never trained on),
# each labelled with its prompt's genre, one r3 request each (question = the prompt's own Arabic text, the LMS Arabic essay rubric
# with all 5 criteria). Writes requests.jsonl and labels.json (numbers only). Prints the prompt texts so the genre labels can be checked.
# Usage: python -I build.py DATA_DIR rubric.json requests.jsonl labels.json [N_PER_GROUP]
import csv, glob, json, os, sys
csv.field_size_limit(10 ** 9)
D, rubric = sys.argv[1], json.load(open(sys.argv[2]))
TR = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']
LC = dict(zip(TR, ['relevance', 'grammar', 'vocabulary', 'organization', 'mechanics']))
LR = dict(zip(TR, ['Rel', 'Grm', 'Voc', 'Org', 'Mec']))
QC = dict(zip(TR, ['relevance', 'structure', 'vocabulary', 'organization', 'mechanics']))
# LAILA paper (Table 3): explanatory P1 sports, P5 heritage, P7 staying up late; persuasive P2, P3, P4, P6, P8. QAES set 1 = LAILA P4, set 2 = P3.
GENRE = {1: 'explanatory', 5: 'explanatory', 7: 'explanatory', 2: 'persuasive', 3: 'persuasive', 4: 'persuasive', 6: 'persuasive', 8: 'persuasive'}
def lvl(t, v):
    v = float(v)
    return int(min(2, max(0, round(v)))) if t == 'task_completion' else (0 if v <= 1 else (1 if v <= 3 else 2))
def opt(t, v):
    try: return lvl(t, v)
    except (TypeError, ValueError): return None
rd = lambda p: list(csv.DictReader(open(p, encoding='utf-8-sig')))
P = {}
for f in glob.glob(os.path.join(D, 'laila', 'prompts', 'prompt*.json')):
    d = json.load(open(f, encoding='utf-8')); P[int(d['prompt_id'])] = d['prompt_text']
for k in sorted(P): print(f'PROMPT P{k} [{GENRE.get(k)}]: {P[k][:220]}')
hold = {str(x) for x in json.load(open(os.path.join(D, 'laila_heldout_summary.json')))['results']['laila']['sampledIds']}
items, labels = [], {}
for r in rd(os.path.join(D, 'laila', 'essays_and_scores', 'all_essays_with_indivdual_rater_scores.csv')):
    if r['essay_id'] not in hold: continue
    pid = int(r['prompt_id']); k = f"laila-{r['essay_id']}"
    labels[k] = {'src': 'laila', 'prompt': f'P{pid}', 'genre': GENRE[pid], 'words': len(r['essay'].split()),
                 'y': [lvl(t, r[LC[t]]) for t in TR], 'r1': [opt(t, r.get(f'{LR[t]}_R1')) for t in TR], 'r2': [opt(t, r.get(f'{LR[t]}_R2')) for t in TR]}
    items.append({'id': k, 'group': 'clean', 'req': {'lang': 'ar', 'type': 'essay', 'subject': 'Arabic', 'grade_level': '', 'question': P[pid], 'rubric': rubric, 'answer': r['essay']}})
S = {r['essay_id']: r for r in rd(os.path.join(D, 'qaes_scores.csv'))}
T = {r['essay_id']: r for r in rd(os.path.join(D, 'qaes_texts.csv'))}
for eid, s in S.items():
    pid = {'1': 4, '2': 3}[s['essay_set']]; k = f'qaes-{eid}'; text = T[eid]['text']
    labels[k] = {'src': 'qaes', 'prompt': f'Q{s["essay_set"]}', 'genre': 'persuasive', 'words': len(text.split()),
                 'y': [lvl(t, s[f'{QC[t]}_fn']) for t in TR], 'r1': [lvl(t, s[f'{QC[t]}_r1']) for t in TR], 'r2': [lvl(t, s[f'{QC[t]}_r2']) for t in TR]}
    items.append({'id': k, 'group': 'clean', 'req': {'lang': 'ar', 'type': 'essay', 'subject': 'Arabic', 'grade_level': '', 'question': P[pid], 'rubric': rubric, 'answer': text}})
# Optional sample (free CPU run): N per group, seed fixed; LAILA persuasive takes its P3/P4 essays (the QAES topics) first.
if len(sys.argv) > 5 and int(sys.argv[5]) > 0:
    import random
    n, rng = int(sys.argv[5]), random.Random(20261219)
    grp = lambda k: 'qaes' if labels[k]['src'] == 'qaes' else 'laila-' + labels[k]['genre']
    keep = set()
    for g in ('laila-explanatory', 'laila-persuasive', 'qaes'):
        ks = sorted(k for k in labels if grp(k) == g); rng.shuffle(ks)
        if g == 'laila-persuasive': ks.sort(key=lambda k: labels[k]['prompt'] not in ('P3', 'P4'))
        keep |= set(ks[:n])
    items = [it for it in items if it['id'] in keep]; labels = {k: v for k, v in labels.items() if k in keep}
with open(sys.argv[3], 'w') as f:
    for it in items: f.write(json.dumps(it, ensure_ascii=False) + '\n')
json.dump(labels, open(sys.argv[4], 'w'))
from collections import Counter
print('COUNTS', dict(Counter((v['src'], v['prompt'], v['genre']) for v in labels.values())))
print('REQUESTS', len(items))
