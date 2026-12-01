# Mishkat training on a Modal GPU (owner, 24 Nov 2026: "Keep training on the Modal GPU"). Runs the SAME train_mishkat.py as GitHub.
# With --export, the service bundle (numbers + head weights; for a fine-tuned encoder also the encoder) goes straight to the Modal
# Volume "mishkat-bundles" at /<lang>, where the scoring service reads it. Nothing but numbers leaves Modal (report.json, log).
# Cost guard: A10G, hard cap 50 min (about $0.92 at an assumed $1.10/h).
import json, os, pathlib, re, shutil, subprocess, threading, time
import modal

HERE = pathlib.Path(__file__).resolve().parent             # deploy/lms-test/mishkat/gpu
CODE = HERE.parent                                          # deploy/lms-test/mishkat
DATA = os.environ.get('MK_EVAL_DATA', ''); V3B = os.environ.get('MK_EVAL_V3B', '')
TIMEOUT_MIN, USD_PER_GPU_HOUR = 50, 1.10
ENC_RE = re.compile(r'^(\d{8}-[0-9a-f]{7}|base)$')

image = (
    modal.Image.debian_slim(python_version='3.11')
    .apt_install('git', 'curl', 'hunspell', 'hunspell-en-us', 'hunspell-ar')
    .pip_install('torch', 'transformers', 'sentencepiece', 'protobuf', 'tiktoken', 'pandas', 'numpy', 'scipy', 'gdown')
    .env({'HF_HUB_DISABLE_PROGRESS_BARS': '1', 'TRANSFORMERS_VERBOSITY': 'error'})
    .add_local_file(CODE / 'train_mishkat.py', '/root/mk/train_mishkat.py')
    .add_local_file(CODE / 'mishkat_features.py', '/root/mk/mishkat_features.py')
    .add_local_file(CODE.parent.parent / 'modal' / 'mishkat' / 'scorer.py', '/root/mk/scorer.py')
)
if DATA: image = image.add_local_dir(DATA, '/root/data')
if V3B: image = image.add_local_file(V3B, '/root/v3b-human.json')
ft = modal.Volume.from_name('mishkat-ft', create_if_missing=True)
bundles = modal.Volume.from_name('mishkat-bundles', create_if_missing=True)
app = modal.App('mishkat-gpu-train', image=image)

