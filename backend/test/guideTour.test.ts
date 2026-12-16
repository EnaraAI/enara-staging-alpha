import { readFileSync } from 'fs';
import { join } from 'path';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GUIDE_TOUR_EMAILS, GUIDE_TOUR_FLAG, guideTourOn } from '../src/guideTour/gate';
import { buildGuidePlan, fullSeedRunTime, GUIDE_BATCH, GUIDE_CLASSES, GUIDE_SCHOOL, GUIDE_STUDENT_ID, guideUserId } from '../src/maintenance/fullSeed/guidePlan';
import { preparePlan } from '../src/maintenance/fullSeed/run';
import {
  ADMIN_STEPS, FORBIDDEN_TARGETS, GUIDE_EMAILS, guideRoleOf, NOT_IN_TOUR, PAID_ACTIONS, pageOffered, STEPS, STUDENT_STEPS, TEACHER_STEPS, type GuideRole, type Step,
} from '../../frontend/components/guideTour/steps';
import { SCHOOL_ADMIN_PAGES } from '../../frontend/services/roleRouting';
import { studentSections } from '../../frontend/components/spark/studentNav';
import { teacherSections } from '../../frontend/components/spark/teacherNav';
import { adminSections } from '../../frontend/components/spark/adminNav';

// Guide accounts' guided tour (docs/lms/GUIDE_TOUR.md): the gate GET /api/guide-tour says "on" only for the three guide accounts and
// only while LMS_GUIDE_TOUR=true; the steps cover every page of each role's real menu, in Arabic and English, and never press or
// point at anything they must not; the guide seed writes the three accounts into the full-seed school, idempotently.

const { student: STUDENT, teacher: TEACHER, admin: ADMIN } = GUIDE_TOUR_EMAILS;
const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8');

describe('guideTourOn (the gate)', () => {
  it('is on only with the switch "true" and one of the three guide emails', () => {
    const on = { [GUIDE_TOUR_FLAG]: 'true' } as NodeJS.ProcessEnv;
    for (const e of [STUDENT, TEACHER, ADMIN, '  Guide.Admin@School.Enara.App ']) expect(guideTourOn(e, on), e).toBe(true);
    expect(guideTourOn(ADMIN, { [GUIDE_TOUR_FLAG]: ' TRUE ' } as NodeJS.ProcessEnv)).toBe(true);
    for (const other of ['farida.fahmy@school.enara.app', 'shahd.morsy@school.enara.app', 'admin@riyadh.school.enara.app', 'guide.student@school.enara.app.evil.test', 'guide.parent@school.enara.app', '', null, undefined]) {
      expect(guideTourOn(other, on), String(other)).toBe(false);
    }
  });
  it('is off for everyone while the switch is off, unset or not exactly "true"', () => {
    for (const v of [undefined, '', 'false', '1', 'yes', 'on']) {
      const env = (v === undefined ? {} : { [GUIDE_TOUR_FLAG]: v }) as NodeJS.ProcessEnv;
      for (const e of [STUDENT, TEACHER, ADMIN]) expect(guideTourOn(e, env), `${e} ${v}`).toBe(false);
    }
  });
  it('front end and back end list the same three accounts', () => {
    expect({ ...GUIDE_EMAILS }).toEqual({ ...GUIDE_TOUR_EMAILS });
    expect(guideRoleOf(STUDENT)).toBe('student');
    expect(guideRoleOf(` ${TEACHER.toUpperCase()} `)).toBe('teacher');
    expect(guideRoleOf(ADMIN)).toBe('admin');
    expect(guideRoleOf('farida.fahmy@school.enara.app')).toBeNull();
    expect(guideRoleOf(null)).toBeNull();
  });
  it('the switch is set on lms-test and in the E2E stack', () => {
    const flags = JSON.parse(read('deploy/lms-test.flags.json'));
    expect(flags.features.some((f: { flags: Record<string, string> }) => f.flags[GUIDE_TOUR_FLAG] === 'true')).toBe(true);
    expect(read('e2e/docker-compose.yml')).toMatch(/LMS_GUIDE_TOUR: "true"/);
  });
});

