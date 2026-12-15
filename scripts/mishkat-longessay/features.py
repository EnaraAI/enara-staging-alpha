# CPU features for the long-essay model (no GPU): length and layout, vocabulary, connectives, punctuation, error rates from CAMeL Lab's
# GED tagger (camelbert-msa-zaebuc-ged-43: CAMeLBERT token classifier trained on ZAEBUC university essays, MIT, runs on CPU), simple
# spelling and colloquial proxies, and essay-prompt meaning similarity with multilingual-e5-small (the anticheat-embed model and
# revision, same prefix and pooling as research/anti-cheat/embed_core.py). Also the raw signals the checks use (copy, off-topic).
import math, re, collections
import numpy as np

DIAC = re.compile(r'[ؗ-ًؚ-ْٰـ]')
WRE = re.compile(r'\w+|[^\w\s]', re.U)
ARW = re.compile(r'[ء-ي]+')
SENT = re.compile(r'(?<=[\.\!\?؟؛\n])\s+|\n+')


def norm(t):
    t = DIAC.sub('', t)
    t = re.sub('[إأآٱ]', 'ا', t); t = t.replace('ى', 'ي').replace('ة', 'ه')
    return t


def words(t): return ARW.findall(t)
def paragraphs(t): return [p.strip() for p in re.split(r'\n\s*\n|\n', t) if len(p.split()) >= 3]


def sentences(t):
    s = [x.strip() for x in re.split(r'(?<=[\.\!\?؟])\s+|\n+', t) if x.strip()]
    return [x for x in s if len(x.split()) >= 2]


CONNECTIVES = ['ثم', 'لكن', 'لكن', 'بل', 'ايضا', 'كذلك', 'اضافه الي', 'بالاضافه الي', 'علاوه علي', 'فضلا عن', 'من ناحيه', 'من جهه', 'من جهه اخري',
               'في المقابل', 'بينما', 'اما', 'لذلك', 'لذا', 'بالتالي', 'اذن', 'لان', 'بسبب', 'حيث', 'كما', 'علي سبيل المثال', 'مثلا', 'في الختام',
               'ختاما', 'خلاصه القول', 'في النهايه', 'اخيرا', 'اولا', 'ثانيا', 'ثالثا', 'رابعا', 'علي الرغم من', 'رغم', 'مع ذلك', 'الا ان', 'غير ان',
               'نتيجه لذلك', 'من ثم', 'في حين', 'بمعني اخر', 'اي ان', 'يتضح', 'نستنتج', 'وخلاصه', 'في البدايه', 'بدايه', 'من الجدير بالذكر', 'لا سيما']
CONCLUSION = ['في الختام', 'ختاما', 'خلاصه القول', 'في النهايه', 'وخلاصه', 'نستنتج', 'وفي الختام', 'اخيرا', 'وختاما', 'في نهايه', 'الخلاصه']
# Common hamza words written without hamza (after normalisation they look the same, so these are counted on the raw text).
NO_HAMZA = {'الى', 'ان', 'انه', 'انها', 'اذا', 'او', 'اي', 'ايضا', 'اكثر', 'اهم', 'اول', 'اخر', 'اصبح', 'اصبحت', 'الا', 'امام', 'اجل', 'انا', 'انت',
            'اذ', 'اما', 'ابناء', 'اسره', 'اسرة', 'افراد', 'احد', 'اخري', 'اخرى', 'اكبر', 'اساسي', 'امر', 'اثر', 'اثار', 'اهميه', 'اهمية'}
COLLOQ = {'مش', 'ليش', 'شو', 'هيك', 'عشان', 'علشان', 'اللي', 'هذي', 'وايد', 'زين', 'يبي', 'ابي', 'دحين', 'الحين', 'كذا', 'ايش', 'وش', 'ليه',
          'هاد', 'هادا', 'بدي', 'منيح', 'كتير', 'زي', 'برضو', 'يعني', 'خلاص', 'اكيد', 'تبي', 'نبي', 'هالشي', 'مو'}
# Web-page furniture that a student's own essay does not contain (a copied article): written from general knowledge of Arabic news and
# encyclopaedia pages, before any QAES essay was read; matched on normalised text.
WEB_MARKERS = ['اقرا ايضا', 'اقرا المزيد', 'مقالات ذات صله', 'مواضيع ذات صله', 'المحتويات', 'جدول المحتويات', 'المراجع', 'المصادر', 'بواسطه',
               'اخر تحديث', 'تاريخ النشر', 'نشر في', 'كتابه', 'تم النشر', 'شارك المقال', 'اضغط هنا', 'تابعونا', 'حقوق النشر', 'جميع الحقوق محفوظه',
               'http', 'www', '.com', 'ذات صله', 'مقال ذو صله', 'الكاتب', 'التصنيف', 'الوسوم', 'تعليقات', 'اشترك']
REQ = re.compile(r'\((\d{3,4})\)\s*كلم|(\d{3,4})\s*كلم')


def required_words(prompt):
    m = REQ.search(prompt or '')
    return int(m.group(1) or m.group(2)) if m else None


