import React, { useEffect, useState } from 'react';
import { AlertTriangle, ClipboardCheck, Loader2, MessageSquareWarning, PencilLine, Sparkles } from 'lucide-react';
import { KpiCard, SparkBadge, SparkCard, SparkChips, SparkPageHeader } from '../../components/spark/Cards';
import { useUiDesign } from '../../services/useUiDesign';
import {
  correctSubmissionGrade,
  fetchReviewQueue,
  fetchSubmissionForReview,
  finalizeSubmission,
  isFeatureDisabled,
  regradeSubmission,
  releaseSubmission,
  resolveAppeal,
  scoreSubmissionAnswer,
  setSubmissionFeedback,
} from '../../services/apiService';
import { toast } from '../../services/toastService';
import { GradeHistory } from './GradeHistory';
import { fmtDateTime, formatWhen } from '../../services/uiFormat';
import { GRADING_LANG_KEY, criterionRows, gradingText, isWaitingText, initialGradingLang, type CriterionRow, type GradingLang, type GradingText } from '../../services/gradingReviewText';

// Grading oversight (autograde-v1). Enara grades, checks and releases results
// on its own; this page is where teachers look over that work: submissions
// the grader couldn't finish, students' review requests, and every released
// grade, which they can correct with a reason.

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');
const TONE: Record<string, string> = {
  grading_exception: 'bg-red-100 text-red-800',
  needs_review: 'bg-amber-100 text-amber-800',
  graded_draft: 'bg-amber-100 text-amber-800',
  released: 'bg-emerald-100 text-emerald-800',
};
// In Arabic the page uses the Arabic font the integrity, Saudi and parents' pages load (the app's own stack has none).
const ARABIC_FONT: React.CSSProperties = { fontFamily: "'IBM Plex Sans Arabic', 'Source Sans 3', system-ui, sans-serif" };
const pageFont = (t: GradingText) => (t.lang === 'ar' ? ARABIC_FONT : undefined);
// Dates in the page's language with Western digits, on the school's clock (services/uiFormat.ts, PR #385).
const whenText = (d: string | undefined, t: GradingText) => fmtDateTime(d, { lang: t.lang });

/** The page's language (teacher's screen language), with a switch; remembered on this device. */
function useGradingLang(): [GradingText, () => void] {
  const [lang, setLang] = useState<GradingLang>(initialGradingLang);
  const toggle = () => {
    const next: GradingLang = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    try { localStorage.setItem(GRADING_LANG_KEY, next); } catch { /* private window */ }
  };
  return [gradingText(lang), toggle];
}
const LangButton: React.FC<{ t: GradingText; onClick: () => void }> = ({ t, onClick }) => (
  <button type="button" onClick={onClick} data-testid="grading-lang" lang={t.lang === 'ar' ? 'en' : 'ar'}
    className="min-h-[36px] px-3 rounded-full border border-slate-300 bg-white text-sm font-semibold text-slate-700 shrink-0">{t.switchTo}</button>
);

/** "Label: content": the label in the page's language, the content isolated with its own direction (exam or learner language). */
const Labelled: React.FC<{ label: string; children: React.ReactNode; className?: string; testId?: string }> = ({ label, children, className, testId }) => (
  <p className={className} data-testid={testId}><span className="text-slate-500">{label}</span><bdi dir="auto">{children}</bdi></p>
);

/** One rubric criterion: its title, "Score: X of Y", "Reason: ..." on the next line; the other grader's score only under
 *  "Technical details" (closed) when it differs. No grader names or ids (owner, 15 Dec 2026). */
export const CriterionItem: React.FC<{ row: CriterionRow; t: GradingText }> = ({ row, t }) => (
  <li className="py-1.5" data-testid="criterion-row" data-criterion={row.id}>
    <p className="font-semibold text-slate-900"><bdi dir="auto" data-testid="criterion-title">{row.title}</bdi></p>
    <p className="text-slate-800 tabular-nums" data-testid="criterion-score">{t.score(row.points, row.max)}</p>
    {row.reason && <Labelled label={t.reason} className="text-slate-700" testId="criterion-reason">{row.reason}</Labelled>}
    {row.evidence.length > 0 && <Labelled label={t.evidence} className="text-xs text-slate-600">{row.evidence.map((e) => `“${e}”`).join(' · ')}</Labelled>}
    {row.otherPoints !== null && (
      <details className="text-xs text-slate-600 mt-0.5" data-testid="criterion-technical">
        <summary className="cursor-pointer">{t.technical}</summary>
        <p className="mt-0.5">{t.secondGrader(row.otherPoints, row.max)}</p>
      </details>
    )}
  </li>
);

