import { describe, expect, it } from 'vitest';
import { buildWaadPlan, WAAD_BATCH, WAAD_EMAIL_DOMAIN, WAAD_SCHOOL_ID } from '../src/maintenance/fullSeed/waadPlan';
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
    expect(docsOf('AssessmentAttempt').every((a) => a.gradingStatus === 'released')).toBe(true);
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
