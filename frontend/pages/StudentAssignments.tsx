import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Clock, Loader2, MessagesSquare, Send } from 'lucide-react';
import {
  appealMyResult,
  converseMyAssignment,
  fetchMe,
  fetchMyAssignment,
  fetchMyAssignments,
  saveMyUiLanguage,
  saveMyAssignmentDraft,
  startMyAssignment,
  startTutorHandoff,
  submitMyAssignment,
} from '../services/apiService';
import { toast } from '../services/toastService';
import { SpeakingExam } from '../components/SpeakingExam';
import { EngineQuestion, engineShowsStem, type UiLang } from '../components/EngineQuestion';
import { QuestionImage } from '../components/QuestionImage';
import { KpiCard, SparkBadge, SparkCard, SparkChips, SparkPageHeader } from '../components/spark/Cards';
import { useUiDesign } from '../services/useUiDesign';
import { useExamIntegrity } from '../components/ExamIntegrity';
import { arabicDateTime, localeOf, studentText, textDir, type StudentText } from '../services/studentTestText';
import { CalendarClock, CheckCircle2, ListTodo, Lock } from 'lucide-react';
import { ApiError, isLmsSession, lmsNewTabTarget, lmsNewTabUrl } from '../services/apiService';
import { SEB_AUTO_OPEN_WAIT_MS, inSafeExamBrowser, onAppleMobile, sebLinkWithCode, shouldAutoOpenSeb } from '../services/seb';
import { isolateLtr } from '../components/BidiText';
import { LOCK_TEXT, PlatformLockClosed, PlatformLockOn, PlatformLockWarning, enterFullscreen, exitFullscreen, usePlatformLock } from '../components/PlatformLock';

// Student assignments (Phase 3): work set by teachers with due dates. Enara
// grades submissions and shows results as soon as they pass its checks;
// students can ask their teacher to look again at a result.

// Server messages are in English: an Arabic screen shows its own words instead.
const errorText = (err: unknown, t: StudentText) => (t.lang === 'ar' ? t.somethingWrong : err instanceof Error ? err.message : t.somethingWrong);

// Locked exam (backend services/lockedExam.ts): what the server says when this browser may not open the exam.
// fallback 'platform_lock': never a dead end, the student can continue under the in-platform lock (the server enforces it).
type LockedInfo = { reason?: string | null; message?: { ar: string; en: string } | null; openInSebUrl?: string; downloadUrl?: string; quitUrl?: string; fallback?: string | null };
const lockedFromError = (err: unknown): LockedInfo | null =>
  err instanceof ApiError && (err.code === 'SEB_REQUIRED' || err.code === 'SEB_SETTINGS_DIFFER') && err.details?.lockedExam ? (err.details as LockedInfo) : null;
// In-platform lock (components/PlatformLock.tsx): the server closed this test (the student left the page), or wants the rules confirmed.
const lockClosedError = (err: unknown) => err instanceof ApiError && err.code === 'PLATFORM_LOCK_CLOSED';
const lockConfirmError = (err: unknown) => err instanceof ApiError && err.code === 'PLATFORM_LOCK_CONFIRM';

