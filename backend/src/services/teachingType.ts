// Learning method 3 (docs/specs/tutor-learning-science-plan.md): what kind of knowledge an objective teaches, for worked-example
// fading. A teacher's choice on the objective wins; otherwise a default from the subject (Mohamed, 30 Nov 2026: "defaults from
// the subject, and teachers can edit it"). Unknown: no fading (the method rules stay as today).
export const TEACHING_TYPES = ['procedural', 'conceptual', 'vocabulary'] as const;
export type TeachingType = (typeof TEACHING_TYPES)[number];

/** Subjects whose skills are mostly step-by-step procedures (worked examples fit them best: Sweller & Cooper 1985). */
const PROCEDURAL_SUBJECT = /\b(math|maths|mathematics|algebra|geometry|statistics|physics|chemistry|computing|coding)\b|رياضيات|فيزياء|كيمياء/i;

export function teachingTypeOf(o: { teachingType?: string | null; subjectId?: string | null; subjectKey?: string | null; code?: string | null }): TeachingType | null {
  if (o.teachingType && (TEACHING_TYPES as readonly string[]).includes(o.teachingType)) return o.teachingType as TeachingType;
  if (/-VO-/.test(String(o.code ?? ''))) return 'vocabulary'; // the vocabulary-outcome code pattern (methodSelect)
  const subject = String(o.subjectId || o.subjectKey || '').replace(/[-_]/g, ' ');
  return PROCEDURAL_SUBJECT.test(subject) ? 'procedural' : null;
}
