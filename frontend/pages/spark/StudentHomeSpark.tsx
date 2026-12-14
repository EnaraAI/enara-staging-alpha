// The student's Home in the Enara Spark design (docs/ux/UX_REDESIGN_PLAN.md, step 3). Shown by
// StudentDashboard when the design switch is 'spark'; it gets the same data the classic dashboard loads.
import React from 'react';
import { Activity, ArrowRight, BookOpen, CheckCircle2, ClipboardCheck, Clock, MessageSquare, Play, Target, Trophy } from 'lucide-react';
import { KpiCard, SparkBadge, SparkCard, SparkProgress } from '../../components/spark/Cards';
import { averageProgress, newestFirst, scoreSummary } from '../../components/spark/studentHomeStats';

export interface SparkDueItem {
  id: string; title: string; subject?: string; status: string; dueDate?: string; duration?: number;
  questionsCount?: number; kind?: 'assessment' | 'assignment';
}

export interface StudentHomeSparkProps {
  firstName: string;
  classes: { id: string; name: string }[];
  currentClass: string;
  onChooseClass: (id: string) => void;
  resume: null | {
    courseId: string; courseTitle: string; lessonTitle: string; lessonNumber?: number; lessonCount?: number; progress: number;
  };
  courses: { id: string; instanceId?: string; title: string; subject: string; progressPct: number; lessonsCount: number; completedLessons: number }[];
  dueSoon: SparkDueItem[];
  results: { id: string; assessmentTitle: string; score?: number; date?: string }[];
  week: { key: string; count: number }[];
  achievementsUnlocked: number;
  onOpenCourse: (courseId?: string) => void;
  onNavigate: (page: string) => void;
  onStartAssessment: (id: string) => void;
  onOpenTutor?: () => void;
  /** The proactive cards (next steps, errors to work on), shown as they are. */
  extras?: React.ReactNode;
}

