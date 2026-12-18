import { afterEach, describe, expect, it } from 'vitest';
import { engineV2 } from '../src/services/engineV2';
import { answerRight, chosenOption, objectiveKeyOf, poolKeyOf, schoolItemKey } from '../src/services/selfEvolve/keys';
import { calibrate, difficultyView, discriminations, fitRasch, itemFlags, MEASURED_MIN, tagMean, type Obs } from '../src/services/selfEvolve/itemCalibration';
import { buildLabel, modelGraded } from '../src/services/selfEvolve/mishkatLabels';
import { groupPatterns, MIN_LEARNERS, MIN_SCHOOLS, type Hit } from '../src/services/selfEvolve/mistakePatterns';
import { sessionEvents, type Msg } from '../src/services/selfEvolve/explainEvents';
import { mistakeLines, mistakeText } from '../src/services/selfEvolve/mistakeView';
import { domainOf } from '../src/services/selfEvolve/practiceSets';
import { candidateGroups, isOffered, MIN_EVENTS, pickArm, PUBLISH_MIN_EVENTS, PUBLISH_MIN_LEARNERS, PUBLISH_MIN_LIFT, publishDecision } from '../src/services/selfEvolve/explainCards';
import { templatePlan } from '../src/saudi/analysis/plans';
import { applyTables, CALIB_MIN, evaluateTable, fitTable, type Pair } from '../src/services/selfEvolve/mishkatCalibration';

// Self-evolving ENARA, step 1 data capture (docs/tutor/SELF_EVOLVING_PLAN.md): the pure parts.
const prev = process.env.ENARA_ENGINE_V2;
afterEach(() => { process.env.ENARA_ENGINE_V2 = prev; });

// A small seeded random source so the simulated answers are the same on every run.
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

describe('switches', () => {
  it('selfEvolve turns on the four capture switches; "all" does not', () => {
    process.env.ENARA_ENGINE_V2 = 'selfEvolve';
    for (const f of ['mishkatLabels', 'itemCalibration', 'mistakePatterns', 'explainCards', 'mishkatCalib', 'explainReuse'] as const) expect(engineV2(f)).toBe(true);
    process.env.ENARA_ENGINE_V2 = 'all';
    for (const f of ['mishkatLabels', 'itemCalibration', 'mistakePatterns', 'explainCards', 'mishkatCalib', 'explainReuse', 'selfEvolve'] as const) expect(engineV2(f)).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'itemCalibration';
    expect(engineV2('itemCalibration')).toBe(true);
    expect(engineV2('mishkatLabels')).toBe(false);
  });
});

describe('keys', () => {
  it('the same question typed into two schools shares a pooled key; a bank copy uses its bank item', () => {
    const a = { id: 'q1', type: 'multiple-choice', text: 'What is 2 + 2?', options: ['3', '4', '5'], correctAnswer: '4' };
    const b = { id: 'q7', type: 'multiple-choice', text: '  what is 2 + 2? ', options: ['3', '4', '5'], correctAnswer: '4' };
    expect(poolKeyOf(a)).toBe(poolKeyOf(b));
    expect(poolKeyOf({ ...b, correctAnswer: '5' })).not.toBe(poolKeyOf(a));
    expect(poolKeyOf({ ...a, itemId: 'bi_123', itemVersion: 2 })).toBe('bank:bi_123:v2');
    expect(poolKeyOf({ id: 'x', text: '' })).toBeNull();
    expect(schoolItemKey('as1', 'q1')).toBe('aq:as1:q1');
  });
  it('Arabic text normalises (hamza forms, diacritics) before hashing', () => {
    expect(poolKeyOf({ id: 'a', text: 'أين تقع القاهرة؟' })).toBe(poolKeyOf({ id: 'b', text: 'اين تقع القاهرة؟' }));
  });
  it('objective key: the curriculum code when complete, else the text', () => {
    expect(objectiveKeyOf({ id: 'o1', curriculumKey: 'eg-nat', level: 'g5', subjectKey: 'math', code: 'M5.2' })).toBe('ck:eg-nat:g5:math:M5.2');
    const t1 = objectiveKeyOf({ id: 'o1', title: 'Add fractions', language: 'en' });
    expect(t1).toBe(objectiveKeyOf({ id: 'o2', title: 'add  fractions', language: 'en' }));
    expect(objectiveKeyOf({ id: 'o3' })).toBe('id:o3');
  });
  it('right = half the points or more, else isCorrect; nothing graded = null', () => {
    expect(answerRight({ points: 2, maxPoints: 4 })).toBe(true);
    expect(answerRight({ points: 1, maxPoints: 4 })).toBe(false);
    expect(answerRight({ isCorrect: false })).toBe(false);
    expect(answerRight({})).toBeNull();
  });
  it('chosen option: by text, by index, by letter; never for open answers', () => {
    const q = { id: 'q', options: ['Cairo', 'Giza', '3'] };
    expect(chosenOption(q, 'giza')).toBe(1);
    expect(chosenOption(q, 0)).toBe(0);
    expect(chosenOption(q, 3)).toBe(2); // the option whose text is "3"
    expect(chosenOption(q, 'b')).toBe(1);
    expect(chosenOption(q, 'Alexandria')).toBeNull();
    expect(chosenOption({ id: 'o' }, 'anything')).toBeNull();
  });
});

