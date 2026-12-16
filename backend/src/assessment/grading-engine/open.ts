// Assessment engine: grading one open answer (docs/tutor/ASSESSMENT_ENGINE_PLAN.md §3). Two independent runs (consistency, as the
// existing grader); the first valid run is the proposal. The answer is FLAGGED for the teacher's queue (the learner sees "under review"
// until the teacher has looked and the result is released) when:
//   - the model is unavailable or a run failed or was invalid (no score is invented: points 0, a person scores it);
//   - confidence < 0.7 (the lower of the two runs);
//   - the two runs differ by more than 1 point on any criterion;
//   - the answer may contain instructions to the grader.
// The "within 1 point of the pass mark" flag needs the whole attempt and is applied by the caller (attemptBoundaryFlag).
// Rules-first (switch rulesFirst, off by default; docs/tutor/RULES_FIRST_GRADING_PLAN.md §2): code rules run first. When they decide
// every criterion (a blank answer, the wrong script, the question copied) the grade is code's alone: no model call, confidence 1,
// grader 'code'. Otherwise the model scores only what code left open; code scores stand, and confidence and flags are the model's share.
// Mishkat split (switch mishkatSplit, off by default, named only; docs/tutor/MISHKAT_SPLIT_PLAN.md): for a written language answer,
// Mishkat (a trained scorer on its own service) is called in parallel with the two v3b runs and its allowed criteria replace v3b's
// (mishkat/merge.ts). Off, or Mishkat unavailable: exactly today's grade.
// School system rubric (switch LMS_MISHKAT_SYSTEM_RUBRIC, off by default; systemRubric.ts): the caller passes the school's system only
// when the switch is on and the system is known. Then an Arabic short answer with an answer key is asked about point by point (cutoff
// 0.52; or, with LMS_MISHKAT_SYSTEM_RUBRIC_ANSWER_KEY, once more with the answer-key wording), and the grade carries `systemRubric`: the
// final marks restated on the school's rubric. No system: exactly today's grade.
import { gradeOpenRun, type CriterionScore, type OpenItem, type RunResult, type RunOptions } from './graders/domains';
import { runRules, type RulesResult } from './rules';
import { engineV2 } from '../../services/engineV2';
import { logger } from '../../utils/logging';
import { scoreWithMishkat, type MishkatResult } from './mishkat/client';
import { mishkatTarget } from './mishkat/manifest';
import { mergeMishkat } from './mishkat/merge';
import { gradeWithMishkat7b, type Mishkat7bResult } from './mishkat7b/client';
import { engineId7b, mergeMishkat7b, mishkat7bTarget, rubricForMishkat7b } from './mishkat7b/merge';
import { answerKeyMark, answerKeyOn, answerKeyRequest, combinePointCalls, pointRequest, shortAnswerPlan, systemViewFor, type SystemId, type SystemRubricView } from './systemRubric';

export const CONFIDENCE_FLAG = 0.7;
export const FLAG_REASONS = ['model_unavailable', 'model_error', 'low_confidence', 'runs_disagree', 'integrity', 'near_pass_mark', 'graders_disagree'] as const;
export type FlagReason = (typeof FLAG_REASONS)[number];

export interface OpenGrade {
  points: number;
  maxPoints: number;
  criterionScores: CriterionScore[];
  // modelPoints: v3b's own score on a criterion Mishkat scored (the teacher's "v3b's view"; never shown to the learner).
  criteria: { code: string; points: number; max: number; reasonCode: string; scoredBy?: 'code' | 'model' | 'mishkat'; rule?: string; reason?: string; modelPoints?: number }[];
  // Mishkat split diagnostics (teacher/ops only): what the scorer did for this answer and how long its call took (ms), whether or not
  // it changed the grade. Absent when Mishkat was not asked.
  mishkat?: { status: 'used' | 'unchanged' | 'unavailable' | 'not_eligible'; reason?: string; ms?: number; version?: string };
  // The final marks restated on the school's education-system rubric (switch LMS_MISHKAT_SYSTEM_RUBRIC; systemRubric.ts). Teacher view.
  systemRubric?: SystemRubricView;
  // The engine id when a trained scorer graded at least one criterion: `<scorer version>+v3b` (mishkatSplit) or
  // `mishkat@<round>` (mishkat7b; naming.ts); absent otherwise.
  engine?: string;
  errorCodes: string[];
  confidence: number;
  flagged: boolean;
  flagReasons: FlagReason[];
  feedback: string;
  scoreExplanation: string;
  strengths: string[];
  improvements: string[];
  proposalId?: string;
  grader: string;
  runs: RunResult[];
}

