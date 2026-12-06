import { describe, expect, it } from 'vitest';
import { buildWaadPlan, WAAD_BATCH, WAAD_EMAIL_DOMAIN, WAAD_GROUPS, WAAD_SCHOOL_ID, WAAD_SUBJECTS } from '../src/maintenance/fullSeed/waadPlan';
import { preparePlan } from '../src/maintenance/fullSeed/run';

// The Waad Academy demo school (waad-v1; owner "go", 6 Dec 2026): every role, KG to grade 12, the school's logo in its settings,
// eight weeks of attendance, released tests, parents linked to their children. Passwords: the server's SEED_USER_PASSWORD only.
const NOW = new Date('2026-12-06T10:00:00Z');
const plan = buildWaadPlan(NOW);
const docsOf = (m: string) => plan.docs.filter((d) => d.model === m).map((d) => d.doc as Record<string, any>);

describe('the Waad plan', () => {
  it('one school with its logo, Riyadh time, every role, no passwords', () => {
    expect(WAAD_BATCH).toBe('waad-v2');
    const [inst] = docsOf('Institution');
    expect(inst).toMatchObject({ id: WAAD_SCHOOL_ID, timeZone: 'Asia/Riyadh', country: 'SA' });
    expect(inst.saPack.logoDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(inst.saPack.logoDataUrl.length).toBeLessThan(200_000);
    const users = docsOf('User');
    const roles = (r: string) => users.filter((u) => u.role === r).length;
    expect(roles('admin')).toBe(1); expect(roles('academic_manager')).toBe(2); expect(roles('teacher')).toBe(6);
    expect(roles('student')).toBe(30); expect(roles('parent')).toBe(15);
    expect(users.every((u) => u.email.endsWith(`@${WAAD_EMAIL_DOMAIN}`) && u.password === undefined)).toBe(true);
    expect(new Set(users.map((u) => u.email)).size).toBe(users.length);
  });

  it('kids mode for KG2 and grade 2, eight weeks of attendance, released tests, parents linked', () => {
    const kids = docsOf('Student').filter((s) => s.uiMode === 'kids');
    expect(kids).toHaveLength(8);
    const att = docsOf('SchoolDailyAttendance');
    expect(new Set(att.map((a) => a.date)).size).toBe(40);
    expect(docsOf('AssessmentAttempt').filter((a) => !String(a.assignmentId).endsWith('-P')).every((a) => a.gradingStatus === 'released')).toBe(true);
    const links = docsOf('ParentLearnerLink');
    expect(links.filter((l) => l.status === 'active').length).toBe(links.length - 1);
  });

  it('passes the seed validation (nothing invalid) and is the same on a re-run', () => {
    const { problems } = preparePlan(NOW, 'x'.repeat(60), undefined, plan);
    expect(problems).toEqual([]);
    expect(buildWaadPlan(NOW).docs.map((d) => d.doc._id)).toEqual(plan.docs.map((d) => d.doc._id));
  });
});

describe('waad-v2: this week is alive', () => {
  it('every learner completed lessons; most were active and asked the tutor in the last 7 days', () => {
    const weekAgo = NOW.getTime() - 7 * 86_400_000;
    const lessons = docsOf('LessonProgress');
    const students = docsOf('Student').map((s) => s.id);
    expect(students.every((id) => lessons.some((l) => l.studentId === id))).toBe(true);
    const recentLearners = new Set([...lessons.filter((l) => +new Date(l.completedAt) >= weekAgo).map((l) => l.studentId), ...docsOf('TutorMessage').filter((m) => m.role === 'user' && +new Date(m.timestamp) >= weekAgo).map((m) => m.studentId)]);
    expect(recentLearners.size).toBeGreaterThanOrEqual(24);
    expect(docsOf('TutorMessage').filter((m) => m.role === 'user' && +new Date(m.timestamp) >= weekAgo).length).toBeGreaterThan(20);
    expect([...lessons, ...docsOf('TutorMessage')].every((d) => +new Date(d.completedAt ?? d.timestamp) <= NOW.getTime())).toBe(true);
  });
});

describe('waad-v2: every grade has its own lessons; the teacher, governance and parent panels have data for this week', () => {
  it('KG and grade 2 get early-years courses, grades 10-12 secondary ones; nobody shares the grade-7 lessons', () => {
    const lessonsOf = (k: string) => WAAD_SUBJECTS.find((s) => s.key === k)!.lessons;
    const g7 = new Set(WAAD_GROUPS.find((g) => g.key === 'G7US')!.subjects.flatMap(lessonsOf));
    for (const g of WAAD_GROUPS.filter((x) => x.key !== 'G7US')) for (const k of g.subjects) expect(lessonsOf(k).some((l) => g7.has(l))).toBe(false);
    expect(lessonsOf(WAAD_GROUPS.find((g) => g.key === 'KG2')!.subjects[0])).toContain('Letters and sounds');
    // Lesson events and tutor chats are on the learner's own classes.
    const group = new Map(docsOf('ClassEnrollment').map((e) => [e.studentId, String(e.targetId).replace('GRP-WA-', '')]));
    const subjectsOf = (id: string) => WAAD_GROUPS.find((g) => g.key === group.get(id))!.subjects as string[];
    for (const ev of docsOf('LearningEvent').filter((e) => e.type === 'lesson_completed')) expect(subjectsOf(ev.studentId)).toContain(ev.refs.courseId);
    for (const t of docsOf('TutorSession')) expect(t.classId).toBe(`CLS-WA-${group.get(t.studentId)}-${t.courseId}`);
  });

  it('teachers: open assignments due within 7 days, answers awaiting review, follow-ups', () => {
    const open = docsOf('Assignment').filter((a) => a.state === 'published' && +a.dueAt > NOW.getTime() && +a.dueAt <= NOW.getTime() + 7 * 86_400_000);
    expect(open.length).toBeGreaterThanOrEqual(10);
    expect(docsOf('AssessmentAttempt').filter((a) => a.gradingStatus === 'needs_review').length).toBeGreaterThan(10);
    const fu = docsOf('LearningIntervention').filter((f) => f.status === 'assigned');
    expect(fu.length).toBeGreaterThan(10);
    expect(fu.every((f) => f.ownerId)).toBe(true);
    expect(docsOf('LearningIntervention').filter((f) => f.status === 'completed' && f.outcome?.improved).length).toBeGreaterThan(3);
  });

  it('managers: metered tutor sessions in the last 30 days; parents: minutes and lessons this week', () => {
    const ue = docsOf('UsageEvent');
    expect(ue.length).toBe(docsOf('TutorSession').length);
    expect(ue.filter((u) => +u.timestamp >= NOW.getTime() - 30 * 86_400_000 && u.status === 'settled').length).toBeGreaterThan(40);
    expect(ue.every((u) => u.creditsUsed >= 10 && u.creditsUsed <= 40)).toBe(true);
    const credit = docsOf('StudentCredit');
    expect(credit).toHaveLength(30);
    expect(credit.filter((c) => c.usage > 0).length).toBeGreaterThan(25);
    // The parents' week starts on Saturday 5 Dec (Riyadh/Cairo): parent01's children have lessons and tutor time in it.
    const sat = new Date('2026-12-04T21:00:00Z').getTime();
    for (const id of ['STU-WA-001', 'STU-WA-023']) {
      expect(docsOf('LessonProgress').some((l) => l.studentId === id && +l.completedAt >= sat) || docsOf('TutorSession').some((t) => t.studentId === id && +t.createdAt >= sat)).toBe(true);
      expect(docsOf('TutorSession').some((t) => t.studentId === id && +t.createdAt >= sat)).toBe(true);
    }
  });
});

describe('waad-v2: class and school insights have evidence', () => {
  it('every learner has evidence and mastery on every objective of their courses; most took the quick check', () => {
    const ev = docsOf('LearningEvidence'); const mastery = docsOf('StudentObjectiveMastery');
    expect(new Set(ev.map((e) => e.studentId)).size).toBe(30);
    expect(mastery.every((m) => m.masteryStatus !== 'not_assessed' && m.evidenceCount > 0)).toBe(true);
    expect(new Set(mastery.map((m) => m.masteryStatus)).size).toBeGreaterThanOrEqual(3);
    expect(docsOf('MasteryHistory').length).toBe(mastery.length * 2);
    expect(docsOf('DiagnosticSession').filter((d) => d.status === 'completed').length).toBeGreaterThan(60);
    expect(docsOf('StudentMisconception').length).toBeGreaterThan(5);
    expect(ev.filter((e) => +e.occurredAt >= NOW.getTime() - 7 * 86_400_000).length).toBeGreaterThan(100);
  });

  it("the parents' School tab: timetable per class, announcements, notifications for linked parents", () => {
    const [inst] = docsOf('Institution');
    expect(inst.schoolApp.sections).toMatchObject({ timetable: true, announcements: true, attendance: true, notifications: true });
    expect(docsOf('SchoolTimetableEntry')).toHaveLength(WAAD_GROUPS.length * 30);
    expect(docsOf('SchoolAnnouncement').length).toBeGreaterThanOrEqual(4);
    expect(new Set(docsOf('ParentNotification').map((n) => n.parentUserId)).size).toBe(14);
    // Lessons this week (from Saturday) for every child of parent01-03.
    const sat = new Date('2026-12-04T21:00:00Z').getTime();
    for (const id of ['STU-WA-001', 'STU-WA-023', 'STU-WA-007', 'STU-WA-027']) expect(docsOf('LessonProgress').some((l) => l.studentId === id && +l.completedAt >= sat)).toBe(true);
  });
});
