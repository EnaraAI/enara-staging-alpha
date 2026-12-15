import { readFileSync } from 'fs';
import { join } from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Long Arabic essays wait for the teacher (switch LMS_MISHKAT_LONG_ESSAY_REVIEW, off by default; grading-engine/longEssay.ts).
// The rule alone, and then the real grading run (processAttempt) on an in-memory MongoDB with the v3b model call stubbed (askForJson):
// a clean, confident, agreeing grade that would be released at once is held for the teacher only when the switch is on and the answer
// is an Arabic essay of 250 Arabic words or more. No network, no model.

let replies: unknown[] = [];
vi.mock('../../src/services/aiJson', () => ({
  askForJson: vi.fn(async (p: { validate: (v: unknown) => unknown }) => {
    const raw = replies.shift();
    if (raw instanceof Error) throw raw;
    return { value: p.validate(raw), model: 'test-model' };
  }),
  isAiConfigured: () => true,
}));

const L = await import('../../src/assessment/grading-engine/longEssay');
const { combineRuns, FLAG_REASONS } = await import('../../src/assessment/grading-engine/open');
const { rubricFor } = await import('../../src/assessment/rubrics/templates');
type RunResult = Parameters<typeof combineRuns>[0][number];

const SWITCH = 'LMS_MISHKAT_LONG_ESSAY_REVIEW';
const SENTENCE = 'أسرتي كبيرة. لي أخوان وأخت واحدة. نأكل العشاء معًا كل مساء، ونتحدث عن يومنا في المدرسة والعمل.'; // 17 Arabic words
const arabicEssay = (minWords: number) => { const parts: string[] = []; while (L.arabicWordCount(parts.join(' ')) < minWords) parts.push(SENTENCE); return parts.join(' '); };
const LONG = arabicEssay(L.LONG_ESSAY_MIN_WORDS); // 255 Arabic words
const SHORT = arabicEssay(60);
const ENGLISH = Array.from({ length: 40 }, () => 'My family is big and we eat dinner together every evening.').join(' ');
const arEssay = { type: 'essay' as const, language: 'ar' };
const rub = rubricFor('language', 'essay', 'ar')!.criteria;
const IDS = rub.map((c) => c.id);
const max = Object.fromEntries(rub.map((c) => [c.id, c.maxPoints]));
const run = (): RunResult => ({ proposalId: 'gp-1', status: 'proposed', criterionScores: IDS.map((c) => ({ criterionId: c, levelId: 'p2', points: 2 })), points: 10, confidence: 0.9, errorCodes: [], feedback: 'أحسنت.', scoreExplanation: 'واضحة.', strengths: [], improvements: [], flags: [], modelName: 'test-model' });
const clean = () => combineRuns([run(), run()], max);

