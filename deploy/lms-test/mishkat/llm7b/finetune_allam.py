# Mishkat 7B: LoRA fine-tune of ALLaM-7B-Instruct (Apache-2.0) on Modal, then evaluation with vLLM (owner-approved 2 Dec 2026; Modal cap $50;
# offline only). Separate app "mishkat-7b-ft"; volumes mishkat-7b-hf (base weights), mishkat-7b-data (train/eval jsonl, private) and
# mishkat-7b-ft (adapters). The mishkat app and the mishkat-bundles volume are not touched. Only numbers and per-item levels by id leave Modal.
# Usage: modal run finetune_allam.py --cfg '{"round":"r1","epochs":1,"lr":2e-4,"rank":16,"maxMin":80}' --out report.json [--eval-only]
import json, math, os, time
import modal

MODEL, REV = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366'
USD = {'H100': 3.95, 'L40S': 1.95}   # Modal list prices per GPU-hour (assumed; stated in the report)
hf = modal.Volume.from_name('mishkat-7b-hf', create_if_missing=True)
data = modal.Volume.from_name('mishkat-7b-data', create_if_missing=True)
ft = modal.Volume.from_name('mishkat-7b-ft', create_if_missing=True)
train_img = (modal.Image.debian_slim(python_version='3.11')
             .pip_install('torch==2.5.1', 'transformers==4.46.3', 'peft==0.13.2', 'accelerate==1.1.1', 'hf_transfer==0.1.9', 'huggingface_hub==0.26.5', 'sentencepiece==0.2.0', 'protobuf==5.28.3')
             .env({'HF_HOME': '/hf/ft', 'HF_HUB_ENABLE_HF_TRANSFER': '1'}))   # own cache dir (the baseline app uses /hf)
vllm_img = modal.Image.debian_slim(python_version='3.11').pip_install('vllm==0.8.5', 'transformers==4.51.3', 'hf_transfer==0.1.9', 'sentencepiece==0.2.0').env({'HF_HOME': '/hf/ft', 'HF_HUB_ENABLE_HF_TRANSFER': '1'})
app = modal.App('mishkat-7b-ft')

@app.function(image=train_img, volumes={'/hf': hf}, timeout=1800, cpu=2)
def download():
    from huggingface_hub import snapshot_download
    p = snapshot_download(MODEL, revision=REV, allow_patterns=['*.json', '*.safetensors', 'tokenizer.model'])
    hf.commit()   # so the GPU containers see the weights
    return p

@app.function(image=train_img, volumes={'/hf': hf, '/ft': ft}, timeout=900, cpu=2)
def fast_tokenizer() -> str:
    """vLLM fails on ALLaM's slow SentencePiece tokenizer; convert it once to a fast tokenizer (tokenizer.json) and keep it on the volume."""
    from huggingface_hub import snapshot_download
    from transformers import LlamaTokenizerFast
    d = '/ft/tokenizer-fast'
    if os.path.exists(f'{d}/tokenizer.json'): return d
    hf.reload(); p = snapshot_download(MODEL, revision=REV, local_files_only=True)
    LlamaTokenizerFast.from_pretrained(p, from_slow=True).save_pretrained(d); ft.commit()
    return d

