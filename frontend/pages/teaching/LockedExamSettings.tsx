import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { updateClassAssignment } from '../../services/apiService';
import { toast } from '../../services/toastService';

// Locked exam (anti-cheating step 7; backend services/lockedExam.ts, docs/lms/LOCKED_EXAM_SEB.md): an assignment taken in Safe
// Exam Browser with this exam's settings. Never a lock-out: a student without it takes the exam under the in-platform lock
// (rules first, leaving the page closes it, the teacher reopens it). Offered to teachers only when the director says Safe Exam
// Browser is installed on the school's devices. Teacher pages are in English.

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

/** On an assignment's page: the lock, the links to give students and the Config Key. available: the school offers "Locked exam". */
export function LockedExamPanel({ assignment, available, onChanged }: { assignment: any; available: boolean; onChanged: () => void }) {
  const le = assignment.lockedExam;
  const info = assignment.lockedExamInfo;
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
        <p className="text-sm text-slate-700"><Lock className="w-4 h-4 inline" aria-hidden="true" /> Locked exam: off</p>
        {available && assignment.state !== 'archived' && (
          <button disabled={busy} onClick={() => window.confirm('Lock this exam? Students take it in Safe Exam Browser; a student without it takes it under the in-platform lock. The AI tutor closes until it ends.') && save({ enabled: true }, 'Exam locked')} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">Lock this exam</button>
        )}
      </div>
    );
  }
  return (
    <div className="border border-amber-300 bg-amber-50 rounded-lg p-3 space-y-2" data-testid="locked-exam-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-slate-900"><Lock className="w-4 h-4 inline" aria-hidden="true" /> Locked exam: on · Safe Exam Browser</p>
        <button disabled={busy} onClick={() => window.confirm('Unlock this exam for everyone? Any browser can then open it, without any lock.') && save({ enabled: false }, 'Exam unlocked')} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm">Unlock</button>
      </div>
      <p className="text-xs text-slate-700" data-testid="locked-exam-fallback-note">Without Safe Exam Browser, a student takes this exam under the in-platform lock: they confirm the rules, and leaving the page closes the test (you can reopen it below). The roster shows which mode each student used.</p>
      {info && (
        <div className="text-xs text-slate-700 space-y-1">
          <p>Students open it from ENARA as usual: the page tries Safe Exam Browser first. You can also share this link: <a className="text-indigo-700 underline break-all" href={info.openInSebUrl}>{info.openInSebUrl}</a></p>
          <p>Settings file: <a className="text-indigo-700 underline break-all" href={info.configUrl}>{info.configUrl}</a> · <a className="text-indigo-700 underline" href={info.downloadUrl} target="_blank" rel="noopener noreferrer">Download Safe Exam Browser</a></p>
          <p>Config Key (to check a Safe Exam Browser setup): <code className="font-mono break-all" data-testid="locked-exam-config-key">{info.configKey}</code></p>
          <p data-testid="locked-exam-lms-note">Students who use ENARA only through your LMS (no ENARA password) are signed in inside Safe Exam Browser on iPad and iPhone. On Windows and Mac they need an ENARA password; otherwise they take it under the in-platform lock.</p>
        </div>
      )}
    </div>
  );
}