const reasonFor = (points: number, max: number) => (points >= max ? 'met' : points > 0 ? 'partly_met' : 'not_met');

const criterionOf = (maxByCriterion: Record<string, number>) => (s: CriterionScore): OpenGrade['criteria'][number] => ({
  code: s.criterionId, points: s.points, max: maxByCriterion[s.criterionId] ?? s.points, reasonCode: reasonFor(s.points, maxByCriterion[s.criterionId] ?? s.points),
  ...(s.scoredBy ? { scoredBy: s.scoredBy, ...(s.rule ? { rule: s.rule } : {}), ...(s.reason ? { reason: s.reason } : {}) } : {}),
});

const CODE_FEEDBACK: Record<string, { en: string; ar: string }> = {
  blank: { en: 'No answer was written.', ar: 'لم تُكتب إجابة.' },
  wrong_script: { en: 'The answer is not written in the language of the question.', ar: 'الإجابة ليست مكتوبة بلغة السؤال.' },
  copied_stem: { en: 'The answer repeats the question instead of answering it.', ar: 'الإجابة تكرر نص السؤال ولا تجيب عنه.' },
};
/** A grade decided entirely by code rules (no model call). Exported for tests. */
export function codeGrade(rules: RulesResult, maxByCriterion: Record<string, number>, ui: 'ar' | 'en'): OpenGrade {
  const scores: CriterionScore[] = Object.keys(maxByCriterion).map((id) => {
    const d = rules.decided[id];
    return { criterionId: id, levelId: `p${d.points}`, points: d.points, scoredBy: 'code', rule: d.ruleId, reason: d.reason };
  });
  const first = rules.decided[Object.keys(maxByCriterion)[0]];
  const fb = CODE_FEEDBACK[first?.ruleId] ?? { en: 'Scored by the answer checks.', ar: 'صُحّحت بالفحص الآلي.' };
  const points = scores.reduce((n, c) => n + c.points, 0);
  return {
    points, maxPoints: Object.values(maxByCriterion).reduce((n, m) => n + m, 0), criterionScores: scores, criteria: scores.map(criterionOf(maxByCriterion)),
    errorCodes: rules.errorCodes ?? [], confidence: 1, flagged: false, flagReasons: [], feedback: fb[ui], scoreExplanation: fb[ui], strengths: [], improvements: [], grader: 'code', runs: [],
  };
}

/** Combines two runs into one grade and its flags (pure; exported for tests). */
export function combineRuns(runs: RunResult[], maxByCriterion: Record<string, number>): OpenGrade {
  const maxPoints = Object.values(maxByCriterion).reduce((n, m) => n + m, 0);
  const ok = runs.filter((r) => r.status === 'proposed');
  const blank = (reason: FlagReason): OpenGrade => ({ points: 0, maxPoints, criterionScores: [], criteria: [], errorCodes: [], confidence: 0, flagged: true, flagReasons: [reason], feedback: '', scoreExplanation: '', strengths: [], improvements: [], grader: 'none', runs });
  if (!ok.length) return blank(runs.some((r) => r.error === 'AI_UNAVAILABLE' || r.error === 'AI_PAUSED' || r.error === 'AI_BUDGET_UNAVAILABLE') ? 'model_unavailable' : 'model_error');
  const chosen = ok[0];
  const reasons = new Set<FlagReason>();
  if (ok.length < runs.length) reasons.add('model_error');
  const confidence = Math.min(...ok.map((r) => r.confidence));
  if (confidence < CONFIDENCE_FLAG) reasons.add('low_confidence');
  if (ok.length >= 2) {
    const [a, b] = ok;
    for (const c of Object.keys(maxByCriterion)) {
      const pa = a.criterionScores.find((x) => x.criterionId === c)?.points ?? 0;
      const pb = b.criterionScores.find((x) => x.criterionId === c)?.points ?? 0;
      if (Math.abs(pa - pb) > 1) reasons.add('runs_disagree');
    }
  }
  if (ok.some((r) => r.flags.includes('possible_integrity_issue'))) reasons.add('integrity');
  return {
    points: chosen.points, maxPoints, criterionScores: chosen.criterionScores,
    criteria: chosen.criterionScores.map(criterionOf(maxByCriterion)),
    errorCodes: chosen.errorCodes, confidence, flagged: reasons.size > 0, flagReasons: [...reasons],
    feedback: chosen.feedback, scoreExplanation: chosen.scoreExplanation, strengths: chosen.strengths, improvements: chosen.improvements,
    proposalId: chosen.proposalId, grader: `model:${chosen.modelName ?? 'unknown'}`, runs,
  };
}