// "Open in Safe Exam Browser" for a student who came from the LMS (no ENARA password to sign in with inside SEB): the
// link carries a fresh one-time "Open in new tab" code (60 seconds, used once) that SEB hands to the exam page
// (services/seb.ts). Anyone else, or if no code can be made, gets the plain link.
async function sebHref(openInSebUrl: string, assignmentId: string | undefined, lang: UiLang): Promise<string> {
  if (!isLmsSession() || !assignmentId) return openInSebUrl;
  try {
    const code = /[#&]hc=([A-Za-z0-9_-]{43})/.exec(await lmsNewTabUrl(lmsNewTabTarget({ assignmentId })))?.[1];
    if (code) return sebLinkWithCode(openInSebUrl, code, lang);
  } catch { /* the plain link still opens SEB */ }
  return openInSebUrl;
}

async function openInSeb(e: React.MouseEvent<HTMLAnchorElement>, openInSebUrl: string, assignmentId: string | undefined, lang: UiLang) {
  if (!isLmsSession() || !assignmentId) return;
  e.preventDefault();
  window.location.href = await sebHref(openInSebUrl, assignmentId, lang);
}

// The box when Safe Exam Browser did not open, in the student's language only (uiLang): the server's message, the two links, and
// "Continue with the in-platform lock" (never a dead end). Arabic is right to left with "Safe Exam Browser" isolated (isolateLtr),
// so its brackets and full stop stay put.
const LOCKED_TEXT = {
  ar: { title: 'امتحان مقفول', opening: 'جارٍ فتح متصفح الامتحانات الآمن…', open: 'افتح في متصفح الامتحانات الآمن', download: 'حمّل متصفح الامتحانات الآمن', continue: 'المتابعة بالقفل داخل المنصة', ok: 'امتحان مقفول: تم التحقق من متصفح الامتحانات الآمن.', quit: 'الخروج من متصفح الامتحانات الآمن' },
  en: { title: 'Locked exam', opening: 'Opening Safe Exam Browser…', open: 'Open in Safe Exam Browser', download: 'Download Safe Exam Browser', continue: 'Continue with the in-platform lock', ok: 'Locked exam: Safe Exam Browser checked.', quit: 'Exit Safe Exam Browser' },
} as const;

function LockedExamNotice({ info, assignmentId, lang, onContinue }: { info: LockedInfo; assignmentId?: string; lang: UiLang; onContinue?: () => void }) {
  const differ = info.reason === 'seb_settings_differ';
  const t = LOCKED_TEXT[lang];
  // Outside SEB (not SEB with other settings): follow the seb(s):// link by itself first (services/seb.ts shouldAutoOpenSeb);
  // the box below shows after SEB_AUTO_OPEN_WAIT_MS, or at once when it already tried in this tab. Not for a student who came
  // from the LMS on a computer: SEB there cannot take the one-time code, so it would open on a sign-in page they cannot use
  // (they continue with the in-platform lock); on iPad/iPhone it can.
  const auto = !differ && !!info.openInSebUrl && !!assignmentId && (!isLmsSession() || onAppleMobile());
  const [opening, setOpening] = useState(auto);
  useEffect(() => {
    if (!auto || !assignmentId || !shouldAutoOpenSeb(assignmentId)) { setOpening(false); return; }
    let cancelled = false;
    const timer = setTimeout(() => { cancelled = true; setOpening(false); }, SEB_AUTO_OPEN_WAIT_MS);
    void sebHref(info.openInSebUrl!, assignmentId, lang).then((href) => {
      if (cancelled) return;
      document.documentElement.dataset.sebAutoOpen = href.replace(/[?&]hc=[^&]*/, '?hc=…'); // what was tried (checks; the one-time code left out)
      window.location.href = href;
    });
    return () => { cancelled = true; clearTimeout(timer); };
  }, [auto, assignmentId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (opening) {
    return (
      <div lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} className="border border-amber-300 bg-amber-50 rounded-xl p-4 space-y-2" role="status" data-testid="seb-auto-opening">
        <p className="flex items-center gap-2 font-bold text-slate-900"><Lock className="w-4 h-4" aria-hidden="true" /> <span>{t.title}</span></p>
        <p className="flex items-center gap-2 text-sm text-slate-800"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> <span>{t.opening}</span></p>
      </div>
    );
  }
  return (
    <div lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} className="border border-amber-300 bg-amber-50 rounded-xl p-4 space-y-3" role="alert" data-testid="locked-exam-notice">
      <p className="flex items-center gap-2 font-bold text-slate-900"><Lock className="w-4 h-4" aria-hidden="true" /> <span>{t.title}</span></p>
      {info.message?.[lang] && <p className="text-sm text-slate-800 leading-relaxed" data-testid="locked-exam-message">{lang === 'ar' ? isolateLtr(info.message[lang]) : info.message[lang]}</p>}
      <div className="flex flex-wrap gap-2">
        {info.openInSebUrl && (
          <a href={info.openInSebUrl} onClick={(e) => void openInSeb(e, info.openInSebUrl!, assignmentId, lang)} className="px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold" data-testid="open-in-seb">
            {t.open}
          </a>
        )}
        {!differ && info.downloadUrl && (
          <a href={info.downloadUrl} target="_blank" rel="noopener noreferrer" className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-800" data-testid="download-seb">
            {t.download}
          </a>
        )}
      </div>
      {info.fallback === 'platform_lock' && onContinue && (
        <button type="button" onClick={onContinue} className="px-4 py-2 rounded-lg border border-teal-700 bg-white text-sm font-semibold text-teal-800" data-testid="seb-fallback-continue">
          {t.continue}
        </button>
      )}
    </div>
  );
}

// Labels are in the learner's screen language (services/studentTestText.ts); the colours are the same in both.
const STATUS_TONE: Record<string, string> = {
  not_started: 'bg-slate-100 text-slate-700',
  in_progress: 'bg-sky-100 text-sky-800',
  submitted: 'bg-indigo-100 text-indigo-800',
  grading: 'bg-indigo-100 text-indigo-800',
  grading_delayed: 'bg-amber-100 text-amber-800',
  awaiting_review: 'bg-indigo-100 text-indigo-800',
  graded: 'bg-indigo-100 text-indigo-800',
  released: 'bg-emerald-100 text-emerald-800',
  missing: 'bg-rose-100 text-rose-800',
};

const formatWhen = (iso: string, tz: string, t: StudentText) => {
  if (t.lang === 'ar') return arabicDateTime(iso, tz);
  const locale = localeOf(t.lang);
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString(locale);
  }
};

function Countdown({ until, onEnd, t }: { until: string; onEnd: () => void; t: StudentText }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, new Date(until).getTime() - now);
  useEffect(() => {
    if (left === 0) onEnd();
  }, [left === 0]);
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  return (
    <span className={`inline-flex items-center gap-1 text-sm font-semibold tabular-nums ${left < 120000 ? 'text-rose-700' : 'text-slate-700'}`} role="timer" aria-live="off">
      <Clock className="w-4 h-4" /> {t.timeLeft(`${m}:${String(s).padStart(2, '0')}`)}
    </span>
  );
}

