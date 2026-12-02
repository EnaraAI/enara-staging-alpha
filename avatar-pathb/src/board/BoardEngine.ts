import rough from 'roughjs';
import type { RoughGenerator } from 'roughjs/bin/generator';
import { applyNumerals, layoutLine, type Dir } from './bidi';
import { renderMath } from './math';

/**
 * The board engine: the single source of truth for writing (document, "board
 * engine" section). It owns a 2048×1152 canvas used as the board texture, keeps
 * a model of elements, computes each stroke's path and exposes the PEN TIP
 * every frame. The arm follows the pen; the ink never waits for the hand.
 *
 * Coordinates are normalised board units (u,v ∈ 0..1, top-left origin).
 */

export const BOARD_PX = { w: 2048, h: 1152 };

export type WriteKind = 'text' | 'math';
export type Size = 's' | 'm' | 'l';
export type InkColor = 'ink' | 'red' | 'blue' | 'green' | 'student' | 'highlight';
export type ElementState = 'writing' | 'done' | 'selected' | 'erased';
export type ShapeKind = 'arrow' | 'line' | 'circle' | 'rect' | 'underline' | 'ellipse' | 'chart' | 'table' | 'image';
export interface DrawGeom {
  from?: [number, number];
  to?: [number, number];
  at?: [number, number] | 'auto';
  size?: [number, number];
  /** chart: y = fn(x), e.g. "x^2+3x-10" (polynomial-style expressions only) */
  fn?: string;
  xRange?: [number, number];
  points?: [number, number][];
  /** table: "x,-5,0,2;y,0,-10,0" */
  rows?: string;
  /** image: a URL (CORS-enabled) or a bundled sample "samples/<name>.svg" */
  src?: string;
}
interface Label {
  text: string;
  x: number; // board px
  y: number;
  size: number;
  /** appears once the element's progress passes this fraction */
  at: number;
  align?: 'left' | 'center';
  bold?: boolean;
}
export type Box = { x: number; y: number; w: number; h: number };
export type At = [number, number] | 'auto';

const COLORS: Record<InkColor, string> = {
  ink: '#1b2a52',
  red: '#c0392b',
  blue: '#1f5fbf',
  green: '#1e8449',
  student: '#7b2cbf',
  highlight: '#e67e22',
};
const FONT_PX: Record<Size, number> = { s: 48, m: 68, l: 92 };
const AR_FONT = '"Noto Naskh Arabic"';
const LAT_FONT = '"Noto Sans"';

/** A segment of a reveal: a vertical slice of the element image written in one direction. */
interface Slice {
  x0: number; // px, element-local, left edge
  x1: number; // right edge
  dir: Dir;
  weight: number; // time weight
  g?: string;
  index?: number; // logical grapheme index (text)
}

export interface BoardElement {
  id: string;
  kind: 'text' | 'math' | 'shape' | 'highlight' | 'zone' | 'stroke' | 'image';
  page: number;
  box: Box; // uv
  state: ElementState;
  color: InkColor;
  content?: string;
  dir?: Dir;
  /** 0..1 */
  progress: number;
  durationMs: number;
  // render data (px)
  img?: CanvasImageSource & { width: number; height: number };
  imgPad?: number;
  slices?: Slice[];
  poly?: [number, number][][]; // px polylines (board space) for shapes/strokes
  polyLen?: number;
  fade?: number; // erase animation 1 → 0
  onDone?: () => void;
  /** text: grapheme layout for highlight/point lookup */
  letters?: { index: number; left: number; right: number }[];
  mathPrefix?: (part: string) => Promise<[number, number] | null>;
  /** Reserved, not yet started (the teacher is still walking into reach). */
  waiting?: boolean;
  labels?: Label[];
  picture?: HTMLImageElement | HTMLCanvasElement | null;
}

export interface PenTip {
  uv: [number, number];
  elementId: string;
  /** true while ink is being laid down (vs. travelling between letters). */
  down: boolean;
}

export interface StudentEventSink {
  (type: 'student.stroke' | 'student.submit', payload: Record<string, unknown>): void;
}

