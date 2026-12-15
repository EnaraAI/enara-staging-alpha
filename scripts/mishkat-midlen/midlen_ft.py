# Mishkat mid-length LoRA round (owner go, 15 Dec 2026; LMS track): ONE small LoRA round on top of r3 (warm start), then ONE offline
# evaluation, both ephemeral `modal run` jobs on app "mishkat-midlen-ft". The live service (app mishkat-allam) is never called, changed or
# redeployed: its volumes (mishkat-7b-hf base weights, mishkat-7b-ft r3 adapter + fast tokenizer) are mounted READ-ONLY. This script
# writes only to its own volume "mishkat-midlen": three checkpoints (after 1/3, 2/3 and all of the steps) and a resume state.
# Training recipe: the one deploy/lms-test/mishkat-partial/partial_ft.py uses today (from the tutor track's finetune_allam.py): loss on the
# assistant reply only, length-bucketed batches, AdamW + cosine, bf16 on ONE L40S, 1 epoch; here lr 5e-5 (small, as asked).
# Evaluation (one cold start, vLLM 0.8.5 as served, temperature 0, 700 tokens, top-20 logprobs so each level's probability is kept):
#   1. the 320 validation essays (non-200 LAILA, 150-250 words, not in this round's rows) with r3 and the three checkpoints; the checkpoint
#      is chosen HERE from validation only: mean over traits of QWK(top level) - 0.5 x level-share gap; r3 stays if no checkpoint beats it;
#   2. then the test and regression sets with r3 and the chosen adapter only: LAILA-200, the 50 Egyptian short answers, the per-point
#      partial-credit requests (tuning + test answers, three prompt variants), the QAES 50 (reference only).
# Only ids, levels and per-level probabilities leave Modal; no text. Data come as call arguments from the Actions runner.
# Usage: modal run midlen_ft.py --stage train --cfg '{"round":"m1"}' --data DIR --out train.json
#        modal run midlen_ft.py --stage eval --cfg '{"round":"m1"}' --data DIR --reqs DIR --out eval.jsonl
import json, math, os, random, time
import modal

MODEL, REV = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366'
BASE = f"/hf/ft/hub/models--{MODEL.replace('/', '--')}/snapshots/{REV}"
USD_L40S = 1.95   # list price per GPU-hour (assumed; the bill is read before, between and after)
hf = modal.Volume.from_name('mishkat-7b-hf').read_only()
ft = modal.Volume.from_name('mishkat-7b-ft').read_only()
mine = modal.Volume.from_name('mishkat-midlen', create_if_missing=True)
train_img = (modal.Image.debian_slim(python_version='3.11')
             .pip_install('torch==2.5.1', 'transformers==4.46.3', 'peft==0.13.2', 'accelerate==1.1.1', 'sentencepiece==0.2.0', 'protobuf==5.28.3')
             .env({'HF_HOME': '/tmp/hf', 'HF_HUB_OFFLINE': '1'}))
vllm_img = (modal.Image.debian_slim(python_version='3.11').pip_install('vllm==0.8.5', 'transformers==4.51.3', 'sentencepiece==0.2.0')
            .env({'HF_HOME': '/tmp/hf', 'HF_HUB_OFFLINE': '1', 'VLLM_LOGGING_LEVEL': 'WARNING'}))
app = modal.App('mishkat-midlen-ft')
SRC = {'laila-full', 'laila-single', 'arasag', 'araes', 'ellipse'}
TOK_FILES = ('tokenizer.model', 'tokenizer_config.json', 'special_tokens_map.json', 'tokenizer.json', 'added_tokens.json')
TRAITS = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']


