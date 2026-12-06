/* ENARA avatar on the student's device (Method 2), v2: pose-matched shapes, ratio transfer.
 *
 * The real teacher clips (as today's renderer draws them on silence) play as ordinary <video>. Two small canvases over
 * the face change only what the renderer would change: per clip frame, the shapes pre-rendered ON that head pose
 * (lower face: 16 mouth shapes; upper face: 5 expressions) are turned into a ratio shape / neutral and multiplied onto
 * the frame by the browser compositor (mix-blend-mode multiply for darker, color-dodge for brighter). The clip's own
 * skin, light and edges stay; nothing is pasted. No 3D, no model run per frame.
 *
 * new AvatarDevice(canvas, baseUrl).load({audioContext, audioOut}) -> .speak({audio, gesture, emotion, text, at})
 */
(function (root) {
  "use strict";

  const VS = `attribute vec2 p; attribute vec2 uv; varying vec2 v; uniform vec2 sz;
    void main(){ v = uv; gl_Position = vec4(p.x / sz.x * 2.0 - 1.0, 1.0 - p.y / sz.y * 2.0, 0.0, 1.0); }`;
  const FS = `#ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    varying vec2 v; uniform sampler2D at; uniform sampler2D mk;
    uniform vec2 cell; uniform float row; uniform vec3 idx; uniform vec3 w; uniform float amt; uniform float mode;
    vec3 tx(float c){ return texture2D(at, vec2((c + clamp(v.x, 0.004, 0.996)) * cell.x, (row + clamp(v.y, 0.004, 0.996)) * cell.y)).rgb + 0.035; }
    void main(){
      vec3 n = tx(0.0);
      vec3 lr = w.x * log(tx(idx.x) / n) + w.y * log(tx(idx.y) / n) + w.z * log(tx(idx.z) / n);
      vec3 r = exp(clamp(lr * texture2D(mk, v).r * amt, -1.8, 1.3));
      gl_FragColor = mode < 0.5 ? vec4(min(r, vec3(1.0)), 1.0) : vec4(vec3(1.0) - vec3(1.0) / max(r, vec3(1.0)), 1.0);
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


  // ---- upper face: the brain's emotion tag -> expression weights (small, natural amplitude) ----
  // order of the pack's expressions: enc (warm smile), praise (happy), curious (raised), focus, empathy
  const EMO = {
    calm: [0, 0, 0, 0, 0], neutral: [0, 0, 0, 0, 0], happy: [0.25, 0.45, 0, 0, 0], excited: [0, 0.45, 0.3, 0, 0],
    warm: [0.55, 0, 0, 0, 0], curious: [0, 0, 0.5, 0, 0], focused: [0, 0, 0, 0.45, 0],
  };

  function exprTrack(sent, nfr, loud) {
    const base = EMO[sent.emotion] || EMO.calm;
    const q = /[?؟]\s*$/.test(sent.text || "");
    const L = loud.filter((v) => v > -4.5);
    const mu = L.reduce((s, v) => s + v, 0) / Math.max(1, L.length);
    const sd = Math.sqrt(L.reduce((s, v) => s + (v - mu) * (v - mu), 0) / Math.max(1, L.length)) || 1;
    const pulse = new Float32Array(nfr);
    let last = -99;
    for (let t = 2; t < nfr; t++) {  // stressed words: a small brow lift
      if (loud[t] > mu + 1.1 * sd && loud[t] - loud[t - 2] > 0.35 && t - last > 12) {
        last = t;
        for (let j = 0; j < 9 && t + j < nfr; j++) pulse[t + j] = Math.max(pulse[t + j], 0.2 * Math.sin(Math.PI * j / 8));
      }
    }
    const tr = [];
    for (let t = 0; t < nfr; t++) {
      const qr = q && t > 0.55 * nfr ? 0.3 * Math.min(1, (t - 0.55 * nfr) / 8) : 0;
      const e = base.slice(); e[2] = Math.min(0.7, e[2] + qr + pulse[t]);
      tr.push(e);
    }
    return tr;
  }

  // v2.1 "frame-locked": one canvas over the face box draws the clip frame itself times both ratios, so the frame and
  // the change on it come from the same video frame (a separate overlay can land one screen refresh off the video
  // and draw the lip line beside the lips). Outside the feathered masks the canvas is transparent: the <video> shows.
  const VS1 = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
  const FS1 = `#ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    uniform sampler2D vid; uniform sampler2D atL; uniform sampler2D mkL; uniform sampler2D atU; uniform sampler2D mkU;
    uniform vec2 off; uniform vec2 csz; uniform vec2 vsz;
    uniform vec3 iL0; uniform vec3 iL1; uniform vec3 iU0; uniform vec3 iU1;
    uniform vec2 cellL; uniform vec2 cellU; uniform float row;
    uniform vec3 idxL; uniform vec3 wL; uniform float amtL; uniform vec3 idxU; uniform vec3 wU; uniform float amtU; uniform float vis;
    vec3 tx(sampler2D at, vec2 cell, float c, vec2 v){ return texture2D(at, vec2((c + clamp(v.x, 0.004, 0.996)) * cell.x, (row + clamp(v.y, 0.004, 0.996)) * cell.y)).rgb + 0.035; }
    // the frame times shape / neutral; where the frame's own lip line or brow sits off the pose's (a fast turn), the
    // product is held near the shape's own pixels, so no doubled or bright line can appear
    vec4 apply(vec3 c, sampler2D at, sampler2D mk, vec2 cell, vec3 idx, vec3 w, float amt, vec2 v){
      if (amt < 0.005 || v.x < 0.0 || v.y < 0.0 || v.x > 1.0 || v.y > 1.0) return vec4(c, 0.0);
      float m = texture2D(mk, v).r, d = m * amt;
      vec3 ln = log(tx(at, cell, 0.0, v));
      vec3 ls = w.x * log(tx(at, cell, idx.x, v)) + w.y * log(tx(at, cell, idx.y, v)) + w.z * log(tx(at, cell, idx.z, v))
        + (1.0 - w.x - w.y - w.z) * ln;  // weights below 1 (a partial expression) keep the rest neutral
      vec3 lc = log(c + 0.035);
      vec3 out1 = lc + clamp((ls - ln) * d, -1.8, 1.3);
      vec3 T = lc * (1.0 - d) + ls * d;
      return vec4(exp(clamp(out1, T - 0.22, T + 0.22)) - 0.035, m);
    }
    void main(){
      vec2 d = off + vec2(gl_FragCoord.x, csz.y - gl_FragCoord.y);  // device px of this fragment
      vec2 vL = vec2(dot(iL0, vec3(d, 1.0)), dot(iL1, vec3(d, 1.0)));
      vec2 vU = vec2(dot(iU0, vec3(d, 1.0)), dot(iU1, vec3(d, 1.0)));
      vec4 rU = apply(texture2D(vid, d / vsz).rgb, atU, mkU, cellU, idxU, wU, amtU, vU);
      vec4 rL = apply(rU.rgb, atL, mkL, cellL, idxL, wL, amtL, vL);
      vec3 c = rL.rgb;
      float a = clamp(max(rL.a, rU.a) * 2.0, 0.0, 1.0) * vis;
      gl_FragColor = vec4(c * a, a);
    }`;

  function inv(A, cw, ch) {  // patch px -> device px affine A, as device px -> patch uv (0..1)
    const [a, b, c, d, e, f] = A, det = a * e - b * d;
    const ia = e / det, ib = -b / det, id = -d / det, ie = a / det;
    return [[ia / cw, ib / cw, -(ia * c + ib * f) / cw], [id / ch, ie / ch, -(id * c + ie * f) / ch]];
  }

  class FaceGL {  // the frame-locked face canvas
    constructor(cv, imgs) {
      this.cv = cv;
      const gl = this.gl = cv.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true, depth: false });
      if (!gl) throw new Error("no WebGL");
      const p = gl.createProgram();
      for (const [t, src] of [[gl.VERTEX_SHADER, VS1], [gl.FRAGMENT_SHADER, FS1]]) {
        const sh = gl.createShader(t); gl.shaderSource(sh, src); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        gl.attachShader(p, sh);
      }
      gl.linkProgram(p); gl.useProgram(p);
      this.u = {};
      for (const n of ["vid", "atL", "mkL", "atU", "mkU", "off", "csz", "vsz", "iL0", "iL1", "iU0", "iU1", "cellL", "cellU", "row",
                       "idxL", "wL", "amtL", "idxU", "wU", "amtU", "vis"]) this.u[n] = gl.getUniformLocation(p, n);
      const mkTex = (im) => {
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
                              [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        if (im) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
        return t;
      };
      this.vtex = mkTex(null);
      this.tex = imgs.map(mkTex);  // atL, mkL, atU, mkU
      ["vid", "atL", "mkL", "atU", "mkU"].forEach((n, i) => gl.uniform1i(this.u[n], i));
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const lp = gl.getAttribLocation(p, "p"); gl.enableVertexAttribArray(lp); gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 0, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    }

    draw(video, m, poses, g, off, mouth, expr, amtL, amtU, vis) {
      const gl = this.gl, u = this.u;
      gl.viewport(0, 0, this.cv.width, this.cv.height);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      if (vis <= 0.001 || (amtL < 0.005 && amtU < 0.005)) return;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.vtex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      this.tex.forEach((t, i) => { gl.activeTexture(gl.TEXTURE1 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
      gl.uniform2f(u.off, off[0], off[1]); gl.uniform2f(u.csz, this.cv.width, this.cv.height); gl.uniform2f(u.vsz, m.w, m.h);
      const L = inv(g.slice(1, 7), m.lower.cw, m.lower.ch), U = inv(g.slice(7, 13), m.upper.cw, m.upper.ch);
      gl.uniform3fv(u.iL0, L[0]); gl.uniform3fv(u.iL1, L[1]); gl.uniform3fv(u.iU0, U[0]); gl.uniform3fv(u.iU1, U[1]);
      gl.uniform2f(u.cellL, 1 / m.lower.cols, 1 / poses); gl.uniform2f(u.cellU, 1 / m.upper.cols, 1 / poses);
      gl.uniform1f(u.row, g[0]);
      gl.uniform3fv(u.idxL, mouth.map((x) => x[1] + 1)); gl.uniform3fv(u.wL, mouth.map((x) => x[0])); gl.uniform1f(u.amtL, amtL);
      gl.uniform3fv(u.idxU, expr.map((x) => x[1] + 1)); gl.uniform3fv(u.wU, expr.map((x) => x[0])); gl.uniform1f(u.amtU, amtU);
      gl.uniform1f(u.vis, vis);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  class Layer {  // one overlay canvas, one blend mode
    constructor(cv, mode, imgs) {
      this.cv = cv; this.mode = mode;
      const gl = this.gl = cv.getContext("webgl", { alpha: false, antialias: false, premultipliedAlpha: false });
      if (!gl) throw new Error("no WebGL");
      const p = this.p = gl.createProgram();
      for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
        const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        gl.attachShader(p, sh);
      }
      gl.linkProgram(p); gl.useProgram(p);
      this.u = {};
      for (const n of ["at", "mk", "cell", "row", "idx", "w", "amt", "mode", "sz"]) this.u[n] = gl.getUniformLocation(p, n);
      this.tex = imgs.map((im) => {
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
                              [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
        return t;
      });
      this.buf = gl.createBuffer();
      this.lp = gl.getAttribLocation(p, "p"); this.lu = gl.getAttribLocation(p, "uv");
      gl.uniform1f(this.u.mode, mode);
      gl.uniform1i(this.u.at, 0); gl.uniform1i(this.u.mk, 1);
    }

    begin() {
      const gl = this.gl;
      gl.viewport(0, 0, this.cv.width, this.cv.height);
      if (this.mode === 0) gl.clearColor(1, 1, 1, 1); else gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      if (this.mode === 0) { gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.DST_COLOR, gl.ZERO); }  // products combine
      else { const ext = gl.getExtension("EXT_blend_minmax"); gl.blendEquation(ext ? ext.MAX_EXT : gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE); }
      gl.uniform2f(this.u.sz, this.cv.width, this.cv.height);
    }

    patch(ti, P, poses, row, A, off, idx, w, amt) {  // A: patch -> device px; off: the canvas origin
      const gl = this.gl, cw = P.cw, ch = P.ch;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex[ti * 2]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tex[ti * 2 + 1]);
      gl.uniform2f(this.u.cell, 1 / P.cols, 1 / poses);
      gl.uniform1f(this.u.row, row);
      gl.uniform3f(this.u.idx, idx[0], idx[1], idx[2]);
      gl.uniform3f(this.u.w, w[0], w[1], w[2]);
      gl.uniform1f(this.u.amt, amt);
      const d = new Float32Array(16), c = [[0, 0], [cw, 0], [0, ch], [cw, ch]], uv = [[0, 0], [1, 0], [0, 1], [1, 1]];
      for (let i = 0; i < 4; i++) {
        const [x, y] = c[i];
        d[i * 4] = A[0] * x + A[1] * y + A[2] - off[0]; d[i * 4 + 1] = A[3] * x + A[4] * y + A[5] - off[1];
        d[i * 4 + 2] = uv[i][0]; d[i * 4 + 3] = uv[i][1];
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
      gl.bufferData(gl.ARRAY_BUFFER, d, gl.STREAM_DRAW);
      gl.enableVertexAttribArray(this.lp); gl.vertexAttribPointer(this.lp, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(this.lu); gl.vertexAttribPointer(this.lu, 2, gl.FLOAT, false, 16, 8);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  class AvatarDevice {
    constructor(canvas, base) {
      this.cv = canvas; this.base = base.replace(/\/?$/, "/");
      this.stats = { renders: 0, gaps: [], last: 0 };
      this.mouthP = null; this.exprW = [0, 0, 0, 0, 0]; this.mouthA = 0; this.sent = null;
    }

    async load(opts = {}) {
      this.m = await (await fetch(this.base + "manifest.json")).json();
      const m = this.m;
      const img = async (u) => { const i = new Image(); i.src = this.base + u; await i.decode(); return i; };
      const imgs = await Promise.all([m.lower.atlas, m.lower.mask, m.upper.atlas, m.upper.mask].map(img));
      const c = this.wrap = this.cv.parentElement;
      Object.assign(c.style, { position: "relative", width: "100%", maxWidth: m.w + "px", aspectRatio: `${m.w} / ${m.h}`,
                               overflow: "hidden", display: "block", isolation: "isolate" });
      const box = this.box = this._faceBox();
      const mk = (cv, blend) => {
        cv.width = box[2]; cv.height = box[3];
        Object.assign(cv.style, { position: "absolute", zIndex: 3, left: (100 * box[0] / m.w) + "%", top: (100 * box[1] / m.h) + "%",
                                  width: (100 * box[2] / m.w) + "%", height: (100 * box[3] / m.h) + "%", maxWidth: "none",
                                  pointerEvents: "none", mixBlendMode: blend });
        return cv;
      };
      this.locked = opts.mode !== "blend";
      if (this.locked) { this.face = new FaceGL(mk(this.cv, "normal"), imgs); this.layers = []; }
      else {
        const cv2 = document.createElement("canvas");
        c.insertBefore(cv2, this.cv.nextSibling);
        this.layers = [new Layer(mk(this.cv, "multiply"), 0, imgs), new Layer(mk(cv2, "color-dodge"), 1, imgs)];
      }
      this.v = {};
      await Promise.all(m.order.map((name) => new Promise((ok, bad) => {
        const v = document.createElement("video");
        v.muted = true; v.playsInline = true; v.preload = "auto"; v.loop = name === "listen";
        v.setAttribute("playsinline", ""); v.setAttribute("muted", "");
        Object.assign(v.style, { position: "absolute", left: 0, top: 0, width: "100%", height: "100%",
                                 opacity: name === "listen" ? 1 : 0, zIndex: name === "listen" ? 2 : 1 });
        c.insertBefore(v, this.cv);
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

    _faceBox() {
      const m = this.m; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const name of m.order) for (const g of m.geom[name]) for (const [o, P] of [[1, m.lower], [7, m.upper]]) {
        for (const [u, v] of [[0, 0], [P.cw, 0], [0, P.ch], [P.cw, P.ch]]) {
          const px = g[o] * u + g[o + 1] * v + g[o + 2], py = g[o + 3] * u + g[o + 4] * v + g[o + 5];
          x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py);
        }
      }
      x0 = Math.max(0, Math.floor(x0 - 2)); y0 = Math.max(0, Math.floor(y0 - 2));
      return [x0, y0, Math.min(m.w, Math.ceil(x1 + 2)) - x0, Math.min(m.h, Math.ceil(y1 + 2)) - y0];
    }

    // ---- clip graph ----
    _switch(name) {
      if (name === this.cur) { this.v[name].currentTime = 0; return; }
      const atPose = this.cur === "listen" ? this._frame(this.v.listen) % this.m.clips.listen.n < 1 : this.v[this.cur].ended;
      this.prev = this.cur; this.cur = name; this.xf = atPose ? 1 : 0;
      const v = this.v[name];
      v._mt = null;  // a clip played before must not look finished from its last run
      (this.trace = this.trace || []).push([+this.ac.currentTime.toFixed(2), name]);
      this._layers();
      v.currentTime = 0; v.play().catch(() => {});
      this._sched && this._sched();
    }

    _layers() {
      for (const [k, v] of Object.entries(this.v)) {
        const top = k === this.cur, under = k === this.prev && this.xf < 1;
        v.style.zIndex = top ? 2 : 1;
        v.style.opacity = top ? Math.max(0.001, this.xf) : under ? 1 : 0;
      }
    }

    _frame(v) { return Math.round((v._mt != null ? v._mt : v.currentTime) * this.m.fps); }

    // ---- speech ----
    async speak(s) {
      const pcm16 = await this._pcm16(s.audio);
      const buf = await this.ac.decodeAudioData(s.audio.slice(0));
      const mt = mouthTrack(pcm16, this.m.model);
      const sent = { ...s, buf, mouth: mt.p, expr: exprTrack(s, mt.p.length, mt.loud), n: mt.p.length };
      const now = this.ac.currentTime;
      const startAt = Math.max(now + 0.03, s.at || 0, this.sent && this.sent.end > now ? this.sent.end + 0.05 : 0);
      sent.start = startAt; sent.end = startAt + buf.duration;
      const src = this.ac.createBufferSource(); src.buffer = buf; src.connect(this.out); src.start(startAt);
      const g = this.m.clips[s.gesture] ? s.gesture : "explain";
      setTimeout(() => { this._switch(g); this.sent = sent; }, Math.max(0, (startAt - now) * 1000));
      if (!this.sent) this.sent = sent;
      return sent;
    }

    async _pcm16(ab) {
      const sr = this.m.model.sr, OAC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
      const b = await new OAC(1, sr, sr).decodeAudioData(ab.slice(0));
      if (b.sampleRate === sr) return b.getChannelData(0);
      const o = new OAC(1, Math.ceil(b.duration * sr), sr);
      const n = o.createBufferSource(); n.buffer = b; n.connect(o.destination); n.start();
      return (await o.startRendering()).getChannelData(0);
    }

    _faceState() {
      const s = this.sent, M = this.m.model, K = M.open.length;
      let p = null, ew = [0, 0, 0, 0, 0], speaking = false;
      if (s) {
        const t = this.ac.currentTime - s.start - (this.ac.outputLatency || this.ac.baseLatency || 0);
        const f = Math.floor(t * this.m.fps);
        if (t >= -0.05 && f < s.n + 3) {
          speaking = true;
          const fi = Math.max(0, Math.min(s.n - 1, f)), fr = t * this.m.fps - f, a = s.mouth[fi], b = s.mouth[Math.min(s.n - 1, fi + 1)];
          p = Array.from(a, (v, k) => v * (1 - fr) + b[k] * fr);
          ew = s.expr[fi];
        }
      }
      if (!p) { p = new Array(K).fill(0); p[this.m.lower.rest] = 1; }
      this.mouthP = this.mouthP ? this.mouthP.map((v, k) => v + (p[k] - v) * 0.75) : p;
      this.mouthA += ((speaking ? 1 : 0) - this.mouthA) * (speaking ? 0.6 : 0.3);
      this.exprW = this.exprW.map((v, k) => v + (ew[k] - v) * 0.15);  // ~0.25 s ease
      // the mix under-opens: aim at the boosted openness, keep the shape the audio asks for
      const o = M.open, pm = this.mouthP;
      const ob = Math.min(1, pm.reduce((s2, v, k) => s2 + v * o[k], 0) * Math.max(M.boost, 1.3));  // open as wide as the renderer
      const sc = pm.map((v, k) => Math.log(v + 1e-4) - (o[k] - ob) * (o[k] - ob) / (2 * 0.12 * 0.12));
      const mx = Math.max(...sc), e = sc.map((x) => Math.exp(x - mx)), tot = e.reduce((a, b) => a + b, 0);
      const top = e.map((x, k) => [x / tot, k]).sort((a, b) => b[0] - a[0]).slice(0, 3);
      // lean on the leading shape: an even mix of three lip lines reads as a smeared mouth
      const sq = top.map((x) => [x[0] * x[0], x[1]]), tw = sq.reduce((a, x) => a + x[0], 0);
      this.mouthTop = sq.map((x) => [x[0] / tw, x[1]]);
    }

    // ---- render, once per new video frame ----
    _loop() {
      const tick = (now, meta) => {
        const v = this.v[this.cur];
        const key = this.cur + ":" + (meta ? meta.mediaTime : v.currentTime);
        if (meta) v._mt = meta.mediaTime;
        this._draw();
        if (key === this._lastKey) { this._sched(); return; }
        this._lastKey = key;
        const t = performance.now();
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
      setInterval(() => {
        const v = this.v[this.cur];
        if (this.cur !== "listen" && (v.ended || this._frame(v) >= this.m.clips[this.cur].n - 1)) {
          this.v.listen.currentTime = 0; this.v.listen.play().catch(() => {});
          (this.trace = this.trace || []).push([+this.ac.currentTime.toFixed(2), "listen<-" + this.cur]);
          this.prev = this.cur; this.cur = "listen"; this.xf = 1; this._pending = null; this.v.listen._mt = null;
          this._layers(); this._sched();
        }
      }, 40);
      this._sched();
    }

    _draw() {
      const m = this.m, name = this.cur, v = this.v[name];
      const n = m.clips[name].n, fi = Math.min(n - 1, Math.max(0, this._frame(v) % n));
      if (this.xf < 1) { this.xf = Math.min(1, this.xf + 0.25); this._layers(); }
      if (this.xf >= 1 && this.prev) { if (this.prev !== "listen") this.v[this.prev].pause(); this.prev = null; this._layers(); }
      this._faceState();
      const g = m.geom[name][fi], pose = g[0], off = [this.box[0], this.box[1]];
      const fade = this.xf;  // during a crossfade the frame under is a mix: hold the face changes back
      const ex = this.exprW.map((w, k) => [w, k]).sort((a, b) => b[0] - a[0]).slice(0, 3);
      if (this.locked) {  // during a crossfade the frame under is a mix of two clips: the face canvas steps aside
        const mouth = this.mouthTop.concat([[0, 0], [0, 0]]).slice(0, 3), ex3 = ex.map((x) => [x[0], x[1]]);
        this.face.draw(v, m, m.poses, g, off, mouth, ex3, this.mouthA * g[13], ex[0][0] > 0.01 ? g[14] : 0, fade >= 1 ? 1 : 0);
        return;
      }
      for (const L of this.layers) {
        L.begin();
        if (ex[0][0] > 0.01) L.patch(1, m.upper, m.poses, pose, g.slice(7, 13), off, ex.map((x) => x[1] + 1), ex.map((x) => x[0]), g[14] * fade);
        if (this.mouthA > 0.01) L.patch(0, m.lower, m.poses, pose, g.slice(1, 7), off, this.mouthTop.map((x) => x[1] + 1),
                                         this.mouthTop.map((x) => x[0]), this.mouthA * g[13] * fade);
      }
    }
  }

  AvatarDevice.mouthTrack = mouthTrack;
  root.AvatarDevice = AvatarDevice;
})(typeof window !== "undefined" ? window : globalThis);
