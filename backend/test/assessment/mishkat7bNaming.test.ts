import { describe, expect, it } from 'vitest';
import { engineId7b, mishkatShortVersion, publicEngineId, publicMishkatAnswer } from '../../src/assessment/grading-engine/mishkat7b/naming';

// What users see of Mishkat7B (owner, 3 Dec 2026): "Mishkat" and its round, never the base model's name; grades stored before the
// change are mapped when read.
describe('Mishkat naming', () => {
  it('the engine id is mishkat@<round>: no base-model prefix, no commit hash', () => {
    expect(mishkatShortVersion('mishkat-allam-r3-a28dd1e')).toBe('r3');
    expect(engineId7b('mishkat-allam-r3-a28dd1e')).toBe('mishkat@r3');
    expect(engineId7b('r4')).toBe('mishkat@r4');
    expect(engineId7b('e2e-mock')).toBe('mishkat@e2e-mock');
  });
  it('a stored long id is shown short; other ids are unchanged', () => {
    expect(publicEngineId('mishkat-allam@mishkat-allam-r3-a28dd1e')).toBe('mishkat@r3');
    expect(publicEngineId('mishkat@r3')).toBe('mishkat@r3');
    expect(publicEngineId('ar-2026.11.1+v3b')).toBe('ar-2026.11.1+v3b');
    expect(publicEngineId(undefined)).toBeUndefined();
  });
  it('a stored answer graded before the change (the demo grade) reads without the base model\'s name anywhere', () => {
    const stored = {
      questionId: 'q1', points: 6, engine: 'mishkat-allam@mishkat-allam-r3-a28dd1e', grader: 'model:deepseek',
      mishkat: { status: 'used', ms: 2100, version: 'mishkat-allam@mishkat-allam-r3-a28dd1e' },
      criteria: [{ code: 'grammar_accuracy', points: 1, max: 2, scoredBy: 'mishkat', rule: 'mishkat-allam@mishkat-allam-r3-a28dd1e', reason: 'scored by Mishkat (ALLaM)', modelPoints: 2 }],
      criterionScores: [{ criterionId: 'grammar_accuracy', levelId: 'p1', points: 1, scoredBy: 'mishkat', rule: 'mishkat-allam@mishkat-allam-r3-a28dd1e', reason: 'scored by Mishkat (ALLaM)' }],
    };
    const shown = publicMishkatAnswer(stored);
    expect(JSON.stringify(shown)).not.toMatch(/allam/i);
    expect(shown).toMatchObject({ engine: 'mishkat@r3', mishkat: { version: 'mishkat@r3', ms: 2100 }, criteria: [{ rule: 'mishkat@r3', reason: 'scored by Mishkat', modelPoints: 2, points: 1 }], criterionScores: [{ rule: 'mishkat@r3', levelId: 'p1' }] });
    expect(publicMishkatAnswer({ grader: 'mishkat:mishkat-allam@mishkat-allam-r3-a28dd1e' }).grader).toBe('mishkat:mishkat@r3');
  });
  it('an answer without a Mishkat7B grade is returned as it is (the same object)', () => {
    const a = { questionId: 'q2', points: 3, criteria: [{ code: 'x', points: 1, rule: 'blank' }] };
    expect(publicMishkatAnswer(a)).toBe(a);
  });
});
