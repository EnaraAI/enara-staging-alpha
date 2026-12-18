import { describe, expect, it } from 'vitest';
import { NO_SETTINGS, type AccessibilitySettings } from '../src/models/AccessibilityProfile';
import { publicSettings, resolveDeliveryMode } from '../src/services/speakingExam';
import {
  accessibilityOn, cleanSettings, combineClassSettings, effectiveSettings, settingsFromBody, studentAccessibility, studentHas, writeDecision,
} from '../src/services/accessibility';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md): validation, who may write, and the class / student merge. No
// database: the routes themselves are covered by accessibilityRoutes.test.ts and e2e/tests/85-accessibility.spec.ts.

const full = (over: Partial<AccessibilitySettings> = {}): AccessibilitySettings => ({ ...NO_SETTINGS, ...over });

describe('switch LMS_ACCESSIBILITY_ENABLED', () => {
  it('on only for exactly "true" (any case); off by default', () => {
    expect(accessibilityOn({})).toBe(false);
    expect(accessibilityOn({ LMS_ACCESSIBILITY_ENABLED: 'true' })).toBe(true);
    expect(accessibilityOn({ LMS_ACCESSIBILITY_ENABLED: ' TRUE ' })).toBe(true);
    for (const v of ['1', 'yes', 'on', 'false', '']) expect(accessibilityOn({ LMS_ACCESSIBILITY_ENABLED: v })).toBe(false);
  });
  it('off: no student settings are read (nothing changes for anyone)', async () => {
    const saved = process.env.LMS_ACCESSIBILITY_ENABLED;
    delete process.env.LMS_ACCESSIBILITY_ENABLED;
    try {
      expect(await studentAccessibility('s1', 'school')).toBeNull();
      expect(await studentHas('s1', 'school', 'typeInsteadOfSpeaking')).toBe(false);
    } finally {
      if (saved !== undefined) process.env.LMS_ACCESSIBILITY_ENABLED = saved;
    }
  });
});

describe('validation: exact values only', () => {
  it('accepts the full settings and null (clear)', () => {
    expect(settingsFromBody({ settings: full({ textSize: 200, highContrast: true, extraWaitSeconds: 6 }) })).toEqual(full({ textSize: 200, highContrast: true, extraWaitSeconds: 6 }));
    expect(settingsFromBody({ settings: null })).toBeNull();
  });
  it.each([
    ['missing body', undefined],
    ['no settings key', {}],
    ['array', { settings: [] }],
    ['string', { settings: 'sight' }],
  ])('rejects %s', (_l, body) => {
    expect(() => settingsFromBody(body)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
  it.each([125, '150', 0, 300, null, true])('rejects textSize %j', (v) => {
    expect(() => settingsFromBody({ settings: { ...full(), textSize: v } })).toThrow(/textSize/);
  });
  it.each([1, 5, '3', -3, 10, null])('rejects extraWaitSeconds %j', (v) => {
    expect(() => settingsFromBody({ settings: { ...full(), extraWaitSeconds: v } })).toThrow(/extraWaitSeconds/);
  });
  it.each(['true', 1, 0, null, undefined])('rejects a switch that is not true or false (%j)', (v) => {
    expect(() => settingsFromBody({ settings: { ...full(), highContrast: v } })).toThrow(/highContrast/);
  });
  it('rejects a missing field and an unknown field (nothing can ride along, e.g. a student id or a school)', () => {
    const { readAloud: _drop, ...missing } = full();
    expect(() => settingsFromBody({ settings: missing })).toThrow(/readAloud/);
    expect(() => settingsFromBody({ settings: { ...full(), institutionId: 'other' } })).toThrow(/Unknown setting/);
  });
  it('a stored row keeps only the nine fields', () => {
    expect(cleanSettings({ ...full({ readAloud: true }), _id: 'x' } as never)).toEqual(full({ readAloud: true }));
    expect(cleanSettings(null)).toBeNull();
  });
});

describe('who may write', () => {
  it('the director for any student or class of their school', () => {
    expect(writeDecision('admin', false)).toBe('allowed');
  });
  it('a teacher for their own classes only; another class is "not found"', () => {
    expect(writeDecision('teacher', true)).toBe('allowed');
    expect(writeDecision('teacher', false)).toBe('not_found');
  });
  it.each(['student', 'academic_manager', 'parent', 'enara-admin', undefined])('%s never writes', (role) => {
    expect(writeDecision(role, true)).toBe('forbidden');
  });
});

describe('class and student settings', () => {
  it('nothing set: none (the app looks as before)', () => {
    expect(effectiveSettings(null, [])).toEqual({ settings: null, source: 'none' });
    expect(effectiveSettings(undefined, [null, undefined])).toEqual({ settings: null, source: 'none' });
  });
  it('a class setting applies to every student in it', () => {
    expect(effectiveSettings(null, [full({ captionsDefault: true })])).toEqual({ settings: full({ captionsDefault: true }), source: 'class' });
  });
  it("the student's own setting wins over the class's as a whole (not field by field)", () => {
    const own = full({ textSize: 150 });
    const cls = full({ textSize: 200, highContrast: true, captionsDefault: true });
    expect(effectiveSettings(own, [cls])).toEqual({ settings: own, source: 'student' });
  });
  it('several classes: the most support of each field', () => {
    const merged = combineClassSettings([full({ textSize: 150, readAloud: true }), full({ textSize: 200, extraWaitSeconds: 3 }), null, full({ extraWaitSeconds: 6, visualAlerts: true })]);
    expect(merged).toEqual(full({ textSize: 200, readAloud: true, extraWaitSeconds: 6, visualAlerts: true }));
  });
});

describe('speaking exams: type instead of speaking', () => {
  const speaking = { accommodationStudentIds: ['other'], deliveryPolicy: 'voice_only' } as never;
  it('the typed answer is allowed when the accessibility settings say so (the teacher-arranged accommodation still works)', async () => {
    await expect(resolveDeliveryMode({ institutionId: 'x', speaking }, 's1', 'text_accommodation')).rejects.toMatchObject({ code: 'ACCOMMODATION_NOT_ALLOWED' });
    await expect(resolveDeliveryMode({ institutionId: 'x', speaking }, 's1', 'text_accommodation', true)).resolves.toEqual({ mode: 'text_accommodation' });
    await expect(resolveDeliveryMode({ institutionId: 'x', speaking }, 'other', 'text_accommodation')).resolves.toEqual({ mode: 'text_accommodation' });
  });
  it('the student sees the typed option, marked as coming from the accessibility settings', () => {
    const base = { language: 'en', durationMinutes: 5, prepSeconds: 0, maxStudentTurns: 4, accommodationStudentIds: [], deliveryPolicy: 'voice_only' } as never;
    expect(publicSettings(base, 's1')).toMatchObject({ accommodationAllowed: false });
    expect(publicSettings(base, 's1')).not.toHaveProperty('accommodationFromAccessibility');
    expect(publicSettings(base, 's1', true)).toMatchObject({ accommodationAllowed: true, accommodationFromAccessibility: true });
  });
});