def ngrams(ws, n): return {tuple(ws[i:i + n]) for i in range(max(0, len(ws) - n + 1))}


def basic(text, prompt):
    t = text; n = norm(t); W = words(t); Wn = words(n); nw = max(1, len(W))
    S = sentences(t); P = paragraphs(t); sl = [len(words(s)) for s in S] or [0]
    f = {'n_words': len(W), 'log_words': math.log1p(len(W)), 'n_chars': len(t), 'n_sent': len(S), 'n_para': len(P), 'words_per_para': len(W) / max(1, len(P)),
         'sent_len_mean': float(np.mean(sl)), 'sent_len_sd': float(np.std(sl)), 'sent_len_max': float(np.max(sl)), 'long_sent_share': float(np.mean([x > 40 for x in sl]))}
    req = required_words(prompt); f['req_words'] = req or np.nan; f['len_ratio'] = len(W) / req if req else np.nan
    types = set(Wn); c = collections.Counter(Wn)
    f.update({'ttr_root': len(types) / math.sqrt(nw), 'hapax_share': sum(1 for v in c.values() if v == 1) / nw, 'word_len_mean': float(np.mean([len(w) for w in W])) if W else 0,
              'long_word_share': float(np.mean([len(w) >= 7 for w in W])) if W else 0})
    # first 200 words only, so the vocabulary measure does not just track length
    W200 = Wn[:200]; f['ttr_200'] = len(set(W200)) / max(1, len(W200))
    nt = ' ' + ' '.join(Wn) + ' '
    cn = {k: nt.count(' ' + k + ' ') + nt.count(' و' + k + ' ') for k in set(CONNECTIVES)}
    f['conn_per100'] = 100 * sum(cn.values()) / nw; f['conn_distinct'] = sum(v > 0 for v in cn.values())
    f['wa_start_share'] = float(np.mean([bool(words(norm(s))) and words(norm(s))[0].startswith('و') for s in S])) if S else 0
    f['wa_per100'] = 100 * sum(w.startswith('و') for w in Wn) / nw
    lastp = norm(P[-1]) if P else ''; f['conclusion_marker_last'] = int(any(k in lastp for k in CONCLUSION)); f['conclusion_marker_any'] = int(any(k in n for k in CONCLUSION))
    punct = collections.Counter(ch for ch in t if ch in '.,،؛;:!?؟"«»()-')
    f['punct_per_word'] = sum(punct.values()) / nw; f['comma_per_word'] = (punct['،'] + punct[',']) / nw; f['period_per_sent'] = (punct['.'] + punct['؟'] + punct['?'] + punct['!']) / max(1, len(S))
    f['latin_comma_share'] = punct[','] / max(1, punct[','] + punct['،'])
    f['sent_end_punct_share'] = float(np.mean([s[-1] in '.!?؟' for s in S])) if S else 0
    f['space_before_punct'] = len(re.findall(r'\s[\.،,؛:!؟]', t)) / nw; f['no_space_after_punct'] = len(re.findall(r'[\.،,؛:!؟][ء-ي]', t)) / nw
    f['no_hamza_per100'] = 100 * sum(w in NO_HAMZA for w in W) / nw
    f['ta_ha_end_share'] = sum(w.endswith('ه') for w in W) / nw
    f['colloq_per100'] = 100 * sum(w in COLLOQ for w in Wn) / nw
    f['latin_share'] = len(re.findall(r'[A-Za-z]', t)) / max(1, len(t)); f['digit_share'] = len(re.findall(r'[0-9٠-٩]', t)) / max(1, len(t))
    tri = [tuple(Wn[i:i + 3]) for i in range(len(Wn) - 2)]; ct = collections.Counter(tri)
    f['rep_trigram_share'] = sum(v for v in ct.values() if v > 1) / max(1, len(tri))
    f['repeat_word_top'] = (c.most_common(1)[0][1] / nw) if c else 0
    # copy signals
    pw = words(norm(prompt or '')); pg5 = ngrams(pw, 5); eg5 = [tuple(Wn[i:i + 5]) for i in range(len(Wn) - 4)]
    f['prompt_copy_5g'] = sum(g in pg5 for g in eg5) / max(1, len(eg5))
    pset = set(pw)
    f['sent_prompt_overlap_max'] = max([len(set(words(norm(s))) & pset) / max(1, len(set(words(norm(s))))) for s in S] or [0])
    f['web_markers'] = sum(k in n.lower() for k in WEB_MARKERS)
    return f


GROUPS = {'ortho': ('REPLACE_O', 'MERGE', 'SPLIT'), 'punct': ('REPLACE_P',), 'gram': ('REPLACE_M', 'REPLACE_X'), 'sem': ('REPLACE_S',), 'delete': ('DELETE',)}


def grp(lbl):
    if lbl == 'UC': return None
    first = lbl.split('+')[0]
    for g, pre in GROUPS.items():
        if first.startswith(pre): return g
    return 'other'


