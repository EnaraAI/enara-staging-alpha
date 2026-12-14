import React, { useEffect, useRef, useState } from 'react';
import { ApiError, clearSession, exchangeLmsHandoff, exchangeLmsLaunch, isLmsPreview, isLmsSession, lmsNewTabTarget, SessionUser, type LmsNewTabTarget } from '../services/apiService';
import { lmsLaunchPortal, type UiRole } from '../services/roleRouting';
import { isInFrame } from '../services/micCheck';
import { OpenInNewTab } from '../components/OpenInNewTab';

// Landing page for a launch from an LMS: /lms/launch#lt=<one-time token>, or
// for "Open in new tab": /lms/launch#hc=<one-time code> (60 seconds, used
// once). Either is read from the fragment (never sent to a server by the
// browser), removed from the address bar, and exchanged once for an ENARA
// session. No cookies are needed. When the browser blocks storage inside the
// LMS frame, or the launch was cookieless, "Open in new tab" is offered.

export const onLmsLaunchPath = () => window.location.pathname.replace(/\/$/, '') === '/lms/launch';

const inFrame = isInFrame();

const ROLE_NOT_SUPPORTED = 'ENARA does not open this kind of account from your LMS. Ask your school administrator.';

// Locked exam (services/seb.ts sebHandoffFromAddress): Safe Exam Browser opened /?exam=<id> with an "Open in new tab"
// code appended. The address keeps ?exam=<id> (SEB's keys are for the exam page); only the code is removed.
// A code that no longer works is explained in one language: the student's (sent with the link), else the device's.
type SebHandoff = { examId: string; code: string; lang?: 'ar' | 'en' | null };
const SEB_CODE_ERRORS = new Set(['HANDOFF_CODE_INVALID', 'HANDOFF_CODE_EXPIRED', 'HANDOFF_CODE_USED']);
const SEB_CODE_EXPIRED = {
  en: { title: "We couldn't open ENARA", text: 'This link has expired. Go back to the exam page in your LMS and press "Open in Safe Exam Browser" again.' },
  ar: { title: 'تعذّر فتح إنارة', text: 'انتهت صلاحية الرابط: ارجع إلى صفحة الامتحان في نظام التعلّم، واضغط «افتح في متصفح الامتحانات الآمن» مرة أخرى.' },
} as const;
const deviceLang = (): 'ar' | 'en' => { try { return /^ar\b/i.test(navigator.language) ? 'ar' : 'en'; } catch { return 'en'; } };

