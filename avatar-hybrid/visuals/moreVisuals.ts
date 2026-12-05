// More pictures drawn by code for the live avatar, in the style of mathVisuals.ts on lms-test-live: the model gives only a small
// description (a formula, or the steps of a process); code draws it, so the picture is always to scale and labels never overlap.
//  - graph: one or two functions of x, plotted from the formula, with the axis crossings marked.
//  - flow:  a process as numbered steps, in a ring (a cycle) or in a row (a chain); the words sit in a list under the picture.

export type Graph = { kind: 'graph'; fns: string[]; xmin: number; xmax: number };
export type Flow = { kind: 'flow'; shape: 'cycle' | 'chain'; steps: { label: string; detail?: string }[] };
export type MoreSpec = Graph | Flow;

export const MORE_SPEC_FORMAT = `For the graph of a function, or a process with steps, ALWAYS use one of these (code draws them exactly; never draw them in svg):
{"kind":"graph","title":"...","fns":["x^2-4"],"xmin":-4,"xmax":4}   (one or two formulas in x with + - * / ^ ( ) sqrt abs sin cos; code plots them and marks where they cross the axes)
{"kind":"flow","title":"...","shape":"cycle","steps":[{"label":"Evaporation","detail":"the sun heats the water"}]}   (shape "cycle" when the last step leads back to the first, else "chain"; 3 to 6 steps in order; label at most 3 words, detail one short line)`;

// ------------------------------------------------------------------------------------------- formula (no eval)
type Fn = (x: number) => number;
const FUNCS: Record<string, (v: number) => number> = { sqrt: Math.sqrt, abs: Math.abs, sin: Math.sin, cos: Math.cos };
/** A formula in x compiled to a function; null when it is not a plain formula. */
export function compileFormula(src: string): Fn | null {
  const s = src.replace(/\s+/g, '').replace(/^[yصf]\(?x?\)?=/i, '').replace(/[−–]/g, '-').replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/²/g, '^2').replace(/³/g, '^3').replace(/س/g, 'x').toLowerCase();
  const tok = s.match(/\d+\.?\d*|sqrt|abs|sin|cos|pi|[x+\-*/^()]/g);
  if (!tok || tok.join('') !== s || tok.length > 60) return null;
  let i = 0;
  const peek = () => tok[i];
  const startsValue = (t?: string) => t !== undefined && (/^[\dx(]/.test(t) || t in FUNCS || t === 'pi');
  function expr(): Fn { let a = term(); while (peek() === '+' || peek() === '-') { const op = tok[i++]; const b = term(); const l = a; a = op === '+' ? (x) => l(x) + b(x) : (x) => l(x) - b(x); } return a; }
  function term(): Fn { let a = unary(); for (;;) { const t = peek(); if (t === '*' || t === '/') { i++; const b = unary(); const l = a; a = t === '*' ? (x) => l(x) * b(x) : (x) => l(x) / b(x); } else if (startsValue(t)) { const b = unary(); const l = a; a = (x) => l(x) * b(x); } else return a; } }
  function unary(): Fn { if (peek() === '-') { i++; const a = unary(); return (x) => -a(x); } if (peek() === '+') { i++; return unary(); } return power(); }
  function power(): Fn { const a = atom(); if (peek() === '^') { i++; const b = unary(); return (x) => Math.pow(a(x), b(x)); } return a; }
  function atom(): Fn {
    const t = tok[i++];
    if (t === undefined) throw new Error('end');
    if (t === 'x') return (x) => x;
    if (t === 'pi') return () => Math.PI;
    if (/^\d/.test(t)) { const v = Number(t); return () => v; }
    if (t === '(') { const a = expr(); if (tok[i++] !== ')') throw new Error(')'); return a; }
    if (t in FUNCS) { if (tok[i++] !== '(') throw new Error('('); const a = expr(); if (tok[i++] !== ')') throw new Error(')'); const f = FUNCS[t]; return (x) => f(a(x)); }
    throw new Error(t);
  }
  try { const f = expr(); return i === tok.length ? f : null; } catch { return null; }
}

const num = (v: unknown): number | undefined => { const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN; return Number.isFinite(n) ? n : undefined; };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The description from the model's JSON (null when it is not usable). */
export function parseMoreSpec(raw: Record<string, unknown>): MoreSpec | null {
  if (raw.kind === 'graph') {
    const fns = (Array.isArray(raw.fns) ? raw.fns : [raw.fn ?? raw.formula]).map((f) => str(f, 60)).filter((f) => f && compileFormula(f)).slice(0, 2);
    let xmin = num(raw.xmin) ?? -5; let xmax = num(raw.xmax) ?? 5;
    if (!(xmax > xmin) || xmax - xmin > 200) { xmin = -5; xmax = 5; }
    return fns.length ? { kind: 'graph', fns, xmin, xmax } : null;
  }
  if (raw.kind === 'flow') {
    const steps = (Array.isArray(raw.steps) ? raw.steps : []).slice(0, 6).map((s) => ({ label: str((s as Record<string, unknown>)?.label ?? s, 40), detail: str((s as Record<string, unknown>)?.detail, 120) || undefined })).filter((s) => s.label);
    return steps.length >= 2 ? { kind: 'flow', shape: raw.shape === 'cycle' ? 'cycle' : 'chain', steps } : null;
  }
  return null;
}

