"""Omnilingual decode with a fixed KV cache and one CUDA graph per batch bucket (7 Dec, owner GO).

Today's decode (the library's beam search with beam 1) runs about 200 small GPU launches per token from Python, with a KV cache
that grows every 16 tokens, so the GPU waits on the CPU. Here:
- the audio prefix (the decoder's context) is prefilled by fairseq2's own decoder, exactly as today, and its K/V copied into a
  fixed cache [bucket, T_MAX, heads, head_dim] per layer;
- each new token is ONE graph replay: the same fairseq2 modules (norms, projections, FFN, residuals, final projection, text
  embedding), the same rotary formula, attention over the fixed cache with the not-yet-written positions masked out, and the same
  greedy bookkeeping as the library's loop (float32 scores, log-softmax, top-1, ended rows stay ended, rows whose own context is
  longer get no token yet);
- the host checks "all ended?" every 8 tokens, and runs the library's runaway-repeat check (compression ratio) every 250.
A request that does not fit the fixed cache, or that would run past it, is decoded the old way. use_graphs=False runs the same step
eagerly (CPU checks).
"""
import numpy as np
import torch
import torch.nn.functional as F

BUCKETS = (1, 2, 4, 8)
T_MAX = 2048
CHECK_EVERY = 8


class GraphDecoder:
    def __init__(self, model, gen, device, dtype, t_max=T_MAX, buckets=BUCKETS, use_graphs=True):
        self.m, self.gen, self.dev, self.dt = model, gen, torch.device(device), dtype
        self.T, self.buckets, self.use_graphs = t_max, tuple(buckets), use_graphs
        dec = model.llama_decoder
        self.layers = list(dec.layers)
        a0 = self.layers[0].self_attn
        self.H, self.hd = a0.num_heads, a0.head_dim
        self.Hkv = getattr(a0, "num_key_value_heads", self.H)
        self.groups = getattr(a0, "num_query_groups", 1)
        self.pos_enc = a0.pos_encoder
        D, B = model.model_dim, max(self.buckets)
        with torch.inference_mode():
            z = dict(device=self.dev, dtype=dtype)
            self.K = [torch.zeros(B, self.T, self.Hkv, self.hd, **z) for _ in self.layers]
            self.V = [torch.zeros(B, self.T, self.Hkv, self.hd, **z) for _ in self.layers]
            self.dec = torch.zeros(B, self.T + 1, D, **z)
            self.out = torch.full((B, self.T), gen.pad_idx, dtype=torch.int, device=self.dev)
            self.scores = torch.zeros(B, dtype=torch.float, device=self.dev)
            self.eos = torch.zeros(B, dtype=torch.bool, device=self.dev)
            self.clen = torch.zeros(B, dtype=torch.long, device=self.dev)
            self.pos = torch.zeros(1, dtype=torch.long, device=self.dev)
            self.keys = torch.arange(self.T, device=self.dev)
        self.graphs = {}
        self.cap_ok = False

    # ------------------------------------------------------------------------------------------------ one token
    def _rope(self, x, cf):  # x (b, 1, H, hd); cf (1, hd/2) complex: fairseq2 RotaryEncoder.forward, incremental, unpadded
        c = torch.view_as_complex(x.unflatten(-1, (-1, 2)).float())
        return torch.view_as_real(c * cf.view(1, 1, 1, -1)).flatten(-2).type_as(x)

    def _step(self, b):
        m, gen, pos = self.m, self.gen, self.pos
        x = self.dec[:b].index_select(1, pos)  # (b, 1, D): the input at position t
        cf = torch.view_as_complex(self.pos_enc.freqs).index_select(0, pos + 1)  # step t -> table row t + 1
        mask = torch.where(self.keys <= pos, 0.0, float("-inf")).to(self.dt).view(1, 1, 1, self.T)
        for i, layer in enumerate(self.layers):
            att = layer.self_attn
            res = x
            h = layer.self_attn_layer_norm(x)
            q = att.q_proj(h).unflatten(-1, (-1, self.hd))
            k = att.k_proj(h).unflatten(-1, (-1, self.hd))
            v = att.v_proj(h).unflatten(-1, (-1, self.hd))
            if att.q_norm is not None:
                q = att.q_norm(q)
            if att.k_norm is not None:
                k = att.k_norm(k)
            q, k = self._rope(q, cf), self._rope(k, cf)
            Kc, Vc = self.K[i][:b], self.V[i][:b]
            Kc.index_copy_(1, pos, k)
            Vc.index_copy_(1, pos, v)
            kk, vv = Kc, Vc
            if self.groups > 1:
                kk = kk.repeat_interleave(self.groups, dim=-2)
                vv = vv.repeat_interleave(self.groups, dim=-2)
            o = F.scaled_dot_product_attention(q.transpose(-2, -3), kk.transpose(-2, -3), vv.transpose(-2, -3), attn_mask=mask)
            o = att.output_proj(o.transpose(-2, -3).flatten(-2, -1))
            if layer.self_attn_dropout is not None:
                o = layer.self_attn_dropout(o)
            x = layer.self_attn_residual(o, res)
            x = layer._forward_ffn(x)
        d = m.llama_decoder
        if d.layer_norm is not None:
            x = d.layer_norm(x)
        if getattr(d, "dropout", None) is not None:
            x = d.dropout(x)
        lp = F.log_softmax(m.final_proj(x).squeeze(1), dim=-1)  # (b, V)
        # the library's beam step with beam 1
        eos, scores = self.eos[:b], self.scores[:b]
        cand = scores.unsqueeze(1) + lp
        ended = eos.unsqueeze(1)
        col = torch.arange(cand.size(1), device=cand.device).unsqueeze(0) == gen.eos_idx
        cand = torch.where(ended, torch.where(col, scores.unsqueeze(1), float("-inf")), cand)
        top, idx = cand.topk(k=1, dim=-1, sorted=True)
        new_scores = torch.where(eos, scores, top.view(-1))
        tok = idx.view(-1).int()
        waiting = pos < self.clen[:b] - 1
        tok = torch.where(waiting, torch.full_like(tok, gen.pad_idx), tok)
        new_scores = torch.where(waiting, torch.zeros_like(new_scores), new_scores)
        tok = torch.where(eos, torch.full_like(tok, gen.eos_idx), tok)
        self.out[:b].index_copy_(1, pos, tok.unsqueeze(1))
        scores.copy_(new_scores)
        eos.copy_(tok == gen.eos_idx)
        emb = m.embed_text(tok.unsqueeze(1), dtype=self.dt).to(self.dt)  # (b, 1, D)
        nxt = self.dec[:b].index_select(1, pos + 1)
        self.dec[:b].index_copy_(1, pos + 1, torch.where(waiting.view(-1, 1, 1), nxt, emb))
        pos.add_(1)

    def capture(self):
        """At boot, on the worker thread: one graph per bucket, sharing one memory pool."""
        if not self.use_graphs:
            return
        pool = None
        with torch.inference_mode():
            for b in self.buckets:
                s = torch.cuda.Stream()
                s.wait_stream(torch.cuda.current_stream())
                with torch.cuda.stream(s):
                    for _ in range(3):
                        self.pos.zero_()
                        self._step(b)
                torch.cuda.current_stream().wait_stream(s)
                g = torch.cuda.CUDAGraph()
                self.pos.zero_()
                with torch.cuda.graph(g, pool=pool):
                    self._step(b)
                pool = g.pool()
                self.graphs[b] = g
            torch.cuda.synchronize()

    # ------------------------------------------------------------------------------------------------ one batch
    def fits(self, ctx_lens, audio_s, n):
        return n <= max(self.buckets) and max(ctx_lens) + 48 + int(30 * audio_s) <= self.T - 8

    def decode(self, ctx, ctx_lens):
        """ctx: (B, S, D) decoder context from the model; returns (tokens list per row) or None (run past the fixed cache)."""
        from fairseq2.models.transformer import AttentionState
        from fairseq2.nn import BatchLayout, IncrementalStateBag
        gen, B = self.gen, ctx.size(0)
        b = next(x for x in self.buckets if x >= B)
        m = int(min(ctx_lens)) - 1
        # prefill: fairseq2's own decoder over the shortest context, as the library does, then its K/V into the fixed cache
        bag = IncrementalStateBag(max_num_steps=self.T)
        self.m.llama_decoder(seqs=ctx[:, :m], seqs_layout=BatchLayout.of(ctx[:, :m], [m] * B), state_bag=bag)
        for i, layer in enumerate(self.layers):
            k, v = bag.maybe_get_state(layer.self_attn, AttentionState).get()
            self.K[i][:B, :m].copy_(k)
            self.V[i][:B, :m].copy_(v)
        del bag
        self.dec[:b].zero_()
        self.dec[:B, :ctx.size(1)].copy_(ctx)
        self.out[:b].fill_(gen.pad_idx)
        self.scores[:b].zero_()
        self.eos[:b].zero_()
        self.eos[B:b].fill_(True)  # rows that only fill the bucket: ended from the start
        self.clen[:B].copy_(torch.tensor(ctx_lens, device=self.dev))
        self.clen[B:b].zero_()
        self.pos.fill_(m)
        t = m
        cw, thr = gen.config.compression_window, gen.config.compression_threshold
        while True:
            if self.use_graphs:
                self.graphs[b].replay()
            else:
                self._step(b)
            if t % 250 == 0:  # the library's runaway-repeat stop, same place in the loop
                cpu = self.out[:b, t - cw:t].cpu().numpy()
                r = torch.tensor([gen.compression_ratio(np.array_str(cpu[i]).replace("\n", "")) for i in range(b)],
                                 device=self.dev)
                self.eos[:b] |= (r > thr) & (t > self.clen[:b] + cw)
            t += 1
            if (t - m) % CHECK_EVERY == 0 and bool(self.eos[:b].all()):
                break
            if t - 1 == self.T - 4:  # the library stops after this step (max_generation_length - 4)
                if self.cap_ok:  # checks only: the library's model has max_generation_length == T here
                    break
                return None  # on the card the library would go on (8192): decode this one the old way
        out = self.out[:B, :t]
        valid = (out != gen.pad_idx) & (out != gen.bos_idx) & (out != gen.eos_idx)
        return [out[i][valid[i]].to(torch.int64) for i in range(B)]