describe('item calibration (Rasch)', () => {
  it('tag prior: 1-5 and Easy/Medium/Hard map to the logit scale; no tag = 0', () => {
    expect(tagMean(3)).toBe(0);
    expect(tagMean(5)).toBeGreaterThan(tagMean(4));
    expect(tagMean('Easy')).toBeLessThan(0);
    expect(tagMean(null)).toBe(0);
  });
  it('recovers the order of item difficulty from simulated answers', () => {
    const r = rng(7);
    const trueB = [-1.5, -0.5, 0.5, 1.5];
    const obs: Obs[] = [];
    const nL = 400;
    for (let l = 0; l < nL; l++) {
      const theta = (r() - 0.5) * 4;
      for (let i = 0; i < trueB.length; i++) obs.push({ l, i, y: r() < 1 / (1 + Math.exp(-(theta - trueB[i]))) ? 1 : 0 });
    }
    const fit = fitRasch(obs, nL, [0, 0, 0, 0]);
    for (let i = 1; i < trueB.length; i++) expect(fit.b[i]).toBeGreaterThan(fit.b[i - 1]);
    expect(Math.abs(fit.b[3] - fit.b[0] - 3)).toBeLessThan(0.8);
    expect(fit.bSe.every((s) => s > 0 && s < 0.3)).toBe(true);
  });
  it('with few answers an item stays near its tag (shrinkage)', () => {
    const fit = fitRasch([{ l: 0, i: 0, y: 1 }, { l: 1, i: 0, y: 1 }], 2, [1.6]);
    expect(fit.b[0]).toBeGreaterThan(0.5); // two right answers do not make a "hard" item easy
  });
  it('a stronger school does not make the same question look easier: ability is fitted with difficulty', () => {
    const r = rng(11);
    const obs: Obs[] = [];
    // Items 0-3 shared anchors; school A (learners 0-199) strong, school B (200-399) weak; item 4 only in A, item 5 only in B, same true b.
    for (let l = 0; l < 400; l++) {
      const theta = l < 200 ? 1 + (r() - 0.5) : -1 + (r() - 0.5);
      for (const [i, b] of [[0, -1], [1, 0], [2, 0.5], [3, 1], [l < 200 ? 4 : 5, 0]] as [number, number][]) obs.push({ l, i, y: r() < 1 / (1 + Math.exp(-(theta - b))) ? 1 : 0 });
    }
    const fit = fitRasch(obs, 400, [0, 0, 0, 0, 0, 0], { groups: Array.from({ length: 400 }, (_, l) => (l < 200 ? 0 : 1)) });
    expect(Math.abs(fit.b[4] - fit.b[5])).toBeLessThan(0.5);
  });
  it('discrimination is negative for an item strong learners get wrong; flags only from MEASURED_MIN answers', () => {
    const obs: Obs[] = [];
    for (let l = 0; l < 40; l++) {
      const strong = l < 20;
      for (let i = 0; i < 4; i++) obs.push({ l, i, y: strong ? 1 : (i === 0 && l % 2 ? 1 : 0) });
      obs.push({ l, i: 4, y: strong ? 0 : 1 }); // the broken item
    }
    const d = discriminations(obs, 40, 5);
    expect(d[4]!).toBeLessThan(0);
    expect(d[1]!).toBeGreaterThan(0);
    expect(itemFlags(MEASURED_MIN, 0.5, -0.2)).toEqual(['negative_discrimination']);
    expect(itemFlags(MEASURED_MIN - 1, 0.99, -0.2)).toEqual([]);
    expect(itemFlags(50, 0.97, 0.3)).toEqual(['too_easy']);
    expect(itemFlags(50, 0.05, 0.3)).toEqual(['too_hard']);
  });
  it('calibrate: rows carry counts, rates and fitted numbers only', () => {
    const item = { key: 'aq:a:q', prior: 0, tag: 3, meta: { assessmentId: 'a', questionId: 'q' }, schools: new Set(['S1']) };
    const rows = calibrate([{ learner: 'S1|s1', school: 'S1', item, y: 1 }, { learner: 'S1|s2', school: 'S1', item, y: 0 }], 'school', 'S1', new Date(0), false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: 'school', institutionId: 'S1', itemKey: 'aq:a:q', n: 2, correct: 1, pValue: 0.5, measured: false, flags: [] });
    expect(JSON.stringify(rows[0])).not.toMatch(/s1|s2/);
  });
});

