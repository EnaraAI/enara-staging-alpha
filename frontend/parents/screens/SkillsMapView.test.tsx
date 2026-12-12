import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SkillsMapView } from './SkillsMapView.tsx';
import type { ProgressMap } from '../api';

// Run with: node --import tsx --test parents/screens/SkillsMapView.test.tsx

const map: ProgressMap = {
  generatedAt: '2026-12-12T10:00:00Z', available: true,
  totals: { mastered: 2, learning: 1, not_started: 1, reviewDue: 1 },
  subjects: [
    { curriculumId: 'ENG', name: 'English', counts: { mastered: 1, learning: 1, not_started: 0, reviewDue: 1 }, skills: [
      { id: 'o1', title: 'Daily routines', translations: { ar: { title: 'الروتين اليومي' } }, state: 'mastered', reviewDue: true },
      { id: 'o2', title: 'Past simple', state: 'learning', reviewDue: false },
    ] },
    { curriculumId: 'MATH', name: 'Maths', counts: { mastered: 1, learning: 0, not_started: 1, reviewDue: 0 }, skills: [
      { id: 'o3', title: 'Fractions', state: 'not_started', reviewDue: false },
      { id: 'o4', title: 'Equations', state: 'mastered', reviewDue: false },
    ] },
  ],
};
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const render = (m: ProgressMap, lang: 'en' | 'ar' = 'en') => renderToStaticMarkup(<SkillsMapView map={m} firstName="Salma" lang={lang} />);

test('totals, reviews due and one block per subject; no scores or percentages', () => {
  const markup = render(map);
  const t = text(markup);
  assert.match(t, /Skills map/);
  assert.match(t, /What Salma has learned so far/);
  assert.match(t, /2 of 4 skills learned/);
  assert.match(t, /1 skill is due for a review/);
  assert.equal((markup.match(/data-testid="pp-skillmap-subject"/g) ?? []).length, 2);
  assert.match(t, /English[\s\S]*1 of 2 skills learned[\s\S]*Maths[\s\S]*1 of 2 skills learned/);
  assert.doesNotMatch(t, /%|\d\.\d|estimate|evidence/i);
  // Several subjects: the skills are folded until the parent opens a subject.
  assert.match(t, /Show 2 skills/);
  assert.doesNotMatch(t, /Daily routines/);
});

test('one subject: its skills are open, each with its state, and "Review due" where it applies', () => {
  const one: ProgressMap = { ...map, subjects: [map.subjects[0]], totals: map.subjects[0].counts };
  const markup = render(one);
  const t = text(markup);
  assert.match(t, /Daily routines Learned · Review due/);
  assert.match(t, /Past simple Learning/);
  assert.match(markup, /data-state="mastered"/);
});

test('Arabic: the Arabic skill title when there is one, Arabic digits and words', () => {
  const one: ProgressMap = { ...map, subjects: [map.subjects[0]], totals: map.subjects[0].counts };
  const t = text(render(one, 'ar'));
  assert.match(t, /خريطة المهارات/);
  assert.match(t, /الروتين اليومي/);
  assert.match(t, /المهارات المتقنة: ١ من ٢/);
  assert.match(t, /حان وقت المراجعة/);
  assert.match(t, /Past simple/); // no Arabic title: the original is shown
});

test('nothing is shown when the school has no skills tracking or there are no skills', () => {
  assert.equal(render({ ...map, available: false }), '');
  assert.equal(render({ generatedAt: '', available: true, subjects: [], totals: { mastered: 0, learning: 0, not_started: 0, reviewDue: 0 } }), '');
});