const shortDate = (date?: string) => {
  if (!date) return '';
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const scoreTone = (s: number): 'success' | 'warning' | 'danger' => (s >= 80 ? 'success' : s >= 60 ? 'warning' : 'danger');

export const StudentHomeSpark: React.FC<StudentHomeSparkProps> = (p) => {
  const scores = scoreSummary(p.results);
  const avgProgress = averageProgress(p.courses);
  const openNow = p.dueSoon.filter((a) => a.status === 'active' || a.status === 'in-progress').length;
  const weekTotal = p.week.reduce((s, d) => s + d.count, 0);
  const remaining = p.resume && p.resume.lessonCount && p.resume.lessonNumber ? p.resume.lessonCount - p.resume.lessonNumber + 1 : null;

  return (
    <div className="sp-page" data-testid="student-home-spark">
      <div className="sp-ph">
        <div>
          <div className="eyebrow">Home</div>
          <h1>Welcome back, {p.firstName}</h1>
          <p>{openNow ? `${openNow} thing${openNow === 1 ? '' : 's'} to do now.` : p.resume ? 'Pick up where you left off.' : 'Nothing due right now.'}</p>
        </div>
        {p.classes.length > 1 && (
          <div className="act" role="group" aria-label="Choose a class">
            {[{ id: 'all', name: 'All my classes' }, ...p.classes].map((c) => (
              <button key={c.id} type="button" className="sp-chip" aria-pressed={p.currentClass === c.id} onClick={() => p.onChooseClass(c.id)}>{c.name}</button>
            ))}
          </div>
        )}
      </div>

      <div className="sp-grid k4">
        <KpiCard label="My courses" value={p.courses.length} icon={BookOpen}
          note={avgProgress === null ? 'None yet' : `${avgProgress}% done on average`} />
        <KpiCard label="To do now" value={openNow} icon={ClipboardCheck} tone={openNow ? 'warn' : 'default'}
          note={openNow ? 'open assessments and assignments' : 'nothing open right now'} />
        <KpiCard label="Average score" value={scores.average === null ? '—' : `${scores.average}%`} icon={Target} trend={scores.trend}
          delta={scores.change === null ? undefined : { label: `${Math.abs(scores.change)} pts`, direction: scores.change > 0 ? 'up' : scores.change < 0 ? 'down' : 'flat', good: scores.change > 0 }}
          note={scores.count ? `last ${scores.count} result${scores.count === 1 ? '' : 's'}` : 'no results yet'} />
        <KpiCard label="This week" value={weekTotal} icon={Activity} trend={weekTotal ? p.week.map((d) => d.count) : undefined}
          note="assessments and tutor sessions" />
      </div>

      <div className="sp-grid main">
        <SparkCard>
          {p.resume ? (
            <div className="sp-next" data-tour="sa-resume">
              <span className="eyebrow">Next up · {p.resume.courseTitle}</span>
              <h2>{p.resume.lessonTitle}</h2>
              <span className="sp-muted">
                {p.resume.lessonNumber && p.resume.lessonCount ? `Lesson ${p.resume.lessonNumber} of ${p.resume.lessonCount}` : ''}
                {remaining && remaining > 0 ? ` · ${remaining} lesson${remaining === 1 ? '' : 's'} left in this course` : ''}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{ flex: 1 }}><SparkProgress value={p.resume.progress} label={`${p.resume.courseTitle} progress`} /></div>
                <b className="sp-num">{Math.round(p.resume.progress)}%</b>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="sp-btn primary" onClick={() => p.onOpenCourse(p.resume!.courseId)}><Play size={16} /> Resume</button>
                <button type="button" className="sp-btn secondary" onClick={() => p.onNavigate('courses')}>All my courses</button>
              </div>
            </div>
          ) : (
            <div className="sp-next">
              <span className="eyebrow">Next up</span>
              <h2>You're not in a course yet</h2>
              <span className="sp-muted">When your school adds you to a course, it shows up here.</span>
            </div>
          )}
        </SparkCard>
        <div className="sp-card sp-tutor sp-card-b">
          <span className="who"><MessageSquare size={14} /> AI tutor</span>
          <h3>Stuck on something?</h3>
          <span className="sp-muted">Ask the tutor. It uses your course material and your last answers.</span>
          <div><button type="button" className="sp-btn primary" onClick={() => (p.onOpenTutor ? p.onOpenTutor() : p.onOpenCourse())}>Ask the tutor <ArrowRight size={16} /></button></div>
        </div>
      </div>

      <div className="sp-grid two">
        <SparkCard title="Due soon" aside={p.dueSoon.length ? <SparkBadge tone="warning">{p.dueSoon.length}</SparkBadge> : undefined}>
          {p.dueSoon.length === 0 ? <p className="sp-empty">Nothing due right now. Nice work.</p> : (
            <ul className="sp-list">
              {p.dueSoon.map((a) => {
                const open = a.status === 'active' || a.status === 'in-progress';
                const due = shortDate(a.dueDate);
                const meta = [a.subject, a.questionsCount ? `${a.questionsCount} questions` : null, a.duration ? `${a.duration} min` : null].filter(Boolean).join(' · ');
                return (
                  <li key={a.id}>
                    <span className="sp-ico" style={{ width: 32, height: 32 }}><ClipboardCheck size={16} /></span>
                    <div className="grow">
                      <div className="t">{a.title}</div>
                      <div className="s">{[meta, open ? (due ? `Due ${due}` : '') : (due ? `Opens ${due}` : 'Not open yet')].filter(Boolean).join(' · ')}</div>
                    </div>
                    {open ? (
                      <button type="button" className="sp-btn secondary sm" onClick={() => (a.kind === 'assignment' ? p.onNavigate('assignments-student') : p.onStartAssessment(a.id))}>
                        {a.kind === 'assignment' ? 'Open' : 'Start'}
                      </button>
                    ) : <SparkBadge><Clock size={12} /> Later</SparkBadge>}
                  </li>
                );
              })}
            </ul>
          )}
        </SparkCard>
        <SparkCard title="Recent results" aside={p.results.length ? <button type="button" className="sp-btn ghost sm" onClick={() => p.onNavigate('results')}>See all</button> : undefined}>
          {p.results.length === 0 ? <p className="sp-empty">No results yet. Finished assessments show up here.</p> : (
            <ul className="sp-list">
              {newestFirst(p.results).slice(0, 4).map((r) => (
                <li key={r.id}>
                  <span className="sp-ico" style={{ width: 32, height: 32 }}><CheckCircle2 size={16} /></span>
                  <div className="grow"><div className="t">{r.assessmentTitle}</div>{shortDate(r.date) && <div className="s">{shortDate(r.date)}</div>}</div>
                  {typeof r.score === 'number' ? <SparkBadge tone={scoreTone(r.score)}><span className="sp-num">{Math.round(r.score)}%</span></SparkBadge> : <SparkBadge>Pending</SparkBadge>}
                </li>
              ))}
            </ul>
          )}
          {p.achievementsUnlocked > 0 && (
            <p className="sp-muted" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '12px 0 0' }}>
              <Trophy size={14} /> {p.achievementsUnlocked} badge{p.achievementsUnlocked === 1 ? '' : 's'} earned
            </p>
          )}
        </SparkCard>
      </div>

      {p.extras}
    </div>
  );
};