@app.function(image=train_img, gpu='L40S', volumes={'/hf': hf, '/ft': ft, '/mine': mine}, timeout=2 * 3600)
def train(cfg: dict, rows: list) -> dict:
    import torch
    from transformers import AutoTokenizer, AutoModelForCausalLM, get_cosine_schedule_with_warmup
    from peft import PeftModel, set_peft_model_state_dict
    from safetensors.torch import load_file
    t0 = time.time(); rnd = cfg['round']; ck = f'/mine/{rnd}/resume'
    mine.reload()
    if os.path.exists(f'/mine/{rnd}/ck3/adapter_config.json'): return {'round': rnd, 'note': 'already trained', 'finished': True, 'gpuSec': 0, 'usd': 0}
    bad = [r['meta'].get('src') for r in rows if r['meta'].get('src') not in SRC or r['meta'].get('split') != 'train' or len(r['messages']) != 3]
    if bad: raise SystemExit(f'unexpected rows: {set(bad)}')
    random.seed(7); torch.manual_seed(7)
    tok = AutoTokenizer.from_pretrained(BASE, use_fast=False); tok.pad_token = tok.pad_token or tok.unk_token or tok.eos_token
    model = AutoModelForCausalLM.from_pretrained(BASE, torch_dtype=torch.bfloat16, attn_implementation='sdpa').cuda()
    model.gradient_checkpointing_enable(); model.enable_input_require_grads()
    model = PeftModel.from_pretrained(model, '/ft/r3', is_trainable=True)   # warm start from r3 (read-only)
    trainable = sum(q.numel() for q in model.parameters() if q.requires_grad)
    src = {}
    for r in rows: s = r['meta']['src']; src[s] = src.get(s, 0) + 1
    MAXLEN = cfg.get('maxLen', 3072); ex = []; skipped = 0
    for r in rows:   # loss on the assistant reply only
        m = r['messages']
        prompt = tok.apply_chat_template(m[:2], tokenize=False, add_generation_prompt=True)
        a = tok(prompt, add_special_tokens=False)['input_ids']; b = tok(prompt + m[2]['content'] + tok.eos_token, add_special_tokens=False)['input_ids']
        if len(b) > MAXLEN: skipped += 1; continue
        ex.append((b, len(a)))
    ex.sort(key=lambda x: len(x[0])); TOKB = cfg.get('tokensPerBatch', 8192); batches, cur = [], []
    for e in ex:
        if cur and (len(cur) + 1) * len(e[0]) > TOKB: batches.append(cur); cur = []
        cur.append(e)
    if cur: batches.append(cur)
    random.Random(11).shuffle(batches)
    steps = len(batches); tokens = sum(len(b) for b, _ in ex)
    marks = {round(steps / 3): 'ck1', round(2 * steps / 3): 'ck2', steps: 'ck3'}
    opt = torch.optim.AdamW([q for q in model.parameters() if q.requires_grad], lr=cfg.get('lr', 5e-5), weight_decay=0.0)
    sch = get_cosine_schedule_with_warmup(opt, max(1, int(0.03 * steps)), steps)
    start = 0
    if os.path.exists(f'{ck}/state.pt'):
        set_peft_model_state_dict(model, load_file(f'{ck}/adapter_model.safetensors'))
        st = torch.load(f'{ck}/state.pt', weights_only=False); opt.load_state_dict(st['opt']); sch.load_state_dict(st['sch']); start = st['step']
        print(f'resumed at step {start}/{steps}', flush=True)
    print(f'examples {len(ex)} (skipped {skipped}), tokens {tokens}, steps {steps}, checkpoints at {sorted(marks)}, trainable {trainable}, sources {src}', flush=True)

    def save_adapter(d):
        os.makedirs(d, exist_ok=True); model.save_pretrained(d)
        for fn in TOK_FILES:   # vLLM must use the base fast tokenizer, never an adapter's slow one
            if os.path.exists(f'{d}/{fn}'): os.remove(f'{d}/{fn}')

    def save_resume(step):
        os.makedirs(ck, exist_ok=True); model.save_pretrained(ck)
        torch.save({'opt': opt.state_dict(), 'sch': sch.state_dict(), 'step': step}, f'{ck}/state.pt'); mine.commit()
    model.train(); log = []; deadline = t0 + 60 * cfg.get('maxMin', 60); step = start; stopped = False; tl = []
    for bt in batches[start:]:
        L = max(len(x[0]) for x in bt)
        ids = torch.full((len(bt), L), tok.pad_token_id); lab = torch.full((len(bt), L), -100); att = torch.zeros((len(bt), L), dtype=torch.long)
        for i, (b, n) in enumerate(bt):
            ids[i, :len(b)] = torch.tensor(b); att[i, :len(b)] = 1; lab[i, n:len(b)] = torch.tensor(b[n:])
        out = model(input_ids=ids.cuda(), attention_mask=att.cuda(), labels=lab.cuda())
        out.loss.backward(); torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0); opt.step(); sch.step(); opt.zero_grad(); step += 1
        tl.append(out.loss.item())
        if step % 25 == 0: log.append({'step': step, 'loss25': round(sum(tl) / len(tl), 4), 'min': round((time.time() - t0) / 60, 1)}); tl = []; print(log[-1], flush=True)
        if step in marks: save_adapter(f'/mine/{rnd}/{marks[step]}'); mine.commit(); print(f'saved {marks[step]} at step {step}', flush=True)
        if time.time() > deadline: stopped = True; break
    if stopped: save_resume(step)
    sec = time.time() - t0
    return {'round': rnd, 'examples': len(ex), 'tokens': tokens, 'bySource': src, 'skippedTooLong': skipped, 'trainable': trainable,
            'stepsDone': step, 'stepsPlanned': steps, 'checkpoints': {v: k for k, v in marks.items()}, 'resumedFrom': start, 'finished': not stopped,
            'log': log, 'gpu': 'L40S', 'gpuSec': round(sec), 'usd': round(sec * USD_L40S / 3600, 3), 'lr': cfg.get('lr', 5e-5)}