/** The grader's marks restated on the school's education-system rubric (switch LMS_MISHKAT_SYSTEM_RUBRIC; backend
 *  grading-engine/systemRubric.ts): the system's criteria and converted marks, in the page's language. */
export const SystemRubricBox: React.FC<{ view: any; t: GradingText }> = ({ view, t }) => {
  const s = t.system;
  const name = s.names[view?.system];
  if (!name || !Array.isArray(view?.criteria)) return null;
  const fmt = (n: number) => String(Math.round(n * 10) / 10);
  return (
    <div className="border border-teal-200 bg-teal-50/60 rounded-lg p-3 text-sm space-y-1" data-testid="system-rubric" data-system={view.system}>
      <p className="font-semibold text-teal-900" data-testid="system-rubric-title">{s.title(name)}</p>
      {view.kind === 'short_answer' && typeof view.mark === 'number' && <p className="text-slate-800 tabular-nums" data-testid="system-rubric-mark">{s.mark(Number(fmt(view.mark)), view.markMax ?? 5)}</p>}
      <ul className="divide-y divide-teal-100">
        {view.criteria.map((c: any) => (
          <li key={c.code} className="py-1" data-testid="system-criterion" data-criterion={c.code}>
            <span className="font-semibold text-slate-900">{s.criteria[c.code] ?? c.code}</span>
            <span className="text-slate-800 tabular-nums">{' · '}{s.level(c.level, c.max)}</span>
            {Array.isArray(c.band) && c.scaleMax ? <span className="text-xs text-slate-600">{' · '}{s.castBand(c.band[0], c.band[1], c.scaleMax)}</span> : null}
          </li>
        ))}
      </ul>
      {view.kind === 'essay' && <p className="text-slate-800 tabular-nums" data-testid="system-rubric-total">{s.total(view.percent)}</p>}
      <p className="text-xs text-slate-600" data-testid="system-rubric-note">
        {view.kind === 'short_answer' ? (view.method === 'answer_key' ? s.answerKeyNote : s.pointsNote) : view.system === 'qa_cast' ? s.castNote : s.equalWeights}
      </p>
    </div>
  );
};

