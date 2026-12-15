import React, { useEffect, useState } from 'react';
import { Lock, ShieldAlert } from 'lucide-react';
import { fetchExamSettings, reopenAutoClosedAttempt, saveExamSettings, updateClassAssignment, type ExamMode, type ExamSettings } from '../../services/apiService';
import { toast } from '../../services/toastService';
import { formatWhen } from '../../services/uiFormat';

// Exam mode (anti-cheating track C; backend services/platformLock.ts, docs/lms/PLATFORM_LOCK.md): Normal, In-platform lock, or
// Locked exam (Safe Exam Browser), one per assignment. The director sets the school's default for New assignment (Normal until
// changed). A test the in-platform lock closed shows on the roster with the reason, and the teacher reopens it with one click.
// Teacher pages are in English.

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

export const MODE_LABEL: Record<ExamMode, string> = { normal: 'Normal', platform_lock: 'In-platform lock', locked_exam: 'Locked exam (Safe Exam Browser)' };
const MODE_HELP: Record<ExamMode, string> = {
  normal: 'Students take it in any browser.',
  platform_lock:
    'Students confirm the rules, then take it in ENARA\'s page, in full screen where the device allows it. Opening another tab or app, leaving the page or leaving full screen closes the test and submits the answers so far; you can reopen it with one click. Copy and paste are off and the AI tutor stays closed. Written answers only.',
  locked_exam:
    'Students take it in Safe Exam Browser, installed on your school\'s devices. A student without it is never turned away: they take it under the in-platform lock instead, and you see which mode each student used. The AI tutor stays closed until it ends. You can unlock it at any time.',
};
const WHY: Record<string, string> = {
  page_hidden: 'the student left the test page',
  fullscreen_exit: 'the student left full screen',
  heartbeat_lost: 'the test page lost its connection',
};
export const lockWhyText = (why: string | null | undefined) => `Closed automatically: ${WHY[why ?? ''] ?? 'the student left the page'}`;
const when = (iso: string | null | undefined) => (iso ? formatWhen(iso, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '');

/** "Exam mode" in New assignment: only the modes this site offers (the in-platform lock for written answers only). */
export function ExamModeField({ value, modes, onChange }: { value: ExamMode; modes: ExamMode[]; onChange: (m: ExamMode) => void }) {
  if (modes.length < 2) return null;
  return (
    <fieldset className="border border-slate-200 rounded-lg p-3 space-y-2" data-testid="exam-mode-field">
      <legend className="px-1 text-sm font-semibold text-slate-900 inline-flex items-center gap-1.5"><Lock className="w-4 h-4" aria-hidden="true" /> Exam mode</legend>
      {modes.map((m) => (
        <label key={m} className="flex items-start gap-2 text-sm cursor-pointer" data-testid={`exam-mode-${m}`}>
          <input type="radio" name="exam-mode" className="mt-1" checked={value === m} onChange={() => onChange(m)} aria-describedby={`exam-mode-help-${m}`} />
          <span>
            <span className="font-semibold text-slate-900">{MODE_LABEL[m]}</span>
            <span id={`exam-mode-help-${m}`} className="block text-xs text-slate-600">{MODE_HELP[m]}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** The school's default exam mode for New assignment (read by everyone; the director changes it). */
export function useExamSettings() {
  const [settings, setSettings] = useState<ExamSettings | null>(null);
  useEffect(() => {
    const load = () => fetchExamSettings().then(setSettings).catch(() => setSettings(null));
    load();
    window.addEventListener('enara-exam-settings', load);
    return () => window.removeEventListener('enara-exam-settings', load);
  }, []);
  return [settings, setSettings] as const;
}

/** The director's exam settings on the assignments page: the default exam mode, and "Safe Exam Browser is installed". */
export function SchoolExamDefault() {
  const [settings, setSettings] = useExamSettings();
  const [busy, setBusy] = useState(false);
  if (!settings?.canChange) return null;
  const showDefault = settings.modes.length >= 2 || settings.defaultMode !== 'normal';
  if (!showDefault && !settings.sebAvailable) return null;
  const change = async (next: { defaultMode?: ExamMode; sebInstalled?: boolean }) => {
    setBusy(true);
    try {
      const saved = await saveExamSettings(next);
      setSettings(saved);
      if (next.defaultMode) toast.success('School default saved', `New assignments start with: ${MODE_LABEL[saved.defaultMode]}. Teachers can still choose another mode.`);
      else toast.success('Saved', saved.sebInstalled ? 'Teachers can now choose "Locked exam (Safe Exam Browser)".' : 'Teachers see Normal and In-platform lock. Existing locked exams keep working: students without Safe Exam Browser take them under the in-platform lock.');
      // The New assignment form reads the modes when it opens.
      window.dispatchEvent(new Event('enara-exam-settings'));
    } catch (err) {
      toast.error('Not saved', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="school-exam-settings">
      {showDefault && (
        <label className="text-sm text-slate-700 inline-flex items-center gap-2" data-testid="school-exam-default">
          School default exam mode
          <select disabled={busy} value={settings.defaultMode} onChange={(e) => change({ defaultMode: e.target.value as ExamMode })} className="border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white">
            {settings.modes.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
          </select>
        </label>
      )}
      {settings.sebAvailable && (
        <label className="text-sm text-slate-700 inline-flex items-center gap-2" data-testid="school-seb-installed">
          <input type="checkbox" disabled={busy} checked={settings.sebInstalled === true} onChange={(e) => change({ sebInstalled: e.target.checked })} />
          Safe Exam Browser is installed on our school's devices
        </label>
      )}
    </div>
  );
}

const MODES_USED: Record<string, string> = { seb: 'Safe Exam Browser', platform_lock: 'In-platform lock', normal: 'Normal' };
/** The roster line for the mode(s) a student's latest attempt was actually taken in (set by the server). */
export function RosterModeLine({ row }: { row: any }) {
  const modes: string[] = row.examModes ?? [];
  if (!modes.some((m) => m === 'seb' || m === 'platform_lock')) return null;
  return <span className="block text-xs text-slate-700" data-testid="roster-exam-mode">Taken in: {modes.map((m) => MODES_USED[m] ?? m).join(', then ')}</span>;
}

/** On an assignment's page: whether the in-platform lock is on, and a switch for attempts that start afterwards. */
export function PlatformLockPanel({ assignment, available, onChanged }: { assignment: any; available: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const on = assignment.platformLock?.enabled === true;
  if ((assignment.format ?? 'written') !== 'written' || (!available && !on) || (assignment.lockedExam?.enabled && !on)) return null;
  const save = async (enabled: boolean) => {
    setBusy(true);
    try {
      await updateClassAssignment(assignment.id, { platformLock: { enabled } });
      toast.success(enabled ? 'In-platform lock on' : 'In-platform lock off', 'Students who already started keep how they started.');
      onChanged();
    } catch (err) {
      toast.error('Not saved', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`border rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 ${on ? 'border-amber-300 bg-amber-50' : 'border-slate-200'}`} data-testid="platform-lock-panel">
      <p className="text-sm text-slate-800">
        <ShieldAlert className="w-4 h-4 inline" aria-hidden="true" /> In-platform lock: {on ? 'on · leaving the page or full screen closes the test (you can reopen it below)' : 'off'}
      </p>
      {available && assignment.state !== 'archived' && (
        <button disabled={busy} onClick={() => (on || window.confirm('Turn on the in-platform lock? Students who start after this confirm the rules first; leaving the page closes their test.')) && save(!on)} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm">
          {on ? 'Turn off' : 'Turn on'}
        </button>
      )}
    </div>
  );
}

/** The roster line for a test the lock closed (reason, time, Reopen), or reopened (by whom, when). */
export function RosterLockLine({ row, assignmentId, onChanged }: { row: any; assignmentId: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (row.autoClosed) {
    const reopen = async () => {
      setBusy(true);
      try {
        await reopenAutoClosedAttempt(assignmentId, row.autoClosed.attemptId);
        toast.success('Test reopened', `${row.name} can continue with their answers. The automatic grade was undone.`);
        onChanged();
      } catch (err) {
        toast.error('Not reopened', errorText(err));
      } finally {
        setBusy(false);
      }
    };
    return (
      <span className="block text-xs text-rose-800" data-testid="roster-auto-closed">
        {lockWhyText(row.autoClosed.why)}{row.autoClosed.at ? ` · ${when(row.autoClosed.at)}` : ''}{' '}
        {row.autoClosed.reopenable && (
          <button type="button" disabled={busy} onClick={reopen} className="ms-1 px-2 py-0.5 rounded border border-rose-300 bg-white font-semibold text-rose-800 disabled:opacity-50" data-testid="roster-reopen">Reopen</button>
        )}
      </span>
    );
  }
  if (row.reopened) {
    return <span className="block text-xs text-slate-600" data-testid="roster-reopened">Reopened{row.reopened.byName ? ` by ${row.reopened.byName}` : ''}{row.reopened.at ? ` · ${when(row.reopened.at)}` : ''}</span>;
  }
  return null;
}