function Appeal({ assignmentId, attemptId, questionId, onDone, t }: { assignmentId: string; attemptId: string; questionId?: string; onDone: () => void; t: StudentText }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) return <button onClick={() => setOpen(true)} className="text-xs text-teal-700 font-semibold">{t.appealAsk}</button>;
  const send = async () => {
    setBusy(true);
    try {
      await appealMyResult(assignmentId, attemptId, message, questionId);
      toast.success(t.appealSent, t.appealReply);
      setOpen(false);
      onDone();
    } catch (err) {
      toast.error(t.notSent, errorText(err, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <textarea aria-label={t.appealLabel} dir="auto" className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm" placeholder={t.appealPlaceholder} value={message} onChange={(e) => setMessage(e.target.value)} />
      <div className="flex gap-2">
        <button disabled={busy || !message.trim()} onClick={send} className="px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-semibold disabled:opacity-50">{t.send}</button>
        <button onClick={() => setOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs">{t.cancel}</button>
      </div>
    </div>
  );
}

function Result({ r, assignmentId, onChanged, t, tz }: { r: any; assignmentId: string; onChanged: () => void; t: StudentText; tz: string }) {
  // While grading runs, check back every few seconds until the result is in.
  const reload = useRef(onChanged);
  reload.current = onChanged;
  useEffect(() => {
    if (r.released || r.processing !== 'grading') return;
    const t = setInterval(() => reload.current(), 4000);
    return () => clearInterval(t);
  }, [r.released, r.processing, r.attemptId]);
  if (!r.released) {
    const when = t.submittedAt(t.lang === 'ar' ? arabicDateTime(r.submittedAt, tz) : new Date(r.submittedAt).toLocaleString(), !!r.late);
    if (r.processing === 'delayed') return <p className="text-sm text-amber-800">{when} {t.delayed}</p>;
    if (r.processing === 'with_teacher') return <p className="text-sm text-slate-600">{when} {t.withTeacher}</p>;
    return <p className="text-sm text-slate-600 inline-flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> {when} {t.grading}</p>;
  }
  const appealFor = (questionId?: string) => (r.appeals || []).find((p: any) => (p.questionId ?? null) === (questionId ?? null));
  const AppealState = ({ questionId }: { questionId?: string }) => {
    const p = appealFor(questionId);
    if (!p) return <Appeal assignmentId={assignmentId} attemptId={r.attemptId} questionId={questionId} onDone={onChanged} t={t} />;
    if (p.status === 'open') return <p className="text-xs text-slate-500">{t.appealWaiting}</p>;
    return <p className="text-xs text-slate-700 bg-slate-50 rounded p-2"><b>{t.appealAnswered(p.status === 'upheld')}</b> <span dir="auto">{p.response}</span></p>;
  };
  return (
    <div className="space-y-3">
      <p className="text-lg font-bold text-slate-900">
        {t.scoreLine(r.totalPoints, r.maxPoints)} <span className="text-slate-500 font-medium">({t.pct(r.score)})</span>
        {r.late && <span className="ms-2 text-xs font-semibold text-amber-700">{t.submittedLate}</span>}
      </p>
      {r.overallFeedback && <p className="text-sm bg-emerald-50 border border-emerald-100 rounded-lg p-3 text-slate-800" dir="auto">{r.overallFeedback}</p>}
      <ol className="space-y-3">
        {r.answers.map((a: any, i: number) => (
          <li key={a.questionId} className="border border-slate-200 rounded-lg p-3 space-y-1">
            <div className="flex justify-between gap-3">
              {(() => { const d = textDir(a.questionText, t.dir); return <p className="text-sm font-semibold text-slate-900" dir={d}><bdi dir={d}>{i + 1}.</bdi> {a.questionText}</p>; })()}
              <span className="text-sm font-semibold tabular-nums text-slate-700 shrink-0" dir="ltr">{a.points ?? '–'} / {a.maxPoints}</span>
            </div>
            <p className="text-sm text-slate-700 whitespace-pre-wrap"><span className="text-slate-500">{t.yourAnswer}</span><span dir="auto">{String(a.answerText || a.studentAnswer || '—')}</span></p>
            {r.answerKeyShown && a.correctAnswer !== undefined && <p className="text-sm text-slate-700">{t.correctAnswer}<b dir="auto">{String(a.correctAnswer)}</b></p>}
            {r.answerKeyShown && a.explanation && <p className="text-sm text-slate-600" dir="auto">{a.explanation}</p>}
            {a.scoreExplanation && <p className="text-sm text-slate-700"><span className="text-slate-500">{t.whyScore}</span><span dir="auto">{a.scoreExplanation}</span></p>}
            {a.strengths?.length > 0 && <p className="text-sm text-emerald-800"><span className="font-semibold">{t.wentWell}</span><span dir="auto">{a.strengths.join(' · ')}</span></p>}
            {a.improvements?.length > 0 && <p className="text-sm text-amber-800"><span className="font-semibold">{t.toWorkOn}</span><span dir="auto">{a.improvements.join(' · ')}</span></p>}
            {a.feedback && <p className="text-sm text-slate-800 bg-slate-50 rounded p-2" dir="auto">{a.feedback}</p>}
            <AppealState questionId={a.questionId} />
          </li>
        ))}
      </ol>
      {!r.answerKeyShown && <p className="text-xs text-slate-500">{t.keyLater}</p>}
    </div>
  );
}

// Conversation exam: the AI examiner asks each question in turn (and may ask
// one follow-up); what the student says is recorded as their answer.
function ConversationExam({ assignmentId, attempt, questionCount, busy, onSubmit, t }: { assignmentId: string; attempt: any; questionCount: number; busy: boolean; onSubmit: () => void; t: StudentText }) {
  const [turns, setTurns] = useState<any[]>(attempt.conversation || []);
  const [state, setState] = useState<{ index: number; probed: boolean; done: boolean } | null>(attempt.conversationState);
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  const send = useCallback(async (text?: string) => {
    setSending(true);
    if (text) setTurns((t) => [...t, { role: 'student', text, pending: true }]);
    try {
      const r = await converseMyAssignment(assignmentId, attempt.id, text);
      setTurns((t) => [...t.filter((x) => !x.pending), ...r.turns]);
      setState(r.state);
      if (text) setMsg('');
    } catch (err) {
      setTurns((t) => t.filter((x) => !x.pending));
      toast.error(t.notSent, errorText(err, t));
    } finally {
      setSending(false);
    }
  }, [assignmentId, attempt.id, t]);

  useEffect(() => {
    if (!started.current && !attempt.conversationState) { started.current = true; send(); }
  }, [attempt.conversationState, send]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [turns, sending]);

  const done = !!state?.done;
  const current = state ? Math.min(state.index + 1, questionCount) : 1;
  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col" style={{ height: 'calc(100vh - 230px)', minHeight: 480 }}>
      <div className="px-5 py-3 border-b border-slate-200 flex items-center gap-3">
        <div className="w-9 h-9 rounded-full bg-teal-700 text-white flex items-center justify-center"><MessagesSquare className="w-4 h-4" aria-hidden="true" /></div>
        <div className="flex-1">
          <p className="font-semibold text-slate-900 text-sm">{t.examiner}</p>
          <p className="text-xs text-slate-500">{done ? t.allDone : t.questionOf(current, questionCount)} · {t.ownWords}</p>
        </div>
        <div className="w-40 h-1.5 bg-slate-100 rounded-full overflow-hidden" aria-hidden="true">
          <div className="h-full bg-teal-600 transition-all" style={{ width: `${((done ? questionCount : current - 1) / questionCount) * 100}%` }} />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-5 space-y-3 bg-slate-50" aria-live="polite">
        {turns.map((turn, i) => (
          <div key={i} className={`flex ${turn.role === 'student' ? 'justify-end' : 'justify-start'}`}>
            <div dir="auto" className={`max-w-[75%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap ${turn.role === 'student' ? 'bg-teal-700 text-white rounded-br-sm' : 'bg-white border border-slate-200 text-slate-800 rounded-bl-sm'} ${turn.pending ? 'opacity-70' : ''}`}>
              {turn.kind === 'follow_up' && <span className="block text-[11px] font-semibold text-teal-700 mb-0.5">{t.followUp}</span>}
              {turn.text}
            </div>
          </div>
        ))}
        {sending && <div className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="w-3 h-3 animate-spin" /> {t.listening}</div>}
        <div ref={endRef} />
      </div>
      {done ? (
        <div className="p-4 border-t border-slate-200 flex items-center justify-between gap-3">
          <p className="text-sm text-slate-600">{t.savedSubmit}</p>
          <button disabled={busy} onClick={onSubmit} className="px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold disabled:opacity-50">{t.submitExam}</button>
        </div>
      ) : (
        <form className="p-3 border-t border-slate-200 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (msg.trim() && !sending && state) send(msg.trim()); }}>
          <textarea
            aria-label={t.yourAnswerLabel}
            dir="auto"
            rows={2}
            className="flex-1 border border-slate-300 rounded-lg p-2.5 text-sm resize-none"
            placeholder={t.typeAnswer}
            value={msg}
            onChange={(e) => setMsg(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (msg.trim() && !sending && state) send(msg.trim()); } }}
          />
          <button type="submit" disabled={!msg.trim() || sending || !state} className="px-4 rounded-lg bg-teal-700 text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center gap-1.5"><Send className="w-4 h-4 rtl:-scale-x-100" aria-hidden="true" /> {t.send}</button>
        </form>
      )}
    </div>
  );
}

export const StudentAssignments: React.FC<{ onAskTutor?: (message: string, sessionId?: string) => void; initialAssignmentId?: string }> = ({ onAskTutor, initialAssignmentId }) => {
  const [list, setList] = useState<any[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [work, setWork] = useState<{ attempt: any; questions: any[]; format?: string; speaking?: any; speakingAttempt?: any; integrity?: { enabled?: boolean }; platformLock?: { enabled?: boolean; beatEveryMs?: number } } | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // Assessment engine P1b: the learner's screen language for the new question types (saved on the account).
  const [uiLang, setUiLang] = useState<UiLang>('en');
  useEffect(() => { fetchMe().then((m: any) => { if (m?.uiLanguage === 'ar' || m?.uiLanguage === 'en') setUiLang(m.uiLanguage); }).catch(() => undefined); }, []);
  const switchLang = () => { const next: UiLang = uiLang === 'ar' ? 'en' : 'ar'; setUiLang(next); saveMyUiLanguage(next).catch(() => undefined); try { window.dispatchEvent(new CustomEvent('enara:ui-lang', { detail: next })); } catch { /* old browser */ } };
  // The page's own words follow the same language (Arabic: right to left).
  const t = studentText(uiLang);
  // Arabic screens show dates in the school's clock (Institution.timeZone) even when an assignment was saved with UTC; English as before.
  const [schoolTz, setSchoolTz] = useState<string | null>(null);
  const zoneOf = (tz: string) => (t.lang === 'ar' && schoolTz ? schoolTz : tz);
  const when = (iso: string, tz: string) => formatWhen(iso, zoneOf(tz), t);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  // Locked exam: set when the server refused this browser (start, save or submit).
  const [locked, setLocked] = useState<LockedInfo | null>(null);
  const dirty = useRef(false);
  const spark = useUiDesign() === 'spark';
  const [filter, setFilter] = useState('todo');
  // Exam integrity (docs/lms/ANTI_CHEAT.md): records while an attempt is open, when the school has it on.
  const integrity = useExamIntegrity(openId && work ? work.attempt?.id : null, Boolean(work?.integrity?.enabled));
  // In-platform lock: the rules shown before Start; while the test is open, leaving the page closes it (the server decides).
  const [lockWarning, setLockWarning] = useState(false);
  const lockClosed = useRef<() => void>(() => undefined);
  const lock = usePlatformLock({
    assignmentId: openId,
    attemptId: openId && work ? work.attempt?.id ?? null : null,
    enabled: Boolean(work?.platformLock?.enabled),
    beatEveryMs: work?.platformLock?.beatEveryMs,
    answers,
    onClosed: () => lockClosed.current(),
  });

  const loadList = () => fetchMyAssignments().then((r: any) => { if (r.schoolTimeZone) setSchoolTz(r.schoolTimeZone); setList(r.assignments); }).catch((err) => { toast.error(t.couldNotLoad, errorText(err, t)); setList([]); });
  useEffect(() => { loadList(); }, []);
  // Opened from an LMS activity: that assignment straight away.
  useEffect(() => { if (initialAssignmentId) void open(initialAssignmentId); }, [initialAssignmentId]);

  const open = async (id: string) => {
    setOpenId(id);
    setDetail(null);
    setWork(null);
    setLocked(null);
    setLockWarning(false);
    try {
      const d = await fetchMyAssignment(id);
      if (d?.schoolTimeZone) setSchoolTz(d.schoolTimeZone);
      setDetail(d);
    } catch (err) {
      toast.error(t.couldNotOpen, errorText(err, t));
      setOpenId(null);
    }
  };

  // Quiet reload (no loading state), for polling and after an appeal.
  const refresh = async (id: string) => {
    try {
      const d = await fetchMyAssignment(id);
      if (d?.schoolTimeZone) setSchoolTz(d.schoolTimeZone);
      setDetail(d);
    } catch {
      // Keep what is shown; the next refresh tries again.
    }
  };

  const start = async (platformLockAccepted = false) => {
    if (!openId) return;
    setBusy(true);
    try {
      const r = await startMyAssignment(openId, { platformLockAccepted });
      setAnswers(Object.fromEntries(Object.entries(r.attempt.draftAnswers || {}).map(([k, v]) => [k, String(v)])));
      setWork(r);
      setSavedAt(r.attempt.draftSavedAt);
      setLocked(null);
      setLockWarning(false);
    } catch (err) {
      const refused = lockedFromError(err);
      if (refused) { setLocked(refused); return; }
      if (platformLockAccepted) exitFullscreen();
      if (lockConfirmError(err)) { setLockWarning(true); return; }
      if (lockClosedError(err)) { setLockWarning(false); await refresh(openId); return; }
      toast.error(t.couldNotStart, errorText(err, t));
    } finally {
      setBusy(false);
    }
  };
  // The student confirmed the rules: full screen first (only allowed inside this click), then the test.
  const confirmLockAndStart = () => {
    enterFullscreen();
    void start(true);
  };
  // The server closed the test (the page was left, or went silent): out of full screen, and the page shows what happened.
  lockClosed.current = () => {
    lock.disarm();
    exitFullscreen();
    integrity.submitted();
    setConfirm(false);
    setWork(null);
    if (openId) void Promise.all([open(openId), loadList()]);
  };

  const save = useCallback(async () => {
    if (!openId || !work || !dirty.current) return;
    dirty.current = false;
    try {
      const r = await saveMyAssignmentDraft(openId, work.attempt.id, answers);
      setSavedAt(r.savedAt);
    } catch (err) {
      dirty.current = true;
      if (lockClosedError(err)) { lockClosed.current(); return; }
      const refused = lockedFromError(err);
      if (refused) setLocked(refused);
    }
  }, [openId, work, answers]);

  useEffect(() => {
    if (!work) return;
    const t = setInterval(save, 15000);
    return () => clearInterval(t);
  }, [work, save]);

  const submit = async () => {
    if (!openId || !work) return;
    setBusy(true);
    setConfirm(false);
    // The page itself ends the attempt: the lock stands down first (a submit is never "leaving").
    lock.disarm();
    try {
      await submitMyAssignment(openId, work.attempt.id, answers);
      integrity.submitted();
      exitFullscreen();
      toast.success(t.submitted, t.received);
      setWork(null);
      await Promise.all([open(openId), loadList()]);
    } catch (err) {
      if (lockClosedError(err)) { lockClosed.current(); return; }
      lock.rearm();
      const refused = lockedFromError(err);
      if (refused) setLocked(refused);
      toast.error(t.notSubmitted, t.notSubmittedBody(refused ? refused.message?.[t.lang] ?? errorText(err, t) : errorText(err, t)));
    } finally {
      setBusy(false);
    }
  };

  const askTutor = async (kind: 'assignment' | 'result', refId: string) => {
    if (!onAskTutor) return;
    try {
      const r = await startTutorHandoff(kind, refId);
      onAskTutor('', r.sessionId);
    } catch (err) {
      toast.error(t.tutorUnavailable, errorText(err, t));
    }
  };

  if (list === null) return <div className="p-8 flex items-center gap-2 text-slate-500" dir={t.dir} lang={t.lang}><Loader2 className="w-4 h-4 animate-spin" /> {t.loading}</div>;

  if (openId && work && work.format === 'english_conversation' && work.speaking) {
    return (
      <div className="max-w-3xl mx-auto p-4 sm:p-8 space-y-4" dir={t.dir} lang={t.lang}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-semibold text-slate-700">{t.speakingExam}</p>
          {work.attempt.expiresAt && work.speakingAttempt && <Countdown t={t} until={work.attempt.expiresAt} onEnd={() => { toast.info(t.timeUp, t.submittingSpeech); submit(); }} />}
        </div>
        <SpeakingExam assignmentId={openId} attempt={{ ...work.attempt, speakingStarted: Boolean(work.speakingAttempt) }} settings={work.speaking} busy={busy} onSubmit={submit} />
      </div>
    );
  }

  if (openId && work && work.format === 'conversation') {
    return (
      <div className="max-w-3xl mx-auto p-4 sm:p-8 space-y-4" dir={t.dir} lang={t.lang}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-semibold text-slate-700">{t.conversationExam}</p>
          {work.attempt.expiresAt && <Countdown t={t} until={work.attempt.expiresAt} onEnd={() => { toast.info(t.timeUp, t.submittingAnswers); submit(); }} />}
        </div>
        <ConversationExam
          assignmentId={openId}
          attempt={work.attempt}
          questionCount={work.questions.filter((q) => q.type === 'open-response' || q.type === 'short-answer').length}
          busy={busy}
          onSubmit={submit}
          t={t}
        />
      </div>
    );
  }

  if (openId && work) {
    const answered = work.questions.filter((q) => (answers[q.id] ?? '').trim()).length;
    return (
      <div className="max-w-3xl mx-auto p-4 sm:p-8 space-y-5" dir={t.dir} lang={t.lang} data-testid="assignment-work">
        <div className="flex flex-wrap items-center justify-between gap-3 sticky top-0 bg-slate-50/95 py-2 z-10">
          <p className="text-sm text-slate-600" data-testid="assignment-progress">{t.progress(answered, work.questions.length, savedAt ? new Date(savedAt).toLocaleTimeString(localeOf(t.lang)) : null)}</p>
          {work.questions.some((q: any) => q.type === 'engine') && (
            <button type="button" onClick={switchLang} data-testid="ui-lang" lang={uiLang === 'en' ? 'ar' : 'en'} aria-label={uiLang === 'en' ? 'العربية' : 'English'} className="min-w-[44px] min-h-[36px] px-3 rounded-full border border-slate-300 text-sm font-semibold">{uiLang === 'en' ? 'ع' : 'EN'}</button>
          )}
          {work.attempt.expiresAt && <Countdown t={t} until={work.attempt.expiresAt} onEnd={() => { toast.info(t.timeUp, t.submittingAnswers); submit(); }} />}
        </div>
        {locked && <LockedExamNotice info={locked} assignmentId={openId ?? undefined} lang={uiLang} />}
        {work.platformLock?.enabled && <PlatformLockOn lang={uiLang} />}
        {work.questions.map((q: any, i: number) => (
          <fieldset key={q.id} ref={integrity.watch(q.id)} data-integrity-q={q.id} className="bg-white border border-slate-200 rounded-xl p-4">
            <legend className="sr-only">{t.questionN(i + 1)}</legend>
            <div className="flex justify-between gap-3">
              {(() => {
                // The number follows its question's direction: "1." on the left of an English question, on the right of an Arabic one
                // with the period after it (to its left). Isolated, so digits in the question never join it.
                const stem = q.type === 'engine' && !engineShowsStem(q) ? '' : q.text;
                const d = textDir(stem, t.dir);
                return <p className="font-semibold text-slate-900" dir={d}><bdi dir={d}>{i + 1}.</bdi> {stem}</p>;
              })()}
              <span className="text-xs text-slate-500 shrink-0">{t.points(q.points)}</span>
            </div>
            {q.passageImage?.url && <QuestionImage image={q.passageImage} testId={`q-passage-image-${i + 1}`} />}
            {q.image?.url && <QuestionImage image={q.image} testId={`q-image-${i + 1}`} />}
            {q.type === 'engine' && q.engine ? (
              <EngineQuestion q={q} index={i} lang={uiLang} value={answers[q.id] ?? ''} onChange={(v) => { setAnswers({ ...answers, [q.id]: v }); dirty.current = true; integrity.answered(q.id, String(v ?? '').length); }} />
            ) : q.type === 'multiple-choice' || q.type === 'true-false' ? (
              <div className="mt-3 space-y-2">
                {/* A true/false item with no options answers "True" or "False" (the key's words), shown in the learner's language. */}
                {(q.type === 'true-false' && !q.options?.length ? ['True', 'False'] : q.options).map((o: string) => (
                  <label key={o} className="flex items-center gap-2 text-sm text-slate-800 border border-slate-200 rounded-lg px-3 py-2 cursor-pointer has-[:checked]:border-teal-600 has-[:checked]:bg-teal-50">
                    <input type="radio" name={`q-${q.id}`} checked={answers[q.id] === o} onChange={() => { setAnswers({ ...answers, [q.id]: o }); dirty.current = true; integrity.answered(q.id); }} />
                    <span dir="auto">{q.type === 'true-false' && !q.options?.length ? (o === 'True' ? t.trueLabel : t.falseLabel) : o}</span>
                  </label>
                ))}
              </div>
            ) : (
              <>
                <textarea
                  aria-label={t.answerTo(i + 1)}
                  dir="auto"
                  className="mt-3 w-full border border-slate-300 rounded-lg p-3 text-sm min-h-[110px]"
                  value={answers[q.id] ?? ''}
                  onChange={(e) => { setAnswers({ ...answers, [q.id]: e.target.value }); dirty.current = true; integrity.answered(q.id, e.target.value.length); }}
                />
                {q.rubric?.criteria?.length > 0 && (
                  <details className="mt-2 text-xs text-slate-600">
                    <summary className="cursor-pointer">{t.howMarked}</summary>
                    <ul className="mt-1 space-y-1">
                      {q.rubric.criteria.map((c: any) => (
                        <li key={c.id}><b dir="auto">{c.title}</b> ({t.rubricPoints(c.maxPoints)}): {c.levels.map((l: any) => `${l.label} ${l.points}`).join(' · ')}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            )}
          </fieldset>
        ))}
        <div className="flex flex-wrap gap-3">
          <button onClick={save} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold">{t.save}</button>
          <button disabled={busy} onClick={() => setConfirm(true)} className="px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold disabled:opacity-50">{t.submit}</button>
        </div>
        {confirm && createPortal(
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-[1000]" role="dialog" aria-modal="true" aria-labelledby="confirm-title" dir={t.dir} lang={t.lang}>
            <div className="bg-white rounded-xl p-5 max-w-sm w-full space-y-3">
              <h2 id="confirm-title" className="font-bold text-slate-900">{t.confirmTitle}</h2>
              <p className="text-sm text-slate-600">{t.confirmBody(answered, work.questions.length)}</p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setConfirm(false)} className="px-3 py-2 text-sm rounded-lg border border-slate-300">{t.keepWorking}</button>
                <button onClick={submit} className="px-3 py-2 text-sm rounded-lg bg-teal-700 text-white font-semibold">{t.submit}</button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      </div>
    );
  }

  if (openId) {
    if (!detail) return <div className="p-8 flex items-center gap-2 text-slate-500" dir={t.dir} lang={t.lang}><Loader2 className="w-4 h-4 animate-spin" /> {t.loading}</div>;
    const a = detail.assignment;
    return (
      <div className="max-w-3xl mx-auto p-4 sm:p-8 space-y-5" dir={t.dir} lang={t.lang}>
        <button onClick={() => { setOpenId(null); loadList(); }} className="inline-flex items-center gap-1 text-sm text-teal-700 font-semibold"><ArrowLeft className="w-4 h-4 rtl:-scale-x-100" /> {t.allAssignments}</button>
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h1 className="text-xl font-bold text-slate-900" dir="auto">{a.title}</h1>
            <span className={`text-xs font-semibold px-2 py-1 rounded ${STATUS_TONE[detail.status] ?? ''}`}>{t.status[detail.status] ?? detail.status}</span>
          </div>
          {a.instructions && <p className="text-sm text-slate-700 whitespace-pre-wrap" dir="auto">{a.instructions}</p>}
          <p className="text-sm text-slate-600">
            {t.dueLine({ when: when(a.dueAt, a.timeZone), tz: zoneOf(a.timeZone), extended: a.originalDueAt !== a.dueAt, questions: a.questionCount, points: a.totalPoints, minutes: a.timeLimitMinutes, attempts: a.maxAttempts })}
          </p>
          {a.format === 'english_conversation' && <p className="text-sm text-teal-800 bg-teal-50 border border-teal-100 rounded-lg px-3 py-2">{t.speakingInfo}</p>}
          {a.format === 'conversation' && <p className="text-sm text-teal-800 bg-teal-50 border border-teal-100 rounded-lg px-3 py-2">{t.conversationInfo}</p>}
          {a.latePolicy === 'accept_late' && a.closesAt && <p className="text-xs text-amber-700">{t.lateUntil(when(a.closesAt, a.timeZone))}</p>}
          {detail.lockedExam?.allowed && (
            <p lang={uiLang} dir={uiLang === 'ar' ? 'rtl' : 'ltr'} className="text-sm text-teal-800 bg-teal-50 border border-teal-100 rounded-lg px-3 py-2 flex items-center gap-2" data-testid="locked-exam-ok">
              <Lock className="w-4 h-4" aria-hidden="true" /> <span>{LOCKED_TEXT[uiLang].ok}</span>
            </p>
          )}
          {detail.platformLock?.closed ? (
            <PlatformLockClosed lang={uiLang} why={detail.platformLock.closed.why} when={detail.platformLock.closed.at ? when(detail.platformLock.closed.at, a.timeZone) : null} />
          ) : lockWarning && detail.platformLock?.enabled && (detail.canStart || detail.openAttemptId) ? (
            <PlatformLockWarning lang={uiLang} resume={!!detail.openAttemptId} busy={busy} onConfirm={confirmLockAndStart} onCancel={() => setLockWarning(false)} />
          ) : (locked || (detail.lockedExam?.required && !detail.lockedExam.allowed)) && (detail.canStart || detail.openAttemptId) ? (
            // Safe Exam Browser first (it opens by itself); then the box, with "Continue with the in-platform lock".
            <LockedExamNotice info={locked ?? detail.lockedExam} assignmentId={a.id} lang={uiLang} onContinue={detail.platformLock?.enabled ? () => setLockWarning(true) : undefined} />
          ) : detail.canStart || detail.openAttemptId ? (
            <button disabled={busy} onClick={() => (detail.platformLock?.enabled ? setLockWarning(true) : void start())} className="mt-2 px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold disabled:opacity-50" data-testid="assignment-start">
              {detail.openAttemptId ? t.continue : detail.attempts.length ? t.startAnother : a.format === 'conversation' ? t.startConversation : a.format === 'english_conversation' ? t.startSpeaking : t.start}
            </button>
          ) : (
            !detail.attempts.length && <p className="text-sm text-slate-600">{detail.window?.reason === 'not_open_yet' ? t.opens(when(a.opensAt, a.timeZone)) : t.closed}</p>
          )}
        </div>
        {detail.lockedExam?.quitUrl && inSafeExamBrowser() && detail.attempts.length > 0 && !detail.openAttemptId && (
          <a href={detail.lockedExam.quitUrl} lang={uiLang} dir={uiLang === 'ar' ? 'rtl' : 'ltr'} className="inline-block px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-800" data-testid="quit-seb">
            {LOCKED_TEXT[uiLang].quit}
          </a>
        )}
        {onAskTutor && a.tutorPolicy !== 'blocked' && !detail.attempts.some((r: any) => r.released) && (
          <button onClick={() => askTutor('assignment', a.id)} className="text-sm text-teal-700 font-semibold">{t.tutorHelp(a.tutorPolicy === 'hints_only')}</button>
        )}
        {detail.attempts.map((r: any) => (
          <section key={r.attemptId} className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="text-sm font-semibold text-slate-800 mb-2">{t.yourSubmission}</h2>
            <Result r={r} assignmentId={a.id} onChanged={() => refresh(a.id)} t={t} tz={zoneOf(a.timeZone)} />
            {r.released && onAskTutor && <button onClick={() => askTutor('result', r.attemptId)} className="mt-3 text-sm text-teal-700 font-semibold">{t.tutorReview}</button>}
          </section>
        ))}
      </div>
    );
  }

  if (spark) {
    const TODO = ['not_started', 'in_progress', 'missing'];
    const todo = list.filter((a) => TODO.includes(a.status));
    const done = list.filter((a) => !TODO.includes(a.status));
    const week = todo.filter((a) => new Date(a.dueAt).getTime() - Date.now() < 7 * 86400000).length;
    const ready = list.filter((a) => a.status === 'released').length;
    const shown = filter === 'todo' ? todo : filter === 'done' ? done : list;
    const tone = (st: string) => (st === 'released' ? 'success' : st === 'missing' ? 'danger' : st === 'grading_delayed' ? 'warning' : st === 'not_started' ? 'neutral' : 'info') as 'success' | 'danger' | 'warning' | 'neutral' | 'info';
    return (
      <div className="sp-page sp-stack" data-testid="student-assignments-spark" dir={t.dir} lang={t.lang}>
        <SparkPageHeader eyebrow={t.assignments} title={t.yourAssignments} help={t.listHelp} />
        <div className="sp-grid k4">
          <KpiCard label={t.toDo} value={todo.length} icon={ListTodo} note={todo.length ? t.notHandedIn : t.allHandedIn} />
          <KpiCard label={t.dueNext7} value={week} icon={CalendarClock} tone={week ? 'warn' : 'default'} />
          <KpiCard label={t.resultsReady} value={ready} icon={CheckCircle2} note={t.releasedByTeachers} />
        </div>
        <SparkChips label={t.show} value={filter} onChange={setFilter} options={[{ id: 'todo', label: t.toDo, count: todo.length }, { id: 'done', label: t.handedIn, count: done.length }, { id: 'all', label: t.all, count: list.length }]} />
        <SparkCard>
          {!shown.length ? (
            <p className="sp-empty">{!list.length ? t.noAssignments : filter === 'todo' ? t.nothingToDo : t.nothingHere}</p>
          ) : (
            <ul className="sp-list">
              {shown.map((a) => (
                <li key={a.id}>
                  <div className="grow">
                    <div className="t" dir="auto">{a.title}</div>
                    <div className="s">{t.due(when(a.dueAt, a.timeZone))}{a.lateIfSubmittedNow ? t.nowLate : ''}{a.lockedExam ? t.lockedTag : ''}{a.platformLock ? LOCK_TEXT[uiLang].tag : ''}</div>
                  </div>
                  <SparkBadge tone={tone(a.status)}>{t.status[a.status] ?? a.status}{a.late ? t.lateTag : ''}</SparkBadge>
                  <button type="button" className={`sp-btn ${a.status === 'not_started' || a.status === 'in_progress' ? 'primary' : 'secondary'} sm`} data-open={a.id} onClick={() => open(a.id)}>
                    {a.status === 'not_started' ? t.start : a.status === 'in_progress' ? t.continue : t.open}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SparkCard>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto p-4 sm:p-8 space-y-4" dir={t.dir} lang={t.lang}>
      <h1 className="text-2xl font-bold text-slate-900">{t.assignments}</h1>
      {!list.length ? (
        <p className="text-slate-600">{t.noAssignments}</p>
      ) : (
        <ul className="space-y-3">
          {list.map((a) => (
            <li key={a.id}>
              <button onClick={() => open(a.id)} className="w-full text-start bg-white border border-slate-200 rounded-xl p-4 hover:border-teal-400 focus:outline-none focus:ring-2 focus:ring-teal-600">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <span className="font-semibold text-slate-900" dir="auto">{a.title}</span>
                  <span className={`text-xs font-semibold px-2 py-1 rounded ${STATUS_TONE[a.status] ?? ''}`}>{t.status[a.status] ?? a.status}{a.late ? t.lateTag : ''}</span>
                </div>
                <p className="text-sm text-slate-600 mt-1">{t.due(when(a.dueAt, a.timeZone))}{a.lateIfSubmittedNow ? t.nowLate : ''}{a.lockedExam ? t.lockedTag : ''}{a.platformLock ? LOCK_TEXT[uiLang].tag : ''}</p>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
