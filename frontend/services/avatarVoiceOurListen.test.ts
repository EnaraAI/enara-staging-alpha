import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

// ourListen (owner, 6 Dec 2026): the live tutor listens with ENARA's own listening when the server says so (stt-token answers
// provider 'enara'), and falls back to ElevenLabs by itself: at once when ours cannot open, after OUR_READY_MS when it is cold (ours
// then takes over once it is up), and for the rest of the call after a failure.
// Run with: node --import tsx --experimental-test-module-mocks --test services/avatarVoiceOurListen.test.ts

type Handlers = { onReady(): void; onPartial(t: string): void; onFinal(t: string): void; onClose(live: boolean): void };
const ours: Array<{ url: string; h: Handlers; closed: boolean; live: boolean }> = [];
const scribes: Array<{ closed: boolean; on: Record<string, (m?: unknown) => void> }> = [];
const tokenCalls: string[] = [];
let serverSays: 'enara' | 'elevenlabs' = 'enara';
let serverHasEleven = true;

mock.module('./apiService', {
  namedExports: {
    avatarFetch: async (path: string) => {
      tokenCalls.push(path);
      const fallback = path.endsWith('?fallback=1');
      const body = serverSays === 'enara' && (!fallback || !serverHasEleven)
        ? { provider: 'enara', url: `wss://enaraai--enara-listen-listen-web.us-east.modal.run/ws?t=tok${tokenCalls.length}`, lang: 'egy', fallback: serverHasEleven }
        : { token: 'scribe-token', model_id: 'scribe_v2_realtime' };
      return new Response(JSON.stringify(body), { status: 200 });
    },
  },
});
mock.module('./relay', { namedExports: { relayBase: async () => null, relayWsBase: (s: string) => s, markRelayDown: () => {} } });
mock.module('./ourListen', {
  namedExports: {
    connectOurListen: (url: string, h: Handlers) => {
      const c = { url, h, closed: false, live: false };
      ours.push(c);
      return { close: () => { if (!c.closed) { c.closed = true; h.onClose(c.live); } } };
    },
  },
});
mock.module('@elevenlabs/client', {
  namedExports: {
    CommitStrategy: { VAD: 'vad' },
    RealtimeEvents: {
      PARTIAL_TRANSCRIPT: 'partial', COMMITTED_TRANSCRIPT_WITH_TIMESTAMPS: 'committed', AUTH_ERROR: 'auth', QUOTA_EXCEEDED: 'quota',
      SESSION_STARTED: 'started', CLOSE: 'close',
    },
    Scribe: {
      connect: () => {
        const s = { closed: false, on: {} as Record<string, (m?: unknown) => void> };
        scribes.push(s);
        setTimeout(() => s.on.started?.(), 5);
        return { on: (ev: string, fn: (m?: unknown) => void) => { s.on[ev] = fn; }, close: () => { s.closed = true; s.on.close?.(); } };
      },
    },
  },
});
const { AvatarVoice, OUR_READY_MS } = await import('./avatarVoice');

const sink = { sendAudioChunk() {}, endSequence() {} };
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
function ready(i: number) {
  ours[i].live = true;
  ours[i].h.onReady();
}
function reset(say: 'enara' | 'elevenlabs' = 'enara') {
  ours.length = 0; scribes.length = 0; tokenCalls.length = 0; serverSays = say; serverHasEleven = true;
}

test('switch on: listens with ours; partials are live text, finals reach the tutor with the language of their text; no ElevenLabs', async () => {
  reset();
  const heard: Array<[string, string]> = [];
  const hearing: string[] = [];
  const voice = new AvatarVoice('s1', sink, { onUtterance: (t, l) => heard.push([t, l]), onHearing: (t) => hearing.push(t), onError() {} });
  const started = voice.startListening();
  await tick();
  assert.equal(ours.length, 1);
  assert.match(ours[0].url, /^wss:\/\/enaraai--enara-listen-listen-web\.us-east\.modal\.run\/ws\?t=/);
  ready(0);
  await started;
  ours[0].h.onPartial('عايز أعرف');
  ours[0].h.onFinal('عايز أعرف دورة المياه');
  ours[0].h.onFinal('what is evaporation');
  assert.deepEqual(hearing, ['عايز أعرف']);
  assert.deepEqual(heard, [['عايز أعرف دورة المياه', 'arabic'], ['what is evaporation', 'english']]);
  assert.equal(scribes.length, 0);
  assert.deepEqual(tokenCalls, ['/session/s1/stt-token']);
  voice.stop();
  assert.equal(ours[0].closed, true);
});

test('ours cannot open: ElevenLabs at once (asked with ?fallback=1), and for the rest of the call', async () => {
  reset();
  const voice = new AvatarVoice('s2', sink, { onUtterance() {}, onError() {} });
  const started = voice.startListening();
  await tick();
  ours[0].h.onClose(false);
  await started;
  assert.equal(scribes.length, 1);
  assert.deepEqual(tokenCalls, ['/session/s2/stt-token', '/session/s2/stt-token?fallback=1']);
  // Each ElevenLabs sentence opens a fresh session: still ElevenLabs, never ours again.
  scribes[0].on.committed?.({ text: 'hello there teacher', language_code: 'en' });
  await tick(30);
  assert.equal(ours.length, 1);
  assert.ok(tokenCalls.slice(2).every((p) => p.endsWith('?fallback=1')));
  voice.stop();
});

