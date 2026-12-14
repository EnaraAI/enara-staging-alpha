# Anti-cheat accuracy test (docs/lms/ANTI_CHEAT_ACCURACY.md), step 4: the INNOCENT written answers.
# Builds "classes": groups of real answers to the same question, as a teacher would see them. Every answer here was written by a
# different real person on their own (or, for the lms-test Mishkat simulation, by a simulated learner), so every pair inside a class
# is an innocent pair. The synthetic copies are made later (gen_cheats.mjs) and added to these classes.
#
# Sources (all public, anonymised; nothing here is committed: run it to rebuild the data in a folder of your choice):
#   Arabic  msim    lms-test Mishkat simulation dataset (branch claude/lms-sa-17-mishkat-sim, mishkat-sim/dataset.json), 12 questions x 30
#           arasag  AR-ASAG, real university short answers, 48 questions (CC BY 4.0)
#           araes   AR-AES, real university exam answers, 12 questions, real class groups (Group_ID) (CC BY 4.0)
#           laila   LAILA, real Arabic essays, 8 prompts (sampled into classes of 30). CC BY-NC-ND 4.0: innocent baseline only, never
#                   copied or rewritten (no derivatives), nothing committed.
#   English sci     SciEntsBank, real grade 3-6 short answers, 195 questions (CC BY 4.0)
#           persuade PERSUADE 2.0, real grade 6-12 essays, 15 prompts, 7 of them source-based (CC BY 4.0)
# Usage: python3 prep_written.py <ext dir with the downloads> <simds.json> <out.json>
# Split: questions alternate between "dev" (thresholds are chosen there) and "test" (numbers are reported there), per source.
import json, random, re, sys, os
import pandas as pd

EXT, SIMDS, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
rng = random.Random(20261214)
classes = []

def clean(t):
    t = re.sub(r'[ ​-‏﻿]', ' ', str(t))
    return re.sub(r'[ \t]+', ' ', t).strip()

def add_class(lang, source, kind, qid, qtext, answers, reference=None, source_text=None, cls_suffix=''):
    answers = [a for a in answers if len(clean(a[1])) >= 3]
    if len(answers) < 8: return
    classes.append({'id': f'{source}:{qid}{cls_suffix}', 'license': 'nc-nd' if source == 'laila' else ('repo' if source == 'msim' else 'cc-by'), 'lang': lang, 'source': source, 'kind': kind, 'questionId': f'{source}:{qid}',
                    'question': clean(qtext)[:1500], 'reference': clean(reference)[:3000] if reference else None,
                    'sourceText': clean(source_text)[:6000] if source_text else None,
                    'answers': [{'id': f'{source}:{qid}{cls_suffix}:{sid}', 'student': f'{source}:{sid}', 'text': clean(t)} for sid, t in answers]})

def chunks(items, size, n_max):
    items = items[:]; rng.shuffle(items); out = []
    for i in range(0, len(items) - size + 1, size):
        out.append(items[i:i + size])
        if len(out) >= n_max: break
    return out

# ---- Arabic ----
ds = json.load(open(SIMDS))
qtext = {q['id']: (q['text'], q['type'], c['key']) for c in ds['classes'] for q in c['questions']}
for qid, (t, typ, ck) in qtext.items():
    ans = [(a['studentId'], a['text']) for a in ds['answers'] if a['questionId'] == qid]
    add_class('ar', 'msim', 'essay' if typ == 'essay' else 'short', qid, t, ans)

raw = open(f'{EXT}/arasag/gold.txt', encoding='utf-8', errors='replace').read().splitlines()
R = re.compile(r'^\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+\[(\d+)\]\s*(.+?)\s*$')
asag = []
for line in raw:
    if line.strip().startswith('Question:'):
        asag.append({'q': line.split('Question:', 1)[1], 'ref': '', 'ans': []}); continue
    if asag and line.strip().startswith('Answer:') and not asag[-1]['ref']:
        asag[-1]['ref'] = line.split('Answer:', 1)[1]; continue
    m = R.match(line)
    if m and asag: asag[-1]['ans'].append((f"q{len(asag)}s{m.group(4)}", m.group(5)))
for i, cur in enumerate(asag): add_class('ar', 'arasag', 'short', f'Q{i + 1:02d}', cur['q'], cur['ans'], cur['ref'])

a = pd.read_csv(f'{EXT}/araes/araes.csv')
for (q, g), df in a.groupby(['Question_ID', 'Group_ID']):
    rows = [(f'g{g}-{e}', t) for e, t in zip(df.Essay_ID, df.Essay)]
    parts = [rows] if len(rows) <= 40 else chunks(rows, 30, 9)
    for i, part in enumerate(parts):
        add_class('ar', 'araes', 'short' if pd.Series([len(str(t).split()) for _, t in part]).median() < 40 else 'essay', q, f'AR-AES {q}', part, cls_suffix=f'-g{g}-{i}')

l = pd.read_csv(f'{EXT}/laila/essays_and_scores/all_essays_with_indivdual_rater_scores.csv', dtype={'essay_id': str, 'prompt_id': str})
for p, df in l.groupby('prompt_id'):
    pr = json.load(open(f'{EXT}/laila/prompts/prompt{p}.json'))
    rows = list(zip(df.essay_id, df.essay))
    for i, part in enumerate(chunks(rows, 30, 6)):
        add_class('ar', 'laila', 'essay', f'P{p}', pr.get('prompt_text', ''), part, cls_suffix=f'-c{i}')

# ---- English ----
s = pd.concat([pd.read_parquet(f'{EXT}/sci/{f}.parquet') for f in ['train-00001', 'test-ua-00001', 'test-uq-00001', 'test-ud-00001']])
for qi, (q, df) in enumerate(sorted(s.groupby('question'), key=lambda x: x[0])):
    rows = list(zip(df.id, df.student_answer)); rng.shuffle(rows)
    add_class('en', 'sci', 'short', f'Q{qi:03d}', q, rows[:40], df.reference_answer.iloc[0])

p = pd.read_csv(f'{EXT}/persuade/train.csv', low_memory=False)
for pi, (pn, df) in enumerate(sorted(p.groupby('prompt_name'), key=lambda x: x[0])):
    rows = list(zip(df.essay_id_comp, df.full_text))
    src = df.source_text.iloc[0] if df.task.iloc[0] == 'Text dependent' else None
    for i, part in enumerate(chunks(rows, 30, 4)):
        add_class('en', 'persuade', 'essay', f'P{pi:02d}', df.assignment.iloc[0], part, source_text=src, cls_suffix=f'-c{i}')

# dev/test split by question, alternating within each source
qs = {}
for c in classes: qs.setdefault(c['source'], []).append(c['questionId'])
order = {src: {q: i for i, q in enumerate(dict.fromkeys(v))} for src, v in qs.items()}
for c in classes: c['split'] = 'dev' if order[c['source']][c['questionId']] % 2 == 0 else 'test'

json.dump({'classes': classes}, open(OUT, 'w'), ensure_ascii=False)
from collections import Counter
cnt = Counter(); ans = Counter(); pairs = Counter()
for c in classes:
    k = (c['lang'], c['source'], c['kind'], c['split']); cnt[k] += 1; n = len(c['answers']); ans[k] += n; pairs[k] += n * (n - 1) // 2
for k in sorted(cnt): print(k, 'classes', cnt[k], 'answers', ans[k], 'pairs', pairs[k])
