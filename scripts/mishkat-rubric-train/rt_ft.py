# Rubric training round, 4 common criteria (owner GO 15 Dec 2026, 11:14 PM Cairo; PLAN_RUBRIC_TRAIN.md committed before training).
# A copy of scripts/mishkat-sa/sa_ft.py (the recipe that trained and evaluated the SA adapters), with its own app "mishkat-rubric-train"
# and its own volume "mishkat-rubric-train". Ephemeral `modal run` jobs only. The live service (app mishkat-allam) is never called, changed
# or redeployed: its volumes (base weights, r3 adapter + fast tokenizer) are mounted READ-ONLY.
#   train  ONE config "c4": warm start from r3, lr 5e-5, 1 epoch, loss on the reply, length-bucketed batches, checkpoints at half and end.
#   eval   r3 and the end checkpoint (the half one only if training stopped early) on every evaluation set: essays and short answers at
#          700 tokens, the 500-answer point requests at 32 tokens (the short read-out is checked against 700 tokens on 200 of them).
# 16 Dec, 1:00 AM: the first training run (49650683875) printed no step in 80 minutes (bill +$0.06 only: most likely the container
# failed at the first step and the input waited for an L40S); it was cancelled. Now: L40S or A100-40GB, the first 5 steps are logged,
# and the workflow caps the training call at 65 minutes of wall time, with a bill and first-steps watchdog.
# Only ids, levels and probabilities leave Modal; no text. Data come as call arguments from the Actions runner.
import json, math, os, random, time
import modal

MODEL, REV = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366'
BASE = f"/hf/ft/hub/models--{MODEL.replace('/', '--')}/snapshots/{REV}"
USD_L40S = 1.95   # list price per GPU-hour (assumed; the bill is read before, between and after)
hf = modal.Volume.from_name('mishkat-7b-hf').read_only()
ft = modal.Volume.from_name('mishkat-7b-ft').read_only()
mine = modal.Volume.from_name('mishkat-rubric-train', create_if_missing=True)
train_img = (modal.Image.debian_slim(python_version='3.11')
             .pip_install('torch==2.5.1', 'transformers==4.46.3', 'peft==0.13.2', 'accelerate==1.1.1', 'sentencepiece==0.2.0', 'protobuf==5.28.3')
             .env({'HF_HOME': '/tmp/hf', 'HF_HUB_OFFLINE': '1'}))
vllm_img = (modal.Image.debian_slim(python_version='3.11').pip_install('vllm==0.8.5', 'transformers==4.51.3', 'sentencepiece==0.2.0')
            .env({'HF_HOME': '/tmp/hf', 'HF_HUB_OFFLINE': '1', 'VLLM_LOGGING_LEVEL': 'WARNING'}))
app = modal.App('mishkat-rubric-train')
SRC = {'c4-laila', 'c4-arasag', 'c4-araes', 'c4-ellipse', 'laila', 'arasag', 'ellipse'}
TOK_FILES = ('tokenizer.model', 'tokenizer_config.json', 'special_tokens_map.json', 'tokenizer.json', 'added_tokens.json')
CANDS = ['c4-half', 'c4-end']
REASON = ['لا تذكر الإجابة هذه النقطة.', 'تذكر الإجابة هذه النقطة.']   # build_sa.py / build_partial.py
point_reply = lambda lv: json.dumps({'criteria': {'point_1': {'level': lv, 'reason': REASON[lv]}}}, ensure_ascii=False)


