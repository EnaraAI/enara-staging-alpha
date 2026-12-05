# Mishkat scoring service on Modal (CPU). POST /score {lang, type, text} -> {version, scores, criteria}. See README.md.
# Bundles come from the Modal Volume "mishkat-bundles" (<lang>/manifest.json, written by the training job, uploaded by
# .github/workflows/mishkat-deploy.yml). Auth: Authorization: Bearer <MISHKAT_TOKEN> from the Modal secret "mishkat-auth".
from pathlib import Path
import modal

HERE = Path(__file__).resolve().parent
# The training script's own feature code. Only resolvable on the machine that builds the image; inside the container this module sits
# at /root (no parents[1]), where the path is never used (the file is already in the image).
FEATURES = (HERE.parents[1] / 'lms-test' / 'mishkat' / 'mishkat_features.py') if len(HERE.parents) > 1 else HERE / 'mishkat_features.py'
ENCODERS = ['microsoft/deberta-v3-base', 'CAMeL-Lab/bert-base-arabic-camelbert-msa']  # = mishkat_features.ENCODERS

# ---- the one-line hardware switch (owner, 24 Nov 2026): False = CPU (default), True = one A10G GPU per container. Cost: README.md.
MISHKAT_GPU = False

_torch = (modal.Image.debian_slim(python_version='3.11').apt_install('hunspell', 'hunspell-en-us', 'hunspell-ar')
          .pip_install('torch') if MISHKAT_GPU else
          modal.Image.debian_slim(python_version='3.11').apt_install('hunspell', 'hunspell-en-us', 'hunspell-ar')
          .pip_install('torch', index_url='https://download.pytorch.org/whl/cpu'))
image = (
    _torch
    .pip_install('numpy', 'transformers', 'sentencepiece', 'protobuf', 'tiktoken', 'fastapi[standard]')
    .env({'HF_HOME': '/models', 'TOKENIZERS_PARALLELISM': 'false', 'HF_HUB_DISABLE_PROGRESS_BARS': '1', 'TRANSFORMERS_VERBOSITY': 'error'})
    # bake the hub encoders into the image, so a cold start does not download ~1 GB (the fine-tuned English encoder is in its bundle)
    .run_commands('python -c "import sys; from transformers import AutoTokenizer, AutoModel; '
                  '[(AutoTokenizer.from_pretrained(m), AutoModel.from_pretrained(m)) for m in sys.argv[1:]]" ' + ' '.join(ENCODERS))
    .add_local_file(FEATURES, '/root/mishkat_features.py')
    .add_local_file(HERE / 'scorer.py', '/root/scorer.py')
)
bundles = modal.Volume.from_name('mishkat-bundles', create_if_missing=True)
app = modal.App('mishkat', image=image)

# Autoscaling (owner, 24 Nov 2026): 0 to 10 containers, scaled on the request queue: each container takes up to 8 answers at once and
# the autoscaler adds containers when more than 4 per container are waiting or running. One container is kept warm during school hours
# (Cairo, Sunday-Thursday, 8 am - 4 pm) by the two scheduled functions at the bottom; outside them nothing runs while idle.
@app.function(
    volumes={'/bundles': bundles},
    # key MISHKAT_TOKEN (lms-test) + key MISHKAT_TOKEN_SERVER (owner's own server, 5 Dec 2026; revocable on its own)
    secrets=[modal.Secret.from_name('mishkat-auth'), modal.Secret.from_name('mishkat-auth-server')],
    gpu='A10G' if MISHKAT_GPU else None,
    cpu=2.0, memory=6144, timeout=300,   # per request; the first answer in a new container loads both encoders
    min_containers=0, max_containers=10,
    scaledown_window=300,   # stay warm 5 min after the last request
)
@modal.concurrent(max_inputs=8, target_inputs=4)
@modal.asgi_app()
def web():
    import os, time, torch
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse
    from starlette.concurrency import run_in_threadpool
    import scorer

    torch.set_num_threads(2)
    reg = scorer.Registry('/bundles')
    # Load both bundles (encoders included) and run one tiny answer per language and type when the container starts, so the first real
    # answer does not pay the load (24 Nov 2026: the first English answer after idle timed out at lms-test's 10 s).
    for _lang in ('en', 'ar'):
        try:
            _b = reg.get(_lang)
            if _b:
                for _t in _b.heads: _b.score(_t, 'Warm up.' if _lang == 'en' else 'تهيئة.')
                print(f'warm: {_lang} {_b.version}', flush=True)
        except Exception as e: print(f'warm: {_lang} failed: {type(e).__name__}', flush=True)
    api = FastAPI(title='mishkat', docs_url=None, redoc_url=None, openapi_url=None)

    @api.post('/score')
    async def score(request: Request):
        _h = request.headers.get('authorization')
        if not any(scorer.authorized(_h, os.environ.get(k)) for k in ('MISHKAT_TOKEN', 'MISHKAT_TOKEN_SERVER')):
            return JSONResponse({'error': 'unauthorized'}, status_code=401)
        try: payload = await request.json()
        except Exception: payload = None
        t0 = time.time()
        try: status, body = await run_in_threadpool(reg.handle, payload)
        except scorer.BundleError as e:
            print('bundle error:', e, flush=True); return JSONResponse({'error': 'model bundle unusable'}, status_code=503)
        print(f"score {status} {payload.get('lang') if isinstance(payload, dict) else '-'}/{payload.get('type') if isinstance(payload, dict) else '-'} {time.time() - t0:.2f}s", flush=True)  # no answer text in logs
        return JSONResponse(body, status_code=status)

    @api.get('/health')
    async def health():  # no auth; says only whether the service is up and which languages are loaded in this container
        return {'ok': True, 'loaded': sorted(reg.cache)}

    return api


# ---- school-hours warm container (Cairo time). Every hour from 8:00 to 15:00, Sunday-Thursday, keep 1 container warm (hourly, so a
# redeploy during the day, which resets the autoscaler, is corrected within the hour); at 16:00 back to 0.
def _set_min(n: int):
    f = modal.Function.from_name('mishkat', 'web')
    try: f.autoscaler.update(min_containers=n)       # Modal >= 1.6
    except AttributeError: f.update_autoscaler(min_containers=n)
    print(f'mishkat web: min_containers={n}', flush=True)

@app.function(schedule=modal.Cron('0 8-15 * * 0-4', timezone='Africa/Cairo'), cpu=0.125, memory=256, timeout=60)
def school_hours_warm():
    _set_min(1)

@app.function(schedule=modal.Cron('0 16 * * 0-4', timezone='Africa/Cairo'), cpu=0.125, memory=256, timeout=60)
def school_hours_cool():
    _set_min(0)