describe('Mishkat labels', () => {
  const ids = { institutionId: 'S1', studentId: 'st1', attemptId: 'at1', assessmentId: 'as1', teacherId: 't1' };
  const answer = {
    questionId: 'q1', grader: 'mishkat:mishkat7b-r3', points: 6, maxPoints: 10, mishkat: { version: 'r3' }, answerText: 'one two three four',
    criteria: [{ code: 'content', points: 3, max: 5, scoredBy: 'mishkat' }, { code: 'language', points: 3, max: 5, scoredBy: 'mishkat' }],
    criterionScores: [{ criterionId: 'content', levelId: 'l3', points: 3 }, { criterionId: 'language', levelId: 'l3', points: 3 }],
  };
  const question = { type: 'engine', engine: { type: 'essay', language: 'ar', domain: 'humanities' } };
  it('only model grades count', () => {
    expect(modelGraded({ grader: 'mishkat:x' })).toBe(true);
    expect(modelGraded({ grader: 'model:v3b' })).toBe(true);
    expect(modelGraded({ grader: 'teacher' })).toBe(false);
    expect(modelGraded({})).toBe(false);
    // After the teacher scored it the grader reads 'teacher', but Mishkat's criteria are still there: a correction is still a label.
    expect(modelGraded({ grader: 'teacher', mishkat: { version: 'r3' }, criteria: [{ scoredBy: 'mishkat' }] })).toBe(true);
    expect(modelGraded({ grader: 'teacher', criteria: [{ scoredBy: 'code' }] })).toBe(false);
  });
  it('a correction after the teacher scored keeps the Mishkat grader name', () => {
    const l = buildLabel({ answer: { ...answer, grader: 'teacher' }, after: { points: 8 }, stage: 'correction', ids, question, now: new Date() });
    expect(l.grader).toBe('mishkat:r3');
  });
  it('keeping the model levels is a "kept" label', () => {
    const l = buildLabel({ answer, after: { points: 6, criterionScores: answer.criterionScores }, stage: 'review', ids, question, submittedAt: new Date(0), now: new Date(60_000) });
    expect(l).toMatchObject({ decision: 'kept', modelTotal: 6, teacherTotal: 6, stage: 'review', mishkatVersion: 'r3', language: 'ar', domain: 'humanities', questionType: 'essay', wordCount: 4, secondsAfterSubmit: 60 });
    expect(l.reasonCode).toBeUndefined();
    expect(l.model[0]).toMatchObject({ criterionId: 'content', levelId: 'l3', points: 3, max: 5 });
    expect(JSON.stringify(l)).not.toContain('one two three');
  });
  it('another level with the same total is "changed", with the reason code', () => {
    const after = { points: 6, criterionScores: [{ criterionId: 'content', levelId: 'l4', points: 4 }, { criterionId: 'language', levelId: 'l2', points: 2 }] };
    const l = buildLabel({ answer, after, stage: 'review', reasonCode: 'wrong_criterion', ids, question, now: new Date() });
    expect(l).toMatchObject({ decision: 'changed', reasonCode: 'wrong_criterion' });
    expect(l.teacher).toEqual([{ criterionId: 'content', levelId: 'l4', points: 4, max: 5 }, { criterionId: 'language', levelId: 'l2', points: 2, max: 5 }]);
  });
  it('a correction by points only compares the totals', () => {
    const l = buildLabel({ answer, after: { points: 8 }, stage: 'correction', reasonCode: 'too_strict', ids, question, now: new Date() });
    expect(l).toMatchObject({ decision: 'changed', modelTotal: 6, teacherTotal: 8, stage: 'correction', reasonCode: 'too_strict' });
  });
});

