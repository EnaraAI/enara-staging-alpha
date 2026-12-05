import { describe, expect, it } from 'vitest';
import { registerLine, registerName, registerOf, replyRegister } from '../src/services/arabicRegister';

describe('arabicRegister', () => {
  it('tells Egyptian from formal Arabic by the learner\'s own words', () => {
    expect(registerOf('أنا مش فاهم المسألة دي')).toBe('egyptian');
    expect(registerOf('لماذا يتبخر الماء عند التسخين؟')).toBe('fusha');
    expect(registerOf('What is 2+2?')).toBeNull();
    expect(registerOf('خمسة')).toBeNull(); // a one-word answer does not tell
  });
  it('a short answer keeps the register of earlier messages; no Arabic yet gives null', () => {
    expect(replyRegister('١٢', ['لماذا يتبخر الماء عند التسخين؟'])).toBe('fusha');
    expect(replyRegister('خمسة', ['هل هذا صحيح يا أستاذ؟', 'طب ازاي أحلها؟'])).toBe('egyptian');
    expect(replyRegister('ok', [])).toBeNull();
  });
  it('names and lines', () => {
    expect(registerName(null)).toBe('Egyptian Arabic'); expect(registerName('fusha')).toContain('fusha');
    expect(registerLine(null)).toBeUndefined(); expect(registerLine('fusha')).toContain('Modern Standard Arabic'); expect(registerLine('egyptian')).toContain('Egyptian');
  });
});