@app.function(image=train_img, gpu='H100', volumes={'/hf': hf, '/data': data, '/ft': ft}, timeout=3 * 3600 + 600)
def train(cfg: dict) -> dict:
    import torch, random
    from huggingface_hub import snapshot_download
    from transformers import AutoTokenizer, AutoModelForCausalLM, get_cosine_schedule_with_warmup
    from peft import LoraConfig, get_peft_model
    t0 = time.time(); random.seed(7); torch.manual_seed(7)
    hf.reload(); p = snapshot_download(MODEL, revision=REV, local_files_only=True)
    tok = AutoTokenizer.from_pretrained(p, use_fast=False);   # ALLaM ships a SentencePiece model only
    tok.pad_token = tok.pad_token or tok.unk_token or tok.eos_token
    model = AutoModelForCausalLM.from_pretrained(p, torch_dtype=torch.bfloat16, attn_implementation='sdpa').cuda()
    model.gradient_checkpointing_enable(); model.enable_input_require_grads()
    if cfg.get('initAdapter'):   # round 4: continue from an earlier adapter (warm start)
        from peft import PeftModel
        ft.reload(); model = PeftModel.from_pretrained(model, f"/ft/{cfg['initAdapter']}", is_trainable=True)
    else:
        model = get_peft_model(model, LoraConfig(r=cfg.get('rank', 16), lora_alpha=2 * cfg.get('rank', 16), lora_dropout=0.05, task_type='CAUSAL_LM',
                                                 target_modules=['q_proj', 'k_proj', 'v_proj', 'o_proj', 'gate_proj', 'up_proj', 'down_proj']))
    rows = [json.loads(l) for l in open('/data/train.jsonl')]
    MAXLEN = cfg.get('maxLen', 3072); ex = []; skipped = 0
    for r in rows:   # loss on the assistant reply only
        m = r['messages']
        prompt = tok.apply_chat_template(m[:2], tokenize=False, add_generation_prompt=True)
        full = prompt + m[2]['content'] + tok.eos_token
        a = tok(prompt, add_special_tokens=False)['input_ids']; b = tok(full, add_special_tokens=False)['input_ids']
        if len(b) > MAXLEN: skipped += 1; continue
        ex.append((b, len(a)))
    ex.sort(key=lambda x: len(x[0]))   # length-bucketed batches (shuffled across buckets) to save padding
    TOKB = cfg.get('tokensPerBatch', 16384)
    batches, cur = [], []
    for e in ex:
        if cur and (len(cur) + 1) * len(e[0]) > TOKB: batches.append(cur); cur = []
        cur.append(e)
    if cur: batches.append(cur)
    epochs = cfg.get('epochs', 1); steps = len(batches) * epochs
    opt = torch.optim.AdamW([q for q in model.parameters() if q.requires_grad], lr=cfg.get('lr', 2e-4), weight_decay=0.0)
    sch = get_cosine_schedule_with_warmup(opt, max(1, int(0.03 * steps)), steps)
    model.train(); step = 0; log = []; stopped = False; deadline = t0 + 60 * cfg.get('maxMin', 80)
    for ep in range(epochs):
        random.shuffle(batches)
        for bt in batches:
            L = max(len(x[0]) for x in bt)
            ids = torch.full((len(bt), L), tok.pad_token_id); lab = torch.full((len(bt), L), -100); att = torch.zeros((len(bt), L), dtype=torch.long)
            for i, (b, n) in enumerate(bt):
                ids[i, :len(b)] = torch.tensor(b); att[i, :len(b)] = 1; lab[i, n:len(b)] = torch.tensor(b[n:])
            out = model(input_ids=ids.cuda(), attention_mask=att.cuda(), labels=lab.cuda())
            out.loss.backward(); torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0); opt.step(); sch.step(); opt.zero_grad(); step += 1
            if step % 50 == 0: log.append({'step': step, 'loss': round(out.loss.item(), 4), 'min': round((time.time() - t0) / 60, 1)}); print(log[-1], flush=True)
            if time.time() > deadline: stopped = True; break
        if stopped: break
    d = f"/ft/{cfg['round']}"; model.save_pretrained(d); ft.commit()
    sec = time.time() - t0
    return {'round': cfg['round'], 'examples': len(ex), 'skippedTooLong': skipped, 'steps': step, 'stepsPlanned': steps, 'stoppedByBudget': stopped,
            'log': log, 'gpu': 'H100', 'gpuSec': round(sec), 'usd': round(sec * USD['H100'] / 3600, 3)}

