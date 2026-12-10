import { test } from 'node:test';
import assert from 'node:assert/strict';
import { curriculumChanges, type CurriculumFormPayload } from './curriculumChanges';

const saved = {
  name: 'Cells', courseName: 'Cells', type: 'National', level: 'Grade 7', languages: ['English'],
  summary: 's', description: '', revision: 4,
  chapters: [{ id: 'ch1', title: 'Lesson 1', uploads: ['/uploads/a.pdf'], description: '' }],
};
const form = (): CurriculumFormPayload => ({
  name: 'Cells', courseName: 'Cells', type: 'National', level: 'Grade 7', languages: ['English'],
  summary: 's', description: '',
  chapters: [{ id: 'ch1', title: 'Lesson 1', uploads: ['/uploads/a.pdf'], description: '' }],
});

test('nothing changed: no save is sent', () => {
  assert.equal(curriculumChanges(saved, form()), null);
});

test('sends only the changed field, with the revision it started from', () => {
  const f = form();
  f.summary = 'New summary';
  assert.deepEqual(curriculumChanges(saved, f), { summary: 'New summary', revision: 4 });
});

test('a removed file sends the lessons, without the file', () => {
  const f = form();
  f.chapters[0].uploads = [];
  assert.deepEqual(curriculumChanges(saved, f), { chapters: f.chapters, revision: 4 });
});

test('an older saved copy without a revision still saves', () => {
  const f = form();
  f.name = 'Cells 2';
  assert.deepEqual(curriculumChanges({ ...saved, revision: undefined }, f), { name: 'Cells 2' });
});
