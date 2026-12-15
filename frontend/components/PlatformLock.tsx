import React, { useCallback, useEffect, useRef } from 'react';
import { Lock, ShieldAlert } from 'lucide-react';
import { sendPlatformLockSignal } from '../services/apiService';

// In-platform lock (backend services/platformLock.ts, docs/lms/PLATFORM_LOCK.md): a written test the student takes in ENARA's own
// page, in full screen where the device allows it. The student confirms the rules first. Leaving the page (another tab or app, the
// page hidden or closed) or leaving full screen closes the test at once: the answers so far are submitted and the teacher can
// reopen it with one click. Clicking outside the page (blur) alone never closes it. A heartbeat every few seconds tells the server
// the page is still open; the server closes a test whose page went silent (backup for a "left" signal that never arrived).
// One language per screen (the student's uiLang): Arabic right to left.

export type LockLang = 'ar' | 'en';
export type LockWhy = 'page_hidden' | 'fullscreen_exit' | 'heartbeat_lost';

export const LOCK_TEXT = {
  ar: {
    title: 'قبل أن تبدأ: هذا الاختبار مقفول على هذه الصفحة',
    rules: [
      'ابقَ في هذه الصفحة حتى تسلّم الاختبار.',
      'إذا فتحت تبويبًا آخر أو تطبيقًا آخر، أو غادرت هذه الصفحة، أو خرجت من وضع ملء الشاشة، يُغلق الاختبار فورًا وتُسلَّم إجاباتك حتى تلك اللحظة.',
      'تحديث الصفحة أو إغلاقها يُغلق الاختبار أيضًا.',
      'النسخ واللصق والقائمة بالزر الأيمن معطّلة أثناء الاختبار.',
      'إذا أُغلق الاختبار بالخطأ، أخبر معلمك: يمكنه إعادة فتحه.',
    ],
    confirm: 'فهمت، ابدأ الاختبار',
    confirmResume: 'فهمت، تابع الاختبار',
    cancel: 'ليس الآن',
    on: 'الاختبار مقفول على هذه الصفحة: ابقَ هنا حتى تسلّمه.',
    closedTitle: 'أُغلق هذا الاختبار',
    closedBody: 'أُغلق الاختبار تلقائيًا بسبب مغادرة الصفحة. سُلِّمت إجاباتك حتى تلك اللحظة.',
    closedHelp: 'إذا حدث ذلك بالخطأ، أخبر معلمك: يمكنه إعادة فتح الاختبار لتكمله.',
    why: { page_hidden: 'غادرت صفحة الاختبار.', fullscreen_exit: 'خرجت من وضع ملء الشاشة.', heartbeat_lost: 'انقطع اتصال صفحة الاختبار.' } as Record<LockWhy, string>,
    at: (when: string) => `وقت الإغلاق: ${when}`,
    tag: ' · مقفول على صفحة الاختبار',
  },
  en: {
    title: 'Before you start: this test is locked to this page',
    rules: [
      'Stay on this page until you submit the test.',
      'If you open another tab or app, leave this page, or leave full screen, the test closes at once and your answers so far are submitted.',
      'Refreshing or closing the page also closes the test.',
      'Copy, paste and the right-click menu are turned off during the test.',
      'If the test closes by mistake, tell your teacher: they can reopen it.',
    ],
    confirm: 'I understand, start the test',
    confirmResume: 'I understand, continue the test',
    cancel: 'Not now',
    on: 'This test is locked to this page: stay here until you submit it.',
    closedTitle: 'This test was closed',
    closedBody: 'The test closed automatically because you left the page. Your answers up to that moment were submitted.',
    closedHelp: 'If this was a mistake, tell your teacher: they can reopen the test so you can finish it.',
    why: { page_hidden: 'You left the test page.', fullscreen_exit: 'You left full screen.', heartbeat_lost: 'The test page lost its connection.' } as Record<LockWhy, string>,
    at: (when: string) => `Closed at ${when}`,
    tag: ' · Locked to the test page',
  },
} as const;

const dirOf = (lang: LockLang) => (lang === 'ar' ? 'rtl' : 'ltr');