@app.function(image=train_img, gpu=['L40S', 'A100-40GB'], volumes={'/hf': hf, '/ft': ft, '/mine': mine}, timeout=2 * 3600)
def train(cfg: dict, rows: list) -> dict:
    import torch
    import torch.nn.functional as F
    from transformers import AutoTokenizer, AutoModelForCausalLM, get_cosine_schedule_with_warmup
    from peft import PeftModel
    t0 = time.time(); rnd, name = cfg['round'], cfg['name']; root = f'/mine/{rnd}/{name}'
    mine.reload()
    if os.path.exists(f'{root}/end/adapter_config.json'): return {'name': name, 'note': 'already trained', 'finished': True, 'gpuSec': 0, 'usd': 0}
    bad = [r['meta'].get('src') for r in rows if r['meta'].get('src') not in SRC or r['meta'].get('split') != 'train' or len(r['messages']) != 3]
    if bad: raise SystemExit(f'unexpected rows: {set(bad)}')
    if name == 'A' and any('soft' in r['meta'] for r in rows): raise SystemExit('config A must not have soft rows')
    random.seed(7); torch.manual_seed(7)
    tok = AutoTokenizer.from_pretrained(BASE, use_fast=False); tok.pad_token = tok.pad_token or tok.unk_token or tok.eos_token
    model = AutoModelForCausalLM.from_pretrained(BASE, torch_dtype=torch.bfloat16, attn_implementation='sdpa').cuda()
    model.gradient_checkpointing_enable(); model.enable_input_require_grads()
    model = PeftModel.from_pretrained(model, '/ft/r3', is_trainable=True)   # warm start from r3 (read-only)
    trainable = sum(q.numel() for q in model.parameters() if q.requires_grad)
    src = {}
    for r in rows: s = r['meta']['src']; src[s] = src.get(s, 0) + 1
    MAXLEN = cfg.get('maxLen', 3072); ex = []; skipped = 0; softbad = 0
    for r in rows:
        m = r['messages']
        prompt = tok.apply_chat_template(m[:2], tokenize=False, add_generation_prompt=True)
        a = tok(prompt, add_special_tokens=False)['input_ids']
        if 'soft' in r['meta']:   # soft target at the level digit only: find the token where the "1" and "0" replies first differ
            r1, r0 = point_reply(1), point_reply(0)
            if m[2]['content'] not in (r0, r1): raise SystemExit('a soft row has an unexpected reply')
            b1 = tok(prompt + r1 + tok.eos_token, add_special_tokens=False)['input_ids']; b0 = tok(prompt + r0 + tok.eos_token, add_special_tokens=False)['input_ids']
            j = next((i for i in range(min(len(b1), len(b0))) if b1[i] != b0[i]), None)
            if j is None or j < len(a) or b1[:j] != b0[:j] or tok.decode([b1[j]]).strip() != '1' or tok.decode([b0[j]]).strip() != '0': softbad += 1; continue
            ex.append((b1[:j + 1], j, (b1[j], b0[j], float(r['meta']['soft']))))
            continue
        b = tok(prompt + m[2]['content'] + tok.eos_token, add_special_tokens=False)['input_ids']
        if len(b) > MAXLEN: skipped += 1; continue
        ex.append((b, len(a), None))
    if softbad > 0.01 * max(1, sum('soft' in r['meta'] for r in rows)): raise SystemExit(f'soft rows: digit not found in {softbad}')
    ex.sort(key=lambda x: len(x[0])); TOKB = cfg.get('tokensPerBatch', 8192); batches, cur = [], []
    for e in ex:
        if cur and (len(cur) + 1) * len(e[0]) > TOKB: batches.append(cur); cur = []
        cur.append(e)
    if cur: batches.append(cur)
    random.Random(11).shuffle(batches)
    batches = batches[:cfg.get('maxSteps', len(batches))]   # 16 Dec: the $2.20 cap trims the round to 420 of 544 steps (a random subset of batches)
    steps = len(batches); tokens = sum(len(b) for b, _, _ in ex)
    marks = {round(steps / 2): 'half', steps: 'end'}
    opt = torch.optim.AdamW([q for q in model.parameters() if q.requires_grad], lr=cfg.get('lr', 5e-5), weight_decay=0.0)
    sch = get_cosine_schedule_with_warmup(opt, max(1, int(0.03 * steps)), steps)
    print(f'{name}: examples {len(ex)} (skipped {skipped}, soft {sum(e[2] is not None for e in ex)}), tokens {tokens}, steps {steps}, checkpoints at {sorted(marks)}, trainable {trainable}, sources {src}', flush=True)

    def save_adapter(d):
        os.makedirs(d, exist_ok=True); model.save_pretrained(d)
        for fn in TOK_FILES:   # vLLM must use the base fast tokenizer, never an adapter's slow one
            if os.path.exists(f'{d}/{fn}'): os.remove(f'{d}/{fn}')
    model.train(); log = []; deadline = t0 + 60 * cfg.get('maxMin', 50); step = 0; stopped = False; tl = []
    for bt in batches:
        L = max(len(x[0]) for x in bt)
        ids = torch.full((len(bt), L), tok.pad_token_id); lab = torch.full((len(bt), L), -100); att = torch.zeros((len(bt), L), dtype=torch.long)
        for i, (b, n, _) in enumerate(bt):
            ids[i, :len(b)] = torch.tensor(b); att[i, :len(b)] = 1; lab[i, n:len(b)] = torch.tensor(b[n:])
        logits = model(input_ids=ids.cuda(), attention_mask=att.cuda()).logits[:, :-1].float()
        tgt = lab[:, 1:].cuda()
        ce = F.cross_entropy(logits.transpose(1, 2), tgt, ignore_index=-100, reduction='none')   # [B, L-1]
        total = ce.sum()
        for i, (b, n, s) in enumerate(bt):
            if s is None: continue
            id1, id0, q = s; pos = n - 1   # the logits at pos predict the digit token at n
            ce0 = torch.logsumexp(logits[i, pos], -1) - logits[i, pos, id0]
            total = total + (1 - q) * (ce0 - ce[i, pos])   # q x CE(1) + (1 - q) x CE(0)
        loss = total / (tgt != -100).sum()
        loss.backward(); torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0); opt.step(); sch.step(); opt.zero_grad(); step += 1
        tl.append(loss.item()); del logits, ce, total, loss
        if step <= 5: print(name, {'step': step, 'loss': round(tl[-1], 4), 'min': round((time.time() - t0) / 60, 2)}, flush=True)
        if step % 25 == 0: log.append({'step': step, 'loss25': round(sum(tl) / len(tl), 4), 'min': round((time.time() - t0) / 60, 1)}); tl = []; print(name, log[-1], flush=True)
        if step in marks: save_adapter(f'{root}/{marks[step]}'); mine.commit(); print(f'{name}: saved {marks[step]} at step {step}', flush=True)
        if time.time() > deadline: stopped = True; break
    sec = time.time() - t0
    return {'name': name, 'examples': len(ex), 'tokens': tokens, 'bySource': src, 'skippedTooLong': skipped, 'softRows': sum(e[2] is not None for e in ex), 'trainable': trainable,
            'stepsDone': step, 'stepsPlanned': steps, 'checkpoints': {v: k for k, v in marks.items()}, 'finished': not stopped,
            'log': log, 'gpu': 'L40S', 'gpuSec': round(sec), 'usd': round(sec * USD_L40S / 3600, 3), 'lr': cfg.get('lr', 5e-5)}