/** The question's rubric as Mishkat7B needs it (criterion id, title, levels with points and descriptor). */
export type RubricCriteria = { id: string; title?: string; levels?: { id?: string; points: number; description?: string }[] }[];

/** Grades one open answer: two runs, combined, flagged when needed. A model that is not available gives a flagged blank grade.
 *  With mishkat7b on (and the question's rubric given), Mishkat7B grades in parallel and its levels are final (mishkat7b/merge.ts). */
export async function gradeOpenAnswer(p: { attempt: { id: string; institutionId?: string; assignmentId?: string }; item: OpenItem; answer: unknown; uiLanguage: 'ar' | 'en'; maxByCriterion: Record<string, number>; modelReady: boolean; options?: RunOptions; rubric?: RubricCriteria; context?: { subject?: string; gradeLevel?: string }; system?: SystemId | null }): Promise<OpenGrade> {
  if (!p.system) return gradeOpen(p);
  // School system rubric (switch LMS_MISHKAT_SYSTEM_RUBRIC; the caller passes a known system only when it is on).
  const sys: SystemCtx = { answerKeyMark: null };
  const g = await gradeOpen(p, sys);
  const view = systemViewFor(p.system, p.item, g.criteria, sys.answerKeyMark);
  return view ? { ...g, systemRubric: view } : g;
}

/** What the system-rubric path learns while grading: the answer-key call's mark (sub-switch LMS_MISHKAT_SYSTEM_RUBRIC_ANSWER_KEY). */
interface SystemCtx { answerKeyMark: number | null }

async function gradeOpen(p: Parameters<typeof gradeOpenAnswer>[0], sys?: SystemCtx): Promise<OpenGrade> {
  const rules = engineV2('rulesFirst') ? rulesFor(p.item, p.answer, p.maxByCriterion) : undefined;
  if (rules?.allDecided) return codeGrade(rules, p.maxByCriterion, p.uiLanguage);
  // Mishkat7B (switch mishkat7b) starts first so it runs in parallel with v3b, and also when v3b is not available.
  const m7 = engineV2('mishkat7b') && p.rubric?.length ? startMishkat7b(p, sys) : null;
  const blank = () => combineRuns([{ proposalId: '', status: 'failed', criterionScores: [], points: 0, confidence: 0, errorCodes: [], feedback: '', scoreExplanation: '', strengths: [], improvements: [], flags: [], error: 'AI_UNAVAILABLE' }], p.maxByCriterion);
  if (!p.modelReady) return m7 ? m7(blank()) : blank();
  if (m7) {
    const runs = await Promise.all([1, 2].map((run) => gradeOpenRun({ attempt: p.attempt, item: p.item, answer: p.answer, uiLanguage: p.uiLanguage, run, options: p.options, ...(rules ? { rules } : {}) })));
    return m7(combineRuns(runs, p.maxByCriterion));
  }
  // The old Mishkat split (CAMeLBERT) never runs while mishkat7b is on. It starts before the v3b runs so the two run in parallel;
  // never with the switch off, never for spoken or non-language items.
  const target = !engineV2('mishkat7b') && engineV2('mishkatSplit') ? mishkatTarget(p.item) : null;
  const started = Date.now();
  let mishkatMs: number | undefined;
  const mishkat: Promise<MishkatResult> | undefined = target
    ? scoreWithMishkat({ ...target, text: String(p.answer ?? '') }).catch(() => ({ status: 'unavailable' as const, reason: 'network_error' as const }))
      .then((r) => { mishkatMs = Date.now() - started; return r; })
    : undefined;
  const runs = await Promise.all([1, 2].map((run) => gradeOpenRun({ attempt: p.attempt, item: p.item, answer: p.answer, uiLanguage: p.uiLanguage, run, options: p.options, ...(rules ? { rules } : {}) })));
  const combined = combineRuns(runs, p.maxByCriterion);
  if (!mishkat) return combined;
  const m = await mishkat;
  const { grade, log } = mergeMishkat(combined, m, { item: p.item, maxByCriterion: p.maxByCriterion });
  // Counts and criterion ids only: never the answer text or the token.
  logger.info('mishkat_split', { attemptId: p.attempt.id, questionId: p.item.questionId, ...log, ms: mishkatMs });
  // The grade is exactly today's v3b grade when Mishkat is down or not configured; the diagnostics (status, reason, time) travel with it.
  return { ...grade, mishkat: { status: log.status, ...(log.reason ? { reason: log.reason } : {}), ...(mishkatMs !== undefined ? { ms: mishkatMs } : {}), ...(log.version ? { version: log.version } : {}) } };
}

