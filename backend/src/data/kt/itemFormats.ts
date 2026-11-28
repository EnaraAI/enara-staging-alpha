import type { ItemFormatDef } from '../../services/kt/params';

// Item formats and their guess rates (knowledge-tracing plan §1c), seeded into item_formats by the migration
// 2026-12-11-kt-phase1-schema. Data only; the engine reads a format by id.
export const ITEM_FORMAT_SEED: ItemFormatDef[] = [
  { id: 'mcq', name: 'Multiple choice', defaultGuess: 0.25, guessRule: 'one_over_options' },
  { id: 'true_false', name: 'True / false', defaultGuess: 0.5, guessRule: 'fixed' },
  { id: 'matching', name: 'Matching', defaultGuess: 0.25, guessRule: 'one_over_options' },
  { id: 'ordering', name: 'Ordering', defaultGuess: 0.17, guessRule: 'one_over_factorial' },
  { id: 'dropdown', name: 'Dropdown', defaultGuess: 0.25, guessRule: 'one_over_options' },
  { id: 'numeric', name: 'Numeric answer', defaultGuess: 0.05, guessRule: 'fixed' },
  { id: 'fill_blank', name: 'Fill in the blank', defaultGuess: 0.05, guessRule: 'fixed' },
  { id: 'free_response', name: 'Free response (open, spoken, worked)', defaultGuess: 0.02, guessRule: 'fixed' },
];
