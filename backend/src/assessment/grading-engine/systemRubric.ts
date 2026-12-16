// Mishkat fix (A) (owner-approved to prepare, 16 Dec 2026; ships with the other Mishkat changes after the owner's go): marks on the
// school's education-system rubric. Research: scratchpad mishkat-longessay/PLAN_RUBRIC_TRAIN_2.md (fix A), REPORT_S1.md ("Rubric-
// conditioned marking", "Rubric training (4 common criteria)"), branches claude/lms-mishkat-rubric-cond and claude/lms-mishkat-rubric-train.
//
// ESSAYS. Mishkat keeps marking with r3's own five traits (task_completion, grammar_accuracy, vocabulary_range, organisation, mechanics),
// exactly as today. When the grade is served, the final levels are converted with a FIXED, pure mapping:
//   1. r3's traits -> the 4 common criteria (0-2 each; rubric-train rt_common.lms5_to_c4):
//        content      <- task_completion            (r3's own served task trait; NEVER the CAST relevance score: using CAST relevance
//                                                     as "content" is what cost LAILA's task trait 0.065 in the 4-criteria round)
//        organisation <- organisation
//        language     <- round half up of mean(grammar_accuracy, vocabulary_range)
//        mechanics    <- mechanics
//   2. the 4 -> the school's system criteria and weights (SYSTEMS below).
// SHORT ANSWERS (an answer key: the item's content points). The mark out of 5 against the model answer (Egyptian / Algerian answer-key
// practice) -> content with the fixed edges <= 1.5 -> 0, <= 3.5 -> 1, else 2. How the mark is made:
//   - default, the per-point cutoff (the method ready to ship, REPORT5: r3, wording v3, a point counts if P(point) >= 0.52; QWK 0.87 on
//     the old 50 and 0.81 on the 500 test): one Mishkat call per content point; mark = 5 x points present / points;
//   - sub-switch LMS_MISHKAT_SYSTEM_RUBRIC_ANSWER_KEY: the answer-key wording the rubric-conditioned test chose (S6s: one criterion,
//     "mark out of 5", six model-answer descriptors, plus the system line). On the dev questions (existing scores only, never the 500
//     test) it did not beat the per-point cutoff (124 paired answers: 0.80 vs 0.79, paired CI [-0.06, +0.09]) and it runs harsh
//     (bias -0.47 on the 200 held-out dev answers; -0.40 on the 124 vs -0.03 for the per-point cutoff), so it stays off.
// Unknown system (no country we map, not a Saudi pack school) -> exactly today's behaviour: no conversion and no change to the calls.
//
// Site switch LMS_MISHKAT_SYSTEM_RUBRIC, off by default (off = exactly today's grading: no school lookup, no extra calls, no view).
// It is set only in e2e/docker-compose.yml; it must never be in deploy/lms-test.flags.json until the owner's go (a test checks it).
// The released score is unchanged: the view is the grader's marks restated on the school's rubric, shown to the teacher.
import { saFeatureOn } from '../../saudi/flags';
import type { Mishkat7bCriterion, Mishkat7bRequest, Mishkat7bResult, Mishkat7bScore } from './mishkat7b/client';

export const SYSTEM_RUBRIC_SWITCH = 'LMS_MISHKAT_SYSTEM_RUBRIC';
export const ANSWER_KEY_SWITCH = 'LMS_MISHKAT_SYSTEM_RUBRIC_ANSWER_KEY';

const isTrue = (v: unknown) => String(v ?? '').trim().toLowerCase() === 'true';
/** The main switch: 'true' turns the conversion (and the per-point short-answer calls) on; anything else leaves grading as it is. */
export const systemRubricOn = (env: NodeJS.ProcessEnv = process.env): boolean => isTrue(env[SYSTEM_RUBRIC_SWITCH]);
/** The short-answer sub-switch: the answer-key wording instead of the per-point cutoff. Only with the main switch on. */
export const answerKeyOn = (env: NodeJS.ProcessEnv = process.env): boolean => systemRubricOn(env) && isTrue(env[ANSWER_KEY_SWITCH]);

