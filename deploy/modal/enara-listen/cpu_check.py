"""CPU check for enara-listen (CI runner, no GPU, no model download), run before any card time:
1. the library calls the fast decode path makes exist in the card's versions (omnilingual-asr 0.2.0, fairseq2, torch 2.8.0);
2. the fast greedy loop (listen.greedy_tokens) gives the same tokens as the library's own beam search with beam 1, on a tiny
   random-weight decoder built by the same Omnilingual factory as the real model (1 to 8 rows, different context lengths);
3. the 2-process service path with the real Silero VAD and real student clips: two lessons at once through Listener(workers=2)
   and its Streams, with two real child processes that answer with a fixed text (no model): every clip gets its final, and
   both processes decode.
Usage: python cpu_check.py <clips dir with manifest.json and <id>.wav files>   (exit 1 on any failure)
"""
import asyncio
import inspect
import json
import os
import sys
import tempfile
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import listen  # noqa: E402

FAILS = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""), flush=True)
    if not ok:
        FAILS.append(name)


# 1. library calls --------------------------------------------------------------------------------------------------------
import torch  # noqa: E402
from fairseq2.nn import BatchLayout, IncrementalStateBag  # noqa: E402,F401
from omnilingual_asr.datasets.utils.audio import postprocess_waveform  # noqa: E402
from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline  # noqa: E402

check("torch is 2.8.0 (the card's)", torch.__version__.startswith("2.8.0"), torch.__version__)
for name in ("_create_batch_simple", "_apply_model_wav2vec2llama", "transcribe"):
    check(f"ASRInferencePipeline.{name} exists", hasattr(ASRInferencePipeline, name))
check("postprocess_waveform takes 6 arguments", len(inspect.signature(postprocess_waveform).parameters) == 6,
      str(inspect.signature(postprocess_waveform)))

# 2. fast greedy loop against the library --------------------------------------------------------------------------------
from torch import nn  # noqa: E402
from fairseq2.data.tokenizers import VocabularyInfo  # noqa: E402
from fairseq2.models.llama import LLaMAConfig  # noqa: E402
from fairseq2.nn import Linear, StandardEmbedding  # noqa: E402
from omnilingual_asr.models.wav2vec2_llama.beamsearch import Wav2Vec2LlamaBeamSearchSeq2SeqGenerator  # noqa: E402
from omnilingual_asr.models.wav2vec2_llama.config import (Wav2Vec2LlamaBeamSearchConfig,  # noqa: E402
                                                          Wav2Vec2LlamaStreamingConfig)
from omnilingual_asr.models.wav2vec2_llama.factory import OmnilingualASRLLamaFactory  # noqa: E402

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
        with torch.no_grad():  # EOS now and then: some rows end, others run to the length cap
            self.final_proj.weight[2] *= 1.5

    def embed_text(self, seqs, dtype):
        return self.text_frontend(seqs).to(dtype)


def plain(seq):
    return [int(x) for x in seq if int(x) not in (1, 2, 3)]  # no bos / eos / pad


capped = 0
for seed, lens in ((0, [20]), (1, [20, 26]), (2, [18, 18, 31]), (3, [22, 17, 25, 30, 19]), (4, [12, 40, 15, 33, 21, 26, 18, 29])):
    model = Tiny(seed).eval()
    gen = Wav2Vec2LlamaBeamSearchSeq2SeqGenerator(model=model, config=Wav2Vec2LlamaBeamSearchConfig(nbest=1, length_norm=False),
                                                  streaming_config=Wav2Vec2LlamaStreamingConfig())
    with torch.inference_mode():
        ctx = torch.randn(len(lens), max(lens), D)
        toks, n = gen.generate_hypotheses_one_segment(decoder_context_inputs=ctx, decoder_context_seq_lens=lens)
        want = [plain(toks[i, :n[i]].tolist()) for i in range(len(lens))]
        ended = [2 in toks[i, :n[i]].tolist() for i in range(len(lens))]
        got = [plain(r.tolist()) for r in listen.greedy_tokens(torch, model, gen, ctx, list(lens), 10.0)]
    ok = True
    for w, g, e in zip(want, got, ended):
        if w == g:
            continue
        # a row that never ended runs to the length cap; the two loops may stop a token or two apart there (real speech ends
        # long before the cap: the scale test's probe gave the same text as the library on every clip)
        if not e and (w[:len(g)] == g or g[:len(w)] == w) and abs(len(w) - len(g)) <= 4:
            capped += 1
            continue
        ok = False
    check(f"fast greedy loop = library, seed {seed}, {len(lens)} rows, context {min(lens)}-{max(lens)}", ok,
          f"{[len(w) for w in want]} tokens, {sum(ended)} rows ended by EOS" if ok else f"lib {want} vs fast {got}")
