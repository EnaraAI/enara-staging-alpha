# Essay-type test, free route (owner, 19 Dec 2026: no spend): Mishkat r3 on a GitHub CPU runner through llama.cpp (base ALLaM-7B
# Instruct @a28dd1e as GGUF Q8_0, LoRA r3 applied at load). Same system prompt, user message and chat template as the live service
# (deploy/modal/mishkat-allam/app.py build_prompt), temperature 0, max 700 new tokens, context 4096. Marks one shard of the requests.
# Output: r3.jsonl-style rows (id, chosen level per criterion). No text leaves the runner.
# Usage: python -I cpu_mark.py requests.jsonl TOKENIZER_DIR SHARD N_SHARDS out.jsonl   (llama-server on 127.0.0.1:8080)
import json, re, sys, time, urllib.request
from transformers import AutoTokenizer
SYS = ('You are Mishkat, ENARA\'s marker. Mark the student\'s answer with the rubric given in the message: for each criterion choose one '
       'level number from that criterion\'s own levels, using only the level descriptions. Reply with JSON only: {"criteria": {"<code>": '
       '{"level": <number>, "reason": "<one short line>"}}}, with every rubric code once, in the rubric order. Write the reasons in the '
       'language of the answer.')
def build_prompt(req):
    lang = 'en' if str(req.get('lang', 'ar')).startswith('en') else 'ar'
    crit, maps = [], {}
    for c in req['rubric']:
        lv = sorted(c['levels'], key=lambda x: float(x['points']))
        maps[c['id']] = [x['points'] for x in lv]
        crit.append({'code': c['id'], 'title': c.get('title', c['id']), 'levels': [{'level': i, 'description': x.get('descriptor', '')} for i, x in enumerate(lv)]})
    task = str(req.get('question') or '')
    user = 'Rubric (JSON):\n' + json.dumps({'criteria': crit}, ensure_ascii=False) + (f'\n\nTask:\n{task}' if task else '') + f"\n\nStudent answer:\n{req['answer']}"
    return [{'role': 'system', 'content': SYS}, {'role': 'user', 'content': user}], maps
items = [json.loads(l) for l in open(sys.argv[1])]
shard, nsh = int(sys.argv[3]), int(sys.argv[4])
items = items[shard::nsh]
tok = AutoTokenizer.from_pretrained(sys.argv[2])
with open(sys.argv[5], 'w') as f:
    for it in items:
        msgs, maps = build_prompt(it['req'])
        prompt = tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
        t0 = time.time(); text, err = '', None
        try:
            body = json.dumps({'prompt': prompt, 'n_predict': 700, 'temperature': 0, 'top_k': 1, 'cache_prompt': False}).encode()
            r = json.load(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8080/completion', body, {'Content-Type': 'application/json'}), timeout=1500))
            text = r.get('content', ''); ptok = r.get('tokens_evaluated'); otok = r.get('tokens_predicted')
        except Exception as e: err = type(e).__name__; ptok = otok = None
        try: j = json.loads(text[text.index('{'): text.rindex('}') + 1]); got = j.get('criteria', j)
        except Exception: got = {}
        crit = []
        for cid, pts in maps.items():
            g = got.get(cid) if isinstance(got, dict) else None
            lvl = g.get('level') if isinstance(g, dict) else None
            ok = (isinstance(lvl, int) and not isinstance(lvl, bool)) or (isinstance(lvl, str) and lvl.isascii() and lvl.isdigit())
            crit.append({'id': cid, 'level_index': min(max(int(lvl), 0), len(pts) - 1) if ok else None})
        row = {'id': it['id'], 'criteria': crit, 'sec': round(time.time() - t0, 1), 'prompt_tokens': ptok, 'output_tokens': otok, **({'error': err} if err else {})}
        f.write(json.dumps(row) + '\n'); f.flush()
        print('MARKED', it['id'], ''.join('x' if c['level_index'] is None else str(c['level_index']) for c in crit), row['sec'], ptok, otok, err or '', flush=True)
