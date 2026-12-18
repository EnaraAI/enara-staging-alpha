import { afterEach, describe, expect, it, vi } from 'vitest';
import { engineV2 } from '../src/services/engineV2';
import {
  armSet, armsFor, clusterKey, clusterWeight, contextCodes, isSoftRule, pick, posterior, reward, rewardParts, sampleBeta, seededRng,
  shadowDecide, SOFT_RULES,
} from '../src/services/methodBandit';
import { METHOD_RULES, planWithTrace, type PlanInput } from '../src/services/pedagogyPolicy';
import { allowedMain, plannerRules } from '../src/services/lessonPlanner';
import { gradedOutcome } from '../src/services/methodBanditReward';
import { banditShadowHook } from '../src/services/methodBanditShadow';
import { MethodBanditLog, MethodBanditStat } from '../src/models/MethodBandit';
import { runBanditSim } from '../src/scripts/banditSim';
import * as rewardJob from '../src/services/methodBanditReward';

// The reward job reads the database; the hook tests only check that nothing is written, so it is replaced by a no-op here.
vi.mock('../src/services/methodBanditReward', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/methodBanditReward')>()),
  settleRewards: vi.fn(async () => ({ checked: 0, done: 0, partial: 0, noData: 0, credited: 0, failed: 0 })),
}));

// methodBandit (docs/tutor/METHOD_BANDIT_PLAN.md, owner approved 18 Dec 2026, shadow only): the pure parts.
const base = (over: Partial<PlanInput> = {}): PlanInput => ({
  objectiveId: 'o-1',
  masteryStatus: 'developing',
  masteryEstimate: 0.5,
  evidenceStrength: 'moderate',
  weakPrerequisiteIds: [],
  misconceptions: [],
  supportingEvidenceIds: ['e1'],
  recentResults: [],
  triedWithoutImprovement: [],
  gradeLevel: 10,
  subject: 'Mathematics',
  ...over,
});

describe('methodBandit: soft rules', () => {
  it('every soft rule id exists in the rule tables; hard rows and the L1 contrast row are not soft', () => {
    const ids = new Set([...METHOD_RULES.map((r) => r.id), ...Object.values(plannerRules({ ageBand: 'adult' }, 'TASK')).flat().map((r) => r.id), 'FALLBACK']);
    for (const id of SOFT_RULES) expect(ids.has(id), id).toBe(true);
    for (const hard of ['M1_TEACHER', 'M2_PREREQUISITE', 'M3_REVIEW_OPENING', 'M4_RETENTION_LAPSED', 'M5_SWITCH', 'M6_PERSISTENT', 'M7a_CONCEPTUAL', 'M7b_PROCEDURAL', 'M7c_MISREAD', 'P1_L1_CONTRAST']) {
      expect(isSoftRule(hard), hard).toBe(false);
    }
  });
});

