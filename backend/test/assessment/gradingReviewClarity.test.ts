import { beforeEach, describe, expect, it, vi } from 'vitest';

// Grading review clarity (owner, 15 Dec 2026): (1) the model writes each criterion's rationale in the EXAM's language (fusha for an
// Arabic exam), set in the same prompt, with no extra call; (2) the teacher's view shows per criterion the title, "Score: X of Y" and
// "Reason: ..." in the teacher's screen language, the reason isolated in its own direction, no grader names or ids, and the other
// grader's score only under "Technical details" when it differs. The model call and the proposal store are stubbed: no network.

const calls: { system: string; user: string }[] = [];
let replies: unknown[] = [];
vi.mock('../../src/services/aiJson', () => ({
  askForJson: vi.fn(async (p: { system: string; user: string; validate: (v: unknown) => unknown }) => {
    calls.push({ system: p.system, user: p.user });
    return { value: p.validate(replies.shift()), model: 'test-model' };
  }),
  isAiConfigured: () => true,
}));
vi.mock('../../src/models/GradingProposal', () => ({ GradingProposal: { create: vi.fn(async (d: { id: string }) => ({ ...d })) } }));

const D = await import('../../src/assessment/grading-engine/graders/domains');
const { rubricFor, modelCriteria } = await import('../../src/assessment/rubrics/templates');

const attempt = { id: 'att-1', institutionId: 'sch-1', assignmentId: 'asg-1' };
const POINTS = ['مسبّب الطاعون بكتيريا.', 'يذكر ظرفًا ساعد على انتشاره.'];
const arItem = { questionId: 'q1', stem: 'ما مسبّب الطاعون؟ واذكر ظرفًا ساعد على انتشاره.', type: 'short_answer' as const, domain: 'science' as const, language: 'ar', points: POINTS };
const enItem = { ...arItem, stem: 'What causes the plague? Give one condition that helped it spread.', language: 'en', points: ['The cause is a bacterium.', 'One condition that helped it spread.'] };
const AR_ANSWER = 'مسبّب الطاعون بكتيريا، وساعد الازدحام على انتشاره.';
const EN_ANSWER = 'The plague is caused by bacteria, and crowding helped it spread.';

function reply(item: typeof arItem, answer: string, feedbackLang: 'ar' | 'en') {
  const rubric = rubricFor(item.domain, item.type, item.language, { points: item.points })!;
  const scored = new Set(modelCriteria(item.domain, item.type, { points: item.points }));
  const quote = answer.split(/[،,]/)[0].trim();
  return {
    criteria: rubric.criteria.filter((c) => scored.has(c.id)).map((c) => {
      const top = [...c.levels].sort((a, b) => b.points - a.points)[0];
      return { criterionId: c.id, levelId: top.id, evidence: [quote], rationale: feedbackLang === 'ar' ? 'ذكر الطالب ذلك بوضوح.' : 'The learner states it clearly.' };
    }),
    errorCodes: [], confidence: 0.9, scoreExplanation: feedbackLang === 'ar' ? 'إجابة صحيحة.' : 'Correct.', strengths: [], improvements: [],
    feedback: feedbackLang === 'ar' ? 'أحسنت. أضف ظرفًا آخر.' : 'Well done. Add one more condition.', flags: [],
  };
}

beforeEach(() => { calls.length = 0; replies = []; });

