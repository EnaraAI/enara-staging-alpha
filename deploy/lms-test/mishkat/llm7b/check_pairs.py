# Mishkat 7B round 3 (owner go via the LMS session, 2 Dec 2026): ask DeepSeek whether each extracted model answer is a correct, coherent
# answer to its question (OCR/extraction can garble them), 10 pairs per call, through lms-test's llm-compare route (does not reserve test
# spend; LMSTEST_MAINTENANCE_TOKEN never printed), at most 4 calls in flight. Output: the keys of the bad pairs (no text published).
# Usage: python check_pairs.py pairs.json out.json
import json, os, sys, time, urllib.request, hashlib
from concurrent.futures import ThreadPoolExecutor
MT = os.environ['LMSTEST_MAINTENANCE_TOKEN']; use = {'in': 0, 'out': 0, 'calls': 0, 'failed': 0}
SYS = ('You check items extracted by OCR from Saudi school answer keys. For each item decide whether the model answer is a correct, coherent '
       'answer to the question (minor wording or OCR spelling slips are fine; wrong facts, the answer to a different question, cut-off or '
       'garbled meaning are not). Reply with JSON only: [{"i": <number>, "ok": true|false}] for every item.')
def call(user):
    body = json.dumps({'system': SYS, 'messages': [{'role': 'user', 'content': user}], 'max_tokens': 800}).encode()
    for i in range(3):
        try:
            r = json.loads(urllib.request.urlopen(urllib.request.Request('https://lms-test.enara.app/api/maintenance/llm-compare', data=body, headers={'Authorization': f'Bearer {MT}', 'Content-Type': 'application/json'}), timeout=180).read())
            if r.get('ok'):
                u = r.get('usage') or {}; use['in'] += u.get('input_tokens', 0); use['out'] += u.get('output_tokens', 0); use['calls'] += 1
                t = r.get('text') or ''; return json.loads(t[t.index('['): t.rindex(']') + 1])
        except Exception: pass
        time.sleep(5 * (i + 1))
    use['failed'] += 1; return None
key = lambda q: hashlib.md5((q['meta']['source_url'] + '\n' + q['question']).encode()).hexdigest()
P = json.load(open(sys.argv[1])); batches = [P[i:i + 10] for i in range(0, len(P), 10)]
def run(b):
    r = call('\n\n'.join(f"[{i}] Question: {q['question']}\nModel answer: {q['model_answer']}" for i, q in enumerate(b)))
    if r is None: return [None] * len(b)
    ok = {int(x.get('i', -1)): bool(x.get('ok')) for x in r if isinstance(x, dict)}
    return [ok.get(i) for i in range(len(b))]
with ThreadPoolExecutor(4) as ex: res = [v for r in ex.map(run, batches) for v in r]
bad = [key(q) for q, v in zip(P, res) if v is False]
json.dump({'bad': bad, 'checked': sum(v is not None for v in res), 'total': len(P), 'usage': use, 'usdEstimate': round(use['in'] / 1e6 * 0.5 + use['out'] / 1e6 * 2, 2)}, open(sys.argv[2], 'w'))
print(json.dumps({'bad': len(bad), 'checked': sum(v is not None for v in res), 'total': len(P), 'usage': use}))