describe('methodBandit: arms', () => {
  it('only main methods that pass usable(); never teacher-only or prerequisite remediation', () => {
    const arms = armsFor(base({ triedWithoutImprovement: ['scaffolding'] }));
    expect(arms).not.toContain('scaffolding');
    expect(arms).not.toContain('project_based');
    expect(arms).not.toContain('prerequisite_remediation');
    expect(arms).not.toContain('think_aloud'); // supporting only
    expect(arms).toContain('worked_example');
  });
  it('planner2: the shape\'s allowedMain narrows the arms', () => {
    const s = { ageBand: 'adult' as const, level: 'B1' };
    const arms = armsFor(base(), (id) => allowedMain(id, 'TTT', s));
    for (const a of arms) expect(allowedMain(a, 'TTT', s)).toBe(true);
    expect(arms.length).toBeLessThan(armsFor(base()).length);
  });
  it('the rules\' pick is always an arm', () => {
    expect(armSet(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
    expect(armSet(['a', 'b'], 'a')).toEqual(['a', 'b']);
  });
});

describe('methodBandit: posterior and pick', () => {
  it('with no data the posterior favours the rules\' pick (highest mean and highest pick chance)', () => {
    const input = base();
    const t = planWithTrace(input);
    const arms = armSet(armsFor(input), t.plan.primary);
    const post = posterior(arms, t.plan.primary, {}, {});
    const mean = (p: { alpha: number; beta: number }) => p.alpha / (p.alpha + p.beta);
    const rule = post.find((p) => p.arm === t.plan.primary)!;
    for (const p of post) if (p.arm !== rule.arm) expect(mean(rule)).toBeGreaterThan(mean(p));
    const out = pick(post, seededRng(7))!;
    const top = Object.entries(out.probs).sort((a, b) => b[1] - a[1])[0][0];
    expect(top).toBe(t.plan.primary);
  });
  it('picks are always inside the arms and probs sum to 1', () => {
    const rng = seededRng(3);
    const arms = ['direct_instruction', 'worked_example', 'scaffolding', 'analogy'];
    for (let i = 0; i < 50; i++) {
      const out = pick(posterior(arms, 'scaffolding', { analogy: { S: i, F: 2 } }, { worked_example: { S: 1, F: i } }), rng, 200)!;
      expect(arms).toContain(out.pick);
      expect(Object.keys(out.probs).sort()).toEqual([...arms].sort());
      expect(Object.values(out.probs).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    }
  });
  it('k shrinks as the learner\'s own count grows (k0 = 10, n0 = 10)', () => {
    expect(clusterWeight(0)).toBe(10);
    expect(clusterWeight(30)).toBe(2.5);
    for (let n = 0; n < 50; n++) expect(clusterWeight(n + 1)).toBeLessThan(clusterWeight(n));
  });
  it('the formulas: alpha = a0 + k*m + S_l, beta = b0 + k*(1-m) + F_l, k = min(k0*n0/(n0+n_l), n_c)', () => {
    const [p] = posterior(['x'], 'x', { x: { S: 8, F: 0 } }, { x: { S: 6, F: 4 } });
    const m = 9 / 10;
    const k = Math.min(10 * 10 / 20, 8);
    expect(p.alpha).toBeCloseTo(8 + k * m + 6, 9);
    expect(p.beta).toBeCloseTo(2 + k * (1 - m) + 4, 9);
    // Little cluster evidence: the cluster weighs only as much as its own count.
    const [q] = posterior(['x'], 'x', { x: { S: 1, F: 1 } }, {});
    expect(q.alpha).toBeCloseTo(8 + 2 * 0.5, 9);
    // No cluster data: nothing added, the rules' prior stands.
    const [r] = posterior(['x', 'y'], 'x', {}, {});
    expect([r.alpha, r.beta]).toEqual([8, 2]);
  });
  it('Beta sampling stays in (0, 1) and has about the right mean; the same seed gives the same draws', () => {
    const rng = seededRng(11);
    const xs = Array.from({ length: 4000 }, () => sampleBeta(4, 2, rng));
    expect(xs.every((x) => x > 0 && x < 1)).toBe(true);
    expect(xs.reduce((a, b) => a + b, 0) / xs.length).toBeCloseTo(4 / 6, 1);
    expect(sampleBeta(0.5, 3, seededRng(5))).toBe(sampleBeta(0.5, 3, seededRng(5)));
  });
});

describe('methodBandit: reward', () => {
  it('maps (1 + g) / 2 and stays in [0, 1]; 60/40, or one part alone', () => {
    for (const y of [0, 1] as const) for (const pHat of [0, 0.3, 0.5, 1, -2, 7, NaN]) {
      const r = reward([{ y, pHat }, { y, pHat }], { y, pHat })!;
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(1);
    }
    expect(reward([{ y: 1, pHat: 0.5 }], undefined)).toBeCloseTo(0.75, 9);
    expect(reward(undefined, { y: 0, pHat: 0.5 })).toBeCloseTo(0.25, 9);
    expect(reward([{ y: 1, pHat: 0.5 }], { y: 0, pHat: 0.5 })).toBeCloseTo(0.6 * 0.75 + 0.4 * 0.25, 9);
    expect(reward([], undefined)).toBeNull();
    expect(rewardParts([{ y: 1, pHat: 0 }, { y: 1, pHat: 0 }, { y: 0, pHat: 0 }], undefined).now).toBe(1); // at most 2 items
  });
  it('reads a graded reply: right only with hint level 0 and no answer released, on the target objective', () => {
    const lt = (o: Record<string, unknown>) => ({ languageTurn: { objectiveId: 'o-1', answeringCheck: true, assessment: { verdict: 'CORRECT' }, hintLevel: 0, ...o } });
    expect(gradedOutcome(lt({}), 'o-1')).toBe(1);
    expect(gradedOutcome(lt({ hintLevel: 1 }), 'o-1')).toBe(0);
    expect(gradedOutcome(lt({ answerReleased: true }), 'o-1')).toBe(0);
    expect(gradedOutcome(lt({ assessment: { verdict: 'INCORRECT' } }), 'o-1')).toBe(0);
    expect(gradedOutcome(lt({ answeringCheck: false }), 'o-1')).toBeNull();
    expect(gradedOutcome(lt({ assessment: { verdict: 'NOT_EVALUATED' } }), 'o-1')).toBeNull();
    expect(gradedOutcome(lt({}), 'o-2')).toBeNull();
    expect(gradedOutcome({ practiceTurn: { objectiveId: 'o-1', answeringCheck: true, assessment: { verdict: 'PARTIALLY_CORRECT' } } }, 'o-1')).toBe(0);
    expect(gradedOutcome({ teaching: { objectiveId: 'o-1' }, practiceTurn: { answeringCheck: true, assessment: { verdict: 'CORRECT' } } }, 'o-1')).toBe(1);
  });
});

describe('methodBandit: context codes', () => {
  it('cluster key and codes carry codes only', () => {
    const ctx = { subject: 'Mathematics', ageBand: 'teen', level: 'A2', shape: 'PPP', masteryStatus: 'emerging', masteryEstimate: 0.42, misconceptionCategories: ['b', 'a', 'a'], firstTurn: true, openErrors: 4 };
    expect(clusterKey(ctx)).toBe('procedural|teen|low|PPP');
    expect(contextCodes(ctx)).toEqual({ masteryStatus: 'emerging', masteryBucket: '0.3-0.6', misconceptions: ['a', 'b'], weakPrereq: false, firstTurn: true, openErrors: '3+', objectiveResolution: 'session' });
  });
  it('a hard rule gives no shadow decision', () => {
    expect(shadowDecide({ input: base(), ruleId: 'M2_PREREQUISITE', rulePick: 'prerequisite_remediation', ctx: {}, cluster: {}, learner: {} })).toBeNull();
  });
});

describe('methodBandit switch and hook', () => {
  afterEach(() => { delete process.env.ENARA_ENGINE_V2; vi.restoreAllMocks(); vi.mocked(rewardJob.settleRewards).mockClear(); });
  it('is named-only: "all" does not turn it on', () => {
    process.env.ENARA_ENGINE_V2 = 'all';
    expect(engineV2('methodBandit')).toBe(false);
    process.env.ENARA_ENGINE_V2 = 'planner2,methodBandit';
    expect(engineV2('methodBandit')).toBe(true);
  });
  it('the hook never runs when the switch is off (no database call)', async () => {
    const create = vi.spyOn(MethodBanditLog, 'create');
    const find = vi.spyOn(MethodBanditStat, 'find');
    for (const v of ['', 'all', 'planner2,teach2']) {
      process.env.ENARA_ENGINE_V2 = v;
      expect(await banditShadowHook({ institutionId: 'S', studentId: 'st', objectiveId: 'o-1', decisionId: 'pd-1', input: base(), taughtPrimary: 'scaffolding', ruleId: 'M10_BY_MASTERY', ctx: {} })).toBe(false);
    }
    expect(create).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
    expect(rewardJob.settleRewards).not.toHaveBeenCalled();
  });
  it('on, but a hard rule or a hard override: nothing is written', async () => {
    process.env.ENARA_ENGINE_V2 = 'methodBandit';
    const create = vi.spyOn(MethodBanditLog, 'create');
    expect(await banditShadowHook({ institutionId: 'S', studentId: 'st', objectiveId: 'o-1', decisionId: 'pd-1', input: base(), taughtPrimary: 'analogy', ruleId: 'P1_L1_CONTRAST', ctx: {} })).toBe(false);
    expect(await banditShadowHook({ institutionId: 'S', studentId: 'st', objectiveId: 'o-1', decisionId: 'pd-1', input: base(), taughtPrimary: 'scaffolding', ruleId: 'M10_BY_MASTERY', hardOverride: true, ctx: {} })).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('banditSim', () => {
  it('a small run is deterministic with a seed and never picks outside the arms', () => {
    const a = runBanditSim({ seed: 4, learners: 12, decisions: 6 });
    const b = runBanditSim({ seed: 4, learners: 12, decisions: 6 });
    expect(a).toEqual(b);
    expect(a.outsideArms).toBe(0);
    expect(a.softDecisions).toBeGreaterThan(0);
    expect(runBanditSim({ seed: 5, learners: 12, decisions: 6 })).not.toEqual(a);
  });
});
