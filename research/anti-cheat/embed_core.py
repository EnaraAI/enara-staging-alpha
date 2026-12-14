# The embedding math shared by the accuracy test (embed_local.py) and the live service (deploy/modal/anticheat-embed/app.py):
# mean-pooled last hidden state over the real tokens, then L2-normalised, in fp32. Cosine similarity = dot product.
import re
import numpy as np
import torch

MODELS = {
    'minilm': 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
    'e5s': 'intfloat/multilingual-e5-small',
    'e5b': 'intfloat/multilingual-e5-base',
    'mishkat:ar': 'CAMeL-Lab/bert-base-arabic-camelbert-msa',
    'mishkat:en': 'microsoft/deberta-v3-base',
}
AR = re.compile(r'[؀-ۿ]')

def is_arabic(t):
    letters = [c for c in t if c.isalpha()]
    return bool(letters) and sum(1 for c in letters if AR.match(c)) / len(letters) > 0.3

class Embedder:
    def __init__(self, model, lang=None, maxlen=256):
        from transformers import AutoTokenizer, AutoModel
        name = MODELS[f'{model}:{lang}'] if model == 'mishkat' else MODELS[model]
        self.prefix = 'query: ' if model in ('e5s', 'e5b') else ''
        self.tok = AutoTokenizer.from_pretrained(name)
        self.model = AutoModel.from_pretrained(name).float().eval()
        self.maxlen = maxlen
        torch.set_num_threads(max(1, torch.get_num_threads()))

    def embed(self, texts, batch=32):
        out = []
        order = sorted(range(len(texts)), key=lambda i: len(texts[i]))  # similar lengths together: less padding
        with torch.no_grad():
            for i in range(0, len(order), batch):
                idx = order[i:i + batch]
                enc = self.tok([self.prefix + texts[j] for j in idx], padding=True, truncation=True, max_length=self.maxlen, return_tensors='pt')
                hs = self.model(**enc).last_hidden_state
                m = enc['attention_mask'].unsqueeze(-1).float()
                v = (hs * m).sum(1) / m.sum(1).clamp(min=1)
                v = torch.nn.functional.normalize(v, dim=-1)
                for j, row in zip(idx, v.numpy()): out.append((j, row))
        out.sort(key=lambda x: x[0])
        return np.stack([r for _, r in out]).astype(np.float32)
