# Mishkat (ALLaM-7B + LoRA r3) grading service on Modal (owner-approved 2 Dec 2026; lms-test only, test.enara.app never uses it).
# Contract: docs/tutor/MISHKAT_ALLAM_SERVING.md.  POST /grade (one answer or {"items": [...]}), GET /health, POST /warm.
# Auth: Authorization: Bearer <MISHKAT7B_TOKEN> from the Modal secret "mishkat-allam-auth" (never printed).
# vLLM on one L40S per container, scale-to-zero (5 min after the last request). Base weights and the adapter come from the volumes the
# fine-tune wrote (mishkat-7b-hf, mishkat-7b-ft); the old "mishkat" app is separate and untouched.
import hmac, json, math, os, time, uuid
import modal

MODEL, REV, ADAPTER = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366', 'r3'
VERSION = 'mishkat-r3-a28dd1e'   # user-visible: never "allam" (owner, 3 Dec 2026)
SOURCE_ADAPTERS = {'r4'}   # adapters trained with a source section; r3 accepts `source` but leaves it out of the prompt
SRC_MAX = 2000           # source cap in tokens (ALLaM's whole context is 4,096: rubric + task + answer + reply must fit)
image = (modal.Image.debian_slim(python_version='3.11')
         .pip_install('vllm==0.8.5', 'transformers==4.51.3', 'sentencepiece==0.2.0', 'fastapi[standard]==0.115.6')
         .env({'HF_HOME': '/hf/ft', 'HF_HUB_OFFLINE': '1', 'VLLM_LOGGING_LEVEL': 'WARNING'}))
hf = modal.Volume.from_name('mishkat-7b-hf'); ft = modal.Volume.from_name('mishkat-7b-ft')
app = modal.App('mishkat-allam', image=image)

SYS = ('You are Mishkat, ENARA\'s marker. Mark the student\'s answer with the rubric given in the message: for each criterion choose one '
       'level number from that criterion\'s own levels, using only the level descriptions. Reply with JSON only: {"criteria": {"<code>": '
       '{"level": <number>, "reason": "<one short line>"}}}, with every rubric code once, in the rubric order. Write the reasons in the '
       'language of the answer.')   # the training system prompt (build_sft.py), unchanged

def build_prompt(req):
    """The request -> the training-format user message; level numbers are 0..n-1 in ascending points (mapped back on the way out)."""
    lang = 'en' if str(req.get('lang', 'ar')).startswith('en') else 'ar'
    crit, maps = [], {}
    for c in req['rubric']:
        lv = sorted(c['levels'], key=lambda x: float(x['points']))
        maps[c['id']] = [x['points'] for x in lv]
        crit.append({'code': c['id'], 'title': c.get('title', c['id']), 'levels': [{'level': i, 'description': x.get('descriptor', '')} for i, x in enumerate(lv)]})
    task = str(req.get('question') or '')
    if req.get('model_answer'): task += ('\nالإجابة النموذجية: ' if lang == 'ar' else '\nModel answer: ') + str(req['model_answer'])
    src = req.get('source') if ADAPTER in SOURCE_ADAPTERS and isinstance(req.get('source'), dict) and str(req['source'].get('text') or '').strip() else None
    src_block = ''
    if src:
        kind = 'transcript' if src.get('kind') == 'transcript' else 'passage'
        src_block = f"\n\nSource ({kind}):\n{src['text']}"   # the training format (build_sft.py); truncated by the caller (grade_one)
    user = 'Rubric (JSON):\n' + json.dumps({'criteria': crit}, ensure_ascii=False) + (f'\n\nTask:\n{task}' if task else '') + src_block + f"\n\nStudent answer:\n{req['answer']}"
    return [{'role': 'system', 'content': SYS}, {'role': 'user', 'content': user}], maps

def read_output(out, maps):
    """Levels, reasons and a confidence per criterion: the probability of the chosen level digit, renormalised over that criterion's valid
    level digits among the top logprobs at that position."""
    text = out.text; toks = out.logprobs or []
    offs, s = [], ''
    for tid, lp in zip(out.token_ids, toks):
        d = lp[tid].decoded_token if tid in lp else ''
        offs.append((len(s), d, lp)); s += d or ''
    try: j = json.loads(text[text.index('{'): text.rindex('}') + 1]); got = j.get('criteria', j)
    except Exception: got = {}
    res = []
    for cid, pts in maps.items():
        g = got.get(cid) if isinstance(got, dict) else None
        lvl = g.get('level') if isinstance(g, dict) else None
        conf = None
        k = s.find(f'"{cid}"')
        if k >= 0:
            m = s.find('"level"', k)
            for start, d, lp in offs:
                if start >= m + 7 and d and d.strip().isdigit():
                    probs = {}
                    for v in lp.values():
                        t = (v.decoded_token or '').strip()
                        if t.isdigit() and int(t) < len(pts): probs[int(t)] = probs.get(int(t), 0) + math.exp(v.logprob)
                    if lvl is not None and probs: conf = round(probs.get(int(lvl), 0) / sum(probs.values()), 3)
                    break
        ok = isinstance(lvl, int) or (isinstance(lvl, str) and lvl.isdigit())
        li = min(max(int(lvl), 0), len(pts) - 1) if ok else None
        res.append({'id': cid, 'level': pts[li] if li is not None else None, 'reason': (g.get('reason') if isinstance(g, dict) else None) or '',
                    'confidence': conf if li is not None else 0.0})
    return res