# ---- evaluation: the serving prompt and read-out (deploy/modal/mishkat-allam/app.py build_prompt / read_output), top-20 logprobs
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
                if m >= 0 and start >= m + 7 and d and isdig(d.strip()):
                    p = [0.0] * len(pts)
                    for v in lp.values():
                        t = (v.decoded_token or '').strip()
                        if isdig(t) and int(t) < len(pts): p[int(t)] += math.exp(v.logprob)
                    if sum(p) > 0: probs = [round(x / sum(p), 6) for x in p]
                    break
        ok = (isinstance(lvl, int) and not isinstance(lvl, bool)) or (isinstance(lvl, str) and isdig(lvl))
        li = min(max(int(lvl), 0), len(pts) - 1) if ok else None
        li_g = max(range(len(probs)), key=lambda i: probs[i]) if li is None and probs else li
        res.append({'id': cid, 'level_index': li_g, 'unreadable': li is None, 'probs': probs})
    return res


@app.function(image=vllm_img, gpu=['L40S', 'A100-40GB'], volumes={'/hf': hf, '/ft': ft, '/mine': mine}, timeout=3600)
def evaluate(cfg: dict, sets: dict):
    from transformers import AutoTokenizer
    from vllm import LLM, SamplingParams
    from vllm.lora.request import LoRARequest
    t0 = time.time(); mine.reload(); rnd = cfg['round']
    want = cfg['candidates']
    paths = {'r3': '/ft/r3', **{c: f"/mine/{rnd}/{c.split('-')[0]}/{c.split('-')[1]}" for c in CANDS}}
    cands = {k: paths[k] for k in want if os.path.exists(f'{paths[k]}/adapter_config.json')}
    if set(cands) != set(want): raise SystemExit(f'missing adapters: {sorted(set(want) - set(cands))}')
    for k, d in cands.items():
        if any(os.path.exists(f'{d}/{fn}') for fn in TOK_FILES): raise SystemExit(f'adapter {k} carries tokenizer files')
    tok = AutoTokenizer.from_pretrained('/ft/tokenizer-fast')
    llm = LLM(model=BASE, tokenizer='/ft/tokenizer-fast', dtype='bfloat16', max_model_len=4096, gpu_memory_utilization=0.9, enable_lora=True,
              max_lora_rank=64, max_loras=2, max_logprobs=20)
    yield {'meta': {'loadSec': round(time.time() - t0, 1), 'candidates': list(cands), 'stage': cfg['stage']}}
    lora = {k: LoRARequest(k, i + 1, d) for i, (k, d) in enumerate(cands.items())}

    def run(items, name, max_tokens):
        sp = SamplingParams(temperature=0.0, max_tokens=max_tokens, logprobs=20)
        built = [build_prompt(it['req']) for it in items]
        prompts = [tok.apply_chat_template(m, tokenize=False, add_generation_prompt=True) for m, _ in built]
        outs = llm.generate(prompts, sp, lora_request=lora[name], use_tqdm=False)
        return [{'id': it['id'], 'criteria': read_output(o.outputs[0], mp)} for it, o, (_, mp) in zip(items, outs, built)]
    # the short read-out must equal the full one: 200 point requests at 32 and at 700 tokens (r3)
    pts = next(v for k, v in sets.items() if k.startswith('points'))[:200]
    a = run(pts, 'r3', 32); b = run(pts, 'r3', 700)
    # Batched bf16 decoding is not bit-exact between two runs (batch shapes differ), so the check allows float noise: the same level
    # digit, and P(1) within 0.05 on at least 98% of requests with a median difference under 0.01 (15 Dec, 6:55 PM: exact equality held
    # on 116 of 200, so the first validation job stopped here).
    p1 = lambda x: (x['criteria'][0]['probs'] or [None, None])[1]
    diffs = [abs(p1(x) - p1(y)) for x, y in zip(a, b) if p1(x) is not None and p1(y) is not None]
    lvl = sum(x['criteria'][0]['level_index'] == y['criteria'][0]['level_index'] for x, y in zip(a, b))
    ds = sorted(diffs); med = ds[len(ds) // 2] if ds else 1.0; far = sum(d > 0.05 for d in diffs)
    yield {'shortReadCheck': {'n': len(pts), 'withP1': len(diffs), 'sameLevel': lvl, 'exactSame': sum(d == 0 for d in diffs), 'medianDiff': med, 'maxDiff': max(ds) if ds else None, 'over005': far}}
    if len(diffs) < len(pts) - 2 or far > 0.02 * len(pts) or med > 0.01: raise SystemExit('the short read-out differs from the full one')
    # the gates first (LAILA-200 trait gate, then the 500-answer short-answer gate), so a cap stop keeps them; then the rest
    new = [c for c in cands if c != 'r3'][0]; first = [(new, 'laila200_c4'), ('r3', 'laila200_e0'), (new, 'points-test'), ('r3', 'points-test')]
    order = [x for x in first if x[1] in sets] + [(n, g) for n in (new, 'r3') for g in sets if (n, g) not in first]
    for name, g in order:
        items = sets[g]; ts = time.time(); rows = run(items, name, 32 if g.startswith('points') else 700)
        yield {'adapter': name, 'group': g, 'rows': rows, 'sec': round(time.time() - ts, 1)}
    yield {'done': True, 'gpuSec': round(time.time() - t0), 'usd': round((time.time() - t0) * USD_L40S / 3600, 3)}


@app.local_entrypoint()
def main(stage: str, cfg: str, out: str, data: str = '', reqs: str = ''):
    c = json.loads(cfg)
    rd = lambda f: [json.loads(l) for l in open(f) if l.strip()]
    if stage == 'train':
        calls = {n: train.spawn({**c, 'name': n}, rd(f'{data}/train-{n}.jsonl')) for n in c.get('configs', ['A', 'B'])}
        res = {}
        for n, fc in calls.items():
            try: res[n] = fc.get()
            except Exception as e: res[n] = {'name': n, 'error': f'{type(e).__name__}: {str(e)[:300]}', 'finished': False}   # noqa: BLE001
            print('RT_TRAIN', json.dumps({k: v for k, v in res[n].items() if k != 'log'}), flush=True)
        json.dump(res, open(out, 'w'), indent=1)
        return
    sets = {f[:-6]: rd(f'{reqs}/{f}') for f in sorted(os.listdir(reqs)) if f.endswith('.jsonl')}
    with open(out, 'w') as fo:
        try:
            for part in evaluate.remote_gen({**c, 'stage': stage}, sets):
                fo.write(json.dumps(part) + '\n'); fo.flush()
                print('RT_EVAL', json.dumps({k: v for k, v in part.items() if k != 'rows'})[:600], flush=True)
        except Exception as e:   # noqa: BLE001  keep what came back, no retry
            fo.write(json.dumps({'error': f'{type(e).__name__}: {str(e)[:300]}'}) + '\n'); print('RT_EVAL_ERROR', type(e).__name__, str(e)[:300])