export function AnswerReview({ item, attemptId, mode, onChanged, conversation, t }: { item: any; attemptId: string; mode: 'score' | 'correct' | 'view'; onChanged: () => void; conversation?: any[] | null; t: GradingText }) {
  const q = item.question;
  const a = item.answer || {};
  const ev = item.aiProposal;
  const [editing, setEditing] = useState(mode === 'score');
  const [levels, setLevels] = useState<Record<string, string>>(Object.fromEntries((a.criterionScores || []).map((c: any) => [c.criterionId, c.levelId])));
  const [points, setPoints] = useState<string>(a.points ?? '');
  // The "waiting for your teacher" placeholder is not the teacher's feedback: the box starts empty (backend/src/services/waitingText.ts).
  const [feedback, setFeedback] = useState<string>(isWaitingText(a.feedback) ? '' : a.feedback ?? '');
  const [reason, setReason] = useState('');
  // Assessment engine: why a model score was changed (fixed codes, fed to the benchmark).
  const [reasonCode, setReasonCode] = useState('');
  const rubricLevels = q.type === 'open-response' || (q.type === 'engine' && (q.rubric?.criteria || []).length > 0);
  const modelScored = q.type === 'engine' && typeof a.grader === 'string' && a.grader.startsWith('model:');
  const [busy, setBusy] = useState(false);
  const proposal = a.method === 'ai' && ev?.status === 'proposed' ? ev : null;
  const engineCriteria = q.type === 'engine' && Array.isArray(a.criteria) && a.criteria.length > 0 ? a.criteria : undefined;
  const rows = engineCriteria || proposal?.criteria?.length ? criterionRows(q.rubric?.criteria, engineCriteria, proposal?.criteria, t) : [];
  const gradedBy = a.engine ? t.gradedByMishkat : a.method ? (a.grader === 'code' && (a.criteria || []).some((c: any) => c.scoredBy === 'code') ? t.method.code : t.method[a.method] ?? null) : null;

  const save = async () => {
    setBusy(true);
    const body = {
      ...(rubricLevels ? { criterionScores: Object.entries(levels).map(([criterionId, levelId]) => ({ criterionId, levelId })) } : { points: Number(points) }),
      feedback: feedback || undefined,
      reason: reason || undefined,
      ...(reasonCode ? { reasonCode } : {}),
    };
    try {
      if (mode === 'correct') await correctSubmissionGrade(attemptId, { questionId: q.id, ...body });
      else await scoreSubmissionAnswer(attemptId, q.id, body);
      toast.success(mode === 'correct' ? t.corrected : t.saved, mode === 'correct' ? t.correctedNote : '');
      setReason('');
      setReasonCode('');
      onChanged();
    } catch (err) {
      toast.error(t.notSaved, errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-slate-200 rounded-lg p-4 space-y-3 bg-white" data-testid="answer-review">
      <div className="flex justify-between gap-3">
        <p className="font-semibold text-slate-900 text-sm min-w-0 break-words" dir="auto">{q.text}</p>
        <span className="text-sm tabular-nums shrink-0" dir="ltr">
          {a.points ?? '–'} / {a.maxPoints}
          {typeof a.originalPoints === 'number' && <span className="block text-xs text-slate-500" dir={t.dir}>{t.was(a.originalPoints)}</span>}
        </span>
      </div>
      <div>
        <p className="text-xs font-semibold text-slate-500">{conversation ? t.studentAnswerSpoken : t.studentAnswer}</p>
        <p className="text-sm text-slate-900 whitespace-pre-wrap break-words bg-slate-50 rounded p-2 mt-1" dir="auto">{String(item.answerText || a.answerText || a.studentAnswer || '—')}</p>
        {conversation && (
          <details className="mt-2 text-sm" open>
            <summary className="cursor-pointer text-xs font-semibold text-teal-800">{t.conversation}</summary>
            <div className="mt-2 space-y-1.5">
              {conversation.filter((c: any) => c.questionId === item.question.id).map((c: any, i: number) => (
                <p key={i} dir="auto" className={`rounded-lg px-3 py-1.5 ${c.role === 'student' ? 'bg-teal-50 text-slate-900 ms-8' : 'bg-white border border-slate-200 text-slate-700 me-8'}`}>
                  <span className="text-[11px] font-semibold text-slate-500 block" dir={t.dir}>{c.role === 'student' ? t.student : c.kind === 'follow_up' ? t.examinerFollowUp : t.examiner}</span>{c.text}
                </p>
              ))}
            </div>
          </details>
        )}
        {q.type === 'engine' ? (item.keyText ? <Labelled label={t.answerKey} className="text-xs text-slate-600 mt-1"><b>{String(item.keyText)}</b></Labelled> : null) : q.type !== 'open-response' && <Labelled label={t.answerKey} className="text-xs text-slate-600 mt-1"><b>{String(q.correctAnswer)}</b></Labelled>}
        {q.modelAnswer && <Labelled label={t.modelAnswer} className="text-xs text-slate-600 mt-1">{q.modelAnswer}</Labelled>}
        {gradedBy && <p className="text-xs text-slate-600 mt-1" data-testid="graded-by">{gradedBy}</p>}
      </div>

      {rows.length > 0 && (
        <div className="border border-violet-200 bg-violet-50/60 rounded-lg p-3 text-sm space-y-1" data-testid="how-graded">
          <p className="font-semibold text-violet-900 inline-flex items-center gap-1"><Sparkles className="w-4 h-4" /> {t.howGraded}</p>
          <ul className="divide-y divide-violet-100">{rows.map((r) => <CriterionItem key={r.id} row={r} t={t} />)}</ul>
          {proposal && a.scoreExplanation && <Labelled label={t.why} className="text-slate-700">{a.scoreExplanation}</Labelled>}
          {proposal && a.strengths?.length > 0 && <Labelled label={t.strengths} className="text-slate-700">{a.strengths.join(' · ')}</Labelled>}
          {proposal && a.improvements?.length > 0 && <Labelled label={t.improve} className="text-slate-700">{a.improvements.join(' · ')}</Labelled>}
          {proposal?.flags?.length > 0 && <p className="text-xs text-slate-500">{t.flagsLine}{proposal.flags.map((f: string) => t.proposalFlags[f] ?? f.replace(/_/g, ' ')).join(' · ')}</p>}
        </div>
      )}
      {a.systemRubric && <SystemRubricBox view={a.systemRubric} t={t} />}
      {a.flagged && (
        <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1" data-testid="engine-flag">
          {/* With Mishkat's scores in place, "not available" means the second grader; a 0% confidence then says nothing useful. */}
          {t.needsCheck}{(a.flagReasons || []).map((r: string) => (r === 'model_unavailable' && a.engine ? t.flags.second_unavailable : t.flags[r]) ?? r.replace(/_/g, ' ')).join(' · ')}
          {typeof a.confidence === 'number' && a.confidence > 0 && a.grader !== 'none' ? ` · ${t.confidence(Math.round(a.confidence * 100))}` : ''}
        </p>
      )}
      {a.feedback && !editing && <Labelled label={t.feedbackSeen} className="text-sm text-slate-700">{a.feedback}</Labelled>}

      {mode === 'correct' && !editing && <button onClick={() => setEditing(true)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold">{t.correctThis}</button>}
      {editing && mode !== 'view' && (
        <div className="space-y-2 border-t border-slate-100 pt-3">
          {rubricLevels ? (
            (q.rubric?.criteria || []).map((c: any) => (
              <fieldset key={c.id}>
                <legend className="text-xs font-semibold text-slate-700"><bdi dir="auto">{c.title}</bdi></legend>
                <div className="flex flex-wrap gap-2 mt-1">
                  {c.levels.map((l: any) => (
                    <label key={l.id} className="text-xs border border-slate-300 rounded-lg px-2 py-1 cursor-pointer has-[:checked]:bg-indigo-50 has-[:checked]:border-indigo-500">
                      <input type="radio" className="me-1" name={`${q.id}-${c.id}`} checked={levels[c.id] === l.id} onChange={() => setLevels({ ...levels, [c.id]: l.id })} />
                      <bdi dir="auto">{l.label}</bdi>{String(l.label).trim() !== String(l.points) && <> <bdi dir="ltr">({l.points})</bdi></>}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))
          ) : (
            <label className="text-sm text-slate-700 inline-flex items-center gap-2">{t.points}<input type="number" min={0} max={a.maxPoints} className="w-20 border border-slate-300 rounded px-2 py-1" value={points} onChange={(e) => setPoints(e.target.value)} /></label>
          )}
          <textarea aria-label={t.feedbackSeen.replace(/:\s*$/, '')} dir="auto" className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm" placeholder={t.feedbackPlaceholder} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          {modelScored && (
            <select aria-label={t.whyChanged} data-testid="override-reason" className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm bg-white" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
              <option value="">{t.whyChangedNeeded}</option>
              {Object.entries(t.reasonCodeOptions).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          )}
          <input aria-label={t.reasonLabel} dir="auto" className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm" placeholder={mode === 'correct' ? t.reasonCorrect : t.reasonScore} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button disabled={busy} onClick={save} className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold">{mode === 'correct' ? t.saveCorrection : t.saveScore}</button>
        </div>
      )}
    </div>
  );
}

function Appeals({ attemptId, appeals, questions, onChanged, t }: { attemptId: string; appeals: any[]; questions: any[]; onChanged: () => void; t: GradingText }) {
  const [responses, setResponses] = useState<Record<string, string>>({});
  if (!appeals.length) return null;
  const answer = async (id: string, decision: 'upheld' | 'rejected') => {
    try {
      await resolveAppeal(attemptId, id, decision, responses[id] || '');
      toast.success(t.replySent, '');
      onChanged();
    } catch (err) {
      toast.error(t.notSent, errorText(err));
    }
  };
  return (
    <div className="bg-white border border-amber-200 rounded-lg p-4 space-y-3">
      <h3 className="font-semibold text-slate-900">{t.appealsTitle}</h3>
      {appeals.map((p) => (
        <div key={p.id} className="text-sm space-y-1 border-t border-slate-100 pt-2 first:border-0 first:pt-0">
          <p className="text-slate-800">
            <b>{p.questionId ? t.appealAbout('⁨' + (questions.find((q) => q.question.id === p.questionId)?.question.text ?? p.questionId) + '⁩') : t.appealAboutAll}: </b><bdi dir="auto">{p.message}</bdi>
          </p>
          {p.status === 'open' ? (
            <>
              <textarea aria-label={t.replyLabel} dir="auto" className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm" placeholder={t.replyPlaceholder} value={responses[p.id] ?? ''} onChange={(e) => setResponses({ ...responses, [p.id]: e.target.value })} />
              <div className="flex gap-2">
                <button onClick={() => answer(p.id, 'upheld')} className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold">{t.agree}</button>
                <button onClick={() => answer(p.id, 'rejected')} className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold">{t.keep}</button>
              </div>
            </>
          ) : (
            <Labelled label={`${p.status === 'upheld' ? t.agreed : t.kept}: `} className="text-slate-600">{p.response}</Labelled>
          )}
        </div>
      ))}
    </div>
  );
}

export const SubmissionReview: React.FC<{ attemptId: string; onClose: () => void; lang?: [GradingText, () => void] }> = ({ attemptId, onClose, lang }) => {
  const own = useGradingLang();
  const [t, toggleLang] = lang ?? own;
  const [data, setData] = useState<any>(null);
  const [overall, setOverall] = useState('');
  const [confirmFinal, setConfirmFinal] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const load = () =>
    fetchSubmissionForReview(attemptId)
      .then((d) => { setData(d); setOverall(d.attempt.overallFeedback ?? ''); })
      .catch((err) => toast.error(t.couldNotOpen, errorText(err)));
  useEffect(() => { load(); }, [attemptId]);
  const run = async (fn: () => Promise<any>, ok: string) => {
    try {
      await fn();
      toast.success(ok, '');
      load();
    } catch (err) {
      toast.error(t.notDone, errorText(err));
    }
  };
  if (!data) return <div className="p-6 flex items-center gap-2 text-slate-500" dir={t.dir}><Loader2 className="w-4 h-4 animate-spin" /> {t.loading}</div>;
  const st = data.attempt.gradingStatus;
  const final = st === 'finalized' || st === 'released';
  const byHand = st === 'grading_exception' || st === 'needs_review' || st === 'graded_draft';
  const mode = final ? 'correct' : byHand ? 'score' : 'view';
  return (
    <div className="space-y-4 min-w-0" dir={t.dir} lang={t.lang} style={pageFont(t)} data-testid="submission-review">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <button onClick={onClose} className="text-sm text-indigo-700 font-semibold">{t.back}</button>
            <LangButton t={t} onClick={toggleLang} />
          </div>
          <h2 className="text-lg font-bold text-slate-900 mt-1 break-words"><bdi dir="auto">{data.student?.name}</bdi> · <bdi dir="auto">{data.assignment.title}</bdi></h2>
          <p className="text-sm text-slate-600">
            {t.summary(t.status[st] ?? st, data.attempt.totalPoints ?? 0, data.attempt.maxPoints, whenText(data.attempt.submittedAt, t))}
            {data.attempt.late ? ` · ${t.late}` : ''} · {t.version(data.version.version)}{data.format === 'conversation' ? ` · ${t.conversationExam}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.gradeLedger && data.student?.id && <button onClick={() => setShowHistory(true)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">{t.gradeHistory}</button>}
          {(st === 'grading_exception' || st === 'grading_failed') && <button onClick={() => run(() => regradeSubmission(attemptId), t.sentBack)} className="px-3 py-1.5 rounded-lg border border-violet-300 text-violet-800 text-sm">{t.tryAgain}</button>}
          {byHand && !confirmFinal && <button onClick={() => setConfirmFinal(true)} className="px-3 py-1.5 rounded-lg bg-indigo-700 text-white text-sm font-semibold">{t.finalizeRelease}</button>}
          {byHand && confirmFinal && (
            <span className="inline-flex flex-wrap items-center gap-2 text-sm">
              {t.releaseNow}
              <button onClick={() => { setConfirmFinal(false); run(() => finalizeSubmission(attemptId), t.released); }} className="px-3 py-1.5 rounded-lg bg-indigo-700 text-white font-semibold">{t.release}</button>
              <button onClick={() => setConfirmFinal(false)} className="px-3 py-1.5 rounded-lg border border-slate-300">{t.cancel}</button>
            </span>
          )}
          {st === 'finalized' && <button onClick={() => run(() => releaseSubmission(attemptId), t.released)} className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-sm font-semibold">{t.release}</button>}
        </div>
      </div>
      {showHistory && <GradeHistory assignmentId={data.assignment.id} studentId={data.student.id} onClose={() => setShowHistory(false)} />}
      {st === 'grading_exception' && (
        <div className="flex gap-2 items-start bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-900">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <p>
            {t.stopped(t.reasons[data.attempt.exceptionReason] ?? data.attempt.exceptionReason, data.attempt.gradingRuns)}
            {data.attempt.gradingError ? <span className="block text-xs mt-1 text-red-800" dir="auto">{data.attempt.gradingError}</span> : null}
          </p>
        </div>
      )}
      {(st === 'grading_queued' || st === 'grading_in_progress' || st === 'grading_failed') && <p className="text-sm text-slate-600">{t.grading}</p>}
      <Appeals attemptId={attemptId} appeals={data.attempt.appeals || []} questions={data.items} onChanged={load} t={t} />
      {data.items.map((item: any) => <AnswerReview key={item.question.id + (item.answer?.points ?? '') + st} item={item} attemptId={attemptId} mode={mode} onChanged={load} conversation={data.format === 'conversation' ? data.attempt.conversation : null} t={t} />)}
      {byHand && (
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
          <label className="text-sm font-semibold text-slate-800" htmlFor="overall">{t.overall}</label>
          <textarea id="overall" dir="auto" className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm" value={overall} onChange={(e) => setOverall(e.target.value)} />
          <button onClick={() => run(() => setSubmissionFeedback(attemptId, overall), t.feedbackSaved)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">{t.saveFeedback}</button>
        </div>
      )}
      <details className="text-sm text-slate-600">
        <summary className="cursor-pointer">{t.history}</summary>
        <ul className="mt-2 space-y-1" dir="ltr">{data.attempt.history.map((h: any, i: number) => <li key={i} className="break-words">{fmtDateTime(h.at)} · {h.action.replace(/_/g, ' ')}{h.by?.startsWith('system:') ? ` (${h.by.slice(7)})` : ''}{h.questionId ? ` · ${h.questionId}` : ''}{h.from !== undefined && h.to !== undefined && typeof h.to !== 'object' ? ` · ${h.from} → ${h.to}` : ''}{h.reason ? `: ${h.reason}` : ''}</li>)}</ul>
      </details>
    </div>
  );
};

const FILTER_IDS = ['', 'grading_exception', 'appeals', 'released', 'grading_failed', 'needs_review'];

export const GradingReview: React.FC = () => {
  const lang = useGradingLang();
  const [t, toggleLang] = lang;
  const [filter, setFilter] = useState('');
  const [queue, setQueue] = useState<any>(null);
  const [disabled, setDisabled] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const load = () => {
    setQueue(null);
    const params: Record<string, string> = filter === 'appeals' ? { appeals: 'open' } : filter ? { status: filter } : {};
    fetchReviewQueue(params).then(setQueue).catch((err) => {
      if (isFeatureDisabled(err)) setDisabled(true);
      else toast.error(t.couldNotLoad, errorText(err));
      setQueue({ items: [] });
    });
  };
  useEffect(() => { if (!openId) load(); }, [filter, openId]);
  const spark = useUiDesign() === 'spark';
  if (disabled) return <p className={spark ? 'sp-page p-4 sm:p-8 sp-muted' : 'max-w-4xl mx-auto p-8 text-slate-700'} dir={t.dir}>{t.notEnabled}</p>;
  if (openId) return <div className={spark ? 'p-4 sm:p-8 max-w-4xl' : 'max-w-4xl mx-auto p-4 sm:p-6'}><SubmissionReview attemptId={openId} onClose={() => setOpenId(null)} lang={lang} /></div>;
  const c = queue?.counts || {};
  if (spark) return <GradingSpark queue={queue} filter={filter} onFilter={setFilter} onOpen={setOpenId} t={t} onLang={toggleLang} />;
  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-4" dir={t.dir} lang={t.lang} style={pageFont(t)}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{t.title}</h1>
          <p className="text-sm text-slate-600 max-w-2xl">{t.intro}</p>
        </div>
        <div className="flex items-center gap-2">
          <LangButton t={t} onClick={toggleLang} />
          <select aria-label={t.show} value={filter} onChange={(e) => setFilter(e.target.value)} className="border border-slate-300 rounded-lg px-2 py-1.5 text-sm">
            {FILTER_IDS.map((v) => <option key={v} value={v}>{t.filters[v]}</option>)}
          </select>
        </div>
      </div>
      {queue && !filter && (c.grading_exception > 0 || queue.openAppeals > 0) && (
        <p className="text-sm bg-amber-50 border border-amber-200 rounded-lg p-3 text-amber-900">
          {c.grading_exception > 0 && <>{t.stoppedCount(c.grading_exception)}</>}
          {queue.openAppeals > 0 && <>{t.requestsCount(queue.openAppeals)}</>}
        </p>
      )}
      {!queue ? <div className="flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> {t.loading}</div> : !queue.items.length ? (
        <p className="text-slate-600">{t.nothing}</p>
      ) : (
        <div className="overflow-x-auto bg-white border border-slate-200 rounded-xl">
          <table className="w-full text-sm">
            <thead><tr className="text-start text-slate-500"><th className="p-3 text-start">{t.cols.student}</th><th className="p-3 text-start">{t.cols.assignment}</th><th className="p-3 text-start">{t.cols.submitted}</th><th className="p-3 text-start">{t.cols.status}</th><th className="p-3 text-start">{t.cols.score}</th><th className="p-3"></th></tr></thead>
            <tbody>
              {queue.items.map((i: any) => (
                <tr key={i.attemptId} className="border-t border-slate-100">
                  <td className="p-3 font-medium text-slate-900"><bdi dir="auto">{i.studentName}</bdi></td>
                  <td className="p-3"><bdi dir="auto">{i.assignmentTitle}</bdi></td>
                  <td className="p-3">{whenText(i.submittedAt, t)}{i.late ? ` · ${t.late}` : ''}</td>
                  <td className="p-3">
                    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${TONE[i.gradingStatus] ?? 'bg-slate-100 text-slate-700'}`}>{t.status[i.gradingStatus] ?? i.gradingStatus}</span>
                    {i.openAppeals > 0 && <span className="ms-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">{t.requests(i.openAppeals)}</span>}
                    {i.exceptionReason && <span className="block text-xs text-slate-500 mt-0.5">{t.reasons[i.exceptionReason] ?? i.exceptionReason}</span>}
                  </td>
                  <td className="p-3 tabular-nums">{i.score !== null && i.score !== undefined ? `${i.score}%` : '–'}</td>
                  <td className="p-3"><button onClick={() => setOpenId(i.attemptId)} data-open={i.attemptId} className="text-indigo-700 font-semibold">{t.open}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

// The Enara Spark version of the grading list (docs/ux/UX_REDESIGN_PLAN.md, phase 2). Same queue, same filters,
// same submission view; laid out as counts first, quick filters, then one row per submission.
const SPARK_TONE: Record<string, 'danger' | 'warning' | 'success' | 'info' | 'neutral'> = {
  grading_exception: 'danger', needs_review: 'warning', graded_draft: 'warning', finalized: 'info', released: 'success',
};
const when = (d: string | undefined, t: GradingText) => (d ? formatWhen(d, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }, { lang: t.lang }) : '');

function GradingSpark({ queue, filter, onFilter, onOpen, t, onLang }: { queue: any; filter: string; onFilter: (f: string) => void; onOpen: (id: string) => void; t: GradingText; onLang: () => void }) {
  const c = queue?.counts || {};
  const n = (k: string) => Number(c[k] ?? 0);
  const stopped = n('grading_exception');
  const requests = Number(queue?.openAppeals ?? 0);
  const byHand = n('needs_review') + n('graded_draft');
  const counts: Record<string, number> = { grading_exception: stopped, appeals: requests, needs_review: byHand, grading_failed: n('grading_failed') };
  return (
    <div className="sp-page p-4 sm:p-8 sp-stack" data-testid="grading-spark" dir={t.dir} lang={t.lang} style={pageFont(t)}>
      <div className="flex justify-end"><LangButton t={t} onClick={onLang} /></div>
      <SparkPageHeader eyebrow={t.title} title={t.title} help={t.sparkHelp} />
      <div className="sp-grid k4">
        <KpiCard label={t.kpi.stopped} value={stopped} icon={AlertTriangle} tone={stopped ? 'warn' : 'default'} note={t.kpi.stoppedNote} />
        <KpiCard label={t.kpi.requests} value={requests} icon={MessageSquareWarning} tone={requests ? 'warn' : 'default'} note={t.kpi.requestsNote} />
        <KpiCard label={t.kpi.byHand} value={byHand} icon={PencilLine} note={t.kpi.byHandNote} />
        <KpiCard label={t.kpi.released} value={n('released')} icon={ClipboardCheck} note={t.kpi.releasedNote} />
      </div>
      <SparkChips label={t.show} value={filter} onChange={onFilter}
        options={FILTER_IDS.map((id) => ({ id, label: t.filters[id], count: counts[id] }))} />
      <SparkCard title={t.filters[filter] ?? t.filters['']} aside={queue?.items?.length ? <SparkBadge>{queue.items.length}</SparkBadge> : undefined}>
        {!queue ? <p className="sp-empty"><Loader2 className="w-4 h-4 animate-spin inline" /> {t.loading}</p> : !queue.items.length ? (
          <p className="sp-empty">{filter ? t.nothing : t.noneYet}</p>
        ) : (
          <div className="sp-scroll">
            <table className="sp-table stack">
              <thead><tr><th>{t.cols.student}</th><th>{t.cols.status}</th><th className="sp-hide-sm">{t.cols.submitted}</th><th>{t.cols.score}</th><th aria-label={t.open} /></tr></thead>
              <tbody>
                {queue.items.map((i: any) => (
                  <tr key={i.attemptId}>
                    <td><div className="t"><bdi dir="auto">{i.studentName}</bdi></div><div className="s" dir="auto">{i.assignmentTitle}</div></td>
                    <td>
                      <SparkBadge tone={SPARK_TONE[i.gradingStatus] ?? 'neutral'}>{t.status[i.gradingStatus] ?? i.gradingStatus}</SparkBadge>{' '}
                      {i.openAppeals > 0 && <SparkBadge tone="warning">{t.requests(i.openAppeals)}</SparkBadge>}
                      {i.exceptionReason && <div className="s">{t.reasons[i.exceptionReason] ?? i.exceptionReason}</div>}
                    </td>
                    <td className="sp-hide-sm"><span className="tabular-nums">{when(i.submittedAt, t)}</span>{i.late ? <div className="s">{t.late}</div> : null}</td>
                    <td className="tabular-nums">{i.score !== null && i.score !== undefined ? `${i.score}%` : '–'}</td>
                    <td className="end" style={{ textAlign: 'end' }}><button type="button" className="sp-btn secondary sm" data-open={i.attemptId} onClick={() => onOpen(i.attemptId)}>{t.open}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SparkCard>
    </div>
  );
}
