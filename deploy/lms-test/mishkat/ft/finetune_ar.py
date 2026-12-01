# Mishkat Arabic encoder FULL fine-tune on a Modal GPU (owner go, 1 Dec 2026 evening; docs/tutor/MISHKAT_RETRAIN_PLAN.md round 3).
# CAMeL-Lab/bert-base-arabic-camelbert-msa (all weights) + mean pooling + a throwaway linear head on 8 masked targets:
#   essay task/grammar/vocabulary/organisation/mechanics (0-2), short-answer grammar/mechanics (0-1, the finer target), holistic (0-2).
# Data: stage 1 (LAILA minus the 200 human re-check essays, AR-AES, AR-ASAG; downloaded at run time, never stored) + stage 2 (the
# model-marked ENARA pool and the constructed injected-error rows, mapping v2). Every held-out text (holdout-all.json) is excluded.
# Saves the ENCODER only to Volume mishkat-ft:/ar/<run-id>; train_mishkat.py then builds the heads on it (MK_ENCODER_DIR).
# COST GUARD: A10G, hard cap 40 min (about $0.73 at an assumed $1.10/h); training stops at 30 min with the best epoch kept.
import json, os, re, time, pathlib
import modal

HERE = pathlib.Path(__file__).resolve().parent
BASE = 'CAMeL-Lab/bert-base-arabic-camelbert-msa'
GPU, USD_PER_GPU_HOUR, TIMEOUT_MIN, TRAIN_BUDGET_MIN = 'A10G', 1.10, 40, 30
MAXLEN, EPOCHS, LR, BATCH, VAL_FRAC, OVER_W, SEED = 256, 3, 3e-5, 16, 0.05, 3.0, 20261201
DATA = os.environ.get('MK_FT_DATA', '')
TARGETS = ['e_task', 'e_grammar', 'e_vocab', 'e_org', 'e_mech', 's_grammar', 's_mech', 'holistic']
OVER_COLS = [1, 4, 5, 6]

image = (
    modal.Image.debian_slim(python_version='3.11').apt_install('git', 'curl')
    .pip_install('torch', 'transformers', 'pandas', 'numpy')
    .env({'HF_HOME': '/models', 'TOKENIZERS_PARALLELISM': 'false', 'HF_HUB_DISABLE_PROGRESS_BARS': '1', 'TRANSFORMERS_VERBOSITY': 'error'})
    .run_commands(f'python -c "from transformers import AutoTokenizer, AutoModel; AutoTokenizer.from_pretrained(\'{BASE}\'); AutoModel.from_pretrained(\'{BASE}\')"')
)
if DATA: image = image.add_local_dir(DATA, '/root/data')
if os.environ.get('MK_FT_V3B'): image = image.add_local_file(os.environ['MK_FT_V3B'], '/root/v3b-human.json')
vol = modal.Volume.from_name('mishkat-ft', create_if_missing=True)
app = modal.App('mishkat-ft-ar', image=image)
RUN_ID_RE = re.compile(r'^\d{8}-[0-9a-f]{7}$')

