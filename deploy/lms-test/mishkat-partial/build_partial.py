# Mishkat partial credit, step 2 data (owner GO 15 Dec 2026, PLAN_PARTIAL_CREDIT_2.md; LMS track): per-point "is this point present: yes/no"
# training examples for a small LoRA on top of Mishkat r3, from PUBLIC HUMAN-MARKED Arabic short answers only: AR-ASAG (Ouahrani & Bennouar,
# CC BY 4.0; 48 questions, 2,132 answers, two human graders, 0-5). No model-made labels: the human mark sets HOW MANY of an answer's points
# count (round(mark/5 x n)), and a plain word-overlap rank (no model) picks WHICH. Never the Egyptian history set (Zenodo 18630360) nor QAES.
# The model answer is split into points exactly as the LMS eval does (mishkatEvalExams.ts pointsOf). The prompt is the serving format
# (deploy/modal/mishkat-allam/app.py build_prompt; build_sft.py SYS), in the wordings the evaluation uses (v3 mostly, v1 and v2 sometimes).
# Every 10th question is held out (heldout-arasag.jsonl) for a sanity check; no Egyptian or QAES item is ever involved.
# Texts are written only to the output dir (runner -> a private Modal volume); never committed.
# Usage: python build_partial.py --arasag arasag.txt --out DIR
import argparse, collections, json, random, re

SYS = ('You are Mishkat, ENARA\'s marker. Mark the student\'s answer with the rubric given in the message: for each criterion choose one '
       'level number from that criterion\'s own levels, using only the level descriptions. Reply with JSON only: {"criteria": {"<code>": '
       '{"level": <number>, "reason": "<one short line>"}}}, with every rubric code once, in the rubric order. Write the reasons in the '
       'language of the answer.')
GENERIC = ['سؤال قصير. أجب إجابة قصيرة.', 'سؤال من امتحان. أجب إجابة قصيرة.', 'أجب عن السؤال إجابة قصيرة.']
V1_LEVELS = ['ناقصة أو خاطئة', 'مذكورة بشكل صحيح']
V2_LEVELS = ['الإجابة لا تذكر هذه النقطة ولا معناها', 'الإجابة تذكر هذه النقطة أو معناها، ولو بكلمات أخرى أو باختصار']
REASON = ['لا تذكر الإجابة هذه النقطة.', 'تذكر الإجابة هذه النقطة.']
STOP = set('في من على إلى عن مع أو و ثم أن إن كان التي الذي التى الذى هي هو هذه هذا ذلك تلك كل ما لا لم قد بين عند حتى أي أى'.split())


def points_of(model):   # mishkatEvalExams.ts pointsOf
    out = []
    for raw in re.split(r'\s*[,،]\s*', re.sub(r'[.。]\s*$', '', model)):
        p = re.sub(r'^و\s+', '', raw.strip())
        if not p: continue
        if out and len(p.split()) < 2: out[-1] += ' ' + p
        else: out.append(p)
    return out or [model.strip()]


def norm(w):
    w = re.sub(r'[ً-ْـ]', '', w)
    w = re.sub('[إأآا]', 'ا', w).replace('ى', 'ي').replace('ة', 'ه')
    w = re.sub(r'^(وال|بال|كال|فال|لل|ال|و)', '', w)
    return w


def words(t): return {norm(w) for w in re.findall(r'[؀-ۿ]+', t) if w not in STOP and len(norm(w)) >= 2}


def overlap(point, answer):
    P, A = words(point), words(answer)
    if not P: return 0.0
    hit = sum(1 for p in P if p in A or any(len(p) >= 4 and (p[:4] == a[:4]) for a in A))
    return hit / len(P)


def read_arasag(path):
    R = re.compile(r'^\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+\[\d+\]\s*(.+?)\s*$')
    q = a = None; qi = -1; rows = []
    for line in open(path, encoding='utf-8', errors='replace').read().splitlines():
        s = line.strip()
        if re.match(r'^(Question|السؤال)\s*[:：]', s): q = s.split(':', 1)[1].strip(); qi += 1; continue
        if re.match(r'^(Answer|الإجابة|الجواب)\s*[:：]', s): a = s.split(':', 1)[1].strip(); continue
        m = R.match(line)
        if m and m.group(4).strip(): rows.append({'q': q or '', 'model': a or '', 'qi': qi, 'g1': float(m.group(1)), 'g2': float(m.group(2)), 'avg': float(m.group(3)), 'ans': m.group(4).strip()})
    return rows


