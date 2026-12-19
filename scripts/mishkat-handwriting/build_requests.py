# Handwriting test, step 3 (CPU): one r3 request for the true text and one for Claude's reading of each page, same neutral task and
# the platform's Arabic essay rubric with spelling (mechanics) included.
# Usage: python -I build_requests.py sample.json ocr.json rubric_ar_essay.json requests.jsonl
import json, sys
sample = {x['id']: x for x in json.load(open(sys.argv[1]))}
ocr = json.load(open(sys.argv[2]))['rows']
rubric = json.load(open(sys.argv[3]))
TASK = 'اكتب فقرة في موضوع من اختيارك.'
n = 0
with open(sys.argv[4], 'w') as f:
    for o in ocr:
        if 'ocr' not in o or not o['ocr'].strip(): continue
        for group, text in (('clean', sample[o['id']]['text']), ('ocr', o['ocr'])):
            req = {'lang': 'ar', 'type': 'essay', 'subject': 'Arabic', 'grade_level': '', 'question': TASK, 'rubric': rubric, 'answer': text}
            f.write(json.dumps({'id': o['id'], 'group': group, 'req': req}, ensure_ascii=False) + '\n'); n += 1
print(f'REQUESTS {n} ({n // 2} pages x 2)')