describe('mistake patterns', () => {
  const hit = (school: string, learner: string, over: Partial<Hit> = {}): Hit => ({ school, learner, target: `obj-${school}`, pooledTarget: 'ck:x', code: 'procedural_error', open: true, ...over });
  it('school rows always; a pooled row only from MIN_SCHOOLS schools and MIN_LEARNERS learners', () => {
    const few = [hit('A', '1'), hit('B', '1'), hit('C', '1')];
    const rows = groupPatterns('error_code', few, null, null, new Date(0), false);
    expect(rows.filter((r) => r.scope === 'school')).toHaveLength(3);
    expect(rows.filter((r) => r.scope === 'pooled')).toHaveLength(0);
    const many: Hit[] = [];
    for (let i = 0; i < MIN_LEARNERS; i++) many.push(hit(['A', 'B', 'C'][i % MIN_SCHOOLS], `s${i}`));
    const pooled = groupPatterns('error_code', many, null, null, new Date(0), false).filter((r) => r.scope === 'pooled');
    expect(pooled).toHaveLength(1);
    expect(pooled[0]).toMatchObject({ target: 'ck:x', schools: 3, learners: MIN_LEARNERS, open: MIN_LEARNERS, actionable: true, institutionId: null });
    // Two schools only: never pooled, however many learners.
    const two = many.map((h) => ({ ...h, school: h.school === 'C' ? 'A' : h.school }));
    expect(groupPatterns('error_code', two, null, null, new Date(0), false).filter((r) => r.scope === 'pooled')).toHaveLength(0);
  });
  it('wrong options: the share of answerers, by place only', () => {
    const hits: Hit[] = [hit('A', '1', { target: 'aq:x:q', pooledTarget: null, code: 'opt:2' }), hit('A', '2', { target: 'aq:x:q', pooledTarget: null, code: 'opt:2' })];
    const rows = groupPatterns('wrong_option', hits, new Map([['A|aq:x:q', 8]]), null, new Date(0), false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'wrong_option', code: 'opt:2', learners: 2, share: 0.25 });
    expect(rows[0].open).toBeUndefined();
  });
});

