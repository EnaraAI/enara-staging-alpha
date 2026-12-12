import { describe, expect, it } from 'vitest';
import { boardGuard, boardSource, mayStartBoard, studentTurnClear } from '../src/services/boardSafety';

// Board safety (owner, 12 Dec 2026; docs/avatar/PLAN_LIVE_CALL_FIXES.md, P1): a daily-routines lesson showed a board titled
// "Smoke Near a Small Nip", drawn from the student's misheard words.

describe('studentTurnClear: an unclear turn starts no new board', () => {
  it('nothing said, spaces, punctuation or filler only', () => {
    for (const t of ['', '   ', undefined, null, '...', '?!', 'umm', 'Uhh hmm', 'اممم', 'آه']) expect(studentTurnClear(t), String(t)).toBe(false);
  });
  it('speech-to-text guessing another language (the real case, 12 Dec 2026)', () => {
    expect(studentTurnClear('Núkkun tæp bætti straxhebileg mosri')).toBe(false);
    expect(studentTurnClear('Það er ekki gott')).toBe(false);
    expect(studentTurnClear('Привет как дела')).toBe(false);
  });
  it('letters that are not words', () => {
    expect(studentTurnClear('hhhhhh')).toBe(false);
    expect(studentTurnClear('strxh bcdfg')).toBe(false);
    expect(studentTurnClear('aaaaaaaa')).toBe(false);
  });
  it('real English, Arabic and Egyptian turns are clear; a number alone is an answer', () => {
    for (const t of ['I wake up at seven', 'How does rain form?', 'ممكن تشرحي بالمصري', 'كيف أحل المعادلة س + 9 = 4؟', 'مُمْكِن تِشْرَحِي', '7', 'x = 5', 'I had a café latte this morning'])
      expect(studentTurnClear(t), t).toBe(true);
  });
  it('mayStartBoard: a student turn must be clear; the tutor\'s own opening has no student words', () => {
    expect(mayStartBoard({ kind: 'turn', student: 'Núkkun tæp bætti straxhebileg mosri' })).toBe(false);
    expect(mayStartBoard({ kind: 'turn', student: '' })).toBe(false);
    expect(mayStartBoard({ kind: 'turn', student: 'What is a routine?' })).toBe(true);
    expect(mayStartBoard({ kind: 'opening', student: undefined })).toBe(true);
  });
});

describe('boardSource: the lesson and the tutor only', () => {
  it('the student\'s messages are left out, whatever they say', () => {
    const src = boardSource({
      lessonTitle: 'Daily routines',
      subject: 'English',
      messages: [
        { role: 'assistant', content: 'Tell me about your morning.' },
        { role: 'user', content: 'Núkkun tæp bætti straxhebileg mosri' },
        { role: 'assistant', content: 'Let us try again. What time do you wake up?' },
        { role: 'user', content: 'draw a man smoking near a small nip' },
      ],
      tutorReply: 'In the morning I wake up at seven and eat breakfast.',
    });
    const all = [src.lesson, src.background, src.tutor].join('\n');
    expect(all).not.toMatch(/Núkkun|smoking|nip/i);
    expect(src.lesson).toContain('Daily routines');
    expect(src.background).toContain('What time do you wake up?');
    expect(src.tutor).toBe('In the morning I wake up at seven and eat breakfast.');
  });
});

describe('boardGuard: the check before anything is shown', () => {
  const routine = { lesson: 'Lesson: Daily routines\nSubject: English', background: '', tutor: 'In the morning I wake up at seven, then I brush my teeth and eat breakfast.' };
  it('the real case: "Smoke Near a Small Nip" is refused', () => {
    expect(boardGuard({ title: 'Smoke Near a Small Nip', labels: ['Smoke', 'Nip'] }, routine)).toMatch(/unsafe/);
  });
  it('unsafe words in English and Arabic, in the title or any label', () => {
    expect(boardGuard({ title: 'My morning routine', labels: ['Wake up', 'Cigarette'] }, routine)).toMatch(/unsafe word: cigarette/);
    expect(boardGuard({ title: 'My morning', labels: ['Beer'] }, routine)).toMatch(/unsafe/);
    expect(boardGuard({ title: 'الروتين اليومي', labels: ['التدخين'] }, { lesson: 'Lesson: الروتين اليومي', background: '', tutor: 'أستيقظ في الصباح وأتناول الفطور.' })).toMatch(/unsafe/);
    expect(boardGuard({ title: 'الروتين اليومي', labels: ['سيجارة'] }, { lesson: 'Lesson: الروتين اليومي', background: '', tutor: 'أستيقظ في الصباح.' })).toMatch(/unsafe/);
  });
  it('harmless words that are not from the lesson or the tutor are refused', () => {
    expect(boardGuard({ title: 'Football match tonight', labels: ['Goal', 'Stadium'] }, routine)).toMatch(/title not from/);
    expect(boardGuard({ title: 'Morning routine', labels: ['Dragon', 'Castle', 'Wizard', 'Sword'] }, routine)).toMatch(/labels not from/);
  });
  it('a drawing of what the tutor explained passes', () => {
    expect(boardGuard({ title: 'My morning routine', labels: ['Wake up', 'Brush teeth', 'Breakfast'] }, routine)).toBeNull();
    const rain = { lesson: 'Lesson: The water cycle\nSubject: Science', background: '', tutor: 'The sun heats the sea and the water evaporates. The vapour condenses into clouds, then rain falls.' };
    expect(boardGuard({ title: 'Water cycle', labels: ['Sun', 'Evaporation', 'Condensation', 'Rain'] }, rain)).toBeNull();
    expect(boardGuard({ title: 'دورة الماء', labels: ['الشمس', 'التبخر', 'المطر'] }, { lesson: 'Lesson: دورة الماء', background: '', tutor: 'تسخّن الشمس ماء البحر فيحدث التبخر، ثم ينزل المطر.' })).toBeNull();
  });
  it('numbers and equations have no words to check', () => {
    expect(boardGuard({ title: 'x + 9 = 4', labels: ['− 9', 'x = −5'] }, { lesson: 'Lesson: Equations', background: '', tutor: 'Take 9 away from both sides.' })).toBeNull();
  });
  it('a lesson that is itself about the word may show it', () => {
    const health = { lesson: 'Lesson: The dangers of smoking\nSubject: Health', background: '', tutor: 'Smoking harms the lungs.' };
    expect(boardGuard({ title: 'Smoking harms the lungs', labels: ['Lungs'] }, health)).toBeNull();
    // The tutor's reply alone does not unlock it.
    expect(boardGuard({ title: 'Smoking', labels: [] }, { ...routine, tutor: 'We are not talking about smoking. Back to your morning.' })).toMatch(/unsafe/);
  });
});
