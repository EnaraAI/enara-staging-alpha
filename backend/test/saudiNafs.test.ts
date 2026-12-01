import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkItem, similarity } from '../src/saudi/nafs/checks';
import { derivedShares, findOutcome, frameworkFor, NAFS_AI_DRAFT_LABEL, NAFS_COUNTS, NAFS_DISCLAIMER, NAFS_OFFICIAL_FORMS, NAFS_QUESTION_COUNTS, NAFS_SHARE_LABEL, nafsGradeFor, nafsLevelOf, placeOf } from '../src/saudi/nafs/framework';
import { NAFS_CATALOGUE } from '../src/saudi/nafs/outcomes2026';
import { OFFICIAL_FORMS } from '../src/saudi/nafs/officialForms2026';
import { balanceShares, formDistribution, listOfficial, FORM_DIST_LABEL } from '../src/saudi/nafs/officialForms';
import fs from 'fs';
import path from 'path';
import { SA_NAFS_EXTRA, SA_NAFS_ITEMS, SAUDI_SCHOOL_ID } from '../src/maintenance/fullSeed/saudiPlan';

// Saudi pack PR 12: NAFS-style practice. The model is never called: askForJson is mocked.
const ai = vi.hoisted(() => ({ calls: [] as { feature: string; user: string }[], fail: false as false | string, reply: null as unknown, replies: [] as unknown[], judge: [] as unknown[], judgeDefault: { answer: 0, correctCount: 1, outcome: 5, rubric: 5, reasons: [] } as unknown }));
vi.mock('../src/services/aiJson', async (orig) => ({
  ...(await orig<typeof import('../src/services/aiJson')>()),
  askForJson: vi.fn(async (p: { feature: string; user: string; validate: (v: unknown) => unknown }) => {
    ai.calls.push({ feature: p.feature, user: p.user });
    if (ai.fail) throw Object.assign(new Error('refused'), { code: ai.fail });
    // PR 15: the judge answers from its own queue (default: agrees with option 0, full marks); a queued generator reply comes first.
    if (p.feature === 'sa_nafs_judge') return { model: 'mock-judge', value: p.validate(ai.judge.length ? ai.judge.shift() : ai.judgeDefault) };
    return { model: 'mock', value: p.validate(ai.replies.length ? ai.replies.shift() : ai.reply) };
  }),
}));
const good = { stem: 'إذا كانت ص = 3، فما قيمة العبارة 2ص + 4؟', options: ['10', '9', '7', '14'], answerIndex: 0 };

