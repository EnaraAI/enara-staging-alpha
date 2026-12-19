# English essay test, Claude's marks: claude-opus-5-5 gets EXACTLY the messages Mishkat r3 gets (r3_job.build_prompt: same system prompt,
# same rubric JSON, task and essay) and answers in the same JSON. The key comes from the ANTHROPIC_API_KEY secret and is never printed.
# Spend is counted from each reply's usage ($4 / $20 per MTok, as in the handwriting test) and no new call starts past CLAUDE_LIMIT_USD.
# Usage: python -I claude_mark.py requests.jsonl claude.jsonl   (texts stay on the runner; only levels and token counts are written)
import json, os, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
import anthropic

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from r3_job import build_prompt

MODEL = 'claude-opus-5-5'
IN_USD, OUT_USD = 4 / 1e6, 20 / 1e6
LIMIT = float(os.environ.get('CLAUDE_LIMIT_USD', '2.8'))
client = anthropic.Anthropic(max_retries=4)
lock = threading.Lock(); spent = [0.0]; stopped = [0]


def parse(text, maps):
    try: j = json.loads(text[text.index('{'): text.rindex('}') + 1]); got = j.get('criteria', j)
    except Exception: got = {}
    out = []
    for cid, pts in maps.items():
        g = got.get(cid) if isinstance(got, dict) else None
        lvl = g.get('level') if isinstance(g, dict) else None
        try: li = min(max(int(lvl), 0), len(pts) - 1)
        except (TypeError, ValueError): li = None
        out.append({'id': cid, 'level_index': li})
    return out


def one(it):
    with lock:
        if spent[0] >= LIMIT: stopped[0] += 1; return {'id': it['id'], 'group': it['group'], 'error': 'budget'}
    msgs, maps = build_prompt(it['req'])
    t0 = time.time()
    try:
        r = client.beta.messages.create(model=MODEL, max_tokens=1500, betas=['server-side-fallback-2026-07-01'], fallbacks='default',
                                        system=msgs[0]['content'], messages=[{'role': 'user', 'content': msgs[1]['content']}])
    except anthropic.APIStatusError as e:
        return {'id': it['id'], 'group': it['group'], 'error': f'status_{e.status_code}'}
    except anthropic.APIConnectionError:
        return {'id': it['id'], 'group': it['group'], 'error': 'connection'}
    cost = r.usage.input_tokens * IN_USD + r.usage.output_tokens * OUT_USD
    with lock: spent[0] += cost
    if r.stop_reason == 'refusal': return {'id': it['id'], 'group': it['group'], 'error': 'refusal', 'cost': cost}
    text = ''.join(b.text for b in r.content if b.type == 'text')
    return {'id': it['id'], 'group': it['group'], 'criteria': parse(text, maps), 'served_by': r.model, 'stop': r.stop_reason,
            'in_tok': r.usage.input_tokens, 'out_tok': r.usage.output_tokens, 'cost': round(cost, 5), 'sec': round(time.time() - t0, 1)}


items = [json.loads(l) for l in open(sys.argv[1])]
with ThreadPoolExecutor(6) as ex, open(sys.argv[2], 'w') as f:
    for k, row in enumerate(ex.map(one, items), 1):
        f.write(json.dumps(row) + '\n')
        if k % 25 == 0: print(f'CLAUDE {k}/{len(items)} spent ${spent[0]:.3f}', flush=True)
rows = [json.loads(l) for l in open(sys.argv[2])]
errs = {}
for r in rows:
    if 'error' in r: errs[r['error']] = errs.get(r['error'], 0) + 1
served = sorted({r.get('served_by') for r in rows if r.get('served_by')})
print(f'CLAUDE_DONE n {len(rows)} ok {sum("criteria" in r for r in rows)} errors {errs} served_by {served} spent ${spent[0]:.3f}')
json.dump({'spent_usd': round(spent[0], 4), 'errors': errs, 'served_by': served}, open(sys.argv[2] + '.meta.json', 'w'))