class GED:
    def __init__(self, path, threads=4):
        import torch
        from transformers import AutoTokenizer, AutoModelForTokenClassification
        torch.set_num_threads(threads); self.torch = torch
        self.tok = AutoTokenizer.from_pretrained(path); self.m = AutoModelForTokenClassification.from_pretrained(path).eval()
        self.id2 = self.m.config.id2label

    def tags(self, text, batch=16):
        chunks = []
        for sent in sentences(text) or [text]:
            ws = WRE.findall(sent)
            chunks += [ws[i:i + 120] for i in range(0, len(ws), 120)]
        chunks = [c for c in chunks if c]
        order = sorted(range(len(chunks)), key=lambda i: len(chunks[i])); res = [None] * len(chunks)
        for b in range(0, len(order), batch):
            idx = order[b:b + batch]
            enc = self.tok([chunks[i] for i in idx], is_split_into_words=True, truncation=True, max_length=512, padding=True, return_tensors='pt')
            with self.torch.no_grad(): lg = self.m(**enc).logits.argmax(-1)
            for row, i in enumerate(idx):
                seen = {}
                for j, k in enumerate(enc.word_ids(row)):
                    if k is not None and k not in seen: seen[k] = self.id2[int(lg[row, j])]
                res[i] = [seen.get(k, 'UC') for k in range(len(chunks[i]))]
        return res   # per sentence chunk: a tag per token

    def features(self, text):
        T = self.tags(text); nt = max(1, sum(len(x) for x in T)); f = {}
        cnt = collections.Counter(grp(l) for s in T for l in s)
        for g in list(GROUPS) + ['other']: f[f'ged_{g}_rate'] = cnt.get(g, 0) / nt
        f['ged_err_rate'] = sum(v for k, v in cnt.items() if k) / nt
        ns = max(1, len(T))
        for g in ('ortho', 'gram', 'punct', 'sem'):
            f[f'ged_{g}_sent_share'] = sum(any(grp(l) == g for l in s) for s in T) / ns
        f['ged_any_sent_share'] = sum(any(grp(l) for l in s) for s in T) / ns
        hz = collections.Counter(l for s in T for l in s)
        f['ged_hamza_rate'] = sum(v for k, v in hz.items() if 'OH' in k) / nt; f['ged_taa_rate'] = sum(v for k, v in hz.items() if 'OT' in k) / nt
        f['ged_case_rate'] = sum(v for k, v in hz.items() if 'XC' in k) / nt; f['ged_agree_rate'] = sum(v for k, v in hz.items() if 'XG' in k or 'XN' in k) / nt
        return f


class Embedder:
    def __init__(self, path, threads=4):
        import torch
        from transformers import AutoTokenizer, AutoModel
        torch.set_num_threads(threads); self.torch = torch
        self.tok = AutoTokenizer.from_pretrained(path); self.m = AutoModel.from_pretrained(path).eval()

    def embed(self, texts, batch=16):
        out = []
        for i in range(0, len(texts), batch):
            enc = self.tok(['query: ' + x for x in texts[i:i + batch]], padding=True, truncation=True, max_length=512, return_tensors='pt')
            with self.torch.no_grad(): h = self.m(**enc).last_hidden_state
            m = enc['attention_mask'].unsqueeze(-1).float(); v = (h * m).sum(1) / m.sum(1)
            out.append(self.torch.nn.functional.normalize(v, dim=-1).numpy())
        return np.concatenate(out) if out else np.zeros((0, 384))


def emb_features(E, text, prompt, distractors, cache):
    """Meaning similarity: essay and its parts vs the prompt; the closest other prompt (a fixed bank of public essay prompts) as a
    margin; consecutive-paragraph and consecutive-sentence similarity (order and coherence)."""
    def e(x):
        if x not in cache: cache[x] = E.embed([x])[0]
        return cache[x]
    P = paragraphs(text) or [text]; S = sentences(text)
    pv = e(prompt); ev = e(text[:3000]); f = {}
    f['sim_prompt'] = float(ev @ pv)
    pvs = E.embed(P, batch=32); sims = pvs @ pv
    f['sim_para_min'] = float(sims.min()); f['sim_para_mean'] = float(sims.mean()); f['sim_first_para'] = float(sims[0]); f['sim_last_para'] = float(sims[-1])
    f['sim_distractor_max'] = float(max(e(d) @ ev for d in distractors)) if distractors else np.nan
    f['sim_margin'] = f['sim_prompt'] - f['sim_distractor_max']
    f['para_coherence'] = float(np.mean([pvs[i] @ pvs[i + 1] for i in range(len(pvs) - 1)])) if len(pvs) > 1 else np.nan
    if len(S) > 2:
        sv = E.embed(S[:40], batch=40); f['sent_coherence'] = float(np.mean([sv[i] @ sv[i + 1] for i in range(len(sv) - 1)]))
        f['sent_coherence_min'] = float(np.min([sv[i] @ sv[i + 1] for i in range(len(sv) - 1)]))
        f['sim_sent_prompt_min'] = float((sv @ pv).min())
    else:
        f['sent_coherence'] = f['sent_coherence_min'] = f['sim_sent_prompt_min'] = np.nan
    return f
