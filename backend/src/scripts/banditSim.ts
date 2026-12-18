// methodBandit offline simulator (docs/tutor/METHOD_BANDIT_PLAN.md step 3). FREE AND CODE-ONLY: no database, no network, no model.
//
// WHAT THIS IS: a test of the ALGORITHM on MADE-UP learners. Each synthetic learner has a hidden base ability and hidden
// per-method affinities (plus noise); whether an answer is right comes from those numbers. It checks that the Thompson
// sampler behaves (stays inside the allowed arms, learns toward methods that work for a learner, starts close to the rules).
// WHAT THIS IS NOT: evidence of any real teaching effect. The affinities are invented; real learners may have none, or other
// ones. Only real logs (shadow, then a small live share after Mohamed's go) can say whether the bandit teaches better.
//
// Two conditions on the same learners and the same decision contexts:
//   (a) rules: the rule table's pick, always (today's behaviour);
//   (b) bandit: Thompson sampling among the arms the REAL rule table allows (armsFor on generated PlanInputs; with planner2,
//       the lesson shape's allowedMain from the real lessonPlanner), learning from its own rewards (in simulation only).
// Contexts are real PlanInputs run through the real planWithTrace / planLesson; only decisions whose rule is soft count.
//
// Usage: npx tsx src/scripts/banditSim.ts [--seed 1] [--learners 200] [--decisions 30] [--draws 1]
// Output: a markdown report on stdout.

import { allowedMain, planLesson, type LessonShape, type PlannerSignals } from '../services/lessonPlanner';
import { planWithTrace, subjectProfile, type PlanInput } from '../services/pedagogyPolicy';
import {
  armSet, armsFor, clusterKey, isSoftRule, pick, posterior, reward, seededRng, type ArmCounts, type CountMap, type Rng,
} from '../services/methodBandit';
import { STRATEGIES } from '../services/strategyRegistry';

export interface SimOptions { seed?: number; learners?: number; decisions?: number; draws?: number }
export interface SimResult {
  seed: number;
  learners: number;
  decisionsTried: number;
  softDecisions: number;
  meanArms: number;
  meanArmsPlanner2: number;
  meanArmsPedV2: number;
  rules: { meanReward: number; accuracy: number };
  bandit: { meanReward: number; accuracy: number };
  oracleAccuracy: number;
  banditNonRuleShare: number;
  banditNonRuleShareLastThird: number;
  outsideArms: number;
}

const PRIMARY = STRATEGIES.filter((s) => s.roles?.includes('primary')).map((s) => s.id);
const STATUSES = ['not_assessed', 'emerging', 'developing', 'proficient', 'mastered'];
const SUBJECTS = ['English grammar', 'Mathematics', 'History', 'Biology', undefined];
const SHAPES_BY_AGE: Record<string, PlannerSignals['ageBand']> = { c: 'child', t: 'teen', a: 'adult', u: 'unknown' };
const LEVELS = ['Pre-A1', 'A1', 'A2', 'B1', 'B2', 'C1', undefined];

interface Learner { base: number; aff: Record<string, number>; ageBand: PlannerSignals['ageBand']; level?: string; gradeLevel?: number }
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const gauss = (rng: Rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
const choose = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];

function makeLearner(rng: Rng): Learner {
  const aff: Record<string, number> = {};
  for (const m of PRIMARY) aff[m] = 0.15 * gauss(rng);
  const ageBand = SHAPES_BY_AGE[choose(rng, ['c', 't', 'a', 'u'])];
  return { base: 0.3 + 0.4 * rng(), aff, ageBand, level: choose(rng, LEVELS), gradeLevel: rng() < 0.2 ? undefined : ageBand === 'child' ? 3 + Math.floor(rng() * 5) : 8 + Math.floor(rng() * 11) };
}
// A hidden effect shared by every learner of a subject kind (so pooling over the cluster can help), plus each learner's own.
type SubjectAff = Record<string, Record<string, number>>;
function makeSubjectAff(rng: Rng): SubjectAff {
  const out: SubjectAff = {};
  for (const k of ['procedural', 'discussion', 'applied', 'unknown']) { out[k] = {}; for (const m of PRIMARY) out[k][m] = 0.1 * gauss(rng); }
  return out;
}
const pRight = (l: Learner, m: string, sub: Record<string, number>) => clamp(l.base + (sub[m] ?? 0) + (l.aff[m] ?? 0), 0.02, 0.98);

