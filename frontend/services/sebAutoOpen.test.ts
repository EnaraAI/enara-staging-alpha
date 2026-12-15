import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SEB_AUTO_OPEN_EVERY_MS, onAppleMobile, resetSebAutoOpen, shouldAutoOpenSeb } from './seb.ts';

// Opening SEB by itself: once per exam per tab every two minutes, never inside SEB, and still safe when storage is blocked.
const memoryStore = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

test('tries once, then not again for two minutes (a reload keeps the tab storage), then again', () => {
  resetSebAutoOpen();
  const store = memoryStore();
  assert.equal(shouldAutoOpenSeb('asg-1', { store, now: 1_000, inSeb: false }), true);
  resetSebAutoOpen(); // a reload: the page's memory is gone, the tab's storage is not
  assert.equal(shouldAutoOpenSeb('asg-1', { store, now: 2_000, inSeb: false }), false);
  assert.equal(shouldAutoOpenSeb('asg-2', { store, now: 2_000, inSeb: false }), true); // another exam
  assert.equal(shouldAutoOpenSeb('asg-1', { store, now: 1_000 + SEB_AUTO_OPEN_EVERY_MS, inSeb: false }), true);
});

test('never inside Safe Exam Browser', () => {
  resetSebAutoOpen();
  assert.equal(shouldAutoOpenSeb('asg-1', { store: memoryStore(), now: 1_000, inSeb: true }), false);
});

test('storage blocked: remembers in memory for this page', () => {
  resetSebAutoOpen();
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.equal(shouldAutoOpenSeb('asg-1', { store: broken, now: 1_000, inSeb: false }), true);
  assert.equal(shouldAutoOpenSeb('asg-1', { store: broken, now: 2_000, inSeb: false }), false);
  assert.equal(shouldAutoOpenSeb('asg-1', { store: null, now: 3_000, inSeb: false }), false);
});

test('iPad and iPhone are told apart from a Mac and from Windows', () => {
  assert.equal(onAppleMobile({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', maxTouchPoints: 5 }), true);
  assert.equal(onAppleMobile({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', maxTouchPoints: 5 }), true);
  assert.equal(onAppleMobile({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', maxTouchPoints: 5 }), true); // iPadOS
  assert.equal(onAppleMobile({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', maxTouchPoints: 0 }), false); // a Mac
  assert.equal(onAppleMobile({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36', maxTouchPoints: 10 }), false);
  assert.equal(onAppleMobile(undefined), false);
});
