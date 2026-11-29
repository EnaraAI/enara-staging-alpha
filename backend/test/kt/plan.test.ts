import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyEvidence, initialState, type SkillState } from '../../src/services/kt/engine';
import { planSession, type PlanSkill } from '../../src/services/kt/plan';
import { resolveParams } from '../../src/services/kt/params';
import { startDb, stopDb } from './helpers';

// Knowledge tracing: the tutor's session plan. Pure rules first (review of due skills with the 20% cap of the real session length,
// next-skill order, the lasting mastered status, the move-on lines and confirmation, stuck after 10 opportunities with a
// prerequisite step-back), then the database side and the tutor context with KT_ENGINE on vs shadow.
const DAY = 86_400_000;
const t0 = new Date(Date.now() - 3_600_000); // an hour ago: the tutor context reads the real clock
const at = (d: number) => new Date(t0.getTime() + d * DAY);
const P = resolveParams({});
const st = (p: number, o: Partial<SkillState> = {}): SkillState => ({ ...initialState(P), p, lastAt: t0, evidenceCount: 3, opportunities: 3, ...o });
const sk = (id: string, state: SkillState | null, o: Partial<PlanSkill> = {}): PlanSkill => ({ id, code: id, prerequisites: [], skillType: 'recognition', state, l0: 0.2, ...o });

