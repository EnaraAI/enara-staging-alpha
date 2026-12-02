# Mishkat 7B baseline (owner-approved, 2 Dec 2026; step 1 of "big Mishkat"; offline only, no fine-tuning, Modal cap $3).
# ALLaM-7B-Instruct-preview (Apache-2.0) zero-shot with ENARA's v3b language-essay rubric, on 100 ELLIPSE test essays (English) and 100
# LAILA re-check essays (Arabic), against the human scores. Served with vLLM on one L40S in a SEPARATE Modal app (the mishkat app and its
# volumes are not touched). Essays are downloaded at run time on the runner and never stored; only ids, levels and timings are written.
# Usage: modal run allam_baseline.py --baseline summary.json --out results.json [--n 100]
import glob, io, json, os, re, subprocess, time, zipfile
import modal

MODEL, REV = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366'   # main = internal_version 7b-alpha-v2.33.0.30 (the card's "v2"; the repo has no v2 branch)
GPU, USD_PER_H = 'L40S', 1.95            # Modal list price for an L40S (assumed; the report states it)
hf = modal.Volume.from_name('mishkat-7b-hf', create_if_missing=True)
image = (modal.Image.debian_slim(python_version='3.11')
         .pip_install('vllm==0.8.5', 'hf_transfer==0.1.9')
         .env({'HF_HOME': '/hf', 'HF_HUB_ENABLE_HF_TRANSFER': '1'}))
app = modal.App('mishkat-7b-baseline', image=image)

@app.function(volumes={'/hf': hf}, timeout=1800, cpu=2)
def download():
    from huggingface_hub import snapshot_download
    t = time.time(); p = snapshot_download(MODEL, revision=REV, allow_patterns=['*.json', '*.safetensors', 'tokenizer.model'])
    hf.commit(); return {'path': p, 'seconds': round(time.time() - t, 1)}

@app.cls(gpu=GPU, volumes={'/hf': hf}, timeout=3000, scaledown_window=60, max_containers=1)
class Grader:
    @modal.enter()
    def load(self):
        self.boot = time.time()
        from vllm import LLM, SamplingParams
        from huggingface_hub import snapshot_download
        p = snapshot_download(MODEL, revision=REV, local_files_only=True)
        self.llm = LLM(model=p, dtype='bfloat16', max_model_len=4096, gpu_memory_utilization=0.90, enforce_eager=False)
        self.sp = SamplingParams(temperature=0.0, max_tokens=500)
        self.load_s = time.time() - self.boot

    @modal.method()
    def run(self, sets: dict) -> dict:
        """sets: {lang: [conversation, ...]}. One call for both languages, so the cold start (model load) is counted once."""
        res = {}
        for lang, convs in sets.items():
            t0 = time.time(); out = []
            for c in convs:   # one at a time (latency as a single request would see it)
                s = time.time(); r = self.llm.chat([c], self.sp, use_tqdm=False)[0]
                out.append({'text': r.outputs[0].text, 'sec': time.time() - s, 'inTok': len(r.prompt_token_ids), 'outTok': len(r.outputs[0].token_ids)})
            seq_s = time.time() - t0
            t1 = time.time(); rb = self.llm.chat(convs, self.sp, use_tqdm=False); batch_s = time.time() - t1   # batched pass (throughput)
            res[lang] = {'items': out, 'seqSec': seq_s, 'batchSec': batch_s, 'batchSameText': sum(1 for a, b in zip(out, rb) if a['text'] == b.outputs[0].text)}
        return {'langs': res, 'loadSec': self.load_s, 'containerSec': time.time() - self.boot}

