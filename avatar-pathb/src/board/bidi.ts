/**
 * A deliberately small bidi helper for one line of board text.
 *
 * The browser's canvas `fillText` already does Arabic shaping and bidi when a
 * whole string is drawn. But to WRITE the text letter by letter like a teacher
 * we need to know where each letter sits and in which order a hand writes them:
 * the Arabic part right-to-left, then (jumping left) an embedded equation
 * left-to-right. So we split the line into directional runs (a two-level
 * subset of UAX #9 that is enough for "Arabic sentence + Latin/maths inside" and
 * the reverse) and lay the runs out ourselves.
 */

export type Dir = 'rtl' | 'ltr';

const STRONG_R = /[֐-׿؀-ٟٮ-ەۥۦۮۯۺ-ۿ܀-ࣿיִ-﷿ﹰ-﻿]/;
const STRONG_L = /[A-Za-zÀ-ɏͰ-Ͽ]/;
/** Digits (Western and Arabic-Indic) behave as LTR numbers inside both kinds of text. */
const NUMBER = /[0-9٠-٩۰-۹²³¹]/;
/** Arabic combining marks (harakat, shadda, superscript alef) must stay with their base letter. */
const MARK = /[ً-ٰٟۖ-ۭ]/;

type Cls = 'R' | 'L' | 'N';
function cls(ch: string): Cls {
  if (STRONG_R.test(ch)) return 'R';
  if (STRONG_L.test(ch) || NUMBER.test(ch)) return 'L';
  return 'N';
}

export function paragraphDir(text: string): Dir {
  for (const ch of text) {
    const c = cls(ch);
    if (c === 'R') return 'rtl';
    if (c === 'L' && !NUMBER.test(ch)) return 'ltr';
  }
  // Only digits/neutral: numbers read LTR.
  return 'ltr';
}

/** Split into grapheme clusters (keeps harakat with their letter). */
export function graphemes(text: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l: string, o: object) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
  if (Seg) return [...new Seg('ar', { granularity: 'grapheme' }).segment(text)].map((s) => s.segment);
  const out: string[] = [];
  for (const ch of text) {
    if (out.length && MARK.test(ch)) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
}

export interface Run {
  dir: Dir;
  text: string;
  /** Index of the first grapheme of this run in the logical grapheme list. */
  start: number;
  graphemes: string[];
}

/** Logical-order runs with resolved directions (neutrals between same-direction strongs take it, else the paragraph direction). */
export function splitRuns(text: string, para: Dir = paragraphDir(text)): Run[] {
  const gs = graphemes(text);
  const c = gs.map((g) => cls([...g][0]));
  const paraCls: Cls = para === 'rtl' ? 'R' : 'L';
  const resolved: Cls[] = c.slice();
  for (let i = 0; i < resolved.length; i++) {
    if (resolved[i] !== 'N') continue;
    let j = i;
    while (j < resolved.length && c[j] === 'N') j++;
    const before = i > 0 ? resolved[i - 1] : paraCls;
    const after = j < c.length ? c[j] : paraCls;
    const r: Cls = before === after ? before : paraCls;
    for (let k = i; k < j; k++) resolved[k] = r;
    i = j - 1;
  }
  const runs: Run[] = [];
  resolved.forEach((r, i) => {
    const dir: Dir = r === 'R' ? 'rtl' : 'ltr';
    const last = runs[runs.length - 1];
    if (last && last.dir === dir) {
      last.graphemes.push(gs[i]);
      last.text += gs[i];
    } else {
      runs.push({ dir, text: gs[i], start: i, graphemes: [gs[i]] });
    }
  });
  return runs;
}

export interface LetterBox {
  /** Logical grapheme index. */
  index: number;
  g: string;
  /** Left and right edges in px, relative to the line's left edge. */
  left: number;
  right: number;
  /** Writing direction of this letter (the edge the pen starts from). */
  dir: Dir;
}

export interface LineLayout {
  para: Dir;
  width: number;
  runs: { run: Run; left: number; width: number }[];
  /** In writing order (= logical order). */
  letters: LetterBox[];
}

/**
 * Lay a line out visually. `measure(text, dir)` returns the advance width of a
 * string drawn in that direction (canvas measureText in the browser, a stub in
 * unit tests).
 */
export function layoutLine(text: string, measure: (s: string, dir: Dir) => number): LineLayout {
  const para = paragraphDir(text);
  const runs = splitRuns(text, para);
  const widths = runs.map((r) => measure(r.text, r.dir));
  const total = widths.reduce((a, b) => a + b, 0);
  const placed: LineLayout['runs'] = [];
  // Visual order: for an RTL paragraph the first run is right-most.
  let cursor = para === 'rtl' ? total : 0;
  runs.forEach((run, i) => {
    const w = widths[i];
    const left = para === 'rtl' ? cursor - w : cursor;
    placed.push({ run, left, width: w });
    cursor = para === 'rtl' ? cursor - w : cursor + w;
  });
  const letters: LetterBox[] = [];
  for (const p of placed) {
    const gs = p.run.graphemes;
    // Prefix widths give letter edges; enforce monotonic and exact total.
    const pre: number[] = [0];
    for (let i = 1; i <= gs.length; i++) pre.push(Math.max(pre[i - 1], measure(gs.slice(0, i).join(''), p.run.dir)));
    const scale = pre[gs.length] > 0 ? p.width / pre[gs.length] : 0;
    for (let i = 0; i < gs.length; i++) {
      const a = pre[i] * scale, b = pre[i + 1] * scale;
      const left = p.run.dir === 'rtl' ? p.left + p.width - b : p.left + a;
      const right = p.run.dir === 'rtl' ? p.left + p.width - a : p.left + b;
      letters.push({ index: p.run.start + i, g: gs[i], left, right, dir: p.run.dir });
    }
  }
  return { para, width: total, runs: placed, letters };
}

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** The per-school numerals setting: Arabic-Indic (٠١٢) or Western (012). */
export function applyNumerals(text: string, mode: 'arabic' | 'western'): string {
  if (mode === 'arabic') return text.replace(/[0-9]/g, (d) => AR_DIGITS[+d]);
  return text.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}
