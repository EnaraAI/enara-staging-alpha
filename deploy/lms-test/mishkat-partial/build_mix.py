# Mishkat partial credit, step 2: r3's own HUMAN-MARKED essay rows (the share mixed into training so essays do not regress) and LAILA's 200
# held-out re-check essays (the essay regression check). r3's data volume (mishkat-7b-data) stayed on the old, disabled Modal workspace,
# so both are rebuilt here on the Actions runner with r3's OWN builder, deploy/lms-test/mishkat/llm7b/build_sft.py, read from the tutor branch
# read-only (never modified): laila_train (LAILA minus the 200), araes and the ELLIPSE train split for the mix; laila() for the 200.
# Never model-marked, synthetic or DeepSeek-labelled rows; never the Egyptian history set or QAES. Written to the runner only.
# Usage: python build_mix.py --sft DIR_WITH_build_sft.py --baseline summary.json --n 1058 --out DIR
import argparse, collections, importlib.util, json, random, sys

ap = argparse.ArgumentParser(); ap.add_argument('--sft', required=True); ap.add_argument('--baseline', required=True); ap.add_argument('--n', type=int, required=True); ap.add_argument('--out', required=True)
a = ap.parse_args()
sys.path.insert(0, a.sft)
spec = importlib.util.spec_from_file_location('build_sft', f'{a.sft}/build_sft.py'); bs = importlib.util.module_from_spec(spec); spec.loader.exec_module(bs)
ev = bs.laila(a.baseline)   # first, so the rubric draws for the 200 do not depend on the mix
ar = [e for e in bs.laila_train(a.baseline) + bs.araes() if len(e['messages'][1]['content']) <= 9000]   # build_sft's MAXC
en = [e for e in bs.ellipse(a.baseline)[0] if len(e['messages'][1]['content']) <= 9000]
rs = random.Random(20261215); n_ar = int(a.n * 0.8)
mix = rs.sample(ar, min(len(ar), n_ar)) + rs.sample(en, min(len(en), a.n - n_ar))
held = {e['meta']['id'] for e in ev}
assert not any(e['meta']['src'] == 'laila' and e['meta']['id'] in held for e in mix), 'a held-out LAILA essay is in the mix'
with open(f'{a.out}/mix.jsonl', 'w') as f:
    for e in mix: f.write(json.dumps(e, ensure_ascii=False) + '\n')
with open(f'{a.out}/eval-laila.jsonl', 'w') as f:
    for e in ev: f.write(json.dumps(e, ensure_ascii=False) + '\n')
s = {'mix': len(mix), 'mixBySource': dict(collections.Counter(e['meta']['src'] for e in mix)), 'poolAr': len(ar), 'poolEn': len(en), 'lailaEval': len(ev),
     'lailaEvalEnglishRubric': sum('"Task completion"' in e['messages'][1]['content'] for e in ev)}
json.dump(s, open(f'{a.out}/mix-stats.json', 'w'), indent=1); print(json.dumps(s))
