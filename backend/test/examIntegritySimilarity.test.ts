// semantic_similarity, live path (anti-cheating track B, step 6; backend/src/examIntegrity/mishkat/runSimilarity.ts, embedClient.ts).
// The embedding service is mocked with the real vectors of a synthetic class (fixtures/similarityClass.*.json: multilingual-e5-small
// at the service's revision, made with research/anti-cheat/make_sim_fixture.py), so the detector sees what the live service returns.
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './kt/helpers';
import { decodeVectors, EMBED_LABEL, embedConfig, httpEmbedClient, type EmbedClient } from '../src/examIntegrity/mishkat/embedClient';
import { deriveServiceKey } from '../src/services/modalWorkspace';
import { standInVector } from '../src/maintenance/anticheatEmbedMock';
import { judgeGroups, langOf, ROUTES, runSimilarityForAssignment, similarityGroups, simReason, sweepSimilarity } from '../src/examIntegrity/mishkat/runSimilarity';

const T = JSON.parse(readFileSync(join(__dirname, 'fixtures/similarityClass.texts.json'), 'utf8'));
const V = JSON.parse(readFileSync(join(__dirname, 'fixtures/similarityClass.vectors.json'), 'utf8')) as { vectors: Record<string, number[]> };
const byText = new Map<string, number[]>();
for (const lang of ['en', 'ar']) for (const [s, t] of Object.entries(T[lang].answers as Record<string, string>)) byText.set(t, V.vectors[`${lang}:${s}`]);

/** The mocked service: the fixture's vector for each fixture text; records every text it was sent. */
function mockClient(): EmbedClient & { sent: string[] } {
  const sent: string[] = [];
  return {
    model: 'intfloat/multilingual-e5-small', sent,
    async embed(texts) { sent.push(...texts); return texts.map((t) => { const v = byText.get(t); if (!v) throw new Error('unknown text'); return Float32Array.from(v); }); },
  };
}
const WS = 'https://mohamedsaberelkholy--anticheat-embed-web.us-east.modal.run';
const CI = 'c'.repeat(40);
const attemptsOf = (lang: 'en' | 'ar', qid = 'q2') => Object.entries(T[lang].answers as Record<string, string>).map(([s, text], i) => ({
  id: `att-${lang}-${s}`, studentId: s, assessmentId: 'AS-1', submittedAt: new Date(Date.UTC(2026, 11, 14, 9, i)),
  answers: [{ questionId: 'q1', studentAnswer: 'B' }, { questionId: qid, studentAnswer: text }],
}));
const QUESTIONS = (lang: 'en' | 'ar') => [
  { id: 'q1', type: 'multiple-choice', text: 'Pick one' },
  { id: 'q2', type: 'open-response', text: T[lang].question, modelAnswer: T[lang].modelAnswer },
];
const BOTH_ON = { en: 'flag_teacher', ar: 'flag_teacher' } as const;

