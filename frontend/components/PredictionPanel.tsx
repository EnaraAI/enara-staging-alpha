import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ApiError, fetchClassPredictions } from '../services/apiService';
import type { OriginView } from '../services/roleRouting';

// Prediction (engine switch `prediction`; docs/tutor/PREDICTION_PLAN.md): for the class's next released assessment (or the most
// recent one), each learner's predicted score with its 80% range and the skills where most points are expected to be lost.
// Estimates from knowledge tracing, labelled as such; read-only, nothing is sent to learners. Hidden while the switch is off.

const WARNING: Record<string, { label: string; tone: string }> = {
  on_track: { label: 'On track', tone: 'bg-emerald-100 text-emerald-900' },
  heading_below: { label: 'Heading below target', tone: 'bg-amber-100 text-amber-900' },
  clearly_below: { label: 'Clearly below target', tone: 'bg-rose-100 text-rose-900' },
};
const pct = (x: number | null | undefined) => (x == null ? '—' : `${Math.round(x)}%`);

export const PredictionPanel: React.FC<{ classId: string; origin: OriginView }> = ({ classId, origin }) => {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    setData(null);
    setError(null);
    fetchClassPredictions(classId, origin)
      .then(setData)
      .catch((err) => {
        if (err instanceof ApiError && (err.status === 409 || err.status === 403 || err.code === 'FEATURE_DISABLED')) setHidden(true);
        else setError(err instanceof Error ? err.message : 'Could not load predictions');
      });
  }, [classId, origin]);

  if (hidden) return null;
  return (
    <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3" aria-labelledby="class-predictions">
      <div>
        <h2 id="class-predictions" className="font-semibold text-slate-900">Predicted scores</h2>
        <p className="text-xs text-slate-600">
          Estimates from each learner's skill levels, with an 80% range (4 in 5 real scores should fall inside). Target {data?.target ?? 90}%.
        </p>
      </div>
      {error ? <p className="text-sm text-slate-700">{error}</p> : !data ? (
        <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
      ) : !data.assessment ? (
        <p className="text-sm text-slate-600">No released assessment for this class yet.</p>
      ) : (
        <>
          <p className="text-xs text-slate-600">
            {data.assessment.which === 'upcoming' ? 'Next' : 'Most recent'}: {data.assessment.title} · {data.summary.onTrack} on track ·{' '}
            {data.summary.headingBelow} heading below · {data.summary.clearlyBelow} clearly below
            {data.assessment.itemsWithoutSkill ? ` · ${data.assessment.itemsWithoutSkill} questions have no linked objective` : ''}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-slate-500">
                  <th className="py-1 pr-3">Learner</th>
                  <th className="py-1 pr-3">Predicted</th>
                  <th className="py-1 pr-3">80% range</th>
                  <th className="py-1 pr-3">Status</th>
                  <th className="py-1 pr-3">Most points at risk</th>
                </tr>
              </thead>
              <tbody>
                {data.students.filter((s: any) => s.prediction).map((s: any) => {
                  const w = WARNING[s.prediction.warning] ?? WARNING.on_track;
                  return (
                    <tr key={s.studentId} className="border-t border-slate-100 align-top">
                      <td className="py-1.5 pr-3">{s.name ?? s.studentId}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{pct(s.prediction.predicted)}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{pct(s.prediction.low)} to {pct(s.prediction.high)}</td>
                      <td className="py-1.5 pr-3"><span className={`px-2 py-0.5 rounded text-xs ${w.tone}`}>{w.label}</span></td>
                      <td className="py-1.5 pr-3 text-xs text-slate-600">
                        {(s.weakOutcomes.length ? s.weakOutcomes.map((o: any) => o.code) : s.weakSkills.map((k: any) => k.code)).join(', ') || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
};

export default PredictionPanel;