describe('the framework (official domains, 2026) and the free checks', () => {
  it('the official 2026 catalogue: 149 outcomes and 533 indicators, per subject and grade as published', () => {
    expect(NAFS_COUNTS).toEqual({ outcomes: 149, indicators: 533 });
    const count = (k: string, g: number) => NAFS_CATALOGUE.find((s) => s.key === k)!.grades.find((x) => x.grade === g)!.branches.flatMap((b) => b.subBranches.flatMap((sb) => sb.outcomes));
    expect([[3, 6, 9].map((g) => count('reading', g).length), [3, 6, 9].map((g) => count('math', g).length), [6, 9].map((g) => count('science', g).length)]).toEqual([[3, 3, 3], [13, 21, 25], [33, 48]]);
    for (const s of NAFS_CATALOGUE) for (const g of s.grades) for (const o of g.branches.flatMap((b) => b.subBranches.flatMap((sb) => sb.outcomes))) {
      expect(o.code).toMatch(new RegExp(`^${g.grade}-${s.domainCode}-\\d-\\d-\\d+$`));
      expect(o.indicators.length).toBeGreaterThan(0);
    }
    expect(frameworkFor(3).map((s) => [s.key, s.questions])).toEqual([['reading', 20], ['math', 20]]);
    expect(frameworkFor(9).map((s) => [s.key, s.questions])).toEqual([['reading', 20], ['math', 25], ['science', 25]]);
    expect(NAFS_QUESTION_COUNTS[6]).toEqual({ reading: 20, math: 25, science: 25 });
    expect([1, 3, 4, 7, 9, 10].map(nafsGradeFor)).toEqual([3, 3, 6, 9, 9, null]);
    expect([1, 3, 6].map((b) => nafsLevelOf(b, 'reading').label)).toEqual(['المعرفة والفهم', 'التطبيق', 'الاستدلال']);
    expect(nafsLevelOf(2, 'math').label).toBe('المعرفة');
    expect(NAFS_DISCLAIMER).toBe('تدريب على نمط نافس — ليست أسئلة رسمية');
  });

  it('quirks as published: reading codes under الفهم القرائي, the unnamed G6 sub-branch 3-3, «الإحصاء والاحتمالات»', () => {
    const r = findOutcome('9-2-1-1-2')!;
    expect([r.branch.code, r.subBranch.code, r.subBranch.name]).toEqual(['2', '2-1', 'الفهم القرائي']);
    expect(findOutcome('6-4-3-3-1')!.subBranch.name).toBeNull();
    expect(frameworkFor(6).find((s) => s.key === 'math')!.branches[2].subBranches.find((sb) => sb.code === '3-3')).toMatchObject({ named: false, name: 'مجال فرعي بلا اسم في الوثيقة الرسمية' });
    for (const g of [3, 6, 9] as const) expect(frameworkFor(g).find((s) => s.key === 'math')!.branches[3].name).toBe('الإحصاء والاحتمالات');
    expect(JSON.stringify(NAFS_CATALOGUE)).not.toContain('البيانات والاحتمالات');
    expect(findOutcome('9-5-2-1-9')).toBeNull(); // English-only outcome: the Arabic edition is followed
  });

  it('derived shares (not official weights) from the number of outcomes; the official forms are links only', () => {
    expect(NAFS_SHARE_LABEL).toBe('مشتق من عدد النواتج — ليس وزناً رسمياً');
    expect(derivedShares('math', 9).map((x) => [x.branch, x.outcomes, x.share])).toEqual([['1', 5, 20], ['2', 7, 28], ['3', 10, 40], ['4', 3, 12]]);
    expect(derivedShares('science', 6).map((x) => x.outcomes)).toEqual([11, 13, 9]);
    expect(derivedShares('math', 9).reduce((n, x) => n + x.notionalItems, 0)).toBeCloseTo(25, 0);
    expect(NAFS_OFFICIAL_FORMS.forms).toHaveLength(12);
    expect(NAFS_OFFICIAL_FORMS.forms.every((f) => f.url.startsWith('https://media.etec.gov.sa/media/'))).toBe(true);
    expect(NAFS_OFFICIAL_FORMS.guide.url).toContain('t01bnlik');
  });

  it('items written before PR 13 (ENARA keys) still find their branch and sub-branch', () => {
    const p = placeOf({ subject: 'math', grade: 9, domain: 'algebra', subdomain: 'expressions' });
    expect([p.branch?.code, p.subBranch?.code, p.outcome]).toEqual(['2', '2-2', null]);
  });

  it('one correct answer: four distinct options and an answer', () => {
    expect(checkItem(good, 9).ok).toBe(true);
    expect(checkItem({ ...good, options: ['10', '9', '7'] }, 9).problems.join()).toMatch(/أربعة بدائل/);
    expect(checkItem({ ...good, options: ['10', '10', '7', '14'] }, 9).problems.join()).toMatch(/مكررة/);
    expect(checkItem({ ...good, options: ['عشرة', 'عَشَرة', 'سبعة', 'أربعة'] }, 9).problems.join()).toMatch(/مكررة/); // after Arabic normalisation
    expect(checkItem({ ...good, answerIndex: 5 }, 9).problems.join()).toMatch(/إجابة صحيحة/);
  });

  it('distractors, readability, Arabic, and similarity to the official samples', () => {
    expect(checkItem({ ...good, options: ['10', '9', 'كل ما سبق', '14'] }, 9).problems.join()).toMatch(/كل ما سبق/);
    expect(checkItem({ ...good, options: ['القيمة تساوي عشرة لأن ضعف ثلاثة ستة ونضيف إليها أربعة', '9', '7', '14'] }, 9).warnings.join()).toMatch(/أطول بكثير/);
    const long = `${'كلمة '.repeat(40)}؟`;
    expect(checkItem({ ...good, stem: long }, 3).warnings.join()).toMatch(/طويل لهذا الصف/);
    expect(checkItem({ ...good, stem: 'What is the value of 2y + 4 when y = 3?' , options: ['ten', 'nine', 'seven', 'four'] }, 9).problems.join()).toMatch(/بالعربية/);
    const copied = checkItem({ stem: 'ما مرادف كلمة (عابرة)؟', options: ['ثابتة', 'طارئة', 'مضطربة', 'أصيلة'], answerIndex: 1 }, 6);
    expect(copied.problems.join()).toMatch(/سؤال نموذجي رسمي/);
    expect(checkItem(good, 9, [good.stem]).warnings.join()).toMatch(/يشبه سؤالاً آخر/);
    expect(similarity('القراءة غذاء العقل', 'قراءة غذاء العقل')).toBe(1);
  });

  it('the seeded demo items pass the checks and target official outcomes (maths, reading, science)', () => {
    for (const it of SA_NAFS_ITEMS) { expect(checkItem({ stem: it.stem, options: it.options, answerIndex: it.answer }, 9), it.key).toMatchObject({ ok: true }); expect(findOutcome(it.outcome)!.subject.key).toBe('math'); }
    for (const it of SA_NAFS_EXTRA) { expect(checkItem({ stem: it.stem, passage: it.passage, options: it.options, answerIndex: it.answer }, 9), it.key).toMatchObject({ ok: true }); expect(findOutcome(it.outcome)!.subject.key).toBe(it.subject); }
  });
});