describe('the rationale is written in the exam\'s language (one call per run, as before)', () => {
  it('rationaleLanguage: Arabic exams in fusha, every other exam in English', () => {
    expect(D.rationaleLanguage('ar')).toBe('Arabic (Modern Standard Arabic, fusha)');
    expect(D.rationaleLanguage('ar-SA')).toBe('Arabic (Modern Standard Arabic, fusha)');
    expect(D.rationaleLanguage('en')).toBe('English');
    expect(D.rationaleLanguage('')).toBe('English');
    expect(D.PROMPT_VERSION).toBe('engine-v3d');
  });
  it('an Arabic exam for a learner whose screen is in English: rationale in Arabic, feedback in English; one model call', async () => {
    replies = [reply(arItem, AR_ANSWER, 'en')];
    const r = await D.gradeOpenRun({ attempt, item: arItem, answer: AR_ANSWER, uiLanguage: 'en', run: 1 });
    expect(r.status).toBe('proposed');
    expect(calls).toHaveLength(1);
    expect(calls[0].system).toContain("Write each criterion's rationale in Arabic (Modern Standard Arabic, fusha)");
    expect(calls[0].system).toContain('feedback (kind, specific, one next step) in English');
  });
  it('an English exam for a learner whose screen is in Arabic: rationale in English, feedback in Arabic', async () => {
    replies = [reply(enItem, EN_ANSWER, 'ar')];
    const r = await D.gradeOpenRun({ attempt, item: enItem, answer: EN_ANSWER, uiLanguage: 'ar', run: 1 });
    expect(r.status).toBe('proposed');
    expect(calls).toHaveLength(1);
    expect(calls[0].system).toContain("Write each criterion's rationale in English");
    expect(calls[0].system).not.toContain('fusha');
    expect(calls[0].system).toContain('feedback (kind, specific, one next step) in Arabic');
  });
});

// The teacher's view, rendered with the frontend's own React (the frontend has no test runner).
async function ui() {
  const React = (await import('../../../frontend/node_modules/react')).default;
  const { renderToStaticMarkup } = await import('../../../frontend/node_modules/react-dom/server');
  const T = await import('../../../frontend/services/gradingReviewText');
  const G = await import('../../../frontend/pages/teaching/GradingReview');
  return { React, renderToStaticMarkup, T, G };
}
const rubric = [
  { id: 'point_1', title: 'مسبّب الطاعون بكتيريا.', maxPoints: 1, levels: [{ id: 'p0', label: '0', points: 0 }, { id: 'p1', label: '1', points: 1 }] },
  { id: 'reasoning', title: 'التفسير العلمي', maxPoints: 2, levels: [{ id: 'p0', label: '0', points: 0 }, { id: 'p1', label: '1', points: 1 }, { id: 'p2', label: '2', points: 2 }] },
];
const MISHKAT_REASON = 'ذكر الطالب أن المسبّب بكتيريا (وهو صحيح).';
const V3B_RATIONALE = 'التفسير ناقص: لم يربط الطالب بين السبب والانتشار (كما في الدرس).';
const item = {
  question: { id: 'q1', type: 'engine', text: arItem.stem, rubric: { criteria: rubric } },
  answerText: AR_ANSWER,
  answer: {
    points: 2, maxPoints: 3, method: 'ai', grader: 'model:deepseek', engine: 'mishkat@r3', flagged: false, flagReasons: [],
    criterionScores: [{ criterionId: 'point_1', levelId: 'p1', points: 1 }, { criterionId: 'reasoning', levelId: 'p1', points: 1 }],
    criteria: [
      { code: 'point_1', points: 1, max: 1, scoredBy: 'mishkat', rule: 'mishkat@r3', reason: MISHKAT_REASON, modelPoints: 1 },
      { code: 'reasoning', points: 1, max: 2, scoredBy: 'mishkat', rule: 'mishkat@r3', reason: 'scored by Mishkat', modelPoints: 2 },
    ],
    feedback: 'أحسنت.', scoreExplanation: 'إجابة جيدة.',
  },
  aiProposal: { status: 'proposed', criteria: [
    { criterionId: 'point_1', levelId: 'p1', points: 1, rationale: 'The answer names bacteria.', evidence: ['بكتيريا'] },
    { criterionId: 'reasoning', levelId: 'p2', points: 2, rationale: V3B_RATIONALE, evidence: [] },
  ] },
  evaluations: [{ points: 3 }, { points: 3 }],
};
const JARGON = /v3b|Mishkat:|not shown|mishkat@|final score by|scored by|\b0 \(0\)/i;

