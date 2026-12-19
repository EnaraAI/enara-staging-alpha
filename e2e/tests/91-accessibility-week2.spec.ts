import path from 'path';
import { test, expect, request as pwRequest } from '@playwright/test';
import { enaraApi, enaraUiSession, login } from '../lib/enara';
import { E2E_DIR, ENARA } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 91 (accessibility week 2, switch LMS_ACCESSIBILITY_ENABLED; docs/accessibility/WEEK2_NOTES.md). The class's teacher turns
// on the four new settings for a student (read aloud in ENARA's voice, picture descriptions, voice commands, symbol board), adds a
// picture to a lesson (flagged: no description), writes its description. Other teachers and the student are refused; the AI draft
// is never sent for a described picture. The student opens the lesson: the picture carries the description as its alt text and
// shows it; Read aloud opens the reader with ENARA-voice controls and the sentence being read highlighted; voice commands (the
// browser's speech recognition, stood in for here) read, pause and dictate an answer to the tutor; the symbol board sends a
// sentence to the tutor. Nothing leaves the stack: the voice's audio is stood in for in the browser (the server has no voice here
// and answers 503, which is checked too), and there is no picture-reading model. Settings and pictures are removed at the end.
// (Number 91: 85 is week 1; 86-90 are taken.)
// The student: a School A learner the class's teacher sees in English 7A (other scenarios move some learners between classes), the
// live-call learner first (scenario 85 clears its settings at the end). Chosen in the first test.
const CANDIDATES = ['LT-S-A03', 'LT-S-A01', 'LT-S-A07', 'LT-S-A06', 'LT-S-A04', 'LT-S-A02'];
let STUDENT = '';
let STUDENT_KEY = '';
let OTHER_KEY = ''; // a learner with no accessibility settings
const CLASS = 'LT-C-ENG-7A'; // taught by teacher.a1; curriculum "English A1 (fake course)", first lesson "Greetings"
const FIXTURE = path.join(E2E_DIR, '..', 'frontend', 'public', 'nafs-forms', 'zhpbzrhn', '04.png');
const DESCRIPTION = 'A rectangle drawn on a grid, 6 squares long and 4 squares wide.';
const WEEK2 = { enaraVoice: true, pictureDescriptions: true, voiceCommands: true, symbolBoard: true };

/** A silent WAV of `seconds` (stands in for one sentence of ENARA's voice). */
function silentWav(seconds: number): Buffer {
  const rate = 8000;
  const samples = rate * seconds;
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}

const added: string[] = [];
let lessonId = '';
let pictureId = '';