def example(rng, question, model, point, answer, label, meta):
    v = rng.choices(['v3', 'v2', 'v1'], [0.6, 0.2, 0.2])[0]
    title, levels = (point, V1_LEVELS) if v == 'v1' else (f'النقطة: {point}', V2_LEVELS)
    crit = [{'code': 'point_1', 'title': title, 'levels': [{'level': i, 'description': d} for i, d in enumerate(levels)]}]
    stem = question if rng.random() < 0.7 else rng.choice(GENERIC)
    task = stem + '\nالإجابة النموذجية: ' + (model if v == 'v2' else point)
    user = 'Rubric (JSON):\n' + json.dumps({'criteria': crit}, ensure_ascii=False) + f'\n\nTask:\n{task}' + f'\n\nStudent answer:\n{answer}'
    out = {'criteria': {'point_1': {'level': int(label), 'reason': REASON[int(label)]}}}
    return {'messages': [{'role': 'system', 'content': SYS}, {'role': 'user', 'content': user}, {'role': 'assistant', 'content': json.dumps(out, ensure_ascii=False)}],
            'meta': {**meta, 'variant': v, 'labels': {'point_1': int(label)}}}


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--arasag', required=True); ap.add_argument('--out', required=True); ap.add_argument('--neg', type=float, default=0.15)
    a = ap.parse_args(); rng = random.Random(20261215)
    rows = read_arasag(a.arasag)
    qs = sorted({r['qi'] for r in rows}); hold = set(qs[::10])
    train, held, stats = [], [], collections.Counter()
    allpoints = [(r['qi'], p) for r in {r['qi']: r for r in rows}.values() for p in points_of(r['model'])]
    for i, r in enumerate(rows):
        pts = points_of(r['model']); n = len(pts)
        k = min(n, max(0, int(r['avg'] / 5 * n + 0.5)))   # how many points count: from the human mark
        order = sorted(range(n), key=lambda j: (-overlap(pts[j], r['ans']), j))   # which: plain word overlap
        yes = set(order[:k])
        split = 'heldout' if r['qi'] in hold else 'train'
        for j, p in enumerate(pts):
            e = example(rng, r['q'], r['model'], p, r['ans'], 1 if j in yes else 0, {'src': 'arasag-point', 'split': split, 'id': f'arasag-{i}-p{j + 1}', 'qi': r['qi'], 'avg': r['avg'], 'n': n})
            (held if split == 'heldout' else train).append(e); stats[f'{split}_label{1 if j in yes else 0}'] += 1
        if split == 'train' and rng.random() < a.neg:   # an easy negative: a point from another question
            oq, op = rng.choice([x for x in allpoints if x[0] != r['qi'] and x[0] not in hold])
            train.append(example(rng, r['q'], r['model'], op, r['ans'], 0, {'src': 'arasag-neg', 'split': 'train', 'id': f'arasag-{i}-neg', 'qi': r['qi']})); stats['train_neg'] += 1
    rng.shuffle(train)
    with open(f'{a.out}/partial-train.jsonl', 'w') as f:
        for e in train: f.write(json.dumps(e, ensure_ascii=False) + '\n')
    with open(f'{a.out}/heldout-arasag.jsonl', 'w') as f:
        for e in held: f.write(json.dumps(e, ensure_ascii=False) + '\n')
    s = {'answers': len(rows), 'questions': len(qs), 'heldOutQuestions': sorted(hold), 'train': len(train), 'heldout': len(held), **stats,
         'variants': dict(collections.Counter(e['meta']['variant'] for e in train))}
    json.dump(s, open(f'{a.out}/partial-stats.json', 'w'), indent=1); print(json.dumps(s))


if __name__ == '__main__':
    main()
