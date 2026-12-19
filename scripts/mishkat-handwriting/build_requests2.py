# Round 2: r3 requests for the true text and each reading (A, B, C) of every page. Usage: build_requests2.py sample.json ocr2.json rubric.json out.jsonl
import json, sys
sample = {x['id']: x for x in json.load(open(sys.argv[1]))}
rows = json.load(open(sys.argv[2]))['rows']
rubric = json.load(open(sys.argv[3]))
TASK = 'اكتب فقرة في موضوع من اختيارك.'
n = 0
with open(sys.argv[4], 'w') as f:
    for r in rows:
        if not all('ocr' in r.get(k, {}) for k in 'ABC'): continue   # only pages every reading finished, so the three compare on the same pages
        for g, text in (('clean', sample[r['id']]['text']), ('A', r['A']['ocr']), ('B', r['B']['ocr']), ('C', r['C']['ocr'])):
            f.write(json.dumps({'id': r['id'], 'group': g, 'req': {'lang': 'ar', 'type': 'essay', 'subject': 'Arabic', 'grade_level': '', 'question': TASK, 'rubric': rubric, 'answer': text}}, ensure_ascii=False) + '\n'); n += 1
print(f'REQUESTS {n}')
