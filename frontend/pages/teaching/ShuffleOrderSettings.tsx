import React, { useState } from 'react';
import { Shuffle } from 'lucide-react';
import { updateClassAssignment } from '../../services/apiService';
import { toast } from '../../services/toastService';

// A different order for each student (anti-cheating step 6; backend services/examShuffle.ts, docs/lms/EXAM_SHUFFLE.md):
// each student's attempt shows the questions and the choices in its own order, the same every time they open it. Grading
// does not change. Written answers only. Teacher pages are in English.

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

const HELP =
  'Each student gets the questions and the choices in a different order, the same each time they open it. Grading does not change. ' +
  'True/false, "All of the above", choices that name other choices, and questions on one reading passage keep their place.';

/** The checkbox in "New assignment" (written answers only). */
export function ShuffleOrderField({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="border border-slate-200 rounded-lg p-3 space-y-1" data-testid="shuffle-order-field">
      <label className="text-sm inline-flex items-center gap-2 font-semibold text-slate-900">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby="shuffle-order-help" />
        <Shuffle className="w-4 h-4" aria-hidden="true" /> A different order for each student
      </label>
      <p id="shuffle-order-help" className="text-xs text-slate-600">{HELP}</p>
    </div>
  );
}

/** On an assignment's page: whether it is on, and a switch that applies to attempts not started yet. */
export function ShuffleOrderPanel({ assignment, available, onChanged }: { assignment: any; available: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const on = assignment.shuffleOrder === true;
  if ((assignment.format ?? 'written') !== 'written' || (!available && !on)) return null;
  const save = async (next: boolean) => {
    setBusy(true);
    try {
      await updateClassAssignment(assignment.id, { shuffleOrder: next });
      toast.success(next ? 'A different order for each student' : 'The same order for everyone', 'Students who already started keep their order.');
      onChanged();
    } catch (err) {
      toast.error('Not saved', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2" data-testid="shuffle-order-panel">
      <p className="text-sm text-slate-700">
        <Shuffle className="w-4 h-4 inline" aria-hidden="true" /> Question order: {on ? 'different for each student' : 'the same for everyone'}
      </p>
      {available && assignment.state !== 'archived' && (
        <button disabled={busy} onClick={() => save(!on)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">
          {on ? 'Use the same order for everyone' : 'Use a different order for each student'}
        </button>
      )}
    </div>
  );
}
