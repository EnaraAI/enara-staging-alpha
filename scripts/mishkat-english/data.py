# English essay test (owner go, 19 Dec 2026, marketing channel): reads the two public corpora that the workflow cloned at pinned commits,
# decrypts the test files with the passwords their READMEs publish (never printed), and builds the sample and the Mishkat requests.
# Texts stay on the runner. Both sets are UNSEEN by Mishkat 7B r3: r3 trained on ELLIPSE *train* and ASAP 2.0 *train* only
# (deploy/lms-test/mishkat/llm7b/build_sft.py on claude/tutor-mishkat-7b); the 200 ELLIPSE test essays used in earlier evaluations are excluded.
#   python -I data.py pick  ELLIPSE_DIR ASAP2_DIR old_ids.json ids.json        (run once, locally; ids only are committed)
#   python -I data.py build ELLIPSE_DIR ASAP2_DIR ids.json sample.json requests.jsonl
import io, json, re, sys, zipfile
import pandas as pd

ESSAY = [  # templates.ts language essay rubric, English titles and level descriptions, as r3 was trained on (build_sft.py ESSAY)
    ('grammar_accuracy', 'Grammar accuracy', ['Most sentences have errors that make them hard to understand', 'Errors in many sentences, but each one can be understood', 'Most sentences are correct']),
    ('vocabulary_range', 'Vocabulary range', ['Very basic or repeated words, or wrong words blur the meaning', 'Adequate vocabulary', 'Varied words that fit the topic and level, even if simple']),
    ('organisation', 'Organisation', ['No clear order', 'A list of ideas joined only by and/then', 'Clear order, varied linking, each idea developed']),
    ('mechanics', 'Spelling and punctuation', ['Errors in most sentences; some words hard to recognise', 'Errors in several sentences', 'Errors in only a few sentences']),
]
OVERALL = [('overall', 'Overall quality', ['Weak: few undeveloped ideas and many errors', 'Adequate: addresses the topic with simple ideas and some errors', 'Good: clear, developed ideas and mostly accurate language'])]
TRAITS = {'grammar_accuracy': ['Grammar', 'Syntax'], 'vocabulary_range': ['Vocabulary', 'Phraseology'], 'organisation': ['Cohesion'], 'mechanics': ['Conventions']}


def rubric(spec): return [{'id': c, 'title': t, 'levels': [{'points': i, 'descriptor': d} for i, d in enumerate(lv)]} for c, t, lv in spec]


def pws(path): return [p.encode() for p in re.findall(r'password for the zip file is \*\*(\S+?)\*\*', open(path).read())]


def read_zip(path, pw=None):
    z = zipfile.ZipFile(path); n = [x for x in z.namelist() if x.endswith('.csv')][0]
    return pd.read_csv(io.BytesIO(z.read(n, pwd=pw)), encoding_errors='replace')


def load(ed, ad):
    p = pws(f'{ed}/README.md')
    te = read_zip(f'{ed}/ELLIPSE_Final_github_test.zip', p[0])
    raw = read_zip(f'{ed}/ellipsis_raw_rater_scores_anon_all_essay.zip', p[-1]).drop(columns=['Text'])
    el = te.merge(raw, on='text_id_kaggle', how='inner')
    a = read_zip(f'{ad}/ASAP_2_Final_github_test.zip', pws(f'{ad}/README.md')[0])
    return el, a


def main():
    mode, ed, ad = sys.argv[1:4]
    el, a = load(ed, ad)
    if mode == 'pick':
        old = set(str(x) for x in json.load(open(sys.argv[4]))['results']['ellipse']['sampledIds'])
        r = [f'Rater_{k}' for k in (1, 2)]
        ok = el[~el.text_id_kaggle.astype(str).isin(old) & (el.num_words <= 1000)]
        ok = ok.dropna(subset=[f'{t}_{k}' for ts in TRAITS.values() for t in ts for k in (1, 2)])
        e_ids = ok.sample(n=200, random_state=20261219).text_id_kaggle.astype(str).tolist()
        a_ids = a[a.essay_word_count <= 1000].sample(n=100, random_state=20261219).essay_id.astype(str).tolist()
        json.dump({'ellipse': e_ids, 'asap2': a_ids, 'note': 'ELLIPSE test file minus the 200 earlier-evaluated ids, <=1000 words, both raters present; ASAP 2.0 test file, <=1000 words; seed 20261219'}, open(sys.argv[5], 'w'), indent=0)
        print('PICKED', len(e_ids), len(a_ids)); return
    ids = json.load(open(sys.argv[4]))
    E = el.set_index(el.text_id_kaggle.astype(str)).loc[ids['ellipse']]
    A = a.set_index(a.essay_id.astype(str)).loc[ids['asap2']]
    sample, n = [], 0
    with open(sys.argv[6], 'w') as f:
        for i, r in E.iterrows():
            h = {c: sum(float(r[t]) for t in ts) / len(ts) for c, ts in TRAITS.items()}                       # published (average of the two raters)
            hk = {k: {c: sum(float(r[f'{t}_{k}']) for t in ts) / len(ts) for c, ts in TRAITS.items()} for k in (1, 2)}   # each rater
            sample.append({'id': i, 'set': 'ellipse', 'words': int(r.num_words), 'human': h, 'rater1': hk[1], 'rater2': hk[2], 'prompt': str(r.prompt)})
            req = {'lang': 'en', 'type': 'essay', 'subject': 'English', 'question': f'Write an essay on the topic: {r.prompt}', 'rubric': rubric(ESSAY), 'answer': str(r.full_text)}
            f.write(json.dumps({'id': i, 'group': 'ellipse', 'req': req}) + '\n'); n += 1
        for i, r in A.iterrows():
            sample.append({'id': i, 'set': 'asap2', 'words': int(r.essay_word_count), 'human': {'overall': float(r.score)}, 'prompt': str(r.prompt_name)})
            req = {'lang': 'en', 'type': 'essay', 'subject': 'English', 'question': f'Write an essay on the topic: {r.prompt_name}', 'rubric': rubric(OVERALL), 'answer': str(r.full_text)}
            f.write(json.dumps({'id': i, 'group': 'asap2', 'req': req}) + '\n'); n += 1
    json.dump(sample, open(sys.argv[5], 'w'))
    print(f'REQUESTS {n} (ellipse {len(E)}, asap2 {len(A)}); median words ellipse {int(E.num_words.median())}, asap2 {int(A.essay_word_count.median())}')


if __name__ == '__main__':
    main()
