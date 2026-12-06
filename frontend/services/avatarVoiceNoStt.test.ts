import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

// ourVoice: a server whose tutor speaks in ENARA's own voice but has no listening yet answers the transcription token with
// 503 STT_UNAVAILABLE. The browser must see that as "answer in writing", not as a broken microphone.
// Run with: node --import tsx --experimental-test-module-mocks --test services/avatarVoiceNoStt.test.ts
let reply: () => Response = () => new Response(null, { status: 503 });
mock.module('./apiService', { namedExports: { avatarFetch: async () => reply() } });
const { AvatarVoice, TranscriptionUnavailableError } = await import('./avatarVoice');

const sink = { sendAudioChunk() {}, endSequence() {} };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('503 STT_UNAVAILABLE is a TranscriptionUnavailableError', async () => {
  reply = () => json(503, { success: false, error: { code: 'STT_UNAVAILABLE', message: 'Voice transcription is not configured' } });
  const voice = new AvatarVoice('s1', sink, { onUtterance() {}, onError() {} });
  await assert.rejects(voice.startListening(), (e) => e instanceof TranscriptionUnavailableError);
});

test('any other refusal stays an ordinary error', async () => {
  reply = () => json(503, { success: false, error: { code: 'AVATAR_UNAVAILABLE' } });
  const voice = new AvatarVoice('s2', sink, { onUtterance() {}, onError() {} });
  await assert.rejects(voice.startListening(), (e) => !(e instanceof TranscriptionUnavailableError) && /503/.test(String(e)));
  reply = () => new Response('oops', { status: 503 });
  await assert.rejects(voice.startListening(), (e) => !(e instanceof TranscriptionUnavailableError));
});

test('unmuting without listening shows no error', async () => {
  reply = () => json(503, { success: false, error: { code: 'STT_UNAVAILABLE' } });
  const errors: string[] = [];
  const voice = new AvatarVoice('s3', sink, { onUtterance() {}, onError: (m) => errors.push(m) });
  voice.setMicMuted(true);
  voice.setMicMuted(false);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(errors, []);
});
