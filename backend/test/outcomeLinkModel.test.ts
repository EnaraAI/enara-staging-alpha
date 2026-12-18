import { describe, expect, it } from 'vitest';
import { ObjectiveOutcomeLink } from '../src/models/OutcomeLink';

// Outcome map step 2: the link model takes rows of any list; NAFS rows keep their old rules (no database needed: validateSync).
describe('objective_outcome_links rows per list', () => {
  const base = { key: 'k', objectiveId: 'o', weight: 1, method: 'embedding', model: 'e5' };
  it('NAFS rows still need nafsGrade, nafsSubject and a NAFS code', () => {
    expect(new ObjectiveOutcomeLink({ ...base, framework: 'nafs2026', nafsGrade: 3, nafsSubject: 'math', outcomeCode: '3-4-1-1-1' }).validateSync()).toBeUndefined();
    const e = new ObjectiveOutcomeLink({ ...base, framework: 'nafs2026', outcomeCode: 'EN-C-A1-RD-very-short-texts' }).validateSync();
    expect(Object.keys(e?.errors ?? {}).sort()).toEqual(['nafsGrade', 'nafsSubject', 'outcomeCode']);
  });
  it('CEFR rows take the bank ids, subject and level, without NAFS fields', () => {
    expect(new ObjectiveOutcomeLink({ ...base, framework: 'cefr', subject: 'english', level: 'A1', outcomeCode: 'EN-C-A1-RD-very-short-texts' }).validateSync()).toBeUndefined();
    expect(new ObjectiveOutcomeLink({ ...base, framework: 'cefr', outcomeCode: 'bad code with spaces' }).validateSync()?.errors.outcomeCode).toBeDefined();
  });
});
