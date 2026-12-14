import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './kt/helpers';

// Exam integrity, step 1 (docs/lms/ANTI_CHEAT.md): the per-school switch, the batch checks, the clock correction, the events store
// (once per event, only the student's own open attempt, the school's switch) and the flags store (raise, re-raise keeps the review,
// review). Real local MongoDB, synthetic schools.

type Models = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let M: Models;
const ON = 'EI-SCHOOL-ON';
const OFF = 'EI-SCHOOL-OFF';
const T0 = new Date('2026-12-14T10:00:00Z');

const batch = (over: Record<string, unknown> = {}, events?: unknown[]) => ({
  attemptId: 'ATT-1', device: 'dev-0000-1111', pageId: 'page-aaaa-bbbb', sentAt: T0.getTime() + 60_000,
  events: events ?? [{ type: 'attempt_opened', at: T0.getTime() + 1000, seq: 0 }, { type: 'question_opened', at: T0.getTime() + 2000, seq: 1, questionId: 'q1' }],
  ...over,
});

describe('switch', () => {
  it('is on only for the schools listed', async () => {
    const { examIntegrityOn, examIntegrityOnAnywhere } = await import('../src/examIntegrity/switch');
    const env = { LMS_EXAM_INTEGRITY_SCHOOLS: ' SA-RIYADH-DEMO , X ' } as NodeJS.ProcessEnv;
    expect(examIntegrityOn('SA-RIYADH-DEMO', env)).toBe(true);
    expect(examIntegrityOn('X', env)).toBe(true);
    expect(examIntegrityOn('LT-SCHOOL-A', env)).toBe(false);
    expect(examIntegrityOn(undefined, env)).toBe(false);
    expect(examIntegrityOn('SA-RIYADH-DEMO', {} as NodeJS.ProcessEnv)).toBe(false);
    expect(examIntegrityOnAnywhere({} as NodeJS.ProcessEnv)).toBe(false);
    expect(examIntegrityOnAnywhere(env)).toBe(true);
  });
});

describe('parseBatch', () => {
  it('accepts a well-formed batch and keeps only known fields', async () => {
    const { parseBatch } = await import('../src/examIntegrity/events');
    const b = parseBatch(batch({ framed: true, extra: 'ignored' }, [{ type: 'paste', at: 5, seq: 3, questionId: 'q-2.a', textLength: 120, answer: 'never stored' }]));
    expect(b).toMatchObject({ attemptId: 'ATT-1', framed: true, events: [{ type: 'paste', clientAt: 5, seq: 3, questionId: 'q-2.a', textLength: 120, awayMs: null, answerLength: null }] });
    expect(JSON.stringify(b)).not.toContain('never stored');
  });

  it('refuses anything unexpected (400)', async () => {
    const { parseBatch, MAX_BATCH } = await import('../src/examIntegrity/events');
    const ev = { type: 'attempt_opened', at: 1, seq: 0 };
    const bads: unknown[] = [
      null, [], 'x',
      batch({ attemptId: '' }), batch({ attemptId: { $ne: 1 } }), batch({ device: 'short' }), batch({ device: 'has space here' }), batch({ pageId: undefined }), batch({ sentAt: 'now' }),
      batch({}, []), batch({}, Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ ...ev, seq: i }))),
      batch({}, [{ ...ev, type: 'keystroke' }]), batch({}, [{ ...ev, at: -1 }]), batch({}, [{ ...ev, seq: 1.5 }]),
      batch({}, [{ ...ev, questionId: '<script>' }]), batch({}, [{ ...ev, questionId: 'x'.repeat(81) }]),
      batch({}, [{ ...ev, type: 'paste', textLength: -3 }]), batch({}, [{ ...ev, type: 'page_visible', awayMs: 25 * 3600 * 1000 }]), batch({}, ['x']),
    ];
    for (const b of bads) expect(() => parseBatch(b), JSON.stringify(b)?.slice(0, 80)).toThrow(/invalid/);
  });
});

