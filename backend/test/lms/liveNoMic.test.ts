import { describe, expect, it, vi } from 'vitest';

// Live tutor without a microphone (owner, 7 Dec 2026): the call starts anyway and the learner types. The frontend has no test
// runner, so its notice is rendered here (React's server renderer, from the frontend's own React) and the probe is checked with a
// stubbed getUserMedia: a missing device and a refused one each give the reason the notice shows.

async function render(props: Record<string, unknown>) {
  const React = (await import('../../../frontend/node_modules/react')).default;
  const { renderToStaticMarkup } = await import('../../../frontend/node_modules/react-dom/server');
  const { MicOffNotice } = await import('../../../frontend/components/enara/MicOffNotice');
  return renderToStaticMarkup(React.createElement(MicOffNotice as never, { onRetry: () => undefined, ...props } as never));
}

describe('live tutor: the "microphone off, type your answers" notice', () => {
  it('says the mic is off and the learner can type, in English and Arabic, with a retry button; non-blocking (a status, not an alert)', async () => {
    const html = await render({ problem: 'no_microphone' });
    expect(html).toContain('data-testid="live-mic-off"');
    expect(html).toContain('data-problem="no_microphone"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="alert"');
    expect(html).toContain('Microphone off: you can type your answers');
    expect(html).toContain('الميكروفون مُغلَق: يمكنك كتابة إجاباتك');
    expect(html).toMatch(/data-testid="live-mic-retry"[^>]*>/);
    expect(html).toContain('Try the microphone again');
    expect(html).toContain('جرّب الميكروفون مرة أخرى');
    // The reason, in both languages.
    expect(html).toContain('No microphone found');
    expect(html).toContain('لم يتم العثور على ميكروفون');
    // Never the old "then try again" instruction that stopped the call.
    expect(html).not.toContain('then try again');
  });

  it('a refused microphone shows its own reason; while retrying the button is disabled and says so', async () => {
    const html = await render({ problem: 'denied', retrying: true });
    expect(html).toContain('data-problem="denied"');
    expect(html).toContain('Microphone access is turned off');
    expect(html).toContain('الوصول إلى الميكروفون متوقف');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="live-mic-retry"|<button[^>]*data-testid="live-mic-retry"[^>]*disabled=""/);
    expect(html).toContain('Checking the microphone…');
  });

  it('shows an extra action when given (the LMS frame: open in a new tab)', async () => {
    const React = (await import('../../../frontend/node_modules/react')).default;
    const html = await render({ problem: 'blocked_in_frame', extra: React.createElement('a', { 'data-testid': 'x-new-tab' }, 'Open in a new tab') });
    expect(html).toContain('data-testid="x-new-tab"');
  });
});

describe('live tutor: the probe on "Start call" (no device / refused)', () => {
  const withGetUserMedia = async (impl: () => Promise<unknown>) => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: impl } });
    vi.stubGlobal('window', { self: 1, top: 1 });
    try {
      const { probeMic } = await import('../../../frontend/services/micCheck');
      return await probeMic();
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it('no microphone → no_microphone; refused → denied; a working one → ok (and its tracks are stopped)', async () => {
    const err = (name: string) => Object.assign(new Error(name), { name });
    expect(await withGetUserMedia(() => Promise.reject(err('NotFoundError')))).toBe('no_microphone');
    expect(await withGetUserMedia(() => Promise.reject(err('NotAllowedError')))).toBe('denied');
    const stop = vi.fn();
    expect(await withGetUserMedia(() => Promise.resolve({ getTracks: () => [{ stop }] }))).toBe('ok');
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