/** The learner's grade as the contract shows it: a number when it is one ("6" -> 6), else the text as given. */
const gradeLevelOf = (g: string | undefined): string | number => { const s = (g ?? '').trim().slice(0, 40); return /^\d{1,2}$/.test(s) ? Number(s) : s; };

/** Starts the Mishkat7B call for an eligible item and returns the step that merges its reply into v3b's grade; null when not eligible. */
function startMishkat7b(p: Parameters<typeof gradeOpenAnswer>[0], sys?: SystemCtx): ((v3b: OpenGrade) => Promise<OpenGrade>) | null {
  const target = mishkat7bTarget(p.item, { sources: engineV2('mishkat7bSource') });
  if (!target) return null;
  const rubric = rubricForMishkat7b(p.rubric ?? []);
  if (!rubric.length) return null;
  // Each criterion's level id by points, from the question's own rubric (the attempt's check requires those ids).
  const levelsByCriterion = Object.fromEntries((p.rubric ?? []).filter((c) => rubric.some((r) => r.id === c.id)).map((c) => [c.id, Object.fromEntries((c.levels ?? []).map((l) => [l.points, l.id ?? `p${l.points}`]))]));
  const lang = String(p.item.language ?? '').toLowerCase().slice(0, 2) || 'ar';
  const started = Date.now();
  let ms: number | undefined;
  const request = {
    lang, type: target.type, subject: (p.context?.subject ?? '').slice(0, 100), grade_level: gradeLevelOf(p.context?.gradeLevel),
    question: p.item.stem ?? '', ...(p.item.solution ? { model_answer: p.item.solution } : {}), ...(target.source ? { source: target.source } : {}), rubric, answer: String(p.answer ?? ''),
  };
  const ask = (req: typeof request): Promise<Mishkat7bResult> => gradeWithMishkat7b(req).catch(() => ({ status: 'unavailable' as const, reason: 'network_error' as const }));
  // School system rubric only (sys given): an Arabic short answer with an answer key gets its extra calls, in parallel with today's one.
  const plan = sys ? shortAnswerPlan(p.item, rubric, answerKeyOn()) : null;
  const call: Promise<Mishkat7bResult> = (!plan
    ? ask(request)
    : plan.mode === 'points'
      ? Promise.all([ask(request), ...plan.points.map((pt) => ask(pointRequest(request, pt.text)))]).then(([single, ...pts]) => combinePointCalls(single, plan, pts))
      : Promise.all([ask(request), ask(answerKeyRequest(request, p.item.solution?.trim() || plan.points.map((pt) => pt.text).join('، ')))]).then(([single, key]) => { sys!.answerKeyMark = answerKeyMark(key); return single; })
  ).then((r) => { ms = Date.now() - started; return r; });
  return async (v3b) => {
    const m = await call;
    const { grade, log } = mergeMishkat7b(v3b, m, { maxByCriterion: p.maxByCriterion, levelsByCriterion });
    // Counts and criterion ids only: never the answer, the question or the token.
    logger.info('mishkat7b', { attemptId: p.attempt.id, questionId: p.item.questionId, ...log, ms, ...(m.status === 'ok' && m.serverMs !== undefined ? { serverMs: m.serverMs } : {}), ...(plan ? { systemPlan: plan.mode, points: plan.points.length } : {}) });
    return { ...grade, mishkat: { status: log.status, ...(log.reason ? { reason: log.reason } : {}), ...(ms !== undefined ? { ms } : {}), ...(log.version ? { version: engineId7b(log.version) } : {}) } };
  };
}

/** The rules on one answer against the item's rubric (criterion → max points). */
export const rulesFor = (item: OpenItem, answer: unknown, maxByCriterion: Record<string, number>): RulesResult =>
  runRules(item, answer, Object.entries(maxByCriterion).map(([id, maxPoints]) => ({ id, maxPoints })), item.language);

/** The pass-mark flag: a model-graded attempt whose total is within 1 point of the pass mark goes to the teacher. */
export function nearPassMark(total: number, max: number, passPercent: number | undefined): boolean {
  if (passPercent === undefined || passPercent === null || !(max > 0)) return false;
  return Math.abs(total - (max * passPercent) / 100) <= 1;
}