describe('explanation events', () => {
  const m = (id: string, t: number, verdict: string | null, over: Record<string, unknown> = {}): Msg => ({
    id, sessionId: 'se1', studentId: 'st1', institutionId: 'S1', timestamp: new Date(t),
    meta: { teaching: { objectiveId: 'o1', primary: 'worked_example', decisionId: 'd1' }, languageTurn: verdict ? { objectiveId: 'o1', answeringCheck: true, assessment: { verdict }, hintLevel: 0, diagnosis: 'article_omitted', ageBand: 'teen', ...over } : undefined },
  });
  it('the reply to a wrong answer is the candidate; the next graded answer on the objective is its outcome', () => {
    const ev = sessionEvents([m('a', 1, 'INCORRECT'), m('b', 2, null), m('c', 3, 'CORRECT')]);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ messageId: 'a', y: 1, errorCode: 'article_omitted', method: 'worked_example', ageBand: 'teen', turnKind: 'language', decisionId: 'd1' });
  });
  it('a right answer with a hint does not count as worked; wrong then wrong chains', () => {
    const ev = sessionEvents([m('a', 1, 'INCORRECT'), m('b', 2, 'INCORRECT'), m('c', 3, 'CORRECT', { hintLevel: 2 })]);
    expect(ev.map((e) => [e.messageId, e.y])).toEqual([['a', 0], ['b', 0]]);
  });
  it('no event without a later graded answer, or for a right answer first', () => {
    expect(sessionEvents([m('a', 1, 'CORRECT'), m('b', 2, 'INCORRECT')])).toEqual([]);
  });
});

describe('difficulty view (teachers)', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    scope: 'school', institutionId: 'S1', itemKey: 'aq:a:q', schools: 1, n: 40, correct: 30, pValue: 0.75, b: -1, bSe: 0.2, discrimination: 0.3,
    tagDifficulty: 4, measured: true, flags: [], includesDemo: false, computedAt: new Date(0), calibrationVersion: 'rasch-v1', ...over,
  }) as never;
  it('a measured easy question tagged hard reads "easy, easier than tagged"', () => {
    expect(difficultyView('q', row(), null)).toMatchObject({ measured: true, level: 'easy', comparedToTag: 'easier', n: 40, scope: 'school' });
  });
  it('the pooled value wins when it has more answers; few answers = not measured, no level, no flags', () => {
    expect(difficultyView('q', row({ n: 10, measured: false }), row({ scope: 'pooled', n: 90, schools: 3, b: 1 }))).toMatchObject({ scope: 'pooled', level: 'hard', schools: 3 });
    expect(difficultyView('q', row({ n: 5, measured: false, flags: ['too_easy'] }), null)).toMatchObject({ measured: false, level: null, flags: [] });
    expect(difficultyView('q', null, null)).toMatchObject({ measured: false, n: 0, scope: null });
  });
});