export const LmsLaunch: React.FC<{ onReady: (role: UiRole, user: SessionUser) => void; seb?: SebHandoff | null }> = ({ onReady, seb }) => {
  const [error, setError] = useState<string | null>(null);
  // Shown under the message so support can find the cause (e.g. lms_role_not_supported).
  const [reference, setReference] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ token: string; target: LmsNewTabTarget } | null>(null);
  const [sebExpired, setSebExpired] = useState<'ar' | 'en' | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.hash.slice(1));
    const token = seb ? null : params.get('lt');
    const code = seb ? seb.code : params.get('hc');
    const home = seb ? `/?exam=${encodeURIComponent(seb.examId)}` : '/';
    window.history.replaceState({}, document.title, seb ? home : '/lms/launch');
    if (!token && !code) {
      setError('This link has no sign-in information. Please open the activity again from your LMS.');
      return;
    }
    (code ? exchangeLmsHandoff(code) : exchangeLmsLaunch(token!))
      .then((res) => {
        // The portal comes from the ENARA account's role; an unsupported role
        // never opens the staff portal (P0 item 1). The server refuses these
        // too; this is a second guard, and drops the session just stored.
        const portal = lmsLaunchPortal(res.user.role, res.launch.preview === true);
        if (!portal.role) {
          clearSession();
          setReference(portal.code ?? 'lms_role_not_supported');
          setError(ROLE_NOT_SUPPORTED);
          return;
        }
        if (!res.stored) {
          const t = res.launch.target;
          setBlocked({
            token: res.token,
            target: {
              classId: res.launch.classId,
              assignmentId: t?.kind === 'assignment' ? t.assignmentId : null,
              resourceLinkId: res.launch.resourceLinkId ?? null,
              page: t?.kind === 'page' ? t.page : null,
            },
          });
          return;
        }
        window.history.replaceState({}, document.title, home);
        onReady(portal.role, res.user);
      })
      .catch((e: Error) => {
        if (e instanceof ApiError && e.code) setReference(e.code.toLowerCase());
        const sebCode = !!seb && e instanceof ApiError && !!e.code && SEB_CODE_ERRORS.has(e.code);
        if (sebCode) setSebExpired(seb?.lang ?? deviceLang());
        setError(sebCode ? SEB_CODE_EXPIRED.en.text : e.message || 'We could not sign you in. Please open the activity again from your LMS.');
      });
  }, [onReady, seb]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white rounded-2xl p-8 shadow-sm border border-slate-100 text-center">
        {error ? (
          <>
            {sebExpired ? (
              <div lang={sebExpired} dir={sebExpired === 'ar' ? 'rtl' : 'ltr'} data-testid="seb-code-expired">
                <h1 className="text-xl font-bold text-slate-900 mb-2">{SEB_CODE_EXPIRED[sebExpired].title}</h1>
                <p className="text-slate-600">{SEB_CODE_EXPIRED[sebExpired].text}</p>
              </div>
            ) : (
              <>
                <h1 className="text-xl font-bold text-slate-900 mb-2">We couldn't open ENARA</h1>
                <p className="text-slate-600">{error}</p>
              </>
            )}
            {reference && (
              <p data-testid="lms-launch-reference" className="text-xs text-slate-400 mt-4" {...(sebExpired === 'ar' ? { lang: 'ar', dir: 'rtl' } : {})}>
                {sebExpired === 'ar' ? 'رمز المرجع: ' : 'Reference code: '}<code dir="ltr">{reference}</code>
              </p>
            )}
          </>
        ) : blocked ? (
          <>
            <h1 className="text-xl font-bold text-slate-900 mb-2">Open ENARA in a new tab</h1>
            <p className="text-slate-600 mb-6">Your browser does not let ENARA keep you signed in inside this page.</p>
            <OpenInNewTab
              target={() => blocked.target}
              bearer={blocked.token}
              label="Open in new tab"
              className="w-full py-3 bg-slate-900 text-white rounded-xl font-bold disabled:opacity-60"
            />
          </>
        ) : (
          <p className="text-slate-500">Signing you in…</p>
        )}
      </div>
    </div>
  );
};

/** A slim bar shown inside the LMS frame: "Open in new tab" (needed for mic and camera, and when the frame is cramped). */
export const LmsFrameBar: React.FC<{ page?: string }> = ({ page }) => {
  if (!inFrame || !isLmsSession()) return null;
  // The new tab lands on the same step: the launch's activity on the
  // assignments pages, otherwise the page the student is on.
  const onAssignments = !page || page === 'assignments-student' || page === 'class-assignments';
  return (
    <div className="bg-slate-900 text-white text-sm px-4 py-1.5 flex items-center justify-end gap-3">
      <span className="opacity-80">Opened from your LMS</span>
      <OpenInNewTab target={() => lmsNewTabTarget(onAssignments ? {} : { page })} label="Open in new tab" />
    </div>
  );
};

/** Always on top of a student preview opened from the LMS by a teacher or admin. */
export const LmsPreviewBanner: React.FC = () => {
  if (!isLmsPreview()) return null;
  return (
    <div role="status" data-testid="lms-preview-banner" className="bg-amber-100 text-amber-900 border-b border-amber-300 text-sm font-semibold px-4 py-2 text-center">
      Preview as student — nothing is saved
    </div>
  );
};
