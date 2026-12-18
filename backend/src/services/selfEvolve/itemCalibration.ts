// Self-evolving loop 2 (switch itemCalibration; docs/tutor/SELF_EVOLVING_PLAN.md §2): question difficulty measured from answers.
//
// Model (Rasch, joint maximum a posteriori): P(right | learner l, item i) = sigmoid(theta_l - b_i), with priors
//   theta_l ~ N(m_g, 1)                       (learners; m_g = the mean ability of the learner's school, fitted too, so a strong school's
//                                              learners are not pulled toward the average and its questions do not look harder)
//   b_i     ~ N(mu_i, SIGMA_B^2), mu_i = TAG_LOGIT * (tag - 3)   (items; tag = the author's 1-5 difficulty, Easy/Medium/Hard = 2/3/4)
// fitted by alternating Newton steps. The prior is the shrinkage: an item with few answers stays near its tag and moves to its
// measured value as answers come in. Learner ability and item difficulty are fitted together, so a question answered by a strong
// school is not called easy just because that school is strong.
//
// Two fits per run: per school (each school's own questions, key aq:<assessment>:<question>), and pooled across schools, where a
// question shares its key with copies in other schools (bank:<item>:v<n> or cx:<content hash>; keys.ts). Pooled rows are written
// only for questions seen in 2+ schools. Answers: the latest final attempt per learner and assessment; right = half the points or
// more, else isCorrect. Demo-seeded assessments are left out unless includeDemo. Stored: counts, rates and fitted numbers only.
import { Assessment } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { BankItem } from '../../models/BankItem';
import { ItemCalibration, SelfEvolveRun, type IItemCalibration, type ItemFlag } from '../../models/SelfEvolve';
import { answerRight, finalAttempt, poolKeyOf, schoolItemKey, type QuestionLike } from './keys';

export const CALIBRATION_VERSION = 'rasch-v1';
export const SIGMA_B = 1;
export const TAG_LOGIT = 0.8;
/** From this many answers an item's measured values are trusted and it can be flagged. */
export const MEASURED_MIN = 30;
export const TOO_EASY_P = 0.95;
export const TOO_HARD_P = 0.1;

export interface Obs { l: number; i: number; y: 0 | 1 }
export interface FitResult { theta: number[]; b: number[]; bSe: number[]; iterations: number }

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** The prior mean of an item's difficulty from its tag (1-5, or Easy/Medium/Hard); 0 with no tag. */
export function tagMean(tag: number | string | null | undefined): number {
  const t = typeof tag === 'string' ? ({ easy: 2, medium: 3, hard: 4 } as Record<string, number>)[tag.toLowerCase()] : tag;
  return typeof t === 'number' && t >= 1 && t <= 5 ? TAG_LOGIT * (t - 3) : 0;
}

/** Joint MAP Rasch fit. Pure; exported for tests. */
export function fitRasch(obs: Obs[], nLearners: number, priorB: number[], opts: { maxIter?: number; tol?: number; groups?: number[] } = {}): FitResult {
  const nItems = priorB.length;
  const theta = new Array<number>(nLearners).fill(0);
  const group = opts.groups ?? new Array<number>(nLearners).fill(0);
  const nGroups = Math.max(0, ...group) + 1;
  const groupMean = new Array<number>(nGroups).fill(0);
  const b = priorB.slice();
  const byItem: Obs[][] = Array.from({ length: nItems }, () => []);
  const byLearner: Obs[][] = Array.from({ length: nLearners }, () => []);
  for (const o of obs) { byItem[o.i].push(o); byLearner[o.l].push(o); }
  const maxIter = opts.maxIter ?? 100;
  const tol = opts.tol ?? 1e-5;
  const s2 = SIGMA_B * SIGMA_B;
  let it = 0;
  for (; it < maxIter; it++) {
    let delta = 0;
    // Each school's mean ability (a weak N(0, 2^2) prior keeps it finite for a school with few answers).
    const gs = new Array<number>(nGroups).fill(0);
    const gn = new Array<number>(nGroups).fill(0);
    for (let l = 0; l < nLearners; l++) { gs[group[l]] += theta[l]; gn[group[l]]++; }
    for (let k = 0; k < nGroups; k++) groupMean[k] = gs[k] / (gn[k] + 0.25);
    for (let l = 0; l < nLearners; l++) {
      let g = -(theta[l] - groupMean[group[l]]);
      let h = -1;
      for (const o of byLearner[l]) { const p = sigmoid(theta[l] - b[o.i]); g += o.y - p; h -= p * (1 - p); }
      const step = Math.max(-2, Math.min(2, g / h));
      theta[l] -= step;
      delta = Math.max(delta, Math.abs(step));
    }
    for (let i = 0; i < nItems; i++) {
      let g = -(b[i] - priorB[i]) / s2;
      let h = -1 / s2;
      for (const o of byItem[i]) { const p = sigmoid(theta[o.l] - b[i]); g += p - o.y; h -= p * (1 - p); }
      const step = Math.max(-2, Math.min(2, g / h));
      b[i] -= step;
      delta = Math.max(delta, Math.abs(step));
    }
    if (delta < tol) { it++; break; }
  }
  const bSe = b.map((bi, i) => {
    let info = 1 / s2;
    for (const o of byItem[i]) { const p = sigmoid(theta[o.l] - bi); info += p * (1 - p); }
    return 1 / Math.sqrt(info);
  });
  return { theta, b, bSe, iterations: it };
}

