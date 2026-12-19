# Probe 2 (owner, 19 Dec 2026: "the bot must mark every paper"): does Mishkat r3 as served give long essays full marks in general, or
# only these 7? Runs LAILA's 200 held-out essays (never trained on) through the live service twice: the bot's rubric (4 criteria, no
# mechanics) and the evaluation's rubric (all 5), and reports agreement with the human labels by essay length. Then the 7 test essays
# with both rubrics next to the teacher key. Prints numbers only; the key is derived on the runner and never printed.
import csv, glob, hashlib, hmac, json, os, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor

EP = os.environ['MISHKAT7B_ENDPOINT'].rstrip('/')
KEY = hmac.new(os.environ['MAINTENANCE_CI_TOKEN'].strip().encode(), b'mishkat7b/v1', hashlib.sha256).hexdigest()
L = lambda *a: list(a)
ESSAY = [
  ('task_completion', 'إنجاز المطلوب', L('لا يتناول الموضوع', 'يتناول جزءًا من المطلوب', 'يجيب عن الفكرة الرئيسة للمطلوب ولو كانت تفصيلة ضعيفة')),
  ('grammar_accuracy', 'صحة القواعد', L('معظم الجمل فيها أخطاء تجعلها صعبة الفهم', 'أخطاء في جمل كثيرة لكن كل جملة مفهومة', 'معظم الجمل صحيحة')),
  ('vocabulary_range', 'ثراء المفردات', L('مفردات بسيطة جدًا أو مكررة، أو كلمات خاطئة تشوش المعنى', 'مفردات مناسبة', 'مفردات متنوعة تناسب الموضوع والمستوى ولو كانت بسيطة')),
  ('organisation', 'التنظيم والترابط', L('لا ترتيب واضح للأفكار', 'قائمة أفكار تربطها و/ثم فقط', 'ترتيب واضح وأدوات ربط متنوعة وكل فكرة مطورة')),
  ('mechanics', 'الإملاء وعلامات الترقيم', L('أخطاء في معظم الجمل وبعض الكلمات صعبة التعرف', 'أخطاء في عدة جمل', 'أخطاء في جمل قليلة فقط')),
]
def rubric(codes): return [{'id': c, 'title': t, 'levels': [{'points': i, 'descriptor': d} for i, d in enumerate(lv)]} for c, t, lv in ESSAY if c in codes]
BOT = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation']
FULL = BOT + ['mechanics']

def grade(q, a, codes):
    body = json.dumps({'lang': 'ar', 'type': 'essay', 'subject': 'Arabic', 'grade_level': '', 'question': q, 'rubric': rubric(codes), 'answer': a}).encode()
    for _ in range(3):
        try:
            r = urllib.request.urlopen(urllib.request.Request(f'{EP}/grade', body, {'Authorization': f'Bearer {KEY}', 'Content-Type': 'application/json'}), timeout=200)
            return {c['id']: c['level'] for c in json.load(r)['criteria']}
        except Exception as e: err = e
    return None

b = lambda v: 0 if v <= 1 else (1 if v <= 3 else 2)
os.system('git clone -q --depth 1 https://gitlab.com/bigirqu/laila.git /tmp/laila')
P = {int(json.load(open(f))['prompt_id']): json.load(open(f))['prompt_text'] for f in glob.glob('/tmp/laila/prompts/prompt*.json')}
ids = set(json.load(open(sys.argv[1])))
rows = [r for r in csv.DictReader(open('/tmp/laila/essays_and_scores/all_essays_with_indivdual_rater_scores.csv', encoding='utf-8')) if r['essay_id'] in ids]
print('laila held-out essays found:', len(rows))
def human(r): return {'task_completion': min(2, max(0, round(float(r['relevance'])))), 'grammar_accuracy': b(float(r['grammar'])), 'vocabulary_range': b(float(r['vocabulary'])), 'organisation': b(float(r['organization'])), 'mechanics': b(float(r['mechanics']))}
urllib.request.urlopen(urllib.request.Request(f'{EP}/warm', b'', {'Authorization': f'Bearer {KEY}'}, method='POST'), timeout=240)
for name, codes in (('bot rubric (4, no mechanics)', BOT), ('eval rubric (5)', FULL)):
    with ThreadPoolExecutor(16) as ex: preds = list(ex.map(lambda r: grade(P.get(int(r['prompt_id']), ''), r['essay'], codes), rows))
    buckets = {}
    for r, p in zip(rows, preds):
        if not p or any(p.get(c) is None for c in BOT): continue
        w = len(r['essay'].split()); k = '<200 words' if w < 200 else ('200-299' if w < 300 else '300+')
        h = human(r); bk = buckets.setdefault(k, {'n': 0, 'exact': 0, 'cells': 0, 'pred': 0, 'hum': 0, 'alltop': 0, 'humtop': 0})
        bk['n'] += 1; bk['alltop'] += all(p[c] == 2 for c in BOT); bk['humtop'] += all(h[c] == 2 for c in BOT)
        for c in BOT: bk['cells'] += 1; bk['exact'] += p[c] == h[c]; bk['pred'] += p[c]; bk['hum'] += h[c]
    print(f'\n== LAILA held-out, {name}')
    for k in ('<200 words', '200-299', '300+'):
        x = buckets.get(k)
        if x: print(f"{k}\tn={x['n']}\texact={x['exact']/x['cells']:.2f}\tmean Mishkat /8={x['pred']/x['n']:.2f}\tmean human /8={x['hum']/x['n']:.2f}\tall-top Mishkat={x['alltop']}\tall-top human={x['humtop']}")

d = json.load(open(sys.argv[2]))
key = {1: (2, 4, 4, 4), 2: (1, 3, 3, 3), 3: (1, 3, 2, 3), 4: (2, 2, 2, 2), 5: (2, 2, 2, 1), 6: (1, 2, 2, 2), 7: (2, 4, 5, 5)}  # relevance, structure, vocabulary, organization (QAES)
print('\n== 7 test essays (teacher key mapped like LAILA: task, grammar, vocabulary, organisation)')
for i, p in enumerate(d['papers'][:7], 1):
    rel, st, vo, org = key[i]; h = [min(2, rel), b(st), b(vo), b(org)]
    g4 = grade(d['question'], p['answer'], BOT); g5 = grade(d['question'], p['answer'], FULL)
    f = lambda g: '-' if not g or any(g.get(c) is None for c in BOT) else f"{sum(g[c] for c in BOT)}/8 {[g[c] for c in BOT]}"
    print(f"{p['paper']}\twords={len(p['answer'].split())}\tkey {sum(h)}/8 {h}\tbot rubric {f(g4)}\teval rubric {f(g5)}")