test('ours is cold: ElevenLabs listens after OUR_READY_MS, and ours takes over once it is up', async () => {
  reset();
  const heard: string[] = [];
  const voice = new AvatarVoice('s3', sink, { onUtterance: (t) => heard.push(t), onError() {} });
  const t0 = performance.now();
  await voice.startListening();
  assert.ok(performance.now() - t0 >= OUR_READY_MS - 50, 'waited for ours first');
  assert.equal(scribes.length, 1);
  assert.equal(ours[0].closed, false, 'ours is still coming up');
  ready(0);
  assert.equal(scribes[0].closed, true, 'ElevenLabs closed once ours is live');
  ours[0].h.onFinal('the water evaporates');
  assert.deepEqual(heard, ['the water evaporates']);
  voice.stop();
});

test('switch off on the server: ElevenLabs, as before', async () => {
  reset('elevenlabs');
  const voice = new AvatarVoice('s4', sink, { onUtterance() {}, onError() {} });
  await voice.startListening();
  assert.equal(ours.length, 0);
  assert.equal(scribes.length, 1);
  voice.stop();
});

test('switch off: microphone off then on asks for a plain token again (no ?fallback=1: the E2E mock and the old server path)', async () => {
  reset('elevenlabs');
  const voice = new AvatarVoice('s6', sink, { onUtterance() {}, onError() {} });
  await voice.startListening();
  voice.setMicMuted(true);
  voice.setMicMuted(false);
  await tick(30);
  assert.equal(scribes.length, 2);
  assert.deepEqual(tokenCalls, ['/session/s6/stt-token', '/session/s6/stt-token']);
  voice.stop();
});

test('no ElevenLabs on the server, ours cold: the call goes on at once with "getting ready", ours is never given up, and listens once up', async () => {
  reset();
  serverHasEleven = false;
  const waiting: boolean[] = [];
  const heard: string[] = [];
  const voice = new AvatarVoice('s7', sink, { onUtterance: (t) => heard.push(t), onError() {}, onListenWaiting: (w) => waiting.push(w) });
  await voice.startListening();
  assert.equal(voice.waitingToListen, true);
  assert.deepEqual(waiting, [true]);
  assert.equal(scribes.length, 0, 'nothing else to listen with');
  // Ours fails before it is up: opened again (a new address), still no ElevenLabs.
  ours[0].h.onClose(false);
  await tick(1100);
  assert.equal(ours.length, 2);
  assert.ok(tokenCalls.every((p) => p === '/session/s7/stt-token'));
  ready(1);
  assert.equal(voice.waitingToListen, false);
  assert.deepEqual(waiting, [true, false]);
  ours[1].h.onFinal('أنا فاهم');
  assert.deepEqual(heard, ['أنا فاهم']);
  // Dropped mid-call: "getting ready" again and opened again.
  ours[1].h.onClose(true);
  assert.equal(voice.waitingToListen, true);
  await tick(1100);
  assert.equal(ours.length, 3);
  assert.equal(scribes.length, 0);
  voice.stop();
});

test('microphone off closes ours; on opens ours again', async () => {
  reset();
  const voice = new AvatarVoice('s5', sink, { onUtterance() {}, onError() {} });
  const started = voice.startListening();
  await tick();
  ready(0);
  await started;
  voice.setMicMuted(true);
  assert.equal(ours[0].closed, true);
  voice.setMicMuted(false);
  await tick();
  assert.equal(ours.length, 2);
  assert.equal(scribes.length, 0);
  ready(1);
  voice.stop();
});

// liveJoinSpeech (owner's phone test, 12 Dec 2026): "Hi, my name is Mohamed" came as two finished sentences.
test('liveJoinSpeech on: a sentence carrying on before the tutor answers is sent joined; after the tutor spoke, it is a new turn', async () => {
  reset();
  const heard: string[] = [];
  let interrupts = 0;
  const voice = new AvatarVoice('s1', sink, { onUtterance: (t) => heard.push(t), onInterrupt: () => { interrupts += 1; }, onError() {} });
  voice.setJoinSpeech(true);
  const started = voice.startListening();
  await tick();
  ready(0);
  await started;
  ours[0].h.onFinal('Hi, my name is');
  // The tutor's reply is on its way (text queued, nothing played yet): one word carrying on is not a stray word.
  const sentence = voice.sayInline('Hello! What is your name?');
  ours[0].h.onFinal('Mohamed');
  assert.deepEqual(heard, ['Hi, my name is', 'Hi, my name is Mohamed']);
  assert.equal(interrupts, 1);
  sentence.end();
  // The tutor answers aloud; what comes next is a turn of its own.
  const reply = voice.sayInline('Nice to meet you, Mohamed.');
  reply.push(new Uint8Array(3200));
  reply.end();
  await tick(30);
  await voice.finishTurn();
  ours[0].h.onFinal('I am from Cairo and I like football');
  assert.equal(heard[2], 'I am from Cairo and I like football');
  voice.stop();
});

test('liveJoinSpeech off (the default): every finished sentence is its own turn, as before', async () => {
  reset();
  const heard: string[] = [];
  const voice = new AvatarVoice('s1', sink, { onUtterance: (t) => heard.push(t), onError() {} });
  const started = voice.startListening();
  await tick();
  ready(0);
  await started;
  ours[0].h.onFinal('Hi, my name is');
  ours[0].h.onFinal('Mohamed and I am ten');
  assert.deepEqual(heard, ['Hi, my name is', 'Mohamed and I am ten']);
  voice.stop();
});