describe('embedding client', () => {
  it('accepts only our anticheat-embed address on our workspaces, with the derived key', () => {
    expect(embedConfig({ MISHKAT_EMBED_ENDPOINT: `${WS}/`, MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)).toEqual({ url: WS, key: deriveServiceKey(CI, EMBED_LABEL) });
    expect(embedConfig({ MISHKAT_EMBED_ENDPOINT: WS, ANTICHEAT_EMBED_TOKEN: 'k'.repeat(40), MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)?.key).toBe('k'.repeat(40));
    expect(embedConfig({ MISHKAT_EMBED_ENDPOINT: 'https://evil--anticheat-embed-web.modal.run', MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)).toBeNull();
    expect(embedConfig({ MISHKAT_EMBED_ENDPOINT: 'https://enaraai--anticheat-embed-web.modal.run', MAINTENANCE_CI_TOKEN: CI } as NodeJS.ProcessEnv)).toBeNull(); // disabled workspace
    expect(embedConfig({ MISHKAT_EMBED_ENDPOINT: WS } as NodeJS.ProcessEnv)).toBeNull(); // no key
    expect(embedConfig({} as NodeJS.ProcessEnv)).toBeNull();
    // The E2E stand-in's address: refused outside the E2E stack (no switch, or not a *.local test database).
    const standIn = 'http://127.0.0.1:3001/__e2e/anticheat-embed';
    expect(embedConfig({ MISHKAT_EMBED_ENDPOINT: standIn, ANTICHEAT_EMBED_TOKEN: 'k'.repeat(40) } as NodeJS.ProcessEnv)).toBeNull();
    expect(embedConfig({ MISHKAT_EMBED_ENDPOINT: standIn, ANTICHEAT_EMBED_TOKEN: 'k'.repeat(40), LMS_E2E_MOCK_AI: 'true' } as NodeJS.ProcessEnv)).toBeNull();
  });

  it('sends batches with the Bearer key, decodes the vectors, retries a 5xx once and never puts the key in an error', async () => {
    const calls: { body: { texts: string[] }; auth: string }[] = [];
    let fail = 1;
    const fetchImpl = async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      const body = JSON.parse(init.body) as { texts: string[] };
      calls.push({ body, auth: init.headers.Authorization });
      if (fail-- > 0) return { status: 503, json: async () => ({}) };
      const buf = Buffer.alloc(body.texts.length * 384 * 4);
      body.texts.forEach((_, i) => buf.writeFloatLE(i + 0.5, i * 384 * 4));
      return { status: 200, json: async () => ({ model: 'intfloat/multilingual-e5-small', dim: 384, count: body.texts.length, vectors: buf.toString('base64') }) };
    };
    const c = httpEmbedClient({ url: WS, key: 'secret-key-value' }, { fetchImpl });
    const texts = Array.from({ length: 70 }, (_, i) => `answer ${i} ${'x'.repeat(i === 3 ? 5000 : 1)}`);
    const out = await c.embed(texts);
    expect(out).toHaveLength(70);
    expect(out[0][0]).toBe(0.5);
    expect(out[65][0]).toBe(1.5); // second batch, its second text
    expect(calls.map((x) => x.body.texts.length)).toEqual([64, 64, 6]); // the 503 batch tried again
    expect(calls.every((x) => x.auth === 'Bearer secret-key-value')).toBe(true);
    expect(calls[1].body.texts[3].length).toBe(4000);

    const denied = httpEmbedClient({ url: WS, key: 'secret-key-value' }, { fetchImpl: async () => ({ status: 401, json: async () => ({}) }) });
    await expect(denied.embed(['a'])).rejects.toThrow('embed: HTTP 401');
    await expect(denied.embed(['a'])).rejects.not.toThrow(/secret-key-value/);
    const wrong = httpEmbedClient({ url: WS, key: 'k' }, { fetchImpl: async () => ({ status: 200, json: async () => ({ model: 'other', dim: 384, count: 1, vectors: '' }) }) });
    await expect(wrong.embed(['a'])).rejects.toThrow('unexpected answer');
    expect(() => decodeVectors('AAAA', 2, 384)).toThrow('expected 2x384');
  });
});

describe('answer groups', () => {
  it('detects the language by script', () => {
    expect(langOf(T.ar.answers.s1)).toBe('ar');
    expect(langOf(T.en.answers.s1)).toBe('en');
    expect(langOf('In Arabic the word for water is الماء')).toBe('en');
    expect(langOf('12 + 7 = 19')).toBeNull();
  });

  it('written questions only, each student\'s latest attempt, both languages on, a language left out when its route is off', () => {
    const en = attemptsOf('en');
    const older = { ...en[0], id: 'att-old', submittedAt: new Date(Date.UTC(2026, 11, 1)), answers: [{ questionId: 'q2', studentAnswer: 'old text' }] };
    const g = similarityGroups(QUESTIONS('en'), [older, ...en]);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ questionId: 'q2', questionNumber: 2, lang: 'en' });
    expect(g[0].answers.map((a) => a.id)).not.toContain('att-old');
    expect(g[0].shared).toEqual([T.en.question, T.en.modelAnswer]);
    expect(ROUTES).toEqual(BOTH_ON); // owner decision: Arabic near-identical answers go to the teacher too
    expect(similarityGroups(QUESTIONS('ar'), attemptsOf('ar'))).toHaveLength(1);
    expect(similarityGroups(QUESTIONS('ar'), attemptsOf('ar'), { en: 'flag_teacher', ar: 'off' })).toEqual([]);
    expect(similarityGroups(QUESTIONS('en'), en.slice(0, 5))).toEqual([]); // fewer than 6 answers
  });
});