describe('the rule (longEssay.ts)', () => {
  it('the switch is off unless set to "true", and the threshold is 250 Arabic words', () => {
    expect(L.LONG_ESSAY_SWITCH).toBe(SWITCH);
    expect(L.LONG_ESSAY_MIN_WORDS).toBe(250);
    expect(L.longEssayReviewOn({})).toBe(false);
    expect(L.longEssayReviewOn({ [SWITCH]: 'false' })).toBe(false);
    expect(L.longEssayReviewOn({ [SWITCH]: '1' })).toBe(false);
    expect(L.longEssayReviewOn({ [SWITCH]: ' TRUE ' })).toBe(true);
    expect(FLAG_REASONS).toContain('long_essay_review');
  });
  it('counts Arabic words only: digits and punctuation alone are not words, English words are not Arabic words', () => {
    expect(L.arabicWordCount(SENTENCE)).toBe(17);
    expect(L.arabicWordCount('افتتحت القناة عام ١٨٦٩ ، 1869 and then')).toBe(3);
    expect(L.arabicWordCount('')).toBe(0);
    expect(L.arabicWordCount(undefined)).toBe(0);
    expect(L.arabicWordCount(LONG)).toBeGreaterThanOrEqual(250);
  });
  it('an Arabic exam is ar or ar-XX; never en or a language that only starts with the letters "ar"', () => {
    for (const l of ['ar', 'AR', 'ar-SA', 'ar-EG']) expect(L.isArabicLanguage(l)).toBe(true);
    for (const l of ['en', 'arn', 'fr-AR', '', undefined]) expect(L.isArabicLanguage(l)).toBe(false);
  });
  it('matches an Arabic essay at or above the threshold; not short answers, English essays, or short Arabic essays', () => {
    expect(L.isLongArabicEssay(arEssay, LONG)).toBe(true);
    expect(L.isLongArabicEssay(arEssay, arabicEssay(250).split(/\s+/).slice(0, 250).join(' '))).toBe(true); // exactly 250
    expect(L.isLongArabicEssay(arEssay, arabicEssay(250).split(/\s+/).slice(0, 249).join(' '))).toBe(false); // 249
    expect(L.isLongArabicEssay(arEssay, SHORT)).toBe(false);
    expect(L.isLongArabicEssay({ type: 'short_answer', language: 'ar' }, LONG)).toBe(false);
    expect(L.isLongArabicEssay({ type: 'essay', language: 'en' }, ENGLISH)).toBe(false);
    expect(L.isLongArabicEssay({ type: 'essay', language: 'en' }, LONG)).toBe(false); // an English exam
    expect(L.isLongArabicEssay(arEssay, ENGLISH)).toBe(false); // an Arabic exam answered in English: no Arabic words
  });
  it('switch on and a long Arabic essay: flagged long_essay_review, the grade itself unchanged', () => {
    const g = clean();
    expect(g.flagged).toBe(false);
    const out = L.withLongEssayReview(g, arEssay, LONG, { [SWITCH]: 'true' });
    expect(out).toMatchObject({ flagged: true, flagReasons: ['long_essay_review'], points: 10, criterionScores: g.criterionScores, feedback: g.feedback, grader: g.grader });
    // Other flags kept, never added twice.
    const twice = L.withLongEssayReview({ ...out, flagReasons: ['graders_disagree', 'long_essay_review'] }, arEssay, LONG, { [SWITCH]: 'true' });
    expect(twice.flagReasons).toEqual(['graders_disagree', 'long_essay_review']);
  });
  it('off on lms-test (not in deploy/lms-test.flags.json) until the owner\'s go; on only in the E2E stack (scenario 84)', () => {
    const flags = readFileSync(join(__dirname, '../../../deploy/lms-test.flags.json'), 'utf8');
    expect(flags).not.toContain(SWITCH);
    expect(readFileSync(join(__dirname, '../../../e2e/docker-compose.yml'), 'utf8')).toMatch(/LMS_MISHKAT_LONG_ESSAY_REVIEW: "true"/);
  });
  it('switch off, or no match: the same grade back', () => {
    const g = clean();
    expect(L.withLongEssayReview(g, arEssay, LONG, {})).toBe(g);
    expect(L.withLongEssayReview(g, arEssay, SHORT, { [SWITCH]: 'true' })).toBe(g);
    expect(L.withLongEssayReview(g, { type: 'short_answer', language: 'ar' }, LONG, { [SWITCH]: 'true' })).toBe(g);
    expect(L.withLongEssayReview(g, { type: 'essay', language: 'en' }, ENGLISH, { [SWITCH]: 'true' })).toBe(g);
  });
});

