# م0 truncation check: prompt lengths in ALLaM tokens (the r3 tokenizer, commit a28dd1e) for r3's Arabic essay training sources and QAES,
# with the exact serving prompt (system + rubric JSON + task + answer, chat template). Limits: training skipped any example over 3,072
# tokens (finetune_allam.py MAXLEN; build_sft.py also dropped user messages over 9,000 characters); serving runs vLLM with
# max_model_len 4,096 and max_tokens 700, and the LMS client cuts the answer at 20,000 characters (client.ts MAX_TEXT).
# Usage: python m0_lengths.py TOKENIZER_DIR OUT.json   (LE_DATA = data directory)
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C

tok_dir, out_path = sys.argv[1:3]
from transformers import LlamaTokenizer
tok = LlamaTokenizer.from_pretrained(tok_dir)
tmpl = json.load(open(os.path.join(tok_dir, 'tokenizer_config.json')))['chat_template']
tok.chat_template = tmpl


def n_prompt(question, answer):
    msgs = C.build_messages(C.lms_essay_request(question, answer[:20000]))
    ids = tok.apply_chat_template(msgs, tokenize=True, add_generation_prompt=True)
    if isinstance(ids, dict) or hasattr(ids, 'keys'): ids = ids['input_ids']
    return len(ids)


# A full r3 reply for the 5-trait rubric (reasons = the level descriptors, as r3 writes them; the longest level chosen everywhere).
reply = json.dumps({'criteria': {c: {'level': 2, 'reason': max(C.ESSAY_AR[c][1], key=len)} for c in C.TRAITS}}, ensure_ascii=False)
n_reply = len(tok(reply + tok.eos_token, add_special_tokens=False)['input_ids'])
n_answer = lambda a: len(tok(a, add_special_tokens=False)['input_ids'])


def stats(xs):
    xs = np.asarray(xs)
    return {'n': int(len(xs)), 'min': int(xs.min()), 'p50': float(np.median(xs)), 'p90': float(np.percentile(xs, 90)), 'p99': float(np.percentile(xs, 99)), 'max': int(xs.max())}


laila = C.load_laila(); qaes = C.load_qaes()
res = {'tokenizer': 'humain-ai/ALLaM-7B-Instruct-preview@a28dd1e (SentencePiece)', 'reply_tokens_5traits': n_reply, 'limits': {'train_maxlen': 3072, 'serve_max_model_len': 4096, 'serve_max_tokens': 700}, 'sets': {}}
groups = {
    'laila_train': [r for r in laila if not r['heldout']],
    'laila_train_prompts_3_4': [r for r in laila if not r['heldout'] and r['prompt_id'] in (3, 4)],
    'laila_test200': [r for r in laila if r['heldout']],
    'qaes_all': qaes, 'qaes_50': [r for r in qaes if r['in50']],
}
for name, rows in groups.items():
    P = [n_prompt(r['prompt'], r['text']) for r in rows]
    A = [n_answer(r['text']) for r in rows]
    W = [len(r['text'].split()) for r in rows]
    res['sets'][name] = {'words': stats(W), 'answer_tokens': stats(A), 'prompt_tokens': stats(P),
                         'over_train_maxlen_with_reply': int(sum(p + n_reply > 3072 for p in P)),
                         'reply_room_lt_700': int(sum(4096 - p < 700 for p in P)), 'reply_room_lt_needed': int(sum(4096 - p < n_reply for p in P)),
                         'answer_over_20000_chars': int(sum(len(r['text']) > 20000 for r in rows)),
                         'tokens_per_word': round(float(np.sum(A) / max(1, np.sum(W))), 3)}
    if name == 'qaes_all':
        res['sets'][name]['prompt_tokens_translated_task'] = stats([n_prompt(r['prompt_translated'], r['text']) for r in rows])
    if name == 'laila_train':   # how many training essays are as long as a QAES essay
        res['sets'][name]['n_words_ge_240'] = int(sum(w >= 240 for w in W)); res['sets'][name]['n_words_ge_400'] = int(sum(w >= 400 for w in W))
# AR-AES and the committed constructed data (if present) for the length picture
ar = os.path.join(C.DATA, 'araes.csv')
if os.path.exists(ar):
    rows = C.read_csv(ar); W = [len((r.get('Essay') or '').split()) for r in rows]
    res['sets']['araes'] = {'words': stats(W), 'answer_tokens': stats([n_answer(r.get('Essay') or '') for r in rows])}
cons = os.path.join(C.DATA, 'constructed-ar.json')
if os.path.exists(cons):
    rows = json.load(open(cons, encoding='utf-8')); ess = [r for r in rows if r.get('type') == 'essay']
    res['sets']['constructed_essays'] = {'words': stats([len(r['answer'].split()) for r in ess]), 'answer_tokens': stats([n_answer(r['answer']) for r in ess])}
q50 = res['sets']['qaes_all']['answer_tokens']['p50']
res['sets']['laila_train']['n_answer_tokens_ge_qaes_median'] = int(sum(n_answer(r['text']) >= q50 for r in groups['laila_train']))
json.dump(res, open(out_path, 'w'), indent=1, ensure_ascii=False)
print(json.dumps(res, indent=1, ensure_ascii=False))