describe('GET /api/guide-tour', () => {
  let mongo: MongoMemoryServer;
  let app: ReturnType<typeof import('../src/app').createApp>;
  const auth: Record<string, string> = {};

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
      AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false', ANTHROPIC_API_KEY: '', CRON_SECRET: 'test-cron-secret-32-characters-min',
      API_RATE_LIMIT_MAX: '100000',
    });
    (await import('../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    const { User } = await import('../src/models/User');
    const { signAccessToken } = await import('../src/auth/jwt');
    const people: [string, string, string, Record<string, string>][] = [
      ['student', STUDENT, 'student', { institutionId: 'SCH-NVIS', studentId: GUIDE_STUDENT_ID }],
      ['teacher', TEACHER, 'teacher', { institutionId: 'SCH-NVIS' }],
      ['admin', ADMIN, 'admin', { institutionId: 'SCH-NVIS' }],
      ['otherTeacher', 'shahd.morsy@school.enara.app', 'teacher', { institutionId: 'SCH-NVIS' }],
      ['otherStudent', 'farida.fahmy@school.enara.app', 'student', { institutionId: 'SCH-NVIS', studentId: 'STU-NVIS-002' }],
      ['saudiAdmin', 'admin@riyadh.school.enara.app', 'admin', { institutionId: 'SA-RIYADH-DEMO' }],
    ];
    for (const [key, email, role, extra] of people) {
      const u = await User.create({ email, password: 'x', role, name: key, status: 'active', ...extra });
      auth[key] = `Bearer ${signAccessToken({ id: u._id.toString(), email: u.email, role: u.role, institutionId: u.institutionId, studentId: u.studentId } as never)}`;
    }
    app = (await import('../src/app')).createApp();
  }, 120_000);

  afterEach(() => { delete process.env[GUIDE_TOUR_FLAG]; });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  const get = (who?: string) => {
    const q = request(app).get('/api/guide-tour');
    return who ? q.set('Authorization', auth[who]) : q;
  };

  it('no session: 401', async () => {
    process.env[GUIDE_TOUR_FLAG] = 'true';
    expect((await get()).status).toBe(401);
  });

  it('switch on: on for the three guide accounts only; never cached', async () => {
    process.env[GUIDE_TOUR_FLAG] = 'true';
    for (const who of ['student', 'teacher', 'admin']) {
      const res = await get(who);
      expect(res.status, who).toBe(200);
      expect(res.body, who).toEqual({ on: true });
      expect(res.headers['cache-control'], who).toBe('no-store');
    }
    for (const who of ['otherTeacher', 'otherStudent', 'saudiAdmin']) expect((await get(who)).body, who).toEqual({ on: false });
  });

  it('switch off: off for everyone, the guide accounts included', async () => {
    for (const v of [undefined, 'false']) {
      if (v === undefined) delete process.env[GUIDE_TOUR_FLAG]; else process.env[GUIDE_TOUR_FLAG] = v;
      for (const who of ['student', 'teacher', 'admin', 'otherTeacher']) expect((await get(who)).body, `${who} ${v}`).toEqual({ on: false });
    }
  });
});

