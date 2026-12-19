# Handwriting test (owner go, 19 Dec 2026): r3 marks the true text and the OCR text of the same pages. Copied from the stage-1 job (claude/lms-mishkat-qaes-vs-ds):
# INFERENCE ONLY, an EPHEMERAL app (`modal run`): it never touches the live `mishkat-allam` app (no deploy, no call to it, no /health). It loads the same weights the live service loads
# (deploy/modal/mishkat-allam/app.py: ALLaM-7B-Instruct-preview @a28dd1e from the volume mishkat-7b-hf, LoRA r3 and tokenizer-fast from
# mishkat-7b-ft; vLLM 0.8.5, bf16, max_model_len 4096, temperature 0, max_tokens 700), builds the same prompt, and reads the same output
# position for each criterion's level, with the top-20 logprobs instead of the top 5, so every level's probability is kept.
# Volumes are mounted read-only and never committed. One container, one cold start, everything in one generate() call, no retries.
# Output: one JSON line per request: id, group, the chosen levels, per-level probabilities, the live service's confidence (top-5),
# prompt/output token counts and finish reason. No text leaves the job.
# Usage: modal run r3_probs_job.py --requests reqs.jsonl --out out.jsonl
import json, math, time
import modal

MODEL, REV, ADAPTER = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366', 'r3'
image = (modal.Image.debian_slim(python_version='3.11')
         .pip_install('vllm==0.8.5', 'transformers==4.51.3', 'sentencepiece==0.2.0')
         .env({'HF_HOME': '/hf/ft', 'HF_HUB_OFFLINE': '1', 'VLLM_LOGGING_LEVEL': 'WARNING'}))
hf = modal.Volume.from_name('mishkat-7b-hf'); ft = modal.Volume.from_name('mishkat-7b-ft')
app = modal.App('mishkat-handwriting-test', image=image)
SYS = ('You are Mishkat, ENARA\'s marker. Mark the student\'s answer with the rubric given in the message: for each criterion choose one '
       'level number from that criterion\'s own levels, using only the level descriptions. Reply with JSON only: {"criteria": {"<code>": '
       '{"level": <number>, "reason": "<one short line>"}}}, with every rubric code once, in the rubric order. Write the reasons in the '
       'language of the answer.')


def build_prompt(req):   # app.py build_prompt, r3 (no source section)
    lang = 'en' if str(req.get('lang', 'ar')).startswith('en') else 'ar'
    crit, maps = [], {}
    for c in req['rubric']:
        lv = sorted(c['levels'], key=lambda x: float(x['points']))
        maps[c['id']] = [x['points'] for x in lv]
        crit.append({'code': c['id'], 'title': c.get('title', c['id']), 'levels': [{'level': i, 'description': x.get('descriptor', '')} for i, x in enumerate(lv)]})
    task = str(req.get('question') or '')
    if req.get('model_answer'): task += ('\nالإجابة النموذجية: ' if lang == 'ar' else '\nModel answer: ') + str(req['model_answer'])
    user = 'Rubric (JSON):\n' + json.dumps({'criteria': crit}, ensure_ascii=False) + (f'\n\nTask:\n{task}' if task else '') + f"\n\nStudent answer:\n{req['answer']}"
    return [{'role': 'system', 'content': SYS}, {'role': 'user', 'content': user}], maps


isdig = lambda t: bool(t) and t.isascii() and t.isdigit()   # ASCII digits only ('²'.isdigit() is True; run 49555802223 failed on it)


def read_output(out, maps):
    """app.py read_output, plus the full distribution over each criterion's valid level digits (top-20 logprobs at the level position)."""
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
        probs, probs5, mass = None, None, None
        k = s.find(f'"{cid}"')
        if k >= 0:
            m = s.find('"level"', k)
            for start, d, lp in offs:
                if start >= m + 7 and d and isdig(d.strip()):
                    p, p5 = [0.0] * len(pts), [0.0] * len(pts)
                    for v in lp.values():
                        t = (v.decoded_token or '').strip()
                        if isdig(t) and int(t) < len(pts):
                            p[int(t)] += math.exp(v.logprob)
                            if v.rank is not None and v.rank <= 5: p5[int(t)] += math.exp(v.logprob)
                    mass = sum(p)
                    if mass > 0: probs = [round(x / mass, 6) for x in p]
                    if sum(p5) > 0: probs5 = [x / sum(p5) for x in p5]
                    break
        ok = (isinstance(lvl, int) and not isinstance(lvl, bool)) or (isinstance(lvl, str) and isdig(lvl))
        li = min(max(int(lvl), 0), len(pts) - 1) if ok else None
        conf = round(probs5[li], 3) if (li is not None and probs5) else (0.0 if li is None else None)
        res.append({'id': cid, 'level_index': li, 'level': pts[li] if li is not None else None, 'probs': probs, 'digit_mass': None if mass is None else round(mass, 6), 'confidence': conf})
    return res


