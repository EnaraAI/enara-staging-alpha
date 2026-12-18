import React, { useCallback, useEffect, useState } from 'react';
import { fetchMethodCompareReport, type MethodCompareReport, type MethodCompareRewardCell } from '../services/apiService';

// "Method picker (shadow) vs rules" (ENARA admins; owner approved 18 Dec 2026; docs/tutor/METHOD_BANDIT_PLAN.md).
// The teaching-method picker runs in shadow: it notes the method it would choose, but the rules still decide what every
// student gets. This page shows both side by side. Read-only: counts and rates only, never a learner's name or id.

const PERIODS = [7, 30, 90] as const;
const STATUS_LABEL: Record<string, string> = { pending: 'Waiting for answers', partial: 'Partly scored', done: 'Scored', no_data: 'No answers came (14 days)' };

/** "worked_example" -> "Worked example". */
const methodName = (id: string) => (id ? id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, ' ') : id);
const pct = (x: number | null) => (x === null ? '–' : `${Math.round(x * 100)}%`);
const NOT_ENOUGH = 'Not enough data yet';

const Tile: React.FC<{ label: string; value: string; note?: string }> = ({ label, value, note }) => (
  <div className="bg-white border border-slate-200 rounded-xl p-4">
    <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide">{label}</div>
    <div className="text-2xl font-bold text-slate-900 mt-1">{value}</div>
    {note && <div className="text-xs text-amber-700 mt-1">{note}</div>}
  </div>
);

const Reward: React.FC<{ c: MethodCompareRewardCell }> = ({ c }) =>
  c.n === 0 ? <span className="text-slate-400">–</span>
    : c.enough ? <span>{c.mean?.toFixed(2)} <span className="text-slate-400">({c.n})</span></span>
      : <span className="text-slate-400" title={NOT_ENOUGH}>{NOT_ENOUGH} ({c.n})</span>;