// ---------------------------------------------------------------- systems ----------------------------------------------------------------
export const SYSTEM_IDS = ['qa_cast', 'eg', 'sa', 'bh', 'ma', 'lb', 'dz'] as const;
export type SystemId = (typeof SYSTEM_IDS)[number];
/** The school's education system from its country (Institution.country, ISO 3166-1 alpha-2). No per-school grading-system setting exists. */
export const SYSTEM_OF_COUNTRY: Readonly<Record<string, SystemId>> = { QA: 'qa_cast', EG: 'eg', SA: 'sa', BH: 'bh', MA: 'ma', LB: 'lb', DZ: 'dz' };

/** The school's system: its country when we map it, else 'sa' for a Saudi pack school (LMS_SA_PACK_SCHOOLS; the pack's country is SA),
 *  else null (unknown: today's behaviour). */
export function systemOfSchool(school: { id?: string | null; country?: string | null } | null | undefined, env: NodeJS.ProcessEnv = process.env): SystemId | null {
  const c = String(school?.country ?? '').trim().toUpperCase();
  if (Object.prototype.hasOwnProperty.call(SYSTEM_OF_COUNTRY, c)) return SYSTEM_OF_COUNTRY[c];
  if (school?.id && saFeatureOn('pack', school.id, env)) return 'sa';
  return null;
}

export const COMMON_CODES = ['content', 'organisation', 'language', 'mechanics'] as const;
export type CommonCode = (typeof COMMON_CODES)[number];
export type CommonLevels = Partial<Record<CommonCode, number>>;

/** One criterion of a system's essay rubric: which common criterion it reads, its weight, and (CAST) its own scale. */
export interface SystemCriterionDef { code: string; from: CommonCode; weight: number; scaleMax?: number }
export interface SystemDef { id: SystemId; essay: SystemCriterionDef[]; weights: 'cast_points' | 'equal' }

const EQUAL4: SystemCriterionDef[] = COMMON_CODES.map((c) => ({ code: c, from: c, weight: 1 }));
// Qatar CAST (Qatar University Testing Center; QAES and LAILA were marked with it): 7 traits, relevance 0-2 and the others 0-5, and the
// holistic score is their plain sum (checked on LAILA: holistic = sum for every essay), so a trait's weight is its points. Fixed mapping
// (rubric-train): organisation <- organization; language <- grammar (QAES "structure"), vocabulary and style; mechanics <- mechanics.
// Development is not used (it overlaps content and organisation), so the CAST total here is out of 2 + 5 + 15 + 5 = 27, not 32.
// Content is r3's own task trait in the 2-point task place; it is shown as "task completion", never as a CAST relevance score.
// Each 0-2 level of a 0-5 CAST trait is shown with its CAST band, the plan's merge of level pairs: 0 -> 0-1, 1 -> 2-3, 2 -> 4-5.
const CAST: SystemCriterionDef[] = [
  { code: 'cast_task', from: 'content', weight: 2 }, // no CAST band: it is r3's task trait, not a CAST relevance score
  { code: 'cast_organization', from: 'organisation', weight: 5, scaleMax: 5 },
  { code: 'cast_language', from: 'language', weight: 15, scaleMax: 5 },
  { code: 'cast_mechanics', from: 'mechanics', weight: 5, scaleMax: 5 },
];
// Egypt, Saudi Arabia, Bahrain, Morocco, Lebanon, Algeria: the research found that their essay rubrics measure these same four things
// (owner, 15 Dec 2026), but no official criteria text or weights were reachable for any of them (REPORT_S1: Saudi and Egyptian
// composition rubrics not found). So they get the 4 common criteria with EQUAL weights, and the teacher's view says so. When an official
// rubric is on file, its weights replace these (one table, here).
export const SYSTEMS: Readonly<Record<SystemId, SystemDef>> = {
  qa_cast: { id: 'qa_cast', essay: CAST, weights: 'cast_points' },
  eg: { id: 'eg', essay: EQUAL4, weights: 'equal' },
  sa: { id: 'sa', essay: EQUAL4, weights: 'equal' },
  bh: { id: 'bh', essay: EQUAL4, weights: 'equal' },
  ma: { id: 'ma', essay: EQUAL4, weights: 'equal' },
  lb: { id: 'lb', essay: EQUAL4, weights: 'equal' },
  dz: { id: 'dz', essay: EQUAL4, weights: 'equal' },
};