/** Point-biserial correlation of each item with the learner's share right on the OTHER items they answered (2+ items). Pure. */
export function discriminations(obs: Obs[], nLearners: number, nItems: number): (number | null)[] {
  const sum = new Array<number>(nLearners).fill(0);
  const cnt = new Array<number>(nLearners).fill(0);
  for (const o of obs) { sum[o.l] += o.y; cnt[o.l]++; }
  const pairs: [number, number][][] = Array.from({ length: nItems }, () => []);
  for (const o of obs) if (cnt[o.l] >= 2) pairs[o.i].push([o.y, (sum[o.l] - o.y) / (cnt[o.l] - 1)]);
  return pairs.map((ps) => {
    if (ps.length < 5) return null;
    const mx = ps.reduce((n, p) => n + p[0], 0) / ps.length;
    const my = ps.reduce((n, p) => n + p[1], 0) / ps.length;
    let sxy = 0; let sxx = 0; let syy = 0;
    for (const [x, y] of ps) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
    return sxx > 0 && syy > 0 ? r4(sxy / Math.sqrt(sxx * syy)) : null;
  });
}

/** The flags of one measured item. Pure. */
export function itemFlags(n: number, pValue: number, discrimination: number | null): ItemFlag[] {
  if (n < MEASURED_MIN) return [];
  const f: ItemFlag[] = [];
  if (pValue >= TOO_EASY_P) f.push('too_easy');
  if (pValue <= TOO_HARD_P) f.push('too_hard');
  if (discrimination !== null && discrimination < 0) f.push('negative_discrimination');
  return f;
}

interface ItemInfo { key: string; prior: number; tag: number | null; meta: Partial<IItemCalibration>; schools: Set<string> }
interface Answer { learner: string; school: string; item: ItemInfo; y: 0 | 1 }

/** Fits one set of answers and returns the rows to write. Pure apart from the fit. */
export function calibrate(answers: Answer[], scope: 'school' | 'pooled', institutionId: string | null, now: Date, includesDemo: boolean): IItemCalibration[] {
  const learners = new Map<string, number>();
  const items = new Map<string, number>();
  const schoolIx = new Map<string, number>();
  const groups: number[] = [];
  const infos: ItemInfo[] = [];
  const obs: Obs[] = [];
  for (const a of answers) {
    if (!schoolIx.has(a.school)) schoolIx.set(a.school, schoolIx.size);
    if (!learners.has(a.learner)) { learners.set(a.learner, learners.size); groups.push(schoolIx.get(a.school)!); }
    if (!items.has(a.item.key)) { items.set(a.item.key, infos.length); infos.push(a.item); }
    obs.push({ l: learners.get(a.learner)!, i: items.get(a.item.key)!, y: a.y });
  }
  if (!obs.length) return [];
  const fit = fitRasch(obs, learners.size, infos.map((x) => x.prior), { groups });
  const disc = discriminations(obs, learners.size, infos.length);
  const n = new Array<number>(infos.length).fill(0);
  const right = new Array<number>(infos.length).fill(0);
  for (const o of obs) { n[o.i]++; right[o.i] += o.y; }
  return infos.map((info, i) => {
    const p = n[i] ? right[i] / n[i] : 0;
    return {
      ...info.meta,
      scope, institutionId, itemKey: info.key, schools: info.schools.size, n: n[i], correct: right[i], pValue: r4(p), b: r4(fit.b[i]), bSe: r4(fit.bSe[i]),
      discrimination: disc[i], tagDifficulty: info.tag, measured: n[i] >= MEASURED_MIN, flags: itemFlags(n[i], p, disc[i]),
      includesDemo, computedAt: now, calibrationVersion: CALIBRATION_VERSION,
    } as IItemCalibration;
  });
}

