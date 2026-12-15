# Computes the CPU features for every essay the stage-1 work needs, on CPU, resumable (one JSON line per essay id):
#   calibration = LAILA outside the 200 test essays, >= 200 words; LAILA's 200 test essays; corrupted essays; QAES (all 195, features
#   only; QAES is never used to fit or tune anything).
# Usage: python build_features.py MODELS_DIR CORRUPTED.json OUT.jsonl [threads]
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import features as F

models, corr_path, out_path = sys.argv[1:4]
threads = int(sys.argv[4]) if len(sys.argv) > 4 else 4
laila = C.load_laila(); qaes = C.load_qaes(); corr = json.load(open(corr_path))
bank = sorted(set(C.laila_prompts().values()))
items = ([dict(r, group='calib') for r in laila if not r['heldout'] and len(r['text'].split()) >= 200] +
         [dict(r, group='laila_test') for r in laila if r['heldout']] + [dict(r, group='corrupt') for r in corr] + [dict(r, group='qaes') for r in qaes])
done = set()
if os.path.exists(out_path):
    for l in open(out_path): done.add(json.loads(l)['id'])
ged = F.GED(os.path.join(models, 'ged'), threads); emb = F.Embedder(os.path.join(models, 'e5s'), threads); cache = {}
t0 = time.time(); n = 0
with open(out_path, 'a') as f:
    for r in items:
        key = f"{r['group']}:{r['id']}"
        if key in done: continue
        d = [p for p in bank if p != r['prompt']]
        feat = {**F.basic(r['text'], r['prompt']), **ged.features(r['text']), **F.emb_features(emb, r['text'], r['prompt'], d, cache)}
        feat = {k: (None if v != v else v) for k, v in feat.items()}
        f.write(json.dumps({'id': key, 'feat': feat}) + '\n'); n += 1
        if n % 100 == 0: f.flush(); print(f'{n} done, {time.time() - t0:.0f}s', flush=True)
print('total', n, f'{time.time() - t0:.0f}s')