// ---------- the role menus, read from the app itself, so a page added later without a step fails here
function staffMenu(): { id: string; adminOnly: boolean }[] {
  const src = read('frontend/components/Layout.tsx');
  const block = src.slice(src.indexOf('const adminMenuItems = ['), src.indexOf('const enaraMenuItems = ['));
  return block.split('\n').flatMap((line) => {
    const m = /\{ id: '([a-z-]+)'/.exec(line);
    return m ? [{ id: m[1], adminOnly: /workspaceAdminOnly: true/.test(line) }] : [];
  });
}
const MENUS: Record<GuideRole, string[]> = {
  admin: staffMenu().map((m) => m.id),
  teacher: staffMenu().filter((m) => !m.adminOnly && !(SCHOOL_ADMIN_PAGES as readonly string[]).includes(m.id)).map((m) => m.id),
  student: (() => {
    const line = read('frontend/App.tsx').split('\n').find((l) => l.includes('const studentTabs'))!;
    return [...line.matchAll(/\['([a-z-]+)', '/g)].map((m) => m[1]);
  })(),
};
const pagesOf = (steps: Step[]) => new Set(steps.map((s) => s.page));

describe('the tour steps', () => {
  it('reads real menus (a sanity check of the parsing)', () => {
    expect(MENUS.admin.length).toBeGreaterThan(25);
    expect(MENUS.admin).toEqual(expect.arrayContaining(['dashboard', 'people', 'grading', 'lms', 'exam-integrity', 'saudi']));
    expect(MENUS.teacher).toEqual(expect.arrayContaining(['teaching', 'grading', 'question-bank', 'class-assignments', 'assessment-builder']));
    expect(MENUS.teacher).not.toContain('dashboard');
    expect(MENUS.teacher).not.toContain('people');
    expect(MENUS.student).toEqual(['dashboard', 'courses', 'progress', 'assignments-student', 'study-plan', 'assessments', 'results']);
  });

  for (const role of ['student', 'teacher', 'admin'] as GuideRole[]) {
    it(`${role}: every page of the menu has a step (or a written reason it has none)`, () => {
      const covered = pagesOf(STEPS[role]);
      const missing = MENUS[role].filter((p) => !covered.has(p) && !NOT_IN_TOUR[role][p]);
      expect(missing, `${role} menu pages without a step`).toEqual([]);
      // Every page a step opens is in that role's menu (Next never sends anyone to a page they cannot open).
      expect([...covered].filter((p) => !MENUS[role].includes(p)), `${role} steps outside the menu`).toEqual([]);
      for (const p of Object.keys(NOT_IN_TOUR[role])) expect(MENUS[role], p).toContain(p);
    });
  }

  it('the Enara Spark menus offer nothing the steps miss', () => {
    const tabs = (sections: { tabs: { page: string }[] }[]) => sections.flatMap((s) => s.tabs.map((t) => t.page));
    const asMenu = (ids: string[]) => ids.map((id) => ({ id, label: id }));
    for (const p of tabs(teacherSections(asMenu(MENUS.teacher)))) expect(pagesOf(TEACHER_STEPS).has(p) || !!NOT_IN_TOUR.teacher[p], `teacher ${p}`).toBe(true);
    for (const p of tabs(adminSections(asMenu(MENUS.admin)))) expect(pagesOf(ADMIN_STEPS).has(p) || !!NOT_IN_TOUR.admin[p], `admin ${p}`).toBe(true);
    for (const p of tabs(studentSections({ progress: true, assignments: true, studyPlan: true, oldAssessments: true }))) expect(pagesOf(STUDENT_STEPS).has(p) || !!NOT_IN_TOUR.student[p], `student ${p}`).toBe(true);
  });

  it('the student tour covers the tutor, the live lesson, Visualize, Explanation and the account; the teacher marking, flags and Ask Enara; the admin Moodle', () => {
    const ids = (s: Step[]) => s.map((x) => x.id);
    expect(ids(STUDENT_STEPS)).toEqual(expect.arrayContaining(['s-tutor', 's-live', 's-visualize', 's-explain', 's-account', 's-end']));
    expect(ids(TEACHER_STEPS)).toEqual(expect.arrayContaining(['t-grading', 't-exam-integrity', 't-class-assignments', 't-ai-draft', 't-ai-chat', 't-question-bank']));
    expect(ids(ADMIN_STEPS)).toEqual(expect.arrayContaining(['a-lms', 'a-lms-status', 'a-people', 'a-assistant']));
  });

  it('Arabic and English: every step has both, one language each; the counts match', () => {
    for (const role of ['student', 'teacher', 'admin'] as GuideRole[]) {
      const steps = STEPS[role];
      expect(steps.filter((s) => s.ar.trim()).length, role).toBe(steps.length);
      expect(steps.filter((s) => s.en.trim()).length, role).toBe(steps.length);
      for (const s of steps) {
        expect(/[؀-ۿ]/.test(s.ar), `${s.id} ar`).toBe(true);
        expect(/[؀-ۿ]/.test(s.en.replace(/ع/g, '')), `${s.id} en has no Arabic`).toBe(false);
        expect(/[A-Za-z]{3,}/.test(s.en), `${s.id} en`).toBe(true);
      }
    }
  });

  it('ids are unique and every step names a page', () => {
    const all = [...STUDENT_STEPS, ...TEACHER_STEPS, ...ADMIN_STEPS];
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    for (const s of all) expect(s.page, s.id).toMatch(/^[a-z-]+$/);
  });

  it('never points at a forbidden button; a paid action only in a "look only" bubble', () => {
    for (const s of [...STUDENT_STEPS, ...TEACHER_STEPS, ...ADMIN_STEPS]) {
      for (const t of s.targets ?? []) {
        for (const bad of FORBIDDEN_TARGETS) expect(bad.test(t.sel), `${s.id}: ${t.sel} matches ${bad}`).toBe(false);
        if (PAID_ACTIONS.some((r) => r.test(t.sel))) expect(s.warn, `${s.id} points at the paid action ${t.sel} without "look only"`).toBe(true);
      }
    }
  });

  it('the tour presses nothing: no click() and no form submit in its code', () => {
    const code = read('frontend/components/guideTour/GuideTour.tsx') + read('frontend/components/guideTour/steps.ts');
    expect(code).not.toMatch(/\.click\(/);
    expect(code).not.toMatch(/\.submit\(|requestSubmit/);
    expect(code).not.toMatch(/apiRequest<[^>]*>\('(POST|PUT|PATCH|DELETE)'/);
  });

  it('a page the menu does not offer is passed over (only once the app has said its menu)', () => {
    expect(pageOffered('lms', 'dashboard people grading')).toBe(false);
    expect(pageOffered('grading', 'dashboard people grading')).toBe(true);
    expect(pageOffered('lms', '')).toBe(true);
    expect(pageOffered('lms', null)).toBe(true);
  });
});

describe('the guide seed plan', () => {
  const RUN = new Date('2026-12-01T09:00:00Z');
  const plan = buildGuidePlan(RUN);
  const docsOf = (m: string) => plan.docs.filter((d) => d.model === m).map((d) => d.doc as Record<string, any>);

  it('three accounts in the full-seed school, no passwords, the product tour done', () => {
    const users = docsOf('User');
    expect(users.map((u) => [u.email, u.role])).toEqual([[STUDENT, 'student'], [TEACHER, 'teacher'], [ADMIN, 'admin']]);
    for (const u of users) {
      expect(u.institutionId).toBe(GUIDE_SCHOOL.id);
      expect(u.password).toBeUndefined();
      expect(u.tourCompletedAt).toBeInstanceOf(Date);
    }
    expect(users[0].studentId).toBe(GUIDE_STUDENT_ID);
    expect(String(users[1]._id)).toBe(guideUserId('teacher'));
    expect(docsOf('Student')).toMatchObject([{ id: GUIDE_STUDENT_ID, batchId: 'GRP-NVIS-G7A', uiMode: 'standard', email: STUDENT }]);
    expect(docsOf('ClassEnrollment')).toMatchObject([{ studentId: GUIDE_STUDENT_ID, scope: 'group', targetId: 'GRP-NVIS-G7A', status: 'active' }]);
    expect(GUIDE_CLASSES.every((c) => c.startsWith('CLS-NVIS-G7A-'))).toBe(true);
  });

  it('the student has a classmate\'s 8 weeks under their own ids, and nothing of that classmate is left', () => {
    for (const m of ['LessonProgress', 'AssessmentAttempt', 'GradeLedgerEntry', 'StudentObjectiveMastery', 'TutorSession', 'TutorMessage', 'StudyHabitDaily', 'LearnerProfile']) expect(docsOf(m).length, m).toBeGreaterThan(0);
    const text = JSON.stringify(plan.docs);
    expect(text.toLowerCase()).not.toContain(plan.source.studentId.toLowerCase());
    expect(docsOf('AssessmentAttempt').every((a) => a.studentId === GUIDE_STUDENT_ID && String(a.assignmentId).startsWith('ASG-CLS-NVIS-G7A-'))).toBe(true);
    expect(docsOf('AssessmentAttempt').some((a) => a.gradingStatus === 'released')).toBe(true);
    // No parent, no link code, nothing of the school itself.
    for (const m of ['ParentLearnerLink', 'ParentLinkCode', 'ParentProfile', 'Institution', 'CourseInstance', 'Assignment', 'Batch']) expect(docsOf(m), m).toEqual([]);
  });

  it('passes the seed validation, is the same on a re-run, and keeps every unique key apart from the full seed\'s', () => {
    expect(preparePlan(RUN, 'x'.repeat(60), undefined, plan).problems).toEqual([]);
    expect(JSON.stringify(buildGuidePlan(RUN))).toBe(JSON.stringify(plan));
    const ids = plan.docs.map((d) => String(d.doc._id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of ['LearningEvent', 'GradeLedgerEntry', 'AssessmentAttempt', 'TutorSession', 'TutorMessage', 'UsageLedger', 'ReviewItem', 'ErrorToWorkOn']) {
      for (const d of docsOf(m)) expect(String(d.id ?? d.sessionId), m).toMatch(/GUIDE|guide/);
    }
    for (const d of docsOf('UsageLedger')) expect(d.operationKey).toMatch(/-guide$/);
  });

  it('lines up with the full seed in the database: its run time from the school\'s creation date', () => {
    const created = new Date(RUN.getTime() - GUIDE_SCHOOL.createdDaysAgo * 86_400_000);
    expect(fullSeedRunTime(created).toISOString()).toBe(RUN.toISOString());
  });
});

describe('the guide seed run, ensure and remove (in-memory MongoDB)', () => {
  let mongo: MongoMemoryServer;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
  }, 120_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  it('refuses without the school (and writes nothing); with school: true writes it once, then the accounts; re-runs are idempotent; remove takes back exactly its part', async () => {
    const run = await import('../src/maintenance/fullSeed/run');
    const env = { SEED_USER_PASSWORD: 'guide-seed-password-1' } as NodeJS.ProcessEnv;
    await expect(run.runGuideSeed(undefined, {}, new Date(), env)).rejects.toThrow(/full seed first/);
    expect(await mongoose.connection.collection('users').countDocuments()).toBe(0);
    const ensureRefused = await run.ensureGuideSeed(new Date(), env).catch((e) => e);
    expect(ensureRefused).toBeInstanceOf(run.SeedRefused);

    const first = await run.runGuideSeed(undefined, { withSchool: true }, new Date(), env);
    expect(first.schoolWritten).toBeGreaterThan(5000);
    expect(first.teacherClasses).toBe(3);
    expect(first.users.map((u) => u.email)).toEqual([STUDENT, TEACHER, ADMIN]);
    const users = mongoose.connection.collection('users');
    const before = await users.countDocuments();
    const classes = await mongoose.connection.collection('courseinstances').find({ id: { $in: [...GUIDE_CLASSES] } }).toArray();
    expect(classes.every((c) => c.instructorIds.includes(guideUserId('teacher')))).toBe(true);

    // Again: nothing new; the school is not written again; ensure only re-checks the teacher's classes.
    const again = await run.runGuideSeed(undefined, { withSchool: true }, new Date(), env);
    expect(again.schoolWritten).toBe(0);
    expect(await users.countDocuments()).toBe(before);
    const ensured = await run.ensureGuideSeed(new Date(), env);
    expect(ensured).toMatchObject({ batch: GUIDE_BATCH, ran: false, teacherClasses: 3 });
    const after = await mongoose.connection.collection('courseinstances').find({ id: { $in: [...GUIDE_CLASSES] } }).toArray();
    expect(after.every((c) => c.instructorIds.filter((x: string) => x === guideUserId('teacher')).length === 1)).toBe(true);

    // The password is the seed password (bcrypt), and the password sync sees the three accounts as seed accounts.
    const bcrypt = await import('bcryptjs');
    const admin = await users.findOne({ email: ADMIN });
    expect(await bcrypt.compare('guide-seed-password-1', String(admin?.password))).toBe(true);
    const { seedUserFilter } = await import('../src/maintenance/seedPasswordSync');
    const seeded = await users.find(await seedUserFilter()).project({ email: 1 }).toArray();
    expect(seeded.map((u) => u.email)).toEqual(expect.arrayContaining([STUDENT, TEACHER, ADMIN]));

    const removed = await run.removeGuideSeed();
    expect(removed.teacherClasses).toBe(3);
    expect(await users.countDocuments({ email: { $in: [STUDENT, TEACHER, ADMIN] } })).toBe(0);
    expect(await users.countDocuments()).toBe(before - 3);
    expect(await mongoose.connection.collection('institutions').countDocuments({ id: GUIDE_SCHOOL.id })).toBe(1);
    const gone = await mongoose.connection.collection('courseinstances').find({ id: { $in: [...GUIDE_CLASSES] } }).toArray();
    expect(gone.every((c) => !c.instructorIds.includes(guideUserId('teacher')))).toBe(true);
  }, 240_000);
});
