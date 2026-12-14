import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANSWER_SETTLE_MS, FLUSH_AT, FLUSH_MS, createIntegrityRecorder, type IntegrityBatch, type RecorderEnv, type SendResult } from './examIntegrity.ts';

// Exam integrity recorder (docs/lms/ANTI_CHEAT.md): a fake page, clock and timers drive it.
type Fn = (e?: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
function fakeEnv(opts: { framed?: boolean } = {}) {
  const docL = new Map<string, Set<Fn>>();
  const winL = new Map<string, Set<Fn>>();
  const add = (m: Map<string, Set<Fn>>) => (t: string, fn: Fn) => { if (!m.has(t)) m.set(t, new Set()); m.get(t)!.add(fn); };
  const del = (m: Map<string, Set<Fn>>) => (t: string, fn: Fn) => { m.get(t)?.delete(fn); };
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let selection = '';
  const doc = { visibilityState: 'visible', addEventListener: add(docL), removeEventListener: del(docL) };
  const env: RecorderEnv = {
    doc,
    win: { addEventListener: add(winL), removeEventListener: del(winL), getSelection: () => ({ toString: () => selection }) },
    framed: opts.framed ?? false,
    now: () => now,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id as number); },
    deviceId: () => 'device-1234-abcd',
    randomId: () => 'page-1234-abcd',
  };
  return {
    env,
    fire: (target: 'doc' | 'win', type: string, e: unknown = {}) => { for (const fn of [...((target === 'doc' ? docL : winL).get(type) ?? [])]) fn(e); },
    listeners: () => [...docL.values(), ...winL.values()].reduce((n, s) => n + s.size, 0),
    hide: () => { doc.visibilityState = 'hidden'; },
    show: () => { doc.visibilityState = 'visible'; },
    advance: (ms: number) => {
      now += ms;
      for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now) { timers.delete(id); t.fn(); }
    },
    select: (s: string) => { selection = s; },
  };
}
const flushPromises = () => new Promise((r) => setImmediate(r));
const el = (tag: string, q?: string) => ({ tagName: tag, closest: (s: string) => (s === '[data-integrity-q]' && q ? { getAttribute: () => q } : null) });

function collect(result: SendResult | (() => SendResult) = 'ok') {
  const batches: { batch: IntegrityBatch; final: boolean }[] = [];
  const send = async (batch: IntegrityBatch, o: { final: boolean }) => { batches.push({ batch, final: o.final }); return typeof result === 'function' ? result() : result; };
  return { batches, send, events: () => batches.flatMap((b) => b.batch.events) };
}

test('records the attempt, questions, answers and the end; batches on the timer; never any text', async () => {
  const f = fakeEnv();
  const c = collect();
  const r = createIntegrityRecorder('ATT-1', c.send, f.env);
  r.questionOpened('q1');
  r.questionOpened('q1'); // the same question again: ignored
  r.questionAnswered('q1'); // a choice: now
  r.questionOpened('q2');
  r.questionAnswered('q2', 3);
  r.questionAnswered('q2', 12); // still typing
  f.advance(ANSWER_SETTLE_MS);
  assert.equal(c.batches.length, 0);
  f.advance(FLUSH_MS);
  await flushPromises();
  assert.equal(c.batches.length, 1);
  const b = c.batches[0];
  assert.deepEqual({ attemptId: b.batch.attemptId, device: b.batch.device, pageId: b.batch.pageId, framed: b.batch.framed, final: b.final }, { attemptId: 'ATT-1', device: 'device-1234-abcd', pageId: 'page-1234-abcd', framed: false, final: false });
  assert.deepEqual(c.events().map((e) => [e.type, e.questionId ?? null, e.answerLength ?? null, e.seq]), [
    ['attempt_opened', null, null, 0], ['question_opened', 'q1', null, 1], ['question_answered', 'q1', null, 2], ['question_opened', 'q2', null, 3], ['question_answered', 'q2', 12, 4],
  ]);
  r.stop('submitted');
  await flushPromises();
  assert.equal(c.batches.at(-1)!.final, true);
  assert.deepEqual(c.batches.at(-1)!.batch.events.map((e) => e.type), ['attempt_closed']);
  assert.equal(f.listeners(), 0, 'every listener removed');
  r.questionOpened('q3');
  await flushPromises();
  assert.equal(c.events().filter((e) => e.questionId === 'q3').length, 0, 'nothing after stop');
});

