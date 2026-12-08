"""Egyptian listening, plan section 2 (8 Dec, owner GO on STT_EGY_PLAN.md): repetition-loop fixes for the Omnilingual greedy decode.

Research copy only. listen.py and the live enara-listen are not changed. evaluate attaches greedy_fix to a Listener in place of
its _greedy, with these options:
  k          token cap per audio second: T = longest prefix + 16 + k * audio s. None keeps listen.py's cap (prefix + 48 + 30/s).
  loop_stop  every 16 tokens, a row whose newest tokens are one block of p <= 32 tokens repeated R >= 4 times (R * p >= 16) is
             ended, and the repeats after the first block are dropped.
  rep        repetition penalty on the tokens of the last 32 steps (1.0 = off), HF style: positive logits / rep, negative * rep.
  comp_every how often the library's compression-ratio stop runs (listen.py: every 250 tokens).
With every option off (k None, loop_stop False, rep 1.0, comp_every 250) the tokens are the same as listen.py's _greedy.
It also records per row: generated tokens, audio seconds and whether a stop fired (L._fix_log).
Word-level detector (after decode, used for the fallback): word_loop(text) / too_fast(text, seconds).
"""
import numpy as np

OFF = dict(k=None, loop_stop=False, rep=1.0, comp_every=250)
VARIANTS = {
    "v0": dict(OFF),                                                    # today's decode
    # k = 25: section 0 measured p99 19.6 and max 27.5 tokens per audio second (base and tuned, egy2 + egy3); +16 tokens slack
    "v1": dict(k=25, loop_stop=True, rep=1.0, comp_every=16),           # cap + loop stop + compression check every 16 tokens
    "v2": dict(k=25, loop_stop=True, rep=1.15, comp_every=16),          # v1 + repetition penalty 1.15
}


def _tail_loop(seq, max_p=32, min_rep=4, min_len=16):
    """seq: list of token ids (newest last). -> (p, R) of the shortest block repeated at the end, or None"""
    n = len(seq)
    for p in range(1, max_p + 1):
        if n < p * min_rep:
            break
        blk = seq[n - p:]
        r = 1
        while n - (r + 1) * p >= 0 and seq[n - (r + 1) * p:n - r * p] == blk:
            r += 1
        if r >= min_rep and r * p >= min_len:
            return p, r
    return None


def word_loop(text, min_rep=4):
    """a run of 1-6 words repeated min_rep or more times in a row -> (words in the run, the block), else None"""
    w = text.split()
    best = None
    for n in range(1, 7):
        i = 0
        while i + n <= len(w):
            g, r, j = w[i:i + n], 1, i + n
            while w[j:j + n] == g:
                r, j = r + 1, j + n
            if r >= min_rep and (best is None or r * n > best[0]):
                best = (r * n, " ".join(g))
            i += max(1, (r - 1) * n) if r > 1 else 1
    return best


def too_fast(text, seconds, wps=5.0):
    return seconds > 0 and len(text.split()) / max(seconds, 1.0) > wps


