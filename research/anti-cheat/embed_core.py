# The embedding math shared by the accuracy test (embed_local.py) and the live service (deploy/modal/anticheat-embed/app.py):
# mean-pooled last hidden state over the real tokens (CLS for BGE-M3, as its authors pool), then L2-normalised, in fp32.
# Cosine similarity = dot product. A model name ending in "-norm" embeds the Arabic-normalised text (normalize_ar below).
import re
import numpy as np
import torch

MODELS = {
    'minilm': 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
    'e5s': 'intfloat/multilingual-e5-small',
    'e5b': 'intfloat/multilingual-e5-base',
    'e5l': 'intfloat/multilingual-e5-large',
    'bgem3': 'BAAI/bge-m3',
    'arast': 'Omartificial-Intelligence-Space/Arabic-Triplet-Matryoshka-V2',  # Arabic-only sentence model (AraBERT v02 base)
    'mishkat:ar': 'CAMeL-Lab/bert-base-arabic-camelbert-msa',
    'mishkat:en': 'microsoft/deberta-v3-base',
}
# The live service's pinned model revision (deploy/modal/anticheat-embed/app.py); the accuracy test used the same snapshot.
E5S_REVISION = '614241f622f53c4eeff9890bdc4f31cfecc418b3'
AR = re.compile(r'[؀-ۿ]')
_DIAC = re.compile(r'[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]')

def normalize_ar(t):
    """Light Arabic normalisation (as text.ts, minus lower-casing and punctuation): diacritics and tatweel removed, alef forms to
    bare alef, alef maqsura to yaa, taa marbuta to haa, hamza seats to their letter, Arabic-Indic digits to 0-9."""
    t = _DIAC.sub('', t)
    t = re.sub('[أإآٱ]', 'ا', t).replace('ى', 'ي').replace('ة', 'ه').replace('ؤ', 'و').replace('ئ', 'ي')
    return t.translate(str.maketrans('٠١٢٣٤٥٦٧٨٩', '0123456789'))

def is_arabic(t):
    letters = [c for c in t if c.isalpha()]
    return bool(letters) and sum(1 for c in letters if AR.match(c)) / len(letters) > 0.3

class Embedder:
    def __init__(self, model, lang=None, maxlen=256, device='cpu', revision=None):
        from transformers import AutoTokenizer, AutoModel
        self.norm = model.endswith('-norm')
        model = model.removesuffix('-norm')
        name = MODELS[f'{model}:{lang}'] if model == 'mishkat' else MODELS[model]
        self.prefix = 'query: ' if model in ('e5s', 'e5b', 'e5l') else ''
        self.cls = model == 'bgem3'
        self.tok = AutoTokenizer.from_pretrained(name, revision=revision)
        self.model = AutoModel.from_pretrained(name, revision=revision).float().eval().to(device)
        self.device = device
        self.maxlen = maxlen
        torch.set_num_threads(max(1, torch.get_num_threads()))

    def embed(self, texts, batch=32):
        out = []
        order = sorted(range(len(texts)), key=lambda i: len(texts[i]))  # similar lengths together: less padding
        with torch.no_grad():
            for i in range(0, len(order), batch):
                idx = order[i:i + batch]
                enc = self.tok([self.prefix + (normalize_ar(texts[j]) if self.norm else texts[j]) for j in idx], padding=True, truncation=True, max_length=self.maxlen, return_tensors='pt').to(self.device)
                hs = self.model(**enc).last_hidden_state
                m = enc['attention_mask'].unsqueeze(-1).float()
                v = hs[:, 0] if self.cls else (hs * m).sum(1) / m.sum(1).clamp(min=1)
                v = torch.nn.functional.normalize(v, dim=-1)
                for j, row in zip(idx, v.cpu().numpy()): out.append((j, row))
        out.sort(key=lambda x: x[0])
        return np.stack([r for _, r in out]).astype(np.float32)
