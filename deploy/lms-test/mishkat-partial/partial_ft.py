# Mishkat partial credit, step 2 (owner GO 15 Dec 2026, PLAN_PARTIAL_CREDIT_2.md; LMS track): a small LoRA round on top of Mishkat r3 that
# answers "is this point present: yes/no", then an offline evaluation of r3 and the new adapter side by side. Ephemeral `modal run` only.
# The live service (app mishkat-allam) is never touched: its volumes are mounted READ-ONLY (base weights mishkat-7b-hf; the r3 adapter and
# the fast tokenizer in mishkat-7b-ft; r3's training data and LAILA's held-out essays in mishkat-7b-data). This script writes only to its
# own volume "mishkat-partial": checkpoints and the new adapter. No dataset is stored on Modal by this script: the per-point training rows
# (build_partial.py, AR-ASAG) and the evaluation requests (mishkatPartialReqs.ts) are passed as call arguments from the Actions runner.
# Recipe from the tutor track's finetune_allam.py (read-only): loss on the assistant reply only, length-bucketed batches, AdamW + cosine,
# warm start from r3 as round 4 did; here 1 epoch, lr 1e-4, on ONE L40S in bf16 (the precision the service runs; a deviation from the
# plan's "QLoRA", which a 7B model does not need on 48 GB), a checkpoint every `ckptEvery` steps with automatic resume, under `maxMin`.
# r3's own HUMAN-MARKED essay rows (laila, araes, ellipse, asap2; split train) are mixed in at `mixRatio` so essays do not regress; never
# model-marked, synthetic or DeepSeek-labelled rows, and never the Egyptian history set or QAES (those appear only as evaluation requests).
# Only numbers, levels and confidences by id leave Modal.
# Usage: modal run partial_ft.py --stage train --cfg '{"round":"p1","maxMin":75}' --data partial-train.jsonl --out train.json
#        modal run partial_ft.py --stage eval  --cfg '{"round":"p1"}' --data heldout-arasag.jsonl --reqs DIR --out eval.json
import json, math, os, random, time
import modal

MODEL, REV = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366'
BASE = f"/hf/ft/hub/models--{MODEL.replace('/', '--')}/snapshots/{REV}"   # the cached snapshot the service loads (its HF_HOME is /hf/ft)
USD_L40S = 1.95   # Modal list price per GPU-hour (assumed; the bill is read before and after each job)
hf = modal.Volume.from_name('mishkat-7b-hf').read_only()
ft = modal.Volume.from_name('mishkat-7b-ft').read_only()
data = modal.Volume.from_name('mishkat-7b-data').read_only()
mine = modal.Volume.from_name('mishkat-partial', create_if_missing=True)
train_img = (modal.Image.debian_slim(python_version='3.11')
             .pip_install('torch==2.5.1', 'transformers==4.46.3', 'peft==0.13.2', 'accelerate==1.1.1', 'sentencepiece==0.2.0', 'protobuf==5.28.3')
             .env({'HF_HOME': '/tmp/hf', 'HF_HUB_OFFLINE': '1'}))
vllm_img = (modal.Image.debian_slim(python_version='3.11').pip_install('vllm==0.8.5', 'transformers==4.51.3', 'sentencepiece==0.2.0')
            .env({'HF_HOME': '/tmp/hf', 'HF_HUB_OFFLINE': '1', 'VLLM_LOGGING_LEVEL': 'WARNING'}))
app = modal.App('mishkat-partial-ft')
MIX_SRC = {'laila', 'araes', 'ellipse', 'asap2'}   # human-marked; r3's arasag rows are left out so the AR-ASAG held-out questions stay clean
TOK_FILES = ('tokenizer.model', 'tokenizer_config.json', 'special_tokens_map.json', 'tokenizer.json', 'added_tokens.json')


