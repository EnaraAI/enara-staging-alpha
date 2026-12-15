import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 16: the Mishkat check's setup, grading step, report and cleanup on the seeded demo school. No model or Mishkat call:
// the model is not configured here, so the engine answers wait for the teacher (flagged), which is enough to prove the attempts are
// well formed for the real grading path.
describe('Mishkat check (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let C: typeof import('../src/maintenance/mishkatCheck');
  let teacherId = '';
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
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed('saudi-mishkat-check-pw', new Date());
    teacherId = String((await mongoose.connection.collection('users').findOne({ email: 'sara.aldosari@riyadh.school.enara.app' }))!._id);
    C = await import('../src/maintenance/mishkatCheck');
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('the answers: 8 Arabic (4 essays of 80 to 200 words, 4 short answers) and 2 English; the questions pass the engine checks', () => {
    expect(C.CHECK_ANSWERS.ar).toHaveLength(8);
    expect(C.CHECK_ANSWERS.en).toHaveLength(2);
    for (const lang of ['ar', 'en'] as const) {
      const qs = C.checkQuestions(lang);
      for (const q of qs) expect(q.rubric?.criteria.length).toBeGreaterThan(0);
      for (const a of C.CHECK_ANSWERS[lang]) {
        const type = C.CHECK_QUESTIONS[lang].find((q) => q.id === a.questionId)!.type;
        const n = a.text.trim().split(/\s+/).length;
        if (type === 'essay') { expect(n).toBeGreaterThanOrEqual(80); expect(n).toBeLessThanOrEqual(200); }
      }
    }
    expect(C.CHECK_ANSWERS.ar.filter((a) => a.questionId.includes('essay'))).toHaveLength(4);
  });

  it('setup -> grade -> report -> cleanup: demo learners with no parent, held assignment, switches back as they were', async () => {
    const { Institution } = await import('../src/models/Institution');
    await Institution.collection.updateOne({ id: SAUDI_SCHOOL_ID }, { $set: { 'features.teaching_workflow_enabled': false }, $unset: { 'features.ai_grading_enabled': '' } });
    const out = await C.setupCheck(SAUDI_SCHOOL_ID, teacherId, ['ar', 'en']);
    if ('error' in out) throw new Error(out.error);
    expect(out.previous).toEqual({ teaching_workflow_enabled: false, ai_grading_enabled: null });
    expect(out.attempts).toHaveLength(10);
    expect(out.attempts.every((a) => a.attemptId.startsWith(`ATT-MISHKAT-CHECK-${out.run}-`))).toBe(true);
    const inst = await Institution.collection.findOne({ id: SAUDI_SCHOOL_ID });
    expect(inst!.features).toMatchObject({ teaching_workflow_enabled: true, ai_grading_enabled: true });
    const { Assignment } = await import('../src/models/Assignment');
    expect((await Assignment.findOne({ id: 'ASG-MISHKAT-CHECK-AR' }).lean())!.releasePolicy).toBe('manual');
    const { AssessmentAttempt } = await import('../src/models/AssessmentAttempt');
    const { ParentLearnerLink } = await import('../src/models/ParentLearnerLink');
    const learners = (await AssessmentAttempt.find({ id: { $in: out.attempts.map((a) => a.attemptId) } }).lean()).map((a) => a.studentId);
    expect(await ParentLearnerLink.countDocuments({ studentId: { $in: learners }, status: 'active' })).toBe(0);
    expect(learners.every((s) => /^STU-SA-\d{3}$/.test(s))).toBe(true);

    // The real grading path: with no model here the engine answer waits for the teacher; the attempt is valid (no exception).
    const { processAttempt } = await import('../src/services/autoGrading');
    expect(await processAttempt(out.attempts[0].attemptId)).toBe('review');
    const rep = await C.reportCheck(SAUDI_SCHOOL_ID, 'ar', out.run, new Date(out.startedAt));
    expect(rep.answers).toHaveLength(8);
    expect(rep.answers[0]).toMatchObject({ key: 'ar1', type: 'essay', quality: 'strong', gradingStatus: 'needs_review', grader: 'none', flagged: true });
    expect(rep.answers[1].gradingStatus).toBe('grading_queued');
    expect(rep.calls).toBe(0);

    // A second run keeps the first run's attempts and adds its own.
    const again = await C.setupCheck(SAUDI_SCHOOL_ID, teacherId, ['ar'], new Date(Date.now() + 5_000));
    if ('error' in again) throw new Error(again.error);
    expect(again.previous).toEqual({ teaching_workflow_enabled: true, ai_grading_enabled: true });
    expect(await AssessmentAttempt.countDocuments({ id: out.attempts[0].attemptId })).toBe(1);

    const done = await C.cleanupCheck(SAUDI_SCHOOL_ID, out.previous);
    expect(done.restored).toEqual({ teaching_workflow_enabled: false, ai_grading_enabled: null });
  }, 60_000);

  it('Mishkat7B cold at grading time: the run waits for it (background, attempt stays grading_in_progress), then sends the answers to it', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { ENARA_ENGINE_V2: 'mishkat7b', MISHKAT7B_ENDPOINT: 'https://allam.test', MISHKAT7B_TOKEN: 'tok' });
    const { AssessmentAttempt } = await import('../src/models/AssessmentAttempt');
    const seen: { path: string; status: string | undefined }[] = [];
    let attemptId = '';
    // The service is cold for the first /warm (no answer), up for the second; every /grade is refused (Mishkat unavailable, so the
    // answer waits for the teacher: v3b is not configured here). Each call records the attempt's status at that moment.
    let warmCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      seen.push({ path, status: (await AssessmentAttempt.findOne({ id: attemptId }).select('gradingStatus').lean())?.gradingStatus });
      if (path === '/warm') { warmCalls++; if (warmCalls === 1) throw new Error('aborted'); return { ok: true }; }
      return { ok: false };
    }));
    try {
      const out = await C.setupCheck(SAUDI_SCHOOL_ID, teacherId, ['ar'], new Date(Date.now() + 10_000));
      if ('error' in out) throw new Error(out.error);
      attemptId = out.attempts[0].attemptId;
      const { processAttempt } = await import('../src/services/autoGrading');
      const started = Date.now();
      expect(await processAttempt(attemptId)).toBe('review');
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_900); // one pause between the two /warm calls
      expect(seen.slice(0, 2)).toEqual([{ path: '/warm', status: 'grading_in_progress' }, { path: '/warm', status: 'grading_in_progress' }]);
      expect(seen.slice(2).every((c) => c.path === '/grade')).toBe(true);
      expect(seen.length).toBeGreaterThan(2);
      const after = await AssessmentAttempt.findOne({ id: attemptId }).lean();
      expect(after!.gradingStatus).toBe('needs_review');
      expect(after!.answers[0].mishkat).toMatchObject({ status: 'unavailable', reason: 'http_error' });
      await C.cleanupCheck(SAUDI_SCHOOL_ID, out.previous);
    } finally {
      vi.unstubAllGlobals();
      process.env = saved;
    }
  }, 60_000);
});