// ------------------------------------------------------------------------------------------------- drawing
const AR = '٠١٢٣٤٥٦٧٨٩';
const digits = (s: string, rtl: boolean) => (rtl ? s.replace(/\d/g, (d) => AR[Number(d)]).replace(/\./g, '٫') : s);
const fmt = (n: number, rtl: boolean) => digits(String(Math.round(n * 100) / 100).replace('-', '−'), rtl);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const BLUE = '#0056D2'; const ORANGE = '#d97706'; const INK = '#0f172a'; const GRID = '#e2e8f0';
const R = (n: number) => Math.round(n * 10) / 10;

function niceStep(span: number): number { const raw = span / 8; const p = Math.pow(10, Math.floor(Math.log10(raw))); const m = raw / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }

function drawGraph(g: Graph, rtl: boolean): { svg: string; notes: string[] } {
  const fs = g.fns.map((f) => compileFormula(f)!);
  const N = 240; const xs = Array.from({ length: N + 1 }, (_, k) => g.xmin + ((g.xmax - g.xmin) * k) / N);
  const ys = fs.map((f) => xs.map((x) => { const y = f(x); return Number.isFinite(y) ? y : NaN; }));
  const all = ys.flat().filter((y) => !Number.isNaN(y)).sort((a, b) => a - b);
  // the middle 96% of the values decides the window, so one steep end does not flatten the curve
  let lo = Math.min(0, all[Math.floor(all.length * 0.02)] ?? -5); let hi = Math.max(0, all[Math.ceil(all.length * 0.98) - 1] ?? 5);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const padY = (hi - lo) * 0.08; lo -= padY; hi += padY;
  const x0 = 50; const x1 = 570; const y0 = 30; const y1 = 370;
  const X = (x: number) => x0 + ((x - g.xmin) / (g.xmax - g.xmin)) * (x1 - x0); const Y = (y: number) => y1 - ((y - lo) / (hi - lo)) * (y1 - y0);
  let b = `<clipPath id="plot"><rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}"/></clipPath>`;
  const sx = niceStep(g.xmax - g.xmin); const sy = niceStep(hi - lo);
  const axY = Math.min(Math.max(Y(0), y0), y1); const axX = Math.min(Math.max(X(0), x0), x1);
  for (let v = Math.ceil(g.xmin / sx) * sx; v <= g.xmax + 1e-9; v += sx) { b += `<line x1="${R(X(v))}" y1="${y0}" x2="${R(X(v))}" y2="${y1}" stroke="${GRID}"/>`; if (Math.abs(v) > 1e-9) b += `<text x="${R(X(v))}" y="${R(Math.min(axY + 20, y1 + 20))}" font-size="14" fill="#475569" text-anchor="middle">${fmt(v, rtl)}</text>`; }
  for (let v = Math.ceil(lo / sy) * sy; v <= hi + 1e-9; v += sy) { b += `<line x1="${x0}" y1="${R(Y(v))}" x2="${x1}" y2="${R(Y(v))}" stroke="${GRID}"/>`; if (Math.abs(v) > 1e-9) b += `<text x="${R(Math.max(axX - 8, x0 - 6))}" y="${R(Y(v) + 5)}" font-size="14" fill="#475569" text-anchor="end">${fmt(v, rtl)}</text>`; }
  b += `<line x1="${x0}" y1="${R(axY)}" x2="${x1}" y2="${R(axY)}" stroke="${INK}" stroke-width="2"/><line x1="${R(axX)}" y1="${y0}" x2="${R(axX)}" y2="${y1}" stroke="${INK}" stroke-width="2"/>`;
  b += `<text x="${x1 + 14}" y="${R(axY + 5)}" font-size="16" fill="${INK}" text-anchor="middle">${rtl ? 'س' : 'x'}</text><text x="${R(axX)}" y="${y0 - 10}" font-size="16" fill="${INK}" text-anchor="middle">${rtl ? 'ص' : 'y'}</text>`;
  const notes: string[] = [];
  const pt = (x: number, y: number) => `(${fmt(x, false)}, ${fmt(y, false)})`;
  fs.forEach((f, k) => {
    const col = k ? ORANGE : BLUE; let d = ''; let pen = false;
    xs.forEach((x, n) => { const y = ys[k][n]; if (Number.isNaN(y) || y < lo - (hi - lo) * 3 || y > hi + (hi - lo) * 3) { pen = false; return; } d += `${pen ? 'L' : 'M'}${R(X(x))} ${R(Y(y))}`; pen = true; });
    b += `<path d="${d}" fill="none" stroke="${col}" stroke-width="3" clip-path="url(#plot)"/>`;
    // where it crosses the axes: found from the numbers (sign change, then bisection), never taken from the model
    const roots: number[] = [];
    for (let n = 0; n < N && roots.length < 4; n++) { let a = xs[n]; let c = xs[n + 1]; const fa = ys[k][n]; const fc = ys[k][n + 1]; if (Number.isNaN(fa) || Number.isNaN(fc)) continue; if (fa === 0) { roots.push(a); continue; } if (fa * fc < 0) { let va = fa; for (let t = 0; t < 40; t++) { const m = (a + c) / 2; const vm = f(m); if (va * vm <= 0) c = m; else { a = m; va = vm; } } roots.push((a + c) / 2); } }
    if (ys[k][N] === 0) roots.push(xs[N]);
    const marks: [number, number][] = roots.map((r) => [Math.abs(r) < 1e-6 ? 0 : r, 0]);
    if (g.xmin <= 0 && g.xmax >= 0) { const y = f(0); if (Number.isFinite(y) && Math.abs(y) > 1e-9) marks.push([0, y]); }
    for (const [mx, my] of marks) b += `<circle cx="${R(X(mx))}" cy="${R(Y(my))}" r="6" fill="#fff" stroke="${col}" stroke-width="3"/>`;
    const body = g.fns[k].replace(/^[yصf]\(?x?\)?\s*=\s*/i, '');
    notes.push(`<span style="color:${col};font-weight:700">${rtl ? 'ص' : 'y'} = <span dir="ltr">${esc(rtl ? body.replace(/x/g, 'س') : body)}</span></span>` + (marks.length ? ` — ${rtl ? 'يقطع المحورين عند' : 'crosses the axes at'} <span dir="ltr">${marks.map(([mx, my]) => pt(mx, my)).join(' , ')}</span>` : ''));
  });
  return { svg: `<svg viewBox="0 0 600 400" width="100%" xmlns="http://www.w3.org/2000/svg"><rect width="600" height="400" fill="#ffffff"/>${b}</svg>`, notes };
}