describe('PR 15: rubric, few-shot and the E2E stand-in guard', () => {
  it('a rubric per subject and grade, derived from the forms and labelled; few-shot examples are official text items of the same subject and grade', async () => {
    const { NAFS_RUBRICS, RUBRIC_LABEL, rubricBrief } = await import('../src/saudi/nafs/rubric2026');
    const { fewShot } = await import('../src/saudi/nafs/judge');
    expect(NAFS_RUBRICS.map((r) => `${r.subject}:${r.grade}`).sort()).toEqual(['math:3', 'math:6', 'math:9', 'reading:3', 'reading:6', 'reading:9', 'science:6', 'science:9']);
    expect(RUBRIC_LABEL).toBe('مستنتج من نماذج التهيئة — ليس معياراً رسمياً');
    expect(rubricBrief(NAFS_RUBRICS[0])).toContain('أ، ب، ج، د');
    const ex = fewShot('math', 9, '1');
    expect(ex.length).toBeGreaterThanOrEqual(2);
    expect(ex.length).toBeLessThanOrEqual(3);
    for (const e of ex) { const o = OFFICIAL_FORMS.flatMap((f) => f.items).find((i) => i.id === e.id)!; expect(o.textStatus).toBe('clean'); expect(o.subject).toBe('math'); }
    expect(ex[0].branch).toBe('1'); // the same branch first
  });
  it('the stand-in model runs only with its switch AND a local test database', async () => {
    const { mockAiOn } = await import('../src/saudi/nafs/nafsModel');
    expect(mockAiOn({ LMS_E2E_MOCK_AI: 'true' } as NodeJS.ProcessEnv, 'mongodb://enara-lms-test.local:27017/enara_staging_alpha')).toBe(true);
    expect(mockAiOn({ LMS_E2E_MOCK_AI: 'true' } as NodeJS.ProcessEnv, 'mongodb+srv://u:p@cluster0.abcde.mongodb.net/enara_staging_alpha')).toBe(false);
    expect(mockAiOn({} as NodeJS.ProcessEnv, 'mongodb://enara-lms-test.local:27017/x')).toBe(false);
  });
});