describe('the teacher\'s view of one answer', () => {
  it('Arabic screen: title, "الدرجة: X من Y", "السبب: ..." isolated; no grader names or ids; the other grader\'s score under تفاصيل فنية', async () => {
    const { React, renderToStaticMarkup, T, G } = await ui();
    const html = renderToStaticMarkup(React.createElement(G.AnswerReview as never, { item, attemptId: 'att-1', mode: 'view', onChanged: () => undefined, t: T.gradingText('ar') } as never));
    expect(html).not.toMatch(JARGON);
    expect(html).toContain('الدرجة: 1 من 1');
    expect(html).toContain('الدرجة: 1 من 2');
    // The reason is Mishkat's (it explains the final score), isolated in its own direction after the label.
    expect(html).toContain(`<span class="text-slate-500">السبب: </span><bdi dir="auto">${MISHKAT_REASON}</bdi>`);
    // No reason explains "1 of 2" (Mishkat gave none; the other grader's rationale explains a 2): no reason line rather than a wrong one.
    expect(html).not.toContain(V3B_RATIONALE);
    expect(html).toContain('<summary class="cursor-pointer">تفاصيل فنية</summary><p class="mt-0.5">رأي المصحّح الثاني: 2 من 2</p>');
    expect((html.match(/data-testid="criterion-technical"/g) ?? []).length).toBe(1); // only where the two differ
    expect(html).toContain('<bdi dir="auto" data-testid="criterion-title">مسبّب الطاعون بكتيريا.</bdi>');
    expect(html).toContain('صحّحه مشكاة');
    expect(html).not.toContain('Graded by');
  });
  it('English screen: the same in English; the content stays as written', async () => {
    const { React, renderToStaticMarkup, T, G } = await ui();
    const html = renderToStaticMarkup(React.createElement(G.AnswerReview as never, { item, attemptId: 'att-1', mode: 'view', onChanged: () => undefined, t: T.gradingText('en') } as never));
    expect(html).not.toMatch(JARGON);
    expect(html).toContain('Score: 1 of 2');
    expect(html).toContain(`<span class="text-slate-500">Reason: </span><bdi dir="auto">${MISHKAT_REASON}</bdi>`);
    expect(html).toContain('Second grader’s view: 2 of 2');
    expect(html).toContain('Graded by Mishkat');
    expect(html).not.toContain('صحّحه مشكاة');
  });
  it('criterionRows: the model\'s rationale is the reason when it scored the criterion; internal codes become a plain sentence', async () => {
    const { T } = await ui();
    const t = T.gradingText('ar');
    const rows = T.criterionRows(rubric as never, [
      { code: 'point_1', points: 1, max: 1, scoredBy: 'model', reason: 'mishkat_low_conf' },
      { code: 'reasoning', points: 0, max: 2, scoredBy: 'mishkat', reason: 'mishkat_low_conf_no_v3b' },
    ], [{ criterionId: 'point_1', points: 1, rationale: 'ذكر المسبّب.', evidence: ['بكتيريا'] }], t);
    expect(rows[0]).toMatchObject({ reason: 'ذكر المسبّب.', evidence: ['بكتيريا'], otherPoints: null });
    expect(rows[1]).toMatchObject({ points: 0, max: 2, reason: t.reasonCodes.mishkat_low_conf_no_v3b, otherPoints: null });
    // Without the engine's criteria (an older open answer): one row per proposal criterion.
    const legacy = T.criterionRows(rubric as never, undefined, [{ criterionId: 'reasoning', points: 2, rationale: 'جيد.' }], t);
    expect(legacy).toEqual([{ id: 'reasoning', title: 'التفسير العلمي', points: 2, max: 2, reason: 'جيد.', evidence: [], otherPoints: null }]);
  });
});

describe('the "waiting for your teacher" lines', () => {
  it('are in the learner\'s language and recognised so the teacher\'s scoring removes them', async () => {
    const W = await import('../../src/services/waitingText');
    expect(W.WAITING_FEEDBACK.ar).toBe('سيراجع معلمك هذه الإجابة.');
    expect(W.WAITING_EXPLANATION.en).toBe('Waiting for your teacher.');
    for (const s of [...Object.values(W.WAITING_FEEDBACK), ...Object.values(W.WAITING_EXPLANATION)]) expect(W.isWaitingText(` ${s} `)).toBe(true);
    expect(W.isWaitingText('أحسنت، إجابتك واضحة.')).toBe(false);
    expect(W.isWaitingText(undefined)).toBe(false);
  });
});
