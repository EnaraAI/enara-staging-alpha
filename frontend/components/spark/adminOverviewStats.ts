import { fmtNumber } from '../../services/uiFormat';
// The numbers on the school admin's Spark Overview cards (step 5), from the same analytics overview the
// classic dashboard loads (GET /analytics/overview). Pure so it can be unit-tested; nothing is invented.

export interface WeekRow { weekStart: string; label: string; activeStudents: number; lessonsCompleted: number; assessmentsSubmitted: number; tutorQuestions: number }
export type WeekMetric = Exclude<keyof WeekRow, 'weekStart' | 'label'>;

export interface WeekTrend {
  /** Complete weeks only, oldest → newest (the server's last week is the current, unfinished one). Empty with fewer than 2. */
  trend: number[];
  /** Last complete week minus the week before it, or null without two complete weeks. */
  change: number | null;
}

export function weekTrend(weekly: WeekRow[] | undefined, metric: WeekMetric): WeekTrend {
  const complete = (weekly ?? []).slice(0, -1).map((w) => (Number.isFinite(w[metric]) ? w[metric] : 0));
  const n = complete.length;
  return { trend: n >= 2 ? complete : [], change: n >= 2 ? complete[n - 1] - complete[n - 2] : null };
}

/**
 * A "this week" number (the last 7 days) against the last complete week, so the change shown next to
 * the number always agrees with it. Null without the number or a complete week.
 */
export function changeFromLastWeek(current: number | null | undefined, weekly: WeekRow[] | undefined, metric: WeekMetric): number | null {
  const complete = (weekly ?? []).slice(0, -1);
  const last = complete[complete.length - 1]?.[metric];
  if (current === null || current === undefined || !Number.isFinite(current) || !Number.isFinite(last)) return null;
  return current - (last as number);
}

/** "1 student", "6 students". */
export const studentCount = (n: number) => `${fmtNumber(n)} ${n === 1 ? 'student' : 'students'}`;

export interface RiskCounts { atRiskStudents: number; lowScores: number; inactive: number; overdue: number; notStarted: number }

/** The reasons students need attention, largest first; reasons with nobody in them are left out. */
export function attentionList(risk: RiskCounts | undefined, inactiveAfterDays?: number): { key: keyof RiskCounts; label: string; count: number }[] {
  if (!risk) return [];
  const rows: { key: keyof RiskCounts; label: string; count: number }[] = [
    { key: 'lowScores', label: 'Low scores', count: risk.lowScores },
    { key: 'inactive', label: inactiveAfterDays ? `No activity for ${inactiveAfterDays}+ days` : 'Inactive', count: risk.inactive },
    { key: 'overdue', label: 'Overdue work', count: risk.overdue },
    { key: 'notStarted', label: 'Not started yet', count: risk.notStarted },
  ];
  return rows.filter((r) => Number.isFinite(r.count) && r.count > 0).sort((a, b) => b.count - a.count);
}

/** Courses with the most students at risk first, then by name. */
export function coursesByRisk<T extends { courseName: string; atRiskStudents: number }>(courses: T[] | undefined): T[] {
  return [...(courses ?? [])].sort((a, b) => b.atRiskStudents - a.atRiskStudents || a.courseName.localeCompare(b.courseName));
}