describe('detector on the real vectors', () => {
  it('English: only the copied pair, high; Arabic: only the near-identical pair', async () => {
    for (const lang of ['en', 'ar'] as const) {
      const hits = await judgeGroups(similarityGroups(QUESTIONS(lang), attemptsOf(lang)), mockClient());
      expect(hits.map((h) => [h.pair.studentA, h.pair.studentB, h.pair.strength])).toEqual([['s1', 's8', 'high']]);
    }
  });

  it('the E2E stand-in\'s hashed vectors flag the same pair, so scenario 81 checks the real thresholds', async () => {
    const standIn: EmbedClient = { model: 'stand-in', async embed(texts) { return texts.map(standInVector); } };
    for (const lang of ['en', 'ar'] as const) {
      const hits = await judgeGroups(similarityGroups(QUESTIONS(lang), attemptsOf(lang)), standIn);
      expect(hits.map((h) => [h.pair.studentA, h.pair.studentB, h.pair.strength])).toEqual([['s1', 's8', 'high']]);
    }
  });

  it('reasons name the question, never the partner; Arabic says near-identical', () => {
    expect(simReason('en', 2)).toEqual({
      ar: 'إجابته المكتوبة عن السؤال 2 قريبة في معناها من إجابة أحد زملاء الصف عن السؤال نفسه قربًا أكبر بكثير مما تكون عليه إجابات هذا الصف عادةً.',
      en: 'The written answer to question 2 is much closer in meaning to a classmate\'s answer to the same question than answers in this class usually are to each other.',
    });
    expect(simReason('ar', 3)).toEqual({
      ar: 'إجابته المكتوبة عن السؤال 3 شبه مطابقة لإجابة أحد زملاء الصف عن السؤال نفسه.',
      en: 'The written answer to question 3 is near-identical to a classmate\'s answer to the same question.',
    });
  });
});

