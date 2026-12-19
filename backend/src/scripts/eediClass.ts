// Cold start for the offline prediction check (eediSim.ts and assistSim.ts; report section "Improvements", "Cold start"): class
// (and school) features from OTHER students' EARLIER answers. FREE, CPU ONLY, no dependencies, deterministic.
//
//   - ClassIndex: every answer of every student (training and test) with a known class, sorted by time inside each class, with
//     prefix sums. A query (class, t) counts only answers strictly before t (Eedi: DateAnswered; ASSISTments: order_id), overall,
//     per top-level topic (or problem set) and per skill, and the sum of the classmates' latest ability ratings (an overall
//     Elo-style rating from a separate pass over all students; each answer stores the change of its student's rating since that
//     student's previous answer in the same class, so the prefix sum is the sum of the latest ratings).
//   - OwnTally: the same counts for the student being predicted, from the student's own answers strictly before t (a queue that is
//     moved on as the replay goes), so the class numbers leave the student out: class minus own.
//   - checkClassIndex: brute-force check of the prefix counts and of the leave-student-out on a sample of queries (throws on any
//     difference), so a leak through ties or self-inclusion would stop the run.
//   - fitShrinkK: k for the shrunk accuracy (right + k class_rate) / (n + k), by log-loss on training rows over a small grid.

const lg = (p: number) => { const q = Math.min(1 - 1e-4, Math.max(1e-4, p)); return Math.log(q / (1 - q)); };

export interface ClassEvents {
  /** Number of events. */
  n: number;
  /** Class (or school) id per event; < 0 = skip. */
  key: ArrayLike<number>;
  /** Time (or order) per event. */
  t: ArrayLike<number>;
  y: ArrayLike<number>;
  /** Student id per event (only for the brute-force check). */
  user: ArrayLike<number>;
  /** Top-level topic (or problem set) and skill per event; < 0 = none. */
  topic: ArrayLike<number>;
  skill: ArrayLike<number>;
  /** Change of the student's rating since the student's previous event in the same class (first event: the rating itself). */
  ratDelta: ArrayLike<number>;
  /** 1 on the student's first event in the class. */
  first: ArrayLike<number>;
}

export interface ClassCount { n: number; r: number; rat: number; users: number }

/** Sub-index (per topic or per skill inside a class): event positions in the class order, and prefix rights. */
class SubIndex {
  pos: Int32Array; cum: Int32Array; span = new Map<number, number>(); len = new Map<number, number>(); // composite key -> start, length
  constructor(n: number) { this.pos = new Int32Array(n); this.cum = new Int32Array(n); }
}

export class ClassIndex {
  readonly n: number;
  /** Class -> [start, end) in the sorted arrays. */
  private span = new Map<number, [number, number]>();
  private T: Float64Array; private cumR: Int32Array; private cumRat: Float64Array; private cumU: Int32Array;
  private topic: SubIndex; private skill: SubIndex;
  private nSub: { topic: number; skill: number };
  private subId: { topic: Map<number, number>; skill: Map<number, number> } = { topic: new Map(), skill: new Map() };
  /** Sorted event -> original event (only while building). */
  private orderOf: Int32Array;
  /** Class -> its rank in the sorted order (for the sub-index keys). */
  private spanIdx: Map<number, number>;
  readonly classes: number;
  readonly seconds: number;

