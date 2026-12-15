// The teacher's "Today" in the Enara Spark design (docs/ux/UX_REDESIGN_PLAN.md, step 4). Shown by
// TeachingDashboard when the design switch is 'spark'; same teaching overview, same class drill-down.
import React from 'react';
import { AlertTriangle, ArrowRight, CalendarClock, ClipboardCheck, ListChecks, UserX, Users } from 'lucide-react';
import { KpiCard, SparkBadge, SparkCard } from '../../components/spark/Cards';
import { teacherToday, type TeachingOverview } from '../../components/spark/teacherTodayStats';
import { formatWhen } from '../../services/uiFormat';

const when = (d?: string | null) => (d ? formatWhen(d, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '');
const day = (d?: string | null) => (d ? formatWhen(d, { day: 'numeric', month: 'short' }) : '');
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

export const TeacherTodaySpark: React.FC<{
  firstName?: string;
  overview: TeachingOverview;
  /** The live / demo data picker, as on the classic dashboard. */
  selector: React.ReactNode;
  onOpenClass: (classId: string) => void;
  onNavigate?: (page: string) => void;
  actionLabel: (action: string) => string;
}> = ({ firstName, overview, selector, onOpenClass, onNavigate, actionLabel }) => {
  const t = teacherToday(overview);
  const go = (page: string) => onNavigate?.(page);
  const headline = t.needsYou
    ? `${plural(t.needsYou, 'thing')} only you can unblock.`
    : t.awaitingReview ? `${plural(t.awaitingReview, 'submission')} waiting for review.` : 'Nothing is waiting for you.';

  return (
    <div className="sp-page p-4 sm:p-8" data-testid="teacher-today-spark">
      <div className="sp-ph">
        <div>
          <div className="eyebrow">Today</div>
          <h1>{firstName ? `Good to see you, ${firstName}` : 'Today'}</h1>
          <p>{headline}{overview.note ? ` ${overview.note}` : ''}</p>
        </div>
        <div className="act">{selector}</div>
      </div>

      <div className="sp-grid k4">
        <KpiCard label="Needs you" value={t.needsYou} icon={AlertTriangle} tone={t.needsYou ? 'warn' : 'default'}
          note={`${plural(t.graderStopped, 'grader stop')} · ${plural(t.reviewRequests, 'review request')}`} />
        <KpiCard label="Awaiting review" value={t.awaitingReview} icon={ListChecks}
          note={t.oldestWaitingHours == null ? 'none waiting' : `oldest waiting ${t.oldestWaitingHours} h`} />
        <KpiCard label="Being graded" value={t.beingGraded} icon={ClipboardCheck} note="by the AI grader now" />
        <KpiCard label="Missing work" value={t.missing} icon={UserX} tone={t.missing ? 'warn' : 'default'}
          note={`across ${plural(t.students, 'student')}`} />
      </div>

      {(t.needsYou > 0 || t.awaitingReview > 0) && onNavigate && (
        <div className="sp-card sp-card-b sp-callout">
          <div className="grow">
            <b>Start with grading.</b>
            <span className="sp-muted"> Grader stops and review requests come first, then the submissions waiting for you.</span>
          </div>
          <button type="button" className="sp-btn primary" onClick={() => go('grading')}>Open grading <ArrowRight size={16} /></button>
        </div>
      )}

      <SparkCard title="Your classes" aside={t.classes.length ? <SparkBadge>{t.classes.length}</SparkBadge> : undefined}>
        {!t.classes.length ? <p className="sp-empty">No classes. Teachers see the classes they teach.</p> : (
          <ul className="sp-list">
            {t.classes.map((c) => (
              <li key={c.id}>
                <span className="sp-ico" style={{ width: 32, height: 32 }}><Users size={16} /></span>
                <div className="grow">
                  <div className="t">{c.courseName}</div>
                  <div className="s">
                    {[plural(c.students ?? 0, 'student'), `${c.activeAssignments ?? 0} open`, c.nextDue ? `next due: ${c.nextDue.title}, ${when(c.nextDue.dueAt)}` : null].filter(Boolean).join(' · ')}
                  </div>
                </div>
                {(c.awaitingReview ?? 0) > 0 && <SparkBadge tone="info">{c.awaitingReview} to review</SparkBadge>}
                {(c.missing ?? 0) > 0 && <SparkBadge tone="danger">{c.missing} missing</SparkBadge>}
                <button type="button" className="sp-btn secondary sm" data-class={c.id} onClick={() => onOpenClass(c.id)}>Open</button>
              </li>
            ))}
          </ul>
        )}
      </SparkCard>

      <div className="sp-grid two">
        <SparkCard title="Due in the next 7 days" aside={overview.upcoming?.length ? <SparkBadge tone="warning">{overview.upcoming.length}</SparkBadge> : undefined}>
          {!overview.upcoming?.length ? <p className="sp-empty">Nothing due.</p> : (
            <ul className="sp-list">
              {overview.upcoming.map((u) => (
                <li key={u.id}>
                  <span className="sp-ico" style={{ width: 32, height: 32 }}><CalendarClock size={16} /></span>
                  <div className="grow"><div className="t">{u.title}</div><div className="s">{when(u.dueAt)}</div></div>
                </li>
              ))}
            </ul>
          )}
        </SparkCard>
        <SparkCard title="Your follow-ups" aside={t.overdueFollowUps ? <SparkBadge tone="danger">{t.overdueFollowUps} overdue</SparkBadge> : undefined}>
          {!overview.followUps?.length ? <p className="sp-empty">None open.</p> : (
            <ul className="sp-list">
              {overview.followUps.map((f) => (
                <li key={f.id}>
                  <div className="grow"><div className="t">{f.studentName}</div><div className="s">{actionLabel(f.action)}{f.dueAt ? ` · ${day(f.dueAt)}` : ''}</div></div>
                  {f.overdue && <SparkBadge tone="danger">Overdue</SparkBadge>}
                </li>
              ))}
            </ul>
          )}
        </SparkCard>
      </div>
    </div>
  );
};