// ------------------------------------------------------------- the mappings --------------------------------------------------------------
const rhu = (v: number) => Math.floor(v + 0.5);
export const R3_TRAITS = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics'] as const;

/** r3's five traits (each 0-2) -> the 4 common criteria. Null when the rubric is not r3's essay rubric (task, organisation and at least
 *  one of grammar / vocabulary on a 0-2 scale are needed). Mechanics is optional (absent for spoken answers). */
export function traitsToCommon(levels: Record<string, { points: number; max: number } | undefined>): CommonLevels | null {
  const lv = (id: string): number | undefined => {
    const c = levels[id];
    if (!c || c.max !== 2 || !Number.isFinite(c.points)) return undefined;
    return Math.min(2, Math.max(0, Math.round(c.points)));
  };
  const task = lv('task_completion'), org = lv('organisation'), gram = lv('grammar_accuracy'), voc = lv('vocabulary_range'), mec = lv('mechanics');
  if (task === undefined || org === undefined || (gram === undefined && voc === undefined)) return null;
  const lang = gram !== undefined && voc !== undefined ? rhu((gram + voc) / 2) : (gram ?? voc)!;
  return { content: task, organisation: org, language: lang, ...(mec !== undefined ? { mechanics: mec } : {}) };
}

/** An answer-key mark out of 5 -> content (0-2), the fixed edges of the 4-criteria plan: <= 1.5 -> 0, <= 3.5 -> 1, else 2. */
export const markToContent = (mark: number): number => (mark <= 1.5 ? 0 : mark <= 3.5 ? 1 : 2);

/** A CAST 0-5 trait's band for a common level (the plan's merge 0-1 / 2-3 / 4-5); a 0-2 trait is its own level. */
export const castBand = (level: number, scaleMax: number): [number, number] => (scaleMax === 5 ? [2 * level, 2 * level + 1] : [level, level]);

export interface SystemRubricView {
  system: SystemId;
  kind: 'essay' | 'short_answer';
  /** Short answers: how the mark out of 5 was made ('points': share of the answer key's points credited; 'answer_key': the S6s call). */
  method?: 'points' | 'answer_key';
  common: CommonLevels;
  criteria: { code: string; level: number; max: number; weight: number; band?: [number, number]; scaleMax?: number }[];
  /** The weighted total on the system's rubric, 0-100. */
  percent: number;
  mark?: number;
  markMax?: number;
}

/** The 4 common levels -> the system's essay view (pure). */
export function essayView(system: SystemId, common: CommonLevels): SystemRubricView {
  const defs = SYSTEMS[system].essay.filter((d) => common[d.from] !== undefined);
  const criteria = defs.map((d) => ({ code: d.code, level: common[d.from]!, max: 2, weight: d.weight, ...(d.scaleMax ? { scaleMax: d.scaleMax, band: castBand(common[d.from]!, d.scaleMax) } : {}) }));
  const w = criteria.reduce((n, c) => n + c.weight, 0);
  const percent = w ? Math.round((100 * criteria.reduce((n, c) => n + c.weight * (c.level / 2), 0)) / w) : 0;
  return { system, kind: 'essay', common, criteria, percent };
}