  constructor(ev: ClassEvents) {
    const t0 = Date.now();
    const keep: number[] = [];
    for (let i = 0; i < ev.n; i += 1) if (ev.key[i] >= 0 && Number.isFinite(ev.t[i])) keep.push(i);
    const order = Int32Array.from(keep);
    order.sort((a, b) => ev.key[a] - ev.key[b] || ev.t[a] - ev.t[b] || a - b);
    this.orderOf = order;
    const n = order.length; this.n = n;
    this.T = new Float64Array(n); this.cumR = new Int32Array(n); this.cumRat = new Float64Array(n); this.cumU = new Int32Array(n);
    let start = 0;
    for (let k = 0; k < n; k += 1) {
      const i = order[k]; const key = ev.key[i];
      if (k > 0 && ev.key[order[k - 1]] !== key) { this.span.set(ev.key[order[k - 1]], [start, k]); start = k; }
      const same = k > start;
      this.T[k] = ev.t[i];
      this.cumR[k] = (same ? this.cumR[k - 1] : 0) + (ev.y[i] ? 1 : 0);
      this.cumRat[k] = (same ? this.cumRat[k - 1] : 0) + ev.ratDelta[i];
      this.cumU[k] = (same ? this.cumU[k - 1] : 0) + (ev.first[i] ? 1 : 0);
    }
    if (n) this.span.set(ev.key[order[n - 1]], [start, n]);
    this.classes = this.span.size;
    this.spanIdx = new Map([...this.span.entries()].sort((a, b) => a[1][0] - b[1][0]).map(([key], ci) => [key, ci]));
    const dense = (m: Map<number, number>, arr: ArrayLike<number>) => { for (const i of order) { const v = arr[i]; if (v >= 0 && !m.has(v)) m.set(v, m.size); } return m.size; };
    this.nSub = { topic: dense(this.subId.topic, ev.topic), skill: dense(this.subId.skill, ev.skill) };
    this.topic = this.buildSub(ev, ev.topic, this.subId.topic, this.nSub.topic);
    this.skill = this.buildSub(ev, ev.skill, this.subId.skill, this.nSub.skill);
    this.orderOf = new Int32Array(0); // only needed while building
    this.seconds = Math.round((Date.now() - t0) / 100) / 10;
  }

  private buildSub(ev: ClassEvents, sub: ArrayLike<number>, ids: Map<number, number>, S: number): SubIndex {
    const n = this.n; const order = this.orderOf; const s = new SubIndex(n);
    // Composite key per sorted event: class span index * S + dense sub id; counting sort by it keeps the time order.
    const spans = [...this.span.entries()].sort((a, b) => a[1][0] - b[1][0]);
    const comp = new Float64Array(n).fill(-1);
    spans.forEach(([, [a, b]], ci) => { for (let k = a; k < b; k += 1) { const v = sub[order[k]]; if (v >= 0) comp[k] = ci * S + ids.get(v)!; } });
    const cnt = new Map<number, number>(); for (let k = 0; k < n; k += 1) if (comp[k] >= 0) cnt.set(comp[k], (cnt.get(comp[k]) ?? 0) + 1);
    const keys = [...cnt.keys()].sort((a, b) => a - b); let off = 0; const cur = new Map<number, number>();
    for (const c of keys) { s.span.set(c, off); s.len.set(c, cnt.get(c)!); cur.set(c, off); off += cnt.get(c)!; }
    for (let k = 0; k < n; k += 1) {
      const c = comp[k]; if (c < 0) continue;
      const p = cur.get(c)!; cur.set(c, p + 1);
      s.pos[p] = k; s.cum[p] = (p > s.span.get(c)! ? s.cum[p - 1] : 0) + (ev.y[order[k]] ? 1 : 0);
    }
    return s;
  }

  /** Number of class events strictly before t, and the end position (exclusive) in the sorted arrays. */
  private before(key: number, t: number): [number, number] {
    const sp = this.span.get(key); if (!sp) return [0, -1];
    let lo = sp[0]; let hi = sp[1];
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.T[mid] < t) lo = mid + 1; else hi = mid; }
    return [lo - sp[0], lo];
  }

  /** Overall counts of class key strictly before t (out is reused). */
  at(key: number, t: number, out: ClassCount): ClassCount {
    const [c, end] = this.before(key, t);
    if (!c) { out.n = 0; out.r = 0; out.rat = 0; out.users = 0; return out; }
    out.n = c; out.r = this.cumR[end - 1]; out.rat = this.cumRat[end - 1]; out.users = this.cumU[end - 1];
    return out;
  }

  /** [n, r] of class key in topic (kind 'topic') or skill strictly before t. */
  sub(kind: 'topic' | 'skill', key: number, v: number, t: number): [number, number] {
    const id = this.subId[kind].get(v); const ci = this.spanIdx.get(key);
    if (id === undefined || ci === undefined) return [0, 0];
    const s = kind === 'topic' ? this.topic : this.skill; const c = ci * this.nSub[kind] + id;
    const a = s.span.get(c); if (a === undefined) return [0, 0];
    const [cn, end] = this.before(key, t); if (!cn) return [0, 0];
    let lo = a; let hi = a + s.len.get(c)!;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (s.pos[mid] < end) lo = mid + 1; else hi = mid; }
    return lo === a ? [0, 0] : [lo - a, s.cum[lo - 1]];
  }
}