@app.function(gpu='A10G', timeout=TIMEOUT_MIN * 60, volumes={'/vol': ft, '/bundles': bundles}, retries=0, cpu=4.0, memory=24576)
def train(cfg: dict) -> dict:
    t0 = time.time(); lang, enc = cfg['lang'], cfg['encoder']
    assert lang in ('en', 'ar') and ENC_RE.match(enc)  # retrain round 3: Arabic may use a fine-tuned encoder (mishkat-ft:/ar/<run>)
    sha = cfg.get('sha', 'nogit')
    env = {**os.environ, 'MK_LANG': lang, 'MK_STAGE1': cfg['stage1'], 'MK_PRE_MAX': str(cfg['preMax']), 'MK_RECIPE': cfg['recipe'],
           'MK_AUG': '1' if cfg.get('aug') else '0', 'MK_EGYPT': '1' if cfg.get('egypt') else '0', 'MK_DATA': '/root/data',
           'MK_BASELINE': '/root/v3b-human.json', 'MK_V3B': '/root/v3b-human.json', 'MK_COMPARE': f'/root/data/claude-compare/compare-{lang}.json',
           'MK_EXPORT': '1' if cfg.get('export') else '0', 'MK_EXPORT_LANGS': lang, 'GITHUB_SHA': sha,
           'MK_CONSTRUCTED': '/root/data/constructed/constructed-ar.json' if cfg.get('constructed') else '',
           'MK_HOLDOUT': '/root/data/constructed/holdout-all.json' if cfg.get('constructed') else '', 'MK_HUMAN_DUMP': '/tmp/mk-human.json',
           'MK_OVER_W': str(cfg.get('overW', 1)), 'MK_CONS_FRAC': str(cfg.get('consFrac', 1)), 'MK_TAG': str(cfg.get('tag', '')), 'MK_CALIB': '1' if cfg.get('calib') else '0', 'MK_CALIB_POOL': '1' if cfg.get('calibPool') else '0',
           'MK_CACHE': f'/vol/cache/{lang}-{enc}', **({} if enc == 'base' else {'MK_ENCODER_DIR': f'/vol/{lang}/{enc}', 'MK_FT_RUN': enc})}
    os.makedirs(env['MK_CACHE'], exist_ok=True)
    stop = threading.Event()
    def committer():
        while not stop.wait(120):
            try: ft.commit()
            except Exception: pass
    threading.Thread(target=committer, daemon=True).start()
    p = subprocess.Popen(['python', '-u', 'train_mishkat.py'], cwd='/root/mk', env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    lines = []
    for line in p.stdout: print(line, end='', flush=True); lines.append(line)
    p.wait(); stop.set()
    try: ft.commit()
    except Exception: pass
    rep = pathlib.Path('/root/mk/results/report.json'); bdir = pathlib.Path(f'/root/mk/results/bundle-{lang}')
    out = {'ok': p.returncode == 0 and rep.exists(), 'report': rep.read_text() if rep.exists() else None, 'log': ''.join(lines)[-200_000:]}
    # Retrain (1 Dec 2026): the bundle now serving scores the same held-out answers and human re-check essays, for before/after.
    old = pathlib.Path(f'/bundles/{lang}')
    if out['ok'] and cfg.get('constructed') and (old / 'manifest.json').is_file():
        try:
            import sys; sys.path.insert(0, '/root/mk'); import numpy as np, torch, scorer
            ob = scorer.LangBundle(old); oldres = {'version': ob.version, 'holdoutRaw': {}, 'humanRecheck': {}}
            hold = json.load(open(env['MK_HOLDOUT']))
            for typ in ('essay', 'short_answer'):
                its = [h for h in hold if h['type'] == typ]
                if its and typ in ob.heads:
                    z = ob.features([h['answer'] for h in its]); crit = ob.types[typ]['criteria']
                    with torch.no_grad(): P = ob.heads[typ](torch.tensor(z)).numpy()
                    for h, row in zip(its, P): oldres['holdoutRaw'][h['id']] = {c: round(float(row[crit.index(c)]), 4) for c in crit}
            if os.path.exists('/tmp/mk-human.json') and 'essay' in ob.heads:
                hd = json.load(open('/tmp/mk-human.json')); z = ob.features(hd['texts']); crit = ob.types['essay']['criteria']
                with torch.no_grad(): P = ob.heads['essay'](torch.tensor(z)).numpy()
                def qwk(a, b, k=3):
                    O = np.zeros((k, k))
                    for x, y in zip(a, b): O[x, y] += 1
                    n = len(a); W = np.array([[(i - j) ** 2 for j in range(k)] for i in range(k)]); d = (W * np.outer(O.sum(1), O.sum(0)) / n).sum()
                    return round(float(1 - (W * O).sum() / d), 3) if d else None
                for c, lab in hd['labels'].items():
                    if c in crit:
                        pr = np.clip(np.rint(P[:, crit.index(c)]), 0, 2).astype(int); g = np.asarray(lab, int)
                        oldres['humanRecheck'][c] = {'n': int(len(g)), 'exact': round(float((pr == g).mean()), 3), 'qwk': qwk(pr, g)}
            out['oldBundle'] = oldres
        except Exception as e: out['oldBundleError'] = f'{type(e).__name__}: {str(e)[:300]}'
    if out['ok'] and cfg.get('export'):
        if not (bdir / 'manifest.json').is_file(): out['ok'] = False; out['log'] += '\nbundle missing'
        else:
            # Retrain: a CANDIDATE only. It replaces /<lang> only after the bar passes (promote step, rt_promote.py), with the old bundle archived.
            man0 = json.loads((bdir / 'manifest.json').read_text())
            dst = pathlib.Path(f'/bundles/candidates/{man0["version"]}') if cfg.get('candidate') else pathlib.Path(f'/bundles/{lang}')
            if dst.exists(): shutil.rmtree(dst)
            dst.parent.mkdir(parents=True, exist_ok=True); shutil.copytree(bdir, dst); bundles.commit()
            man = json.loads((dst / 'manifest.json').read_text())
            out['bundle'] = {'version': man['version'], 'encoder': man.get('encoderLabel', man['encoder']), 'recipe': man['recipe'],
                             'served': {t: v['served'] for t, v in man['types'].items()}}
    secs = time.time() - t0; out.update({'gpuSeconds': round(secs, 1), 'estimatedUsd': round(secs / 3600 * USD_PER_GPU_HOUR, 3)})
    return out

@app.local_entrypoint()
def main(cfg: str, out_dir: str):
    r = train.remote(json.loads(cfg))
    out = pathlib.Path(out_dir); (out / 'results').mkdir(parents=True, exist_ok=True)
    (out / 'train.log').write_text(r['log'])
    if r['report']: (out / 'results' / 'report.json').write_text(r['report'])
    json.dump({k: r.get(k) for k in ('gpuSeconds', 'estimatedUsd', 'bundle', 'oldBundle', 'oldBundleError')}, open(out / 'gpu-run.json', 'w'), indent=1)
    print(json.dumps({k: r.get(k) for k in ('ok', 'gpuSeconds', 'estimatedUsd', 'bundle')}))
    if not r['ok']: raise SystemExit('training failed; see train.log')
