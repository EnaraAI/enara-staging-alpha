// Self-evolving loop 4, step 2 (switch mistakePatterns; docs/tutor/SELF_EVOLVING_PLAN.md §4): the repeated mistakes, put to work.
//   - Teachers: an assessment's results show each question's most chosen wrong option (this school's answers).
//   - Remedial and reinforcement plans (Saudi pack): the draft names the common mistakes of each missed objective, and says when the
//     same mistake is common in other schools too (pooled row: 3+ schools, 30+ learners). The template draft adds an activity for it.
//   - Practice sets: for the top patterns, new practice items aimed at the mistake through the existing generator, judge and teacher
//     review (BankItem, error_codes = the mistake). This calls a model, so it runs only from the maintenance route, as a dry run
//     unless a cost cap is given (owner's yes with the amount first).
import { ErrorToWorkOn } from '../../models/ErrorToWorkOn';
import { LearningObjective } from '../../models/LearningObjective';
import { MistakePattern } from '../../models/SelfEvolve';
import { mistakePatternsOn, objectiveKeyOf, schoolItemKey } from './keys';

/** Plain words for the shared mistake categories; any other code keeps the school's own label, else its words. */
export const CATEGORY_TEXT: Record<string, { ar: string; en: string }> = {
  conceptual_misunderstanding: { ar: 'فهم خاطئ للمفهوم', en: 'misunderstands the idea' },
  procedural_error: { ar: 'خطأ في خطوات الحل', en: 'gets the steps wrong' },
  calculation_error: { ar: 'خطأ في الحساب', en: 'calculation slips' },
  prerequisite_gap: { ar: 'ضعف في مهارة سابقة', en: 'a gap in an earlier skill' },
  misinterpretation: { ar: 'سوء فهم المطلوب في السؤال', en: 'misreads what the question asks' },
  incomplete_reasoning: { ar: 'تفسير أو تبرير ناقص', en: 'incomplete reasoning' },
  l1_transfer: { ar: 'نقل من العربية إلى الإنجليزية', en: 'carries Arabic patterns into English' },
};
export const mistakeText = (code: string, lang: 'ar' | 'en', label?: string): string => CATEGORY_TEXT[code]?.[lang] ?? label ?? code.replace(/_/g, ' ');

export interface ObjectiveMistake { code: string; text: string; learners: number; open: number; alsoOtherSchools: boolean; schools?: number }

/** The top repeated mistakes for each objective in one school (at most `top` each). Empty when the switch is off. */
export async function mistakesFor(institutionId: string, objectiveIds: string[], lang: 'ar' | 'en', top = 2): Promise<Map<string, ObjectiveMistake[]>> {
  const out = new Map<string, ObjectiveMistake[]>();
  if (!mistakePatternsOn() || !objectiveIds.length) return out;
  const rows = await MistakePattern.find({ scope: 'school', institutionId, kind: 'error_code', target: { $in: objectiveIds }, code: { $ne: 'unknown' } }).sort({ learners: -1 }).lean();
  if (!rows.length) return out;
  const objs = await LearningObjective.find({ id: { $in: [...new Set(rows.map((r) => r.target))] } }).select('id curriculumKey level subjectKey code title description language').lean();
  const keyOf = new Map(objs.map((o) => [o.id, objectiveKeyOf(o as never)]));
  const pooled = await MistakePattern.find({ scope: 'pooled', kind: 'error_code', target: { $in: [...new Set(keyOf.values())] } }).select('target code schools').lean();
  const pooledOf = new Map(pooled.map((p) => [`${p.target}|${p.code}`, p.schools]));
  const labels = await ErrorToWorkOn.find({ institutionId, objectiveId: { $in: objectiveIds }, errorLabel: { $exists: true } }).select('objectiveId errorCode errorLabel').limit(2000).lean();
  const labelOf = new Map(labels.map((l) => [`${l.objectiveId}|${l.errorCode}`, l.errorLabel]));
  for (const r of rows) {
    const list = out.get(r.target) ?? [];
    if (list.length >= top) continue;
    const schools = pooledOf.get(`${keyOf.get(r.target)}|${r.code}`);
    list.push({ code: r.code, text: mistakeText(r.code, lang, labelOf.get(`${r.target}|${r.code}`)), learners: r.learners, open: r.open ?? 0, alsoOtherSchools: !!schools, ...(schools ? { schools } : {}) });
    out.set(r.target, list);
  }
  return out;
}

/** The plan prompt's lines for the common mistakes (data, Arabic). Pure. */
export function mistakeLines(missed: { objectiveId: string; title: string }[], m: Map<string, ObjectiveMistake[]>): string[] {
  const lines: string[] = [];
  for (const o of missed) {
    for (const x of m.get(o.objectiveId) ?? []) lines.push(`- ${o.title}: ${x.text} (${x.learners} طالبًا${x.alsoOtherSchools ? '، وهو خطأ شائع في مدارس أخرى أيضًا' : ''})`);
  }
  return lines.length ? ['الأخطاء الشائعة في هذه المهارات (من إجابات الطلاب):', ...lines.slice(0, 8), 'خصّص نشاطًا واحدًا على الأقل لمعالجة أكثر هذه الأخطاء شيوعًا.'] : [];
}

export interface WrongOption { questionId: string; option: number; learners: number; share: number | null }

/** The most chosen wrong option of each question of an assessment, in one school (by place). Empty when the switch is off. */
export async function topWrongOptions(institutionId: string | null, assessmentId: string, questionIds: string[]): Promise<Map<string, WrongOption>> {
  const out = new Map<string, WrongOption>();
  if (!mistakePatternsOn() || !questionIds.length) return out;
  const keys = questionIds.map((q) => schoolItemKey(assessmentId, q));
  const rows = await MistakePattern.find({ scope: 'school', institutionId, kind: 'wrong_option', target: { $in: keys } }).sort({ learners: -1 }).lean();
  for (const r of rows) {
    const q = r.target.slice(`aq:${assessmentId}:`.length);
    if (out.has(q)) continue;
    const opt = Number(r.code.replace(/^opt:/, ''));
    if (Number.isInteger(opt)) out.set(q, { questionId: q, option: opt, learners: r.learners, share: typeof r.share === 'number' ? r.share : null });
  }
  return out;
}
