// Self-evolving loop 4, step 3 (switch mistakePatterns; docs/tutor/SELF_EVOLVING_PLAN.md §4): ready practice aimed at a repeated
// mistake. For the top patterns (pooled ones first, then each school's own), the existing generator writes new items aimed at that
// mistake, the judge checks them, and they wait in the Question bank for a teacher (review_status 'judged'), tagged with the mistake
// (error_codes). This CALLS A MODEL: it runs only from the maintenance route, as a dry run (the list and an estimate) unless a cost
// cap is given, and stops before the estimate passes the cap. Never from the nightly job.
import { BankItem } from '../../models/BankItem';
import { LearningObjective } from '../../models/LearningObjective';
import { MistakePattern } from '../../models/SelfEvolve';
import { mistakeText } from './mistakeView';
import { MIN_SCHOOL_LEARNERS } from './mistakePatterns';

/** Estimate per generated item (generation + judge, with the one regeneration some need), USD. An estimate, not a price. */
export const EST_USD_PER_ITEM = 0.1;
export const ITEMS_PER_SET = 5;

type Domain = 'language' | 'math' | 'science' | 'humanities';
/** The generator's domain from the objective's subject; null when it can't be told (that pattern is skipped). Pure. */
export function domainOf(subjectKey?: string, curriculumKey?: string): Domain | null {
  const s = `${subjectKey ?? ''} ${curriculumKey ?? ''}`.toLowerCase();
  if (/math|رياض/.test(s)) return 'math';
  if (/scien|phys|chem|bio|علوم/.test(s)) return 'science';
  if (/hist|geo|social|civic|اجتماع|تاريخ|جغراف/.test(s)) return 'humanities';
  if (/english|esl|cefr|arabic|lang|read|writ|لغة|عرب|انجل/.test(s)) return 'language';
  return null;
}

export interface SetPlan { scope: 'pooled' | 'school'; institutionId: string | null; objectiveCode: string; objectiveTitle: string; language: 'ar' | 'en'; domain: Domain; level: string; code: string; mistake: string; learners: number; schools: number; estUsd: number }
export interface PracticeResult { dryRun: boolean; planned: SetPlan[]; estUsd: number; made: { objectiveCode: string; code: string; created: number; refused: number }[]; stoppedAtCap: boolean }

/** Plans (and, with a cap, makes) practice sets for the top repeated mistakes that have none yet. */
export async function runPracticeSets(opts: { capUsd?: number; limit?: number; teacherId?: string } = {}): Promise<PracticeResult> {
  const limit = Math.max(1, Math.min(20, opts.limit ?? 5));
  const rows = await MistakePattern.find({ kind: 'error_code', actionable: true, code: { $ne: 'unknown' } }).sort({ scope: 1, schools: -1, learners: -1 }).limit(200).lean();
  const planned: SetPlan[] = [];
  for (const r of rows) {
    if (planned.length >= limit) break;
    if (r.scope === 'school' && r.learners < MIN_SCHOOL_LEARNERS) continue;
    // The objective: the school's own (school rows), or one school's copy of the shared objective (pooled rows, curriculum key only).
    const o = r.scope === 'school'
      ? await LearningObjective.findOne({ id: r.objectiveId ?? r.target }).select('code title language level subjectKey curriculumKey').lean()
      : r.target.startsWith('ck:') ? await LearningObjective.findOne({ code: r.target.split(':').slice(4).join(':'), curriculumKey: r.target.split(':')[1] }).select('code title language level subjectKey curriculumKey').lean() : null;
    if (!o?.code) continue;
    const domain = domainOf(o.subjectKey, o.curriculumKey);
    if (!domain) continue;
    const exists = await BankItem.countDocuments({ objective_code: o.code, error_codes: r.code, review_status: { $ne: 'rejected' } });
    if (exists >= 3) continue;
    const language = o.language === 'ar' ? 'ar' : 'en';
    planned.push({
      scope: r.scope, institutionId: r.institutionId, objectiveCode: o.code, objectiveTitle: String(o.title ?? '').slice(0, 200), language, domain, level: String(o.level ?? 'grade 6').slice(0, 40),
      code: r.code, mistake: mistakeText(r.code, language), learners: r.learners, schools: r.schools, estUsd: EST_USD_PER_ITEM * ITEMS_PER_SET,
    });
  }
  const estUsd = Math.round(planned.reduce((n, p) => n + p.estUsd, 0) * 100) / 100;
  const cap = typeof opts.capUsd === 'number' && opts.capUsd > 0 ? opts.capUsd : 0;
  const out: PracticeResult = { dryRun: !cap, planned, estUsd, made: [], stoppedAtCap: false };
  if (!cap) return out;
  const { runGeneration } = await import('../../assessment/generate/pipeline');
  const { GEN_TYPES } = await import('../../assessment/generate/generator');
  let spent = 0;
  for (const p of planned) {
    if (spent + p.estUsd > cap) { out.stoppedAtCap = true; break; }
    spent += p.estUsd;
    const types = GEN_TYPES[p.domain].filter((t) => ['mcq', 'fill_blank', 'numeric', 'short_answer', 'true_false'].includes(t)).slice(0, 2);
    const res = await runGeneration({
      domain: p.domain, language: p.language, level: p.level, objective_code: p.objectiveCode, objective_title: p.objectiveTitle, types, count: ITEMS_PER_SET, difficulty: [2, 3],
      feedback: `Every item must give practice on this common student mistake: ${p.mistake}. Each item should be one a learner with this mistake would get wrong, and the answer key must show the right form.`,
    }, { institutionId: p.institutionId ?? undefined, teacherId: opts.teacherId ?? 'system:self-evolve', schoolId: p.institutionId });
    const ids = res.filter((x) => x.stored).map((x) => x.stored!.id);
    if (ids.length) await BankItem.updateMany({ id: { $in: ids } }, { $addToSet: { error_codes: p.code } });
    out.made.push({ objectiveCode: p.objectiveCode, code: p.code, created: ids.length, refused: res.length - ids.length });
  }
  return out;
}