# ---- evaluation: the serving prompt and read-out (deploy/modal/mishkat-allam/app.py build_prompt / read_output), with top-20 logprobs
SYS = ('You are Mishkat, ENARA\'s marker. Mark the student\'s answer with the rubric given in the message: for each criterion choose one '
       'level number from that criterion\'s own levels, using only the level descriptions. Reply with JSON only: {"criteria": {"<code>": '
       '{"level": <number>, "reason": "<one short line>"}}}, with every rubric code once, in the rubric order. Write the reasons in the '
       'language of the answer.')
isdig = lambda t: bool(t) and t.isascii() and t.isdigit()


def build_prompt(req):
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


def read_output(out, maps):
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
        probs = None
        k = s.find(f'"{cid}"')
        if k >= 0:
            m = s.find('"level"', k)
            for start, d, lp in offs:
                if start >= m + 7 and d and isdig(d.strip()):
                    p = [0.0] * len(pts)
                    for v in lp.values():
                        t = (v.decoded_token or '').strip()
                        if isdig(t) and int(t) < len(pts): p[int(t)] += math.exp(v.logprob)
                    if sum(p) > 0: probs = [round(x / sum(p), 6) for x in p]
                    break
        ok = (isinstance(lvl, int) and not isinstance(lvl, bool)) or (isinstance(lvl, str) and isdig(lvl))
        li = min(max(int(lvl), 0), len(pts) - 1) if ok else None
        if li is None and probs: li_g = max(range(len(probs)), key=lambda i: probs[i])   # unreadable JSON: the greedy digit
        else: li_g = li
        res.append({'id': cid, 'level_index': li_g, 'unreadable': li is None, 'probs': probs})
    return res


def qwk(a, b, k=3):
    n = len(a); O = [[0] * k for _ in range(k)]
    for x, y in zip(a, b): O[x][y] += 1
    ra = [sum(O[i]) for i in range(k)]; ca = [sum(O[i][j] for i in range(k)) for j in range(k)]
    num = sum(O[i][j] * (i - j) ** 2 for i in range(k) for j in range(k)); den = sum(ra[i] * ca[j] / n * (i - j) ** 2 for i in range(k) for j in range(k))
    return 1 - num / den if den else 0.0


def objective(items, res):
    """Mean over traits of QWK(top level vs the human level) - 0.5 x level-share gap (the spread fix's objective, fixed beforehand)."""
    out = {}
    for t in TRAITS:
        h = [it['labels'][t] for it in items]; p = [next(c for c in res[it['id']] if c['id'] == t)['level_index'] for it in items]
        p = [2 if x is None else x for x in p]
        gap = sum(abs(h.count(l) - p.count(l)) for l in range(3)) / len(h)
        out[t] = {'qwk': round(qwk(h, p), 4), 'gap': round(gap, 4), 'dist': [p.count(l) for l in range(3)], 'human': [h.count(l) for l in range(3)]}
    return round(sum(v['qwk'] - 0.5 * v['gap'] for v in out.values()) / len(TRAITS), 4), out


