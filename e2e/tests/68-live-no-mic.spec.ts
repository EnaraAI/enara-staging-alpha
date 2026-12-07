import { test, expect, type Page } from '@playwright/test';
import { endCall, liveCallSession, openCoursePage, startCall, type LiveCall } from '../lib/liveCall';
import { shot } from '../lib/state';

// Scenario 68 (owner, 7 Dec 2026): the live tutor call starts WITHOUT a microphone. On a computer with no microphone (or with
// the microphone refused) the call used to stop at "No microphone found … then try again". Now it starts as usual (the tutor
// opens the lesson, the smart board is there), nothing listens, the learner types in the board's answer box (the answer reaches
// the tutor like something said), and a small notice in English and Arabic says the microphone is off, with a button to try it
// again. A microphone that works later is turned on in the same call, without a restart.
// Voice-only call with every provider faked (lib/liveCall.ts): nothing is paid, nothing leaves the stack. The browser's
// getUserMedia is replaced by one that fails the way a missing device (NotFoundError) or a refusal (NotAllowedError) does, and
// is switched back to the real (fake-device) one to play "a microphone was plugged in".

type MicMode = 'NotFoundError' | 'NotAllowedError' | 'real';

async function fakeMicrophone(call: LiveCall, mode: MicMode) {
  const install = (m: MicMode) => {
    const w = window as unknown as { __micMode: MicMode; __realGetUserMedia?: MediaDevices['getUserMedia'] };
    const media = navigator.mediaDevices;
    if (!w.__realGetUserMedia) {
      w.__realGetUserMedia = media.getUserMedia.bind(media);
      media.getUserMedia = (c?: MediaStreamConstraints) =>
        w.__micMode === 'real' ? w.__realGetUserMedia!(c) : Promise.reject(new DOMException('No microphone (E2E)', w.__micMode));
    }
    w.__micMode = m;
  };
  await call.context.addInitScript(install, mode);
  await call.page.evaluate(install, mode);
}
const setMic = (page: Page, mode: MicMode) => page.evaluate((m) => { (window as unknown as { __micMode: MicMode }).__micMode = m; }, mode);

async function typedAnswerReachesTutor(call: LiveCall, text: string) {
  const { page } = call;
  const before = call.queries.length;
  await page.getByTestId('smart-answer').fill(text);
  await page.getByTestId('smart-send').click();
  await expect.poll(() => call.queries.slice(before).some((q) => q.kind === 'turn' && q.messages[q.messages.length - 1]?.content === text), {
    timeout: 30_000, message: 'the typed answer reached the tutor',
  }).toBe(true);
}

test.describe.serial('68 · Live tutor: the call starts without a microphone; the learner types', () => {
  test('no microphone: the call starts, the notice shows, a typed answer reaches the tutor; a mic plugged in later works without a restart', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const call = await liveCallSession(browser, { features: { mute: true, captions: true, smartScreen: true } });
    const { page } = call;
    await fakeMicrophone(call, 'NotFoundError');
    await openCoursePage(call);
    await startCall(call); // the tutor opened the call

    // The call is on: the board is there, no blocking "No microphone found" screen, no "Try again".
    await expect(page.getByTestId('smart-screen')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('mic-problem-no_microphone')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Try Again/ })).toHaveCount(0);
    // The small notice, both languages, with the reason and the retry button.
    const notice = page.getByTestId('live-mic-off');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute('data-problem', 'no_microphone');
    await expect(notice).toContainText('Microphone off: you can type your answers');
    await expect(notice).toContainText('الميكروفون مُغلَق: يمكنك كتابة إجاباتك');
    await expect(notice).toContainText('No microphone found');
    await expect(page.getByTestId('live-mic-retry')).toBeEnabled();
    await expect(page.getByTestId('live-mic-toggle')).toHaveAttribute('data-state', 'off');
    // Nothing listens (no transcription session was opened).
    expect(call.stt.length).toBe(0);
    await shot(page, '68-live-no-mic');

    // The learner types: the answer goes to the tutor like something said.
    await typedAnswerReachesTutor(call, 'My name is Sara');
    expect(call.stt.length).toBe(0);

    // A microphone is plugged in: "Try the microphone again" turns listening on in this same call.
    await setMic(page, 'real');
    const sessionsBefore = call.queries.filter((q) => q.kind === 'opening').length;
    await page.getByTestId('live-mic-retry').click();
    await expect(notice).toBeHidden({ timeout: 30_000 });
    await expect(page.getByTestId('live-mic-toggle')).toHaveAttribute('data-state', 'on');
    await expect.poll(() => call.stt.filter((s) => !s.closed).length, { timeout: 30_000 }).toBeGreaterThan(0);
    const before = call.queries.length;
    await call.learnerSays('I like football');
    await expect.poll(() => call.queries.slice(before).some((q) => q.kind === 'turn' && q.messages[q.messages.length - 1]?.content === 'I like football'), { timeout: 30_000 }).toBe(true);
    // The same call: no second opening (no restart).
    expect(call.queries.filter((q) => q.kind === 'opening').length).toBe(sessionsBefore);
    await shot(page, '68-live-mic-back');
    await endCall(call);
    await call.context.close();
  });

  test('microphone refused: the call starts, the notice gives the reason, typing works; retrying while still refused keeps the call going', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const call = await liveCallSession(browser, { features: { mute: true, smartScreen: true } });
    const { page } = call;
    await fakeMicrophone(call, 'NotAllowedError');
    await openCoursePage(call);
    await startCall(call);
    const notice = page.getByTestId('live-mic-off');
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await expect(notice).toHaveAttribute('data-problem', 'denied');
    await expect(notice).toContainText('Microphone access is turned off');
    await expect(page.getByTestId('mic-problem-denied')).toHaveCount(0);
    await typedAnswerReachesTutor(call, 'Hello, I am ready');
    // Still refused: the notice stays (same reason) and the call goes on.
    await page.getByTestId('live-mic-retry').click();
    await expect(page.getByTestId('live-mic-retry')).toBeEnabled({ timeout: 30_000 });
    await expect(notice).toHaveAttribute('data-problem', 'denied');
    await expect(page.getByTestId('smart-screen')).toBeVisible();
    await typedAnswerReachesTutor(call, 'Can you help me?');
    expect(call.stt.length).toBe(0);
    await endCall(call);
    await call.context.close();
  });
});