export interface CalibrationResult {
  schools: number; assessments: number; answers: number; schoolItems: number; pooledItems: number; measured: number;
  flagged: Record<ItemFlag, number>; bankItemsUpdated: number; dryRun: boolean; ms: number;
}

/** The nightly job. Writes only item_calibrations (and BankItem.stats for questions copied from the bank) unless dryRun. */
export async function runItemCalibration(opts: { institutionId?: string; includeDemo?: boolean; dryRun?: boolean; maxAssessments?: number; now?: Date } = {}): Promise<CalibrationResult> {
  const t0 = Date.now();
  const now = opts.now ?? new Date();
  const includeDemo = opts.includeDemo === true;
  const dryRun = opts.dryRun === true;
  const filter: Record<string, unknown> = {};
  if (!includeDemo) filter.origin = { $ne: 'demo_seed' };
  if (opts.institutionId) filter.institutionId = opts.institutionId;
  const assessments = await Assessment.find(filter)
    .select('id institutionId difficulty questions.id questions.type questions.text questions.options questions.correctAnswer questions.difficulty questions.objectiveIds questions.itemId questions.itemVersion questions.engine.type questions.engine.options questions.engine.answer_key')
    .limit(Math.min(5000, opts.maxAssessments ?? 3000)).lean();
  const answers: Answer[] = [];
  const schoolItem = new Map<string, ItemInfo>();
  const poolItem = new Map<string, ItemInfo>();
  const poolOfSchoolItem = new Map<string, string>();
  let usedAssessments = 0;
  for (const as of assessments) {
    const school = String(as.institutionId ?? 'none');
    const attempts = await AssessmentAttempt.find({ assessmentId: as.id, status: 'submitted' })
      .select('studentId status gradingStatus submittedAt answers.questionId answers.isCorrect answers.points answers.maxPoints').sort({ submittedAt: 1 }).lean();
    const latest = new Map<string, (typeof attempts)[number]>();
    for (const a of attempts) if (finalAttempt(a)) latest.set(String(a.studentId), a);
    if (!latest.size) continue;
    usedAssessments++;
    for (const q of (as.questions ?? []) as unknown as QuestionLike[]) {
      const key = schoolItemKey(as.id, q.id);
      const tag = typeof q.difficulty === 'number' ? q.difficulty : null;
      const prior = tag !== null ? tagMean(tag) : tagMean((as as { difficulty?: string }).difficulty);
      const pk = poolKeyOf(q);
      const meta: Partial<IItemCalibration> = { assessmentId: as.id, questionId: q.id, poolKey: pk, ...(q.objectiveIds?.length ? { objectiveIds: q.objectiveIds } : {}), ...(q.itemId ? { bankItemId: q.itemId, bankItemVersion: q.itemVersion ?? 1 } : {}) };
      const info: ItemInfo = { key, prior, tag, meta, schools: new Set([school]) };
      schoolItem.set(`${school}|${key}`, info);
      if (pk) {
        const pooled = poolItem.get(pk) ?? { key: pk, prior, tag, meta: { poolKey: pk, ...(q.itemId ? { bankItemId: q.itemId, bankItemVersion: q.itemVersion ?? 1 } : {}) }, schools: new Set<string>() };
        pooled.schools.add(school);
        poolItem.set(pk, pooled);
        poolOfSchoolItem.set(`${school}|${key}`, pk);
      }
      for (const [learner, at] of latest) {
        const a = (at.answers ?? []).find((x) => x.questionId === q.id);
        const c = a ? answerRight(a) : null;
        if (c === null) continue;
        answers.push({ learner: `${school}|${learner}`, school, item: info, y: c ? 1 : 0 });
      }
    }
  }
  const rows: IItemCalibration[] = [];
  const schools = [...new Set(answers.map((a) => a.school))];
  for (const s of schools) rows.push(...calibrate(answers.filter((a) => a.school === s), 'school', s === 'none' ? null : s, now, includeDemo));
  // Pooled: shared questions under their pooled key (2+ schools); every other question stays its school's own, so it still helps
  // place the learners on one scale.
  const pooledAnswers = answers.map((a) => {
    const pk = poolOfSchoolItem.get(`${a.school}|${a.item.key}`);
    const shared = pk ? poolItem.get(pk)! : undefined;
    return shared && shared.schools.size >= 2 ? { ...a, item: shared } : { ...a, item: { ...a.item, key: `${a.school}|${a.item.key}` } };
  });
  const pooledRows = schools.length >= 2 ? calibrate(pooledAnswers, 'pooled', null, now, includeDemo).filter((r) => r.schools >= 2) : [];
  rows.push(...pooledRows);
  const out: CalibrationResult = {
    schools: schools.length, assessments: usedAssessments, answers: answers.length,
    schoolItems: rows.filter((r) => r.scope === 'school').length, pooledItems: pooledRows.length, measured: rows.filter((r) => r.measured).length,
    flagged: { too_easy: 0, too_hard: 0, negative_discrimination: 0 }, bankItemsUpdated: 0, dryRun, ms: 0,
  };
  for (const r of rows) for (const f of r.flags) out.flagged[f]++;
  if (!dryRun) {
    if (rows.length) {
      await ItemCalibration.bulkWrite(rows.map((r) => ({
        updateOne: { filter: { scope: r.scope, institutionId: r.institutionId, itemKey: r.itemKey }, update: { $set: r }, upsert: true },
      })), { ordered: false });
    }
    // Rows not refreshed by this run (their answers are gone or out of scope) are removed.
    await ItemCalibration.deleteMany({ computedAt: { $lt: now }, ...(opts.institutionId ? { scope: 'school', institutionId: opts.institutionId } : {}) });
    // BankItem.stats for questions copied from the bank: the pooled row when there is one, else the largest school row.
    const bank = new Map<string, IItemCalibration>();
    for (const r of rows) {
      if (!r.bankItemId) continue;
      const k = `${r.bankItemId}|${r.bankItemVersion ?? 1}`;
      const cur = bank.get(k);
      if (!cur || (r.scope === 'pooled' && cur.scope !== 'pooled') || (r.scope === cur.scope && r.n > cur.n)) bank.set(k, r);
    }
    for (const r of bank.values()) {
      const res = await BankItem.updateOne({ id: r.bankItemId, version: r.bankItemVersion ?? 1 }, {
        $set: { 'stats.attempts': r.n, 'stats.correct': r.correct, 'stats.p_value': r.pValue, 'stats.discrimination': r.discrimination, 'stats.computed_at': now },
      });
      out.bankItemsUpdated += res.modifiedCount ?? 0;
    }
  }
  out.ms = Date.now() - t0;
  if (!dryRun) await SelfEvolveRun.updateOne({ job: 'itemCalibration' }, { $set: { lastRunAt: now, lastResult: out } }, { upsert: true });
  return out;
}