@app.cls(gpu='L40S', volumes={'/hf': hf, '/ft': ft}, secrets=[modal.Secret.from_name('mishkat-allam-auth'), modal.Secret.from_name('mishkat-allam-auth-server')], timeout=600,
         scaledown_window=300, min_containers=0, max_containers=3)
@modal.concurrent(max_inputs=32)
class Mishkat:
    @modal.enter()
    def load(self):
        t0 = time.time()
        from huggingface_hub import snapshot_download
        from vllm import AsyncEngineArgs, AsyncLLMEngine
        from vllm.lora.request import LoRARequest
        from transformers import AutoTokenizer
        p = snapshot_download(MODEL, revision=REV, local_files_only=True)
        self.tok = AutoTokenizer.from_pretrained('/ft/tokenizer-fast')
        self.engine = AsyncLLMEngine.from_engine_args(AsyncEngineArgs(model=p, tokenizer='/ft/tokenizer-fast', dtype='bfloat16', max_model_len=4096,
                                                                      gpu_memory_utilization=0.90, enable_lora=True, max_lora_rank=64, max_loras=1))
        self.lora = LoRARequest(ADAPTER, 1, f'/ft/{ADAPTER}')
        self.load_s = round(time.time() - t0, 1)

    async def grade_one(self, req):
        from vllm import SamplingParams
        truncated = False
        src = req.get('source') if isinstance(req.get('source'), dict) else None
        if src and ADAPTER in SOURCE_ADAPTERS:
            base = self.tok.apply_chat_template(build_prompt({**req, 'source': None})[0], tokenize=True, add_generation_prompt=True)
            budget = min(SRC_MAX, 4096 - 720 - len(base) - 20)
            ids = self.tok(str(src.get('text') or ''), add_special_tokens=False)['input_ids']
            if len(ids) > max(0, budget):
                truncated = True
                note = ' […النص مقطوع]' if str(req.get('lang', 'ar')).startswith('ar') else ' [… source truncated]'
                req = {**req, 'source': {**src, 'text': self.tok.decode(ids[:max(0, budget)]) + note}}
        msgs, maps = build_prompt(req)
        prompt = self.tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
        sp = SamplingParams(temperature=0.0, max_tokens=700, logprobs=5)
        final = None
        async for o in self.engine.generate(prompt, sp, request_id=str(uuid.uuid4()), lora_request=self.lora): final = o
        return read_output(final.outputs[0], maps), {'sourceUsed': bool(src) and ADAPTER in SOURCE_ADAPTERS, 'sourceTruncated': truncated}

    @modal.asgi_app()
    def web(self):
        import asyncio
        from fastapi import FastAPI, Request
        from fastapi.responses import JSONResponse
        # MISHKAT7B_TOKEN (lms-test) + MISHKAT7B_TOKEN_SERVER (owner's own server, 5 Dec 2026; revocable on its own)
        api = FastAPI(); TOKENS = [os.environ['MISHKAT7B_TOKEN']] + [t for t in [os.environ.get('MISHKAT7B_TOKEN_SERVER')] if t]
        def authed(r):
            h = r.headers.get('authorization', '').encode()
            return any(hmac.compare_digest(h, f'Bearer {t}'.encode()) for t in TOKENS)
        def valid(x):
            if isinstance(x, dict) and x.get('source') is not None and not (isinstance(x['source'], dict) and x['source'].get('kind') in ('passage', 'transcript') and isinstance(x['source'].get('text'), str)): return False
            return isinstance(x, dict) and isinstance(x.get('answer'), str) and isinstance(x.get('rubric'), list) and x['rubric'] and \
                all(isinstance(c, dict) and c.get('id') and isinstance(c.get('levels'), list) and len(c['levels']) >= 2 for c in x['rubric'])

        @api.get('/health')
        async def health(): return {'ok': True, 'version': VERSION, 'loadSec': self.load_s}

        @api.post('/warm')
        async def warm(r: Request):
            if not authed(r): return JSONResponse({'error': 'unauthorized'}, 401)
            return {'ok': True, 'version': VERSION, 'loadSec': self.load_s}

        @api.post('/grade')
        async def grade(r: Request):
            if not authed(r): return JSONResponse({'error': 'unauthorized'}, 401)
            t = time.time()
            try: body = await r.json()
            except Exception: return JSONResponse({'error': 'invalid JSON'}, 400)
            items = body.get('items') if isinstance(body, dict) and 'items' in body else None
            if items is not None:
                if not isinstance(items, list) or not 1 <= len(items) <= 64 or not all(valid(x) for x in items): return JSONResponse({'error': 'items: 1-64 valid requests'}, 400)
                outs = await asyncio.gather(*[self.grade_one(x) for x in items])
                return {'version': VERSION, 'results': [{'criteria': o, **m} for o, m in outs], 'latency_ms': int((time.time() - t) * 1000)}
            if not valid(body): return JSONResponse({'error': 'need answer, rubric [{id, title, levels: [{points, descriptor}] (2+)}]'}, 400)
            o, m = await self.grade_one(body)
            return {'version': VERSION, 'criteria': o, **m, 'latency_ms': int((time.time() - t) * 1000)}
        return api