@app.function(image=vllm_img, gpu='L40S', volumes={'/hf': hf, '/data': data, '/ft': ft}, timeout=3600)
def evaluate(rnd: str | None) -> dict:
    from huggingface_hub import snapshot_download
    from vllm import LLM, SamplingParams
    from vllm.lora.request import LoRARequest
    t0 = time.time()
    hf.reload(); ft.reload(); p = snapshot_download(MODEL, revision=REV, local_files_only=True)
    llm = LLM(model=p, tokenizer='/ft/tokenizer-fast', dtype='bfloat16', max_model_len=4096, gpu_memory_utilization=0.9, enable_lora=bool(rnd), max_lora_rank=64)
    load = time.time() - t0
    if rnd and not os.path.exists(f'/ft/{rnd}/adapter_config.json'): raise SystemExit(f'no adapter saved for {rnd}')
    if rnd:   # the adapter's own (slow) tokenizer files would make vLLM load the slow tokenizer again; the base fast one is used
        for fn in ('tokenizer.model', 'tokenizer_config.json', 'special_tokens_map.json', 'tokenizer.json', 'added_tokens.json'):
            if os.path.exists(f'/ft/{rnd}/{fn}'): os.remove(f'/ft/{rnd}/{fn}')
        ft.commit()
    lora = LoRARequest(rnd, 1, f'/ft/{rnd}') if rnd else None
    sp = SamplingParams(temperature=0.0, max_tokens=600)
    out = {'loadSec': round(load, 1), 'sets': {}}
    for f in sorted(os.listdir('/data')):
        if not f.startswith('eval-'): continue
        rows = [json.loads(l) for l in open(f'/data/{f}')]
        convs = [r['messages'][:2] for r in rows]
        t = time.time(); res = llm.chat(convs, sp, lora_request=lora, use_tqdm=False); bs = time.time() - t
        lat = []
        for c in convs[:20]:   # one at a time, warm: latency as a single request sees it
            s = time.time(); llm.chat([c], sp, lora_request=lora, use_tqdm=False); lat.append(time.time() - s)
        items = []
        for r, o in zip(rows, res):
            txt = o.outputs[0].text; lv = None
            try:
                j = json.loads(txt[txt.index('{'): txt.rindex('}') + 1]); c = j.get('criteria', j)
                lv = {k: int(v['level'] if isinstance(v, dict) else v) for k, v in c.items()}
            except Exception: pass
            items.append({'id': r['meta']['id'], 'labels': r['meta']['labels'], 'human2': r['meta'].get('human2'), 'pred': lv})
        lat.sort()
        out['sets'][f[5:-6]] = {'items': items, 'batchSec': round(bs, 1), 'n': len(rows), 'latency': {'p50': round(lat[len(lat) // 2], 2), 'p95': round(lat[int(len(lat) * 0.95) - 1], 2)}}
    out['gpuSec'] = round(time.time() - t0); out['usd'] = round(out['gpuSec'] * USD['L40S'] / 3600, 3)
    return out

def metrics(ev):
    import numpy as np
    def qwk(a, b, k):
        O = np.zeros((k, k))
        for x, y in zip(a, b): O[x, y] += 1
        W = np.array([[(i - j) ** 2 for j in range(k)] for i in range(k)]) / max(1, (k - 1) ** 2)
        E = np.outer(O.sum(1), O.sum(0)) / max(1, O.sum())
        return float(1 - (W * O).sum() / (W * E).sum()) if (W * E).sum() else float('nan')
    rep = {}
    for name, s in ev['sets'].items():
        crit = sorted({c for it in s['items'] for c in it['labels']}); per = {}
        valid = sum(1 for it in s['items'] if it['pred'] and all(c in it['pred'] for c in it['labels'])) / max(1, len(s['items']))
        for c in crit:
            k = max(2, 1 + max(it['labels'][c] for it in s['items'] if c in it['labels']))   # levels seen in the reference (0-1 or 0-2)
            pr = [(min(max(it['pred'][c], 0), k - 1), it['labels'][c]) for it in s['items'] if it['pred'] and c in it['pred'] and c in it['labels']]
            if not pr: continue
            a = np.array([x for x, _ in pr]); h = np.array([y for _, y in pr])
            d = {'n': len(pr), 'within1': round(float((abs(a - h) <= 1).mean()), 3), 'exact': round(float((a == h).mean()), 3), 'qwk': round(qwk(a, h, k), 3)}
            hh = [it['human2'][c] for it in s['items'] if it.get('human2') and isinstance(it['human2'], dict) and c in it['human2'] and None not in it['human2'][c]]
            if hh:
                x = np.array([u for u, _ in hh]); y = np.array([v for _, v in hh])
                d['humanHuman'] = {'exact': round(float((x == y).mean()), 3), 'within1': round(float((abs(x - y) <= 1).mean()), 3), 'qwk': round(qwk(x, y, k), 3)}
            per[c] = d
        pts = [(min(max(it['pred'][c], 0), 1), it['labels'][c]) for it in s['items'] if it['pred'] for c in it['labels'] if c.startswith('point_') and c in it['pred']]
        if pts:   # the checklist points pooled (each 0-1)
            a = np.array([x for x, _ in pts]); h = np.array([y for _, y in pts])
            per['points (all)'] = {'n': len(pts), 'within1': 1.0, 'exact': round(float((a == h).mean()), 3), 'qwk': round(qwk(a, h, 2), 3)}
            for c in [c for c in list(per) if c.startswith('point_')]: per.pop(c)
        rep[name] = {'n': s['n'], 'jsonValid': round(valid, 3), 'latency': s['latency'], 'batchSecPerItem': round(s['batchSec'] / max(1, s['n']), 3), 'perCriterion': per}
    return rep

@app.local_entrypoint()
def main(cfg: str, out: str, eval_only: bool = False):
    c = json.loads(cfg); print('weights:', download.remote())
    res = {'cfg': c, 'usdRates': USD}
    print('tokenizer:', fast_tokenizer.remote())
    if not (eval_only or c.get('evalOnly')):
        res['train'] = train.remote(c); print('train:', json.dumps({k: v for k, v in res['train'].items() if k != 'log'}))
        json.dump(res, open(out, 'w'), ensure_ascii=False, indent=1)   # keep the training numbers even if the evaluation fails
    ev = evaluate.remote(None if c['round'] == 'r0' else c['round'])
    res['eval'] = {'loadSec': ev['loadSec'], 'gpuSec': ev['gpuSec'], 'usd': ev['usd'], 'metrics': metrics(ev)}
    res['marks'] = {k: {it['id']: it['pred'] for it in s['items']} for k, s in ev['sets'].items()}
    res['usdRound'] = round(res.get('train', {}).get('usd', 0) + ev['usd'], 3)
    json.dump(res, open(out, 'w'), ensure_ascii=False, indent=1)
    print(json.dumps({k: v for k, v in res['eval']['metrics'].items()}, indent=1)); print('round $', res['usdRound'])
