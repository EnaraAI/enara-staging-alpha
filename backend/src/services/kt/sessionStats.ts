// Knowledge tracing gate 2 (step 0): the shape of real tutor sessions, for the simulation's schedule. READ-ONLY: counts and
// medians only, no ids, names or text. Learners are live students (seeded demo data left out); sessions need at least one learner
// message. Window: the last `days` days (default 90).
import { Student } from '../../models/Student';
import { TutorMessage } from '../../models/TutorMessage';

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export async function tutorSessionStats(opts: { days?: number } = {}) {
  const days = Math.min(365, Math.max(1, Math.floor(opts.days ?? 90)));
  const since = new Date(Date.now() - days * 86_400_000);
  const live = new Set((await Student.find({ origin: { $ne: 'demo_seed' } }).select('id').lean()).map((s) => s.id));
  const rows = await TutorMessage.aggregate<{ _id: string; studentId: string; ai: number; user: number; first: Date; last: Date }>([
    { $match: { timestamp: { $gte: since } } },
    { $group: { _id: '$sessionId', studentId: { $first: '$studentId' }, ai: { $sum: { $cond: [{ $eq: ['$role', 'ai'] }, 1, 0] } }, user: { $sum: { $cond: [{ $eq: ['$role', 'user'] }, 1, 0] } }, first: { $min: '$timestamp' }, last: { $max: '$timestamp' } } },
  ]).allowDiskUse(true);
  const sessions = rows.filter((r) => r.user > 0 && r.studentId && live.has(r.studentId));
  const byLearner = new Map<string, Date[]>();
  for (const s of sessions) byLearner.set(s.studentId, [...(byLearner.get(s.studentId) ?? []), new Date(s.first)]);
  const gaps: number[] = [];
  const perWeek: number[] = [];
  for (const starts of byLearner.values()) {
    const sorted = starts.sort((a, b) => a.getTime() - b.getTime());
    for (let i = 1; i < sorted.length; i += 1) gaps.push((sorted[i].getTime() - sorted[i - 1].getTime()) / 86_400_000);
    const spanWeeks = Math.max(1, (sorted[sorted.length - 1].getTime() - sorted[0].getTime()) / (7 * 86_400_000));
    perWeek.push(sorted.length / spanWeeks);
  }
  const r1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);
  return {
    windowDays: days,
    sessions: sessions.length,
    learners: byLearner.size,
    learnersWithTwoOrMoreSessions: [...byLearner.values()].filter((x) => x.length >= 2).length,
    medianTutorTurnsPerSession: r1(median(sessions.map((s) => s.ai))),
    medianLearnerMessagesPerSession: r1(median(sessions.map((s) => s.user))),
    medianSessionMinutes: r1(median(sessions.map((s) => (new Date(s.last).getTime() - new Date(s.first).getTime()) / 60_000))),
    medianSessionsPerWeek: r1(median(perWeek)),
    medianDaysBetweenSessions: r1(median(gaps)),
    /** The plan's rule: with fewer than 30 real sessions, the fallback schedule is used (10 turns, 3 a week, 30 days). */
    enoughData: sessions.length >= 30 && byLearner.size >= 5,
  };
}