/** The measured difficulty of one question for the tutor and prediction work: the pooled value when the question is shared, else the school's. */
export async function itemDifficulty(p: { institutionId?: string | null; assessmentId: string; questionId: string }): Promise<{ b: number; bSe: number; n: number; measured: boolean; scope: 'school' | 'pooled' } | null> {
  const own = await ItemCalibration.findOne({ scope: 'school', institutionId: p.institutionId ?? null, itemKey: schoolItemKey(p.assessmentId, p.questionId) }).lean();
  const pooled = own?.poolKey ? await ItemCalibration.findOne({ scope: 'pooled', institutionId: null, itemKey: own.poolKey }).lean() : null;
  const r = pooled && pooled.n >= (own?.n ?? 0) ? pooled : own;
  return r ? { b: r.b, bSe: r.bSe, n: r.n, measured: r.measured, scope: r.scope } : null;
}

export type DifficultyLevel = 'easy' | 'medium' | 'hard';
/** Plain level from the Rasch difficulty: below -0.7 easy, above 0.7 hard (about 67% / 33% right for an average learner). */
export const EASY_B = -0.7;
export const HARD_B = 0.7;

export interface DifficultyView {
  questionId: string;
  measured: boolean;
  /** Answers behind the value (the pooled count when the pooled value is used). */
  n: number;
  pValue: number | null;
  level: DifficultyLevel | null;
  /** How the measured value compares with the author's tag, when both exist. */
  comparedToTag: 'easier' | 'as_tagged' | 'harder' | null;
  flags: ItemFlag[];
  /** 'pooled' when other schools' answers to the same question are counted too. */
  scope: 'school' | 'pooled' | null;
  schools: number;
}