describe('uaFamily and deviceHash', () => {
  it('keeps a coarse family only, and never the raw device id', async () => {
    const { uaFamily, deviceHash } = await import('../src/examIntegrity/events');
    expect(uaFamily('Mozilla/5.0 (Linux; Android 14; SM-A515F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36')).toBe('Chrome/Android');
    expect(uaFamily('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe('Safari/iOS');
    expect(uaFamily('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0')).toBe('Edge/Windows');
    expect(uaFamily('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_1) Gecko/20100101 Firefox/133.0')).toBe('Firefox/macOS');
    expect(uaFamily(undefined)).toBeNull();
    const h = deviceHash('S1', 'dev-0000-1111');
    expect(h).toMatch(/^[0-9a-f]{32}$/);
    expect(h).not.toContain('dev-0000');
    expect(deviceHash('S2', 'dev-0000-1111')).not.toBe(h); // per school
  });
});

describe('eventDocs (clock and bounds)', () => {
  const attempt = { id: 'ATT-1', studentId: 'S1', institutionId: ON, assessmentId: 'AS-1', assignmentId: 'ASG-1', status: 'in-progress', startedAt: T0 };
  it('moves events onto the server clock by the batch difference; lengths only where they belong', async () => {
    const { parseBatch, eventDocs } = await import('../src/examIntegrity/events');
    // The browser is 5 minutes slow: it says it sent the batch at T0+55 s, the server got it at T0+6 min.
    const now = new Date(T0.getTime() + 6 * 60_000);
    const b = parseBatch(batch({ sentAt: T0.getTime() + 55_000 }, [
      { type: 'question_answered', at: T0.getTime() + 50_000, seq: 0, questionId: 'q1', answerLength: 42, textLength: 9 },
      { type: 'paste', at: T0.getTime() + 51_000, seq: 1, questionId: 'q1', textLength: 300, answerLength: 7 },
    ]));
    const { docs, dropped } = eventDocs(b, attempt, { now, ua: 'Chrome/Android', room: 100 });
    expect(dropped).toBe(0);
    expect(docs[0].at.toISOString()).toBe(new Date(T0.getTime() + 50_000 + 5 * 60_000 + 5_000).toISOString());
    expect(docs[0]).toMatchObject({ kind: 'assignment', assignmentId: 'ASG-1', answerLength: 42, textLength: null, ua: 'Chrome/Android', studentId: 'S1', institutionId: ON });
    expect(docs[1]).toMatchObject({ textLength: 300, answerLength: null });
    expect(docs[0].deviceHash).toMatch(/^[0-9a-f]{32}$/);
  });

  it('drops events before the attempt started or in the future, and beyond the room left', async () => {
    const { parseBatch, eventDocs } = await import('../src/examIntegrity/events');
    const now = new Date(T0.getTime() + 60_000);
    const b = parseBatch(batch({ sentAt: now.getTime() }, [
      { type: 'attempt_opened', at: T0.getTime() - 10 * 60_000, seq: 0 }, // 10 min before the start
      { type: 'attempt_opened', at: now.getTime() + 5 * 60_000, seq: 1 }, // 5 min in the future
      { type: 'question_opened', at: T0.getTime() + 1000, seq: 2, questionId: 'q1' },
      { type: 'question_opened', at: T0.getTime() + 2000, seq: 3, questionId: 'q2' },
    ]));
    expect(eventDocs(b, attempt, { now, room: 100 })).toMatchObject({ dropped: 2, docs: [{ seq: 2 }, { seq: 3 }] });
    expect(eventDocs(b, attempt, { now, room: 1 })).toMatchObject({ dropped: 3, docs: [{ seq: 2 }] });
    expect(eventDocs(b, { ...attempt, assignmentId: null }, { now, room: 100 }).docs[0].kind).toBe('assessment');
  });
});

describe('stores (database)', () => {
  beforeAll(async () => {
    await startDb('examintegrity');
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = ON;
    M = { ...(await import('../src/examIntegrity/models')), ...(await import('../src/models/AssessmentAttempt')) };
    await M.ExamIntegrityEvent.createIndexes();
    await M.ExamIntegrityFlag.createIndexes();
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_EXAM_INTEGRITY_SCHOOLS; await stopDb(); });
  beforeEach(async () => {
    await M.ExamIntegrityEvent.deleteMany({});
    await M.AssessmentAttempt.deleteMany({});
    const base = { assessmentId: 'AS-1', assessmentTitle: 't', subject: 'Maths', answers: [], startedAt: T0 };
    await M.AssessmentAttempt.create({ ...base, id: 'ATT-1', studentId: 'S1', institutionId: ON, status: 'in-progress', assignmentId: 'ASG-1' });
    await M.AssessmentAttempt.create({ ...base, id: 'ATT-OFF', studentId: 'S9', institutionId: OFF, status: 'in-progress' });
    await M.AssessmentAttempt.create({ ...base, id: 'ATT-DONE', studentId: 'S1', institutionId: ON, status: 'submitted', submittedAt: new Date(T0.getTime() + 60_000), score: 50 });
  });

  const now = new Date(T0.getTime() + 60_000);

  it('records a batch once (a resent batch adds nothing); a school with the switch off stores nothing', async () => {
    const { recordBatch } = await import('../src/examIntegrity/events');
    expect(await recordBatch('S1', batch(), { now, ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0 Safari/537.36' })).toEqual({ enabled: true, recorded: 2, duplicates: 0, dropped: 0 });
    expect(await recordBatch('S1', batch(), { now })).toEqual({ enabled: true, recorded: 0, duplicates: 2, dropped: 0 });
    const stored = await M.ExamIntegrityEvent.find({ attemptId: 'ATT-1' }).sort({ seq: 1 }).lean();
    expect(stored.map((e: { type: string }) => e.type)).toEqual(['attempt_opened', 'question_opened']);
    expect(stored[0]).toMatchObject({ studentId: 'S1', institutionId: ON, assessmentId: 'AS-1', kind: 'assignment', ua: 'Chrome/Linux' });
    expect(JSON.stringify(stored)).not.toContain('dev-0000-1111');
    expect(await recordBatch('S9', batch({ attemptId: 'ATT-OFF' }), { now })).toMatchObject({ enabled: false, recorded: 0 });
    expect(await M.ExamIntegrityEvent.countDocuments({ attemptId: 'ATT-OFF' })).toBe(0);
  });

  it('only the student\'s own attempt (404), only while open or just submitted (409 after 10 minutes)', async () => {
    const { recordBatch } = await import('../src/examIntegrity/events');
    await expect(recordBatch('S2', batch(), { now })).rejects.toMatchObject({ statusCode: 404 });
    await expect(recordBatch('S1', batch({ attemptId: 'NOPE' }), { now })).rejects.toMatchObject({ statusCode: 404 });
    // The page's last flush, 5 minutes after the submit: still taken.
    expect(await recordBatch('S1', batch({ attemptId: 'ATT-DONE', sentAt: T0.getTime() + 6 * 60_000 }), { now: new Date(T0.getTime() + 6 * 60_000) })).toMatchObject({ recorded: 2 });
    await expect(recordBatch('S1', batch({ attemptId: 'ATT-DONE', pageId: 'page-cccc-dddd' }), { now: new Date(T0.getTime() + 12 * 60_000) })).rejects.toMatchObject({ statusCode: 409, code: 'ATTEMPT_CLOSED' });
  });

  it('stops at the per-attempt limit', async () => {
    const ev = await import('../src/examIntegrity/events');
    const docs = Array.from({ length: ev.MAX_EVENTS_PER_ATTEMPT - 1 }, (_, i) => ({ id: `x${i}`, institutionId: ON, studentId: 'S1', attemptId: 'ATT-1', kind: 'assignment', assessmentId: 'AS-1', type: 'copy', at: T0, clientAt: T0, receivedAt: T0, deviceHash: 'h', pageId: 'old-page-0', seq: i }));
    await M.ExamIntegrityEvent.insertMany(docs);
    expect(await ev.recordBatch('S1', batch(), { now })).toMatchObject({ recorded: 1, dropped: 1 });
    expect(await ev.recordBatch('S1', batch({ pageId: 'page-eeee-ffff' }), { now })).toMatchObject({ recorded: 0, dropped: 2 });
  });

  it('raises a flag, updates it on a second raise without touching the review, and records reviews', async () => {
    const { raiseFlag, reviewFlag } = await import('../src/examIntegrity/flagStore');
    const input = {
      institutionId: ON, studentId: 'S1', attemptId: 'ATT-1', assessmentId: 'AS-1', assignmentId: 'ASG-1', classId: 'CLS-1', subject: 'Maths', assessmentTitle: 't',
      type: 'tab_leave', source: 'rules', strength: 'low' as const, reason: { ar: 'غادر الطالب صفحة الاختبار مرتين.', en: 'The student left the test page twice.' }, evidence: { leaves: 2 }, detectorVersion: 'rules-v1',
    };
    const f1 = await raiseFlag(input);
    expect(f1).toMatchObject({ status: 'new', strength: 'low', type: 'tab_leave', source: 'rules', classId: 'CLS-1' });
    expect(f1.id).toMatch(/^eif_/);
    const r = await reviewFlag(f1.id, 'normal', { id: 'T1', name: 'المعلمة' }, '  شرحت السبب  ');
    expect(r).toMatchObject({ status: 'normal', reviewedBy: 'T1', reviewedByName: 'المعلمة', reviewNote: 'شرحت السبب' });
    const f2 = await raiseFlag({ ...input, strength: 'medium', evidence: { leaves: 4 } });
    expect(f2).toMatchObject({ id: f1.id, status: 'normal', reviewedBy: 'T1', strength: 'medium', evidence: { leaves: 4 } });
    expect(f2.history.map((h) => h.action)).toEqual(['raised', 'reviewed', 'strength_changed']);
    // Another detector's flag of the same type on the same attempt is its own flag (track B).
    const other = await raiseFlag({ ...input, source: 'mishkat' });
    expect(other.id).not.toBe(f1.id);
    expect(await M.ExamIntegrityFlag.countDocuments({ attemptId: 'ATT-1' })).toBe(2);
    await expect(reviewFlag(f1.id, 'new', { id: 'T1' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(reviewFlag('eif_missing', 'normal', { id: 'T1' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('refuses a malformed flag', async () => {
    const { raiseFlag, MAX_EVIDENCE_BYTES } = await import('../src/examIntegrity/flagStore');
    const ok = { institutionId: ON, studentId: 'S1', attemptId: 'ATT-2', assessmentId: 'AS-1', type: 'speed', source: 'rules', strength: 'high' as const, reason: { ar: 'س', en: 'r' }, evidence: {}, detectorVersion: 'v' };
    await expect(raiseFlag({ ...ok, type: 'Bad Type' })).rejects.toThrow(/snake_case/);
    await expect(raiseFlag({ ...ok, strength: 'severe' as never })).rejects.toThrow(/low, medium or high/);
    await expect(raiseFlag({ ...ok, reason: { ar: '', en: 'x' } })).rejects.toThrow(/Arabic and English/);
    await expect(raiseFlag({ ...ok, evidence: { blob: 'x'.repeat(MAX_EVIDENCE_BYTES) } })).rejects.toThrow(/too large/);
  });
});

describe('summarizeEvents', () => {
  const at = (s: number) => new Date(T0.getTime() + s * 1000);
  const E = (type: string, s: number, seq: number, extra: Record<string, unknown> = {}) => ({ type, at: at(s), seq, pageId: 'p1', deviceHash: 'd1', ...extra }) as never;

  it('counts leaves, time away, pastes and copies per question; time to answer leaves out the time away', async () => {
    const { summarizeEvents } = await import('../src/examIntegrity/summary');
    const s = summarizeEvents([
      E('attempt_opened', 0, 0),
      E('question_opened', 1, 1, { questionId: 'q1' }),
      E('page_hidden', 5, 2, { questionId: 'q1' }),
      E('page_visible', 35, 3, { questionId: 'q1', awayMs: 30_000 }),
      E('question_answered', 41, 4, { questionId: 'q1' }),
      E('question_opened', 42, 5, { questionId: 'q2' }),
      E('copy', 43, 6, { questionId: 'q2', textLength: 80 }),
      E('window_blur', 44, 7, { questionId: 'q2' }),
      E('window_focus', 54, 8, { questionId: 'q2', awayMs: 10_000 }),
      E('paste', 55, 9, { questionId: 'q2', textLength: 240 }),
      E('question_answered', 58, 10, { questionId: 'q2', answerLength: 251 }),
      E('attempt_closed', 60, 11),
    ]);
    expect(s).toMatchObject({ events: 12, pages: 1, devices: 1, leaves: 2, hiddenLeaves: 1, blurLeaves: 1, awayMs: 40_000, longestAwayMs: 30_000, pastes: 1, pasteChars: 240, copies: 1 });
    const [q1, q2] = s.questions;
    expect(q1).toMatchObject({ questionId: 'q1', leaves: 1, awayMs: 30_000, viewToAnswerMs: 10_000, pastes: 0 }); // 40 s on the clock, 30 s away
    expect(q2).toMatchObject({ questionId: 'q2', leaves: 1, awayMs: 10_000, viewToAnswerMs: 6_000, pastes: 1, pasteChars: 240, copies: 1, answerLength: 251 });
  });

  it('a period still open at the end lasts until the submit; a blur inside a hidden period is one leave', async () => {
    const { summarizeEvents } = await import('../src/examIntegrity/summary');
    const s = summarizeEvents([
      E('attempt_opened', 0, 0),
      E('question_opened', 1, 1, { questionId: 'q1' }),
      E('page_hidden', 10, 2, { questionId: 'q1' }),
      E('window_blur', 11, 3, { questionId: 'q1' }),
    ], { endAt: at(70) });
    expect(s).toMatchObject({ leaves: 1, hiddenLeaves: 1, blurLeaves: 0, awayMs: 60_000 });
    expect(s.questions[0]).toMatchObject({ questionId: 'q1', viewToAnswerMs: null });
  });

  it('two pages (two devices) are counted apart; an answer without an open event counts from the attempt\'s first event', async () => {
    const { summarizeEvents } = await import('../src/examIntegrity/summary');
    const s = summarizeEvents([
      E('attempt_opened', 0, 0),
      { ...E('attempt_opened', 2, 0), pageId: 'p2', deviceHash: 'd2' },
      E('question_answered', 20, 1, { questionId: 'q9' }),
    ]);
    expect(s).toMatchObject({ pages: 2, devices: 2 });
    expect(s.questions[0]).toMatchObject({ questionId: 'q9', firstOpenedAt: null, viewToAnswerMs: 20_000 });
    expect(summarizeEvents([])).toMatchObject({ events: 0, leaves: 0, questions: [] });
  });
});

describe('scope (database)', () => {
  beforeAll(async () => {
    await startDb('examintegrityscope');
    process.env.LMS_EXAM_INTEGRITY_SCHOOLS = ON;
    M = {
      ...(await import('../src/models/CourseInstance')), ...(await import('../src/models/Assignment')), ...(await import('../src/models/Assessment')), ...(await import('../src/models/Student')),
    };
    await M.CourseInstance.collection.insertOne({ id: 'CLS-A', courseId: 'MATH', courseName: 'Maths A', institutionId: ON, batchId: 'GRP-A', curriculumId: 'CUR-MATH', instructorIds: ['T-A'], studentIds: [] });
    await M.CourseInstance.collection.insertOne({ id: 'CLS-B', courseId: 'MATH', courseName: 'Maths B', institutionId: ON, batchId: 'GRP-B', curriculumId: 'CUR-MATH', instructorIds: ['T-B'], studentIds: [] });
    // The science teacher of the same group A.
    await M.CourseInstance.collection.insertOne({ id: 'CLS-A-SCI', courseId: 'SCI', courseName: 'Science A', institutionId: ON, batchId: 'GRP-A', curriculumId: 'CUR-SCI', instructorIds: ['T-SCI'], studentIds: [] });
    await M.Assignment.collection.insertOne({ id: 'ASG-A', institutionId: ON, classId: 'CLS-A', assessmentId: 'AS-1', assessmentVersion: 1, title: 'x', dueAt: new Date(), createdBy: 'T-A' });
    // Self-paced tests for group A: one on the maths curriculum (written by the director), one the science teacher wrote with no
    // curriculum, one on no curriculum written by the director.
    await M.Assessment.collection.insertOne({ id: 'AS-SELF', title: 'self', subject: 'Maths', institutionId: ON, batchId: 'GRP-A', curriculumId: 'CUR-MATH', createdBy: 'D', questions: [], duration: 10, status: 'active', difficulty: 'Easy', dueDate: '2026-12-30' });
    await M.Assessment.collection.insertOne({ id: 'AS-SCI-OWN', title: 'own', subject: 'Science', institutionId: ON, batchId: 'GRP-A', createdBy: 'T-SCI', questions: [], duration: 10, status: 'active', difficulty: 'Easy', dueDate: '2026-12-30' });
    await M.Assessment.collection.insertOne({ id: 'AS-NOCUR', title: 'none', subject: 'Maths', institutionId: ON, batchId: 'GRP-A', createdBy: 'D', questions: [], duration: 10, status: 'active', difficulty: 'Easy', dueDate: '2026-12-30' });
    await M.Student.collection.insertOne({ id: 'S-B', name: 'B', email: 'b@x.test', grade: '7', institutionId: ON, batchId: 'GRP-B' });
    await M.Student.collection.insertOne({ id: 'S-A', name: 'A', email: 'a@x.test', grade: '7', institutionId: ON, batchId: 'GRP-A' });
  }, 120_000);
  afterAll(async () => { delete process.env.LMS_EXAM_INTEGRITY_SCHOOLS; await stopDb(); });

  it('teacher: own classes only; director: the whole school; nobody else; a school with the switch off: 404', async () => {
    const { scopeOf, attemptInScope } = await import('../src/examIntegrity/scope');
    const attempt = { institutionId: ON, assignmentId: 'ASG-A', assessmentId: 'AS-1', studentId: 'S-A' };
    const tA = await scopeOf({ id: 'T-A', role: 'teacher', institutionId: ON });
    const tB = await scopeOf({ id: 'T-B', role: 'teacher', institutionId: ON });
    const dir = await scopeOf({ id: 'D', role: 'admin', institutionId: ON });
    expect(tA).toMatchObject({ whole: false, classIds: ['CLS-A'], batchIds: ['GRP-A'] });
    expect(await attemptInScope(tA, attempt, 'T-A')).toBe(true);
    expect(await attemptInScope(tB, attempt, 'T-B')).toBe(false);
    expect(await attemptInScope(dir, attempt, 'D')).toBe(true);
    expect(await attemptInScope(dir, { ...attempt, institutionId: OFF }, 'D')).toBe(false);
    // The science teacher of group A does not teach the maths class: not the maths assignment.
    const tSci = await scopeOf({ id: 'T-SCI', role: 'teacher', institutionId: ON });
    expect(await attemptInScope(tSci, attempt, 'T-SCI')).toBe(false);
    // Self-paced: on the curriculum of one of the teacher's classes in the learner's group, or the teacher's own test.
    const self = { institutionId: ON, assignmentId: null, assessmentId: 'AS-SELF', studentId: 'S-A' };
    expect(await attemptInScope(tA, self, 'T-A')).toBe(true);
    expect(await attemptInScope(tB, self, 'T-B')).toBe(false); // same curriculum, but the learner is not in their group
    expect(await attemptInScope(tSci, self, 'T-SCI')).toBe(false); // the learner's group, another curriculum
    expect(await attemptInScope(dir, self, 'D')).toBe(true);
    const own = { ...self, assessmentId: 'AS-SCI-OWN' };
    expect(await attemptInScope(tSci, own, 'T-SCI')).toBe(true);
    expect(await attemptInScope(tA, own, 'T-A')).toBe(false);
    expect(await attemptInScope(tSci, { ...own, studentId: 'S-B' }, 'T-SCI')).toBe(false); // their own test, a learner not in their groups
    // No curriculum and written by someone else: only the director.
    expect(await attemptInScope(tA, { ...self, assessmentId: 'AS-NOCUR' }, 'T-A')).toBe(false);
    expect(await attemptInScope(dir, { ...self, assessmentId: 'AS-NOCUR' }, 'D')).toBe(true);
    // A missing test or learner: nobody but the director.
    expect(await attemptInScope(tA, { ...self, assessmentId: 'AS-GONE' }, 'T-A')).toBe(false);
    expect(await attemptInScope(tA, { ...self, studentId: 'S-GONE' }, 'T-A')).toBe(false);
    for (const role of ['parent', 'student', 'academic_manager', 'enara-admin']) await expect(scopeOf({ id: 'X', role, institutionId: ON })).rejects.toMatchObject({ statusCode: 403 });
    await expect(scopeOf({ id: 'D', role: 'admin', institutionId: OFF })).rejects.toMatchObject({ statusCode: 404 });
    await expect(scopeOf({ id: 'D', role: 'admin', institutionId: null })).rejects.toMatchObject({ statusCode: 404 });
  });
});