# ---------------- runner side: data, prompts, scoring (no text is written anywhere) ----------------
CRIT = {  # templates.ts, domain language, type essay (v3b rubric), levels 0..2
    'task_completion': (('إنجاز المطلوب', 'Task completion'), [('لا يتناول الموضوع', 'Off the task'), ('يتناول جزءًا من المطلوب', 'Covers part of the task'), ('يجيب عن الفكرة الرئيسة للمطلوب ولو كانت تفصيلة ضعيفة', 'Answers the main point of the task, even if one detail is thin')]),
    'grammar_accuracy': (('صحة القواعد', 'Grammar accuracy'), [('معظم الجمل فيها أخطاء تجعلها صعبة الفهم', 'Most sentences have errors that make them hard to understand'), ('أخطاء في جمل كثيرة لكن كل جملة مفهومة', 'Errors in many sentences, but each one can be understood'), ('معظم الجمل صحيحة', 'Most sentences are correct')]),
    'vocabulary_range': (('ثراء المفردات', 'Vocabulary range'), [('مفردات بسيطة جدًا أو مكررة، أو كلمات خاطئة تشوش المعنى', 'Very basic or repeated words, or wrong words blur the meaning'), ('مفردات مناسبة', 'Adequate vocabulary'), ('مفردات متنوعة تناسب الموضوع والمستوى ولو كانت بسيطة', 'Varied words that fit the topic and level, even if simple')]),
    'organisation': (('التنظيم والترابط', 'Organisation'), [('لا ترتيب واضح للأفكار', 'No clear order'), ('قائمة أفكار تربطها و/ثم فقط', 'A list of ideas joined only by and/then'), ('ترتيب واضح وأدوات ربط متنوعة وكل فكرة مطورة', 'Clear order, varied linking, each idea developed')]),
    'mechanics': (('الإملاء وعلامات الترقيم', 'Spelling and punctuation'), [('أخطاء في معظم الجمل وبعض الكلمات صعبة التعرف', 'Errors in most sentences; some words hard to recognise'), ('أخطاء في عدة جمل', 'Errors in several sentences'), ('أخطاء في جمل قليلة فقط', 'Errors in only a few sentences')]),
}

def conv(lang, prompt, essay):
    k = 0 if lang == 'ar' else 1
    rub = '\n'.join(f"- {code} ({t[k]}): " + '; '.join(f'{i} = {lv[k]}' for i, lv in enumerate(lvls)) for code, (t, lvls) in CRIT.items())
    sys_ = ('You are a careful school teacher who marks student essays with a rubric. Mark each criterion with a level 0, 1 or 2, using only '
            'the level descriptions. Reply with JSON only, no other text, in this shape: {"criteria": {"<code>": {"level": 0|1|2, "reason": '
            '"one short line"}}} with all five codes. Write the reasons in the language of the essay.')
    user = (f"Rubric:\n{rub}\n\n" + (f"Task given to the student:\n{prompt}\n\n" if prompt else '') + f"Student essay:\n{essay}")
    return [{'role': 'system', 'content': sys_}, {'role': 'user', 'content': user}]

def sh(c): subprocess.run(c, shell=True, check=True)

def load_data(baseline, n):
    import numpy as np, pandas as pd
    S = json.load(open(baseline))['results']
    out = {}
    if not os.path.exists('/tmp/ellipse'): sh('git clone -q --depth 1 https://github.com/scrosseye/ELLIPSE-Corpus.git /tmp/ellipse')
    pw = re.search(r'password for the zip file is \*\*(\S+?)\*\*', open('/tmp/ellipse/README.md').read()).group(1)  # public; never printed
    z = zipfile.ZipFile('/tmp/ellipse/ELLIPSE_Final_github_test.zip'); df = pd.read_csv(io.BytesIO(z.read(z.namelist()[0], pwd=pw.encode())), encoding_errors='replace')
    ids = [str(x) for x in S['ellipse']['sampledIds']][:n]; df = df.set_index(df.text_id_kaggle.astype(str)).loc[ids]
    b = lambda v: np.where(v <= 2.5, 0, np.where(v <= 3.5, 1, 2))
    Y = {'grammar_accuracy': b((df.Grammar + df.Syntax) / 2), 'vocabulary_range': b((df.Vocabulary + df.Phraseology) / 2), 'organisation': b(df.Cohesion), 'mechanics': b(df.Conventions)}
    out['en'] = {'ids': ids, 'Y': {k: v.tolist() for k, v in Y.items()}, 'convs': [conv('en', f'Write an essay on the topic: {df.prompt.iloc[i]}', str(df.full_text.iloc[i])) for i in range(len(ids))], 'promptSource': 'ELLIPSE prompt (topic name only)'}
    if not os.path.exists('/tmp/laila'): sh('git clone -q --depth 1 https://gitlab.com/bigirqu/laila.git /tmp/laila')
    df = pd.read_csv('/tmp/laila/essays_and_scores/all_essays_with_indivdual_rater_scores.csv', dtype={'essay_id': str}).set_index('essay_id')
    ids = [str(x) for x in S['laila']['sampledIds']][:n]; df = df.loc[ids]
    b = lambda v: np.where(v <= 1, 0, np.where(v <= 3, 1, 2))
    Y = {'task_completion': np.clip(np.rint(df.relevance), 0, 2).astype(int), 'grammar_accuracy': b(df.grammar), 'vocabulary_range': b(df.vocabulary), 'organisation': b(df.organization), 'mechanics': b(df.mechanics)}
    P = {int(json.load(open(f))['prompt_id']): json.load(open(f))['prompt_text'] for f in glob.glob('/tmp/laila/prompts/prompt*.json')}
    out['ar'] = {'ids': ids, 'Y': {k: v.tolist() for k, v in Y.items()}, 'convs': [conv('ar', P.get(int(df.prompt_id.iloc[i]), ''), str(df.essay.iloc[i])) for i in range(len(ids))], 'promptSource': 'LAILA prompts/prompt<N>.json'}
    return out, {k: S[d]['perCriterion'] for k, d in (('en', 'ellipse'), ('ar', 'laila'))}