PRIORITY = ['clean', 'ocr', 'A', 'B', 'C']   # one batch: the true text and each reading of the same pages
CHUNK = 400


@app.function(gpu='L40S', volumes={'/hf': hf.read_only(), '/ft': ft.read_only()}, timeout=1200, max_containers=1)
def score(items: list):
    """A generator: loads once, then yields results chunk by chunk (priority order), so a hard timeout still returns the finished chunks."""
    t0 = time.time()
    from huggingface_hub import snapshot_download
    from vllm import LLM, SamplingParams
    from vllm.lora.request import LoRARequest
    from transformers import AutoTokenizer
    p = snapshot_download(MODEL, revision=REV, local_files_only=True)
    tok = AutoTokenizer.from_pretrained('/ft/tokenizer-fast')
    llm = LLM(model=p, tokenizer='/ft/tokenizer-fast', dtype='bfloat16', max_model_len=4096, gpu_memory_utilization=0.90, enable_lora=True, max_lora_rank=64, max_loras=1, max_logprobs=20)
    lora = LoRARequest(ADAPTER, 1, f'/ft/{ADAPTER}')
    yield {'meta': {'version': 'mishkat-r3-a28dd1e', 'loadSec': round(time.time() - t0, 1)}}
    items = sorted(items, key=lambda it: PRIORITY.index(it['group']) if it['group'] in PRIORITY else 99)
    sp = SamplingParams(temperature=0.0, max_tokens=700, logprobs=20)
    for b in range(0, len(items), CHUNK):
        part = items[b:b + CHUNK]; prompts, maps = [], []
        for it in part:
            msgs, mp = build_prompt(it['req']); maps.append(mp)
            prompts.append(tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True))
        t1 = time.time(); outs = llm.generate(prompts, sp, lora_request=lora, use_tqdm=False)
        rows = []
        for it, o, mp in zip(part, outs, maps):
            c = o.outputs[0]
            try: crit = read_output(c, mp); err = None
            except Exception as e:   # noqa: BLE001  one unreadable output never stops the batch
                crit = [{'id': k, 'level_index': None, 'level': None, 'probs': None, 'digit_mass': None, 'confidence': 0.0} for k in mp]; err = type(e).__name__
            rows.append({'id': it['id'], 'group': it['group'], 'prompt_tokens': len(o.prompt_token_ids), 'output_tokens': len(c.token_ids), 'finish': c.finish_reason,
                         'criteria': crit, **({'parse_error': err} if err else {})})
        yield {'rows': rows, 'chunkSec': round(time.time() - t1, 1), 'elapsedSec': round(time.time() - t0, 1)}


@app.local_entrypoint()
def main(requests: str, out: str):
    items = [json.loads(l) for l in open(requests)]
    t = time.time(); meta = {'n_requested': len(items), 'n_done': 0, 'chunks': []}
    with open(out, 'w') as f:
        try:
            for part in score.remote_gen(items):
                if 'meta' in part: meta.update(part['meta']); print('R3_JOB_LOADED', json.dumps(part['meta']), flush=True); continue
                for row in part['rows']: f.write(json.dumps(row) + '\n')
                f.flush(); meta['n_done'] += len(part['rows']); meta['chunks'].append({'n': len(part['rows']), 'sec': part['chunkSec'], 'elapsed': part['elapsedSec']})
                print('R3_JOB_CHUNK', meta['n_done'], part['chunkSec'], part['elapsedSec'], flush=True)
        except Exception as e:   # noqa: BLE001  (a timeout or a stopped workspace: keep what came back, no retry)
            meta['error'] = f'{type(e).__name__}: {str(e)[:300]}'
    meta['wallSec'] = round(time.time() - t, 1)
    json.dump(meta, open(out + '.meta.json', 'w'))
    print('R3_JOB', json.dumps(meta))