describe('Mishkat per-school calibration', () => {
  it('fitTable: monotone, whole levels, the teachers\' level for each Mishkat level; unseen levels follow their neighbours', () => {
    // Teachers give one level more than Mishkat at 1 and 2.
    const pairs: Pair[] = [...Array(10)].flatMap(() => [{ m: 1, t: 2 }, { m: 2, t: 3 }, { m: 4, t: 4 }]);
    const t = fitTable(pairs, 5);
    expect(t).toEqual([1, 2, 3, 4, 4, 5]);
    for (let k = 1; k < t.length; k++) expect(t[k]).toBeGreaterThanOrEqual(t[k - 1]);
    // A violation (teachers lower at 3 than at 2) is pooled into one level.
    const pooled = fitTable([{ m: 2, t: 3 }, { m: 3, t: 2 }], 3);
    expect(pooled[2]).toBe(pooled[3]);
  });
  it('a table is active only from CALIB_MIN labels and only when it beats the raw levels on the newest 30%', () => {
    const strict: Pair[] = [...Array(CALIB_MIN)].map((_, i) => ({ m: i % 3, t: (i % 3) + 1 })); // Mishkat always one level too strict
    const e = evaluateTable(strict, 4);
    expect(e.active).toBe(true);
    expect(e.maeCalibrated).toBeLessThan(e.maeRaw);
    expect(e.map.slice(0, 3)).toEqual([1, 2, 3]);
    expect(evaluateTable(strict.slice(0, CALIB_MIN - 1), 4).active).toBe(false);
    const agree: Pair[] = [...Array(80)].map((_, i) => ({ m: i % 4, t: i % 4 })); // teachers keep Mishkat's levels: nothing to fix
    expect(evaluateTable(agree, 4).active).toBe(false);
  });
  it('applyTables moves only Mishkat\'s levels, snaps to a rubric level and keeps the raw level', () => {
    const grade = {
      points: 4,
      criterionScores: [{ criterionId: 'c1', levelId: 'p1', points: 1, scoredBy: 'mishkat' }, { criterionId: 'c2', levelId: 'p3', points: 3, scoredBy: 'code' }],
      criteria: [{ code: 'c1', points: 1, max: 4, reasonCode: 'partly_met', scoredBy: 'mishkat' }, { code: 'c2', points: 3, max: 3, reasonCode: 'met', scoredBy: 'code' }],
    };
    const tables = new Map([['c1', [0, 2, 3, 4, 4]], ['c2', [1, 1, 1, 1]]]);
    const levels = { c1: { 0: 'p0', 2: 'p2', 4: 'p4' }, c2: { 0: 'p0', 3: 'p3' } };
    const r = applyTables(grade, tables, levels);
    expect(r.moved).toEqual(['c1']);
    expect(r.grade.criterionScores[0]).toMatchObject({ points: 2, levelId: 'p2' });
    expect(r.grade.criterionScores[1]).toMatchObject({ points: 3 }); // code-decided: never moved
    expect(r.grade.criteria[0]).toMatchObject({ points: 2, rawPoints: 1, reasonCode: 'partly_met' });
    expect(r.grade.points).toBe(5);
    expect(applyTables(grade, new Map(), levels).moved).toEqual([]);
  });
  it('labels learn from Mishkat\'s raw level, not the calibrated one', () => {
    const l = buildLabel({
      answer: { questionId: 'q', grader: 'mishkat:r3', points: 2, criteria: [{ code: 'c1', points: 2, max: 4, rawPoints: 1 }] },
      after: { points: 2 }, stage: 'review', ids: { studentId: 's', attemptId: 'a', assessmentId: 'x', teacherId: 't' }, question: {}, now: new Date(),
    });
    expect(l.model[0].points).toBe(1);
  });
});

describe('repeated mistakes put to work', () => {
  it('plain words for the shared categories; a school label or the code otherwise', () => {
    expect(mistakeText('procedural_error', 'ar')).toBe('خطأ في خطوات الحل');
    expect(mistakeText('article_omitted', 'en', 'leaves out "a"/"the"')).toBe('leaves out "a"/"the"');
    expect(mistakeText('article_omitted', 'en')).toBe('article omitted');
  });
  it('the plan prompt names each skill\'s common mistakes, and says when other schools share it', () => {
    const m = new Map([['o1', [{ code: 'procedural_error', text: 'خطأ في خطوات الحل', learners: 7, open: 5, alsoOtherSchools: true, schools: 4 }]]]);
    const lines = mistakeLines([{ objectiveId: 'o1', title: 'جمع الكسور' }, { objectiveId: 'o2', title: 'الضرب' }], m);
    expect(lines[0]).toContain('الأخطاء الشائعة');
    expect(lines[1]).toBe('- جمع الكسور: خطأ في خطوات الحل (7 طالبًا، وهو خطأ شائع في مدارس أخرى أيضًا)');
    expect(lines).toHaveLength(3);
    expect(mistakeLines([{ objectiveId: 'o2', title: 'x' }], m)).toEqual([]);
  });
  it('the template remedial plan opens with an activity on the most common mistake; enrichment does not', () => {
    const common = [{ code: 'calculation_error', text: 'خطأ في الحساب', learners: 6, open: 6, alsoOtherSchools: false }];
    expect(templatePlan('remedial', 'الرياضيات', [{ title: 'القسمة', mastery: 40 }], common).activities[0].title).toBe('معالجة الخطأ الشائع: خطأ في الحساب');
    expect(templatePlan('enrichment', 'الرياضيات', [{ title: 'القسمة', mastery: 90 }], common).activities[0].title).not.toContain('الخطأ الشائع');
    expect(templatePlan('remedial', 'الرياضيات', [{ title: 'القسمة', mastery: 40 }]).activities[0].title).not.toContain('الخطأ الشائع');
  });
  it('practice sets: the generator domain from the objective\'s subject, or none', () => {
    expect(domainOf('math')).toBe('math');
    expect(domainOf('english', 'cefr')).toBe('language');
    expect(domainOf('physics')).toBe('science');
    expect(domainOf(undefined, 'sa-history')).toBe('humanities');
    expect(domainOf('art')).toBeNull();
  });
});

