# Rubric-conditioned marking: r3's per-level probabilities for one batch of LMS requests (copy of mishkat-longessay/r3_probs_job.py, the
# stage-1 job that reproduced all 245 live QAES marks). INFERENCE ONLY, an EPHEMERAL app (`modal run`, app mishkat-rubric-cond): it never
# touches the live `mishkat-allam` app (no deploy, no call, no /health). Same weights (ALLaM-7B-Instruct-preview @a28dd1e, LoRA r3,
# volumes read-only), same prompt (app.py build_prompt), same greedy decoding (temperature 0, max_tokens 700), top-20 logprobs.
# Changes from the stage-1 job: its own app name; groups 'pick' first then 'sealed'; the two groups go to two files (the sealed file is
# read only after the variant choice is committed); a prompt longer than 4,096 - 700 tokens is skipped (never seen in the local count).
# Usage: modal run rc_job.py --requests reqs.jsonl --out-pick pick.jsonl --out-sealed sealed.jsonl
import json, math, time
import modal

MODEL, REV, ADAPTER = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366', 'r3'
image = (modal.Image.debian_slim(python_version='3.11')
         .pip_install('vllm==0.8.5', 'transformers==4.51.3', 'sentencepiece==0.2.0')
         .env({'HF_HOME': '/hf/ft', 'HF_HUB_OFFLINE': '1', 'VLLM_LOGGING_LEVEL': 'WARNING'}))
hf = modal.Volume.from_name('mishkat-7b-hf'); ft = modal.Volume.from_name('mishkat-7b-ft')
app = modal.App('mishkat-rubric-cond', image=image)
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


PRIORITY = ['pick', 'sealed']   # the choice set first: a timeout keeps what is done
CHUNK = 400


@app.function(gpu='L40S', volumes={'/hf': hf.read_only(), '/ft': ft.read_only()}, timeout=2100, max_containers=1)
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
        rows, keep = [], []
        for it in part:
            msgs, mp = build_prompt(it['req'])
            pr = tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
            if len(tok(pr, add_special_tokens=False)['input_ids']) > 4096 - 700:
                rows.append({'id': it['id'], 'group': it['group'], 'skipped': 'too_long', 'criteria': [{'id': k, 'level_index': None, 'level': None, 'probs': None, 'digit_mass': None, 'confidence': 0.0} for k in mp]}); continue
            keep.append(it); maps.append(mp); prompts.append(pr)
        t1 = time.time(); outs = llm.generate(prompts, sp, lora_request=lora, use_tqdm=False) if prompts else []
        for it, o, mp in zip(keep, outs, maps):
            c = o.outputs[0]
            try: crit = read_output(c, mp); err = None
            except Exception as e:   # noqa: BLE001  one unreadable output never stops the batch
                crit = [{'id': k, 'level_index': None, 'level': None, 'probs': None, 'digit_mass': None, 'confidence': 0.0} for k in mp]; err = type(e).__name__
            rows.append({'id': it['id'], 'group': it['group'], 'prompt_tokens': len(o.prompt_token_ids), 'output_tokens': len(c.token_ids), 'finish': c.finish_reason,
                         'criteria': crit, **({'parse_error': err} if err else {})})
        yield {'rows': rows, 'chunkSec': round(time.time() - t1, 1), 'elapsedSec': round(time.time() - t0, 1)}


@app.local_entrypoint()
def main(requests: str, out_pick: str, out_sealed: str):
    items = [json.loads(l) for l in open(requests)]
    t = time.time(); meta = {'n_requested': len(items), 'n_done': 0, 'chunks': []}
    fp, fs = open(out_pick, 'w'), open(out_sealed, 'w')
    try:
        for part in score.remote_gen(items):
            if 'meta' in part: meta.update(part['meta']); print('RC_JOB_LOADED', json.dumps(part['meta']), flush=True); continue
            for row in part['rows']: (fp if row['group'] == 'pick' else fs).write(json.dumps(row) + '\n')
            fp.flush(); fs.flush(); meta['n_done'] += len(part['rows']); meta['chunks'].append({'n': len(part['rows']), 'sec': part['chunkSec'], 'elapsed': part['elapsedSec']})
            print('RC_JOB_CHUNK', meta['n_done'], part['chunkSec'], part['elapsedSec'], flush=True)
    except Exception as e:   # noqa: BLE001  (a timeout, a spend limit or a stopped workspace: keep what came back, no retry)
        meta['error'] = f'{type(e).__name__}: {str(e)[:300]}'
    fp.close(); fs.close()
    meta['wallSec'] = round(time.time() - t, 1)
    json.dump(meta, open(out_pick + '.meta.json', 'w'))
    print('RC_JOB', json.dumps(meta))
