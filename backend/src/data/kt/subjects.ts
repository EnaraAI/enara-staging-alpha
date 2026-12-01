// Knowledge-tracing subjects (plan §1b), seeded into kt_subjects by the migration 2026-12-11-kt-phase1-schema.
// Data only: the engine reads ids, never names. 'shared' is reserved for cross-subject skills (Phase 2 routes to it).
// Curricula (owner, 29 Nov 2026): CEFR for English as a foreign language; the Egyptian national curriculum (EG-NC) for Arabic,
// math and science; Cambridge (CAM) codes added on science for the first run, more Cambridge after.
// SA-MOE (Saudi pack PR 11): the Saudi curriculum, on Arabic, math and science; its codes are the school's textbook lessons
// (stable ENARA codes, as no official MOE learning-outcome codes were found; backend/src/saudi/curriculum/curriculum.ts).
export interface KtSubjectSeed {
  id: string;
  name: { en: string; ar: string };
  levelRange: { from: string; to: string };
  frameworks: string[];
  extractorId: string;
  languageOfInstruction: 'en' | 'ar' | 'bilingual';
}

export const KT_SHARED_SUBJECT_ID = 'shared';

export const KT_SUBJECT_SEED: KtSubjectSeed[] = [
  { id: 'en-efl', name: { en: 'English (foreign language)', ar: 'اللغة الإنجليزية' }, levelRange: { from: 'A2', to: 'B1' }, frameworks: ['CEFR'], extractorId: 'quiz-v1', languageOfInstruction: 'en' },
  { id: 'ar-l1', name: { en: 'Arabic (first language)', ar: 'اللغة العربية' }, levelRange: { from: 'G6', to: 'G8' }, frameworks: ['EG-NC', 'SA-MOE'], extractorId: 'quiz-v1', languageOfInstruction: 'ar' },
  { id: 'math', name: { en: 'Mathematics', ar: 'الرياضيات' }, levelRange: { from: 'G6', to: 'G8' }, frameworks: ['EG-NC', 'SA-MOE'], extractorId: 'quiz-v1', languageOfInstruction: 'bilingual' },
  { id: 'sci-physics', name: { en: 'Science: physics', ar: 'العلوم: الفيزياء' }, levelRange: { from: 'G8', to: 'G8' }, frameworks: ['EG-NC', 'CAM', 'SA-MOE'], extractorId: 'quiz-v1', languageOfInstruction: 'bilingual' },
  { id: KT_SHARED_SUBJECT_ID, name: { en: 'Cross-subject skills', ar: 'مهارات مشتركة' }, levelRange: { from: 'G1', to: 'G12' }, frameworks: [], extractorId: 'none', languageOfInstruction: 'bilingual' },
];