describe('explanation cards', () => {
  const ev = (y: 0 | 1, pHat: number, i: number, over: Record<string, unknown> = {}) => ({ objectiveKey: 'ck:a', errorCode: 'procedural_error', y, pHat, messageId: `m${i}`, objectiveId: 'o1', ...over });
  it('a candidate needs MIN_EVENTS events and a lift over the expected rate; unknown mistakes never', () => {
    const good = [...Array(MIN_EVENTS)].map((_, i) => ev(i % 4 === 0 ? 0 : 1, 0.5, i));
    const g = candidateGroups(good as never);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ objectiveKey: 'ck:a', errorCode: 'procedural_error', n: MIN_EVENTS, worked: 6 });
    expect(g[0].lift).toBeCloseTo(0.25, 3);
    expect(g[0].best).toHaveLength(3);
    expect(candidateGroups(good.slice(1) as never)).toEqual([]);
    expect(candidateGroups(good.map((e) => ({ ...e, pHat: 0.8 })) as never)).toEqual([]); // no better than expected
    expect(candidateGroups(good.map((e) => ({ ...e, errorCode: 'unknown' })) as never)).toEqual([]);
  });
  it('counts distinct learners behind a candidate', () => {
    const rows = [...Array(MIN_EVENTS * 2)].map((_, i) => ev(i % 4 === 0 ? 0 : 1, 0.5, i, { studentId: `s${i % 5}` }));
    expect(candidateGroups(rows as never)[0]).toMatchObject({ n: MIN_EVENTS * 2, learners: 5 });
  });
  it('published without a teacher only with the AI review passed and enough events, learners and lift', () => {
    const strong = { n: PUBLISH_MIN_EVENTS, learners: PUBLISH_MIN_LEARNERS, lift: PUBLISH_MIN_LIFT };
    expect(publishDecision(strong, true)).toBe(true);
    expect(publishDecision(strong, false)).toBe(false);
    expect(publishDecision({ ...strong, n: PUBLISH_MIN_EVENTS - 1 }, true)).toBe(false);
    expect(publishDecision({ ...strong, learners: PUBLISH_MIN_LEARNERS - 1 }, true)).toBe(false);
    expect(publishDecision({ ...strong, lift: PUBLISH_MIN_LIFT - 0.01 }, true)).toBe(false);
  });
  it('a published card is offered everywhere except where a teacher stopped it; a suggested one only where turned on', () => {
    const pub = { status: 'published' as const, approvedSchools: [], stoppedSchools: ['B'] };
    expect(isOffered(pub, 'A')).toBe(true);
    expect(isOffered(pub, 'B')).toBe(false);
    const sug = { status: 'suggested' as const, approvedSchools: ['A'], stoppedSchools: [] };
    expect(isOffered(sug, 'A')).toBe(true);
    expect(isOffered(sug, 'C')).toBe(false);
    expect(isOffered({ ...sug, stoppedSchools: ['A'] }, 'A')).toBe(false);
    expect(isOffered({ status: 'retired' as const, approvedSchools: ['A'], stoppedSchools: [] }, 'A')).toBe(false);
  });
  it('Thompson sampling prefers the arm with the better record; pick chances sum to 1', () => {
    const stats = new Map([['fresh', { S: 5, F: 45 }], ['ec_1', { S: 40, F: 10 }]]);
    const r = pickArm(['fresh', 'ec_1'], stats, () => 0.5);
    expect(r.probs.ec_1).toBeGreaterThan(0.9);
    expect(Math.abs(r.probs.ec_1 + r.probs.fresh - 1)).toBeLessThan(1e-9);
    const none = pickArm(['fresh', 'ec_1'], new Map());
    expect(['fresh', 'ec_1']).toContain(none.arm);
  });
});