@app.function(image=train_img, gpu='L40S', volumes={'/hf': hf, '/ft': ft, '/data': data, '/mine': mine}, timeout=3 * 3600)
def train(cfg: dict, own: list) -> dict:
    import torch
    from transformers import AutoTokenizer, AutoModelForCausalLM, get_cosine_schedule_with_warmup
    from peft import PeftModel, set_peft_model_state_dict
    from safetensors.torch import load_file
    t0 = time.time(); rnd = cfg['round']; ck = f'/mine/ckpt/{rnd}'; final = f'/mine/{rnd}'
    mine.reload()
    if os.path.exists(f'{final}/adapter_config.json'): return {'round': rnd, 'note': 'already trained', 'gpuSec': 0, 'usd': 0}
    random.seed(7); torch.manual_seed(7)
    tok = AutoTokenizer.from_pretrained(BASE, use_fast=False); tok.pad_token = tok.pad_token or tok.unk_token or tok.eos_token
    model = AutoModelForCausalLM.from_pretrained(BASE, torch_dtype=torch.bfloat16, attn_implementation='sdpa').cuda()
    model.gradient_checkpointing_enable(); model.enable_input_require_grads()
    model = PeftModel.from_pretrained(model, f"/ft/{cfg.get('initAdapter', 'r3')}", is_trainable=True)   # warm start from r3 (read-only)
    trainable = sum(q.numel() for q in model.parameters() if q.requires_grad)
    pool = [r for r in (json.loads(l) for l in open('/data/train.jsonl'))
            if (r.get('meta') or {}).get('src') in MIX_SRC and (r['meta'].get('split') or 'train') == 'train' and len(r.get('messages') or []) == 3]
    rs = random.Random(20261215); n_mix = int(len(own) * cfg.get('mixRatio', 0.25))
    ar = [r for r in pool if r['meta'].get('lang', 'ar') == 'ar']; en = [r for r in pool if r['meta'].get('lang') == 'en']
    n_ar = min(len(ar), int(n_mix * 0.8)); mix = rs.sample(ar, n_ar) + rs.sample(en, min(len(en), n_mix - n_ar))
    src = {}
    for r in own + mix: s = r['meta']['src']; src[s] = src.get(s, 0) + 1
    MAXLEN = cfg.get('maxLen', 3072); ex = []; skipped = 0
    for r in own + mix:   # loss on the assistant reply only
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
    random.Random(11).shuffle(batches)   # a fixed order, so a resumed job continues exactly where the checkpoint stopped
    steps = len(batches); tokens = sum(len(b) for b, _ in ex)
    opt = torch.optim.AdamW([q for q in model.parameters() if q.requires_grad], lr=cfg.get('lr', 1e-4), weight_decay=0.0)
    sch = get_cosine_schedule_with_warmup(opt, max(1, int(0.03 * steps)), steps)
    start = 0
    if os.path.exists(f'{ck}/state.pt'):   # resume from the last checkpoint
        set_peft_model_state_dict(model, load_file(f'{ck}/adapter_model.safetensors'))
        st = torch.load(f'{ck}/state.pt', weights_only=False); opt.load_state_dict(st['opt']); sch.load_state_dict(st['sch']); start = st['step']
        print(f'resumed at step {start}/{steps}', flush=True)
    print(f'examples {len(ex)} (skipped {skipped}), tokens {tokens}, steps {steps}, trainable {trainable}, sources {src}', flush=True)

    def save_ckpt(step):
        os.makedirs(ck, exist_ok=True); model.save_pretrained(ck)
        torch.save({'opt': opt.state_dict(), 'sch': sch.state_dict(), 'step': step}, f'{ck}/state.pt'); mine.commit()
    model.train(); log = []; deadline = t0 + 60 * cfg.get('maxMin', 75); step = start; stopped = False; tl = []
    for bt in batches[start:]:
        L = max(len(x[0]) for x in bt)
        ids = torch.full((len(bt), L), tok.pad_token_id); lab = torch.full((len(bt), L), -100); att = torch.zeros((len(bt), L), dtype=torch.long)
        for i, (b, n) in enumerate(bt):
            ids[i, :len(b)] = torch.tensor(b); att[i, :len(b)] = 1; lab[i, n:len(b)] = torch.tensor(b[n:])
        out = model(input_ids=ids.cuda(), attention_mask=att.cuda(), labels=lab.cuda())
        out.loss.backward(); torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0); opt.step(); sch.step(); opt.zero_grad(); step += 1
        tl.append(out.loss.item())
        if step % 25 == 0: log.append({'step': step, 'loss25': round(sum(tl) / len(tl), 4), 'min': round((time.time() - t0) / 60, 1)}); tl = []; print(log[-1], flush=True)
        if step % cfg.get('ckptEvery', 100) == 0: save_ckpt(step)
        if time.time() > deadline: stopped = True; break
    if stopped: save_ckpt(step)
    else:
        os.makedirs(final, exist_ok=True); model.save_pretrained(final)
        for fn in TOK_FILES:   # vLLM must use the base fast tokenizer, never an adapter's slow one
            if os.path.exists(f'{final}/{fn}'): os.remove(f'{final}/{fn}')
        mine.commit()
    sec = time.time() - t0
    return {'round': rnd, 'examples': len(ex), 'tokens': tokens, 'bySource': src, 'mixPoolHumanMarked': len(pool), 'skippedTooLong': skipped, 'trainable': trainable,
            'stepsDone': step, 'stepsPlanned': steps, 'resumedFrom': start, 'finished': not stopped, 'log': log, 'gpu': 'L40S', 'gpuSec': round(sec),
            'usd': round(sec * USD_L40S / 3600, 3)}