/** What a teacher sees for one question: the pooled row when the question is shared and pooled has more answers, else the school's. Pure. */
export function difficultyView(questionId: string, own: IItemCalibration | null | undefined, pooled: IItemCalibration | null | undefined): DifficultyView {
  const r = pooled && pooled.n >= (own?.n ?? 0) ? pooled : own;
  if (!r) return { questionId, measured: false, n: 0, pValue: null, level: null, comparedToTag: null, flags: [], scope: null, schools: 0 };
  const level: DifficultyLevel | null = r.measured ? (r.b < EASY_B ? 'easy' : r.b > HARD_B ? 'hard' : 'medium') : null;
  const tag = typeof r.tagDifficulty === 'number' ? tagMean(r.tagDifficulty) : null;
  const comparedToTag = r.measured && tag !== null ? (r.b - tag > 0.5 ? 'harder' : r.b - tag < -0.5 ? 'easier' : 'as_tagged') : null;
  return { questionId, measured: r.measured, n: r.n, pValue: r.pValue, level, comparedToTag, flags: r.measured ? r.flags : [], scope: r.scope, schools: r.schools };
}

/** The teacher's view for every question of one assessment in one school (empty when the switch is off). */
export async function assessmentDifficulty(p: { institutionId?: string | null; assessmentId: string; questionIds: string[] }): Promise<DifficultyView[] | null> {
  const { itemCalibrationOn } = await import('./keys');
  if (!itemCalibrationOn()) return null;
  const keys = p.questionIds.map((q) => schoolItemKey(p.assessmentId, q));
  const own = await ItemCalibration.find({ scope: 'school', institutionId: p.institutionId ?? null, itemKey: { $in: keys } }).lean();
  const pk = [...new Set(own.map((r) => r.poolKey).filter((k): k is string => !!k))];
  const pooled = pk.length ? await ItemCalibration.find({ scope: 'pooled', institutionId: null, itemKey: { $in: pk } }).lean() : [];
  const ownBy = new Map(own.map((r) => [r.itemKey, r]));
  const pooledBy = new Map(pooled.map((r) => [r.itemKey, r]));
  return p.questionIds.map((q) => {
    const o = ownBy.get(schoolItemKey(p.assessmentId, q));
    return difficultyView(q, o, o?.poolKey ? pooledBy.get(o.poolKey) : null);
  });
}

/** For the item bank: the measured view of each bank item version (pooled first, else the school's largest row). */
export async function bankDifficulty(p: { institutionId?: string | null; items: { id: string; version: number }[] }): Promise<Map<string, DifficultyView>> {
  const out = new Map<string, DifficultyView>();
  const { itemCalibrationOn } = await import('./keys');
  if (!itemCalibrationOn() || !p.items.length) return out;
  const rows = await ItemCalibration.find({ bankItemId: { $in: p.items.map((i) => i.id) }, $or: [{ scope: 'pooled' }, { scope: 'school', institutionId: p.institutionId ?? null }] }).lean();
  for (const it of p.items) {
    const mine = rows.filter((r) => r.bankItemId === it.id && (r.bankItemVersion ?? 1) === it.version);
    const pooled = mine.find((r) => r.scope === 'pooled');
    const own = mine.filter((r) => r.scope === 'school').sort((a, b) => b.n - a.n)[0];
    if (pooled || own) out.set(`${it.id}|${it.version}`, difficultyView(it.id, own, pooled));
  }
  return out;
}