def greedy_fix(self, batch, audio_s, opt):
    torch = self.torch
    from fairseq2.nn import BatchLayout, IncrementalStateBag
    gen = self.pipe.beam_search_generator
    model = gen.model
    ctx, ctx_lens, _ = model(batch, return_decoder_inputs=True)
    ctx, ctx_lens = ctx[0], list(ctx_lens[0])
    B, dev, dt = ctx.size(0), ctx.device, ctx.dtype
    if opt.get("k") is None:
        T = min(int(model.max_generation_length), int(max(ctx_lens)) + 48 + int(30 * audio_s))
    else:
        T = min(int(model.max_generation_length), int(max(ctx_lens)) + 16 + int(opt["k"] * max(audio_s, 1.0)))
    dec = torch.zeros([B, T, model.model_dim], device=dev, dtype=dt)
    dec[:, :ctx.size(1)] = ctx
    clen = torch.tensor(ctx_lens, device=dev)
    out = torch.full((B, T), gen.pad_idx, dtype=torch.int, device=dev)
    bag = IncrementalStateBag(max_num_steps=T)
    m = int(min(ctx_lens)) - 1
    model.llama_decoder(seqs=dec[:, :m], seqs_layout=BatchLayout.of(dec[:, :m], [m] * B), state_bag=bag)
    bag.increment_step_nr(m)
    eos = torch.zeros(B, dtype=torch.bool, device=dev)
    rep, comp_every, loop_stop = float(opt.get("rep", 1.0)), int(opt.get("comp_every", 250)), bool(opt.get("loop_stop"))
    special = {gen.pad_idx, gen.bos_idx, gen.eos_idx}
    stops = [None] * B
    t = m
    while True:
        x = dec[:, t:t + 1]
        h = model.llama_decoder(seqs=x, seqs_layout=BatchLayout.of(x, [1] * B), state_bag=bag)
        bag.increment_step_nr(1)
        logits = model.final_proj(h).squeeze(1)
        if rep != 1.0 and t > m:
            hist = out[:, max(m, t - 32):t].long()
            valid = (hist != gen.pad_idx) & (hist != gen.bos_idx) & (hist != gen.eos_idx)
            lg = logits.float()
            got = lg.gather(1, hist)
            pen = torch.where(got > 0, got / rep, got * rep)
            lg = lg.scatter(1, hist, torch.where(valid, pen, got))
            logits = lg
        tok = logits.argmax(-1).int()
        tok = torch.where(eos, torch.full_like(tok, gen.eos_idx), tok)
        waiting = t < clen - 1
        tok = torch.where(waiting, torch.full_like(tok, gen.pad_idx), tok)
        out[:, t] = tok
        eos = tok == gen.eos_idx
        emb = model.embed_text(tok.unsqueeze(1), dtype=dt).to(dt).squeeze(1)
        dec[:, t + 1] = torch.where(waiting.unsqueeze(1), dec[:, t + 1], emb)
        if t % comp_every == 0 and t > m:
            cw = gen.config.compression_window
            cpu = out[:, max(0, t - cw):t].cpu().numpy()
            r = torch.tensor([gen.compression_ratio(np.array_str(cpu[i]).replace("\n", "")) for i in range(B)], device=dev)
            hit = (r > gen.config.compression_threshold) & (t > clen + cw)
            for i in torch.nonzero(hit & ~eos).flatten().tolist():
                stops[i] = stops[i] or "compression"
            eos = eos | hit
        if loop_stop and (t - m) % 16 == 0 and t > m:
            tail = out[:, max(m, t - 160):t + 1].cpu().tolist()
            done = eos.cpu().tolist()
            for i in range(B):
                if done[i]:
                    continue
                seq = [v for v in tail[i] if v not in special]
                hit = _tail_loop(seq)
                if hit:
                    p, r = hit
                    # drop the repeats after the first block: blank the last (r - 1) * p real tokens of this row
                    row = out[i, :t + 1]
                    idx = torch.nonzero((row != gen.pad_idx) & (row != gen.bos_idx) & (row != gen.eos_idx)).flatten()
                    row[idx[-(r - 1) * p:]] = gen.pad_idx
                    eos[i] = True
                    stops[i] = f"loop p{p}x{r}"
        t += 1
        if t >= T - 4 or ((t - m) % 8 == 0 and bool(eos.all())):
            if t >= T - 4:
                for i in torch.nonzero(~eos).flatten().tolist():
                    stops[i] = stops[i] or "cap"
            break
    valid = (out != gen.pad_idx) & (out != gen.bos_idx) & (out != gen.eos_idx)
    texts = []
    log = self.__dict__.setdefault("_fix_log", [])
    for i in range(B):
        texts.append(self.pipe.token_decoder(out[i][valid[i]].to(torch.int64)))
        log.append({"tokens": int(valid[i].sum()), "audio_s": round(float(audio_s), 2), "stop": stops[i]})
    return texts


def attach(listener, variant):
    import types
    opt = VARIANTS[variant] if isinstance(variant, str) else variant
    listener._greedy = types.MethodType(lambda self, batch, audio_s: greedy_fix(self, batch, audio_s, opt), listener)
    listener._fix_opt = opt
    return listener