test.describe.serial('91 · Accessibility week 2: ENARA voice, picture descriptions, voice commands, symbol board', () => {
  test.afterAll(async () => {
    const admin = await login('admin.a');
    if (STUDENT) await enaraApi.put(`/api/accessibility/students/${STUDENT}`, admin, { settings: null }).catch(() => undefined);
    const ctx = await pwRequest.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
    for (const id of added) await ctx.delete(`/api/accessibility/pictures/${id}`, { headers: { Authorization: `Bearer ${admin}` } }).catch(() => undefined);
    await ctx.dispose();
  });

  test('the teacher turns on the new settings and describes a new lesson picture (flagged until described)', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const teacher = await login('teacher.a1');
    const roster = await enaraApi.get('/api/accessibility', teacher);
    type Row = { id: string; classIds: string[]; effective: { source: string } };
    const inClass = (id: string) => roster.students.some((s: Row) => s.id === id && s.classIds.includes(CLASS) && s.effective.source === 'none');
    STUDENT = CANDIDATES.find(inClass) ?? '';
    expect(STUDENT, `a learner of ${CLASS} with no settings, seen by teacher.a1: ${JSON.stringify(roster.students.map((s: Row) => [s.id, s.classIds]))}`).not.toBe('');
    STUDENT_KEY = STUDENT.toLowerCase();
    OTHER_KEY = (roster.students as Row[]).find((s) => s.id !== STUDENT && /^LT-S-A\d\d$/.test(s.id) && s.effective.source === 'none')?.id.toLowerCase() ?? '';
    const before = await enaraApi.get('/api/accessibility/pictures', teacher);
    const cls = before.classes.find((c: { id: string }) => c.id === CLASS);
    expect(cls, 'teacher.a1 sees class 7A in the pictures list').toBeTruthy();
    lessonId = cls.lessons[0].id;
    const missingBefore: number = before.missing;

    const { context, page } = await enaraUiSession(browser, 'teacher.a1');
    await page.getByRole('button', { name: /^Accessibility/ }).first().click({ timeout: 60_000 });
    await expect(page.getByTestId('a11y-page')).toBeVisible({ timeout: 30_000 });

    // The four new settings, for one student.
    await page.getByTestId(`a11y-edit-student-${STUDENT}`).click();
    for (const f of Object.keys(WEEK2)) await page.getByTestId(`a11y-field-${f}`).check();
    await shot(page, '91-a11y-teacher-form');
    await page.getByTestId('a11y-save').click();
    await expect(page.getByTestId('a11y-save')).toHaveCount(0, { timeout: 30_000 });
    const overview = await enaraApi.get('/api/accessibility', teacher);
    expect(overview.students.find((s: { id: string }) => s.id === STUDENT).settings).toMatchObject(WEEK2);

    // A picture for the first lesson: added with no description, it is flagged.
    const pictures = page.getByTestId('a11y-pictures');
    await expect(pictures).toBeVisible();
    await page.getByTestId('a11y-pictures-class').selectOption(CLASS);
    await page.getByTestId(`a11y-picture-file-${lessonId}`).setInputFiles(FIXTURE);
    await page.getByTestId(`a11y-picture-add-${lessonId}`).click();
    await expect.poll(async () => {
      const now = await enaraApi.get('/api/accessibility/pictures', teacher);
      const pics = now.classes.find((c: { id: string }) => c.id === CLASS).lessons.find((l: { id: string }) => l.id === lessonId).pictures;
      pictureId = pics.find((p: { id: string; missing: boolean }) => !added.includes(p.id) && p.missing)?.id ?? '';
      return pictureId;
    }, { timeout: 30_000 }).not.toBe('');
    added.push(pictureId);
    await expect(page.getByTestId(`a11y-picture-missing-${pictureId}`)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('a11y-pictures-missing')).toContainText(String(missingBefore + 1));
    await shot(page, '91-a11y-picture-flagged');

    // The teacher writes the description: no longer flagged.
    await page.getByTestId(`a11y-picture-desc-${pictureId}`).fill(DESCRIPTION);
    await page.getByTestId(`a11y-picture-save-${pictureId}`).click();
    await expect(page.getByTestId(`a11y-picture-missing-${pictureId}`)).toHaveCount(0, { timeout: 30_000 });
    // The AI draft is never sent for a described picture (and this stack has no picture-reading model).
    await expect(page.getByTestId(`a11y-picture-draft-${pictureId}`)).toBeDisabled();
    await shot(page, '91-a11y-picture-described');
    await context.close();

    const after = await enaraApi.get('/api/accessibility/pictures', teacher);
    const pic = after.classes.find((c: { id: string }) => c.id === CLASS).lessons.find((l: { id: string }) => l.id === lessonId).pictures.find((p: { id: string }) => p.id === pictureId);
    expect(pic).toMatchObject({ description: DESCRIPTION, source: 'teacher', missing: false });
    expect(after.missing).toBe(missingBefore);
  });

  test('other teachers and the student are refused; no AI draft for a described picture; the server voice answers 503 here', async () => {
    const body = { description: 'Changed by someone else' };
    await enaraApi.put(`/api/accessibility/pictures/${pictureId}`, await login('teacher.a2'), body, [404]); // teaches no class of this course
    await enaraApi.put(`/api/accessibility/pictures/${pictureId}`, await login('teacher.b1'), body, [404]); // another school
    await enaraApi.put(`/api/accessibility/pictures/${pictureId}`, await login(STUDENT_KEY), body, [403]);
    const draft = await enaraApi.post(`/api/accessibility/pictures/${pictureId}/draft`, await login('teacher.a1'), { lang: 'en' }, [409, 503]);
    expect(['ALREADY_DESCRIBED', 'AI_UNAVAILABLE']).toContain(draft.error?.code);
    // Unchanged.
    const now = await enaraApi.get('/api/accessibility/pictures', await login('teacher.a1'));
    expect(now.classes.find((c: { id: string }) => c.id === CLASS).lessons.find((l: { id: string }) => l.id === lessonId).pictures.find((p: { id: string }) => p.id === pictureId).description).toBe(DESCRIPTION);

    // The picture is served by its unguessable address with no sign-in (an <img> sends none).
    const anon = await pwRequest.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true });
    const img = await anon.get(`/api/accessibility-public/lesson-picture/${pictureId}`);
    expect(img.status()).toBe(200);
    expect(img.headers()['content-type']).toBe('image/png');
    expect((await anon.get('/api/accessibility-public/lesson-picture/not-an-id')).status()).toBe(404);
    await anon.dispose();

    // The student has ENARA's voice on; this stack has no voice service: 503 (the browser reads with the device's voice).
    const speech = await enaraApi.post('/api/me/accessibility/speech', await login(STUDENT_KEY), { text: 'Hello.', lang: 'en' }, [503]);
    expect(speech.error?.code).toBe('VOICE_UNAVAILABLE');
    // A student without the setting is refused.
    if (OTHER_KEY) await enaraApi.post('/api/me/accessibility/speech', await login(OTHER_KEY), { text: 'Hello.', lang: 'en' }, [403]);
    expect(await enaraApi.get('/api/me/accessibility', await login(STUDENT_KEY))).toMatchObject({ settings: WEEK2 });
  });

  test('the student: the picture with its description, ENARA-voice reader, voice commands and the symbol board', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const { context, page } = await enaraUiSession(browser, STUDENT_KEY);
    // The browser's speech recognition, stood in for: each started recogniser is kept so the test can "say" a phrase.
    await context.addInitScript(() => {
      class FakeRecognition {
        lang = ''; continuous = false; interimResults = false; maxAlternatives = 1;
        onresult: ((e: unknown) => void) | null = null; onend: (() => void) | null = null; onerror: ((e: unknown) => void) | null = null;
        start() { ((window as any).__a11yRecs ??= []).push(this); }
        stop() { /* ends */ }
        abort() { /* ends */ }
      }
      (window as any).SpeechRecognition = FakeRecognition;
      (window as any).webkitSpeechRecognition = FakeRecognition;
    });
    // ENARA's voice, stood in for: 3 seconds of silence per sentence, and every sentence asked for is recorded.
    const asked: { text: string; lang: string }[] = [];
    const wav = silentWav(3);
    await context.route(/\/me\/accessibility\/speech$/, async (route) => {
      asked.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'audio/wav', body: wav });
    });
    const say = async (phrase: string) => {
      await page.evaluate((p) => {
        const recs = (window as any).__a11yRecs as { onresult: ((e: unknown) => void) | null }[];
        const r = recs[recs.length - 1];
        const result = Object.assign([{ transcript: p }], { isFinal: true });
        r.onresult?.({ resultIndex: 0, results: [result] });
      }, phrase);
    };
    await page.reload(); // the init script above applies from here

    await page.getByRole('button', { name: 'My learning', exact: true }).click();
    await page.getByRole('button', { name: /English/ }).first().click();
    await page.getByRole('button', { name: /Greetings/ }).filter({ visible: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Greetings', exact: true })).toBeVisible({ timeout: 60_000 });

    // The picture: the description is its alt text, and is shown under it.
    const picture = page.getByTestId('a11y-lesson-picture').filter({ has: page.locator(`img[src$="${pictureId}"]`) });
    await expect(picture.locator('img')).toHaveAttribute('alt', DESCRIPTION);
    await expect(picture.getByTestId('a11y-picture-description')).toContainText(DESCRIPTION);
    await expect.poll(() => picture.locator('img').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { timeout: 30_000 }).toBe(true);

    // Read aloud in ENARA's voice: the reader opens on the lesson (with the picture's description), the sentence being read is
    // highlighted, and each sentence is asked of ENARA's voice.
    await page.locator('article').getByTestId('a11y-read-aloud-enara').first().click();
    const reader = page.getByTestId('a11y-reader');
    await expect(reader).toBeVisible();
    await expect(reader.getByTestId('a11y-reader-sentence').first()).toHaveText('Greetings.');
    await expect(reader.locator('[aria-current="true"]')).toHaveCount(1);
    await expect.poll(() => asked.some((a) => a.text === 'Greetings.' && a.lang === 'en'), { timeout: 30_000 }).toBe(true);
    await expect(page.getByTestId('a11y-reader-source')).toHaveAttribute('data-source', /enara|device/);
    await expect(reader.getByTestId('a11y-reader-sentence').filter({ hasText: DESCRIPTION })).toHaveCount(1);
    await shot(page, '91-a11y-reader');
    // Pause, then Next: the following sentence is highlighted and read.
    await page.getByTestId('a11y-reader-toggle').click();
    await expect(page.getByTestId('a11y-reader-toggle')).toHaveAttribute('data-state', 'paused');
    const at = Number(await reader.getAttribute('data-index'));
    await page.getByTestId('a11y-reader-next').click();
    await expect(reader).toHaveAttribute('data-index', String(at + 1));
    await expect(page.getByTestId('a11y-reader-toggle')).toHaveAttribute('data-state', 'playing');
    await page.getByTestId('a11y-reader-toggle').click();
    await expect(page.getByTestId('a11y-reader-toggle')).toHaveAttribute('data-state', 'paused');
    await page.getByTestId('a11y-reader-close').click();
    await expect(reader).toHaveCount(0);

    // Voice commands: listening is clearly shown; help lists the commands; "read" reads, "pause" stops it.
    const voice = page.getByTestId('a11y-voice');
    await expect(voice).toBeVisible();
    await page.getByTestId('a11y-voice-toggle').click();
    await expect(voice).toHaveAttribute('data-listening', 'yes');
    await expect(page.getByTestId('a11y-voice-status')).toContainText('Listening');
    await say('help');
    await expect(page.getByTestId('a11y-voice-help')).toContainText('التالي');
    await say('اقرأ');
    await expect(reader).toBeVisible();
    await say('pause');
    await expect(page.getByTestId('a11y-reader-toggle')).toHaveAttribute('data-state', 'paused');
    await page.getByTestId('a11y-reader-close').click();
    await say('back');
    await expect(page.getByTestId('a11y-voice-done')).toContainText('No previous here');
    // "answer", then the answer, then "submit": it goes to the tutor as the student's message.
    await say('answer');
    await expect(voice).toHaveAttribute('data-mode', 'dictation');
    await say('my name is Sara');
    await expect(page.locator('#tutor-input')).toHaveValue('my name is Sara');
    await say('إرسال');
    await expect(voice).toHaveAttribute('data-mode', 'command');
    await expect(page.getByText('my name is Sara', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await shot(page, '91-a11y-voice-commands');
    await page.getByTestId('a11y-voice-toggle').click();
    await expect(voice).toHaveAttribute('data-listening', 'no');

    // The symbol board in the tutor chat: tapped symbols build a sentence that is sent to the tutor.
    const board = page.getByTestId('a11y-symbol-board');
    await expect(board).toBeVisible();
    for (const id of ['i', 'want', 'example']) await board.getByTestId(`a11y-symbol-${id}`).click();
    await expect(board.getByTestId('a11y-symbol-text')).toHaveText('I want an example');
    await board.getByTestId('a11y-symbol-lang-ar').click();
    await expect(board.getByTestId('a11y-symbol-text')).toHaveText('أنا أريد مثالًا');
    await board.getByTestId('a11y-symbol-lang-en').click();
    await shot(page, '91-a11y-symbol-board');
    await board.getByTestId('a11y-symbol-send').click();
    await expect(page.getByText('I want an example', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect(board.getByTestId('a11y-symbol-text')).toHaveText('Tap symbols…');
    await context.close();
  });
});
