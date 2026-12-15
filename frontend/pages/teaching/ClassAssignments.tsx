import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Plus, X } from 'lucide-react';
import {
  assignmentAction,
  createClassAssignment,
  fetchAuthoringAssessments,
  fetchClassAssignment,
  fetchClassAssignments,
  fetchTeachingClasses,
  grantAssignmentExtension,
  isFeatureDisabled,
  releaseAllResults,
  type LinkedLmsActivity,
} from '../../services/apiService';
import { toast } from '../../services/toastService';
import { SubmissionReview } from './GradingReview';
import { GradeHistory } from './GradeHistory';
import { KpiCard, SparkBadge, SparkCard, SparkPageHeader } from '../../components/spark/Cards';
import { useUiDesign } from '../../services/useUiDesign';
import { CheckCircle2, ClipboardList, Clock, UserX } from 'lucide-react';
import { DEFAULT_SPEAKING, SpeakingAttemptsPanel, SpeakingPreview, SpeakingSettingsFields, speakingPayload } from './SpeakingExamSettings';
import { LockedExamPanel } from './LockedExamSettings';
import { ExamModeField, PlatformLockPanel, RosterLockLine, RosterModeLine, SchoolExamDefault, useExamSettings } from './PlatformLockSettings';
import type { ExamMode } from '../../services/apiService';
import { ShuffleOrderField, ShuffleOrderPanel } from './ShuffleOrderSettings';
import { hasWrittenAnswers, SimilarityAlertsField, SimilarityAlertsPanel } from './SimilarityAlertsSettings';
import { displayZone, fmtDate, fmtDateTime, formatWhen, zoneLabel } from '../../services/uiFormat';

// Class assignments (Phase 3): give a published assessment version to a
// class, follow real submission statuses, extend, close and release.

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');
const STATUS: Record<string, string> = {
  not_started: 'Not started', in_progress: 'In progress', submitted: 'Submitted', grading: 'Grading', grading_delayed: 'Grader stopped', awaiting_review: 'Awaiting review',
  graded: 'Final, not released', released: 'Released', missing: 'Missing',
};
const A_STATUS: Record<string, string> = { draft: 'Draft', scheduled: 'Scheduled', active: 'Open', closed: 'Closed', archived: 'Archived' };
const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
// This page is English, so its dates are too (services/uiFormat.ts): English month names and AM/PM with Western digits, whatever the
// browser's language, on the school's clock (e.g. Riyadh); where the school has none, the zone the assignment was saved with.
const dueText = (d: string, tz?: string) => fmtDateTime(d, { timeZone: tz });
const zoneNote = (tz?: string) => zoneLabel(displayZone(tz));