describe('planSession (pure)', () => {
  it('review first: only due skills (learned, then forgotten); floor(20%) of the real session length, at most one turn per skill', () => {
    const skills = [sk('a', st(0.97, { mastered: true })), sk('d', st(0.85)), sk('b', st(0.6)), sk('c', null)];
    const plan = planSession({ now: at(30), skills, recentErrorSkillIds: ['b', 'zz-not-in-subject'], turnBudget: 20 });
    expect(plan.review).toEqual([expect.objectContaining({ skillId: 'a', reason: 'due' }), expect.objectContaining({ skillId: 'd', reason: 'due' })]);
    expect(plan.reviewTurns).toBe(2); // 20% of 20 is 4, but only two skills are due
    expect(planSession({ now: at(30), skills, turnBudget: 6 }).reviewTurns).toBe(1); // a 6-turn session: 1, not 4
    expect(planSession({ now: at(30), skills, turnBudget: 4 }).reviewTurns).toBe(0);
    expect(planSession({ now: at(0), skills: [sk('a', st(0.5))], turnBudget: 20 }).reviewTurns).toBe(0);
    // The old rule (switch off): recent assessment errors join the review.
    const old = planSession({ now: at(30), skills, recentErrorSkillIds: ['b'], turnBudget: 20, options: { dueOnlyReview: false } });
    expect(old.review.map((r) => [r.skillId, r.reason])).toEqual([['a', 'due'], ['d', 'due'], ['b', 'assessment_error']]);
    expect(old.reviewTurns).toBe(3);
  });
  it('next: prerequisites at 0.8+ and own P below 0.95, in curriculum order', () => {
    const plan = planSession({
      now: t0,
      skills: [
        sk('m3', null, { code: 'M.3', prerequisites: ['m2'] }),
        sk('m10', null, { code: 'M.10', prerequisites: [] }),
        sk('m2', st(0.85), { code: 'M.2', prerequisites: ['m1'] }),
        sk('m1', st(0.97, { mastered: true }), { code: 'M.1' }),
        sk('m4', null, { code: 'M.4', prerequisites: ['m3'] }),
      ],
    });
    expect(plan.next.map((n) => n.skillId)).toEqual(['m2', 'm3', 'm10']); // m1 mastered; m4 waits for m3; numeric-aware order
    expect(plan.mastered).toEqual(['m1']);
    expect(plan.current).toBe('m2');
    expect(planSession({ now: t0, skills: [sk('m1', st(0.97, { mastered: true })), sk('m2', st(0.85), { prerequisites: ['m1'] }), sk('m3', null, { prerequisites: ['m2'] })], goalSkillId: 'm3' }).current).toBe('m3');
  });
  it('mastered is lasting: forgetting never sends a mastered skill back to "next"; it only makes it due for review', () => {
    // m1 mastered 3 days ago at 0.95: decayed to ~0.76 (H 7, L0 0.2), below the line and below 0.8.
    const skills = [sk('m1', st(0.95, { mastered: true }), { code: 'M.1' }), sk('m2', st(0.5), { code: 'M.2', prerequisites: ['m1'] })];
    const plan = planSession({ now: at(3), skills, turnBudget: 10 });
    expect(plan.mastered).toEqual(['m1']);
    expect(plan.next.map((n) => n.skillId)).toEqual(['m2']); // m1 stays out; its prerequisite role still counts as met
    expect(plan.current).toBe('m2');
    expect(plan.review.map((r) => [r.skillId, r.reason])).toEqual([['m1', 'due']]);
    expect(plan.skills.find((x) => x.skillId === 'm1')!.status).toBe('due');
    // The old rule (sticky off): m1 is back in "next" and curriculum order sends the tutor back to it.
    const old = planSession({ now: at(3), skills, turnBudget: 10, options: { sticky: false } });
    expect(old.next.map((n) => n.skillId)).toEqual(['m1']);
    expect(old.current).toBe('m1');
  });
  it('two-day rule: a skill at the line with today\'s answer waits for another day (the session moves on), then comes back', () => {
    const today = t0.toISOString().slice(0, 10);
    const skills = [sk('a', st(0.93, { unaidedCorrectDays: [today] }), { code: 'A' }), sk('b', st(0.3), { code: 'B' })];
    const plan = planSession({ now: t0, skills });
    expect(plan.needsConfirmation).toEqual(['a']);
    expect(plan.waitingForDay).toEqual(['a']);
    expect(plan.next.map((n) => n.skillId)).toEqual(['b']);
    expect(plan.current).toBe('b');
    const tomorrow = planSession({ now: at(1), skills });
    expect(tomorrow.waitingForDay).toEqual([]);
    expect(tomorrow.current).toBe('a'); // back for the second day's confirmation (if still at the line)
  });
  it('cold-start fast track (switch): never wrong, N unaided right answers today: the skill steps aside for today', () => {
    const today = t0.toISOString().slice(0, 10);
    const fresh = sk('a', st(0.7, { evidenceCount: 2, rightStreak: 2, unaidedCorrectDays: [today] }), { code: 'A' });
    const missed = sk('a', st(0.7, { evidenceCount: 3, rightStreak: 2, unaidedCorrectDays: [today] }), { code: 'A' });
    const b = sk('b', st(0.3), { code: 'B' });
    expect(planSession({ now: t0, skills: [fresh, b], options: { fastTrack: 2 } }).current).toBe('b');
    expect(planSession({ now: t0, skills: [missed, b], options: { fastTrack: 2 } }).current).toBe('a'); // it had a wrong answer
    expect(planSession({ now: t0, skills: [fresh, b] }).current).toBe('a'); // off by default
  });
  it('review line (tuned): a mastered skill below it is due and shown as due; default 0.8', () => {
    const skills = [sk('m1', st(0.95, { mastered: true }), { code: 'M.1' })];
    expect(planSession({ now: at(1), skills }).skills[0].status).toBe('mastered'); // ~0.88 after a day
    expect(planSession({ now: at(1), skills, options: { reviewLine: 0.9 } }).skills[0].status).toBe('due');
    expect(planSession({ now: at(1), skills, options: { reviewLine: 0.9 } }).review.map((r) => r.skillId)).toEqual(['m1']);
  });
  it('display line and check-up (switches): mastered shows only at P >= the line; a mastered skill unpractised for N days is due', () => {
    const skills = [sk('m1', st(0.97, { mastered: true }), { code: 'M.1' })];
    expect(planSession({ now: at(0.5), skills }).skills[0].status).toBe('mastered');
    expect(planSession({ now: at(0.5), skills, options: { displayLine: 0.95 } }).skills[0].status).toBe('learning'); // ~0.93
    expect(planSession({ now: at(0.01), skills, options: { displayLine: 0.95 } }).skills[0].status).toBe('mastered');
    const c = planSession({ now: at(7), skills, options: { checkupDays: 7, reviewLine: 0.5 } });
    expect(c.skills[0].status).toBe('due');
    expect(c.review.map((r) => r.skillId)).toEqual(['m1']);
    expect(c.mastered).toEqual(['m1']); // still mastered for teach-next
    expect(planSession({ now: at(6), skills, options: { checkupDays: 7, reviewLine: 0.5 } }).skills[0].status).toBe('mastered');
  });
  it('move-on lines: recognition 0.90, production 0.95 plus one unaided free-response item; at the line but not confirmed waits', () => {
    const p1 = planSession({ now: t0, skills: [sk('rec', st(0.92, { mastered: true })), sk('prod', st(0.96), { skillType: 'production', prerequisites: ['rec'] })] });
    expect(p1.mastered).toEqual(['rec']);
    expect(p1.needsConfirmation).toEqual(['prod']);
    expect(p1.next.map((n) => n.skillId)).toEqual(['prod']);
    // Without the lasting status (sticky off) the lines apply to P now.
    const old = planSession({ now: t0, skills: [sk('rec', st(0.92)), sk('prod', st(0.96, { unaidedFreeResponseOk: true }), { skillType: 'production' }), sk('x', st(0.89))], options: { sticky: false } });
    expect(old.mastered).toEqual(['prod', 'rec']);
    expect(old.needsConfirmation).toEqual([]);
  });
  it('stuck after 10 opportunities without mastery: steps back to the nearest weak prerequisite', () => {
    let s = initialState(P);
    for (let i = 0; i < 10; i += 1) s = applyEvidence(s, P, { at: at(i * 0.01), score: i % 2, confidence: 1, support: 0, formatGuess: 0.25 }).state;
    expect(s.opportunitiesSinceMastered).toBe(10);
    const plan = planSession({ now: at(0.2), skills: [sk('base', st(0.5), { code: 'A' }), sk('mid', st(0.9), { code: 'B', prerequisites: ['base'] }), sk('top', s, { code: 'C', prerequisites: ['mid'] })], goalSkillId: 'top' });
    expect(plan.stuck).toEqual([{ skillId: 'top', opportunities: 10, weakPrerequisites: ['base'], stepBackTo: 'base' }]);
    expect(plan.current).toBe('base');
    const nine = planSession({ now: at(0.2), skills: [sk('top', { ...s, opportunitiesSinceMastered: 9 })] });
    expect(nine.stuck).toEqual([]);
  });
});