def parse(t):
    try:
        j = json.loads(t[t.index('{'): t.rindex('}') + 1]); c = j.get('criteria', j)
        lv = {k: int(v['level'] if isinstance(v, dict) else v) for k, v in c.items() if k in CRIT}
        return lv if lv and all(v in (0, 1, 2) for v in lv.values()) else None, (len(lv) == 5 and all(v in (0, 1, 2) for v in lv.values()))
    except Exception:
        return None, False

@app.local_entrypoint()
def main(baseline: str, out: str, n: int = 100):
    import numpy as np
    from sklearn.metrics import cohen_kappa_score
    print('weights:', download.remote())
    data, v3b = load_data(baseline, n)
    res = {'model': f'{MODEL}@{REV}', 'licence': 'apache-2.0 (model card)', 'gpu': GPU, 'usdPerHour': USD_PER_H, 'n': n, 'langs': {}}
    t = time.time(); R = Grader().run.remote({lang: data[lang]['convs'] for lang in ('en', 'ar')}); wall = time.time() - t
    load, cont = R['loadSec'], R['containerSec']   # billed GPU time of the container: model load + both languages' passes
    res.update({'loadSec': round(load, 1), 'containerSec': round(cont, 1), 'clientWallSec': round(wall, 1), 'usdRun': round(cont * USD_PER_H / 3600, 3)})
    N = sum(len(data[l]['convs']) for l in ('en', 'ar')); share = load / N   # the cold start, spread over every essay of the run
    for lang in ('en', 'ar'):
        d = data[lang]; r = R['langs'][lang]
        parsed = [parse(x['text']) for x in r['items']]
        lat = np.array([x['sec'] for x in r['items']])
        per = {}
        for c, y in d['Y'].items():
            pairs = [(p[0][c], yy) for p, yy in zip(parsed, y) if p[0] and c in p[0]]
            if not pairs: per[c] = {'n': 0}; continue
            a, h = np.array([p for p, _ in pairs]), np.array([q for _, q in pairs])
            per[c] = {'n': len(pairs), 'exact': round(float((a == h).mean()), 3), 'qwk': round(float(cohen_kappa_score(h, a, weights='quadratic', labels=[0, 1, 2])), 3),
                      'modelMean': round(float(a.mean()), 3), 'humanMean': round(float(h.mean()), 3)}
        k = len(d['convs'])
        res['langs'][lang] = {
            'jsonValid': round(sum(1 for p in parsed if p[1]) / k, 3), 'jsonUsable': round(sum(1 for p in parsed if p[0]) / k, 3),
            'latencySec': {'p50': round(float(np.percentile(lat, 50)), 2), 'p95': round(float(np.percentile(lat, 95)), 2)},
            'tokens': {'inMean': round(float(np.mean([x['inTok'] for x in r['items']]))), 'outMean': round(float(np.mean([x['outTok'] for x in r['items']])))},
            'seqSec': round(r['seqSec'], 1), 'batchSec': round(r['batchSec'], 1),
            'gpuSecPerEssay': {'oneAtATimeInclColdStart': round(r['seqSec'] / k + share, 2), 'batchedInclColdStart': round(r['batchSec'] / k + share, 2)},
            'usdPerEssay': {'oneAtATimeInclColdStart': round((r['seqSec'] / k + share) * USD_PER_H / 3600, 5), 'batchedInclColdStart': round((r['batchSec'] / k + share) * USD_PER_H / 3600, 5)},
            'batchSameTextAsSequential': r['batchSameText'], 'promptSource': d['promptSource'], 'perCriterion': per, 'v3b200': v3b[lang],
            'marks': {i: (p[0] or None) for i, p in zip(d['ids'], parsed)}}   # levels only; no essay text, no reasons
        print(lang, json.dumps({kk: v for kk, v in res['langs'][lang].items() if kk not in ('marks', 'v3b200')}, ensure_ascii=False))
    json.dump(res, open(out, 'w'), ensure_ascii=False, indent=1)
    print('run $', res['usdRun'], 'load s', res['loadSec'], 'container s', res['containerSec'])