test('leaving the page: hidden then visible with the time away; a blur just before hiding is not counted twice', async () => {
  const f = fakeEnv();
  const c = collect();
  const r = createIntegrityRecorder('ATT-1', c.send, f.env);
  r.questionOpened('q4');
  f.fire('win', 'blur'); // switching tabs fires blur first ...
  f.hide(); f.fire('doc', 'visibilitychange'); // ... then hidden
  await flushPromises();
  assert.equal(c.batches.at(-1)!.final, true, 'sent at once with keepalive when the page hides');
  f.advance(42_000);
  f.show(); f.fire('doc', 'visibilitychange');
  f.fire('win', 'focus');
  r.stop();
  await flushPromises();
  const ev = c.events();
  assert.deepEqual(ev.filter((e) => e.type !== 'attempt_opened' && e.type !== 'question_opened' && e.type !== 'attempt_closed').map((e) => [e.type, e.questionId, e.awayMs ?? null]), [['page_hidden', 'q4', null], ['page_visible', 'q4', 42_000]]);
  assert.equal(ev.filter((e) => e.type === 'window_blur').length, 0);
});

test('another window on top while the page stays visible: blur and focus with the time away; not inside an LMS frame', async () => {
  const f = fakeEnv();
  const c = collect();
  const r = createIntegrityRecorder('ATT-1', c.send, f.env);
  r.questionOpened('q1');
  f.fire('win', 'blur');
  f.advance(9_000);
  f.fire('win', 'focus');
  r.stop();
  await flushPromises();
  assert.deepEqual(c.events().filter((e) => e.type.startsWith('window_')).map((e) => [e.type, e.questionId, e.awayMs ?? null]), [['window_blur', 'q1', null], ['window_focus', 'q1', 9_000]]);

  const g = fakeEnv({ framed: true });
  const d = collect();
  const s = createIntegrityRecorder('ATT-2', d.send, g.env);
  g.fire('win', 'blur'); g.advance(5_000); g.fire('win', 'focus');
  s.stop();
  await flushPromises();
  assert.equal(d.events().filter((e) => e.type.startsWith('window_')).length, 0);
  assert.equal(d.batches[0].batch.framed, true);
});

test('paste into a written answer: its length only; paste elsewhere is ignored; copy: the selection length only', async () => {
  const f = fakeEnv();
  const c = collect();
  const r = createIntegrityRecorder('ATT-1', c.send, f.env);
  const secret = 'the pasted answer text';
  f.fire('doc', 'paste', { target: el('TEXTAREA', 'q7'), clipboardData: { getData: () => secret } });
  f.fire('doc', 'paste', { target: el('DIV', 'q7'), clipboardData: { getData: () => 'x' } }); // not an answer field
  f.select('copied question');
  f.fire('doc', 'copy', { target: el('P', 'q8') });
  r.stop();
  await flushPromises();
  const ev = c.events().filter((e) => e.type === 'paste' || e.type === 'copy');
  assert.deepEqual(ev.map((e) => [e.type, e.questionId, e.textLength]), [['paste', 'q7', secret.length], ['copy', 'q8', 'copied question'.length]]);
  assert.ok(!JSON.stringify(c.batches).includes('pasted answer'), 'no text is ever sent');
  assert.ok(!JSON.stringify(c.batches).includes('copied question'), 'no text is ever sent');
});

test('a click inside a question makes it current (one-page tests)', async () => {
  const f = fakeEnv();
  const c = collect();
  const r = createIntegrityRecorder('ATT-1', c.send, f.env);
  f.fire('doc', 'pointerdown', { target: el('LABEL', 'q3') });
  f.fire('doc', 'focusin', { target: el('INPUT', 'q3') }); // same question: once
  f.fire('doc', 'pointerdown', { target: el('DIV') }); // outside any question: nothing
  r.stop();
  await flushPromises();
  assert.deepEqual(c.events().filter((e) => e.type === 'question_opened').map((e) => e.questionId), ['q3']);
});

test('many events go at once; a failed send keeps them for the next try; "stop" ends recording', async () => {
  const f = fakeEnv();
  let answer: SendResult = 'retry';
  const c = collect(() => answer);
  const r = createIntegrityRecorder('ATT-1', c.send, f.env);
  for (let i = 0; i < FLUSH_AT; i++) r.questionOpened(`q${i}`);
  await flushPromises();
  assert.equal(c.batches.length, 1, 'sent as soon as FLUSH_AT events wait');
  assert.equal(r.pending(), FLUSH_AT + 1, 'kept after the failure');
  answer = 'ok';
  f.advance(FLUSH_MS);
  await flushPromises();
  assert.equal(r.pending(), 0);
  const first = c.batches[0].batch.events.map((e) => e.seq);
  assert.deepEqual(c.batches[1].batch.events.map((e) => e.seq).slice(0, first.length), first, 'the same events again, then the newer one (the server stores each once)');
  answer = 'stop';
  r.questionOpened('qx');
  f.advance(FLUSH_MS);
  await flushPromises();
  assert.equal(r.active, false);
  assert.equal(f.listeners(), 0);
});

test('a question id that is not a plain id is never sent', async () => {
  const f = fakeEnv();
  const c = collect();
  const r = createIntegrityRecorder('ATT-1', c.send, f.env);
  r.questionOpened('<img src=x>');
  r.questionAnswered('bad id with spaces');
  r.stop();
  await flushPromises();
  assert.deepEqual(c.events().map((e) => e.type), ['attempt_opened', 'attempt_closed']);
});
