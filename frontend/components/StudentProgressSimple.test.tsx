import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StudentProgressSimple } from './StudentProgressSimple.tsx';
import type { KnowledgeMapObjective, MasteryStatus } from '../services/apiService';

// Run with: node --import tsx --test components/StudentProgressSimple.test.tsx

const ob = (id: string, title: string, masteryStatus: MasteryStatus, extra: Partial<KnowledgeMapObjective> = {}): KnowledgeMapObjective => ({
  id, code: `EN6.${id}`, title, curriculumId: 'c1', courseId: 'eng6', lessonIds: [], prerequisiteObjectiveIds: [],
  masteryEstimate: masteryStatus === 'not_assessed' ? null : 0.5, evidenceStrength: 'moderate', masteryStatus, evidenceCount: 3,
  independentEvidenceCount: 3, needsVerification: false, lastEvidenceAt: null, readyToLearn: true, isGap: false, weakPrerequisites: [], ...extra,
});
const noop = () => undefined;
const html = (objectives: KnowledgeMapObjective[], plan: any[] = [], recs: any[] = [], improving = new Set<string>()) =>
  renderToStaticMarkup(<StudentProgressSimple objectives={objectives} plan={plan} recs={recs} improving={improving} spark={false} onOpen={noop} onPractise={noop} onCheck={noop} />);
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

const list = [
  ob('a', 'Find the main idea', 'mastered'), ob('b', 'Use context clues', 'emerging', { isGap: true }), ob('c', 'Write a short description', 'developing'),
  ob('d', 'Past simple', 'proficient'), ob('e', 'Past continuous', 'not_assessed'),
];

test('three plain groups and a count, with no codes, percentages or level jargon', () => {
  const t = text(html(list));
  assert.match(t, /You've got 2 of 5 skills/);
  assert.match(t, /Keep practising \(2\)/);
  assert.match(t, /Not started \(1\)/);
  assert.match(t, /Got it \(2\)/);
  assert.doesNotMatch(t, /EN6\.|%|Emerging|Proficient|Mastered|evidence|Estimate/);
});

test("do this next: the teacher's ask comes first, then a suggestion, then the weakest skill", () => {
  const teacher = text(html(list, [{ id: 'i1', objectiveId: 'c', assignedBy: 'teacher', status: 'assigned', note: 'before Thursday' }], [{ type: 'practise', objectiveId: 'b' }]));
  assert.match(teacher, /Do this next Write a short description Your teacher asked you to practise this: before Thursday/);
  const suggested = text(html(list, [], [{ type: 'practise', objectiveId: 'c' }]));
  assert.match(suggested, /Do this next Write a short description/);
  const weakest = text(html(list));
  assert.match(weakest, /Do this next Use context clues Your answers show this one needs a bit more practice/);
});

test('something new is offered as a quick check; all done says so', () => {
  const fresh = text(html([ob('a', 'Find the main idea', 'mastered'), ob('e', 'Past continuous', 'not_assessed')]));
  assert.match(fresh, /Do this next Past continuous You haven't tried this one yet/);
  assert.match(fresh, /Try a quick check/);
  const done = text(html([ob('a', 'Find the main idea', 'mastered')]));
  assert.match(done, /Great work: you've got every skill so far/);
  assert.doesNotMatch(done, /Do this next/);
});

test('"Getting better" shows only for improving skills; Arabic titles are shown right to left', () => {
  const out = html([ob('c', 'Write a short description', 'developing', { translations: { ar: { title: 'كتابة وصف قصير' } } }), ob('b', 'Use context clues', 'emerging')], [], [], new Set(['c']));
  assert.equal((out.match(/Getting better/g) ?? []).length, 1);
  assert.match(out, /dir="rtl" lang="ar">كتابة وصف قصير/);
});

// Progress map (PARENT_PROGRESS_MAP_ENABLED): skills whose review is due.
test('skills due for a review get their own section and a mark; none due, no section', () => {
  const due = [ob('a', 'Find the main idea', 'mastered', { reviewDue: true }), ob('d', 'Past simple', 'proficient', { reviewDue: false }), ob('e', 'Past continuous', 'not_assessed')];
  const markup = html(due);
  const t = text(markup);
  assert.match(t, /Time to review \(1\)/);
  assert.match(markup, /data-testid="review-today"[\s\S]*Find the main idea[\s\S]*Review now/);
  assert.equal((markup.match(/data-testid="review-due"/g) ?? []).length, 1);
  const none = html(list);
  assert.doesNotMatch(none, /review-today|review-due/);
  assert.doesNotMatch(text(none), /Time to review/);
});
