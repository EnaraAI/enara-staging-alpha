import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NoteList, plainMessage, hideAfter } from './ToastContainer';

test('server wording on errors becomes plain words', () => {
  for (const m of ['not found', 'Request failed (500)', 'Failed to fetch', 'TypeError: x is undefined', '', 'x'.repeat(200)]) {
    assert.equal(plainMessage({ type: 'error', message: m }), 'Something went wrong. Try again in a moment.');
  }
  assert.equal(plainMessage({ type: 'error', message: 'That email is already used.' }), 'That email is already used.');
  assert.equal(plainMessage({ type: 'success', message: '  Saved.  ' }), 'Saved.');
});

test('long non-error messages are cut short', () => {
  const out = plainMessage({ type: 'info', message: 'a'.repeat(300) });
  assert.equal(out.length, 158);
  assert.ok(out.endsWith('…'));
});

test('confirmations hide quickly, problems stay longer', () => {
  assert.equal(hideAfter({ type: 'success', duration: 4000 }), 3000);
  assert.equal(hideAfter({ type: 'info', duration: 4000 }), 3000);
  assert.equal(hideAfter({ type: 'warning', duration: 4000 }), 6000);
  assert.equal(hideAfter({ type: 'error', duration: 10000 }), 10000);
});

test('a note shows title, plain message, a close button and the right role', () => {
  const html = renderToStaticMarkup(
    <NoteList
      notes={[
        { id: '1', type: 'success', title: 'Saved', message: 'Your changes are kept.' },
        { id: '2', type: 'error', title: 'Not changed', message: 'not found' },
      ]}
      onClose={() => {}}
    />,
  );
  assert.match(html, /aria-label="Notifications"/);
  assert.match(html, /data-note="success"[^>]*role="status"/);
  assert.match(html, /data-note="error"[^>]*role="alert"/);
  assert.match(html, /Saved<\/span><span[^>]*> · Your changes are kept\./);
  assert.match(html, /Something went wrong\. Try again in a moment\./);
  assert.doesNotMatch(html, /not found/);
  assert.equal(html.match(/aria-label="Close notification"/g)?.length, 2);
  assert.match(html, /top-\[84px\]/);
});