export const MethodCompare: React.FC = () => {
  const [days, setDays] = useState<number>(30);
  const [school, setSchool] = useState('');
  const [data, setData] = useState<MethodCompareReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((d: number, s: string) => {
    setLoading(true);
    setError(null);
    fetchMethodCompareReport({ days: d, institutionId: s.trim() || undefined })
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the comparison.'))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(30, ''); }, [load]);

  const maxPick = Math.max(1, ...(data?.methods ?? []).map((m) => Math.max(m.rules, m.picker)));
  const maxDay = Math.max(1, ...(data?.perDay ?? []).map((d) => d.decisions));

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Method picker (shadow) vs rules</h1>
        <p className="text-sm text-slate-600 mt-1">
          The picker only watches: it notes which teaching method it would choose, but the rules still decide what every student gets.
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); load(days, school); }}>
        <div className="flex rounded-lg border border-slate-200 overflow-hidden" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p} type="button" onClick={() => { setDays(p); load(p, school); }}
              className={`px-3 py-2 text-sm ${days === p ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}>
              Last {p} days
            </button>
          ))}
        </div>
        <label className="text-sm text-slate-600">
          <span className="block text-xs mb-1">School ID (empty: all schools)</span>
          <input value={school} onChange={(e) => setSchool(e.target.value)} maxLength={128}
            className="border border-slate-200 rounded-lg px-3 py-2 text-sm w-56" placeholder="e.g. LT-SCHOOL-A" />
        </label>
        <button type="submit" className="px-4 py-2 rounded-lg bg-teal-600 text-white text-sm font-semibold hover:bg-teal-700">Show</button>
        {loading && <span className="text-sm text-slate-500">Loading…</span>}
      </form>

      {error && <div className="p-3 rounded-lg bg-rose-50 text-rose-700 text-sm">{error}</div>}

      {data && (
        <>
          <p className="text-xs text-slate-500">
            {data.institutionId === 'all' ? 'All schools' : `School ${data.institutionId}`} · {data.from} to {data.to} (Cairo days)
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Tile label="Decisions logged" value={String(data.decisions)} />
            <Tile label="Picker agreed with the rules" value={pct(data.agreementRate)}
              note={data.decisions > 0 && !data.enoughDecisions ? `${NOT_ENOUGH} (${data.decisions} decisions)` : undefined} />
            <Tile label="Outcomes scored" value={String(data.outcomes.settled)}
              note={!data.outcomes.enough ? `${NOT_ENOUGH} (need ${data.outcomes.minN} on each side)` : undefined} />
          </div>

          {data.decisions === 0 ? (
            <div className="p-6 bg-white border border-slate-200 rounded-xl text-sm text-slate-600">
              No decisions logged in this period. Rows appear when a student's tutor turn reaches a teaching-method choice the picker may watch.
            </div>
          ) : (
            <>
              <section className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="text-lg font-semibold text-slate-900">Picks per method</h2>
                <p className="text-xs text-slate-500 mb-3">How often each method was chosen by the rules (what students got) and how often the picker would have chosen it.</p>
                <div className="flex gap-4 text-xs text-slate-600 mb-2">
                  <span className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-sm bg-slate-700" />Rules</span>
                  <span className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-sm bg-teal-500" />Picker (would pick)</span>
                </div>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-slate-500 border-b">
                      <th className="py-2 pr-2 font-medium">Method</th>
                      <th className="py-2 pr-2 font-medium w-1/2">Side by side</th>
                      <th className="py-2 pr-2 font-medium text-right">Rules</th>
                      <th className="py-2 pr-2 font-medium text-right">Picker</th>
                      <th className="py-2 font-medium text-right">Both</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.methods.map((m) => (
                      <tr key={m.method} className="border-b last:border-0">
                        <td className="py-2 pr-2 text-slate-800">{methodName(m.method)}</td>
                        <td className="py-2 pr-2">
                          <div className="space-y-1">
                            <div className="h-2 rounded bg-slate-700" style={{ width: `${(m.rules / maxPick) * 100}%`, minWidth: m.rules ? 2 : 0 }} />
                            <div className="h-2 rounded bg-teal-500" style={{ width: `${(m.picker / maxPick) * 100}%`, minWidth: m.picker ? 2 : 0 }} />
                          </div>
                        </td>
                        <td className="py-2 pr-2 text-right tabular-nums">{m.rules}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">{m.picker}</td>
                        <td className="py-2 text-right tabular-nums">{m.agreed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <section className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="text-lg font-semibold text-slate-900">Agreement over time</h2>
                <p className="text-xs text-slate-500 mb-3">Each bar is one Cairo day: its height is the decisions logged, the teal part is where the picker agreed with the rules.</p>
                <div className="flex items-end gap-[2px] h-40" role="img" aria-label="Decisions and agreement per day">
                  {data.perDay.map((d) => (
                    <div key={d.day} className="flex-1 flex flex-col justify-end h-full"
                      title={`${d.day}: ${d.decisions} decisions, ${d.agreed} agreed${d.agreementRate === null ? '' : ` (${pct(d.agreementRate)})`}`}>
                      <div className="w-full bg-slate-200 rounded-t flex flex-col justify-end" style={{ height: `${(d.decisions / maxDay) * 100}%` }}>
                        <div className="w-full bg-teal-500 rounded-t" style={{ height: d.decisions ? `${(d.agreed / d.decisions) * 100}%` : 0 }} />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex justify-between text-[10px] text-slate-400 mt-1"><span>{data.from}</span><span>{data.to}</span></div>
              </section>

              <section className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="text-lg font-semibold text-slate-900">Outcomes</h2>
                <p className="text-xs text-slate-500 mb-3">
                  Score from 0 to 1 for how the student did on the next questions after the method the rules chose (the only one taught).
                  Compared for times the picker agreed with that choice and times it would have chosen something else.
                  Below {data.outcomes.minN} scored outcomes a mean is not shown: {NOT_ENOUGH.toLowerCase()}.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
                  <Tile label="When the picker agreed" value={data.outcomes.agreed.enough ? (data.outcomes.agreed.mean ?? 0).toFixed(2) : '–'}
                    note={data.outcomes.agreed.enough ? `${data.outcomes.agreed.n} scored` : `${NOT_ENOUGH} (${data.outcomes.agreed.n} scored)`} />
                  <Tile label="When the picker disagreed" value={data.outcomes.disagreed.enough ? (data.outcomes.disagreed.mean ?? 0).toFixed(2) : '–'}
                    note={data.outcomes.disagreed.enough ? `${data.outcomes.disagreed.n} scored` : `${NOT_ENOUGH} (${data.outcomes.disagreed.n} scored)`} />
                </div>
                {data.outcomes.settled > 0 && (
                  <table className="w-full text-sm mb-4">
                    <thead>
                      <tr className="text-left text-xs text-slate-500 border-b">
                        <th className="py-2 pr-2 font-medium">Method taught</th>
                        <th className="py-2 pr-2 font-medium text-right">Mean score, picker agreed (count)</th>
                        <th className="py-2 font-medium text-right">Mean score, picker disagreed (count)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.methods.filter((m) => m.rewardAgreed.n + m.rewardDisagreed.n > 0).map((m) => (
                        <tr key={m.method} className="border-b last:border-0">
                          <td className="py-2 pr-2 text-slate-800">{methodName(m.method)}</td>
                          <td className="py-2 pr-2 text-right tabular-nums"><Reward c={m.rewardAgreed} /></td>
                          <td className="py-2 text-right tabular-nums"><Reward c={m.rewardDisagreed} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div className="flex flex-wrap gap-3 text-xs text-slate-600">
                  {Object.entries(data.rewardStatus).map(([s, n]) => (
                    <span key={s} className="px-2 py-1 rounded bg-slate-100">{STATUS_LABEL[s] ?? s}: {n}</span>
                  ))}
                </div>
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
};
