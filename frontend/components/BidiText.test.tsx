import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BidiText } from './BidiText.tsx';

// Run with: node --import tsx --test components/BidiText.test.tsx

const html = (text: string) => renderToStaticMarkup(<p><BidiText text={text} /></p>);

test('an Arabic title inside an English sentence is isolated, with the colon and numbers outside it', () => {
  assert.equal(html('Practise جمع الأعداد الصحيحة وطرحها: 2 of 3 recent independent answers correct.'),
    '<p>Practise <bdi>جمع الأعداد الصحيحة وطرحها</bdi>: 2 of 3 recent independent answers correct.</p>');
  assert.equal(html('Review due: استنتاج الفكرة الرئيسة من النص'), '<p>Review due: <bdi>استنتاج الفكرة الرئيسة من النص</bdi></p>');
});

test('Arabic punctuation inside a title stays in its run; two titles are two runs', () => {
  assert.equal(html('Excellent work on the العمليات على الأعداد، والحس العددي section'), '<p>Excellent work on the <bdi>العمليات على الأعداد، والحس العددي</bdi> section</p>');
  assert.equal(html('Review أ before ب: done'), '<p>Review <bdi>أ</bdi> before <bdi>ب</bdi>: done</p>');
});

test('English-only and empty text are unchanged', () => {
  assert.equal(html('Learn next: Expressions.'), '<p>Learn next: Expressions.</p>');
  assert.equal(html(''), '<p></p>');
});
