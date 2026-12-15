// The school admin's Overview in the Enara Spark design (docs/ux/UX_REDESIGN_PLAN.md, step 5). Shown by
// AdminDashboard when the design switch is 'spark'; same analytics overview, no new requests.
import React from 'react';
import { AlertTriangle, ArrowRight, BookOpen, MessageSquare, Sparkles, Target, Users } from 'lucide-react';
import { KpiCard, SparkBadge, SparkCard, SparkProgress } from '../../components/spark/Cards';
import { attentionList, changeFromLastWeek, coursesByRisk, studentCount, weekTrend } from '../../components/spark/adminOverviewStats';
import type { AnalyticsOverview } from '../../services/apiService';
import { fmtDateTime, fmtNumber } from '../../services/uiFormat';

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v)}%`);
const delta = (change: number | null, unit: string, upIsGood = true) =>
  change === null ? undefined : {
    label: `${fmtNumber(Math.abs(change))} ${unit}`,
    direction: (change > 0 ? 'up' : change < 0 ? 'down' : 'flat') as 'up' | 'down' | 'flat',
    good: change === 0 ? undefined : (change > 0) === upIsGood,
  };

export const AdminOverviewSpark: React.FC<{
  overview: AnalyticsOverview | null;
  loading: boolean;
  error: string | null;
  onNavigate: (page: string) => void;
  /** The proactive cards (weekly summary, memory report), shown as they are. */
  extras?: React.ReactNode;
}> = ({ overview, loading, error, onNavigate, extras }) => {
  const t = overview?.totals;
  const active = weekTrend(overview?.weekly, 'activeStudents');
  // The last 7 days against the last full week, so the arrow agrees with the number on the card.
  const activeChange = changeFromLastWeek(t?.activeStudents7d, overview?.weekly, 'activeStudents');
  const questions = weekTrend(overview?.weekly, 'tutorQuestions');
  const attention = attentionList(overview?.risk, overview?.definitions.inactiveAfterDays);
  const atRisk = overview?.risk?.atRiskStudents ?? 0;
  const courses = coursesByRisk(overview?.courses).slice(0, 6);
  const perf = overview?.performance;
  const bands = overview?.definitions.scoreBands ?? { excellent: 85, good: 70, average: 50 };
  const scored = perf ? perf.excellent + perf.good + perf.average + perf.needsHelp : 0;
  const bandRows = perf ? [
    { label: 'Excellent', range: `${bands.excellent}%+`, count: perf.excellent, color: 'var(--success)' },
    { label: 'Good', range: `${bands.good}–${bands.excellent}%`, count: perf.good, color: 'var(--electric)' },
    { label: 'Average', range: `${bands.average}–${bands.good}%`, count: perf.average, color: 'var(--warning)' },
    { label: 'Needs help', range: `below ${bands.average}%`, count: perf.needsHelp, color: 'var(--danger)' },
  ] : [];
  const wait = loading ? '…' : '—';

  return (
    <div className="sp-page p-4 sm:p-8" data-testid="admin-overview-spark">
      <div className="sp-ph">
        <div>
          <div className="eyebrow">Overview</div>
          <h1>Your school this week</h1>
          <p>{error ? `Could not load the numbers: ${error}` : overview ? `From recorded activity · updated ${fmtDateTime(overview.generatedAt)}` : 'Loading…'}</p>
        </div>
      </div>

      <div className="sp-grid k4">
        <KpiCard label="Active this week" value={t ? fmtNumber(t.activeStudents7d) : wait} icon={Users} trend={active.trend}
          delta={delta(activeChange, 'vs last week')}
          note={t && t.students ? `of ${studentCount(t.students)}` : 'students with any activity'} />
        <KpiCard label="Average score" value={t ? pct(t.avgScore) : wait} icon={Target}
          note={t ? `lesson completion ${pct(t.avgLessonCompletion)}` : undefined} />
        <KpiCard label={`Tutor questions (${overview?.windowDays ?? 30}d)`} value={t ? fmtNumber(t.tutorQuestions30d) : wait} icon={MessageSquare} tone="ai"
          trend={questions.trend} delta={delta(questions.change, 'a week')} note={questions.change === null ? 'asked by students' : undefined} />
        <KpiCard label="Students at risk" value={overview ? fmtNumber(atRisk) : wait} icon={AlertTriangle} tone={atRisk ? 'warn' : 'default'}
          note={overview?.definitions.atRisk ? 'see why below' : undefined} />
      </div>
      {(activeChange !== null || questions.change !== null) && (
        <p className="sp-muted" style={{ margin: '-4px 0 0', fontSize: 12 }}>
          {activeChange !== null ? 'Active this week counts the last 7 days and compares them with the last full week. ' : ''}
          {questions.change !== null ? 'Tutor questions compare the last full week with the week before.' : ''}
        </p>
      )}

      <div className="sp-grid two">
        <SparkCard title="Needs attention" aside={atRisk ? <SparkBadge tone="warning">{atRisk} at risk</SparkBadge> : undefined}>
          {!overview ? <p className="sp-empty">{loading ? 'Loading…' : 'Not available.'}</p> : !attention.length ? <p className="sp-empty">Nobody needs attention right now.</p> : (
            <ul className="sp-list">
              {attention.map((a) => (
                <li key={a.key}>
                  <span className="sp-ico" style={{ width: 32, height: 32 }}><AlertTriangle size={16} /></span>
                  <div className="grow"><div className="t">{a.label}</div></div>
                  <b className="sp-num">{fmtNumber(a.count)}</b>
                </li>
              ))}
            </ul>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            <button type="button" className="sp-btn primary sm" onClick={() => onNavigate('students')}>Review students <ArrowRight size={14} /></button>
            <button type="button" className="sp-btn secondary sm" onClick={() => window.dispatchEvent(new CustomEvent('open-ai-assistant', {
              detail: { message: 'Analyze student engagement patterns. Identify who is most engaged and who shows signs of losing momentum based on their recent activity, lesson completion, assessment scores and tutor questions.' },
            }))}><Sparkles size={14} /> Analyze engagement</button>
          </div>
        </SparkCard>

        <SparkCard title="Score bands" aside={scored ? <SparkBadge>{scored} scored</SparkBadge> : undefined}>
          {!scored ? <p className="sp-empty">{loading ? 'Loading…' : 'No scored assessments yet.'}</p> : (
            <>
              <div className="sp-bands" role="img" aria-label={bandRows.map((b) => `${b.label}: ${b.count}`).join(', ')}>
                {bandRows.filter((b) => b.count).map((b) => <i key={b.label} style={{ flex: b.count, background: b.color }} />)}
              </div>
              <ul className="sp-list">
                {bandRows.map((b) => (
                  <li key={b.label}>
                    <span className="sp-dot" style={{ background: b.color }} />
                    <div className="grow"><div className="t">{b.label}</div><div className="s">{b.range}</div></div>
                    <b className="sp-num">{b.count}</b>
                    <span className="sp-muted sp-num" style={{ width: 44, textAlign: 'end' }}>{Math.round((b.count / scored) * 100)}%</span>
                  </li>
                ))}
              </ul>
              {perf && perf.noScores > 0 && <p className="sp-muted" style={{ margin: '8px 0 0', fontSize: 12 }}>{perf.noScores === 1 ? '1 student has' : `${fmtNumber(perf.noScores)} students have`} no scores yet.</p>}
            </>
          )}
        </SparkCard>
      </div>

      <SparkCard title="Courses" aside={overview?.courses?.length ? <button type="button" className="sp-btn ghost sm" onClick={() => onNavigate('course-intelligence')}>All courses</button> : undefined}>
        {!courses.length ? <p className="sp-empty">{loading ? 'Loading…' : 'No courses yet.'}</p> : (
          <ul className="sp-list">
            {courses.map((c) => (
              <li key={c.id}>
                <span className="sp-ico" style={{ width: 32, height: 32 }}><BookOpen size={16} /></span>
                <div className="grow">
                  <div className="t">{c.courseName}</div>
                  <div className="s">{studentCount(c.students)} · {c.lessons} {c.lessons === 1 ? 'lesson' : 'lessons'} · {c.tutorQuestions30d} tutor {c.tutorQuestions30d === 1 ? 'question' : 'questions'}</div>
                </div>
                <div style={{ width: 140 }} className="sp-hide-sm">
                  <SparkProgress value={c.lessonCompletionRate ?? 0} label={`${c.courseName} lesson completion`} />
                  <div className="sp-muted" style={{ fontSize: 12, marginTop: 4 }}>{pct(c.lessonCompletionRate)} completed</div>
                </div>
                {c.avgScore !== null && <SparkBadge tone={c.avgScore >= bands.good ? 'success' : c.avgScore >= bands.average ? 'warning' : 'danger'}><span className="sp-num">{Math.round(c.avgScore)}%</span></SparkBadge>}
                {c.atRiskStudents > 0 && <SparkBadge tone="danger">{c.atRiskStudents} at risk</SparkBadge>}
              </li>
            ))}
          </ul>
        )}
      </SparkCard>

      {extras}
    </div>
  );
};
