"""CPU check (no GPU, no download): the fixed-cache decode of omni_graph.py (run eagerly, no CUDA graph) against the library's own
beam search with beam 1, on a tiny random-weight decoder built by the same fairseq2/Omnilingual factory as the real model.
Rows with different context lengths, ended rows, buckets 1/2/4/8 (fewer real rows than the bucket). Pass: the same tokens.
Run: python test_graph.py   (needs omnilingual-asr 0.2.0 and torch; exit 1 on any failure)
"""
import os
import sys

import torch
from torch import nn

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fairseq2.data.tokenizers import VocabularyInfo  # noqa: E402
from fairseq2.models.llama import LLaMAConfig  # noqa: E402
from fairseq2.nn import Linear, StandardEmbedding  # noqa: E402
from omnilingual_asr.models.wav2vec2_llama.beamsearch import Wav2Vec2LlamaBeamSearchSeq2SeqGenerator  # noqa: E402
from omnilingual_asr.models.wav2vec2_llama.config import (Wav2Vec2LlamaBeamSearchConfig,  # noqa: E402
                                                          Wav2Vec2LlamaStreamingConfig)
from omnilingual_asr.models.wav2vec2_llama.factory import OmnilingualASRLLamaFactory  # noqa: E402

import omni_graph  # noqa: E402

FAILS = []
V, D, T = 14, 64, 96


class Tiny(nn.Module):  # the parts of Wav2Vec2LlamaModel the decode uses
    def __init__(self, seed):
        super().__init__()
        torch.manual_seed(seed)
        cfg = LLaMAConfig(model_dim=D, max_seq_len=512, vocab_size=V, num_layers=2, num_attn_heads=4, num_key_value_heads=2,
                          ffn_inner_dim=128, dropout_p=0.0)
        self.llama_decoder = OmnilingualASRLLamaFactory(cfg).create_decoder()
        self.text_frontend = StandardEmbedding(num_embeddings=V + 4, embed_dim=D)
        self.final_proj = Linear(D, V, bias=False)
        self.model_dim, self.max_generation_length = D, T
        self.target_vocab_info = VocabularyInfo(size=V, unk_idx=0, bos_idx=1, eos_idx=2, pad_idx=3)
        with torch.no_grad():  # EOS comes reasonably soon, but not at once
            self.final_proj.weight[2] *= 0.0
            self.final_proj.weight[2] += 0.02 * torch.randn(D)

    def embed_text(self, seqs, dtype):
        return self.text_frontend(seqs).to(dtype)


def lib(model, gen, ctx, lens):
    toks, n = gen.generate_hypotheses_one_segment(decoder_context_inputs=ctx, decoder_context_seq_lens=lens)
    return [toks[i, :n[i]].tolist() for i in range(ctx.size(0))]


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))
    if not ok:
        FAILS.append(name)


for seed, lens in ((0, [20]), (1, [20, 26]), (2, [18, 18, 31]), (3, [22, 17, 25, 30, 19]), (4, [12, 40, 15, 33, 21, 26, 18, 29])):
    model = Tiny(seed).eval()
    gen = Wav2Vec2LlamaBeamSearchSeq2SeqGenerator(model=model, config=Wav2Vec2LlamaBeamSearchConfig(nbest=1, length_norm=False),
                                                  streaming_config=Wav2Vec2LlamaStreamingConfig())
    g = omni_graph.GraphDecoder(model, gen, "cpu", torch.float32, t_max=T, use_graphs=False)
    with torch.inference_mode():
        ctx = torch.randn(len(lens), max(lens), D)
        want = lib(model, gen, ctx, lens)
        got = g.decode(ctx, lens)
    if got is None:  # ran to the cache end: the library stops at the same place (max_generation_length)
        check(f"seed {seed} rows {len(lens)}: did not end before the cache end", False)
        continue
    got = [x.tolist() for x in got]
    check(f"seed {seed}, {len(lens)} rows (bucket {next(b for b in omni_graph.BUCKETS if b >= len(lens))}), "
          f"context {min(lens)}-{max(lens)}: same tokens", got == want, f"lib {want} vs fixed-cache {got}" if got != want else
          f"{[len(w) for w in want]} tokens")

print(f"graph decode checks: {len(FAILS)} failed")
sys.exit(1 if FAILS else 0)
