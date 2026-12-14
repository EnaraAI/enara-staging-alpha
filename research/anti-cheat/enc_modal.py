# Anti-cheat accuracy test (docs/lms/ANTI_CHEAT_ACCURACY.md): Arabic encoder comparison for semantic_similarity, on one GPU, on the
# MODAL2 workspace. Research only: an ephemeral `modal run` app, nothing deployed, no secret read, the live Mishkat service untouched.
#   mishkat   Mishkat itself: ALLaM-7B-Instruct (the pinned revision) + ENARA's LoRA r3, read from the volumes the live grader reads
#             (mishkat-7b-hf, mishkat-7b-ft; mounted, never written). A decoder has no sentence vector of its own, so two standard
#             read-outs are tried: the mean of a layer's hidden states over the answer's tokens (middle layer 16 and the last layer),
#             and the last token of the "means in one word" prompt (PromptEOL, Jiang et al. 2023). Also the base model without r3.
#   e5l, bgem3, arast   multilingual-e5-large, BGE-M3, and an Arabic-only sentence model, each on raw and on Arabic-normalised text.
# Output: one .npz per encoder, {sha1(text): float16 vector}, the cache format embed_local.py writes.
# Usage: modal run research/anti-cheat/enc_modal.py --texts <texts.json> --out <dir>
import hashlib, io, json, os, sys, time
import modal

MODEL, REV, ADAPTER = 'humain-ai/ALLaM-7B-Instruct-preview', 'a28dd1e67420cde72d3629c8633a974cf7d9c366', 'r3'
HERE = os.path.dirname(os.path.abspath(__file__))
image = (modal.Image.debian_slim(python_version='3.11')
         .pip_install('torch==2.6.0', 'transformers==4.51.3', 'peft==0.15.2', 'sentencepiece==0.2.0', 'protobuf==5.29.3', 'numpy==2.2.4')
         .add_local_file(f'{HERE}/embed_core.py', '/root/embed_core.py'))
hf = modal.Volume.from_name('mishkat-7b-hf'); ft = modal.Volume.from_name('mishkat-7b-ft')
app = modal.App('anticheat-enc-research', image=image)


def pack(vecs, texts):
    import numpy as np
    buf = io.BytesIO()
    np.savez(buf, **{hashlib.sha1(t.encode('utf-8')).hexdigest(): v.astype(np.float16) for t, v in zip(texts, vecs)})
    return buf.getvalue()


@app.function(gpu='L40S', volumes={'/hf': hf, '/ft': ft}, timeout=40 * 60)
def embed_all(texts: list[str]):
    import numpy as np, torch
    sys.path.insert(0, '/root')
    from embed_core import Embedder
    log = []
    t0 = time.time()
    for m in ['e5l', 'e5l-norm', 'bgem3', 'bgem3-norm', 'arast', 'arast-norm']:
        e = Embedder(m, None, 256, device='cuda')
        yield m, pack(e.embed(texts, batch=64), texts); log.append(f'{m} {time.time() - t0:.0f}s'); print(log[-1], flush=True)
        del e; torch.cuda.empty_cache()

    os.environ['HF_HOME'] = '/hf/ft'
    from huggingface_hub import snapshot_download
    from transformers import AutoTokenizer, AutoModelForCausalLM
    from peft import PeftModel
    p = snapshot_download(MODEL, revision=REV, local_files_only=True)
    tok = AutoTokenizer.from_pretrained('/ft/tokenizer-fast')
    if tok.pad_token is None: tok.pad_token = tok.unk_token or tok.eos_token
    tok.padding_side = 'right'
    base = AutoModelForCausalLM.from_pretrained(p, torch_dtype=torch.bfloat16).to('cuda').eval()
    model = PeftModel.from_pretrained(base, f'/ft/{ADAPTER}').eval()
    nl = base.config.num_hidden_layers
    log.append(f'allam loaded, {nl} layers, {time.time() - t0:.0f}s'); print(log[-1], flush=True)

    def run(prompted, layers, adapter=True):
        order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
        res = {L: [None] * len(texts) for L in layers}
        with torch.no_grad():
            for i in range(0, len(order), 32):
                idx = order[i:i + 32]
                batch = [f'This text: "{texts[j]}" means in one word: "' if prompted else texts[j] for j in idx]
                enc = tok(batch, padding=True, truncation=True, max_length=384, return_tensors='pt').to('cuda')
                if adapter: hs = model(**enc, output_hidden_states=True).hidden_states
                else:
                    with model.disable_adapter(): hs = model(**enc, output_hidden_states=True).hidden_states
                m = enc['attention_mask']
                last = m.sum(1) - 1
                for L in layers:
                    h = hs[L].float()
                    v = h[torch.arange(h.shape[0]), last] if prompted else (h * m.unsqueeze(-1)).sum(1) / m.sum(1, keepdim=True).clamp(min=1)
                    v = torch.nn.functional.normalize(v, dim=-1).cpu().numpy()
                    for j, row in zip(idx, v): res[L][j] = row
        return {L: np.stack(r) for L, r in res.items()}

    for name, prompted, adapter, layers in [('mishkat-mean', False, True, [nl // 2, nl]), ('mishkat-eol', True, True, [nl // 2, nl]),
                                            ('allambase-mean', False, False, [nl // 2])]:
        r = run(prompted, layers, adapter)
        for L, M in r.items():
            key = f'{name}-L{L}'; yield key, pack(M, texts)
            log.append(f'{key} {time.time() - t0:.0f}s'); print(log[-1], flush=True)
    yield '_log', '\n'.join(log).encode()


@app.local_entrypoint()
def main(texts: str, out: str):
    docs = json.load(open(texts))['docs']
    os.makedirs(out, exist_ok=True)
    print('texts', len(docs))
    for k, v in embed_all.remote_gen(docs):
        if k == '_log': open(f'{out}/log.txt', 'wb').write(v); continue
        open(f'{out}/{k}-docs.npz', 'wb').write(v)
        print(k, len(v) // 1024, 'KB')
