import React, { useState } from 'react';
import { Copy } from 'lucide-react';
import { updateClassAssignment } from '../../services/apiService';
import { integrityText, type IntegrityLang } from '../../services/examIntegrityText';
import { toast } from '../../services/toastService';

// "Alert me when two written answers are nearly identical" (anti-cheating step 6; backend examIntegrity/mishkat/runSimilarity.ts,
// Assignment.similarityAlerts): on by default; off, no similarity check runs for the assignment. The flags go to the teacher and the
// director on the exam integrity page; students see nothing. Shown only where the school has exam integrity on, for assignments with
// written answers. One language per block: the teacher's language for exam integrity (the choice made on that page), else the
// browser's; Arabic in fusha, right to left.

const LANG_KEY = 'enara_integrity_lang';
export function teacherIntegrityLang(): IntegrityLang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'ar' || saved === 'en') return saved;
  } catch { /* private window */ }
  return typeof navigator !== 'undefined' && /^ar\b/i.test(navigator.language || '') ? 'ar' : 'en';
}

const WRITTEN = new Set(['short-answer', 'open-response']);
/** Does this assessment (as the authoring list returns it) have a question answered in writing? */
export const hasWrittenAnswers = (assessment: { questions?: { type?: string }[] } | undefined) =>
  !!assessment?.questions?.some((q) => WRITTEN.has(q.type ?? ''));

const errorText = (err: unknown) => (err instanceof Error ? err.message : '');

/** The checkbox in "New assignment" (on by default). */
export function SimilarityAlertsField({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const t = integrityText(teacherIntegrityLang());
  return (
    <div className="border border-slate-200 rounded-lg p-3 space-y-1" data-testid="similarity-alerts-field" dir={t.dir} lang={t.lang}>
      <label className="text-sm flex items-start gap-2 font-semibold text-slate-900">
        <input type="checkbox" className="mt-0.5 shrink-0" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby="similarity-alerts-help" data-testid="similarity-alerts-checkbox" />
        <Copy className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" /> <span>{t.option.label}</span>
      </label>
      <p id="similarity-alerts-help" className="text-xs text-slate-600">{t.option.help}</p>
    </div>
  );
}

/** On an assignment's page: whether it is on, and a button to turn it off or on (the next check follows it). */
export function SimilarityAlertsPanel({ assignment, available, onChanged }: { assignment: any; available: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const t = integrityText(teacherIntegrityLang());
  if (!available || (assignment.format ?? 'written') !== 'written') return null;
  const on = assignment.similarityAlerts !== false;
  const save = async (next: boolean) => {
    setBusy(true);
    try {
      await updateClassAssignment(assignment.id, { similarityAlerts: next });
      toast.success(t.saved, next ? t.option.savedOn : t.option.savedOff);
      onChanged();
    } catch (err) {
      toast.error(t.notSaved, errorText(err) || t.retry);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border border-slate-200 rounded-lg p-3 space-y-2" data-testid="similarity-alerts-panel" data-on={on ? 'true' : 'false'} dir={t.dir} lang={t.lang}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-slate-800 flex items-start gap-2"><Copy className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" /> <span>{on ? t.option.on : t.option.off}</span></p>
        {assignment.state !== 'archived' && (
          <button type="button" disabled={busy} onClick={() => save(!on)} data-testid="similarity-alerts-toggle" className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm disabled:opacity-50">
            {on ? t.option.turnOff : t.option.turnOn}
          </button>
        )}
      </div>
      <p className="text-xs text-slate-600">{t.option.help}</p>
    </div>
  );
}