/** One student's own answers per class, strictly before the query time (leave-student-out of the class numbers). */
export class OwnTally {
  private q: { key: number; t: number; y: number; topic: number; skill: number; rat: number }[] = []; private head = 0;
  private m = new Map<number, { n: number; r: number; rat: number; topic: Map<number, [number, number]>; skill: Map<number, [number, number]> }>();
  /** Answers of every class strictly before t, of the student (all classes), for the shrunk features. */
  push(key: number, t: number, y: number, topic: number, skill: number, rat: number) { if (key >= 0) this.q.push({ key, t, y, topic, skill, rat }); }
  flush(t: number) {
    while (this.head < this.q.length && this.q[this.head].t < t) {
      const e = this.q[this.head++];
      let a = this.m.get(e.key); if (!a) { a = { n: 0, r: 0, rat: 0, topic: new Map(), skill: new Map() }; this.m.set(e.key, a); }
      a.n += 1; a.r += e.y; a.rat = e.rat;
      const bump = (mm: Map<number, [number, number]>, k: number) => { if (k < 0) return; const b = mm.get(k); if (b) { b[0] += 1; b[1] += e.y; } else mm.set(k, [1, e.y]); };
      bump(a.topic, e.topic); bump(a.skill, e.skill);
    }
    if (this.head > 4096 && this.head * 2 > this.q.length) { this.q = this.q.slice(this.head); this.head = 0; }
  }
  get(key: number) { return this.m.get(key); }
}

export interface ClassFeat {
  /** Smoothed class accuracy (others, before t), its count, per topic and per skill, mean classmate rating and classmates seen. */
  acc: number; n: number; tAcc: number; tN: number; sAcc: number; sN: number; rating: number; users: number;
}

/** Class numbers for the student (own tally already flushed to t): class minus own, smoothed with prior weight 5 toward g0. */
export function classFeat(ix: ClassIndex, own: OwnTally, key: number, topic: number, skill: number, t: number, g0: number, buf: ClassCount, out: ClassFeat): ClassFeat {
  const c = ix.at(key, t, buf); const o = key >= 0 ? own.get(key) : undefined;
  const n = c.n - (o?.n ?? 0); const r = c.r - (o?.r ?? 0);
  const [tn0, tr0] = topic >= 0 ? ix.sub('topic', key, topic, t) : [0, 0]; const ot = topic >= 0 ? o?.topic.get(topic) : undefined;
  const [sn0, sr0] = skill >= 0 ? ix.sub('skill', key, skill, t) : [0, 0]; const os = skill >= 0 ? o?.skill.get(skill) : undefined;
  const tn = tn0 - (ot?.[0] ?? 0); const tr = tr0 - (ot?.[1] ?? 0); const sn = sn0 - (os?.[0] ?? 0); const sr = sr0 - (os?.[1] ?? 0);
  const users = c.users - (o ? 1 : 0); const rat = c.rat - (o?.rat ?? 0);
  out.acc = (r + 5 * g0) / (n + 5); out.n = n; out.tAcc = (tr + 5 * g0) / (tn + 5); out.tN = tn; out.sAcc = (sr + 5 * g0) / (sn + 5); out.sN = sn;
  out.rating = users > 0 ? rat / users : 0; out.users = users;
  return out;
}

/** Shrunk accuracy (right + k rate) / (n + k) on the logit scale. */
export const shrunk = (right: number, n: number, rate: number, k: number) => lg((right + k * rate) / (n + k));

export const SHRINK_GRID = [1, 2, 5, 10, 20, 50, 100];

/** k with the lowest log-loss of p = (right + k rate) / (n + k) on rows (right, n, rate, y). */
export function fitShrinkK(R: Float32Array, N: Float32Array, C: Float32Array, Y: ArrayLike<number>, n: number): { k: number; logLoss: Record<string, number> } {
  const ll: Record<string, number> = {}; let best = SHRINK_GRID[0]; let bestL = Infinity;
  for (const k of SHRINK_GRID) {
    let s = 0; for (let i = 0; i < n; i += 1) { const p = Math.min(1 - 1e-4, Math.max(1e-4, (R[i] + k * C[i]) / (N[i] + k))); s -= Y[i] ? Math.log(p) : Math.log(1 - p); }
    const v = s / Math.max(1, n); ll[String(k)] = Math.round(v * 1e5) / 1e5; if (v < bestL) { bestL = v; best = k; }
  }
  return { k: best, logLoss: ll };
}

