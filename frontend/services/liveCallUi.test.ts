import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREPARING_START, preparingAfterLine, preparingAfterSpeech, preparingAfterTurn, type PreparingState } from './liveCallUi';

const run = (lines: Record<string, unknown>[], from: PreparingState = PREPARING_START) => lines.reduce((s, l) => preparingAfterLine(s, l), from);

test('"getting ready" shows while the first voice of the call is waking', () => {
  assert.deepEqual(run([{ content: 'Hello!' }, { say: 'Hello!', s: 0 }, { wait: 'voice', s: 0 }]), { shown: true, heard: false });
});

test('it goes with the first sound and never comes back in this call', () => {
  const first = run([{ wait: 'voice', s: 0 }, { audio: 'AAAA', s: 0 }]);
  assert.deepEqual(first, { shown: false, heard: true });
  // Later sentences and later turns still send {wait: 'voice'} (their audio is made while the tutor talks): nothing is shown.
  const later = run([{ say: 'Next.', s: 1 }, { wait: 'voice', s: 1 }, { wait: 'voice', s: 2 }], first);
  assert.deepEqual(later, { shown: false, heard: true });
  assert.deepEqual(run([{ wait: 'voice', s: 0 }], preparingAfterTurn(later)), { shown: false, heard: true });
});

test('the avatar room\'s lines count as the tutor being heard', () => {
  for (const line of [{ avatar: 0 }, { said: 0 }, { avatar_s: 2.4, s: 0 }]) {
    assert.deepEqual(run([{ wait: 'voice', s: 0 }, line]), { shown: false, heard: true });
    assert.deepEqual(run([line, { wait: 'voice', s: 1 }]), { shown: false, heard: true });
  }
});

test('the end of a turn clears it; before any sound it may show again on the next turn', () => {
  const waiting = run([{ wait: 'voice', s: 0 }]);
  const ended = preparingAfterTurn(waiting);
  assert.deepEqual(ended, { shown: false, heard: false });
  assert.deepEqual(run([{ wait: 'voice', s: 0 }], ended), { shown: true, heard: false });
});

test('text alone does not hide it (the words are written before the voice is ready)', () => {
  assert.deepEqual(run([{ wait: 'voice', s: 0 }, { content: 'more' }, { say: 'more', s: 1 }]), { shown: true, heard: false });
});

// Second check (owner, 12 Dec 2026): the notice was still seen while the tutor was thinking in later turns.
test('a sentence that started to play, or a reply that came whole, counts as the tutor heard: no notice in any later turn', () => {
  const spoke = preparingAfterSpeech({ shown: true, heard: false });
  assert.deepEqual(spoke, { shown: false, heard: true });
  assert.deepEqual(run([{ say: 'Next.', s: 0 }, { wait: 'voice', s: 0 }], spoke), { shown: false, heard: true });
  const replied = preparingAfterTurn({ shown: true, heard: false }, true);
  assert.deepEqual(replied, { shown: false, heard: true });
  assert.deepEqual(run([{ wait: 'voice', s: 0 }], replied), { shown: false, heard: true });
  // A turn replaced before any reply: still the start of the call.
  assert.deepEqual(preparingAfterTurn({ shown: true, heard: false }), { shown: false, heard: false });
});