/** A short answer's mark out of 5 -> the system's view (every system marks short answers against the answer key). */
export function shortAnswerView(system: SystemId, mark: number, method: 'points' | 'answer_key'): SystemRubricView {
  const m = Math.min(5, Math.max(0, mark));
  const content = markToContent(m);
  return { system, kind: 'short_answer', method, common: { content }, criteria: [{ code: 'answer_key', level: content, max: 2, weight: 1 }], percent: Math.round(20 * m), mark: Math.round(m * 100) / 100, markMax: 5 };
}

const isPoint = (id: string) => /^point_\d+$/.test(id);

/** The view for one graded answer, from its final criteria; null when the item has no conversion (unknown system is handled by the
 *  caller: it never asks). Essays: r3's trait rubric only. Short answers: an answer key (point_ criteria) only; the answer-key call's
 *  mark when it was made and read, else the share of points credited. */
export function systemViewFor(system: SystemId, item: { type: string }, criteria: { code: string; points: number; max: number }[], answerKeyMark?: number | null): SystemRubricView | null {
  if (!criteria.length) return null;
  if (item.type === 'essay') {
    const common = traitsToCommon(Object.fromEntries(criteria.map((c) => [c.code, { points: c.points, max: c.max }])));
    return common ? essayView(system, common) : null;
  }
  if (item.type === 'short_answer') {
    if (typeof answerKeyMark === 'number' && Number.isFinite(answerKeyMark)) return shortAnswerView(system, answerKeyMark, 'answer_key');
    const pts = criteria.filter((c) => isPoint(c.code) && c.max >= 1);
    if (!pts.length) return null;
    const present = pts.reduce((n, c) => n + Math.min(1, c.points / c.max), 0);
    return shortAnswerView(system, (5 * present) / pts.length, 'points');
  }
  return null;
}

// ---------------------------------------------------- short answers: the Mishkat calls ---------------------------------------------------
/** The per-point cutoff (REPORT5, "r3 as today"): a point counts when P(point present) >= 0.52. */
export const POINT_CUTOFF = 0.52;
// Wording v3 (backend/src/scripts/mishkatEvalProb.ts on claude/lms-mishkat-sa-train): the point stated plainly with two clear levels, and
// the point alone as the model answer. Tested in Arabic only, so only Arabic items get these calls.
export const V3_LEVELS = ['الإجابة لا تذكر هذه النقطة ولا معناها', 'الإجابة تذكر هذه النقطة أو معناها، ولو بكلمات أخرى أو باختصار'] as const;
// The answer-key wording S6s (scripts/mishkat-rubric/rc_common.py on claude/lms-mishkat-rubric-cond), verbatim.
export const KEY6 = [
  'لا يذكر أي عنصر صحيح من الإجابة النموذجية، أو الإجابة خاطئة أو خارج السؤال',
  'يذكر فكرة واحدة قريبة من الإجابة النموذجية فقط، ناقصة أو غير دقيقة',
  'يذكر أقل من نصف عناصر الإجابة النموذجية بشكل صحيح',
  'يذكر نحو نصف عناصر الإجابة النموذجية بشكل صحيح',
  'يذكر معظم عناصر الإجابة النموذجية بشكل صحيح مع نقص بسيط',
  'يذكر كل عناصر الإجابة النموذجية بشكل صحيح ولو بأسلوبه الخاص',
] as const;
export const KEY_SYS = 'التصحيح وفق نموذج الإجابة الرسمي: الدرجة من 5 بحسب عدد عناصر الإجابة النموذجية التي ذكرها الطالب بشكل صحيح، وتُقبل الإجابة إذا عبّر الطالب عن المعنى بأسلوبه.';

export type ShortAnswerPlan = { mode: 'points' | 'answer_key'; points: { id: string; text: string }[] };

/** Which short-answer calls to make for an item, or null for today's single call: an Arabic short answer with an answer key (point_
 *  criteria in the request's rubric). */
