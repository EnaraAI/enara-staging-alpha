import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DemoBarView } from './DemoBarView';

const noop = () => undefined;
const view = (p: { folded: boolean; inCall: boolean }) =>
  renderToStaticMarkup(<DemoBarView role="student" busy={false} folded={p.folded} inCall={p.inCall} onOpen={noop} onFold={noop} onSwitch={noop} onEnd={noop} />);

test('outside a call: the full bar at the bottom, as before', () => {
  const html = view({ folded: false, inCall: false });
  for (const label of ['Student', 'Teacher', 'School admin', 'End demo']) assert.ok(html.includes(label), label);
  assert.match(html, /bottom-4/);
  assert.ok(!html.includes('demo-bar-fold'));
});

test('during a live call: only a small tab on the side, nothing at the bottom', () => {
  const html = view({ folded: true, inCall: true });
  assert.match(html, /data-testid="demo-bar-tab"/);
  assert.match(html, /right-0/);
  assert.ok(!/bottom-/.test(html), 'nothing anchored to the bottom, where the answer box and Send are');
  for (const label of ['Teacher', 'School admin', 'End demo']) assert.ok(!html.includes(label), label);
});

test('opened during a call: the bar is at the top and can be hidden again', () => {
  const html = view({ folded: false, inCall: true });
  assert.match(html, /top-2/);
  assert.ok(!/bottom-/.test(html));
  assert.match(html, /data-testid="demo-bar-fold"/);
  assert.ok(html.includes('End demo'));
});