describe('sessionPlan, state report and the tutor context (database)', () => {
  const SCHOOL = 'kt-plan-school';
  type AnyModel = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  let M: AnyModel;
  beforeAll(async () => {
    await startDb('plan');
    process.env.KT_ENGINE = 'shadow';
    M = {
      ...(await import('../../src/models/KtLedger')), ...(await import('../../src/models/LearningEvidence')), ...(await import('../../src/models/LearningEvent')),
      ...(await import('../../src/models/LearningObjective')), ...(await import('../../src/models/Institution')), ...(await import('../../src/models/Student')),
      ...(await import('../../src/models/Curriculum')),
    };
    await M.Institution.create({ id: SCHOOL, name: 'KT plan school', features: { learning_intelligence_enabled: true, mastery_tracking_enabled: true, adaptive_pedagogy_enabled: true } });
    await M.Student.collection.insertOne({ id: 'stu-p', name: 'Synthetic', institutionId: SCHOOL, grade: 'Grade 8' });
    for (const [id, code, pre] of [['f1', 'F.1', []], ['f2', 'F.2', ['f1']], ['f3', 'F.3', ['f2']]] as const) {
      await M.LearningObjective.create({ id, institutionId: SCHOOL, curriculumId: 'cur-p', code, title: `Forces ${code}`, subjectId: 'sci-physics', status: 'approved', prerequisiteObjectiveIds: pre });
    }
    const event = async (n: number, objectiveId: string, correct: boolean, day: number) => {
      await M.LearningEvent.create({ id: `pe-${n}`, studentId: 'stu-p', institutionId: SCHOOL, type: 'question_answered', source: 'assessment', verified: true, gradedBy: 'rule', refs: {}, objectiveIds: [objectiveId], at: at(day), outcome: { correct }, processing: { evidence: 'done', attempts: 1 } });
      await M.LearningEvidence.create({ id: `pev-${n}`, institutionId: SCHOOL, studentId: 'stu-p', objectiveId, sourceEventId: `pe-${n}`, evidenceType: 'independent_assessment', result: correct ? 'correct' : 'incorrect', normalizedScore: correct ? 1 : 0, assistanceLevel: 'none', reliabilityWeight: 1, evidenceVersion: 'evidence-v3', occurredAt: at(day), recordedAt: new Date() });
    };
    await event(1, 'f1', true, -1);
    await event(2, 'f1', true, -1);
    await event(3, 'f1', true, -1);
    await event(5, 'f1', true, 0); // right answers on two different days: 0.2 -> 0.53 -> 0.82 -> 0.948; a day later -> above 0.95
    await event(4, 'f2', false, 0);
    const { syncLearner } = await import('../../src/services/kt/ktService');
    await syncLearner('stu-p', { institutionId: SCHOOL });
  });
  afterAll(async () => { delete process.env.KT_ENGINE; delete process.env.KT_ENGINE_ON_SCHOOLS; await stopDb(); });

  it('the plan reads the BKT state: f1 mastered (two days), f2 next (a miss does not make it a review); f1 due once forgotten', async () => {
    const { sessionPlan, stateReport, evidenceReport } = await import('../../src/services/kt/session');
    const plan = await sessionPlan({ learnerId: 'stu-p', institutionId: SCHOOL, subjectId: 'sci-physics', goalSkillId: 'f3', now: at(0.01) });
    expect(plan.review).toEqual([]);
    expect(plan.mastered).toEqual(['f1']);
    expect(plan.next.map((n) => n.skillId)).toEqual(['f2']);
    expect(plan.current).toBe('f2'); // the goal f3 is not ready (f2 below 0.8)
    const later = await sessionPlan({ learnerId: 'stu-p', institutionId: SCHOOL, subjectId: 'sci-physics', now: at(40) });
    expect(later.review.map((r) => [r.skillId, r.reason])).toEqual([['f1', 'due']]);
    expect(later.mastered).toEqual(['f1']); // still mastered: forgetting alone never ends the status
    const report = await stateReport({ learnerId: 'stu-p', institutionId: SCHOOL, subjectId: 'sci-physics', now: at(0.01) });
    expect(report.skills.map((s) => [s.skillId, s.state])).toEqual([['f1', 'mastered'], ['f2', 'learning'], ['f3', 'not_started']]);
    expect(report.skills[0].pMastery).toBeGreaterThan(0.95);
    expect(report.skills[2].pMastery).toBeNull();
    expect(report.skills[0].evidenceUrl).toBe('/api/kt/evidence?learner=stu-p&skill=f1');
    const ev = await evidenceReport('stu-p', 'f1');
    expect(ev).toHaveLength(4);
    expect(ev[3].p_after).toBeGreaterThan(ev[0].p_after);
  });

  it('the tutor context: KT lines and decisions only when the school is on; shadow leaves tutoring unchanged', async () => {
    const { buildObjectiveContext } = await import('../../src/services/learningContext');
    const { forgetSessionPlans } = await import('../../src/services/kt/session');
    const shadow = await buildObjectiveContext({ institutionId: SCHOOL, studentId: 'stu-p', objectiveId: 'f2', tutorSessionId: 'ts-1' });
    expect(shadow).not.toBeNull();
    expect(shadow!.kt).toBeUndefined();
    expect(shadow!.prompt).not.toMatch(/Knowledge tracing/);
    process.env.KT_ENGINE_ON_SCHOOLS = SCHOOL;
    forgetSessionPlans();
    const on = await buildObjectiveContext({ institutionId: SCHOOL, studentId: 'stu-p', objectiveId: 'f2', tutorSessionId: 'ts-2', history: [] });
    expect(on!.kt).toMatchObject({ current: 'f2', review: [], reviewNow: false, mastered: false, stuck: false });
    expect(on!.prompt).toMatch(/Knowledge tracing \(from quiz and assessment answers\): the target is learning/);
    expect(on!.prompt).not.toMatch(/Review first/);
    // A mastered target: move on to the next skill.
    const done = await buildObjectiveContext({ institutionId: SCHOOL, studentId: 'stu-p', objectiveId: 'f1', tutorSessionId: 'ts-3' });
    expect(done!.kt!.mastered).toBe(true);
    expect(done!.prompt).toMatch(/Mastered: keep practice short and move on to F\.2 "Forces F\.2"/);
    delete process.env.KT_ENGINE_ON_SCHOOLS;
  });
});