// The teacher's view, rendered with the frontend's own React (as gradingReviewClarity.test.ts; the frontend has no test runner).
describe('the teacher\'s page (GradingReview.tsx): a plain long-essay line in the page\'s language', () => {
  const render = async (lang: 'ar' | 'en', flagReasons: string[]) => {
    const React = (await import('../../../frontend/node_modules/react')).default;
    const { renderToStaticMarkup } = await import('../../../frontend/node_modules/react-dom/server');
    const T = await import('../../../frontend/services/gradingReviewText');
    const G = await import('../../../frontend/pages/teaching/GradingReview');
    const item = {
      question: { id: 'q1', type: 'engine', text: 'اكتب مقالًا عن أسرتك.', rubric: { criteria: rub } },
      answerText: LONG,
      answer: { points: 9, maxPoints: 10, method: 'ai', grader: 'model:test-model', flagged: true, needsReview: true, flagReasons, confidence: 0.92,
        criterionScores: IDS.map((c) => ({ criterionId: c, levelId: 'p2', points: 2 })), criteria: IDS.map((c) => ({ code: c, points: 2, max: 2, scoredBy: 'model', reason: 'سبب' })), feedback: 'أحسنت.', scoreExplanation: 'واضحة.' },
    };
    return renderToStaticMarkup(React.createElement(G.AnswerReview as never, { item, attemptId: 'att-1', mode: 'view', onChanged: () => undefined, t: T.gradingText(lang) } as never));
  };
  it('Arabic: "مقال طويل: يحتاج مراجعة المعلم قبل اعتماد الدرجة" on its own line; no "تحتاج إلى مراجعتك" line when it is the only reason; never the code', async () => {
    const html = await render('ar', ['long_essay_review']);
    expect(html).toContain('data-testid="long-essay-flag">مقال طويل: يحتاج مراجعة المعلم قبل اعتماد الدرجة</p>');
    expect(html).not.toContain('data-testid="engine-flag"');
    expect(html).not.toMatch(/long_essay|long essay review/i);
  });
  it('English: "Long essay: needs teacher review before the grade is released."; other reasons stay in "Needs your check"', async () => {
    const html = await render('en', ['graders_disagree', 'long_essay_review']);
    expect(html).toContain('data-testid="long-essay-flag">Long essay: needs teacher review before the grade is released.</p>');
    expect(html).toMatch(/data-testid="engine-flag">Needs your check: the two graders disagree by 2 or more levels · confidence 92%/);
    expect(html).not.toMatch(/long_essay|long essay review/i);
  });
  it('no long-essay flag: no long-essay line; the "Needs your check" line as before', async () => {
    const html = await render('en', ['low_confidence']);
    expect(html).not.toContain('long-essay-flag');
    expect(html).toContain('Needs your check: the grader was not sure');
  });
});

