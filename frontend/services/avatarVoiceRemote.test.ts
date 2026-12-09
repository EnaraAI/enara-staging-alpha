import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

// avatarLiveTutor: sentences the avatar room speaks. Nothing plays in the browser (never two voices), but the tutor counts as
// speaking for their time (captions, barge-in, echo guard, end of turn), in order with any sentence ENARA's voice plays here.
// Run with: node --import tsx --experimental-test-module-mocks --test services/avatarVoiceRemote.test.ts
mock.module('./apiService', { namedExports: { avatarFetch: async () => new Response(null, { status: 503 }) } });
const { AvatarVoice } = await import('./avatarVoice');

function sink() {
  const chunks: number[][] = [];
  return { chunks, sendAudioChunk: (c: Uint8Array) => chunks.push([...c]), endSequence: () => {} };
}

test('a room sentence plays nothing here, is captioned when its turn comes, and holds the turn for its time', async () => {
  const out = sink();
  const spoken: string[] = [];
  const voice = new AvatarVoice('r1', out, { onUtterance() {}, onError() {}, onSpeaking: (t) => spoken.push(t) });
  const t0 = performance.now();
  voice.sayRemote('Plants make food.', 0.15);
  voice.sayRemote('What do they need?', 0.1);
  assert.equal(voice.isSpeaking, true);
  await voice.finishTurn();
  assert.ok(performance.now() - t0 >= 240, 'waited for both sentences');
  assert.deepEqual(out.chunks, []);
  assert.deepEqual(spoken, ['Plants make food.', 'What do they need?']);
  assert.equal(voice.isSpeaking, false);
});

test('a local sentence after a room sentence (the fallback) waits for it, so the two never overlap', async () => {
  const out = sink();
  const voice = new AvatarVoice('r2', out, { onUtterance() {}, onError() {} });
  voice.sayRemote('First, from the room.', 0.12);
  const local = voice.sayInline('Then, here.');
  local.push(new Uint8Array([1, 0]));
  local.end();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(out.chunks.length, 0, 'not while the room is speaking');
  await voice.finishTurn();
  assert.equal(out.chunks.length, 1);
});

test('talking over the tutor ends the room sentence at once; cancelRemote() skips what the room will not speak', async () => {
  const voice = new AvatarVoice('r3', sink(), { onUtterance() {}, onError() {} });
  voice.sayRemote('A long sentence.', 30);
  voice.interrupt();
  const t0 = performance.now();
  await voice.finishTurn();
  assert.ok(performance.now() - t0 < 1000);

  const spoken: string[] = [];
  const v2 = new AvatarVoice('r4', sink(), { onUtterance() {}, onError() {}, onSpeaking: (t) => spoken.push(t) });
  v2.sayRemote('One.', 30);
  v2.sayRemote('Two.', 30);
  await new Promise((r) => setTimeout(r, 20));
  v2.cancelRemote();
  const t1 = performance.now();
  await v2.finishTurn();
  assert.ok(performance.now() - t1 < 1000);
  assert.deepEqual(spoken, ['One.']);
});

test('a room sentence sent in pieces: its first length is a guess; remoteSeconds() moves the end of the turn to the real one', async () => {
  const longer = new AvatarVoice('r5', sink(), { onUtterance() {}, onError() {} });
  longer.sayRemote('Sent in pieces.', 0.05, 0);
  longer.remoteSeconds(0, 0.25);
  const t0 = performance.now();
  await longer.finishTurn();
  assert.ok(performance.now() - t0 >= 230, 'held for the real length, not the guess');

  const shorter = new AvatarVoice('r6', sink(), { onUtterance() {}, onError() {} });
  shorter.sayRemote('Shorter than guessed.', 30, 3);
  await new Promise((r) => setTimeout(r, 20));
  shorter.remoteSeconds(3, 0.05);
  const t1 = performance.now();
  await shorter.finishTurn();
  assert.ok(performance.now() - t1 < 1000, 'ends at the real length once it is known');
  shorter.remoteSeconds(99, 1); // an unknown sentence: nothing happens
});
