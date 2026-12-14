import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { updateClassAssignment } from '../../services/apiService';
import { toast } from '../../services/toastService';

// Locked exam (anti-cheating step 7; backend services/lockedExam.ts, docs/lms/LOCKED_EXAM_SEB.md): the teacher's option
// "امتحان مقفول / Locked exam". Students can then start, save and submit only in Safe Exam Browser with this exam's
// settings. The teacher can let one student in without it, or unlock the exam, at any time (never a punishment).

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

/** The checkbox in "New assignment". */
export function LockedExamField({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="border border-slate-200 rounded-lg p-3 space-y-1" data-testid="locked-exam-field">
      <label className="text-sm inline-flex items-center gap-2 font-semibold text-slate-900">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby="locked-exam-help" />
        <Lock className="w-4 h-4" aria-hidden="true" /> <span lang="ar" dir="rtl">امتحان مقفول</span> / Locked exam
      </label>
      <p id="locked-exam-help" className="text-xs text-slate-600">
        Students take it only in Safe Exam Browser (free, for Windows, Mac and iPad/iPhone). Other browsers are refused with a message in Arabic and English and a download link.
        The AI tutor stays closed until it ends. You can let a student in without it, or unlock it, at any time.
      </p>
      <p className="text-xs text-slate-600" lang="ar" dir="rtl">لا يُفتح الامتحان إلا من متصفح الامتحانات الآمن. يمكنك السماح لطالب بالدخول من دونه أو فتح القفل في أي وقت.</p>
    </div>
  );
}

type Roster = { studentId: string; name: string }[];

/** On an assignment's page: the lock, the links to give students, the Config Key, and the students let in without SEB. */
export function LockedExamPanel({ assignment, roster, available, onChanged }: { assignment: any; roster: Roster; available: boolean; onChanged: () => void }) {
  const le = assignment.lockedExam;
  const info = assignment.lockedExamInfo;
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  if (!available && !le?.enabled) return null;
  const save = async (lockedExam: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try {
      await updateClassAssignment(assignment.id, { lockedExam });
      toast.success(ok, '');
      onChanged();
    } catch (err) {
      toast.error('Not saved', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  if (!le?.enabled) {
    return (
      <div className="border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2" data-testid="locked-exam-panel">
        <p className="text-sm text-slate-700"><Lock className="w-4 h-4 inline" aria-hidden="true" /> <span lang="ar" dir="rtl">امتحان مقفول</span> / Locked exam: off</p>
        {available && assignment.state !== 'archived' && (
          <button disabled={busy} onClick={() => window.confirm('Lock this exam? Students will need Safe Exam Browser to start, save or submit it, and the AI tutor closes until it ends.') && save({ enabled: true }, 'Exam locked')} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">Lock this exam</button>
        )}
      </div>
    );
  }
  const allowed: string[] = le.allowedStudentIds ?? [];
  const nameOf = (id: string) => roster.find((r) => r.studentId === id)?.name ?? id;
  return (
    <div className="border border-amber-300 bg-amber-50 rounded-lg p-3 space-y-2" data-testid="locked-exam-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-slate-900"><Lock className="w-4 h-4 inline" aria-hidden="true" /> <span lang="ar" dir="rtl">امتحان مقفول</span> / Locked exam: on · Safe Exam Browser only</p>
        <button disabled={busy} onClick={() => window.confirm('Unlock this exam for everyone? Any browser can then open it.') && save({ enabled: false }, 'Exam unlocked')} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm">Unlock</button>
      </div>
      {info && (
        <div className="text-xs text-slate-700 space-y-1">
          <p>Students open it from ENARA as usual: the page offers "Open in Safe Exam Browser". You can also share this link: <a className="text-indigo-700 underline break-all" href={info.openInSebUrl}>{info.openInSebUrl}</a></p>
          <p>Settings file: <a className="text-indigo-700 underline break-all" href={info.configUrl}>{info.configUrl}</a> · <a className="text-indigo-700 underline" href={info.downloadUrl} target="_blank" rel="noopener noreferrer">Download Safe Exam Browser</a></p>
          <p>Config Key (to check a Safe Exam Browser setup): <code className="font-mono break-all" data-testid="locked-exam-config-key">{info.configKey}</code></p>
          <p data-testid="locked-exam-lms-note">Students who use ENARA only through your LMS (no ENARA password) are signed in inside Safe Exam Browser on iPad and iPhone. On Windows and Mac they need an ENARA password; otherwise let them in without Safe Exam Browser below.</p>
        </div>
      )}
      <div className="space-y-1">
        <p className="text-xs font-semibold text-slate-800">Allowed without Safe Exam Browser{allowed.length ? ` (${allowed.length})` : ''}</p>
        {allowed.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {allowed.map((id) => (
              <li key={id} className="text-xs bg-white border border-slate-200 rounded-full pl-2 pr-1 py-0.5 inline-flex items-center gap-1">
                {nameOf(id)}
                <button disabled={busy} aria-label={`Remove ${nameOf(id)}`} onClick={() => save({ allowedStudentIds: allowed.filter((x) => x !== id) }, 'Updated')} className="px-1 text-slate-500">×</button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <select aria-label="Student to let in without Safe Exam Browser" value={pick} onChange={(e) => setPick(e.target.value)} className="border border-slate-300 rounded px-2 py-1 text-sm bg-white">
            <option value="">Choose a student…</option>
            {roster.filter((r) => !allowed.includes(r.studentId)).map((r) => <option key={r.studentId} value={r.studentId}>{r.name}</option>)}
          </select>
          <button disabled={busy || !pick} onClick={() => save({ allowedStudentIds: [...allowed, pick] }, 'Student allowed without Safe Exam Browser').then(() => setPick(''))} className="px-3 py-1 rounded border border-slate-300 bg-white text-sm disabled:opacity-50">Allow without Safe Exam Browser</button>
        </div>
      </div>
    </div>
  );
}
