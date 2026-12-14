# Picks the classmate answers DeepSeek will "copy" (gen_cheats.mjs). For each job: a source answer (the classmate who is copied) and
# a copier (another student in the same class, whose own answer is replaced by the copy in the test). Only openly licensed sources
# (CC BY 4.0) and the lms-test simulation are used; LAILA (no derivatives) is never rewritten.
# Usage: python3 make_jobs.py <written.json> <jobs.json>
import json, random, sys
from collections import Counter

W, OUT = sys.argv[1], sys.argv[2]
rng = random.Random(4242)
classes = json.load(open(W))['classes']
# jobs per (source, kind): enough copies for a trustworthy detection rate per language, within the ~$2 DeepSeek budget
PLAN = {('msim', 'short'): 64, ('msim', 'essay'): 40, ('arasag', 'short'): 150, ('araes', 'short'): 80, ('araes', 'essay'): 80,
        ('sci', 'short'): 260, ('persuade', 'essay'): 110}
MIN_WORDS = {'short': 8, 'essay': 40}
MAX_WORDS = {'short': 120, 'essay': 320}
jobs = []
for (src, kind), n in PLAN.items():
    pool = []
    for c in classes:
        if c['source'] != src or c['kind'] != kind or c['license'] == 'nc-nd': continue
        ok = [a for a in c['answers'] if MIN_WORDS[kind] <= len(a['text'].split()) <= MAX_WORDS[kind]]
        for a in ok: pool.append((c, a))
    rng.shuffle(pool)
    used_classes = Counter(); picked = []
    for c, a in pool:  # spread over classes: at most a quarter of a class (3 for small ones), so one class's copies do not dominate
        if used_classes[c['id']] >= max(3, len(c['answers']) // 4): continue
        others = [b for b in c['answers'] if b['id'] != a['id'] and b['student'] not in {j['copierStudent'] for j in picked if j['classId'] == c['id']}
                  and b['id'] not in {j['sourceAnswerId'] for j in picked if j['classId'] == c['id']}]
        if not others: continue
        cp = rng.choice(others)
        picked.append({'id': f'cp{len(jobs) + len(picked):04d}', 'lang': c['lang'], 'source': src, 'kind': kind, 'classId': c['id'], 'split': c['split'],
                       'questionId': c['questionId'], 'question': c['question'], 'sourceAnswerId': a['id'], 'sourceStudent': a['student'], 'sourceText': a['text'],
                       'copierAnswerId': cp['id'], 'copierStudent': cp['student'], 'copierText': cp['text']})
        used_classes[c['id']] += 1
        if len(picked) >= n: break
    jobs += picked
    print(src, kind, 'jobs', len(picked), 'from', len(pool), 'eligible answers')
json.dump({'jobs': jobs}, open(OUT, 'w'), ensure_ascii=False, indent=0)
print('total', len(jobs), Counter(j['lang'] for j in jobs), Counter(j['split'] for j in jobs))