function drawFlow(f: Flow, rtl: boolean): { svg: string } {
  const n = f.steps.length; let b = ''; const pos: [number, number][] = [];
  const dot = (x: number, y: number, k: number) => `<circle cx="${R(x)}" cy="${R(y)}" r="26" fill="${BLUE}"/><text x="${R(x)}" y="${R(y + 8)}" font-size="24" font-weight="700" fill="#fff" text-anchor="middle">${digits(String(k + 1), rtl)}</text>`;
  const arrow = (ax: number, ay: number, bx: number, by: number) => { const dx = bx - ax; const dy = by - ay; const L = Math.hypot(dx, dy); const ux = dx / L; const uy = dy / L; const sx = ax + ux * 36; const sy = ay + uy * 36; const ex = bx - ux * 40; const ey = by - uy * 40;
    return `<line x1="${R(sx)}" y1="${R(sy)}" x2="${R(ex)}" y2="${R(ey)}" stroke="${INK}" stroke-width="3"/><path d="M${R(ex + ux * 10)} ${R(ey + uy * 10)} L${R(ex - uy * 8)} ${R(ey + ux * 8)} L${R(ex + uy * 8)} ${R(ey - ux * 8)} z" fill="${INK}"/>`; };
  let h: number;
  if (f.shape === 'cycle') {
    h = 320; const cx = 300; const cy = 160; const r = 110;
    for (let k = 0; k < n; k++) { const a = -Math.PI / 2 + ((rtl ? -1 : 1) * 2 * Math.PI * k) / n; pos.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    for (let k = 0; k < n; k++) b += arrow(...pos[k], ...pos[(k + 1) % n]);
  } else {
    h = 110; const gap = Math.min(150, 500 / (n - 1));
    for (let k = 0; k < n; k++) { const off = (k - (n - 1) / 2) * gap; pos.push([300 + (rtl ? -off : off), 55]); }
    for (let k = 0; k + 1 < n; k++) b += arrow(...pos[k], ...pos[k + 1]);
  }
  pos.forEach(([x, y], k) => { b += dot(x, y, k); });
  return { svg: `<svg viewBox="0 0 600 ${h}" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width:520px;margin:0 auto"><rect width="600" height="${h}" fill="#ffffff"/>${b}</svg>` };
}

/** The picture plus the lines under it, as HTML (all model text escaped). */
export function renderMore(s: MoreSpec, rtl: boolean): string {
  if (s.kind === 'graph') { const g = drawGraph(s, rtl); return g.svg + g.notes.map((x) => `<p style="margin:8px 0 0;font-size:17px">${x}</p>`).join(''); }
  const f = drawFlow(s, rtl);
  return f.svg + `<ol style="margin:10px 0 0">${s.steps.map((x) => `<li><span class="term">${esc(x.label)}</span>${x.detail ? ` — ${esc(x.detail)}` : ''}</li>`).join('')}</ol>` + (s.shape === 'cycle' ? `<p class="note">${rtl ? 'ثم تعود الدورة إلى الخطوة الأولى.' : 'Then the cycle goes back to step 1.'}</p>` : '');
}
