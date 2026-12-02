import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 17: the Mishkat simulation's setup, one grading, spend and cleanup on the seeded demo school, and the runner's dataset
// check and summary. No model or Mishkat call (the model is not configured here: the answer waits for the teacher, flagged).
describe('Mishkat simulation', () => {
  let mongo: MongoMemoryServer;
  let S: typeof import('../src/maintenance/mishkatSim');
  let teacherId = '';
  const classes = [
    { key: 'G4', label: 'الرابع الابتدائي', questions: [{ id: 'g4-s1', type: 'short_answer' as const, text: 'ما فائدة الشجرة؟' }, { id: 'g4-e1', type: 'essay' as const, text: 'اكتب عن صديقك.' }] },
    { key: 'G10', label: 'الأول الثانوي', questions: [{ id: 'g10-e1', type: 'essay' as const, text: 'اكتب مقالًا عن العمل التطوعي.' }] },
  ];
  const students = [{ id: 's001', classKey: 'G4' }, { id: 's002', classKey: 'G10' }];
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
      AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    });
    (await import('../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed('saudi-mishkat-sim-pw', new Date());
    teacherId = String((await mongoose.connection.collection('users').findOne({ email: 'sara.aldosari@riyadh.school.enara.app' }))!._id);
    S = await import('../src/maintenance/mishkatSim');
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('refuses bad input', async () => {
    expect(S.checkSimInput([{ ...classes[0], questions: [{ id: 'x', type: 'poem' as never, text: 'x' }] }], [])).toContain('question x: type');
    expect(S.checkSimInput(classes, [{ id: 's9', classKey: 'NOPE' }])).toContain('student s9');
    expect(await S.simSetup(SAUDI_SCHOOL_ID, teacherId, '20261202000000', [], [])).toHaveProperty('error');
  });

  it('setup -> grade (twice for a repeat) -> spend -> cleanup: own simulated learners, held assignments, switches back', async () => {
    const { Institution } = await import('../src/models/Institution');
    await Institution.collection.updateOne({ id: SAUDI_SCHOOL_ID }, { $unset: { 'features.teaching_workflow_enabled': '', 'features.ai_grading_enabled': '' } });
    const run = '20261202010203';
    const out = await S.simSetup(SAUDI_SCHOOL_ID, teacherId, run, classes, students);
    if ('error' in out) throw new Error(out.error);
    expect(out.previous).toEqual({ teaching_workflow_enabled: null, ai_grading_enabled: null });
    const { Student } = await import('../src/models/Student');
    const st = await Student.findOne({ id: 'STU-SA-SIM-s001' }).lean();
    expect(st).toMatchObject({ institutionId: SAUDI_SCHOOL_ID, uiLanguage: 'ar', batchId: 'GRP-SA-SIM-G4' });
    expect(st!.email).toMatch(/\.invalid$/);
    const { Assignment } = await import('../src/models/Assignment');
    expect((await Assignment.findOne({ id: `ASG-MSIM-${run}-G4` }).lean())).toMatchObject({ releasePolicy: 'manual', state: 'closed' });
    // Each question carries the language rubric of its own type.
    const { AssessmentVersion } = await import('../src/models/Assessment');
    const v = await AssessmentVersion.findOne({ assessmentId: `AS-MSIM-${run}-G4` }).lean();
    const ids = (id: string) => (v!.questions as { id: string; rubric?: { criteria: { id: string }[] } }[]).find((q) => q.id === id)!.rubric!.criteria.map((c) => c.id);
    expect(ids('g4-e1')).toEqual(expect.arrayContaining(['vocabulary_range', 'organisation']));
    expect(ids('g4-s1')).not.toContain('organisation');

    const g = await S.simGrade(SAUDI_SCHOOL_ID, { run, classKey: 'G4', answerId: 'a1', questionId: 'g4-e1', studentId: 's001', text: 'صديقي اسمه خالد وهو يحب القراءة.', pass: 1 });
    if ('error' in g) throw new Error(g.error);
    expect(g).toMatchObject({ answerId: 'a1', pass: 1, attemptId: `ATT-MSIM-${run}-a1-P1`, type: 'essay', outcome: 'review', grader: 'none', flagged: true, ledger: { calls: 0, costUsd: 0 } });
    expect(g.flagReasons).not.toContain('near_pass_mark');
    const again = await S.simGrade(SAUDI_SCHOOL_ID, { run, classKey: 'G4', answerId: 'a1', questionId: 'g4-e1', studentId: 's001', text: 'صديقي اسمه خالد وهو يحب القراءة.', pass: 2 });
    expect(again).toMatchObject({ attemptId: `ATT-MSIM-${run}-a1-P2` });
    expect(await S.simGrade(SAUDI_SCHOOL_ID, { run, classKey: 'G4', answerId: 'a2', questionId: 'g10-e1', studentId: 's001', text: 'x', pass: 1 })).toHaveProperty('error');
    expect(await S.simSpend(SAUDI_SCHOOL_ID, run)).toEqual({ calls: 0, costUsd: 0, notOk: 0 });
    const { default: mongoose } = await import('mongoose');
    const at = new Date();
    await mongoose.connection.collection('usage_ledger').insertMany([
      { id: 'L1', operationKey: 'op1', institutionId: SAUDI_SCHOOL_ID, feature: 'ai_grading', modelName: 'm1', attempt: 1, status: 'error', errorCode: 'http_429', refs: { attemptId: `ATT-MSIM-${run}-a1-P1` }, createdAt: at },
      { id: 'L2', operationKey: 'op2', institutionId: SAUDI_SCHOOL_ID, feature: 'ai_grading', modelName: 'm1', attempt: 2, status: 'ok', refs: { attemptId: `ATT-MSIM-${run}-a1-P1` }, createdAt: at },
    ]);
    await mongoose.connection.collection('ai_calls').insertOne({ institutionId: SAUDI_SCHOOL_ID, feature: 'ai_grading', modelName: 'm1', status: 'error', errorCode: 'http_429', latencyMs: 120, createdAt: at });
    await mongoose.connection.collection('grading_proposals').insertOne({ id: 'gp-sim-1', institutionId: SAUDI_SCHOOL_ID, attemptId: `ATT-MSIM-${run}-a3-P1`, status: 'failed', error: 'AI_TEST_SPEND_CAP', createdAt: at });
    await mongoose.connection.collection('budget_counters').insertOne({ _id: 'test_spend:__environment__', institutionId: '__test_spend__', committedMicros: 2_500_000, settledMicros: 1_000_000, unknownMicros: 1_500_000, alerts: [], expiresAt: new Date(Date.now() + 86400_000) } as never);
    const errs = await S.simErrors(SAUDI_SCHOOL_ID, run);
    expect(errs).toMatchObject({ rows: 2, ledger: expect.arrayContaining([['ai_grading|m1|attempt 1|error|http_429', 1]]), aiCalls: [{ key: 'ai_grading|m1|error|http_429', n: 1, msP50: 120 }] });
    expect(errs.perMinute).toHaveLength(1);
    expect(errs.proposals).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'failed|AI_TEST_SPEND_CAP', n: 1 })]));
    expect(errs.counters).toEqual(expect.arrayContaining([{ id: 'test_spend:__environment__', committedUsd: 2.5, settledUsd: 1, unknownUsd: 1.5, alerts: [] }]));

    const { cleanupCheck } = await import('../src/maintenance/mishkatCheck');
    expect((await cleanupCheck(SAUDI_SCHOOL_ID, out.previous)).restored).toEqual({ teaching_workflow_enabled: null, ai_grading_enabled: null });
  }, 60_000);

  it('the runner: dataset check and summary', async () => {
    const R = await import('../src/scripts/saMishkatSim');
    const d = { classes, students, answers: [{ id: 'a1', studentId: 's001', classKey: 'G4', questionId: 'g4-e1', text: 'نص', repeat: true }, { id: 'a2', studentId: 's002', classKey: 'G10', questionId: 'g4-e1', text: 'نص' }] };
    expect(R.checkDataset(d, 2, 1)).toEqual(['answer a2: question g4-e1 not in class G10']);
    expect(R.checkDataset(d, 360, 40)).toEqual(expect.arrayContaining(['answers: 2, expected 360', 'repeats: 1, expected 40']));
    const rec = (pass: number, points: number, extra = {}) => ({ http: 200, answerId: 'a1', pass, classKey: 'G4', outcome: 'finalized', points, maxPoints: 10, flagged: false, flagReasons: [], requestMs: 9000,
      mishkat: { status: 'ok', ms: 800, version: 'r6b' }, criteria: [{ code: 'grammar_accuracy', points: 1, max: 2, scoredBy: 'mishkat', modelPoints: 2 }], ledger: { costUsd: 0.008 }, ...extra });
    const s = R.summarise([rec(1, 7), rec(2, 7), { http: 0, answerId: 'a2', pass: 1, error: 'timeout' }]);
    expect(s).toMatchObject({ gradings: 3, ok: 2, failedRequests: 1, mishkat: { ok: 2, timeout: 0 }, criteria: { mishkatScored: 2, mishkatLowered: 2 }, stability: { pairs: 1, sameTotal: 1 } });
    expect(s.byClass.G4).toMatchObject({ n: 1, points: 7, percent: 70, lowered: 1 });
    expect(s.costUsd.total).toBeCloseTo(0.016);
    const csv = R.perAnswerCsv([rec(1, 7), { http: 0, answerId: 'a2', pass: 1, classKey: 'G4', error: 'timeout' }]).trim().split('\n');
    expect(csv).toHaveLength(3);
    expect(csv[1]).toContain('"7","2","10"'); // final 7, v3b's own criterion points 2 (Mishkat lowered it to 1), max 10
    expect(csv[1]).toContain('grammar_accuracy=1(v3b 2)/2@mishkat');
  });
});
