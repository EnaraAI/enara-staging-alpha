// The numbers on the teacher's Spark "Today" cards (step 4), from the same teaching overview the classic
// dashboard loads (GET /teaching/overview). Pure so it can be unit-tested; nothing is invented: a missing
// number counts as 0, exactly as the classic dashboard shows it.

export interface TeachingClass {
  id: string; courseName: string; students?: number; activeAssignments?: number; awaitingReview?: number; missing?: number;
  nextDue?: { title: string; dueAt: string } | null;
}

export interface TeachingOverview {
  note?: string;
  review?: { exceptions?: number; openAppeals?: number; grading?: number; oldestWaitingHours?: number | null };
  classes: TeachingClass[];
  upcoming?: { id: string; title: string; dueAt: string }[];
  followUps?: { id: string; studentName: string; action: string; dueAt?: string | null; overdue?: boolean }[];
}

export interface TeacherToday {
  /** Grader stops + review requests: the work only the teacher can unblock. */
  needsYou: number;
  graderStopped: number;
  reviewRequests: number;
  beingGraded: number;
  oldestWaitingHours: number | null;
  awaitingReview: number;
  missing: number;
  students: number;
  overdueFollowUps: number;
  /** Classes with the most to do first: awaiting review + missing, then by name. */
  classes: TeachingClass[];
}

const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);

export function teacherToday(o: TeachingOverview): TeacherToday {
  const classes = Array.isArray(o.classes) ? o.classes : [];
  const graderStopped = n(o.review?.exceptions);
  const reviewRequests = n(o.review?.openAppeals);
  const load = (c: TeachingClass) => n(c.awaitingReview) + n(c.missing);
  return {
    needsYou: graderStopped + reviewRequests,
    graderStopped,
    reviewRequests,
    beingGraded: n(o.review?.grading),
    oldestWaitingHours: typeof o.review?.oldestWaitingHours === 'number' ? o.review.oldestWaitingHours : null,
    awaitingReview: classes.reduce((s, c) => s + n(c.awaitingReview), 0),
    missing: classes.reduce((s, c) => s + n(c.missing), 0),
    students: classes.reduce((s, c) => s + n(c.students), 0),
    overdueFollowUps: (o.followUps ?? []).filter((f) => f.overdue).length,
    classes: [...classes].sort((a, b) => load(b) - load(a) || a.courseName.localeCompare(b.courseName)),
  };
}