describe('runner (database)', () => {
  const ON = 'SIM-SCHOOL-ON';
  type Models = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  let M: Models;
  beforeAll(async () => {
    await startDb('examintegritysim');
    M = { ...(await import('../src/examIntegrity/models')), ...(await import('../src/models/AssessmentAttempt')), ...(await import('../src/models/Assignment')), ...(await import('../src/models/Assessment')), ...(await import('../src/models/Student')) };
    await M.ExamIntegrityFlag.createIndexes();
  }, 120_000);
  afterAll(async () => { await stopDb(); });
  beforeEach(async () => {
    for (const m of [M.ExamIntegrityFlag, M.AssessmentAttempt, M.Assignment, M.Assessment, M.AssessmentVersion, M.Student]) await m.deleteMany({});
    await M.Student.collection.insertMany(Object.keys(T.en.answers).map((s) => ({ id: s, name: `Student ${s.toUpperCase()}`, institutionId: ON })));
    for (const lang of ['en', 'ar'] as const) {
      await M.Assessment.collection.insertOne({ id: `AS-${lang}`, title: 'Water', subject: 'Science', questions: QUESTIONS(lang) });
      await M.Assignment.collection.insertOne({ id: `ASG-${lang}`, institutionId: ON, assessmentId: `AS-${lang}`, classId: `CLS-${lang}`, title: 'Water', opensAt: new Date('2026-12-14T08:00:00Z') });
      await M.AssessmentAttempt.collection.insertMany(attemptsOf(lang).map((a) => ({ ...a, assessmentId: `AS-${lang}`, assessmentTitle: 'Water', assignmentId: `ASG-${lang}`, institutionId: ON, subject: 'Science', status: 'submitted' })));
    }
  });

  it('English: flags both students of the copied pair, with evidence and no answer text; a rerun changes nothing', async () => {
    const client = mockClient();
    const r = await runSimilarityForAssignment('ASG-en', ON, client);
    expect(r).toMatchObject({ judged: true, groups: 1, pairs: 1, raised: 2 });
    expect(client.sent).toHaveLength(8); // the written answers only
    const flags = await M.ExamIntegrityFlag.find({}).lean();
    expect(flags.map((f: any) => f.studentId).sort()).toEqual(['s1', 's8']); // eslint-disable-line @typescript-eslint/no-explicit-any
    const f = flags.find((x: any) => x.studentId === 's1'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(f).toMatchObject({ type: 'semantic_similarity', source: 'mishkat', strength: 'high', route: 'flag_teacher', status: 'new', detectorVersion: 'sim-e5s-v1',
      attemptId: 'att-en-s1', classId: 'CLS-en', reason: simReason('en', 2) });
    expect(f.evidence).toMatchObject({ partnerStudentId: 's8', partnerName: 'Student S8' });
    expect(f.evidence.pairs[0]).toMatchObject({ questionId: 'q2', questionNumber: 2, lang: 'en', partnerAttemptId: 'att-en-s8', partnerName: 'Student S8', strength: 'high', classAnswers: 8 });
    const json = JSON.stringify(flags);
    for (const t of Object.values(T.en.answers as Record<string, string>)) expect(json).not.toContain(t.slice(0, 40));
    await runSimilarityForAssignment('ASG-en', ON, mockClient());
    expect(await M.ExamIntegrityFlag.countDocuments({})).toBe(2);
  });

  it('Arabic: the near-identical pair goes to the teacher, worded as near-identical', async () => {
    const r = await runSimilarityForAssignment('ASG-ar', ON, mockClient());
    expect(r).toMatchObject({ judged: true, pairs: 1, raised: 2 });
    const flags = await M.ExamIntegrityFlag.find({}).lean();
    expect(flags.map((f: any) => f.studentId).sort()).toEqual(['s1', 's8']); // eslint-disable-line @typescript-eslint/no-explicit-any
    const f = flags.find((x: any) => x.studentId === 's8'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(f).toMatchObject({ strength: 'high', route: 'flag_teacher', reason: simReason('ar', 2) });
    expect(f.evidence).toMatchObject({ partnerStudentId: 's1', partnerName: 'Student S1', thresholds: [{ minWords: 15, maxWords: 39, medium: 0.23 }, { minWords: 40, high: 0.29 }] });
    const json = JSON.stringify(flags);
    for (const t of Object.values(T.ar.answers as Record<string, string>)) expect(json).not.toContain(t.slice(0, 40));
  });

  it('the teacher\'s option off: nothing of that assignment is read, embedded or flagged, in either language', async () => {
    await M.Assignment.updateMany({}, { $set: { similarityAlerts: false } });
    for (const lang of ['en', 'ar'] as const) {
      const c = mockClient();
      expect(await runSimilarityForAssignment(`ASG-${lang}`, ON, c)).toMatchObject({ judged: false, skipped: 'alerts_off', raised: 0 });
      expect(c.sent).toHaveLength(0);
    }
    expect(await M.ExamIntegrityFlag.countDocuments({})).toBe(0);
    // An assignment made before the option existed (no field) counts as on.
    await M.Assignment.collection.updateOne({ id: 'ASG-en' }, { $unset: { similarityAlerts: '' } });
    expect(await runSimilarityForAssignment('ASG-en', ON, mockClient())).toMatchObject({ judged: true, raised: 2 });
  });

  it('daily sweep: only schools with exam integrity on; says so when the service is not configured', async () => {
    const now = new Date('2026-12-14T12:00:00Z');
    expect(await sweepSimilarity({ now, env: {} as NodeJS.ProcessEnv, client: mockClient() })).toMatchObject({ assignments: 0 });
    expect(await sweepSimilarity({ now, env: { LMS_EXAM_INTEGRITY_SCHOOLS: ON } as NodeJS.ProcessEnv })).toMatchObject({ notConfigured: true, raised: 0 });
    const r = await sweepSimilarity({ now, env: { LMS_EXAM_INTEGRITY_SCHOOLS: ON } as NodeJS.ProcessEnv, client: mockClient() });
    expect(r).toMatchObject({ assignments: 2, judged: 2, raised: 4, failed: 0 });
    await M.Assignment.updateOne({ id: 'ASG-ar' }, { $set: { similarityAlerts: false } });
    const again = await sweepSimilarity({ now, env: { LMS_EXAM_INTEGRITY_SCHOOLS: ON } as NodeJS.ProcessEnv, client: mockClient() });
    expect(again).toMatchObject({ assignments: 2, judged: 1, failed: 0, skipped: { alerts_off: 1 } });
    const late = await sweepSimilarity({ now: new Date('2026-12-20T12:00:00Z'), env: { LMS_EXAM_INTEGRITY_SCHOOLS: ON } as NodeJS.ProcessEnv, client: mockClient() });
    expect(late.assignments).toBe(0); // nothing submitted in the last 2 days
  });
});