export class BoardEngine {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private elements = new Map<string, BoardElement>();
  private order: string[] = [];
  page = 0;
  pages = 1;
  numerals: 'arabic' | 'western' = 'western';
  dirty = true;
  private pen: PenTip | null = null;
  private gen: RoughGenerator = rough.generator();
  private activeZone: BoardElement | null = null;
  private currentStroke: BoardElement | null = null;
  private strokeSeq = 0;
  onStudent: StudentEventSink = () => {};
  /** Called when the board moves to a new page (space manager). */
  onPage: (page: number) => void = () => {};
  private seed = 7;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = BOARD_PX.w;
    this.canvas.height = BOARD_PX.h;
    this.ctx = this.canvas.getContext('2d')!;
    this.compose();
  }

  // ------------------------------------------------------------------ model

  get(id: string): BoardElement | undefined {
    return this.elements.get(id);
  }

  list(): BoardElement[] {
    return this.order.map((id) => this.elements.get(id)!).filter(Boolean);
  }

  /** Serializable snapshot (what the Director "knows" about the board). */
  snapshot() {
    return this.list().map((e) => ({ id: e.id, kind: e.kind, page: e.page, state: e.state, box: roundBox(e.box), content: e.content }));
  }

  penTip(): PenTip | null {
    return this.pen;
  }

  // ------------------------------------------------------------------ write

  /**
   * Write text or maths letter by letter. Resolves when the ink is complete.
   * `instant` = jump to the final state (used for late events, see StreamPlayer).
   */
  async write(
    id: string,
    content: string,
    at: At,
    kind: WriteKind,
    opts: { size?: Size; color?: InkColor; est_ms?: number; instant?: boolean; before?: (firstPen: [number, number], box: Box) => Promise<void> } = {},
  ): Promise<BoardElement> {
    const size = opts.size ?? 'm';
    const color = opts.color ?? 'ink';
    const fontPx = FONT_PX[size];
    this.erase(id, true);
    const el: BoardElement = { id, kind, page: this.page, box: { x: 0, y: 0, w: 0, h: 0 }, state: 'writing', color, content, progress: 0, durationMs: 1000 };
    if (kind === 'text') this.prepareText(el, applyNumerals(content, this.numerals), fontPx, COLORS[color]);
    else await this.prepareMath(el, content, fontPx, COLORS[color]);
    const wUV = (el.img!.width - 2 * el.imgPad!) / BOARD_PX.w;
    const hUV = (el.img!.height - 2 * el.imgPad!) / BOARD_PX.h;
    const pos = at === 'auto' ? this.findSpace(wUV, hUV, el.dir ?? 'ltr') : clampAt(at, wUV, hUV);
    el.page = this.page;
    el.box = { x: pos[0], y: pos[1], w: wUV, h: hUV };
    const letters = el.slices!.length;
    el.durationMs = opts.est_ms ?? Math.round(350 + letters * (kind === 'math' ? 170 : 120));
    this.add(el);
    if (opts.instant) this.finish(id);
    else if (opts.before) {
      // The spot is reserved (space manager) but nothing is drawn until the
      // teacher has turned/stepped into reach. Then the ink leads, the hand follows.
      el.waiting = true;
      try {
        await opts.before(this.firstPen(el), el.box);
      } finally {
        el.waiting = false;
      }
    }
    return new Promise<BoardElement>((resolve) => {
      if (el.state !== 'writing') return resolve(el);
      el.onDone = () => resolve(el);
    });
  }

  /** Where the pen starts on an element (board uv): right edge for RTL, left edge for LTR. */
  firstPen(el: BoardElement): [number, number] {
    const y = el.box.y + el.box.h * 0.55;
    return el.dir === 'rtl' ? [el.box.x + el.box.w, y] : [el.box.x, y];
  }

  private prepareText(el: BoardElement, text: string, fontPx: number, color: string) {
    const ctx = this.ctx;
    const fontFor = (dir: Dir) => `${fontPx}px ${dir === 'rtl' ? AR_FONT : LAT_FONT}, ${dir === 'rtl' ? LAT_FONT : AR_FONT}, sans-serif`;
    const measure = (s: string, dir: Dir) => {
      ctx.save();
      ctx.font = fontFor(dir);
      ctx.direction = dir;
      const w = ctx.measureText(s).width;
      ctx.restore();
      return w;
    };
    const layout = layoutLine(text, measure);
    const pad = Math.round(fontPx * 0.25);
    const lineH = Math.round(fontPx * 1.55);
    const c = document.createElement('canvas');
    c.width = Math.ceil(layout.width) + 2 * pad;
    c.height = lineH + 2 * pad;
    const g = c.getContext('2d')!;
    g.fillStyle = color;
    g.textBaseline = 'alphabetic';
    const base = pad + Math.round(fontPx * 1.08);
    for (const r of layout.runs) {
      g.font = fontFor(r.run.dir);
      g.direction = r.run.dir;
      g.textAlign = 'left';
      // Marker feel: tiny bleed.
      g.shadowColor = color;
      g.shadowBlur = 1.2;
      // Draw the run without its edge spaces (canvas places them unreliably in
      // RTL), at the position the measured layout gives the visible glyphs.
      const lead = r.run.text.length - r.run.text.trimStart().length;
      const trimmed = r.run.text.trim();
      const leadW = lead ? measure(r.run.text.slice(0, lead), r.run.dir) : 0;
      const tw = measure(trimmed, r.run.dir);
      const x = r.run.dir === 'rtl' ? r.left + r.width - leadW - tw : r.left + leadW;
      g.fillText(trimmed, pad + x, base);
    }
    el.img = c;
    el.imgPad = pad;
    el.dir = layout.para;
    el.letters = layout.letters.map((l) => ({ index: l.index, left: l.left + pad, right: l.right + pad }));
    el.slices = layout.letters.map((l) => ({
      x0: l.left + pad,
      x1: l.right + pad,
      dir: l.dir,
      weight: /\s/.test(l.g) ? 0.25 : Math.max(0.5, (l.right - l.left) / (fontPx * 0.45)),
      g: l.g,
      index: l.index,
    }));
  }

  private async prepareMath(el: BoardElement, tex: string, fontPx: number, color: string) {
    const m = await renderMath(tex, fontPx * 0.9, color);
    const pad = 4;
    el.img = m.image as BoardElement['img'];
    el.imgPad = pad;
    el.dir = 'ltr';
    // Equations are written LTR; split into pseudo-letters (one per symbol).
    const symbols = Math.max(1, tex.replace(/\\[a-zA-Z]+|[{}^_\s]/g, (s) => (s.startsWith('\\') ? 'x' : '')).length);
    const w = m.width - 2 * pad;
    el.slices = Array.from({ length: symbols }, (_, i) => ({
      x0: pad + (w * i) / symbols,
      x1: pad + (w * (i + 1)) / symbols,
      dir: 'ltr' as Dir,
      weight: 1,
    }));
    // Part lookup: render the prefix up to the part to find its horizontal span.
    el.mathPrefix = async (part: string) => {
      const i = tex.indexOf(part);
      if (i < 0) return null;
      try {
        const before = i > 0 ? (await renderMath(tex.slice(0, i), fontPx * 0.9, color)).width - 8 : 0;
        const upto = (await renderMath(tex.slice(0, i + part.length), fontPx * 0.9, color)).width - 8;
        return [pad + before, pad + Math.min(w, upto)];
      } catch {
        return [pad + (w * i) / tex.length, pad + (w * (i + part.length)) / tex.length];
      }
    };
  }

  // ------------------------------------------------------------------ shapes

  /** Hand-drawn shapes via rough.js, revealed along their path (the pen follows). */
  async draw(
    id: string,
    shape: ShapeKind,
    geom: DrawGeom,
    opts: { color?: InkColor; est_ms?: number; instant?: boolean; before?: (firstPen: [number, number], box: Box) => Promise<void> } = {},
  ): Promise<BoardElement> {
    this.erase(id, true);
    const P = (uv: [number, number]): [number, number] => [uv[0] * BOARD_PX.w, uv[1] * BOARD_PX.h];
    const o = { roughness: 1.1, bowing: 1.2, seed: this.seed++, curveStepCount: 18 };
    const d: ReturnType<RoughGenerator['line']>[] = [];
    const labels: Label[] = [];
    let box: Box;
    // Boxed shapes can use at:"auto" (space manager).
    const sz = geom.size ?? (shape === 'chart' ? [0.3, 0.45] : shape === 'table' ? [0.22, 0.16] : shape === 'image' ? [0.22, 0.3] : [0.15, 0.15]);
    const at: [number, number] = geom.at === 'auto' || (!geom.at && !geom.from) ? this.findSpace(sz[0], sz[1], 'ltr') : ((geom.at as [number, number] | undefined) ?? geom.from ?? [0.4, 0.4]);
    if (shape === 'line' || shape === 'arrow' || shape === 'underline') {
      const a = P(geom.from ?? at);
      const b = P(geom.to ?? [at[0] + sz[0], at[1]]);
      d.push(this.gen.line(a[0], a[1], b[0], b[1], o));
      if (shape === 'arrow') {
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const L = 34;
        for (const s of [-1, 1]) d.push(this.gen.line(b[0], b[1], b[0] - L * Math.cos(ang + s * 0.45), b[1] - L * Math.sin(ang + s * 0.45), o));
      }
      box = boxOfPts([a, b]);
    } else {
      const [x, y] = P(at);
      const w = sz[0] * BOARD_PX.w, h = sz[1] * BOARD_PX.h;
      box = boxOfPts([[x, y], [x + w, y + h]]);
      if (shape === 'rect') d.push(this.gen.rectangle(x, y, w, h, o));
      else if (shape === 'circle' || shape === 'ellipse') d.push(this.gen.ellipse(x + w / 2, y + h / 2, w, shape === 'circle' ? w : h, o));
      else if (shape === 'chart') this.buildChart(d, labels, x, y, w, h, geom, o);
      else if (shape === 'table') this.buildTable(d, labels, x, y, w, h, geom.rows ?? 'x,1,2;y,1,4', o);
    }
    const poly = d.flatMap((drawable) => opsToPolylines(drawable));
    const el: BoardElement = {
      id, kind: shape === 'image' ? 'image' : 'shape', page: this.page, box, state: 'writing', color: opts.color ?? 'ink',
      progress: 0, durationMs: opts.est_ms ?? (shape === 'chart' || shape === 'table' ? 1800 : 900),
      poly: shape === 'image' ? undefined : poly, polyLen: polyLength(poly), labels,
    };
    if (shape === 'image') {
      el.waiting = true; // until the picture is loaded
      loadBoardImage(geom.src ?? 'samples/parabola.svg').then((img) => {
        el.picture = img;
        el.waiting = false;
        this.dirty = true;
      });
    }
    this.add(el);
    if (opts.instant) this.finish(id);
    else if (opts.before) {
      const w0 = el.waiting;
      el.waiting = true;
      const f = el.poly?.[0]?.[0] ?? [(box.x + box.w / 2) * BOARD_PX.w, (box.y + box.h / 2) * BOARD_PX.h];
      try {
        await opts.before([f[0] / BOARD_PX.w, f[1] / BOARD_PX.h], box);
      } finally {
        // An image keeps waiting until its picture has loaded.
        el.waiting = shape === 'image' ? !el.picture && w0 : w0;
      }
    }
    return new Promise((resolve) => {
      if (el.state !== 'writing') return resolve(el);
      el.onDone = () => resolve(el);
    });
  }

  /** A hand-drawn line chart: axes, ticks, the curve y = fn(x) (or given points), root dots. */
  private buildChart(d: ReturnType<RoughGenerator['line']>[], labels: Label[], x: number, y: number, w: number, h: number, g: DrawGeom, o: object) {
    const [x0, x1] = g.xRange ?? [-6, 3];
    const f = g.fn ? compileFn(g.fn) : null;
    const pts: [number, number][] = g.points ?? (f ? Array.from({ length: 49 }, (_, i) => { const xv = x0 + ((x1 - x0) * i) / 48; return [xv, f(xv)] as [number, number]; }) : []);
    if (!pts.length) return;
    const ys = pts.map((p) => p[1]);
    let y0 = Math.min(0, ...ys), y1 = Math.max(0, ...ys);
    const pad = (y1 - y0) * 0.08 || 1;
    y0 -= pad; y1 += pad;
    const X = (v: number) => x + ((v - x0) / (x1 - x0)) * w;
    const Y = (v: number) => y + h - ((v - y0) / (y1 - y0)) * h;
    const ax = { ...o, roughness: 0.6 };
    d.push(this.gen.line(x, Y(0), x + w, Y(0), ax)); // x axis
    if (x0 <= 0 && x1 >= 0) d.push(this.gen.line(X(0), y + h, X(0), y, ax)); // y axis
    d.push(this.gen.curve(pts.map(([a, b]) => [X(a), Y(b)] as [number, number]), { ...o, roughness: 0.4 }));
    labels.push({ text: 'x', x: x + w - 6, y: Y(0) - 14, size: 34, at: 0.2 });
    if (x0 <= 0 && x1 >= 0) labels.push({ text: 'y', x: X(0) + 12, y: y + 30, size: 34, at: 0.3 });
    if (g.fn) labels.push({ text: `y = ${g.fn.replace(/\*/g, '').replace(/\^2/g, '²')}`, x: x + 10, y: y + 34, size: 32, at: 0.9 });
    // Roots: sign changes of the sampled curve.
    for (let i = 1; i < pts.length; i++) {
      const [xa, ya] = pts[i - 1], [xb, yb] = pts[i];
      if (ya === 0 || ya * yb < 0) {
        const xr = ya === 0 ? xa : xa - (ya * (xb - xa)) / (yb - ya);
        d.push(this.gen.circle(X(xr), Y(0), 16, { ...o, roughness: 0.5 }));
        labels.push({ text: String(Math.round(xr * 100) / 100), x: X(xr) - 10, y: Y(0) + 40, size: 30, at: 0.95 });
      }
    }
  }

  /** A small hand-drawn table; rows = "x,-5,0,2;y,0,-10,0". */
  private buildTable(d: ReturnType<RoughGenerator['line']>[], labels: Label[], x: number, y: number, w: number, h: number, rows: string, o: object) {
    const cells = rows.split(';').map((r) => r.split(','));
    const nr = cells.length, nc = Math.max(...cells.map((r) => r.length));
    const cw = w / nc, ch = h / nr;
    const t = { ...o, roughness: 0.7 };
    for (let r = 0; r <= nr; r++) d.push(this.gen.line(x, y + r * ch, x + w, y + r * ch, t));
    for (let c = 0; c <= nc; c++) d.push(this.gen.line(x + c * cw, y, x + c * cw, y + h, t));
    let k = 0;
    const total = nr * nc;
    cells.forEach((row, r) => row.forEach((txt, c) => {
      labels.push({ text: txt.trim(), x: x + c * cw + cw / 2, y: y + r * ch + ch * 0.66, size: Math.min(40, ch * 0.55), at: 0.45 + (0.5 * k++) / total, align: 'center', bold: c === 0 });
    }));
  }

  /** Board box (uv) of a part of an element ("x^2" inside "x^2+3x=10"), or the whole element. */
  async partBox(id: string, part?: string): Promise<Box | null> {
    const el = this.elements.get(id);
    if (!el) return null;
    if (!part) return { ...el.box };
    const pad = el.imgPad ?? 0;
    let span: [number, number] | null = null;
    if (el.kind === 'text' && el.letters && el.content) {
      const text = applyNumerals(el.content, this.numerals);
      const i = text.indexOf(applyNumerals(part, this.numerals));
      if (i >= 0) {
        // grapheme indices ≈ code-unit indices for this purpose (good enough for board text)
        const ls = el.letters.filter((l) => l.index >= i && l.index < i + part.length);
        if (ls.length) span = [Math.min(...ls.map((l) => l.left)), Math.max(...ls.map((l) => l.right))];
      }
    } else if (el.kind === 'math' && el.mathPrefix) {
      span = await el.mathPrefix(part);
    }
    if (!span) return { ...el.box };
    const toU = (px: number) => el.box.x + (px - pad) / BOARD_PX.w;
    return { x: toU(span[0]), y: el.box.y, w: (span[1] - span[0]) / BOARD_PX.w, h: el.box.h };
  }

  /** Mark part of an element: a rough ellipse drawn around it (pen follows), element state → selected. */
  async highlight(id: string, part?: string, opts: { color?: InkColor; est_ms?: number; instant?: boolean } = {}): Promise<BoardElement | null> {
    const el = this.elements.get(id);
    const b = await this.partBox(id, part);
    if (!el || !b) return null;
    el.state = el.state === 'writing' ? 'writing' : 'selected';
    const padU = 0.012, padV = 0.012;
    const hl = await this.draw(`${id}#hl`, 'ellipse', { at: [b.x - padU, b.y - padV], size: [b.w + 2 * padU, b.h + 2 * padV] }, { color: opts.color ?? 'highlight', est_ms: opts.est_ms ?? 800, instant: opts.instant });
    hl.kind = 'highlight';
    return hl;
  }

  // ------------------------------------------------------------------ erase / clear

  erase(id: string, immediate = false): void {
    const el = this.elements.get(id);
    if (!el) return;
    if (el === this.activeZone) this.activeZone = null;
    if (immediate) {
      this.elements.delete(id);
      this.order = this.order.filter((x) => x !== id);
    } else {
      el.state = 'erased';
      el.fade = 1;
    }
    const hl = this.elements.get(`${id}#hl`);
    if (hl) this.erase(hl.id, immediate);
    this.dirty = true;
  }

  clear(): void {
    for (const id of [...this.order]) this.erase(id, true);
    this.page = 0;
    this.pages = 1;
    this.activeZone = null;
    this.pen = null;
    this.dirty = true;
  }

  /** Jump an element to its final state (late events, or `instant`). */
  finish(id: string): void {
    const el = this.elements.get(id);
    if (!el || el.state !== 'writing') return;
    el.progress = 1;
    el.state = 'done';
    if (this.pen?.elementId === id) this.pen = null;
    el.onDone?.();
    el.onDone = undefined;
    this.dirty = true;
  }

  // ------------------------------------------------------------------ hand-over

  /** board.handover: a dashed zone where the student writes. */
  handover(id: string, zone: 'right' | 'left' | 'bottom' | [number, number, number, number]): BoardElement {
    this.erase(id, true);
    const box: Box = Array.isArray(zone)
      ? { x: zone[0], y: zone[1], w: zone[2], h: zone[3] }
      : zone === 'left' ? { x: 0.04, y: 0.42, w: 0.36, h: 0.5 }
      : zone === 'bottom' ? { x: 0.1, y: 0.62, w: 0.8, h: 0.33 }
      : { x: 0.6, y: 0.42, w: 0.36, h: 0.5 };
    const el: BoardElement = { id, kind: 'zone', page: this.page, box, state: 'done', color: 'student', progress: 1, durationMs: 0 };
    this.add(el);
    this.activeZone = el;
    return el;
  }

  zoneActive(): BoardElement | null {
    return this.activeZone;
  }

  endHandover(): void {
    this.activeZone = null;
    this.dirty = true;
  }

  /** Pointer input from the student (finger, pen or mouse), in board uv. */
  studentPointer(type: 'down' | 'move' | 'up', uv: [number, number], pointerType = 'mouse'): boolean {
    const z = this.activeZone;
    const inside = !!z && uv[0] >= z.box.x && uv[0] <= z.box.x + z.box.w && uv[1] >= z.box.y && uv[1] <= z.box.y + z.box.h;
    const px: [number, number] = [uv[0] * BOARD_PX.w, uv[1] * BOARD_PX.h];
    if (type === 'down' && inside) {
      const id = `${z!.id}.s${++this.strokeSeq}`;
      this.currentStroke = { id, kind: 'stroke', page: this.page, box: { ...z!.box }, state: 'done', color: 'student', progress: 1, durationMs: 0, poly: [[px]], polyLen: 0 };
      (this.currentStroke as BoardElement & { pointerType?: string }).pointerType = pointerType;
      this.add(this.currentStroke);
      return true;
    }
    if (type === 'move' && this.currentStroke) {
      if (inside) this.currentStroke.poly![0].push(px);
      this.dirty = true;
      return true;
    }
    if (type === 'up' && this.currentStroke) {
      const s = this.currentStroke;
      this.currentStroke = null;
      const pts = s.poly![0].map(([x, y]) => [round3(x / BOARD_PX.w), round3(y / BOARD_PX.h)]);
      this.onStudent('student.stroke', { zone: z?.id ?? null, id: s.id, points: pts, pointer: (s as BoardElement & { pointerType?: string }).pointerType });
      return true;
    }
    return false;
  }

  /** student.submit: the zone's image (PNG data URL) + its strokes. */
  submitZone(): Record<string, unknown> | null {
    const z = this.activeZone;
    if (!z) return null;
    this.compose();
    const c = document.createElement('canvas');
    const sx = Math.round(z.box.x * BOARD_PX.w), sy = Math.round(z.box.y * BOARD_PX.h);
    c.width = Math.round(z.box.w * BOARD_PX.w);
    c.height = Math.round(z.box.h * BOARD_PX.h);
    c.getContext('2d')!.drawImage(this.canvas, sx, sy, c.width, c.height, 0, 0, c.width, c.height);
    const strokes = this.list().filter((e) => e.kind === 'stroke' && e.id.startsWith(`${z.id}.`)).length;
    const payload = { zone: z.id, strokes, image: c.toDataURL('image/png') };
    this.onStudent('student.submit', payload);
    return payload;
  }

  // ------------------------------------------------------------------ space manager

  /**
   * `at:"auto"`: find a free spot in reading order (top-right first for Arabic,
   * top-left for English). When the page is full, turn to a new page.
   */
  findSpace(w: number, h: number, dir: Dir): [number, number] {
    const m = 0.04, gap = 0.02, step = 0.02;
    const occupied = this.list().filter((e) => e.page === this.page && e.state !== 'erased' && e.kind !== 'stroke').map((e) => e.box);
    if (this.activeZone) occupied.push(this.activeZone.box);
    const free = (x: number, y: number) => occupied.every((b) => x + w + gap <= b.x || x >= b.x + b.w + gap || y + h + gap <= b.y || y >= b.y + b.h + gap);
    for (let y = m; y + h <= 1 - m + 1e-9; y += step) {
      if (dir === 'rtl') {
        for (let x = 1 - m - w; x >= m - 1e-9; x -= step) if (free(x, y)) return [round3(x), round3(y)];
      } else {
        for (let x = m; x + w <= 1 - m + 1e-9; x += step) if (free(x, y)) return [round3(x), round3(y)];
      }
    }
    // Page full → new page (old pages are kept in the model).
    this.page = this.pages++;
    this.activeZone = null;
    this.dirty = true;
    this.onPage(this.page);
    return dir === 'rtl' ? [round3(1 - m - w), m] : [m, m];
  }

  // ------------------------------------------------------------------ frame update

  private add(el: BoardElement) {
    this.elements.set(el.id, el);
    this.order.push(el.id);
    this.dirty = true;
  }

  /** Advance animations; returns true if the texture must be re-uploaded. */
  update(dtMs: number): boolean {
    let pen: PenTip | null = null;
    for (const el of this.list()) {
      if (el.state === 'writing' && !el.waiting) {
        el.progress = Math.min(1, el.progress + dtMs / Math.max(1, el.durationMs));
        pen = this.penFor(el) ?? pen;
        this.dirty = true;
        if (el.progress >= 1) {
          el.state = el.kind === 'highlight' ? 'selected' : 'done';
          el.onDone?.();
          el.onDone = undefined;
        }
      } else if (el.state === 'erased' && el.fade !== undefined) {
        el.fade -= dtMs / 350;
        this.dirty = true;
        if (el.fade <= 0) {
          this.elements.delete(el.id);
          this.order = this.order.filter((x) => x !== el.id);
        }
      }
    }
    this.pen = pen;
    if (this.dirty) {
      this.compose();
      this.dirty = false;
      return true;
    }
    return false;
  }

  /** Where the pen is for an element in progress (board uv). */
  private penFor(el: BoardElement): PenTip | null {
    if (el.slices && el.img) {
      const { slice, local } = locate(el.slices, el.progress);
      if (!slice) return null;
      const pad = el.imgPad!;
      const xPx = slice.dir === 'ltr' ? slice.x0 + (slice.x1 - slice.x0) * local : slice.x1 - (slice.x1 - slice.x0) * local;
      const hPx = el.img.height - 2 * pad;
      // Pen-stroke feel: the tip moves up and down through the letter body.
      const wig = 0.5 + 0.28 * Math.sin(local * Math.PI * 2 * (slice.weight > 1.2 ? 2 : 1) + (slice.index ?? 0));
      const yPx = pad + hPx * (0.22 + 0.5 * wig);
      return {
        uv: [el.box.x + (xPx - pad) / BOARD_PX.w, el.box.y + (yPx - pad) / BOARD_PX.h],
        elementId: el.id,
        down: !slice.g || !/\s/.test(slice.g),
      };
    }
    if (el.poly) {
      const p = pointAlong(el.poly, el.polyLen! * el.progress);
      return p ? { uv: [p[0] / BOARD_PX.w, p[1] / BOARD_PX.h], elementId: el.id, down: true } : null;
    }
    return null;
  }

  // ------------------------------------------------------------------ drawing

  private compose() {
    const g = this.ctx;
    const { w, h } = BOARD_PX;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#fdfdfb');
    grad.addColorStop(1, '#f1f3f2');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);

    for (const el of this.list()) {
      if (el.page !== this.page) continue;
      g.save();
      if (el.state === 'erased') g.globalAlpha = Math.max(0, el.fade ?? 0);
      if (el.kind === 'zone') this.drawZone(el);
      else if (el.kind === 'image') this.drawPicture(el);
      else if (el.slices && el.img) this.drawSlices(el);
      else if (el.poly) this.drawPoly(el);
      if (el.labels?.length) this.drawLabels(el);
      g.restore();
    }
    if (this.pages > 1) {
      g.fillStyle = 'rgba(40,50,70,0.45)';
      g.font = `34px ${LAT_FONT}, sans-serif`;
      g.direction = 'ltr';
      g.fillText(`${this.page + 1}/${this.pages}`, 24, h - 24);
    }
  }

  private drawSlices(el: BoardElement) {
    const g = this.ctx;
    const pad = el.imgPad!;
    const ox = el.box.x * BOARD_PX.w - pad;
    const oy = el.box.y * BOARD_PX.h - pad;
    const img = el.img!;
    if (el.state === 'selected') {
      g.fillStyle = 'rgba(255,214,10,0.22)';
      g.fillRect(ox, oy, img.width, img.height);
    }
    if (el.progress >= 1) {
      g.drawImage(img, ox, oy);
      return;
    }
    const { idx, local } = locate(el.slices!, el.progress);
    const H = img.height;
    for (let i = 0; i < el.slices!.length; i++) {
      const s = el.slices![i];
      let a = s.x0, b = s.x1;
      if (i === idx) {
        const cut = (s.x1 - s.x0) * local;
        if (s.dir === 'ltr') b = s.x0 + cut;
        else a = s.x1 - cut;
      } else if (i > idx) continue;
      // Slices overlap at joins (Arabic connections): draw a hair wider.
      a = Math.max(0, a - 0.5);
      b = Math.min(img.width, b + 0.5);
      if (b - a < 0.5) continue;
      g.drawImage(img, a, 0, b - a, H, ox + a, oy, b - a, H);
      if (i === idx) {
        // Soft, pen-like leading edge: a short feather beyond the cut.
        const F = 4, step = 3;
        for (let f = 1; f <= F; f++) {
          const fa = s.dir === 'ltr' ? b + (f - 1) * step : a - f * step;
          if (fa < 0 || fa + step > img.width) break;
          g.save();
          g.globalAlpha *= 0.7 * (1 - f / (F + 1));
          g.drawImage(img, fa, 0, step, H, ox + fa, oy, step, H);
          g.restore();
        }
      }
    }
  }

  private drawPoly(el: BoardElement) {
    const g = this.ctx;
    g.strokeStyle = COLORS[el.color];
    g.lineWidth = el.kind === 'stroke' ? 6 : el.kind === 'highlight' ? 5 : 6;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    let budget = el.progress >= 1 ? Infinity : el.polyLen! * el.progress;
    for (const line of el.poly!) {
      if (budget <= 0) break;
      g.beginPath();
      g.moveTo(line[0][0], line[0][1]);
      if (line.length === 1) g.lineTo(line[0][0] + 0.1, line[0][1]);
      for (let i = 1; i < line.length; i++) {
        const seg = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
        if (seg > budget) {
          const t = budget / seg;
          g.lineTo(line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t);
          budget = 0;
          break;
        }
        budget -= seg;
        g.lineTo(line[i][0], line[i][1]);
      }
      g.stroke();
    }
  }

  /** Images fade and scale in (no pen). */
  private drawPicture(el: BoardElement) {
    const g = this.ctx;
    const x = el.box.x * BOARD_PX.w, y = el.box.y * BOARD_PX.h, w = el.box.w * BOARD_PX.w, h = el.box.h * BOARD_PX.h;
    if (!el.picture) {
      g.strokeStyle = '#c8ccd4';
      g.setLineDash([12, 10]);
      g.strokeRect(x, y, w, h);
      g.setLineDash([]);
      return;
    }
    const p = easeOut(Math.min(1, el.progress));
    const iw = el.picture.width || w, ih = el.picture.height || h;
    const k = Math.min(w / iw, h / ih) * (0.9 + 0.1 * p);
    g.globalAlpha *= p;
    g.drawImage(el.picture, x + (w - iw * k) / 2, y + (h - ih * k) / 2, iw * k, ih * k);
  }

  private drawLabels(el: BoardElement) {
    const g = this.ctx;
    g.fillStyle = COLORS[el.color];
    g.direction = 'ltr';
    for (const l of el.labels!) {
      if (el.progress < l.at) continue;
      g.font = `${l.bold ? '700 ' : ''}${Math.round(l.size)}px ${LAT_FONT}, ${AR_FONT}, sans-serif`;
      g.textAlign = l.align ?? 'left';
      g.fillText(applyNumerals(l.text, this.numerals), l.x, l.y);
    }
    g.textAlign = 'left';
  }

  private drawZone(el: BoardElement) {
    const g = this.ctx;
    const x = el.box.x * BOARD_PX.w, y = el.box.y * BOARD_PX.h, w = el.box.w * BOARD_PX.w, h = el.box.h * BOARD_PX.h;
    const active = el === this.activeZone;
    g.fillStyle = active ? 'rgba(123,44,191,0.06)' : 'rgba(0,0,0,0.02)';
    g.fillRect(x, y, w, h);
    g.setLineDash([26, 18]);
    g.lineWidth = 6;
    g.strokeStyle = active ? '#7b2cbf' : '#9a9aa5';
    g.strokeRect(x, y, w, h);
    g.setLineDash([]);
    g.fillStyle = active ? '#7b2cbf' : '#9a9aa5';
    g.font = `40px ${AR_FONT}, sans-serif`;
    g.direction = 'rtl';
    g.textAlign = 'right';
    g.fillText('مساحتك', x + w - 18, y + 50);
    g.textAlign = 'left';
  }
}