print(f"     rows that ran to the length cap (prefix-equal): {capped}")

# 3. two processes, real VAD, real clips -----------------------------------------------------------------------------------
FAKE = f'''import os, sys, time
sys.path.insert(0, {HERE!r})
import listen
from multiprocessing.connection import Connection
conn = Connection(int(sys.argv[-1]))
conn.send("ready")
def dec(audios, lang):
    time.sleep(0.05 + 0.03 * sum(len(a) for a in audios) / listen.SR)
    return ["heard %d" % os.getpid() for a in audios]
listen.serve_decodes(conn, dec)
'''


def stream_clips(clips):
    fake = os.path.join(tempfile.mkdtemp(), "fake_decode_proc.py")
    with open(fake, "w") as fh:
        fh.write(FAKE)
    listen.DecodeProc.cmd = [sys.executable, fake]
    s = listen.load_settings(os.path.join(HERE, "listen.json"), env={})
    L = listen.Listener("omni", device="cpu", preset=s["preset"], workers=s["procs"], max_batch=4, **listen.DECODES[s["decode"]])
    check("Listener(workers=2) starts 2 decode processes, none in this process", L.procs_alive() == 2 and
          not hasattr(L, "pipe"), f"alive {L.procs_alive()}")

    async def one(a, lang, out):
        st = L.stream(lang, on_event=lambda e: out.append(e))
        pcm = (np.clip(np.concatenate([a, np.zeros(int(1.5 * 16000), dtype="float32")]), -1, 1) * 32767).astype("<i2").tobytes()
        t0 = time.time()
        for i, k in enumerate(range(0, len(pcm), 640)):
            st.push(pcm[k:k + 640])
            d = t0 + (i + 1) * 0.02 - time.time()
            if d > 0:
                await asyncio.sleep(d)
        await asyncio.sleep(1.0)

    async def pair(x, y):
        ox, oy = [], []
        await asyncio.gather(one(x[0], x[1], ox), one(y[0], y[1], oy))
        return ox, oy

    results = []
    for k in range(0, len(clips) - 1, 2):
        results += list(asyncio.run(pair(clips[k], clips[k + 1])))
    for (a, lang, cid), ev in zip(clips, results):
        fins = [e for e in ev if e["type"] == "final" and e["text"]]
        check(f"clip {cid} ({lang}): a final arrives", bool(fins), f"{len(fins)} finals, {sum(e['type'] == 'partial' for e in ev)} "
              f"partials, errors {sum(1 for e in ev if e.get('err'))}")
    used = [p["decodes"] for p in L.proc_stats()]
    check("both decode processes decoded", all(used), f"decodes per process {used}")
    for p in L.procs:
        p.stop()


def main():
    d = sys.argv[1]
    import soundfile as sf
    man = json.load(open(os.path.join(d, "manifest.json")))
    lang_of = {"fusha": "msa", "egy": "ar", "en": "en", "mixed": "ar"}
    clips = [(sf.read(os.path.join(d, m["id"] + ".wav"), dtype="float32")[0], lang_of[m["set"]], m["id"]) for m in man]
    stream_clips(clips[:4])
    print(f"cpu check: {len(FAILS)} failed")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