interface Ctx { input: PlanInput; ruleId: string; rulePick: string; arms: string[]; key: string; profile: string; planner2: boolean }
function makeContext(rng: Rng, i: number, lr: Learner): Ctx | null {
  const status = choose(rng, STATUSES);
  const { level, ageBand } = lr;
  const input: PlanInput = {
    objectiveId: `obj-${i}`,
    masteryStatus: status,
    masteryEstimate: status === 'not_assessed' ? null : rng(),
    evidenceStrength: status === 'not_assessed' ? 'none' : 'moderate',
    weakPrerequisiteIds: [],
    misconceptions: [],
    supportingEvidenceIds: [],
    recentResults: [],
    triedWithoutImprovement: rng() < 0.15 ? [choose(rng, PRIMARY)] : [],
    gradeLevel: lr.gradeLevel,
    subject: choose(rng, SUBJECTS),
    applicationGap: rng() < 0.1,
    ageBand,
    ...(level && /pre-a1|a1|a2/i.test(level) ? { belowB1: true } : {}),
  };
  let ruleId: string;
  let rulePick: string;
  let allow: ((id: string) => boolean) | undefined;
  let shape: LessonShape | undefined;
  if (rng() < 0.5) {
    // planner2: the real lesson planner (switchMove needs the engine switch, which is off here).
    const s: PlannerSignals = { ageBand: ageBand ?? 'unknown', level, goal: choose(rng, ['work', 'exam', 'daily', 'school', undefined] as const) };
    const lp = planLesson(input, s);
    if (lp.opener) return null; // a review opener: treated as out of the bandit's reach here
    ruleId = lp.methodRule;
    rulePick = lp.plan.primary;
    shape = lp.shape;
    const sh = shape;
    allow = (id) => allowedMain(id, sh, s, input.teacherStrategyId);
  } else {
    const t = planWithTrace(input);
    ruleId = t.ruleId;
    rulePick = t.plan.primary;
  }
  if (!isSoftRule(ruleId)) return null;
  const arms = armSet(armsFor(input, allow), rulePick);
  return { input, ruleId, rulePick, arms, key: clusterKey({ subject: input.subject, ageBand, level, belowB1: input.belowB1, shape }), profile: subjectProfile(input.subject), planner2: Boolean(shape) };
}

const add = (m: CountMap, arm: string, r: number) => { const c: ArmCounts = m[arm] ?? { S: 0, F: 0 }; m[arm] = { S: c.S + r, F: c.F + 1 - r }; };

