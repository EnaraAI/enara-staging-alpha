// The lms-test demo schools' multiple-choice results, rebuilt from the seed code itself (the seed is deterministic: the same records
// the deploy writes to the lms-test database). Read-only: nothing is written anywhere. Used by eval_mcq.ts as an innocent check:
// a detector must not raise flags on the demo schools' seeded learners.
import { buildSaudiPlan } from '../../backend/src/maintenance/fullSeed/saudiPlan';
import { buildWaadPlan } from '../../backend/src/maintenance/fullSeed/waadPlan';
import { buildPlan } from '../../backend/src/maintenance/fullSeed/plan';
import type { McqExamInput } from '../../backend/src/examIntegrity/mishkat/mcqCopying';

export interface SeedExam extends McqExamInput { id: string; school: string; lang: 'ar' | 'en' }

export function seedExams(now = new Date('2026-12-14T12:00:00Z')): SeedExam[] {
  const out: SeedExam[] = [];
  for (const plan of [buildSaudiPlan(now), buildWaadPlan(now), buildPlan(now)]) {
    const byAs = new Map<string, Record<string, unknown>[]>();
    for (const d of plan.docs) if (d.model === 'AssessmentAttempt') {
      const k = `${d.doc.institutionId}|${d.doc.assessmentId}|${d.doc.assignmentId ?? ''}`;
      byAs.set(k, [...(byAs.get(k) ?? []), d.doc]);
    }
    for (const [k, atts] of byAs) {
      if (atts.length < 4) continue;
      const first = (atts[0].answers as { questionId: string; correctAnswer?: unknown; questionText?: string }[]);
      const items = first.map((a) => a.questionId);
      const correct: Record<string, string> = {};
      for (const a of first) correct[a.questionId] = String(a.correctAnswer ?? '');
      const ar = first.some((a) => /[؀-ۿ]/.test(a.questionText ?? ''));
      out.push({ id: `seed:${k}`, school: k.split('|')[0], lang: ar ? 'ar' : 'en', items, correct, options: 4,
        students: atts.map((a) => ({ id: String(a.studentId), answers: Object.fromEntries((a.answers as { questionId: string; studentAnswer: unknown }[]).map((x) => [x.questionId, String(x.studentAnswer ?? '')])) })) });
    }
  }
  return out;
}
