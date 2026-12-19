import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md): the reader's sentences, the voice commands and the symbol board's
// sentences. Run with: node --import tsx --experimental-test-module-mocks --test services/accessibilityWeek2.test.ts
mock.module('./apiService', { namedExports: { apiRequest: async () => ({}), apiUrl: (p: string) => p, getToken: () => null } });
const { splitSentences } = await import('./enaraReader');
const { handleHeard, parseCommand, parseDictation, registerVoiceHandlers, voiceState } = await import('./voiceCommands');
const { buildSentence } = await import('./symbols');
const { PRESETS } = await import('./accessibility');

test('reader: sentences in order, Arabic and English, markup gone, a long one cut at a comma', () => {
  assert.deepEqual(splitSentences('Hello class. **Today** we read! What is a verb?'), ['Hello class.', 'Today we read!', 'What is a verb?']);
  assert.deepEqual(splitSentences('مرحبا يا طلاب. ما الفعل؟\nاقرأ الجملة'), ['مرحبا يا طلاب.', 'ما الفعل؟', 'اقرأ الجملة']);
  assert.deepEqual(splitSentences('  \n ... \n'), []);
  const long = `${'word '.repeat(50)}, ${'more '.repeat(40)}.`;
  const parts = splitSentences(long, 300);
  assert.ok(parts.length >= 2 && parts.every((p) => p.length <= 300), JSON.stringify(parts.map((p) => p.length)));
});

test('voice commands: short phrases in Arabic and English; ordinary speech is not a command', () => {
  assert.deepEqual(parseCommand('Next'), { kind: 'next' });
  assert.deepEqual(parseCommand('التالي'), { kind: 'next' });
  assert.deepEqual(parseCommand('next please'), { kind: 'next' });
  assert.deepEqual(parseCommand('رجوع'), { kind: 'back' });
  assert.deepEqual(parseCommand('اقرأ'), { kind: 'read' });
  assert.deepEqual(parseCommand('إقرأ من فضلك'), { kind: 'read' });
  assert.deepEqual(parseCommand('كرّر'), { kind: 'repeat' });
  assert.deepEqual(parseCommand('جاوب'), { kind: 'answer' });
  assert.deepEqual(parseCommand('إرسال'), { kind: 'submit' });
  assert.deepEqual(parseCommand('choose 2'), { kind: 'choose', n: 2 });
  assert.deepEqual(parseCommand('option three'), { kind: 'choose', n: 3 });
  assert.deepEqual(parseCommand('اختر ٢'), { kind: 'choose', n: 2 });
  assert.deepEqual(parseCommand('الخيار الثالث'), { kind: 'choose', n: 3 });
  assert.equal(parseCommand('I think the next answer is about cats'), null);
  assert.equal(parseCommand('the cat'), null);
  assert.equal(parseCommand(''), null);
});

test('dictation: the words go in; "submit" at the end sends; "cancel" alone stops', () => {
  assert.deepEqual(parseDictation('I like apples submit'), { text: 'I like apples', submit: true, cancel: false });
  assert.deepEqual(parseDictation('أحب التفاح إرسال'), { text: 'أحب التفاح', submit: true, cancel: false });
  assert.deepEqual(parseDictation('the cat sat'), { text: 'the cat sat', submit: false, cancel: false });
  assert.deepEqual(parseDictation('cancel'), { text: '', submit: false, cancel: true });
});

test('voice commands reach the page: next, choose, and answer then dictation then submit', () => {
  const calls: string[] = [];
  let typed = '';
  const off = registerVoiceHandlers({
    next: () => { calls.push('next'); },
    choose: (n) => { calls.push(`choose ${n}`); },
    answer: () => ({ append: (t) => { typed = `${typed} ${t}`.trim(); }, submit: () => { calls.push(`sent ${typed}`); } }),
  });
  try {
    handleHeard('next');
    handleHeard('اختر 3');
    handleHeard('answer');
    assert.equal(voiceState().mode, 'dictation');
    handleHeard('the cat is black');
    handleHeard('submit');
    assert.equal(voiceState().mode, 'command');
    assert.deepEqual(calls, ['next', 'choose 3', 'sent the cat is black']);
    handleHeard('blah blah words here');
    assert.match(voiceState().done, /Not a command/);
  } finally {
    off();
  }
});

test('symbol board: the sentence in the board language; numbers in a row make one number', () => {
  assert.equal(buildSentence(['i', 'want', 'example'], 'en'), 'I want an example');
  assert.equal(buildSentence(['i', 'want', 'example'], 'ar'), 'أنا أريد مثالًا');
  assert.equal(buildSentence(['answer', 'n1', 'n2'], 'en'), 'The answer is 12');
  assert.equal(buildSentence(['dontknow'], 'ar'), 'لا أعرف');
  assert.equal(buildSentence(['b'], 'en'), 'B');
  assert.equal(buildSentence([], 'en'), '');
});

test('presets: Sight adds ENARA voice, picture descriptions and voice commands; Speech adds the symbol board', () => {
  assert.equal(PRESETS.sight.fill.enaraVoice, true);
  assert.equal(PRESETS.sight.fill.pictureDescriptions, true);
  assert.equal(PRESETS.sight.fill.voiceCommands, true);
  assert.equal(PRESETS.speech.fill.symbolBoard, true);
  assert.equal(PRESETS.hearing.fill.symbolBoard, undefined);
});