export function runBanditSim(opts: SimOptions = {}): SimResult {
  const seed = opts.seed ?? 1;
  const nL = opts.learners ?? 200;
  const nD = opts.decisions ?? 30;
  const draws = opts.draws ?? 1;
  const world = seededRng(seed);
  const learners = Array.from({ length: nL }, () => makeLearner(world));
  const subjectAff = makeSubjectAff(world);
  // The same contexts for both conditions.
  const plans: { l: number; ctx: Ctx; outcomeSeed: number }[] = [];
  let tried = 0;
  for (let d = 0; d < nD; d++) {
    for (let l = 0; l < nL; l++) {
      tried++;
      const ctx = makeContext(world, plans.length, learners[l]);
      if (ctx) plans.push({ l, ctx, outcomeSeed: Math.floor(world() * 2 ** 31) });
    }
  }
  const outcome = (lr: Learner, arm: string, s: number, profile: string) => {
    // Common random numbers: the same uniforms decide rightness in both conditions, so differences come from the arm alone.
    const r = seededRng(s);
    const p = pRight(lr, arm, subjectAff[profile]);
    const now = [{ y: (r() < p ? 1 : 0) as 0 | 1, pHat: 0.5 }, { y: (r() < p ? 1 : 0) as 0 | 1, pHat: 0.5 }];
    const later = r() < 0.6 ? { y: (r() < p ? 1 : 0) as 0 | 1, pHat: 0.5 } : undefined;
    const ys = [...now, ...(later ? [later] : [])].map((x) => x.y as number);
    return { r: reward(now, later)!, acc: ys.reduce((a, b) => a + b, 0) / ys.length };
  };
  const banditRng = seededRng(seed ^ 0x9e3779b9);
  const cluster: Record<string, CountMap> = {};
  const learnerStats: CountMap[] = learners.map(() => ({}));
  let rSum = 0, rAcc = 0, bSum = 0, bAcc = 0, oSum = 0, nonRule = 0, outside = 0, armsSum = 0, nonRuleLate = 0, lateN = 0, p2n = 0, p2arms = 0;
  plans.forEach(({ l, ctx, outcomeSeed }, i) => {
    const lr = learners[l];
    const a = outcome(lr, ctx.rulePick, outcomeSeed, ctx.profile);
    rSum += a.r; rAcc += a.acc;
    const c = (cluster[ctx.key] ??= {});
    const out = pick(posterior(ctx.arms, ctx.rulePick, c, learnerStats[l]), banditRng, draws)!;
    if (!ctx.arms.includes(out.pick)) outside++;
    if (out.pick !== ctx.rulePick) nonRule++;
    if (i >= (plans.length * 2) / 3) { lateN++; if (out.pick !== ctx.rulePick) nonRuleLate++; }
    const b = outcome(lr, out.pick, outcomeSeed, ctx.profile);
    bSum += b.r; bAcc += b.acc;
    add(c, out.pick, b.r);
    add(learnerStats[l], out.pick, b.r);
    oSum += Math.max(...ctx.arms.map((m) => pRight(lr, m, subjectAff[ctx.profile])));
    armsSum += ctx.arms.length;
    if (ctx.planner2) { p2n++; p2arms += ctx.arms.length; }
  });
  const n = plans.length || 1;
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return {
    seed, learners: nL, decisionsTried: tried, softDecisions: plans.length, meanArms: r3(armsSum / n),
    meanArmsPlanner2: r3(p2arms / (p2n || 1)), meanArmsPedV2: r3((armsSum - p2arms) / (plans.length - p2n || 1)),
    rules: { meanReward: r3(rSum / n), accuracy: r3(rAcc / n) },
    bandit: { meanReward: r3(bSum / n), accuracy: r3(bAcc / n) },
    oracleAccuracy: r3(oSum / n),
    banditNonRuleShare: r3(nonRule / n),
    banditNonRuleShareLastThird: r3(nonRuleLate / (lateN || 1)),
    outsideArms: outside,
  };
}

export function simReport(r: SimResult): string {
  return [
    '# methodBandit offline simulation',
    '',
    '**Made-up learners, not real teaching effect.** Each synthetic learner has hidden per-method affinities; this checks the algorithm only.',
    '',
    `Seed ${r.seed}, ${r.learners} learners, ${r.decisionsTried} decisions generated, ${r.softDecisions} on a soft rule (counted). Mean arms per decision: ${r.meanArms} (planner2 on: ${r.meanArmsPlanner2}; planner2 off: ${r.meanArmsPedV2}).`,
    '',
    '| Condition | Mean reward | Share right |',
    '|---|---|---|',
    `| (a) rules always | ${r.rules.meanReward} | ${r.rules.accuracy} |`,
    `| (b) bandit among allowed arms | ${r.bandit.meanReward} | ${r.bandit.accuracy} |`,
    `| best allowed arm (hidden, upper bound) | | ${r.oracleAccuracy} |`,
    '',
    `- Bandit picked a non-rules arm: ${r.banditNonRuleShare} of decisions (last third: ${r.banditNonRuleShareLastThird}).`,
    `- Picks outside armsFor: ${r.outsideArms} (must be 0).`,
    '',
  ].join('\n');
}

function arg(name: string): number | undefined {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isFinite(v) ? v : undefined;
}
if (process.argv[1] && /banditSim\.(ts|js)$/.test(process.argv[1])) {
  process.stdout.write(simReport(runBanditSim({ seed: arg('seed'), learners: arg('learners'), decisions: arg('decisions'), draws: arg('draws') })));
}