// LMS Phase 3 follow-up: which LMS activity an assignment belongs to, and a
// warning when that activity may have been deleted in the LMS.
const MAY_BE_DELETED: Record<string, string> = {
  lineitem_gone: 'The LMS no longer accepts grades for this activity.',
  stale: 'Not opened from the LMS and no results for 30 days.',
};
function LmsActivityLine({ activities, archived, compact }: { activities?: LinkedLmsActivity[]; archived?: boolean; compact?: boolean }) {
  if (!activities?.length) return null;
  return (
    <>
      {activities.map((l) => (
        <span key={l.resourceLinkId} className="block text-xs text-slate-600" data-testid="lms-activity">
          LMS activity: <span className="font-medium text-slate-800">{l.activityTitle || 'Untitled activity'}</span> · {l.platformName}
          {!compact && l.courseTitle && <> · course {l.courseUrl ? <a href={l.courseUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">{l.courseTitle}</a> : l.courseTitle}</>}
          {!compact && !l.courseTitle && l.courseUrl && <> · <a href={l.courseUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">open the LMS course</a></>}
          {l.mayBeDeleted && !archived && (
            <span className="block text-amber-800 font-semibold">
              LMS activity may have been deleted{!compact && l.reason ? `: ${MAY_BE_DELETED[l.reason]} If it was, archive this assignment.` : ''}
            </span>
          )}
        </span>
      ))}
      {archived && !compact && <span className="block text-xs text-slate-600">Archived: hidden from students; grades are no longer sent to the LMS.</span>}
    </>
  );
}
const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return createPortal(
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-[1000]" role="dialog" aria-modal="true" aria-label={title}>
      <div className="bg-white rounded-xl p-5 max-w-lg w-full max-h-[90vh] overflow-y-auto space-y-3">
        <div className="flex justify-between items-center"><h2 className="font-bold text-slate-900">{title}</h2><button aria-label="Close" onClick={onClose}><X className="w-5 h-5" /></button></div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function CreateAssignment({ classes, lockedAvailable, shuffleAvailable, platformLockAvailable, similarityAvailable, onDone, onClose }: { classes: any[]; lockedAvailable?: boolean; shuffleAvailable?: boolean; platformLockAvailable?: boolean; similarityAvailable?: boolean; onDone: () => void; onClose: () => void }) {
  const [assessments, setAssessments] = useState<any[]>([]);
  const now = new Date();
  const [f, setF] = useState<any>({
    classId: classes[0]?.id ?? '', assessmentId: '', title: '', instructions: '',
    opensAt: toLocalInput(now), dueAt: toLocalInput(new Date(now.getTime() + 7 * 86400000)), closesAt: '',
    latePolicy: 'not_accepted', maxAttempts: 1, timeLimitMinutes: '', answerReveal: 'after-close', tutorPolicy: 'hints_only', format: 'written', draft: false, assessmentKind: '', releasePolicy: 'auto', mode: 'normal' as ExamMode,
    // On by default where the site offers it (written answers only).
    shuffle: shuffleAvailable === true,
    // "Alert me when two written answers are nearly identical": on by default (owner decision).
    similarity: true,
  });
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(DEFAULT_SPEAKING);
  useEffect(() => { fetchAuthoringAssessments('published').then(setAssessments).catch(() => setAssessments([])); }, []);
  // Exam mode: starts with the school's default (the director's choice; Normal until changed), until the teacher picks one.
  const [examSettings] = useExamSettings();
  const [modeTouched, setModeTouched] = useState(false);
  // "Locked exam" only when the director says Safe Exam Browser is installed on the school's devices (the server's list of modes).
  const offered = examSettings?.modes;
  const modes: ExamMode[] = (['normal', 'platform_lock', 'locked_exam'] as ExamMode[]).filter((m) =>
    m === 'normal' || (m === 'platform_lock' ? platformLockAvailable && f.format === 'written' : lockedAvailable && (!offered || offered.includes('locked_exam'))));
  // A mode the school no longer offers goes back to Normal.
  useEffect(() => { if (!modes.includes(f.mode)) setF((x: any) => ({ ...x, mode: 'normal' })); }, [modes.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!modeTouched && examSettings && modes.includes(examSettings.defaultMode) && f.mode !== examSettings.defaultMode) setF((x: any) => ({ ...x, mode: examSettings.defaultMode }));
  }, [examSettings, modeTouched]);
  // The in-platform lock is for written answers only: another format goes back to Normal.
  useEffect(() => { if (f.mode === 'platform_lock' && f.format !== 'written') setF((x: any) => ({ ...x, mode: 'normal' })); }, [f.format]);
  const locked = f.mode !== 'normal';
  const cls = classes.find((c) => c.id === f.classId);
  // Only assessments with a published version can be assigned.
  const usable = assessments.filter((a) => a.publishedVersion > 0 && (!cls?.curriculumId || !a.curriculumId || a.curriculumId === cls.curriculumId));
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const showSimilarity = similarityAvailable === true && f.format === 'written' && hasWrittenAnswers(assessments.find((a) => a.id === f.assessmentId));
  const save = async () => {
    setBusy(true);
    try {
      await createClassAssignment({
        classId: f.classId, assessmentId: f.assessmentId, title: f.title || undefined, instructions: f.instructions || undefined,
        opensAt: new Date(f.opensAt).toISOString(), dueAt: new Date(f.dueAt).toISOString(),
        closesAt: f.latePolicy === 'accept_late' && f.closesAt ? new Date(f.closesAt).toISOString() : undefined,
        timeZone: localTz, latePolicy: f.latePolicy, maxAttempts: Number(f.maxAttempts),
        timeLimitMinutes: f.timeLimitMinutes ? Number(f.timeLimitMinutes) : undefined,
        answerReveal: f.answerReveal, tutorPolicy: f.tutorPolicy, format: f.format, draft: f.draft, releasePolicy: f.releasePolicy,
        ...(f.assessmentKind ? { assessmentKind: f.assessmentKind } : {}),
        ...(f.format === 'english_conversation' ? { speaking: speakingPayload(speaking) } : {}),
        ...(f.mode === 'locked_exam' ? { lockedExam: { enabled: true } } : {}),
        ...(f.mode === 'platform_lock' ? { platformLock: { enabled: true } } : {}),
        ...(shuffleAvailable && f.format === 'written' ? { shuffleOrder: f.shuffle === true } : {}),
        ...(showSimilarity ? { similarityAlerts: f.similarity === true } : {}),
      });
      toast.success(f.draft ? 'Saved as draft' : 'Assigned', f.draft ? 'Publish it when ready.' : 'Students will see it from the opening time.');
      onDone();
    } catch (err) {
      toast.error('Not assigned', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const field = 'mt-1 w-full border border-slate-300 rounded px-2 py-1.5 text-sm';
  return (
    <Modal title="New assignment" onClose={onClose}>
      <label className="block text-sm">Class<select className={field} value={f.classId} onChange={(e) => set('classId', e.target.value)}>{classes.map((c) => <option key={c.id} value={c.id}>{c.courseName}</option>)}</select></label>
      <label className="block text-sm">Assessment (published)<select className={field} value={f.assessmentId} onChange={(e) => set('assessmentId', e.target.value)}><option value="">Choose…</option>{usable.map((a) => <option key={a.id} value={a.id}>{a.title} (v{a.publishedVersion})</option>)}</select></label>
      {!usable.length && <p className="text-xs text-amber-700">No published assessments for this class's curriculum yet. Publish one in the Assessment Builder.</p>}
      <label className="block text-sm">Title (optional)<input className={field} value={f.title} onChange={(e) => set('title', e.target.value)} /></label>
      <label className="block text-sm">Instructions<textarea dir="auto" className={field} value={f.instructions} onChange={(e) => set('instructions', e.target.value)} /></label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-sm">Opens<input type="datetime-local" className={field} value={f.opensAt} onChange={(e) => set('opensAt', e.target.value)} /></label>
        <label className="block text-sm">Due<input type="datetime-local" className={field} value={f.dueAt} onChange={(e) => set('dueAt', e.target.value)} /></label>
      </div>
      <p className="text-xs text-slate-500">Times are in {localTz}.</p>
      <label className="block text-sm">Late work<select className={field} value={f.latePolicy} onChange={(e) => set('latePolicy', e.target.value)}><option value="not_accepted">Not accepted after the due date</option><option value="accept_late">Accepted and marked late</option></select></label>
      {f.latePolicy === 'accept_late' && <label className="block text-sm">Accept late work until<input type="datetime-local" className={field} value={f.closesAt} onChange={(e) => set('closesAt', e.target.value)} /></label>}
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-sm">Attempts<input type="number" min={1} max={10} className={field} value={f.maxAttempts} onChange={(e) => set('maxAttempts', e.target.value)} /></label>
        <label className="block text-sm">Time limit (minutes)<input type="number" min={1} max={600} className={field} value={f.timeLimitMinutes} placeholder="None" onChange={(e) => set('timeLimitMinutes', e.target.value)} /></label>
      </div>
      <label className="block text-sm">Results<select className={field} value={f.releasePolicy} onChange={(e) => set('releasePolicy', e.target.value)}><option value="auto">Released to each student once Enara has graded and checked it</option><option value="manual">Held until I release them</option></select></label>
      <p className="text-sm text-slate-600">{f.releasePolicy === 'manual' ? 'Enara grades and checks each submission; students see their result only after you release it. You can correct any grade first.' : 'Enara grades each submission and releases it to the student once it passes its checks. You can correct any grade afterwards.'}</p>
      <label className="block text-sm">Correct answers shown<select className={field} value={f.answerReveal} onChange={(e) => set('answerReveal', e.target.value)}><option value="after-close">After the assignment closes</option><option value="after-submit">After the last attempt</option><option value="never">Never</option></select></label>
      <label className="block text-sm">How students answer<select className={field} value={f.format} onChange={(e) => set('format', e.target.value)}><option value="written">Written answers</option><option value="conversation">Conversation with an AI examiner (open and short answers only)</option><option value="english_conversation">English speaking exam (voice)</option></select></label>
      {f.format === 'english_conversation' && <SpeakingSettingsFields value={speaking} onChange={setSpeaking} classId={f.classId} />}
      {f.format === 'english_conversation' && <SpeakingPreview assessmentId={f.assessmentId} speaking={speaking} />}
      <label className="block text-sm">Counts as<select className={field} value={f.assessmentKind} onChange={(e) => set('assessmentKind', e.target.value)}><option value="">Same as the assessment</option><option value="diagnostic">Diagnostic</option><option value="formative">Formative check</option><option value="quiz">Quiz</option><option value="unit_test">Unit test</option><option value="midterm">Midterm exam</option><option value="final">Final exam</option><option value="teacher_exam">Teacher exam</option><option value="retention_check">Retention check</option><option value="practice">Practice</option></select></label>
      {shuffleAvailable && f.format === 'written' && <ShuffleOrderField checked={f.shuffle} onChange={(v) => set('shuffle', v)} />}
      {showSimilarity && <SimilarityAlertsField lang="en" checked={f.similarity} onChange={(v) => set('similarity', v)} />}
      <ExamModeField value={f.mode} modes={modes} onChange={(m) => { setModeTouched(true); setF({ ...f, mode: m, ...(m !== 'normal' ? { tutorPolicy: 'blocked' } : {}) }); }} />
      <label className="block text-sm">AI tutor while open<select className={field} value={locked ? 'blocked' : f.tutorPolicy} disabled={locked} onChange={(e) => set('tutorPolicy', e.target.value)}><option value="hints_only">Hints only</option><option value="allowed">Allowed</option><option value="blocked">Not available</option></select></label>
      <label className="text-sm inline-flex items-center gap-2"><input type="checkbox" checked={f.draft} onChange={(e) => set('draft', e.target.checked)} /> Save as draft (not visible to students)</label>
      <div className="flex justify-end gap-2"><button onClick={onClose} className="px-3 py-2 text-sm rounded-lg border border-slate-300">Cancel</button><button disabled={busy || !f.assessmentId} onClick={save} className="px-3 py-2 text-sm rounded-lg bg-indigo-700 text-white font-semibold disabled:opacity-50">{f.draft ? 'Save draft' : 'Assign'}</button></div>
    </Modal>
  );
}

export const ClassAssignments: React.FC<{ initialClassId?: string; initialAssignmentId?: string }> = ({ initialClassId, initialAssignmentId }) => {
  const [classes, setClasses] = useState<any[] | null>(null);
  const [classId, setClassId] = useState('');
  const [list, setList] = useState<any[] | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [creating, setCreating] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [lockedAvailable, setLockedAvailable] = useState(false);
  const [shuffleAvailable, setShuffleAvailable] = useState(false);
  const [platformLockAvailable, setPlatformLockAvailable] = useState(false);
  const [similarityAvailable, setSimilarityAvailable] = useState(false);
  const [review, setReview] = useState<string | null>(null);
  const [extend, setExtend] = useState<{ studentId: string; name: string } | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [ext, setExt] = useState({ dueAt: toLocalInput(new Date(Date.now() + 2 * 86400000)), reason: '' });
  const spark = useUiDesign() === 'spark';

  useEffect(() => {
    const features = (r: any) => {
      setLockedAvailable((r as { features?: { lockedExam?: boolean } }).features?.lockedExam === true);
      setShuffleAvailable((r as { features?: { shuffleOrder?: boolean } }).features?.shuffleOrder === true);
      setPlatformLockAvailable((r as { features?: { platformLock?: boolean } }).features?.platformLock === true);
      setSimilarityAvailable((r as { features?: { similarityAlerts?: boolean } }).features?.similarityAlerts === true);
    };
    fetchTeachingClasses()
      .then((r) => {
        setClasses(r.classes);
        features(r);
        // Opened from an LMS activity: its course's class first.
        const wanted = initialClassId && r.classes.find((c: any) => c.id === initialClassId);
        if (wanted) setClassId(wanted.id);
        else if (r.classes[0]) setClassId(r.classes[0].id);
      })
      .catch((err) => { if (isFeatureDisabled(err)) setDisabled(true); setClasses([]); });
    // The director changed the school's exam settings ("Safe Exam Browser is installed"): the options follow.
    const again = () => { fetchTeachingClasses().then(features).catch(() => undefined); };
    window.addEventListener('enara-exam-settings', again);
    return () => window.removeEventListener('enara-exam-settings', again);
  }, []);
  const loadList = () => classId && fetchClassAssignments(classId).then((r) => setList(r.assignments)).catch((err) => toast.error('Could not load', errorText(err)));
  useEffect(() => { setList(null); setDetail(null); loadList(); }, [classId]);
  const openDetail = (id: string) => fetchClassAssignment(id).then(setDetail).catch((err) => toast.error('Could not open', errorText(err)));
  // ...and the activity's assignment once that class's list is in.
  const openedInitial = React.useRef(false);
  useEffect(() => {
    if (openedInitial.current || !initialAssignmentId || !list?.some((a) => a.id === initialAssignmentId)) return;
    openedInitial.current = true;
    void openDetail(initialAssignmentId);
  }, [list, initialAssignmentId]);
  const act = async (fn: () => Promise<any>, ok: string) => {
    try {
      const r = await fn();
      toast.success(ok, r?.released !== undefined ? `${r.released} released${r.stillToFinalize ? `, ${r.stillToFinalize} still to finalize` : ''}.` : '');
      if (detail) openDetail(detail.assignment.id);
      loadList();
    } catch (err) {
      toast.error('Not done', errorText(err));
    }
  };

  const msg = spark ? 'sp-page p-4 sm:p-8 sp-muted' : 'max-w-4xl mx-auto p-8 text-slate-700';
  if (disabled) return <p className={msg}>The teaching workflow isn't enabled for your school.</p>;
  if (classes === null) return <div className="p-8 flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>;
  if (!classes.length) return <p className={msg}>No classes to show. Teachers see the classes they teach.</p>;
  if (review) return <div className={spark ? 'p-4 sm:p-8 max-w-4xl' : 'max-w-4xl mx-auto p-6'}><SubmissionReview attemptId={review} onClose={() => { setReview(null); if (detail) openDetail(detail.assignment.id); }} /></div>;

  // Modals shared by both designs.
  const dialogs = (
    <>
      {creating && <CreateAssignment classes={classes} lockedAvailable={lockedAvailable} shuffleAvailable={shuffleAvailable} platformLockAvailable={platformLockAvailable} similarityAvailable={similarityAvailable} onClose={() => setCreating(false)} onDone={() => { setCreating(false); loadList(); }} />}
      {history && detail && <GradeHistory assignmentId={detail.assignment.id} studentId={history} onClose={() => { setHistory(null); openDetail(detail.assignment.id); }} />}
      {extend && detail && (
        <Modal title={`Extension for ${extend.name}`} onClose={() => setExtend(null)}>
          <label className="block text-sm">New due date<input type="datetime-local" className="mt-1 w-full border border-slate-300 rounded px-2 py-1.5 text-sm" value={ext.dueAt} onChange={(e) => setExt({ ...ext, dueAt: e.target.value })} /></label>
          <label className="block text-sm">Reason<input className="mt-1 w-full border border-slate-300 rounded px-2 py-1.5 text-sm" value={ext.reason} onChange={(e) => setExt({ ...ext, reason: e.target.value })} /></label>
          <p className="text-xs text-slate-500">The original due date is kept; this extension is recorded with your name and the reason.</p>
          <div className="flex justify-end"><button disabled={!ext.reason} onClick={() => act(() => grantAssignmentExtension(detail.assignment.id, extend.studentId, new Date(ext.dueAt).toISOString(), ext.reason), 'Extension granted').then(() => setExtend(null))} className="px-3 py-2 text-sm rounded-lg bg-indigo-700 text-white font-semibold disabled:opacity-50">Grant</button></div>
        </Modal>
      )}
    </>
  );

  if (spark) return (
    <AssignmentsSpark classes={classes} classId={classId} onClass={setClassId} list={list} detail={detail}
      onCreate={() => setCreating(true)} onOpen={openDetail} onBack={() => setDetail(null)} act={act}
      onReview={setReview} onHistory={setHistory} onExtend={setExtend} dialogs={dialogs} lockedAvailable={lockedAvailable} shuffleAvailable={shuffleAvailable} platformLockAvailable={platformLockAvailable} similarityAvailable={similarityAvailable} />
  );

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Class assignments</h1>
          <p className="text-sm text-slate-600">Statuses come from students' actual submissions.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SchoolExamDefault />
          <select aria-label="Class" value={classId} onChange={(e) => setClassId(e.target.value)} className="border border-slate-300 rounded-lg px-2 py-1.5 text-sm">{classes.map((c) => <option key={c.id} value={c.id}>{c.courseName}</option>)}</select>
          <button onClick={() => setCreating(true)} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-700 text-white text-sm font-semibold"><Plus className="w-4 h-4" /> New assignment</button>
        </div>
      </div>
      {creating && <CreateAssignment classes={classes} lockedAvailable={lockedAvailable} shuffleAvailable={shuffleAvailable} platformLockAvailable={platformLockAvailable} similarityAvailable={similarityAvailable} onClose={() => setCreating(false)} onDone={() => { setCreating(false); loadList(); }} />}

      {!list ? <div className="flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div> : !list.length ? (
        <p className="text-slate-600">No assignments for this class yet.</p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4">
          <ul className="space-y-2">
            {list.map((a) => (
              <li key={a.id}>
                <button onClick={() => openDetail(a.id)} className={`w-full text-left bg-white border rounded-xl p-3 ${detail?.assignment.id === a.id ? 'border-indigo-500' : 'border-slate-200'}`}>
                  <span className="block font-semibold text-slate-900">{a.title}</span>
                  <span className="text-xs text-slate-600">{A_STATUS[a.status]} · due <span data-testid="assignment-due">{dueText(a.dueAt, a.timeZone)}</span>{a.lockedExam?.enabled ? ' · Locked exam' : ''}{a.platformLock?.enabled ? ' · In-platform lock' : ''}</span>
                  <LmsActivityLine activities={a.lmsActivities} archived={a.state === 'archived'} compact />
                </button>
              </li>
            ))}
          </ul>
          {detail && (
            <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">{detail.assignment.title}</h2>
                  <LmsActivityLine activities={detail.assignment.lmsActivities} archived={detail.assignment.state === 'archived'} />
                  <p className="text-sm text-slate-600">{A_STATUS[detail.assignment.status]} · version {detail.assignment.assessmentVersion} · due {dueText(detail.assignment.dueAt, detail.assignment.timeZone)} (<span data-testid="assignment-zone">{zoneNote(detail.assignment.timeZone)}</span>) · {detail.assignment.releasePolicy === 'manual' ? 'results held until you release them' : 'results released automatically'}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {detail.assignment.state === 'draft' && <button onClick={() => act(() => assignmentAction(detail.assignment.id, 'publish'), 'Published')} className="px-3 py-1.5 rounded-lg bg-indigo-700 text-white text-sm">Publish</button>}
                  {detail.assignment.state === 'published' && <button onClick={() => window.confirm('Close now? Students can no longer submit.') && act(() => assignmentAction(detail.assignment.id, 'close'), 'Closed')} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">Close</button>}
                  {detail.assignment.state === 'closed' && <button onClick={() => act(() => assignmentAction(detail.assignment.id, 'reopen'), 'Reopened')} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">Reopen</button>}
                  <button onClick={() => act(() => releaseAllResults(detail.assignment.id), 'Results released')} className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-sm">Release final results</button>
                  {detail.assignment.state !== 'archived' && <button onClick={() => window.confirm('Archive? Submissions and grades are kept.') && act(() => assignmentAction(detail.assignment.id, 'archive'), 'Archived')} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">Archive</button>}
                </div>
              </div>
              <p className="text-sm text-slate-700">
                {detail.summary.students} students · {detail.summary.notStarted} not started · {detail.summary.inProgress} in progress · {detail.summary.awaitingReview} awaiting review · {detail.summary.graded} final · {detail.summary.released} released · {detail.summary.missing} missing{detail.summary.late ? ` · ${detail.summary.late} late` : ''}
              </p>
              {detail.assignment.format === 'english_conversation' && <SpeakingAttemptsPanel assignmentId={detail.assignment.id} />}
              <ShuffleOrderPanel assignment={detail.assignment} available={shuffleAvailable} onChanged={() => openDetail(detail.assignment.id)} />
              <PlatformLockPanel assignment={detail.assignment} available={platformLockAvailable} onChanged={() => openDetail(detail.assignment.id)} />
              <SimilarityAlertsPanel lang="en" assignment={detail.assignment} available={similarityAvailable && detail.assignment.writtenAnswers === true} onChanged={() => openDetail(detail.assignment.id)} />
              {!detail.assignment.platformLock?.enabled && <LockedExamPanel assignment={detail.assignment} available={lockedAvailable} onChanged={() => openDetail(detail.assignment.id)} />}
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-slate-500"><th className="py-1 pr-3">Student</th><th className="py-1 pr-3">Status</th><th className="py-1 pr-3">Due</th><th className="py-1 pr-3">Score</th><th className="py-1"></th></tr></thead>
                  <tbody>
                    {detail.roster.map((r: any) => (
                      <tr key={r.studentId} className="border-t border-slate-100">
                        <td className="py-1.5 pr-3 font-medium">{r.name}</td>
                        <td className="py-1.5 pr-3">
                          {STATUS[r.status] ?? r.status}{r.late ? ' · late' : ''}
                          {r.newerAttemptWaiting && <span className="block text-xs text-amber-800" data-testid="newer-attempt-waiting">Newer attempt waiting for review{r.lastReleasedScore != null ? ` (released result: ${r.lastReleasedScore})` : ''}</span>}
                          <RosterModeLine row={r} />
                          <RosterLockLine row={r} assignmentId={detail.assignment.id} onChanged={() => { openDetail(detail.assignment.id); loadList(); }} />
                        </td>
                        <td className="py-1.5 pr-3">{fmtDate(r.dueAt, { timeZone: detail.assignment.timeZone })}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{r.score ?? '—'}{r.lmsValueDiffers ? <span className="ml-2 text-xs font-semibold text-amber-800 bg-amber-100 rounded px-1.5 py-0.5">Changed in LMS</span> : null}</td>
                        <td className="py-1.5 space-x-3 whitespace-nowrap">
                          {r.latestAttemptId && <button onClick={() => setReview(r.latestAttemptId)} className="text-indigo-700 font-semibold">Review</button>}
                          {detail.gradeLedger && <button onClick={() => setHistory(r.studentId)} className="text-slate-600">Grade history</button>}
                          <button onClick={() => setExtend({ studentId: r.studentId, name: r.name })} className="text-slate-600">Extend</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
      {history && detail && <GradeHistory assignmentId={detail.assignment.id} studentId={history} onClose={() => { setHistory(null); openDetail(detail.assignment.id); }} />}
      {extend && detail && (
        <Modal title={`Extension for ${extend.name}`} onClose={() => setExtend(null)}>
          <label className="block text-sm">New due date<input type="datetime-local" className="mt-1 w-full border border-slate-300 rounded px-2 py-1.5 text-sm" value={ext.dueAt} onChange={(e) => setExt({ ...ext, dueAt: e.target.value })} /></label>
          <label className="block text-sm">Reason<input className="mt-1 w-full border border-slate-300 rounded px-2 py-1.5 text-sm" value={ext.reason} onChange={(e) => setExt({ ...ext, reason: e.target.value })} /></label>
          <p className="text-xs text-slate-500">The original due date is kept; this extension is recorded with your name and the reason.</p>
          <div className="flex justify-end"><button disabled={!ext.reason} onClick={() => act(() => grantAssignmentExtension(detail.assignment.id, extend.studentId, new Date(ext.dueAt).toISOString(), ext.reason), 'Extension granted').then(() => setExtend(null))} className="px-3 py-2 text-sm rounded-lg bg-indigo-700 text-white font-semibold disabled:opacity-50">Grant</button></div>
        </Modal>
      )}
    </div>
  );
};

// The Enara Spark version (docs/ux/UX_REDESIGN_PLAN.md, phase 2): a list of the class's assignments first,
// then one assignment at a time with its counts, its actions and the class roster.
const ROSTER_TONE: Record<string, 'danger' | 'warning' | 'success' | 'info' | 'neutral'> = {
  missing: 'danger', grading_delayed: 'danger', awaiting_review: 'warning', released: 'success', graded: 'info', submitted: 'info', grading: 'info',
};
const A_TONE: Record<string, 'success' | 'info' | 'neutral' | 'warning'> = { active: 'success', scheduled: 'info', draft: 'warning', closed: 'neutral', archived: 'neutral' };
const dt = (d: string, tz?: string) => formatWhen(d, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }, { timeZone: tz });

function AssignmentsSpark({ classes, classId, onClass, list, detail, onCreate, onOpen, onBack, act, onReview, onHistory, onExtend, dialogs, lockedAvailable = false, shuffleAvailable = false, platformLockAvailable = false, similarityAvailable = false }: {
  lockedAvailable?: boolean;
  shuffleAvailable?: boolean;
  platformLockAvailable?: boolean;
  similarityAvailable?: boolean;
  classes: any[]; classId: string; onClass: (id: string) => void; list: any[] | null; detail: any; onCreate: () => void; onOpen: (id: string) => void; onBack: () => void;
  act: (fn: () => Promise<any>, ok: string) => Promise<void>; onReview: (id: string) => void; onHistory: (id: string) => void; onExtend: (s: { studentId: string; name: string }) => void; dialogs: React.ReactNode;
}) {
  const a = detail?.assignment;
  const sm = detail?.summary;
  return (
    <div className="sp-page p-4 sm:p-8 sp-stack" data-testid="assignments-spark">
      {!detail ? (
        <>
          <SparkPageHeader eyebrow="Assign" title="Assignments" help="Give a published assessment to a class, see who handed in, and release results."
            actions={<>
              <SchoolExamDefault />
              <select aria-label="Class" value={classId} onChange={(e) => onClass(e.target.value)} className="border rounded-lg px-3 py-2 text-sm bg-white">{classes.map((c) => <option key={c.id} value={c.id}>{c.courseName}</option>)}</select>
              <button type="button" className="sp-btn primary" onClick={onCreate}><Plus size={16} /> New assignment</button>
            </>} />
          <SparkCard title={classes.find((c) => c.id === classId)?.courseName ?? 'Assignments'} aside={list?.length ? <SparkBadge>{list.length}</SparkBadge> : undefined}>
            {!list ? <p className="sp-empty"><Loader2 className="w-4 h-4 animate-spin inline" /> Loading…</p> : !list.length ? (
              <p className="sp-empty">No assignments for this class yet. Use New assignment to give it a published assessment.</p>
            ) : (
              <div className="sp-scroll">
                <table className="sp-table stack">
                  <thead><tr><th>Assignment</th><th>Status</th><th className="sp-hide-sm">Due</th><th aria-label="Open" /></tr></thead>
                  <tbody>
                    {list.map((x) => (
                      <tr key={x.id}>
                        <td><div className="t" dir="auto">{x.title}</div>{x.lockedExam?.enabled && <div className="s">Locked exam · Safe Exam Browser</div>}{x.platformLock?.enabled && <div className="s">In-platform lock</div>}<LmsActivityLine activities={x.lmsActivities} archived={x.state === 'archived'} compact /></td>
                        <td><SparkBadge tone={A_TONE[x.status] ?? 'neutral'}>{A_STATUS[x.status] ?? x.status}</SparkBadge></td>
                        <td className="sp-hide-sm tabular-nums" data-testid="assignment-due">{dt(x.dueAt, x.timeZone)}</td>
                        <td className="end" style={{ textAlign: 'end' }}><button type="button" className="sp-btn secondary sm" data-open={x.id} onClick={() => onOpen(x.id)}>Open</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SparkCard>
        </>
      ) : (
        <>
          <div><button type="button" className="sp-btn ghost sm" onClick={onBack}>← All assignments</button></div>
          <SparkPageHeader eyebrow={A_STATUS[a.status] ?? a.status} title={<span dir="auto">{a.title}</span>}
            help={`Version ${a.assessmentVersion} · due ${dt(a.dueAt, a.timeZone)} (${zoneNote(a.timeZone)}) · ${a.releasePolicy === 'manual' ? 'results held until you release them' : 'results released automatically'}`}
            actions={<>
              {a.state === 'draft' && <button type="button" className="sp-btn primary" onClick={() => act(() => assignmentAction(a.id, 'publish'), 'Published')}>Publish</button>}
              {a.state === 'published' && <button type="button" className="sp-btn secondary" onClick={() => window.confirm('Close now? Students can no longer submit.') && act(() => assignmentAction(a.id, 'close'), 'Closed')}>Close</button>}
              {a.state === 'closed' && <button type="button" className="sp-btn secondary" onClick={() => act(() => assignmentAction(a.id, 'reopen'), 'Reopened')}>Reopen</button>}
              <button type="button" className="sp-btn primary" onClick={() => act(() => releaseAllResults(a.id), 'Results released')}>Release final results</button>
              {a.state !== 'archived' && <button type="button" className="sp-btn ghost" onClick={() => window.confirm('Archive? Submissions and grades are kept.') && act(() => assignmentAction(a.id, 'archive'), 'Archived')}>Archive</button>}
            </>} />
          <LmsActivityLine activities={a.lmsActivities} archived={a.state === 'archived'} />
          <div className="sp-grid k4">
            <KpiCard label="Awaiting review" value={sm.awaitingReview} icon={ClipboardList} note={`${sm.graded} final, not released`} />
            <KpiCard label="Missing" value={sm.missing} icon={UserX} tone={sm.missing ? 'warn' : 'default'} note="not handed in by the due date" />
            <KpiCard label="Not started" value={sm.notStarted} icon={Clock} note={`${sm.inProgress} in progress`} />
            <KpiCard label="Released" value={sm.released} icon={CheckCircle2} note={`of ${sm.students} students`} />
          </div>
          {a.format === 'english_conversation' && <SpeakingAttemptsPanel assignmentId={a.id} />}
          <ShuffleOrderPanel assignment={a} available={shuffleAvailable} onChanged={() => onOpen(a.id)} />
          <PlatformLockPanel assignment={a} available={platformLockAvailable} onChanged={() => onOpen(a.id)} />
          <SimilarityAlertsPanel lang="en" assignment={a} available={similarityAvailable && a.writtenAnswers === true} onChanged={() => onOpen(a.id)} />
          {!a.platformLock?.enabled && <LockedExamPanel assignment={a} available={lockedAvailable} onChanged={() => onOpen(a.id)} />}
          <SparkCard title="Students" aside={<SparkBadge>{detail.roster.length}</SparkBadge>}>
            <div className="sp-scroll">
              <table className="sp-table stack">
                <thead><tr><th>Student</th><th>Status</th><th className="sp-hide-sm">Due</th><th>Score</th><th aria-label="Actions" /></tr></thead>
                <tbody>
                  {detail.roster.map((r: any) => (
                    <tr key={r.studentId}>
                      <td><div className="t">{r.name}</div></td>
                      <td>
                        <SparkBadge tone={ROSTER_TONE[r.status] ?? 'neutral'}>{STATUS[r.status] ?? r.status}</SparkBadge>{r.late && <> <SparkBadge tone="warning">late</SparkBadge></>}
                        {r.newerAttemptWaiting && <div className="s" data-testid="newer-attempt-waiting">Newer attempt waiting for review{r.lastReleasedScore != null ? ` (released result: ${r.lastReleasedScore})` : ''}</div>}
                        <RosterModeLine row={r} />
                        <RosterLockLine row={r} assignmentId={a.id} onChanged={() => onOpen(a.id)} />
                      </td>
                      <td className="sp-hide-sm tabular-nums">{formatWhen(r.dueAt, { day: 'numeric', month: 'short' }, { timeZone: a.timeZone })}</td>
                      <td className="tabular-nums">{r.score ?? '–'}{r.lmsValueDiffers ? <> <SparkBadge tone="warning">Changed in LMS</SparkBadge></> : null}</td>
                      <td className="end" style={{ textAlign: 'end', whiteSpace: 'nowrap' }}>
                        {r.latestAttemptId && <button type="button" className="sp-btn secondary sm" onClick={() => onReview(r.latestAttemptId)}>Review</button>}{' '}
                        {detail.gradeLedger && <button type="button" className="sp-btn ghost sm" onClick={() => onHistory(r.studentId)}>History</button>}{' '}
                        <button type="button" className="sp-btn ghost sm" onClick={() => onExtend({ studentId: r.studentId, name: r.name })}>Extend</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SparkCard>
        </>
      )}
      {dialogs}
    </div>
  );
}
