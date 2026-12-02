# Mishkat ALLaM serving probe (no real student data; a sample answer written for the probe): cold start, warm latency, batch.
# Usage: URL=... TOKEN=... python probe.py out.json   (TOKEN never printed)
import json, os, sys, time, urllib.request
URL, TOKEN = os.environ['URL'].rstrip('/'), os.environ['TOKEN']
RUB_AR = [{'id': 'task_completion', 'title': 'إنجاز المطلوب', 'levels': [{'points': 0, 'descriptor': 'لا يتناول الموضوع'}, {'points': 1, 'descriptor': 'يتناول جزءًا من المطلوب'}, {'points': 2, 'descriptor': 'يجيب عن الفكرة الرئيسة للمطلوب'}]},
          {'id': 'grammar_accuracy', 'title': 'صحة القواعد', 'levels': [{'points': 0, 'descriptor': 'معظم الجمل فيها أخطاء تجعلها صعبة الفهم'}, {'points': 1, 'descriptor': 'أخطاء في جمل كثيرة لكن كل جملة مفهومة'}, {'points': 2, 'descriptor': 'معظم الجمل صحيحة'}]},
          {'id': 'mechanics', 'title': 'الإملاء وعلامات الترقيم', 'levels': [{'points': 0, 'descriptor': 'أخطاء في معظم الجمل'}, {'points': 1, 'descriptor': 'أخطاء في عدة جمل'}, {'points': 2, 'descriptor': 'أخطاء في جمل قليلة فقط'}]}]
REQ = {'lang': 'ar', 'type': 'essay', 'subject': 'لغتي', 'grade_level': 6, 'question': 'اكتب فقرة عن أهمية القراءة في حياة الطالب.', 'rubric': RUB_AR,
       'answer': 'القراءه مهمه جدا للطالب لانها تزيد معلوماته وتوسع خياله. عندما اقرا كتاب اتعلم كلمات جديده. كذالك القراءة تساعدني في الدراسه وتخليني افهم الدروس اكثر.'}
REQ_EN = {'lang': 'en', 'type': 'short_answer', 'subject': 'english', 'grade_level': 7, 'question': 'Why do plants need sunlight?', 'model_answer': 'Plants use sunlight to make their food by photosynthesis.',
          'rubric': [{'id': 'content', 'title': 'Content', 'levels': [{'points': 0, 'descriptor': 'wrong or missing'}, {'points': 1, 'descriptor': 'partly correct'}, {'points': 2, 'descriptor': 'correct and complete'}]},
                     {'id': 'grammar_accuracy', 'title': 'Grammar', 'levels': [{'points': 0, 'descriptor': 'errors block the meaning'}, {'points': 1, 'descriptor': 'meaning clear despite errors'}]}],
          'answer': 'Plant need sunlight because they make food from it.'}
def call(path, body=None, auth=True, timeout=600):
    req = urllib.request.Request(URL + path, data=json.dumps(body).encode() if body is not None else None, method='POST' if body is not None else 'GET',
                                 headers={'Content-Type': 'application/json', **({'Authorization': f'Bearer {TOKEN}'} if auth else {})})
    t = time.time()
    try: r = urllib.request.urlopen(req, timeout=timeout); return r.status, json.loads(r.read()), time.time() - t
    except urllib.error.HTTPError as e: return e.code, {}, time.time() - t
out = {}
s, j, dt = call('/warm', {}); out['coldWarmSec'] = round(dt, 1); out['warm'] = {'status': s, **j}
s, _, _ = call('/grade', REQ, auth=False); out['noTokenStatus'] = s
lat = []
for i in range(6):
    s, j, dt = call('/grade', REQ if i % 2 == 0 else REQ_EN); lat.append(round(dt, 2))
    if i < 2: out[f'sample{i}'] = j
out['warmLatencySec'] = lat
s, j, dt = call('/grade', {'items': [REQ, REQ_EN] * 8}); out['batch16'] = {'status': s, 'sec': round(dt, 2), 'n': len(j.get('results', []))}
s, j, _ = call('/health', auth=False); out['health'] = j
json.dump(out, open(sys.argv[1], 'w'), ensure_ascii=False, indent=1); print(json.dumps(out, ensure_ascii=False, indent=1))