// ---------------------------------------------------------------------- helpers

function locate(slices: Slice[], progress: number): { idx: number; slice: Slice | null; local: number } {
  const total = slices.reduce((a, s) => a + s.weight, 0);
  let t = progress * total;
  for (let i = 0; i < slices.length; i++) {
    if (t <= slices[i].weight || i === slices.length - 1) return { idx: i, slice: slices[i], local: Math.min(1, t / slices[i].weight) };
    t -= slices[i].weight;
  }
  return { idx: -1, slice: null, local: 0 };
}

function opsToPolylines(d: { sets: { type: string; ops: { op: string; data: number[] }[] }[] }): [number, number][][] {
  const out: [number, number][][] = [];
  for (const set of d.sets) {
    if (set.type !== 'path') continue;
    let cur: [number, number][] = [];
    let last: [number, number] = [0, 0];
    for (const op of set.ops) {
      if (op.op === 'move') {
        if (cur.length > 1) out.push(cur);
        last = [op.data[0], op.data[1]];
        cur = [last];
      } else if (op.op === 'lineTo') {
        last = [op.data[0], op.data[1]];
        cur.push(last);
      } else if (op.op === 'bcurveTo') {
        const [x1, y1, x2, y2, x, y] = op.data;
        const p0 = last;
        for (let i = 1; i <= 8; i++) {
          const t = i / 8, u = 1 - t;
          cur.push([
            u * u * u * p0[0] + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
            u * u * u * p0[1] + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
          ]);
        }
        last = [x, y];
      }
    }
    if (cur.length > 1) out.push(cur);
  }
  return out;
}