/** The rules, before Start (or Continue): nothing is sent before the student confirms them. */
export function PlatformLockWarning({ lang, resume, busy, onConfirm, onCancel }: { lang: LockLang; resume: boolean; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const t = LOCK_TEXT[lang];
  return (
    <div lang={lang} dir={dirOf(lang)} className="border border-amber-300 bg-amber-50 rounded-xl p-4 space-y-3" role="alertdialog" aria-labelledby="platform-lock-title" data-testid="platform-lock-warning">
      <h2 id="platform-lock-title" className="flex items-center gap-2 font-bold text-slate-900"><ShieldAlert className="w-5 h-5 shrink-0 text-amber-700" aria-hidden="true" /> <span>{t.title}</span></h2>
      <ul className="list-disc ps-5 space-y-1.5 text-sm text-slate-800 leading-relaxed">
        {t.rules.map((r) => <li key={r}>{r}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={onConfirm} className="px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold disabled:opacity-50" data-testid="platform-lock-confirm">
          {resume ? t.confirmResume : t.confirm}
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-800" data-testid="platform-lock-cancel">{t.cancel}</button>
      </div>
    </div>
  );
}

/** While the test is open: a short reminder at the top of the page. */
export function PlatformLockOn({ lang }: { lang: LockLang }) {
  return (
    <p lang={lang} dir={dirOf(lang)} className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 flex items-center gap-2" data-testid="platform-lock-on">
      <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> <span>{LOCK_TEXT[lang].on}</span>
    </p>
  );
}

/** The test the lock closed: what happened, when (formatted by the page, in its own clock), and that the teacher can reopen it. */
export function PlatformLockClosed({ lang, why, when }: { lang: LockLang; why: string | null; when: string | null }) {
  const t = LOCK_TEXT[lang];
  return (
    <div lang={lang} dir={dirOf(lang)} className="border border-rose-300 bg-rose-50 rounded-xl p-4 space-y-2" role="alert" data-testid="platform-lock-closed">
      <p className="flex items-center gap-2 font-bold text-rose-900"><Lock className="w-4 h-4 shrink-0" aria-hidden="true" /> <span>{t.closedTitle}</span></p>
      <p className="text-sm text-slate-800 leading-relaxed">{t.closedBody}</p>
      {why && why in t.why && <p className="text-sm text-slate-700" data-testid="platform-lock-closed-why">{t.why[why as LockWhy]}</p>}
      {when && <p className="text-sm text-slate-700" data-testid="platform-lock-closed-at">{t.at(when)}</p>}
      <p className="text-sm text-slate-700">{t.closedHelp}</p>
    </div>
  );
}

type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
const fullscreenElement = () => document.fullscreenElement ?? (document as FsDoc).webkitFullscreenElement ?? null;

/**
 * Full screen where the device offers it, asked for inside the student's click (browsers allow it only then). iPhone has no full
 * screen for pages: there the "left the page" rule alone applies. Never throws.
 */
export function enterFullscreen() {
  const el = document.documentElement as FsEl;
  try {
    const r = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : el.webkitRequestFullscreen?.();
    if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => undefined);
  } catch { /* not offered here (an LMS frame without allow="fullscreen", iPhone) */ }
}

export function exitFullscreen() {
  if (!fullscreenElement()) return;
  const d = document as FsDoc;
  try {
    const r = d.exitFullscreen ? d.exitFullscreen() : d.webkitExitFullscreen?.();
    if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => undefined);
  } catch { /* already out */ }
}

// A "left" for an attempt whose page component went away (moving to another page inside ENARA). Deferred one tick, so React's
// development double mount (StrictMode) never closes a test; a real unmount sends it.
const pendingLeave = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Arms the lock while a locked attempt is open. `disarm()` before the page itself ends the attempt (submit, time up), `rearm()` if
 * that submit failed and the student stays on the page. `onClosed` runs once the server has closed the test (or after a "left"
 * signal, so the page can show what the server says).
 */
export function usePlatformLock(opts: {
  assignmentId: string | null;
  attemptId: string | null;
  enabled: boolean;
  beatEveryMs?: number;
  answers: Record<string, string>;
  onClosed: (why: LockWhy | null) => void;
}) {
  const { assignmentId, attemptId, enabled } = opts;
  const beatEveryMs = Math.max(2000, opts.beatEveryMs ?? 5000);
  const armed = useRef(false);
  const answers = useRef(opts.answers);
  answers.current = opts.answers;
  const onClosed = useRef(opts.onClosed);
  onClosed.current = opts.onClosed;

  useEffect(() => {
    if (!enabled || !assignmentId || !attemptId) return;
    const key = `${assignmentId}/${attemptId}`;
    const pending = pendingLeave.get(key);
    if (pending) { clearTimeout(pending); pendingLeave.delete(key); }
    armed.current = true;
    let fsEntered = !!fullscreenElement();
    const leave = (why: 'page_hidden' | 'fullscreen_exit', notify = true) => {
      if (!armed.current) return;
      armed.current = false;
      const sent = sendPlatformLockSignal(assignmentId, attemptId, 'leave', { why, answers: answers.current });
      if (notify) void sent.then(() => onClosed.current(why));
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') leave('page_hidden'); };
    const onPageHide = () => leave('page_hidden');
    const onFullscreen = () => {
      if (fullscreenElement()) fsEntered = true;
      else if (fsEntered) leave('fullscreen_exit');
    };
    const block = (e: Event) => { if (armed.current) e.preventDefault(); };
    const blocked = ['copy', 'cut', 'paste', 'contextmenu', 'drop'] as const;
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('webkitfullscreenchange', onFullscreen);
    for (const type of blocked) document.addEventListener(type, block, true);
    const beat = setInterval(() => {
      if (!armed.current || document.visibilityState !== 'visible') return;
      void sendPlatformLockSignal(assignmentId, attemptId, 'heartbeat').then((r) => {
        if (r === 'closed' && armed.current) {
          armed.current = false;
          onClosed.current('heartbeat_lost');
        }
      });
    }, beatEveryMs);
    // Hidden already when armed (started in a background tab): that is leaving too.
    if (document.visibilityState === 'hidden') leave('page_hidden');
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('webkitfullscreenchange', onFullscreen);
      for (const type of blocked) document.removeEventListener(type, block, true);
      clearInterval(beat);
      if (armed.current) {
        // The exam page went away while the test was open (another page in ENARA): that is leaving the test.
        armed.current = false;
        pendingLeave.set(key, setTimeout(() => {
          pendingLeave.delete(key);
          void sendPlatformLockSignal(assignmentId, attemptId, 'leave', { why: 'page_hidden', answers: answers.current });
        }, 0));
      }
    };
  }, [enabled, assignmentId, attemptId, beatEveryMs]);

  const disarm = useCallback(() => { armed.current = false; }, []);
  const rearm = useCallback(() => { if (enabled && attemptId) armed.current = true; }, [enabled, attemptId]);
  return { disarm, rearm, isArmed: () => armed.current };
}