describe('the grading run (processAttempt): a long Arabic essay is never released on its own', () => {
  let mongo: MongoMemoryServer;
  let M: Record<string, mongoose.Model<any>>;
  const env = { ...process.env };
  const reply = () => ({
    criteria: IDS.map((c) => ({ criterionId: c, levelId: c === 'mechanics' ? 'p1' : 'p2', evidence: ['أسرتي كبيرة.'], rationale: `سبب ${c}` })),
    errorCodes: [], confidence: 0.92, scoreExplanation: 'إجابة واضحة ومنظمة.', strengths: ['تجيب عن السؤال'], improvements: ['انتبه لعلامات الترقيم'], feedback: 'أحسنت. انتبه لعلامات الترقيم.', flags: [],
  });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false',
    });
    (await import('../../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    M = {
      Institution: (await import('../../src/models/Institution')).Institution,
      Assignment: (await import('../../src/models/Assignment')).Assignment,
      AssessmentAttempt: (await import('../../src/models/AssessmentAttempt')).AssessmentAttempt,
      AssessmentVersion: (await import('../../src/models/Assessment')).AssessmentVersion,
    } as Record<string, mongoose.Model<any>>;
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
  beforeEach(async () => {
    await Promise.all(Object.values(M).map((m) => m.deleteMany({})));
    (await import('../../src/services/featureFlags')).forgetFeatureFlags();
    process.env.ENARA_ENGINE_V2 = 'assessGrading'; // the engine grades with v3b only (no Mishkat, no rules-first)
    delete process.env[SWITCH];
    replies = [];
  });
  afterEach(() => { for (const k of ['ENARA_ENGINE_V2', SWITCH]) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } });

  async function submitted(id: string, answer: string, engine: { type: string; domain: string; language: string } = { type: 'essay', domain: 'language', language: 'ar' }) {
    const { questionPoints } = await import('../../src/services/assessmentVersions');
    const q = { id: 'q1', type: 'engine', text: 'اكتب مقالًا عن أسرتك.', engine, rubric: { criteria: rubricFor(engine.domain as 'language', engine.type as 'essay', engine.language)!.criteria } };
    if (!(await M.Institution.exists({ id: 'school-a' }))) await M.Institution.create({ id: 'school-a', name: 'A', features: { teaching_workflow_enabled: true, ai_grading_enabled: true } });
    await M.AssessmentVersion.create({ assessmentId: `as-${id}`, institutionId: 'school-a', version: 1, title: 'Essay', subject: 'Arabic', questions: [q], totalPoints: questionPoints(q as never) });
    await M.Assignment.create({ id: `asg-${id}`, institutionId: 'school-a', assessmentId: `as-${id}`, assessmentVersion: 1, title: 'Essay', classId: 'cls', state: 'published',
      opensAt: new Date(Date.now() - 3_600_000), dueAt: new Date(Date.now() + 3_600_000), createdBy: 't', releasePolicy: 'auto' });
    await M.AssessmentAttempt.create({ id, assessmentId: `as-${id}`, assessmentTitle: 'Essay', subject: 'Arabic', studentId: 'stu', institutionId: 'school-a', status: 'submitted',
      assignmentId: `asg-${id}`, assessmentVersion: 1, gradingStatus: 'grading_queued', submittedAt: new Date(), startedAt: new Date(),
      answers: [{ questionId: 'q1', studentAnswer: answer, maxPoints: questionPoints(q as never) }] });
  }
  const grade = async (id: string) => (await import('../../src/services/autoGrading')).processAttempt(id);
  const read = (id: string) => M.AssessmentAttempt.findOne({ id }).lean() as Promise<any>;

  it('switch off: the same long Arabic essay with a clean grade is released at once (today\'s behaviour)', async () => {
    await submitted('att-off', LONG);
    replies = [reply(), reply()];
    expect(await grade('att-off')).toBe('released');
    const t = await read('att-off');
    expect(t.gradingStatus).toBe('released');
    expect(t.answers[0].flagReasons ?? []).not.toContain('long_essay_review');
  });

  it('switch on: held for the teacher (needs_review), flagged long_essay_review; the grade is still computed as the suggestion; not released', async () => {
    process.env[SWITCH] = 'true';
    await submitted('att-on', LONG);
    replies = [reply(), reply()];
    expect(await grade('att-on')).toBe('review');
    const t = await read('att-on');
    expect(t.gradingStatus).toBe('needs_review');
    expect(t.releasedAt).toBeFalsy();
    expect(t.finalizedAt).toBeFalsy();
    expect(t.score).toBeUndefined();
    expect(t.history.map((h: any) => h.action)).not.toContain('released');
    expect(t.history.map((h: any) => h.action)).toContain('flagged_for_teacher');
    expect(t.answers[0]).toMatchObject({ flagged: true, needsReview: true, flagReasons: ['long_essay_review'], points: 9, method: 'ai', grader: 'model:test-model', feedback: 'أحسنت. انتبه لعلامات الترقيم.' });
    expect(t.totalPoints).toBe(9);
  });

  it('switch on: a short Arabic essay, an English essay and an Arabic short answer are released as before', async () => {
    process.env[SWITCH] = 'true';
    await submitted('att-short', SHORT);
    replies = [reply(), reply()];
    expect(await grade('att-short')).toBe('released');

    await submitted('att-en', ENGLISH, { type: 'essay', domain: 'language', language: 'en' });
    replies = [{ ...reply(), criteria: IDS.map((c) => ({ criterionId: c, levelId: c === 'mechanics' ? 'p1' : 'p2', evidence: ['My family is big'], rationale: 'ok' })), feedback: 'Well done. Check your punctuation.', scoreExplanation: 'Clear.', strengths: ['Clear'], improvements: ['Punctuation'] }];
    replies.push(replies[0]);
    // The learner's screen language follows the item (English) here, so the feedback is in English.
    expect(await grade('att-en')).toBe('released');

    const saRub = rubricFor('language', 'short_answer', 'ar')!.criteria;
    await submitted('att-sa', LONG, { type: 'short_answer', domain: 'language', language: 'ar' });
    const sa = () => ({ ...reply(), criteria: saRub.map((c) => ({ criterionId: c.id, levelId: c.levels[c.levels.length - 1].id, evidence: ['أسرتي كبيرة.'], rationale: 'سبب' })) });
    replies = [sa(), sa()];
    expect(await grade('att-sa')).toBe('released');
    for (const id of ['att-short', 'att-en', 'att-sa']) expect((await read(id)).answers[0].flagReasons ?? []).not.toContain('long_essay_review');
  });
});