@app.function(image=vllm_img, gpu='L40S', volumes={'/hf': hf, '/ft': ft, '/mine': mine}, timeout=3600)
def evaluate(cfg: dict, val: list, sets: dict):
    from transformers import AutoTokenizer
    from vllm import LLM, SamplingParams
    from vllm.lora.request import LoRARequest
    t0 = time.time(); mine.reload(); rnd = cfg['round']
    cands = {'r3': '/ft/r3', **{c: f'/mine/{rnd}/{c}' for c in ('ck1', 'ck2', 'ck3') if os.path.exists(f'/mine/{rnd}/{c}/adapter_config.json')}}
    for k, d in cands.items():
        if any(os.path.exists(f'{d}/{fn}') for fn in TOK_FILES): raise SystemExit(f'adapter {k} carries tokenizer files')
    tok = AutoTokenizer.from_pretrained('/ft/tokenizer-fast')
    llm = LLM(model=BASE, tokenizer='/ft/tokenizer-fast', dtype='bfloat16', max_model_len=4096, gpu_memory_utilization=0.9, enable_lora=True,
              max_lora_rank=64, max_loras=2, max_logprobs=20)
    yield {'meta': {'loadSec': round(time.time() - t0, 1), 'candidates': list(cands)}}
    sp = SamplingParams(temperature=0.0, max_tokens=700, logprobs=20)
    lora = {k: LoRARequest(k, i + 1, d) for i, (k, d) in enumerate(cands.items())}

    def run(items, name):
        built = [build_prompt(it['req']) for it in items]
        prompts = [tok.apply_chat_template(m, tokenize=False, add_generation_prompt=True) for m, _ in built]
        outs = llm.generate(prompts, sp, lora_request=lora[name], use_tqdm=False)
        return {it['id']: read_output(o.outputs[0], mp) for it, o, (_, mp) in zip(items, outs, built)}
    # 1. validation -> choose
    scores = {}
    for name in cands:
        ts = time.time(); res = run(val, name); obj, per = objective(val, res); scores[name] = {'objective': obj, 'traits': per, 'sec': round(time.time() - ts, 1)}
        yield {'val': name, 'score': scores[name]}
    best = max(cands, key=lambda k: (scores[k]['objective'], k == 'r3'))
    yield {'chosen': best, 'why': 'highest validation objective (r3 kept on a tie)'}
    # 2. test and regression sets: r3 and the chosen adapter
    for name in (['r3'] + ([best] if best != 'r3' else [])):
        for g, items in sets.items():
            ts = time.time(); res = run(items, name)
            yield {'adapter': name, 'group': g, 'rows': [{'id': k, 'criteria': v} for k, v in res.items()], 'sec': round(time.time() - ts, 1)}
    yield {'done': True, 'gpuSec': round(time.time() - t0), 'usd': round((time.time() - t0) * USD_L40S / 3600, 3)}


@app.local_entrypoint()
def main(stage: str, cfg: str, data: str, out: str, reqs: str = ''):
    c = json.loads(cfg)
    rd = lambda f: [json.loads(l) for l in open(f) if l.strip()]
    if stage == 'train':
        r = train.remote(c, rd(f'{data}/train.jsonl'))
        json.dump(r, open(out, 'w'), indent=1); print('MIDLEN_TRAIN', json.dumps({k: v for k, v in r.items() if k != 'log'}))
        return
    sets = {}
    for f in sorted(os.listdir(reqs)):
        if f.endswith('.jsonl'): sets[f[:-6]] = rd(f'{reqs}/{f}')
    with open(out, 'w') as fo:
        try:
            for part in evaluate.remote_gen(c, rd(f'{data}/val.jsonl'), sets):
                fo.write(json.dumps(part) + '\n'); fo.flush()
                print('MIDLEN_EVAL', json.dumps({k: v for k, v in part.items() if k != 'rows'})[:600], flush=True)
        except Exception as e:   # noqa: BLE001  keep what came back, no retry
            fo.write(json.dumps({'error': f'{type(e).__name__}: {str(e)[:300]}'}) + '\n'); print('MIDLEN_EVAL_ERROR', type(e).__name__, str(e)[:300])