function polyLength(poly: [number, number][][]): number {
  let L = 0;
  for (const line of poly) for (let i = 1; i < line.length; i++) L += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  return L;
}

function pointAlong(poly: [number, number][][], dist: number): [number, number] | null {
  let last: [number, number] | null = null;
  for (const line of poly) {
    for (let i = 1; i < line.length; i++) {
      const seg = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
      if (dist <= seg) {
        const t = seg > 0 ? dist / seg : 0;
        return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
      }
      dist -= seg;
      last = line[i];
    }
  }
  return last;
}

function boxOfPts(pts: [number, number][]): Box {
  const xs = pts.map((p) => p[0] / BOARD_PX.w), ys = pts.map((p) => p[1] / BOARD_PX.h);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function clampAt(at: [number, number], w: number, h: number): [number, number] {
  return [Math.min(Math.max(0, at[0]), Math.max(0, 1 - w)), Math.min(Math.max(0, at[1]), Math.max(0, 1 - h))];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const roundBox = (b: Box) => ({ x: round3(b.x), y: round3(b.y), w: round3(b.w), h: round3(b.h) });

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** y = f(x) from a whitelisted expression ("x^2+3x-10"): digits, x, + - * / ^ ( ) . only. */
export function compileFn(expr: string): ((x: number) => number) | null {
  const e = expr.replace(/\s/g, '');
  if (!/^[0-9x+\-*/^().]+$/.test(e)) return null;
  const js = e
    .replace(/(\d)(x|\()/g, '$1*$2') // 3x → 3*x
    .replace(/\)(x|\d|\()/g, ')*$1')
    .replace(/x(\d|\()/g, 'x*$1')
    .replace(/\^/g, '**');
  try {
    const f = new Function('x', `return (${js});`) as (x: number) => number;
    return Number.isFinite(f(1)) ? f : null;
  } catch {
    return null;
  }
}

/** Load a board picture. Cross-origin images must allow CORS, or the board texture would be tainted. */
function loadBoardImage(src: string): Promise<HTMLImageElement | HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 2;
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0, 2, 2);
        g.getImageData(0, 0, 1, 1); // throws if the image would taint the board
        resolve(img);
      } catch {
        console.warn('[board] image would taint the board (no CORS):', src);
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = /^(https?:|data:|\/)/.test(src) ? src : `./${src}`;
  });
}
