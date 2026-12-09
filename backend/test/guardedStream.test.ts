import { describe, expect, it } from 'vitest';
import { guardedEmitter } from '../src/services/guardedStream';

// Speed step 6: the avatar speaks each sentence once the lesson guards keep it, one sentence behind, and nothing a guard removes.
const feed = (em: ReturnType<typeof guardedEmitter>, pieces: string[]) => { const out: string[] = []; for (const p of pieces) { const x = em.push(p); if (x) out.push(x); } const r = em.end(); if (r) out.push(r); return out; };
describe('guarded sentence stream', () => {
  it('speaks sentence by sentence, one behind, and the whole reply in the end', () => {
    const em = guardedEmitter((t) => ({ text: t }));
    const out = feed(em, ['Nice try. ', 'Check the first ', 'letter. ', 'Write it again.']);
    // 9 Dec 2026: the first sentence goes as soon as the second starts; the second still waits for the third.
    expect(out).toEqual(['Nice try. ', 'Check the first letter. Write it again.']);
    expect(em.diverged).toBe(false);
  });
  it('a sentence the guards remove is never spoken, even if it came first (bare praise before a correction)', () => {
    const guard = (t: string) => ({ text: /check/i.test(t) ? t.replace(/^Good\.\s*/, '') : t }); // like removeMixedPraise
    const out = feed(guardedEmitter(guard), ['Good. ', 'Check the first letter. ', 'Try again.']);
    expect(out.join('')).toBe('Check the first letter. Try again.');
  });
  it('what the final guards add (the closing ask) is spoken at the end', () => {
    const guard = (t: string) => ({ text: /again\.$/.test(t) ? `${t} Now say the rule in your own words.` : t });
    const out = feed(guardedEmitter(guard), ['Good try. ', 'Say it again.']);
    expect(out.join('')).toBe('Good try. Say it again. Now say the rule in your own words.');
  });
  it('nothing is spoken twice when a late guard changes what was already said (counted as diverged)', () => {
    let n = 0; const guard = (t: string) => ({ text: ++n > 2 ? t.replace('A first.', 'Changed.') : t });
    const em = guardedEmitter(guard);
    const out = feed(em, ['A first. ', 'B second. ', 'C third.']);
    expect(out.join('')).toBe('A first. ');
    expect(em.diverged).toBe(true);
  });

  it('end-to-end streaming: the first sentence goes when the next one STARTS, not when it ends; later ones keep the full look-ahead', () => {
    const em = guardedEmitter((t) => ({ text: t }));
    expect(em.push('Nice try. ')).toBe('');
    expect(em.push('Check')).toBe('Nice try. '); // one word of the next sentence is enough
    expect(em.push(' the first ')).toBe('');
    expect(em.push('letter. ')).toBe('');
    expect(em.push('Write')).toBe(''); // the second still waits for the third to END
    expect(em.push(' it again. ')).toBe('Check the first letter. ');
    expect(em.end()).toBe('Write it again.');
  });
  it('the answer-hiding guard still runs on the first sentence: a first sentence it removes is never spoken early', () => {
    const hide = (t: string) => ({ text: t.replace(/The answer is \w+\.\s*/g, '') });
    const em = guardedEmitter(hide);
    expect(em.push('The answer is went. ')).toBe('');
    expect(em.push('Try')).toBe('');
    expect(em.push(' again. ')).toBe('');
    expect(em.end()).toBe('Try again.');
  });
});