# ---- evaluation: the serving app's prompt and confidence, copied from deploy/modal/mishkat-allam/app.py (build_prompt, read_output; r3 has no
# source section), and the same call: the fast tokenizer's chat template, a string prompt, temperature 0, 700 tokens, top-5 logprobs.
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
    res = {}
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
        res[cid] = {'level': pts[li] if li is not None else None, 'confidence': conf if li is not None else 0.0}
    return res


@app.function(image=vllm_img, gpu='L40S', volumes={'/hf': hf, '/ft': ft, '/data': data, '/mine': mine}, timeout=3600)
def evaluate(cfg: dict, reqs: dict, held: list) -> dict:
    from transformers import AutoTokenizer
    from vllm import LLM, SamplingParams
    from vllm.lora.request import LoRARequest
    t0 = time.time(); mine.reload()
    adapters = {'r3': '/ft/r3', **({cfg['round']: f"/mine/{cfg['round']}"} if cfg.get('round') else {})}
    for k, d in adapters.items():
        if not os.path.exists(f'{d}/adapter_config.json'): raise SystemExit(f'no adapter at {k}')
        if any(os.path.exists(f'{d}/{fn}') for fn in TOK_FILES): raise SystemExit(f'adapter {k} carries tokenizer files')
    tok = AutoTokenizer.from_pretrained('/ft/tokenizer-fast')
    llm = LLM(model=BASE, tokenizer='/ft/tokenizer-fast', dtype='bfloat16', max_model_len=4096, gpu_memory_utilization=0.9, enable_lora=True, max_lora_rank=64, max_loras=2)
    load = time.time() - t0
    sp = SamplingParams(temperature=0.0, max_tokens=700, logprobs=5)
    laila = [json.loads(l) for l in open('/data/eval-laila.jsonl')]
    sets = {**{name: [(r['id'], build_prompt(r['req'])) for r in rows] for name, rows in reqs.items()},
            'heldout_arasag': [(r['meta']['id'], (r['messages'][:2], {'point_1': [0, 1]})) for r in held]}   # already in the serving format
    prompts = {name: [tok.apply_chat_template(b[0], tokenize=False, add_generation_prompt=True) for _, b in rows] for name, rows in sets.items()}
    out = {'loadSec': round(load, 1), 'counts': {k: len(v) for k, v in sets.items()} | {'laila': len(laila)},
           'heldMeta': {r['meta']['id']: {'label': r['meta']['labels']['point_1'], 'avg': r['meta'].get('avg'), 'n': r['meta'].get('n'), 'variant': r['meta'].get('variant')} for r in held},
           'adapters': {}}
    for i, (name, d) in enumerate(adapters.items()):
        lora = LoRARequest(name, i + 1, d); a = {}; ts = time.time()
        for set_name, rows in sets.items():   # exactly as the live service builds and reads a request
            res = llm.generate(prompts[set_name], sp, lora_request=lora, use_tqdm=False)
            a[set_name] = {rid: read_output(o.outputs[0], b[1]) for (rid, b), o in zip(rows, res)}
        res = llm.chat([r['messages'][:2] for r in laila], SamplingParams(temperature=0.0, max_tokens=600), lora_request=lora, use_tqdm=False)   # as r3's own evaluation
        items = []
        for r, o in zip(laila, res):
            txt = o.outputs[0].text; lv = None
            try:
                j = json.loads(txt[txt.index('{'): txt.rindex('}') + 1]); c = j.get('criteria', j); lv = {k: int(v['level'] if isinstance(v, dict) else v) for k, v in c.items()}
            except Exception: pass
            items.append({'id': r['meta']['id'], 'labels': r['meta']['labels'], 'human2': r['meta'].get('human2'), 'pred': lv})
        a['laila'] = items
        a['sec'] = round(time.time() - ts, 1)
        out['adapters'][name] = a
        print(f'{name}: {a["sec"]} s', flush=True)
    out['gpuSec'] = round(time.time() - t0); out['usd'] = round(out['gpuSec'] * USD_L40S / 3600, 3)
    return out


@app.local_entrypoint()
def main(stage: str, cfg: str, data: str, out: str, reqs: str = ''):
    c = json.loads(cfg)
    rows = [json.loads(l) for l in open(data) if l.strip()]
    if stage == 'train':
        r = train.remote(c, rows)
    else:
        rq = {name: [json.loads(l) for l in open(f'{reqs}/{name}.jsonl') if l.strip()] for name in ('points', 'qaes')}
        r = evaluate.remote(c, rq, rows)
    json.dump(r, open(out, 'w'), ensure_ascii=False, indent=1)
    print(json.dumps({k: v for k, v in r.items() if k not in ('log', 'adapters', 'heldMeta')}))
