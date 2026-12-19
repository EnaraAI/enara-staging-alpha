import { test, expect } from '@playwright/test';
import { enaraApi, enaraUiSession, login } from '../lib/enara';
import { endCall, liveCallSession, openCoursePage, startCall, tutorReply } from '../lib/liveCall';
import { shot } from '../lib/state';

// Scenario 85 (accessibility week 1, switch LMS_ACCESSIBILITY_ENABLED; docs/accessibility/WEEK1_NOTES.md). The director sets a
// student's accessibility settings with the Sight, Hearing and Speech presets. The student gets them switched on and locked:
// large text, high contrast, the "set by your teacher" note, captions on when a live call starts, a "your turn" bar, a typed
// answer box, and a longer wait before the tutor answers. A teacher who doesn't teach the student, a teacher of another school
// and the student are refused. The settings are cleared at the end, so later scenarios see the student as before.
// (Number 85: 64 is taken by the avatar characters scenario.)
const STUDENT = 'LT-S-A03'; // the live call learner (lib/liveCall.ts), group 7A, School A
const NOT_TAUGHT = 'LT-S-A10'; // group 7B: teacher.a2 doesn't teach it
const ALL_PRESETS = {
  textSize: 200, highContrast: true, reduceMotion: true, readAloud: true,
  captionsDefault: true, visualAlerts: true,
  typeInsteadOfSpeaking: true, extraWaitSeconds: 6, noPronunciationMarks: true,
  // Week 2 (docs/accessibility/WEEK2_NOTES.md): Sight also turns on ENARA's voice, picture descriptions and voice commands; Speech the
  // symbol board (scenario 91 covers them).
  enaraVoice: true, pictureDescriptions: true, voiceCommands: true, symbolBoard: true,
};

test.describe.serial('85 · Accessibility: set by the teacher, locked for the student', () => {
  test.afterAll(async () => {
    await enaraApi.put(`/api/accessibility/students/${STUDENT}`, await login('admin.a'), { settings: null }).catch(() => undefined);
  });

  test('the director sets the Sight, Hearing and Speech presets for a student', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const { context, page } = await enaraUiSession(browser, 'admin.a');
    await page.getByRole('button', { name: /^Accessibility/ }).first().click({ timeout: 60_000 });
    const pageBox = page.getByTestId('a11y-page');
    await expect(pageBox).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('a11y-locked-line')).toContainText('switched on and locked');
    await expect(page.getByTestId('a11y-locked-line')).toContainText('معلّم');

    await page.getByTestId(`a11y-edit-student-${STUDENT}`).click();
    for (const p of ['sight', 'hearing', 'speech']) await page.getByTestId(`a11y-preset-${p}`).click();
    await expect(page.getByRole('radio', { name: 'Text size 200%' })).toBeChecked();
    await expect(page.getByTestId('a11y-field-captionsDefault')).toBeChecked();
    await expect(page.getByTestId('a11y-field-typeInsteadOfSpeaking')).toBeChecked();
    await expect(page.getByTestId('a11y-wait')).toHaveValue('6');
    await shot(page, '85-a11y-director-form');
    await page.getByTestId('a11y-save').click();
    await expect(page.getByTestId('a11y-save')).toHaveCount(0, { timeout: 30_000 });

    const overview = await enaraApi.get('/api/accessibility', await login('admin.a'));
    const row = overview.students.find((s: { id: string }) => s.id === STUDENT);
    expect(row.settings).toEqual(ALL_PRESETS);
    expect(row.effective.source).toBe('student');
    await shot(page, '85-a11y-director-saved');
    await context.close();
  });

  test('a teacher who does not teach the student, a teacher of another school and the student are refused', async () => {
    const body = { settings: { ...ALL_PRESETS, textSize: 150 } };
    await enaraApi.put(`/api/accessibility/students/${NOT_TAUGHT}`, await login('teacher.a2'), body, [404]);
    await enaraApi.put(`/api/accessibility/students/${STUDENT}`, await login('teacher.b1'), body, [404]);
    await enaraApi.put(`/api/accessibility/classes/LT-C-ENG-7A`, await login('teacher.a2'), body, [404]);
    await enaraApi.put(`/api/accessibility/students/${STUDENT}`, await login('lt-s-a03'), body, [403]);
    await enaraApi.put('/api/me/accessibility', await login('lt-s-a03'), body, [404]);
    // Nothing changed.
    const overview = await enaraApi.get('/api/accessibility', await login('admin.a'));
    expect(overview.students.find((s: { id: string }) => s.id === STUDENT).settings).toEqual(ALL_PRESETS);
    // The student reads their own settings, locked.
    expect(await enaraApi.get('/api/me/accessibility', await login('lt-s-a03'))).toMatchObject({ enabled: true, locked: true, settings: ALL_PRESETS, source: 'student' });
  });

  test('the student sees them on and locked: large text, high contrast, note, captions on, your turn, typed answer, longer wait', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const call = await liveCallSession(browser, { features: { captions: true } });
    const { page } = call;

    // Large text and high contrast on the whole page.
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize), { timeout: 30_000 }).toBe('32px');
    await expect(page.locator('html')).toHaveClass(/a11y-hc/);
    await expect(page.locator('html')).toHaveClass(/a11y-rm/);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(0, 0, 0)');
    // The locked note, in both languages, with no control to change anything.
    const note = page.getByTestId('a11y-student-note');
    await expect(note).toBeVisible();
    await expect(note).toContainText('Accessibility: set by your teacher');
    await expect(note).toContainText('إمكانية الوصول: يضبطها معلّمك');
    await expect(note.locator('input, select, [role="switch"]')).toHaveCount(0);
    await shot(page, '85-a11y-student-home');

    await openCoursePage(call);
    await startCall(call);
    // Captions start on (the student never turned them on in this browser).
    const toggle = page.getByTestId('live-captions-toggle');
    await expect(toggle).toHaveAttribute('data-state', 'on', { timeout: 30_000 });
    await expect(page.getByTestId('live-captions')).toBeVisible();
    // The tutor finished its opening: "your turn" on the screen.
    await expect(page.getByTestId('a11y-your-turn')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('a11y-your-turn')).toContainText('دورك');

    // Typed answer instead of speaking.
    const typed = page.getByTestId('a11y-live-typed-input');
    await expect(typed).toBeVisible();
    call.reply = (q) => (q.kind === 'turn' ? 'Thank you. What do you like to read?' : tutorReply(q));
    await typed.fill('I prefer typing my answers');
    await page.getByTestId('a11y-live-typed-send').click();
    await expect.poll(() => call.queries.some((q) => q.kind === 'turn' && JSON.stringify(q.messages).includes('I prefer typing my answers')), { timeout: 30_000 }).toBe(true);
    await shot(page, '85-a11y-live-call');

    // Spoken answers wait 6 seconds more before the tutor answers.
    await expect(page.getByTestId('a11y-your-turn')).toBeVisible({ timeout: 30_000 });
    const before = call.queries.filter((q) => q.kind === 'turn').length;
    await call.learnerSays('I like stories about space');
    await page.waitForTimeout(2500);
    expect(call.queries.filter((q) => q.kind === 'turn').length, 'still waiting (extra 6 s)').toBe(before);
    await expect.poll(() => call.queries.filter((q) => q.kind === 'turn').length, { timeout: 30_000 }).toBeGreaterThan(before);

    await endCall(call);
    await call.context.close();
  });
});
