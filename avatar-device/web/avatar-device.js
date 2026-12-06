/* ENARA avatar on the student's device (Method 2).
 *
 * The real teacher clips play as ordinary video (clip graph: listen loop, a gesture clip per sentence, back to
 * listen). On top, WebGL 2D draws a mouth shape and a brow shape that were pre-rendered once per teacher by the live
 * renderer, placed on every clip frame with that frame's 2D face transform. No 3D, no model on the device: the mouth
 * comes from the sentence audio (a tiny audio -> shape table learned from the server renderer), the brows from the
 * brain's per-sentence emotion tag, questions and stressed words.
 *
 * new AvatarDevice(canvas, baseUrl).load() -> then .speak({audio: ArrayBuffer, gesture, emotion, text})
 */
(function (root) {
  "use strict";

  const VS = `attribute vec2 p; attribute vec2 uv; varying vec2 v; uniform vec2 sz;
    void main(){ v = uv; gl_Position = vec4(p.x / sz.x * 2.0 - 1.0, 1.0 - p.y / sz.y * 2.0, 0.0, 1.0); }`;
  const FS_VIDEO = `precision mediump float; varying vec2 v; uniform sampler2D a; uniform sampler2D b; uniform float x;
    void main(){ gl_FragColor = vec4(mix(texture2D(b, v).rgb, texture2D(a, v).rgb, x), 1.0); }`;
  // a patch: weighted mix of up to 3 atlas cells, the shared feather mask as alpha, the frame's colour gain
  const FS_PATCH = `precision mediump float; varying vec2 v; uniform sampler2D at; uniform sampler2D mk;
    uniform vec4 c0; uniform vec4 c1; uniform vec4 c2; uniform vec3 w; uniform vec3 gain; uniform float alpha;
    void main(){
      vec3 col = w.x * texture2D(at, c0.xy + v * c0.zw).rgb + w.y * texture2D(at, c1.xy + v * c1.zw).rgb
               + w.z * texture2D(at, c2.xy + v * c2.zw).rgb;
      gl_FragColor = vec4(col * gain, texture2D(mk, v).r * alpha);
    }`;

  // ---- audio -> mouth shape weights (the same features as tools/shapes.py) ----
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
  }

  function features(pcm, M) {  // pcm: Float32Array at M.sr; one row per video frame (hop), log-mel + log-energy
    const nfr = Math.ceil(pcm.length / M.hop), win = M.win, nb = M.mel.length, F = [];
    const hann = new Float32Array(win);
    for (let i = 0; i < win; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / win);
    const re = new Float64Array(win), im = new Float64Array(win), pw = new Float64Array(win / 2 + 1);
    for (let f = 0; f < nfr; f++) {
      const c = f * M.hop + M.hop / 2 - win / 2;
      let e = 0;
      for (let i = 0; i < win; i++) {
        const s = c + i >= 0 && c + i < pcm.length ? pcm[c + i] : 0;
        re[i] = s * hann[i]; im[i] = 0; e += s * s;
      }
      fft(re, im);
      for (let k = 0; k <= win / 2; k++) pw[k] = re[k] * re[k] + im[k] * im[k];
      const row = new Float32Array(nb + 1);
      for (let b = 0; b < nb; b++) {
        const [k0, ws] = M.mel[b];
        let s = 0;
        for (let j = 0; j < ws.length; j++) s += ws[j] * pw[k0 + j];
        row[b] = Math.log10(s + 1e-8);
      }
      row[nb] = Math.log10(e / win + 1e-8);
      F.push(row);
    }
    return F;
  }

  function mouthTrack(pcm, M) {  // -> per frame: Float32Array(K) shape probabilities, and loudness
    const F = features(pcm, M), d = F[0] ? F[0].length : 0, C = M.ctx, K = M.b2.length, H = M.b1.length;
    const out = [], loud = [];
    const x = new Float32Array(d * (2 * C + 1)), h = new Float32Array(H);
    for (let t = 0; t < F.length; t++) {
      for (let o = -C; o <= C; o++) {
        const r = F[Math.min(F.length - 1, Math.max(0, t + o + M.lag))];
        for (let j = 0; j < d; j++) x[(o + C) * d + j] = (r[j] - M.mu[j]) / M.sd[j];
      }
      for (let i = 0; i < H; i++) {
        let s = M.b1[i]; const w = M.W1[i];
        for (let j = 0; j < x.length; j++) s += w[j] * x[j];
        h[i] = s > 0 ? s : 0;
      }
      const z = new Float32Array(K); let mx = -1e9;
      for (let k = 0; k < K; k++) {
        let s = M.b2[k]; const w = M.W2[k];
        for (let i = 0; i < H; i++) s += w[i] * h[i];
        z[k] = s; if (s > mx) mx = s;
      }
      let tot = 0;
      for (let k = 0; k < K; k++) { z[k] = Math.exp(z[k] - mx); tot += z[k]; }
      for (let k = 0; k < K; k++) z[k] /= tot;
      out.push(z);
      loud.push(F[t][d - 1]);
    }
    // smooth in time (attack fast, release slower): no popping between shapes
    const sm = [], a = M.smooth || 0.55;
    let prev = null;
    for (const z of out) {
      const s = prev ? z.map((v, k) => a * v + (1 - a) * prev[k]) : z;
      sm.push(s); prev = s;
    }
    return { p: sm, loud };
  }

  // ---- brows: the brain's emotion tag -> brow shape weights ----
  const EMO = {  // weights on [raised, happy, focused, warm]; neutral is the clip's own brows
    calm: [0, 0, 0, 0], happy: [0, 0.8, 0, 0], excited: [0.45, 0.7, 0, 0], warm: [0, 0, 0, 0.75],
    curious: [0.6, 0, 0, 0], focused: [0, 0, 0.6, 0], neutral: [0, 0, 0, 0],
  };

  function browTrack(sent, nfr, loud) {  // per frame [raised, happy, focused, warm]
    const base = EMO[sent.emotion] || EMO.calm;
    const q = /[?؟]\s*$/.test(sent.text || "");
    const tr = [];
    // stressed words: loud onsets well above this sentence's level
    const L = loud.filter((v) => v > -4.5);
    const mu = L.reduce((s, v) => s + v, 0) / Math.max(1, L.length);
    const sd = Math.sqrt(L.reduce((s, v) => s + (v - mu) * (v - mu), 0) / Math.max(1, L.length)) || 1;
    const pulse = new Float32Array(nfr);
    let last = -99;
    for (let t = 2; t < nfr; t++) {
      if (loud[t] > mu + 1.1 * sd && loud[t] - loud[t - 2] > 0.35 && t - last > 12) {
        last = t;
        for (let j = 0; j < 9 && t + j < nfr; j++) pulse[t + j] = Math.max(pulse[t + j], 0.28 * Math.sin(Math.PI * j / 8));
      }
    }
    for (let t = 0; t < nfr; t++) {
      const qr = q && t > 0.55 * nfr ? 0.35 * Math.min(1, (t - 0.55 * nfr) / 8) : 0;
      tr.push([Math.min(1, base[0] + qr + pulse[t]), base[1], base[2], base[3]]);
    }
    return tr;
  }

  class AvatarDevice {
    constructor(canvas, base) {
      this.cv = canvas; this.base = base.replace(/\/?$/, "/");
      this.stats = { renders: 0, gaps: [], t0: 0, last: 0, upl: 0 };
      this.mouthW = null; this.browW = [0, 0, 0, 0]; this.mouthA = 0;
      this.queue = []; this.sent = null;
    }

    async load(opts = {}) {
      const r = await fetch(this.base + "manifest.json");
      this.m = await r.json();
      const m = this.m;
      // "dom" (phones): the clips play in ordinary <video> elements, a small transparent canvas over the face draws only
      // the mouth and brows. "gl": one canvas draws everything (used to record the page's output as a single video).
      this.dom = (opts.mode || "dom") === "dom";
      this.off = [0, 0];
      if (this.dom) {
        const box = this._faceBox();
        this.off = [box[0], box[1]];
        this.cv.width = box[2]; this.cv.height = box[3];
        const c = this.wrap = this.cv.parentElement;
        Object.assign(c.style, { position: "relative", width: "100%", maxWidth: m.w + "px", aspectRatio: `${m.w} / ${m.h}`,
                                 overflow: "hidden", display: "block" });
        Object.assign(this.cv.style, { position: "absolute", zIndex: 3, left: (100 * box[0] / m.w) + "%",
                                       top: (100 * box[1] / m.h) + "%", width: (100 * box[2] / m.w) + "%",
                                       height: (100 * box[3] / m.h) + "%", maxWidth: "none", pointerEvents: "none" });
      } else { this.cv.width = m.w; this.cv.height = m.h; }
      const gl = this.gl = this.cv.getContext("webgl", { alpha: this.dom, antialias: false, premultipliedAlpha: this.dom,
                                                          preserveDrawingBuffer: !!opts.preserve });
      if (!gl) throw new Error("no WebGL");
      this.pv = this._prog(VS, FS_VIDEO); this.pp = this._prog(VS, FS_PATCH);
      this.buf = gl.createBuffer();
      this.vtex = [this._tex(), this._tex()];
      const img = async (u) => { const i = new Image(); i.src = this.base + u; await i.decode(); return i; };
      const [ma, mm, ba, bm] = await Promise.all([img(m.mouth.atlas), img(m.mouth.mask), img(m.brow.atlas), img(m.brow.mask)]);
      this.tMA = this._tex(ma); this.tMM = this._tex(mm); this.tBA = this._tex(ba); this.tBM = this._tex(bm);
      this.v = {};
      await Promise.all(m.order.map((name) => new Promise((ok, bad) => {
        const v = document.createElement("video");
        v.muted = true; v.playsInline = true; v.preload = "auto"; v.crossOrigin = "anonymous";
        v.setAttribute("playsinline", ""); v.setAttribute("muted", "");
        if (this.dom) {
          Object.assign(v.style, { position: "absolute", left: 0, top: 0, width: "100%", height: "100%",
                                   opacity: name === "listen" ? 1 : 0, zIndex: name === "listen" ? 2 : 1 });
          this.wrap.insertBefore(v, this.cv);
        }
        v.loop = name === "listen";
        v.src = this.base + m.clips[name].url;
        v.addEventListener("loadeddata", () => ok(), { once: true });
        v.addEventListener("error", () => bad(new Error("clip " + name)), { once: true });
        v.load();
        this.v[name] = v;
      })));
      this.ac = opts.audioContext || new (root.AudioContext || root.webkitAudioContext)();
      this.out = opts.audioOut || this.ac.destination;
      this.cur = "listen"; this.prev = null; this.xf = 1;
      await this.v.listen.play();
      this._loop();
      return this;
    }

    _faceBox() {  // the box (device px) every mouth / brow placement of every clip frame falls in, plus a margin
      const m = this.m; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const name of m.order) for (const g of m.geom[name]) for (const P of [m.mouth, m.brow]) {
        const [x, y, w, h] = P.rect;
        for (const [u, v] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
          const px = g[0] * u + g[1] * v + g[2], py = g[3] * u + g[4] * v + g[5];
          x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py);
        }
      }
      x0 = Math.max(0, Math.floor(x0 - 4)); y0 = Math.max(0, Math.floor(y0 - 4));
      return [x0, y0, Math.min(m.w, Math.ceil(x1 + 4)) - x0, Math.min(m.h, Math.ceil(y1 + 4)) - y0];
    }

    _prog(vs, fs) {
      const gl = this.gl, p = gl.createProgram();
      for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        gl.attachShader(p, sh);
      }
      gl.linkProgram(p);
      return p;
    }

    _tex(src) {
      const gl = this.gl, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
                            [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      if (src) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      return t;
    }

    // ---- clip graph ----
    _switch(name) {
      if (name === this.cur) { this.v[name].currentTime = 0; return; }
      const atPose = this.cur === "listen" ? this._frame(this.v.listen) % this.m.clips.listen.n < 1 : this.v[this.cur].ended;
      this.prev = this.cur; this.cur = name; this.xf = atPose ? 1 : 0;
      const v = this.v[name];
      if (this.dom) this._layers();
      v.currentTime = 0; v.play().catch(() => {});
      this._sched && this._sched();
    }

    _frame(v) { return Math.round((v._mt != null ? v._mt : v.currentTime) * this.m.fps); }

    // ---- speech ----
    async speak(s) {
      const pcm16 = await this._pcm16(s.audio);
      const buf = await this.ac.decodeAudioData(s.audio.slice(0));
      const mt = mouthTrack(pcm16, this.m.model);
      const sent = { ...s, buf, mouth: mt.p, brow: browTrack(s, mt.p.length, mt.loud), n: mt.p.length };
      const now = this.ac.currentTime;
      const startAt = Math.max(now + 0.03, s.at || 0, this.sent && this.sent.end > now ? this.sent.end + 0.05 : 0);
      sent.start = startAt; sent.end = startAt + buf.duration;
      const src = this.ac.createBufferSource(); src.buffer = buf; src.connect(this.out); src.start(startAt);
      const g = this.m.clips[s.gesture] ? s.gesture : "explain";
      const delay = Math.max(0, (startAt - now) * 1000);
      setTimeout(() => { this._switch(g); this.sent = sent; }, delay);
      if (!this.sent) this.sent = sent;
      return sent;
    }

    async _pcm16(ab) {
      const sr = this.m.model.sr;
      const tmp = new (root.OfflineAudioContext || root.webkitOfflineAudioContext)(1, sr, sr);
      const b = await tmp.decodeAudioData(ab.slice(0));
      if (b.sampleRate === sr) return b.getChannelData(0);
      const o = new (root.OfflineAudioContext || root.webkitOfflineAudioContext)(1, Math.ceil(b.duration * sr), sr);
      const n = o.createBufferSource(); n.buffer = b; n.connect(o.destination); n.start();
      return (await o.startRendering()).getChannelData(0);
    }

    _faceState() {  // mouth weights (top 3), mouth alpha, brow weights; smoothed
      const s = this.sent, K = this.m.mouth.k;
      let p = null, bw = [0, 0, 0, 0], speaking = false;
      if (s) {
        const t = this.ac.currentTime - s.start - (this.ac.outputLatency || this.ac.baseLatency || 0);
        const f = Math.floor(t * this.m.fps);
        if (t >= -0.05 && f < s.n + 3) {
          speaking = true;
          const fi = Math.max(0, Math.min(s.n - 1, f)), fr = t * this.m.fps - f;
          const a = s.mouth[fi], b = s.mouth[Math.min(s.n - 1, fi + 1)];
          p = a.map((v, k) => v * (1 - fr) + b[k] * fr);
          bw = s.brow[fi];
        }
      }
      if (!p) { p = new Float32Array(K); p[this.m.mouth.rest] = 1; }
      this.mouthW = this.mouthW ? this.mouthW.map((v, k) => v + (p[k] - v) * 0.7) : Array.from(p);
      this.mouthA += ((speaking ? 1 : 0) - this.mouthA) * (speaking ? 0.6 : 0.25);
      this.browW = this.browW.map((v, k) => v + (bw[k] - v) * 0.22);  // ~0.2 s ease, no popping
      return speaking;
    }

    // ---- render, once per new video frame ----
    _loop() {
      const tick = (now, meta) => {
        const v = this.v[this.cur];
        const key = this.cur + ":" + (meta ? meta.mediaTime : v.currentTime);
        if (meta) v._mt = meta.mediaTime;
        this._draw();
        const t = performance.now();
        if (key === this._lastKey) { this._sched(); return; }  // the same frame again: not a new delivered frame
        this._lastKey = key;
        if (this.stats.last) this.stats.gaps.push(t - this.stats.last);
        this.stats.last = t; this.stats.renders++;
        this._sched();
      };
      this._sched = () => {
        const v = this.v[this.cur];
        if (v.requestVideoFrameCallback) {
          if (this._pending === v) return;
          this._pending = v;
          v.requestVideoFrameCallback((n, meta) => {
            if (this._pending === v) this._pending = null;
            if (v === this.v[this.cur]) tick(n, meta); else this._sched();
          });
        } else requestAnimationFrame((n) => tick(n));
      };
      // a gesture clip that ended (or a stopped callback chain) must never freeze the page
      setInterval(() => {
        const v = this.v[this.cur];
        if (this.cur !== "listen" && (v.ended || this._frame(v) >= this.m.clips[this.cur].n - 1)) {
          this.v.listen.currentTime = 0; this.v.listen.play().catch(() => {});
          this.prev = this.cur; this.cur = "listen"; this.xf = 1; this._pending = null;
          if (this.dom) this._layers();
          this._sched();
        }
      }, 40);
      this._sched();
    }

    _layers() {  // DOM mode: the current clip on top (fading in over 4 frames when not at the shared pose)
      for (const [k, v] of Object.entries(this.v)) {
        const top = k === this.cur, under = k === this.prev && this.xf < 1;
        v.style.zIndex = top ? 2 : 1;
        v.style.opacity = top ? Math.max(0.001, this.xf) : under ? 1 : 0;
      }
    }

    _draw() {
      const gl = this.gl, m = this.m, name = this.cur, v = this.v[name];
      const n = m.clips[name].n, fi = Math.min(n - 1, Math.max(0, this._frame(v) % n));
      if (this.dom) {
        gl.viewport(0, 0, this.cv.width, this.cv.height);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        if (this.xf < 1) { this.xf = Math.min(1, this.xf + 0.25); this._layers(); }
        if (this.xf >= 1 && this.prev) { if (this.prev !== "listen") this.v[this.prev].pause(); this.prev = null; this._layers(); }
        return this._face(name, fi);
      }
      gl.viewport(0, 0, m.w, m.h);
      gl.disable(gl.BLEND);
      gl.useProgram(this.pv);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.vtex[0]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v);
      this.xf = Math.min(1, this.xf + 0.25);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.vtex[1]);
      if (this.xf < 1 && this.prev) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.v[this.prev]);
      gl.uniform1i(gl.getUniformLocation(this.pv, "a"), 0); gl.uniform1i(gl.getUniformLocation(this.pv, "b"), 1);
      gl.uniform1f(gl.getUniformLocation(this.pv, "x"), this.xf < 1 && this.prev ? this.xf : 1);
      this._quad(this.pv, [0, 0, m.w, 0, 0, m.h, m.w, m.h], [0, 0, 1, 0, 0, 1, 1, 1]);
      if (this.xf >= 1 && this.prev && this.prev !== "listen") { this.v[this.prev].pause(); this.prev = null; }
      this._face(name, fi);
    }

    _face(name, fi) {
      const gl = this.gl, m = this.m;
      this._faceState();
      const g = m.geom[name][fi];  // [a, b, c, d, e, f, gr, gg, gb, keep]: shape space -> this frame
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      // mouth: the top 3 shapes, renormalised
      const idx = this.mouthW.map((w, k) => [w, k]).sort((a, b) => b[0] - a[0]).slice(0, 3);
      const tot = idx.reduce((s, x) => s + x[0], 0) || 1;
      const ma = this.mouthA * g[9];
      if (ma > 0.01) this._patch(m.mouth, this.tMA, this.tMM, idx.map((x) => x[1]), idx.map((x) => x[0] / tot), g, ma);
      // brows: the non-neutral shapes over the clip's own brows, as strong as the emotion
      const bs = this.browW.reduce((s, x) => s + x, 0);
      if (bs > 0.02) {
        const bi = this.browW.map((w, k) => [w, k + 1]).sort((a, b) => b[0] - a[0]).slice(0, 3);
        const bt = bi.reduce((s, x) => s + x[0], 0) || 1;
        this._patch(m.brow, this.tBA, this.tBM, bi.map((x) => x[1]), bi.map((x) => x[0] / bt), g, Math.min(1, bs) * g[9]);
      }
    }

    _patch(P, ta, tm, cells, ws, g, alpha) {
      const gl = this.gl, p = this.pp, [x, y, w, h] = P.rect;
      const T = (u, v) => [g[0] * u + g[1] * v + g[2], g[3] * u + g[4] * v + g[5]];
      gl.useProgram(p);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, ta);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, tm);
      gl.uniform1i(gl.getUniformLocation(p, "at"), 2); gl.uniform1i(gl.getUniformLocation(p, "mk"), 3);
      const cols = P.cols, rows = Math.ceil(P.k / cols);
      ["c0", "c1", "c2"].forEach((u, i) => {
        const c = cells[i] != null ? cells[i] : cells[0];
        gl.uniform4f(gl.getUniformLocation(p, u), (c % cols) / cols, Math.floor(c / cols) / rows, 1 / cols, 1 / rows);
      });
      gl.uniform3f(gl.getUniformLocation(p, "w"), ws[0] || 0, ws[1] || 0, ws[2] || 0);
      gl.uniform3f(gl.getUniformLocation(p, "gain"), g[6], g[7], g[8]);
      gl.uniform1f(gl.getUniformLocation(p, "alpha"), alpha);
      this._quad(p, [...T(x, y), ...T(x + w, y), ...T(x, y + h), ...T(x + w, y + h)], [0, 0, 1, 0, 0, 1, 1, 1]);
    }

    _quad(p, pos, uv) {
      const gl = this.gl, d = new Float32Array(16);
      for (let i = 0; i < 4; i++) { d[i * 4] = pos[i * 2] - this.off[0]; d[i * 4 + 1] = pos[i * 2 + 1] - this.off[1]; d[i * 4 + 2] = uv[i * 2]; d[i * 4 + 3] = uv[i * 2 + 1]; }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
      gl.bufferData(gl.ARRAY_BUFFER, d, gl.STREAM_DRAW);
      const lp = gl.getAttribLocation(p, "p"), lu = gl.getAttribLocation(p, "uv");
      gl.enableVertexAttribArray(lp); gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(lu); gl.vertexAttribPointer(lu, 2, gl.FLOAT, false, 16, 8);
      gl.uniform2f(gl.getUniformLocation(p, "sz"), this.cv.width, this.cv.height);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  AvatarDevice.mouthTrack = mouthTrack;
  root.AvatarDevice = AvatarDevice;
})(typeof window !== "undefined" ? window : globalThis);