export function shortAnswerPlan(item: { type: string; language?: string; points?: string[] }, rubric: Mishkat7bCriterion[], answerKey: boolean): ShortAnswerPlan | null {
  if (item.type !== 'short_answer' || !/^ar(-|$)/i.test(String(item.language ?? '').trim())) return null;
  const points = rubric.filter((c) => isPoint(c.id)).map((c) => {
    const k = Number(c.id.slice('point_'.length)) - 1;
    return { id: c.id, text: (item.points?.[k] ?? c.title ?? '').trim() };
  }).filter((p) => p.text);
  return points.length ? { mode: answerKey ? 'answer_key' : 'points', points } : null;
}

/** One point's request in wording v3 (criterion id point_1, as tested). */
export function pointRequest(base: Mishkat7bRequest, pointText: string): Mishkat7bRequest {
  return { ...base, model_answer: pointText, rubric: [{ id: 'point_1', title: `النقطة: ${pointText}`, levels: V3_LEVELS.map((descriptor, points) => ({ points, descriptor })) }] };
}

/** The answer-key request (S6s): the system line before the question, one criterion "mark out of 5" with the six descriptors. */
export function answerKeyRequest(base: Mishkat7bRequest, modelAnswer: string): Mishkat7bRequest {
  return { ...base, question: `${KEY_SYS}\n\n${base.question}`, model_answer: modelAnswer, rubric: [{ id: 'mark', title: 'الدرجة من 5', levels: KEY6.map((descriptor, points) => ({ points, descriptor })) }] };
}

/** One point's verdict from its call: P(1) = confidence at level 1, else 1 - confidence (the service renormalises the chosen digit over
 *  the criterion's levels); present when P(1) >= 0.52. Confidence reported = max(P1, 1 - P1), so the merge's low-confidence fallback
 *  (below 0.5) never overrides the cutoff. Null when the call gave nothing readable. */
export function pointVerdict(r: Mishkat7bResult, id: string): Mishkat7bScore | null {
  if (r.status !== 'ok') return null;
  const c = r.criteria.find((x) => x.id === 'point_1');
  if (!c || c.level === null || (c.level !== 0 && c.level !== 1)) return null;
  const p1 = c.level === 1 ? c.confidence : 1 - c.confidence;
  const level = p1 >= POINT_CUTOFF ? 1 : 0;
  return { id, level, confidence: Math.max(p1, 1 - p1), reason: level === c.level && c.reason ? c.reason : V3_LEVELS[level] };
}

/** The answer-key call's mark (0-5), or null when it gave nothing readable. */
export function answerKeyMark(r: Mishkat7bResult): number | null {
  if (r.status !== 'ok') return null;
  const c = r.criteria.find((x) => x.id === 'mark');
  return c && typeof c.level === 'number' && c.level >= 0 && c.level <= 5 ? c.level : null;
}

/** Today's single call with the point criteria replaced by the per-point verdicts (each kept from the single call when its own call
 *  failed). The single call unavailable but some point calls read: those points alone. Nothing read: the single call's result. */
export function combinePointCalls(single: Mishkat7bResult, plan: ShortAnswerPlan, calls: Mishkat7bResult[]): Mishkat7bResult {
  const verdicts = new Map<string, Mishkat7bScore>();
  plan.points.forEach((p, i) => { const v = calls[i] ? pointVerdict(calls[i], p.id) : null; if (v) verdicts.set(p.id, v); });
  if (!verdicts.size) return single;
  if (single.status === 'ok') return { ...single, criteria: single.criteria.map((c) => verdicts.get(c.id) ?? c).concat([...verdicts.values()].filter((v) => !single.criteria.some((c) => c.id === v.id))) };
  const first = calls.find((c): c is Extract<Mishkat7bResult, { status: 'ok' }> => c.status === 'ok')!;
  return { status: 'ok', version: first.version, criteria: [...verdicts.values()] };
}