/**
 * Brute-force check of the index on a seeded sample of queries: for event i of user u at time t, the counts of the other
 * students' events in the same class strictly before t must equal index minus u's own events before t. Throws on a difference.
 */
export function checkClassIndex(ix: ClassIndex, ev: ClassEvents, samples: number, seed: number): { queries: number; maxDiff: number } {
  let s = seed >>> 0; const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const byKey = new Map<number, number[]>(); for (let i = 0; i < ev.n; i += 1) { if (ev.key[i] < 0 || !Number.isFinite(ev.t[i])) continue; const l = byKey.get(ev.key[i]); if (l) l.push(i); else byKey.set(ev.key[i], [i]); }
  const keys = [...byKey.keys()]; if (!keys.length) return { queries: 0, maxDiff: 0 };
  const buf: ClassCount = { n: 0, r: 0, rat: 0, users: 0 }; let maxDiff = 0; let q = 0;
  for (let k = 0; k < samples; k += 1) {
    const list = byKey.get(keys[Math.floor(rnd() * keys.length)])!; const i = list[Math.floor(rnd() * list.length)];
    const key = ev.key[i]; const t = ev.t[i]; const u = ev.user[i]; const topic = ev.topic[i]; const skill = ev.skill[i];
    let n = 0; let r = 0; let tn = 0; let sn = 0; let sr = 0; let users = 0; const seen = new Set<number>(); let rat = 0;
    let on = 0; let or = 0; let otn = 0; let osn = 0; let osr = 0; let orat = 0;
    for (const j of list) {
      if (!(ev.t[j] < t)) continue;
      if (ev.user[j] === u) { on += 1; or += ev.y[j]; if (ev.topic[j] === topic) otn += 1; if (ev.skill[j] === skill) { osn += 1; osr += ev.y[j]; } orat += ev.ratDelta[j]; continue; }
      n += 1; r += ev.y[j]; if (topic >= 0 && ev.topic[j] === topic) tn += 1; if (skill >= 0 && ev.skill[j] === skill) { sn += 1; sr += ev.y[j]; }
      if (!seen.has(ev.user[j])) { seen.add(ev.user[j]); users += 1; } rat += ev.ratDelta[j];
    }
    // The leave-student-out path used by the models: OwnTally of u's events, flushed to t, and classFeat.
    const own = new OwnTally(); const mine = list.filter((j) => ev.user[j] === u).sort((a, b) => ev.t[a] - ev.t[b]);
    let ratNow = 0; for (const j of mine) { ratNow += ev.ratDelta[j]; own.push(key, ev.t[j], ev.y[j], ev.topic[j], ev.skill[j], ratNow); }
    own.flush(t);
    const cf = classFeat(ix, own, key, topic, skill, t, 0.5, { n: 0, r: 0, rat: 0, users: 0 }, { acc: 0, n: 0, tAcc: 0, tN: 0, sAcc: 0, sN: 0, rating: 0, users: 0 });
    const d2 = Math.max(Math.abs(cf.n - n), Math.abs(cf.acc - (r + 2.5) / (n + 5)), Math.abs(cf.tN - tn), Math.abs(cf.sN - sn), Math.abs(cf.sAcc - (sr + 2.5) / (sn + 5)), Math.abs(cf.users - users), Math.abs(cf.rating - (users ? rat / users : 0)));
    if (d2 > maxDiff) maxDiff = d2;
    const c = ix.at(key, t, buf); const [ctn] = topic >= 0 ? ix.sub('topic', key, topic, t) : [0]; const [csn, csr] = skill >= 0 ? ix.sub('skill', key, skill, t) : [0, 0];
    const d = Math.max(Math.abs(c.n - on - n), Math.abs(c.r - or - r), Math.abs((topic >= 0 ? ctn - otn : 0) - tn), Math.abs((skill >= 0 ? csn - osn : 0) - sn), Math.abs((skill >= 0 ? csr - osr : 0) - sr), Math.abs(c.users - (on ? 1 : 0) - users), Math.abs(c.rat - orat - rat));
    if (d > maxDiff) maxDiff = d; q += 1;
  }
  if (maxDiff > 1e-6) throw new Error(`class index check failed: max difference ${maxDiff} on ${q} queries (leak or miscount)`);
  return { queries: q, maxDiff };
}
