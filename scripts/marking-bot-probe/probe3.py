# Probe 3: the 7 test essays (QAES topic 1, communication) with the LAILA prompt on the same topic instead of my paraphrase.
import glob, hashlib, hmac, json, os, sys, urllib.request
EP = os.environ['MISHKAT7B_ENDPOINT'].rstrip('/')
KEY = hmac.new(os.environ['MAINTENANCE_CI_TOKEN'].strip().encode(), b'mishkat7b/v1', hashlib.sha256).hexdigest()
sys.path.insert(0, os.path.dirname(__file__))
os.system('git clone -q --depth 1 https://gitlab.com/bigirqu/laila.git /tmp/laila')
P = {int(json.load(open(f))['prompt_id']): json.load(open(f))['prompt_text'] for f in glob.glob('/tmp/laila/prompts/prompt*.json')}
hits = {k: v for k, v in P.items() if any(w in v for w in ('الاتصال', 'التواصل', 'الجوال', 'البريد'))}
print('LAILA prompts on communication:', {k: len(v.split()) for k, v in hits.items()})
for k, v in hits.items(): print(f'prompt {k} first words:', ' '.join(v.split()[:12]))
L = lambda *a: list(a)
ESSAY = [
  ('task_completion', 'إنجاز المطلوب', L('لا يتناول الموضوع', 'يتناول جزءًا من المطلوب', 'يجيب عن الفكرة الرئيسة للمطلوب ولو كانت تفصيلة ضعيفة')),
  ('grammar_accuracy', 'صحة القواعد', L('معظم الجمل فيها أخطاء تجعلها صعبة الفهم', 'أخطاء في جمل كثيرة لكن كل جملة مفهومة', 'معظم الجمل صحيحة')),
  ('vocabulary_range', 'ثراء المفردات', L('مفردات بسيطة جدًا أو مكررة، أو كلمات خاطئة تشوش المعنى', 'مفردات مناسبة', 'مفردات متنوعة تناسب الموضوع والمستوى ولو كانت بسيطة')),
  ('organisation', 'التنظيم والترابط', L('لا ترتيب واضح للأفكار', 'قائمة أفكار تربطها و/ثم فقط', 'ترتيب واضح وأدوات ربط متنوعة وكل فكرة مطورة')),
]
rub = [{'id': c, 'title': t, 'levels': [{'points': i, 'descriptor': d} for i, d in enumerate(lv)]} for c, t, lv in ESSAY]
def grade(q, a):
    body = json.dumps({'lang': 'ar', 'type': 'essay', 'subject': 'Arabic', 'grade_level': '', 'question': q, 'rubric': rub, 'answer': a}).encode()
    r = urllib.request.urlopen(urllib.request.Request(f'{EP}/grade', body, {'Authorization': f'Bearer {KEY}', 'Content-Type': 'application/json'}), timeout=240)
    return {c['id']: c['level'] for c in json.load(r)['criteria']}
d = json.load(open(sys.argv[1]))
keys = [8, 4, 4, 5, 4, 4, 8]
for k, q in hits.items():
    out = []
    for i, p in enumerate(d['papers'][:7]):
        g = grade(q, p['answer']); out.append(sum(v or 0 for v in g.values()))
    print(f'prompt {k}: Mishkat {out} vs key {keys}')
out = [sum(v or 0 for v in grade('', p['answer']).values()) for p in d['papers'][:7]]
print(f'no question: Mishkat {out} vs key {keys}')