def build(log):
    import io, subprocess
    import numpy as np, pandas as pd
    nan = np.nan; T, Y, src = [], [], []
    def row(text, vals, s):
        y = [nan] * len(TARGETS)
        for k, v in vals.items(): y[TARGETS.index(k)] = float(v)
        T.append(str(text)); Y.append(y); src.append(s)
    hold = {h['answer'] for h in json.load(open('/root/data/constructed/holdout-all.json'))}
    recheck = {str(x) for x in json.load(open('/root/v3b-human.json'))['results']['laila']['sampledIds']}
    b = lambda v: 0 if v <= 1 else 1 if v <= 3 else 2
    subprocess.run('git clone -q --depth 1 https://gitlab.com/bigirqu/laila.git /tmp/laila', shell=True, check=True)
    df = pd.read_csv('/tmp/laila/essays_and_scores/all_essays_with_indivdual_rater_scores.csv', dtype={'essay_id': str})
    df = df[~df.essay_id.isin(recheck)].dropna(subset=['essay']); hmax = max(1.0, float(df.holistic.max()))
    for r in df.itertuples():
        row(r.essay, {'e_task': min(2, max(0, round(r.relevance))), 'e_grammar': b(r.grammar), 'e_vocab': b(r.vocabulary), 'e_org': b(r.organization), 'e_mech': b(r.mechanics), 'holistic': r.holistic / hmax * 2}, 'laila')
    subprocess.run(['curl', '-sSfL', '-o', '/tmp/araes.csv', 'https://huggingface.co/datasets/Rnghazawi-NLP/AR-AES/resolve/main/ARAES%20Dataset%20-%20Essays%20and%20Marks.csv'], check=True)
    ae = pd.read_csv('/tmp/araes.csv'); tcol = [c for c in ae.columns if ae[c].astype(str).str.len().mean() > 100][0]
    sc = ae[[c for c in ae.columns if 'final' in c.lower()]].astype(float).mean(1); lo, hi = float(sc.min()), float(sc.max())
    for t, s in zip(ae[tcol].astype(str), sc): row(t, {'holistic': (s - lo) / (hi - lo) * 2}, 'araes')
    subprocess.run(['curl', '-sSfL', '-o', '/tmp/arasag.txt', 'https://raw.githubusercontent.com/leilaouahrani/AR-ASAG-Dataset/master/TXT-%20Version/Questions-%20Model%20Answers%20-%20Student%20Answers%20-%20Grade1-%20Grade2-%20%20Average%20Gold.txt'], check=True)
    R = re.compile(r'^\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+\[\d+\]\s*(.+?)\s*$'); sa = []
    for line in open('/tmp/arasag.txt', encoding='utf-8', errors='replace').read().splitlines():
        m = R.match(line)
        if m: sa.append((m.group(4), float(m.group(3))))
    lo, hi = min(s for _, s in sa), max(s for _, s in sa)
    for t, s in sa: row(t, {'holistic': (s - lo) / (hi - lo) * 2}, 'arasag')
    # stage 2 (twice: the ENARA scale is what is served)
    pool = {p['id']: p for p in json.load(open('/root/data/pool-ar.json'))}
    for _ in range(2):
        for l in json.load(open('/root/data/labels-ar.json')):
            p = pool[l['id']]; L = l['label']
            if p['answer'] in hold: continue
            if p['type'] == 'essay': row(p['answer'], {f'e_{k}': L[c] for k, c in (('task', 'task_completion'), ('grammar', 'grammar_accuracy'), ('vocab', 'vocabulary_range'), ('org', 'organisation'), ('mech', 'mechanics')) if c in L}, 'pool')
            else: row(p['answer'], {'s_grammar': L['grammar_accuracy'], 's_mech': L['mechanics']}, 'pool')
        for c in json.load(open('/root/data/constructed/constructed-ar.json')):
            if c['answer'] in hold: continue
            if c['type'] == 'essay': row(c['answer'], {'e_grammar': c['label']['grammar_accuracy'], 'e_mech': c['label']['mechanics']}, 'constructed')
            else: t_ = c.get('target') or c['label']; row(c['answer'], {'s_grammar': t_['grammar_accuracy'], 's_mech': t_['mechanics']}, 'constructed')
    log('data: ' + json.dumps({s: src.count(s) for s in sorted(set(src))}) + f'; held-out texts excluded: {len(hold)}; LAILA re-check essays excluded: {len(recheck)}')
    return T, np.array(Y, dtype=np.float32), src

