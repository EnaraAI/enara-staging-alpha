import { describe, expect, it } from 'vitest';
import { applyNumerals, layoutLine, paragraphDir, splitRuns } from '../src/board/bidi';

// Fake monospace measure: every grapheme is 10 px.
const measure = (s: string) => [...new Intl.Segmenter('ar', { granularity: 'grapheme' }).segment(s)].length * 10;

describe('board bidi', () => {
  const T = 'المعادلة x²+3x=10';
  it('finds the paragraph direction', () => {
    expect(paragraphDir(T)).toBe('rtl');
    expect(paragraphDir('Solve x²+3x=10 بالتحليل')).toBe('ltr');
    expect(paragraphDir('10 + 3')).toBe('ltr');
  });
  it('splits an Arabic sentence with an equation into RTL + LTR runs', () => {
    const runs = splitRuns(T);
    expect(runs.map((r) => [r.dir, r.text])).toEqual([['rtl', 'المعادلة '], ['ltr', 'x²+3x=10']]);
  });
  it('lays the RTL run on the right and writes the equation left-to-right', () => {
    const l = layoutLine(T, measure);
    expect(l.width).toBe(170);
    const [ar, eq] = l.runs;
    expect(ar.left).toBe(80); // right part of the line
    expect(eq.left).toBe(0);
    // Writing order = logical order: first Arabic letter is right-most …
    expect(l.letters[0].right).toBe(170);
    expect(l.letters[1].right).toBe(l.letters[0].left);
    // … then the pen jumps left and the equation goes left → right.
    const x = l.letters.find((c) => c.g === 'x')!;
    expect(x.left).toBe(0);
    expect(x.dir).toBe('ltr');
    expect(l.letters.at(-1)!.right).toBe(80);
  });
  it('keeps harakat with their letter', () => {
    const runs = splitRuns('مُعَلِّم');
    expect(runs[0].graphemes.length).toBe(4);
  });
  it('converts numerals both ways', () => {
    expect(applyNumerals('x²+3x=10', 'arabic')).toBe('x²+٣x=١٠');
    expect(applyNumerals('٣x=١٠', 'western')).toBe('3x=10');
  });
});

import { compileFn } from '../src/board/BoardEngine';
describe('chart function parser (whitelisted)', () => {
  it('evaluates simple polynomials and rejects code', () => {
    const f = compileFn('x^2+3x-10')!;
    expect(f(2)).toBe(0);
    expect(f(-5)).toBe(0);
    expect(f(0)).toBe(-10);
    expect(compileFn('alert(1)')).toBeNull();
    expect(compileFn('2(x+1)')!(1)).toBe(4);
  });
});