describe('the official practice forms (copied, read-only source)', () => {
  it('12 forms, 260 items, every item with a key, its source (title, year, URL) and its printed crop', () => {
    expect(OFFICIAL_FORMS).toHaveLength(12);
    expect(OFFICIAL_FORMS.map((f) => f.items.length).reduce((a, b) => a + b, 0)).toBe(260);
    expect(OFFICIAL_FORMS.filter((f) => f.lang === 'ar').map((f) => [f.grade, f.form, f.items.length])).toEqual(expect.arrayContaining([[3, 'A', 13], [3, 'B', 13], [6, 'A', 28], [6, 'B', 27], [9, 'A', 26], [9, 'B', 27]]));
    for (const f of OFFICIAL_FORMS) {
      expect(f.url).toMatch(/^https:\/\/media\.etec\.gov\.sa\/media\//); expect(f.year).toBe(2026); expect(f.title).toBeTruthy();
      for (const i of f.items) {
        expect(i.key, i.id).not.toBeNull();
        expect(fs.existsSync(path.join(__dirname, '../../frontend/public', i.image)), i.image).toBe(true);
        if (i.outcome) expect(findOutcome(i.outcome)!.subject.key).toBe(i.subject);
      }
    }
    const v = listOfficial({ grade: 9, subject: 'math', lang: 'ar' });
    expect(v.label).toBe('نماذج تهيئة رسمية — هيئة تقويم التعليم والتدريب');
    expect(v.items.every((i) => i.source.url && i.source.year === 2026 && i.source.title)).toBe(true);
    // the verified sample (rendered pages): G9 form A, item 1 (ratio) and item 21 (synonym)
    const a1 = listOfficial({ grade: 9, subject: 'math', lang: 'ar' }).items.find((i) => i.id === 'etec-zhpbzrhn-01')!;
    expect(a1).toMatchObject({ options: ['٣٥', '٢٨', '٢٥', '٢٤'], answerIndex: 0, usable: true });
    const r21 = listOfficial({ grade: 9, subject: 'reading', lang: 'ar' }).items.find((i) => i.id === 'etec-zhpbzrhn-21')!;
    expect(r21).toMatchObject({ options: ['نافعة', 'جاهزة', 'باعثة', 'ساعية'], answerIndex: 2, outcome: '9-2-1-1-1', mapping: 'واضح' });
  });

  it('the forms distribution: by branch, with its basis; the forms are short, so balancing keeps the outcome shares', () => {
    const d = formDistribution('math', 9);
    expect(d).toMatchObject({ items: 20, officialQuestions: 25, fullLength: false, label: FORM_DIST_LABEL, mapping: 'تقديري' });
    expect(d.branches.reduce((n, b) => n + b.n, 0)).toBe(20);
    expect(d.note).toMatch(/قصيرة/);
    expect(balanceShares('math', 9)).toMatchObject({ basis: 'outcomes' });
  });
});

describe('items, approval, practice test and readiness (in-memory database)', () => {
  let mongo: MongoMemoryServer;
  let N: typeof import('../src/saudi/nafs/nafs');
  const math = { id: '', role: 'teacher' }; const manager = { id: 'mgr', role: 'academic_manager' };
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h',
      JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173', ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key',
      AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
      UPLOAD_DIR: fs.mkdtempSync(path.join(require('os').tmpdir(), 'sa-nafs-')),
    });
    (await import('../src/config/env')).resetConfigForTests();
    await mongoose.connect(mongo.getUri());
    await (await import('../src/maintenance/fullSeed/run')).runSaudiSeed('saudi-nafs-test-pw', new Date('2026-11-30T12:00:00Z'));
    math.id = String((await mongoose.connection.collection('users').findOne({ email: 'noura.alotaibi@riyadh.school.enara.app' }))!._id);
    N = await import('../src/saudi/nafs/nafs');
  }, 120_000);
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
  beforeEach(() => { ai.calls.length = 0; ai.fail = false; ai.reply = null; ai.replies.length = 0; ai.judge.length = 0; });

  it('AI drafts (mocked) target one outcome and its indicators: «مسودة للمعلم», checked, never approved by themselves', async () => {
    const dup = { stem: 'ما ناتج 5 × (-2)؟', options: ['-10', '10', '-10', '3'], answerIndex: 0 };
    ai.replies.push({ items: [good, dup] }, { items: [dup] }); // the retry (PR 15) returns the same faulty item
    const r = await N.generateItems(math, SAUDI_SCHOOL_ID, { outcome: '9-4-2-2-1', bloom: 3, count: 2 });
    expect(ai.calls[0].feature).toBe('sa_nafs_items');
    expect(ai.calls[0].user).toContain('9-4-2-2-1');
    for (const ind of findOutcome('9-4-2-2-1')!.outcome.indicators) expect(ai.calls[0].user).toContain(ind);
    expect(r.items).toHaveLength(2);
    expect(r.items.every((i) => i.status === 'draft' && i.outcome === '9-4-2-2-1' && i.branch === '2' && i.subBranch === '2-2' && i.bloom === 3 && i.label === NAFS_AI_DRAFT_LABEL)).toBe(true);
    expect(r.items[0].checks.ok).toBe(true);
    expect(r.items[1].checks.ok).toBe(false); // duplicate options
    await expect(N.reviewItem(math, SAUDI_SCHOOL_ID, r.items[1].id, 'approve')).rejects.toThrow(/لا يمكن اعتماد/);
    const ok = await N.reviewItem(math, SAUDI_SCHOOL_ID, r.items[0].id, 'approve');
    expect(ok).toMatchObject({ status: 'approved', label: null });
    const edited = await N.saveItem(math, SAUDI_SCHOOL_ID, { outcome: '9-4-2-2-1', bloom: 3, ...good, stem: 'إذا كانت ص = 5، فما قيمة العبارة 2ص + 4؟', options: ['14', '9', '7', '10'] }, ok.id);
    expect(edited.status).toBe('draft'); // an edit needs approval again
    await expect(N.generateItems(math, SAUDI_SCHOOL_ID, { outcome: '9-9-9-9-9', bloom: 3 })).rejects.toThrow(/ناتج تعلم/);
    await expect(N.generateItems(manager, SAUDI_SCHOOL_ID, { outcome: '9-4-2-2-1', bloom: 3 })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('science and reading: outcome-level items (G6 science, G3 reading)', async () => {
    ai.reply = { items: [{ stem: 'أي أجزاء النبات يمتص الماء من التربة؟', options: ['الجذر', 'الورقة', 'الزهرة', 'الثمرة'], answerIndex: 0 }] };
    const sc = await N.generateItems(math, SAUDI_SCHOOL_ID, { outcome: '6-5-1-1-1', bloom: 2, count: 1 });
    expect(sc.items[0]).toMatchObject({ subject: 'science', grade: 6, branch: '1', outcome: '6-5-1-1-1' });
    const rd = await N.saveItem(math, SAUDI_SCHOOL_ID, { outcome: '3-2-1-1-2', bloom: 2, passage: 'ذهبت سارة إلى السوق مع أمها، واشترت تفاحاً أحمر وخبزاً طازجاً، ثم عادتا إلى البيت.', stem: 'ماذا اشترت سارة من السوق؟', options: ['تفاحاً وخبزاً', 'حليباً وجبناً', 'لحماً وأرزاً', 'ماءً وعصيراً'], answerIndex: 0 });
    expect(rd).toMatchObject({ subject: 'reading', grade: 3, branch: '2', subBranch: '2-1', subBranchLabel: 'الفهم القرائي', draftedBy: 'teacher', label: null });
  });

  it('PR 15: the brief carries the rubric (derived from the forms) and 2-3 official items of the same subject and grade; each draft is judged and shows its score', async () => {
    ai.reply = { items: [{ stem: 'إذا كانت قيمة س = 6، فما قيمة العبارة 2س + 5؟', options: ['17', '11', '13', '22'], answerIndex: 0 }] };
    const r = await N.generateItems(math, SAUDI_SCHOOL_ID, { outcome: '9-4-2-2-1', bloom: 3, count: 1 });
    const gen = ai.calls.filter((c) => c.feature === 'sa_nafs_items');
    expect(gen).toHaveLength(1);
    expect(gen[0].user).toContain('مستنتج من نماذج التهيئة — ليس معياراً رسمياً');
    expect(gen[0].user).toContain('أمثلة من نماذج التهيئة الرسمية');
    expect(r.examples.length).toBeGreaterThanOrEqual(2);
    expect(r.examples.every((id: string) => id.startsWith('etec-'))).toBe(true);
    expect(ai.calls.filter((c) => c.feature === 'sa_nafs_judge')).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ status: 'draft', label: 'مسودة للمعلم', judge: { score: 100, pass: true, flagged: false, attempts: 1, keyAgrees: true } });
  });

  it('PR 15: a failed item is regenerated once; failing again, it still reaches the teacher, flagged with the reasons; the teacher approves it', async () => {
    ai.replies.push({ items: [{ stem: 'إذا كانت قيمة س = 3، فما قيمة العبارة 4س − 2؟', options: ['10', '12', '14', '8'], answerIndex: 0 }] });
    ai.replies.push({ items: [{ stem: 'إذا كانت قيمة س = 2، فما قيمة العبارة 5س + 1؟', options: ['11', '10', '12', '9'], answerIndex: 0 }] });
    ai.judge.push({ answer: 2, correctCount: 1, outcome: 3, rubric: 4, reasons: ['المفتاح المقصود غير صحيح'] }, { answer: 0, correctCount: 2, outcome: 3, rubric: 3, reasons: ['بديلان صحيحان'] });
    const r = await N.generateItems(math, SAUDI_SCHOOL_ID, { outcome: '9-4-2-2-1', bloom: 3, count: 1 });
    expect(ai.calls.map((c) => c.feature)).toEqual(['sa_nafs_items', 'sa_nafs_judge', 'sa_nafs_items', 'sa_nafs_judge']);
    expect(ai.calls[2].user).toContain('ملاحظات المحكّم على محاولة سابقة');
    const it = r.items[0];
    expect(it.judge).toMatchObject({ pass: false, flagged: true, attempts: 2 });
    expect(it.judge!.reasons.join(' ')).toMatch(/حلّ المحكّم السؤال|المفتاح المقصود غير صحيح/); // the better of the two attempts is kept, with its reasons
    const ok = await N.reviewItem(math, SAUDI_SCHOOL_ID, it.id, 'approve'); // the teacher decides
    expect(ok.status).toBe('approved');
  });

  it('PR 15: a failed item that passes on the retry is kept, not flagged', async () => {
    ai.replies.push({ items: [{ stem: 'إذا كانت قيمة س = 4، فما قيمة العبارة 3س + 1؟', options: ['13', '12', '15', '7'], answerIndex: 1 }] });
    ai.replies.push({ items: [{ stem: 'إذا كانت قيمة س = 5، فما قيمة العبارة 2س − 3؟', options: ['7', '13', '10', '5'], answerIndex: 0 }] });
    ai.judge.push({ answer: 0, correctCount: 1, outcome: 4, rubric: 4, reasons: [] });
    const r = await N.generateItems(math, SAUDI_SCHOOL_ID, { outcome: '9-4-2-2-1', bloom: 3, count: 1 });
    expect(r.items[0]).toMatchObject({ stem: 'إذا كانت قيمة س = 5، فما قيمة العبارة 2س − 3؟', judge: { pass: true, flagged: false, attempts: 2 } });
  });

  it('a cap reached: no items and the Arabic notice', async () => {
    ai.fail = 'AI_BUDGET_EXCEEDED';
    const r = await N.generateItems(math, SAUDI_SCHOOL_ID, { outcome: '9-4-2-2-1', bloom: 3 });
    expect(r.items).toEqual([]);
    expect(r.notice).toMatch(/الحدّ اليومي/);
  });

  it('a practice test takes approved items only and carries the disclaimer', async () => {
    const drafts = (await N.listItems(math, SAUDI_SCHOOL_ID, { status: 'draft' })).items;
    await expect(N.buildPractice(math, SAUDI_SCHOOL_ID, { itemIds: [drafts[0].id], curriculumId: 'CUR-SA-MATH' })).rejects.toThrow(/المعتمدة/);
    const approved = (await N.listItems(math, SAUDI_SCHOOL_ID, { status: 'approved', grade: 9, subject: 'math' })).items;
    const t = await N.buildPractice(math, SAUDI_SCHOOL_ID, { itemIds: approved.slice(0, 3).map((i) => i.id), curriculumId: 'CUR-SA-MATH' });
    expect(t.title.startsWith(NAFS_DISCLAIMER)).toBe(true);
    const a = await mongoose.connection.collection('assessments').findOne({ id: t.assessmentId });
    expect(a).toMatchObject({ lifecycle: 'draft', assessmentKind: 'practice' });
    expect(a!.questions.map((q: { options: string[] }) => q.options.length)).toEqual([4, 4, 4]);
    await expect(N.buildPractice(math, SAUDI_SCHOOL_ID, { itemIds: [approved[0].id], curriculumId: 'CUR-SA-SCI' })).rejects.toThrow(/موادك/);
  });

  it('balanced choice for a practice test by the derived shares (labelled), from approved items only', async () => {
    const b = await N.suggestBalance(math, SAUDI_SCHOOL_ID, { grade: 9, subject: 'math', n: 25 });
    expect(b.label).toBe(NAFS_SHARE_LABEL);
    expect(b.plan.map((p) => [p.branch, p.want])).toEqual([['1', 5], ['2', 7], ['3', 10], ['4', 3]]);
    expect(b.plan.reduce((n, p) => n + p.got, 0)).toBe(b.ids.length);
    const approved = new Set((await N.listItems(math, SAUDI_SCHOOL_ID, { status: 'approved' })).items.map((i) => i.id));
    expect(b.ids.every((id) => approved.has(id))).toBe(true);
    expect(N.balancedPick([{ id: 'a', branch: '1', outcome: 'x' }, { id: 'b', branch: '1', outcome: 'x' }, { id: 'c', branch: '1', outcome: 'y' }], 'math', 9, 10).ids.slice(0, 2).sort()).toEqual(['a', 'c']); // spread over outcomes
  });

  it('a practice test may take official items the teacher picks, labelled with their source; an image-only one goes in as its printed crop (PR 14)', async () => {
    const all = listOfficial({ grade: 9, subject: 'math', lang: 'ar' }).items;
    const text = all.filter((i) => i.usable && !i.imageOnly).slice(0, 2);
    const fig = all.find((i) => i.imageOnly)!;
    expect(all.every((i) => i.usable)).toBe(true); // every official item has a key
    const t = await N.buildPractice(math, SAUDI_SCHOOL_ID, { itemIds: [...text.map((i) => i.id), fig.id], curriculumId: 'CUR-SA-MATH' });
    expect(t).toMatchObject({ questions: 3, official: 3 });
    expect(t.title).toContain('نماذج تهيئة رسمية — هيئة تقويم التعليم والتدريب');
    expect(t.title).not.toContain('ليست أسئلة رسمية');
    const a = await mongoose.connection.collection('assessments').findOne({ id: t.assessmentId });
    expect(a!.questions[0].text).toContain('(نماذج تهيئة رسمية — هيئة تقويم التعليم والتدريب:');
    const q = a!.questions.find((x: { id: string }) => x.id === fig.id);
    expect(q).toMatchObject({ options: ['أ', 'ب', 'ج', 'د'], correctAnswer: ['أ', 'ب', 'ج', 'د'][fig.answerIndex!], image: { url: fig.image } });
    expect(q.image.alt).toContain('كما طُبع');
    const { gradeAnswers } = await import('../src/services/grading');
    const g = gradeAnswers([q], { [fig.id]: q.correctAnswer }) as unknown as { isCorrect?: boolean; points?: number }[] | Record<string, unknown>;
    expect(JSON.stringify(g)).toMatch(/"isCorrect":true/); // scoring unchanged: the letter is the key
    expect(await mongoose.connection.collection('sa_nafs_items').countDocuments({ id: /^etec-/ })).toBe(0); // never copied into the school bank
  });

  it('a teacher uploads an image for her item (png/jpg/webp, up to 2 MB, alt text); it is served as media and carried into the test (PR 14)', async () => {
    const it = await N.saveItem(math, SAUDI_SCHOOL_ID, { outcome: '9-4-3-1-3', bloom: 3, stem: 'في المثلث القائم المرسوم، ما طول الوتر بالسنتيمتر؟', options: ['5', '7', '6', '4'], answerIndex: 0 });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const file = (name: string, buf: Buffer, mimetype = 'image/png') => ({ originalname: name, mimetype, size: buf.length, buffer: buf });
    await expect(N.setItemImage(math, SAUDI_SCHOOL_ID, it.id, file('a.png', png), '')).rejects.toThrow(/النص البديل/);
    await expect(N.setItemImage(math, SAUDI_SCHOOL_ID, it.id, file('a.gif', png, 'image/gif'), 'مثلث')).rejects.toMatchObject({ statusCode: 415 });
    await expect(N.setItemImage(math, SAUDI_SCHOOL_ID, it.id, file('a.png', Buffer.alloc(3 * 1024 * 1024)), 'مثلث')).rejects.toMatchObject({ statusCode: 413 });
    await expect(N.setItemImage(math, SAUDI_SCHOOL_ID, it.id, file('a.png', Buffer.from('not a png at all')), 'مثلث')).rejects.toMatchObject({ statusCode: 415 });
    const withImg = await N.setItemImage(math, SAUDI_SCHOOL_ID, it.id, file('triangle.png', png), 'مثلث قائم ضلعاه 3 سم و4 سم');
    expect(withImg.image).toMatchObject({ alt: 'مثلث قائم ضلعاه 3 سم و4 سم', url: expect.stringMatching(/^\/api\/sa-public\/question-image\/[0-9a-f-]{36}$/) });
    expect(withImg.status).toBe('draft');
    const served = await N.questionImage(withImg.image!.url.split('/').pop()!);
    expect(served).toMatchObject({ mime: 'image/png' });
    expect(served!.body.equals(png)).toBe(true);
    expect(await N.questionImage('not-an-id')).toBeNull();
    await N.reviewItem(math, SAUDI_SCHOOL_ID, it.id, 'approve');
    const t = await N.buildPractice(math, SAUDI_SCHOOL_ID, { itemIds: [it.id], curriculumId: 'CUR-SA-MATH' });
    const a = await mongoose.connection.collection('assessments').findOne({ id: t.assessmentId });
    expect(a!.questions[0].image).toEqual({ url: withImg.image!.url, alt: 'مثلث قائم ضلعاه 3 سم و4 سم' });
  });

  it('readiness per class and per student by branch, sub-branch and outcome (seeded released practice test of 7A)', async () => {
    const r = await N.readiness(math, SAUDI_SCHOOL_ID, { classId: 'CLS-SA-7A-MATH' });
    expect(r.disclaimer).toBe(NAFS_DISCLAIMER);
    expect(r.note).toMatch(/قيم افتراضية من إنارة/);
    expect(r.domains.map((d) => d.label).sort()).toEqual(['الأعداد والعمليات عليها', 'الجبر والتحليل', 'الهندسة والقياس', 'الإحصاء والاحتمالات'].sort());
    expect(new Set(r.rows.map((x) => x.kind))).toEqual(new Set(['branch', 'subBranch', 'outcome']));
    expect(r.rows.filter((x) => x.kind === 'outcome').length).toBe(8); // nine items, two share 9-4-1-2-2
    const numbers = r.rows.find((x) => x.kind === 'branch' && x.code === '1')!;
    expect(numbers.answered).toBe(36); // 12 learners x 3 items
    expect(r.rows.find((x) => x.code === '9-4-1-2-2')!.answered).toBe(24);
    expect(r.students).toHaveLength(12);
    const geo = r.students[0].domains.find((d) => d.domain === r.domains.find((x) => x.code === '3')!.key)!;
    expect(geo).toMatchObject({ answered: 1, level: null, label: 'بيانات غير كافية' }); // one item: not rated
    expect(r.students[0].detail.length).toBeGreaterThan(4);
    const other = await N.readiness({ id: String((await mongoose.connection.collection('users').findOne({ email: 'fahad.alshehri@riyadh.school.enara.app' }))!._id), role: 'teacher' }, SAUDI_SCHOOL_ID, {});
    expect(other.students).toHaveLength(0);
  });
});