@app.function(gpu=GPU, timeout=TIMEOUT_MIN * 60, volumes={'/vol': vol}, retries=0, cpu=4.0, memory=16384)
def finetune(run_id: str) -> dict:
    import shutil
    import numpy as np, torch
    from transformers import AutoTokenizer, AutoModel, get_linear_schedule_with_warmup
    t0 = time.time()
    def log(*a): print(f'[+{(time.time() - t0) / 60:.1f} min]', *a, flush=True)
    assert RUN_ID_RE.match(run_id)
    torch.manual_seed(SEED); rng = np.random.default_rng(SEED)
    T, Y, src = build(log)
    idx = rng.permutation(len(T)); nv = int(len(T) * VAL_FRAC); vai, tri = idx[:nv], idx[nv:]
    tok = AutoTokenizer.from_pretrained(BASE); enc = tok(T, truncation=True, max_length=MAXLEN)['input_ids']
    dev = 'cuda'; torch.backends.cuda.matmul.allow_tf32 = True
    backbone = AutoModel.from_pretrained(BASE).float().to(dev); head = torch.nn.Linear(backbone.config.hidden_size, len(TARGETS)).to(dev)
    opt = torch.optim.AdamW([{'params': backbone.parameters(), 'weight_decay': 0.01}, {'params': head.parameters(), 'weight_decay': 0.0}], lr=LR)
    steps = EPOCHS * ((len(tri) + BATCH - 1) // BATCH); sched = get_linear_schedule_with_warmup(opt, int(0.06 * steps), steps)
    Yt = torch.tensor(Y); W = torch.ones(len(TARGETS)); W[OVER_COLS] = OVER_W
    def batch(ii):
        L = max(len(enc[i]) for i in ii); ids = torch.full((len(ii), L), tok.pad_token_id, dtype=torch.long); am = torch.zeros((len(ii), L), dtype=torch.long)
        for r, i in enumerate(ii): ids[r, :len(enc[i])] = torch.tensor(enc[i]); am[r, :len(enc[i])] = 1
        return ids.to(dev), am.to(dev), Yt[ii].to(dev)
    def fwd(ids, am):
        h = backbone(input_ids=ids, attention_mask=am).last_hidden_state.float(); m = am.unsqueeze(-1).float()
        return head((h * m).sum(1) / m.sum(1).clamp(min=1))
    def loss_of(p, y):
        m = ~torch.isnan(y); y0 = torch.nan_to_num(y); w = torch.where(p > y0, W.to(p.device), torch.ones_like(p))
        return (((p - y0) ** 2) * m * w).sum() / m.sum().clamp(min=1)
    def validate():
        backbone.eval(); se = torch.zeros(len(TARGETS)); n = torch.zeros(len(TARGETS)); order = sorted(vai, key=lambda i: len(enc[i]))
        with torch.no_grad():
            for k in range(0, len(order), 64):
                ids, am, y = batch(order[k:k + 64]); p = fwd(ids, am).cpu(); y = y.cpu(); m = ~torch.isnan(y)
                se += (((p - torch.nan_to_num(y)) ** 2) * m).sum(0); n += m.sum(0)
        backbone.train()
        return float(se.sum() / n.sum().clamp(min=1)), {c: (round(float(se[j] / n[j]), 4) if n[j] else None) for j, c in enumerate(TARGETS)}
    best, hist, stopped, step = (float('inf'), None, 0), [], False, 0
    backbone.train()
    for ep in range(EPOCHS):
        perm = rng.permutation(tri); tl = tn = 0
        for k in range(0, len(perm), BATCH):
            ids, am, y = batch(perm[k:k + BATCH]); loss = loss_of(fwd(ids, am), y); opt.zero_grad(set_to_none=True)
            if not torch.isfinite(loss): step += 1; sched.step(); continue
            loss.backward(); torch.nn.utils.clip_grad_norm_(list(backbone.parameters()) + list(head.parameters()), 1.0); opt.step(); sched.step()
            step += 1; tl += float(loss.detach()); tn += 1
            if step % 300 == 0: log(f'epoch {ep + 1} step {step}/{steps} loss {tl / tn:.4f}')
            if time.time() - t0 > TRAIN_BUDGET_MIN * 60: stopped = True; break
        vl, per = validate(); hist.append({'epoch': ep + 1, 'val': round(vl, 5), 'perTarget': per, 'partial': stopped}); log(f'epoch {ep + 1}: val {vl:.4f} {json.dumps(per)}')
        if vl < best[0]: best = (vl, {k_: v.detach().to('cpu', copy=True) for k_, v in backbone.state_dict().items()}, ep + 1)
        if stopped: break
    backbone.load_state_dict(best[1])
    out = f'/vol/ar/{run_id}'; shutil.rmtree(out, ignore_errors=True); os.makedirs(out)
    backbone.to('cpu').float().save_pretrained(out); tok.save_pretrained(out)
    secs = time.time() - t0
    info = {'runId': run_id, 'base': BASE, 'gpu': GPU, 'gpuSeconds': round(secs, 1), 'estimatedUsd': round(secs / 3600 * USD_PER_GPU_HOUR, 3), 'bestEpoch': best[2],
            'stoppedByBudget': stopped, 'epochs': EPOCHS, 'lr': LR, 'overW': OVER_W, 'val': hist, 'sources': {s: src.count(s) for s in sorted(set(src))}}
    json.dump(info, open(f'{out}/ft-cost.json', 'w'), indent=1); vol.commit()
    log(f'saved encoder to mishkat-ft:/ar/{run_id}; {secs:.0f} s, ~${info["estimatedUsd"]}')
    return info

@app.local_entrypoint()
def main(run_id: str, out: str = 'ft-cost.json'):
    info = finetune.remote(run_id)
    json.dump(info, open(out, 'w'), indent=1)
    print(json.dumps({k: info[k] for k in ('runId', 'gpuSeconds', 'estimatedUsd', 'bestEpoch', 'stoppedByBudget')}))
