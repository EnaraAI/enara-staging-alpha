import { describe, expect, it } from 'vitest';
import { Director, estimateMs, parseMarkerBody, parseMarkup } from '../src/stream/Director';
import { BOARD_WRITE_KEYS, validateEvent } from '../src/stream/types';

// The document's example, in formal Arabic (ENARA product text is fusha).
const DOC_EXAMPLE =
  'هيا لنكتب المعادلة [[write id=eq1 at=0.30,0.20 math="x^2+3x=10"]] على السبورة. ' +
  'انظروا إلى هذا الحد [[highlight eq1 part="x^2"]] إنه الحد التربيعي. ' +
  'والآن جرّب أنت [[board.handover zone=right]] واكتب الخطوة التالية.';

describe('Director marker parser', () => {
  it('parses verbs, positionals and quoted args', () => {
    expect(parseMarkerBody('write id=eq1 at=0.30,0.20 math="x^2+3x=10"')).toEqual({
      verb: 'write', positional: [], args: { id: 'eq1', at: '0.30,0.20', math: 'x^2+3x=10' },
    });
    expect(parseMarkerBody('highlight eq1 part="x^2"')).toEqual({ verb: 'highlight', positional: ['eq1'], args: { part: 'x^2' } });
    expect(parseMarkerBody('write id=t1 text="المعادلة x²+3x=10"').args.text).toBe('المعادلة x²+3x=10');
  });
  it('strips markers from the speech and anchors each to the word before it', () => {
    const p = parseMarkup(DOC_EXAMPLE);
    expect(p.spoken).not.toContain('[[');
    expect(p.markers.map((m) => [m.verb, m.word])).toEqual([['write', 3], ['highlight', 9], ['board.handover', 15]]);
    expect(p.words[2]).toBe('المعادلة');
    expect(p.words[8]).toBe('الحد');
  });
  it('produces the document’s exact board.write event', () => {
    const d = new Director(42).direct('هيا لنكتب المعادلة [[write id=eq1 at=0.30,0.20 math="x^2+3x=10"]] على السبورة.', { utt: 'u7' });
    const w = d.events.find((e) => e.type === 'board.write')!;
    expect(Object.keys(w)).toEqual([...BOARD_WRITE_KEYS]);
    expect(JSON.stringify({ ...w, seq: 42 })).toBe(
      '{"v":1,"seq":42,"utt":"u7","type":"board.write","anchor":{"word":3},"id":"eq1","kind":"math","content":"x^2+3x=10","at":[0.3,0.2],"size":"m","color":"ink","est_ms":2400,"blocking":false}',
    );
  });
  it('emits utt.start / utt.words / … / utt.end with increasing seq', () => {
    const d = new Director().direct(DOC_EXAMPLE);
    const types = d.events.map((e) => e.type);
    expect(types[0]).toBe('utt.start');
    expect(types[1]).toBe('utt.words');
    expect(types.at(-1)).toBe('utt.end');
    expect(types).toContain('board.highlight');
    expect(types).toContain('board.handover');
    const seqs = d.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(d.events.at(-1)!.anchor.word).toBe(d.words.length);
    for (const e of d.events) expect(validateEvent(e)).toBeNull();
    const h = d.events.find((e) => e.type === 'board.highlight')!;
    expect(h).toMatchObject({ id: 'eq1', part: 'x^2', anchor: { word: 9 } });
    expect(d.events.find((e) => e.type === 'board.handover')).toMatchObject({ zone: 'right', anchor: { word: 15 } });
  });
  it('handles at=auto, blocking, gesture and unknown markers', () => {
    const d = new Director().direct('أ [[write id=a at=auto text="ب" blocking=true]] [[gesture thinking est_ms=2000 blocking]] [[dance]] ج');
    const w = d.events.find((e) => e.type === 'board.write')!;
    expect(w.at).toBe('auto');
    expect(w.blocking).toBe(true);
    expect(d.events.find((e) => e.type === 'body.gesture')).toMatchObject({ name: 'thinking', est_ms: 2000, blocking: true });
    expect(d.warnings).toEqual(['unknown marker [[dance]]']);
  });
  it('estimates writing time (≈300 ms per maths symbol)', () => {
    expect(estimateMs('math', 'x^2+3x=10')).toBe(2400);
    expect(estimateMs('text', 'المعادلة')).toBe(300 + 8 * 150);
  });
  it('supports appear/hand modes and rich board.draw content', () => {
    const d = new Director().direct(
      'أ [[write id=s1 at=0.33,0.30 math="x=2" mode=hand]] ب [[draw chart id=g1 at=0.04,0.40 size=0.30,0.52 fn="x^2+3x-10" x=-6,3]] ' +
        'ج [[draw table id=tb1 rows="x,-5,0,2;y,0,-10,0"]] د [[draw image src=samples/triangle.svg]] هـ [[draw math math="\\frac{1}{2}"]]',
    );
    const w = d.events.find((e) => e.id === 's1')!;
    expect(Object.keys(w).at(-1)).toBe('mode');
    expect(w.mode).toBe('hand');
    expect(validateEvent(w)).toBeNull();
    const plain = d.events.find((e) => e.type === 'board.write' && e.id !== 's1')!;
    expect('mode' in plain).toBe(false); // appear = default, omitted: the document's exact shape
    expect(d.events.find((e) => e.id === 'g1')).toMatchObject({ type: 'board.draw', shape: 'chart', fn: 'x^2+3x-10', x: [-6, 3], at: [0.04, 0.4] });
    expect(d.events.find((e) => e.id === 'tb1')).toMatchObject({ shape: 'table', rows: 'x,-5,0,2;y,0,-10,0', at: 'auto' });
    expect(d.events.find((e) => e.shape === 'image')).toMatchObject({ src: 'samples/triangle.svg' });
    expect(d.events.filter((e) => e.type === 'board.write' && e.kind === 'math').length).toBe(2);
    expect(validateEvent({ ...w, mode: 'fly' })).toMatch(/mode/);
  });
  it('rejects a wrong protocol version', () => {
    const e = new Director().direct('مرحبا').events[0];
    expect(validateEvent({ ...e, v: 2 })).toMatch(/version/);
  });
});
