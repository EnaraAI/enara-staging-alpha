import { beforeEach, describe, expect, it, vi } from 'vitest';

// smartScreen (backend/src/services/smartBoard.ts): the board page's parts in order, the tutor's board tags (removed before
// anything is shown or spoken; each tagged sentence reveals the next part as it starts), and the drawing made only by the tutor's
// own model (Gemma first, DeepSeek as fallback; never Anthropic).

const anthropicCalls = vi.hoisted(() => ({ n: 0 }));
const llm = vi.hoisted(() => ({
  ready: true,
  created: 0,
  served: 'gemma-4-31b',
  replies: [] as string[],
  prompts: [] as string[],
}));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor() {
      anthropicCalls.n++;
    }
    messages = { create: () => { anthropicCalls.n++; throw new Error('Anthropic must not be called'); } };
  },
}));
vi.mock('../src/services/llmProvider', async (orig) => ({
  ...(await orig<typeof import('../src/services/llmProvider')>()),
  deepseekReady: () => llm.ready,
  tutorModel: () => 'gemma-4-31b',
  deepseekClient: () => {
    llm.created++;
    return {
      messages: {
        create: async (body: { messages: { content: string }[] }) => (llm.prompts.push(body.messages[0].content), {
          model: llm.served,
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: llm.replies.shift() ?? '{"kind":"none"}' }],
        }),
        // The streamed drawing: the reply in small pieces (as the model writes it), then its final message.
        stream: (body: { messages: { content: string }[] }) => {
          llm.prompts.push(body.messages[0].content);
          const text = llm.replies.shift() ?? '{"kind":"none"}';
          async function* events() {
            for (let i = 0; i < text.length; i += 7) yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 7) } };
          }
          const final = { model: llm.served, stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } };
          return { [Symbol.asyncIterator]: () => events(), finalMessage: async () => final, abort: () => undefined };
        },
      },
    };
  },
}));
vi.mock('../src/services/aiGateway', async (orig) => ({
  ...(await orig<typeof import('../src/services/aiGateway')>()),
  meteredMessage: (_meta: unknown, call: () => Promise<unknown>) => call(),
  meteredStream: async function* (_meta: unknown, open: () => AsyncIterable<unknown> & { finalMessage(): Promise<unknown> }, out: { final?: unknown } = {}) {
    const st = open();
    for await (const e of st) yield e;
    out.final = await st.finalMessage();
  },
}));

import { LiveBoard, renderBoardSpec, boardPrompt, boardDrawPrompt, boardTextProblems, dropBackground, partialBoardSpec, repairBoardSpec, type BoardSpec } from '../src/services/smartBoard';
import { generateBoard } from '../src/services/avatarVisuals';

const plain = (svg: string) => svg;
// A drawing with 4 parts and short labels (what the board should get).
const CYCLE = '<svg viewBox="0 0 600 360" width="100%" xmlns="http://www.w3.org/2000/svg"><rect width="600" height="360" fill="#ffffff"/>' +
  '<g data-step="1"><circle cx="80" cy="80" r="30" fill="#fbbf24"/><text x="80" y="140" font-size="16">Sun</text></g>' +
  '<g data-step="2"><path class="flow" d="M150 280 C200 200 260 160 300 120" stroke="#0056D2" fill="none"/><text x="200" y="250" font-size="16">Evaporation</text></g>' +
  '<g data-step="3"><ellipse cx="380" cy="90" rx="60" ry="28" fill="#cbd5e1"/><text x="380" y="40" font-size="16">Condensation</text></g>' +
  '<g data-step="4"><line x1="380" y1="130" x2="380" y2="250" stroke="#0056D2"/><text x="440" y="200" font-size="16">Rain</text></g></svg>';
// What the tutor said (board safety, 12 Dec 2026: the board is drawn from the tutor's words and the lesson, never the student's).
const RAIN = 'Rain forms in the water cycle. The sun heats the sea and the water evaporates. The vapour cools and condenses into clouds. Then rain falls back down.';
const steps = (html: string) => [...html.matchAll(/data-step="(\d+)"/g)].map((m) => Number(m[1]));
async function collect(board: LiveBoard, pieces: string[]): Promise<string> {
  async function* src() { for (const p of pieces) yield p; }
  let out = '';
  for await (const c of board.wrap(src())) out += c;
  return out;
}

describe('renderBoardSpec: the parts, in order', () => {
  const cases: [BoardSpec, number][] = [
    [{ kind: 'table', title: 'T', rtl: false, headers: ['a', 'b'], rows: [['1', '2'], ['3', '4']] } as BoardSpec, 2],
    [{ kind: 'list', title: 'L', rtl: false, items: [{ term: 'cat' }, { term: 'dog', detail: 'barks' }, { term: 'sun' }] } as BoardSpec, 3],
    [{ kind: 'steps', title: 'S', rtl: false, items: ['heat', 'evaporate', 'condense', 'rain'] } as BoardSpec, 4],
    [{ kind: 'dialogue', title: 'D', rtl: false, lines: [{ speaker: 'A', text: 'Hi' }, { speaker: 'B', text: 'Hello' }] } as BoardSpec, 2],
    [{ kind: 'timeline', title: 'H', rtl: true, items: [{ when: '622', text: 'الهجرة' }, { when: '630', text: 'فتح مكة' }, { when: '632', text: 'الوفاة' }] } as BoardSpec, 3],
  ];
  it.each(cases)('%# numbered 1..n, in the order of the spec', (spec, n) => {
    const { html, parts } = renderBoardSpec(spec, plain, { pictures: new Map() });
    expect(parts).toBe(n);
    expect(steps(html)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(html).toContain('<meta name="enara-board"');
    expect(html).toContain("parent.postMessage({board:'ready',parts:parts},'*')");
  });

  it('right to left for Arabic', () => {
    const { html } = renderBoardSpec(cases[4][0], plain, { pictures: new Map() });
    expect(html).toMatch(/<html[^>]*\sdir="rtl"/);
  });

  it("the model's text is escaped (no markup or script of its own)", () => {
    const spec = { kind: 'steps', title: '<script>alert(1)</script>', rtl: false, items: ['<img src=x onerror=alert(1)>', 'b'] } as BoardSpec;
    const { html } = renderBoardSpec(spec, plain, { pictures: new Map() });
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html.match(/<script>/g)).toHaveLength(1); // ours only
  });

  it('a list item with a word picture shows it from /kids/pics', () => {
    const spec = { kind: 'list', title: 'Words', rtl: false, items: [{ term: 'cat', picture: 'cat' }, { term: 'zzz', picture: 'nothing-like-it' }] } as BoardSpec;
    const { html } = renderBoardSpec(spec, plain, { pictures: new Map([['cat', 'cat']]) });
    expect(html).toContain('/kids/pics/cat.svg');
    expect(html.match(/\/kids\/pics\//g)).toHaveLength(1);
  });

  it('a drawing: its groups marked data-step are its parts; without them it is one part', () => {
    const grouped = { kind: 'svg', title: 'Water cycle', rtl: false, svg: '<svg viewBox="0 0 10 10"><g data-step="1"><circle r="1"/></g><g data-step="2" class="flow"><path d="M0 0L5 5"/></g></svg>' } as BoardSpec;
    expect(renderBoardSpec(grouped, plain, { pictures: new Map() }).parts).toBe(2);
    const single = { kind: 'svg', title: 'One', rtl: false, svg: '<svg viewBox="0 0 10 10"><circle r="1"/></svg>' } as BoardSpec;
    const one = renderBoardSpec(single, plain, { pictures: new Map() });
    expect(one.parts).toBe(1);
    expect(steps(one.html)).toEqual([1]);
  });

  it('equation isolation applies to the content only, never to the board script', () => {
    const spec = { kind: 'steps', title: 'x', rtl: false, items: ['a', 'b'] } as BoardSpec;
    const { html } = renderBoardSpec(spec, plain, { pictures: new Map(), isolate: (h) => `<bdi>${h}</bdi>` });
    expect(html).toMatch(/<bdi>[\s\S]*<\/bdi><\/div><script>/);
  });
});

describe('LiveBoard: board tags', () => {
  it('never get through, however the chunks are cut; each tagged sentence reveals the next part in order', async () => {
    const text = '[b:next] First the sun heats the sea. Then it rises as vapour. [b:next] The vapour cools into clouds. [b:next] Rain falls.';
    for (const pieces of [[text], [...text], [text.slice(0, 3), text.slice(3, 50), text.slice(50)]]) {
      const board = new LiveBoard();
      const out = await collect(board, pieces);
      expect(out).not.toMatch(/\[\s*b\s*:|b:next/);
      const said = ['First the sun heats the sea.', 'Then it rises as vapour.', 'The vapour cools into clouds.', 'Rain falls.'];
      expect(said.map((s) => board.next(s))).toEqual([true, false, true, true]);
    }
  });

  it('Arabic: "انظر إلى السبورة" always comes with a board item', async () => {
    const board = new LiveBoard();
    await collect(board, ['تتبخر المياه بالحرارة. انظر إلى السبورة لترى الخطوة التالية.']);
    expect(board.next('تتبخر المياه بالحرارة.')).toBe(false);
    expect(board.next('انظر إلى السبورة لترى الخطوة التالية.')).toBe(true);
    expect(board.reveals.map((r) => r.rule)).toEqual(['none', 'board reference']);
  });

  it('a piece that continues a cut sentence never reveals', async () => {
    const board = new LiveBoard();
    await collect(board, ['This is a long sentence that was cut, look at the board here.']);
    expect(board.next('This is a long sentence that was cut,')).toBe(false);
    expect(board.next('look at the board here.')).toBe(false);
  });

  it('the instruction per state', () => {
    expect(boardPrompt('new')).toContain('[b:next]');
    expect(boardPrompt('shown')).toContain('[b:next]');
    // No board yet: never "look at the board"; but a reply that starts one with [SHOW] tags its parts (7 Dec 2026: the tutor started a
    // board with [SHOW] after being told there was none, wrote no tags, and the board showed nothing until it jumped to the end).
    expect(boardPrompt('none')).toMatch(/do not tell the student to look at the board unless you start your reply with \[SHOW\]/);
    expect(boardPrompt('none')).toMatch(/If you do start with \[SHOW\][\s\S]*\[b:next\]/);
    expect(boardPrompt('new')).toMatch(/EVERY sentence that explains the NEXT part/);
  });
});

describe('generateBoard: the tutor model only', () => {
  beforeEach(() => {
    anthropicCalls.n = 0;
    llm.created = 0;
    llm.ready = true;
    llm.served = 'gemma-4-31b';
    llm.replies = [];
    process.env.TUTOR_LLM_FALLBACK_MODEL = 'deepseek-chat';
  });

  it('no tutor model configured: no board, and never Anthropic', async () => {
    llm.ready = false;
    expect(await generateBoard({ tutor: RAIN })).toBeNull();
    expect(llm.created).toBe(0);
    expect(anthropicCalls.n).toBe(0);
  });

  it('drawn by Gemma: its parts, the model and the time are reported', async () => {
    llm.replies = [JSON.stringify({ kind: 'svg', title: 'Water cycle', svg: CYCLE })];
    const b = await generateBoard({ tutor: RAIN });
    expect(b).toMatchObject({ kind: 'svg', parts: 4, model: 'gemma-4-31b', fallback: false });
    expect(typeof b!.ms).toBe('number');
    expect(anthropicCalls.n).toBe(0);
  });

  it('served by the fallback: reported as fallback', async () => {
    llm.served = 'deepseek-chat';
    llm.replies = [JSON.stringify({ kind: 'equation', title: 'x + 9 = 4', a: 1, b: 9, c: 4, unknown: 'x' })];
    const b = await generateBoard({ tutor: 'To solve x + 9 = 4, take 9 away from both sides.' });
    expect(b).toMatchObject({ kind: 'math', model: 'deepseek-chat', fallback: true, parts: 3 });
    expect(anthropicCalls.n).toBe(0);
  });
});

// Owner rule (7 Dec 2026): the board is graphics only. A board that is mostly text is repaired when it can be and otherwise rejected.
describe('graphics only: text boards are repaired or rejected', () => {
  const svg = (inner: string) => ({ kind: 'svg', title: 'Water cycle', rtl: false, svg: `<svg viewBox="0 0 600 360" xmlns="http://www.w3.org/2000/svg">${inner}</svg>` }) as BoardSpec;
  it('a drawing with short labels passes', () => {
    expect(boardTextProblems({ kind: 'svg', title: 'Water cycle', rtl: false, svg: CYCLE } as BoardSpec)).toEqual([]);
  });
  it.each([
    ['steps', { kind: 'steps', title: 'Water cycle', rtl: false, items: ['The sun heats the sea', 'Vapour rises'] }],
    ['table', { kind: 'table', title: 'States', rtl: false, headers: ['a', 'b'], rows: [['1', '2']] }],
    ['timeline', { kind: 'timeline', title: 'History', rtl: false, items: [{ when: '1798', text: 'Expedition' }] }],
    ['dialogue', { kind: 'dialogue', title: 'Talk', rtl: false, lines: [{ speaker: 'A', text: 'Hi' }] }],
  ])('a text board (%s) is rejected', (_k, spec) => {
    expect(boardTextProblems(spec as BoardSpec).join(' ')).toMatch(/graphics only/);
    expect(repairBoardSpec(spec as BoardSpec).problems.length).toBeGreaterThan(0);
  });
  it('an svg that is a paragraph, or many labels, or no drawing at all, is rejected', () => {
    expect(boardTextProblems(svg('<circle r="4"/><text x="10" y="20">Water evaporates from the sea when the sun heats it every day</text>')).join(' ')).toMatch(/labels must be short/);
    expect(boardTextProblems(svg(`<circle r="4"/>${Array.from({ length: 12 }, (_, i) => `<text x="1" y="${i * 20}">w${i}</text>`).join('')}`)).join(' ')).toMatch(/too much text/);
    expect(boardTextProblems(svg('<rect width="600" height="360" fill="#fff"/><text x="10" y="20">Rain</text>')).join(' ')).toMatch(/no drawing/);
    expect(boardTextProblems(svg('<circle r="4"/><foreignObject><p>text</p></foreignObject>')).join(' ')).toMatch(/foreignObject/);
  });
  it('repaired: the note and caption dropped, a long title cut, a picture list keeps its labels only', () => {
    const r = repairBoardSpec({ kind: 'svg', title: 'This is the full water cycle that happens in nature every day', rtl: false, svg: CYCLE, note: 'Water moves around the Earth in a cycle.', caption: 'A summary sentence.' } as BoardSpec);
    expect(r.problems).toEqual([]);
    expect((r.spec as { note?: string }).note).toBeUndefined();
    expect((r.spec as { caption?: string }).caption).toBeUndefined();
    expect(r.spec.title!.split(' ').length).toBe(6);
    const words = repairBoardSpec({ kind: 'list', title: 'Fruit', rtl: false, items: [{ term: 'apple', picture: 'apple', detail: 'a red fruit that grows on trees' }] } as BoardSpec);
    expect(words.problems).toEqual([]);
    expect(words.spec).toMatchObject({ items: [{ term: 'apple', picture: 'apple' }] });
    expect(repairBoardSpec({ kind: 'list', title: 'Rules', rtl: false, items: [{ term: 'Always capitalise names' }] } as BoardSpec).problems.join(' ')).toMatch(/without pictures/);
  });
  it('the board page never shows a note or a caption under the drawing', () => {
    const { html } = renderBoardSpec({ kind: 'svg', title: 'Water cycle', rtl: false, svg: CYCLE, note: 'SUMMARY NOTE', caption: 'SUMMARY CAPTION' } as BoardSpec, plain, { pictures: new Map() });
    expect(html).not.toContain('SUMMARY');
  });
  it('a maths equation is a balance built up in steps (x + 9 = 4 → x = −5), in Arabic too', () => {
    const { html, parts } = renderBoardSpec({ kind: 'math', title: 'س + ٩ = ٤', rtl: true, math: { kind: 'equation', a: 1, b: 9, c: 4, unknown: 'س' } } as BoardSpec, plain, { pictures: new Map() });
    expect(parts).toBe(3);
    expect(steps(html)).toEqual([1, 2, 3]);
    expect(html).toContain('− \u2066٩\u2069'); // the same taken from both sides
    expect(html).toContain('س = \u2066−٥\u2069'); // the answer, worked out by code
    const two = renderBoardSpec({ kind: 'math', title: '2x + 3 = 11', rtl: false, math: { kind: 'equation', a: 2, b: 3, c: 11, unknown: 'x' } } as BoardSpec, plain, { pictures: new Map() });
    expect(two.parts).toBe(3);
    expect(two.html).toContain('x = 4');
    expect(two.html).toContain('÷ 2');
  });
  it('the drawing prompt has the lesson and the tutor\'s reply, and no place for the student\'s words', () => {
    const p = boardDrawPrompt({ tutor: 'لحل المعادلة س + 9 = 4 نطرح 9 من الطرفين.', lesson: 'Lesson: Equations' });
    expect(p).toContain('<tutor_reply>لحل المعادلة س + 9 = 4 نطرح 9 من الطرفين.</tutor_reply>');
    expect(p).toContain('<lesson>Lesson: Equations</lesson>');
    expect(p).toMatch(/DRAW WHAT THE TUTOR'S REPLY EXPLAINS/);
    expect(p).toMatch(/reply with exactly \{"kind":"none"\}/);
    expect(p).not.toMatch(/student_latest_message|<student/);
  });
});

// Problem 3 (7 Dec 2026: the first board item took 6-10 s): the drawing is read while it is written.
describe('the board while it is being written', () => {
  const full = JSON.stringify({ kind: 'svg', title: 'Water cycle', svg: CYCLE });
  it('nothing before the title; the title alone; then each finished part', () => {
    expect(partialBoardSpec('{"kind":"svg","tit')).toBeNull();
    const titled = partialBoardSpec('{"kind":"svg","title":"Water cycle","svg":"<svg view');
    expect(titled?.title).toBe('Water cycle');
    expect(renderBoardSpec(titled!, plain, { pictures: new Map() }).parts).toBe(0);
    const cut = full.indexOf('<g data-step=\\"3\\"');
    const two = partialBoardSpec(full.slice(0, cut + 10))!;
    expect(two.kind).toBe('svg');
    expect(renderBoardSpec(two, plain, { pictures: new Map() }).parts).toBe(2);
    expect(renderBoardSpec(partialBoardSpec(full)!, plain, { pictures: new Map() }).parts).toBe(4);
    // A model that escapes "/" in its JSON ("<\\/g>") streams the same way.
    const slashed = full.replace(/\//g, '\\/');
    const cut2 = slashed.indexOf('<g data-step=\\"3\\"');
    expect(renderBoardSpec(partialBoardSpec(slashed.slice(0, cut2 + 10))!, plain, { pictures: new Map() }).parts).toBe(2);
  });
  it('a picture list grows item by item; a maths shape appears once its numbers are in', () => {
    const list = '{"kind":"list","title":"Fruit","items":[{"term":"apple","picture":"apple"},{"term":"pe';
    expect(partialBoardSpec(list)).toMatchObject({ kind: 'list', items: [{ term: 'apple' }] });
    expect(partialBoardSpec('{"kind":"equation","title":"x + 9 = 4","a":1,"b":9')).toMatchObject({ title: 'x + 9 = 4' });
    expect(partialBoardSpec('{"kind":"equation","title":"x + 9 = 4","a":1,"b":9,"c":4,"unknown":"x"}')).toMatchObject({ kind: 'math' });
  });
  it('generateBoard sends the title, then each part, as one board (same id, higher version)', async () => {
    llm.ready = true; llm.served = 'gemma-4-31b';
    llm.replies = [full];
    const updates: { html: string; parts: number; rev: number }[] = [];
    const b = await generateBoard({ tutor: RAIN, id: 'b1', onUpdate: (u) => updates.push(u) });
    expect(b).toMatchObject({ parts: 4, model: 'gemma-4-31b' });
    expect(updates.map((u) => u.parts)).toEqual([0, 1, 2, 3, 4]);
    expect(updates.every((u) => u.html.includes('<meta name="enara-board-id" content="b1">'))).toBe(true);
    expect(updates.map((u) => u.rev)).toEqual([...updates.map((u) => u.rev)].sort((x, y) => x - y));
    expect(typeof b!.firstMs).toBe('number');
  });
  it('a text board gets one redo; a redo that draws is used, one that is still text gives no board', async () => {
    llm.ready = true;
    llm.replies = [JSON.stringify({ kind: 'steps', title: 'Water cycle', items: ['The sun heats the sea', 'Rain falls'] }), JSON.stringify({ kind: 'svg', title: 'Water cycle', svg: CYCLE })];
    expect(await generateBoard({ tutor: RAIN })).toMatchObject({ kind: 'svg', redo: true });
    llm.replies = [JSON.stringify({ kind: 'steps', title: 'Water cycle', items: ['a b c', 'd e f'] }), JSON.stringify({ kind: 'table', title: 'T', headers: ['a'], rows: [['b']] })];
    expect(await generateBoard({ tutor: RAIN })).toBeNull();
  });
});

// Re-test, 7 Dec 2026 (after PR #281): an empty white box before the first part, an Arabic board shown left to right, and a drawing
// rejected for its layout leaving half a picture on the board.
describe('re-test fixes', () => {
  it('the drawing\'s white background is left out (no empty white box before the first part); other rects stay', () => {
    const { html } = renderBoardSpec({ kind: 'math', title: 'x + 9 = 4', rtl: false, math: { kind: 'equation', a: 1, b: 9, c: 4, unknown: 'x' } } as BoardSpec, plain, { pictures: new Map() });
    expect(html).not.toMatch(/<rect width="600" height="\d+" fill="#ffffff"\/>/);
    expect(dropBackground('<svg viewBox="0 0 600 360"><rect width="600" height="360" fill="#ffffff"/><g data-step="1"><rect x="1" width="50" fill="#ffffff"/></g></svg>'))
      .toBe('<svg viewBox="0 0 600 360"><g data-step="1"><rect x="1" width="50" fill="#ffffff"/></g></svg>');
    expect(dropBackground('<svg viewBox="0 0 600 360"><rect width="600" height="360" fill="#0056D2"/></svg>')).toContain('fill="#0056D2"');
  });
  it('an Arabic board is right to left even without "rtl" (Arabic digits on the balance too)', () => {
    const { html } = renderBoardSpec({ kind: 'math', title: 'حل المعادلة: س + 9 = 4', rtl: false, math: { kind: 'equation', a: 1, b: 9, c: 4, unknown: 'س' } } as BoardSpec, plain, { pictures: new Map() });
    expect(html).toMatch(/<html[^>]*\sdir="rtl"/);
    expect(html).toContain('س = \u2066−٥\u2069');
  });
  it('a drawing with layout flaws only is kept (it is already on the board); a text board is still rejected', async () => {
    llm.ready = true; llm.served = 'gemma-4-31b';
    // A label with a line straight through it, twice (the redo is no better): kept.
    const crossed = '<svg viewBox="0 0 600 360" xmlns="http://www.w3.org/2000/svg"><g data-step="1"><circle cx="100" cy="100" r="30" fill="#fbbf24"/></g>' +
      '<g data-step="2"><text x="300" y="200" font-size="16">Vapour</text><line x1="250" y1="195" x2="380" y2="195" stroke="#0056D2" stroke-width="3"/></g></svg>';
    llm.replies = [JSON.stringify({ kind: 'svg', title: 'Water', svg: crossed }), JSON.stringify({ kind: 'svg', title: 'Water', svg: crossed })];
    const kept = await generateBoard({ tutor: 'Water vapour rises into the sky.' });
    expect(kept).toMatchObject({ kind: 'svg', parts: 2 });
  });
});

// Board safety (owner, 12 Dec 2026): a daily-routines lesson showed a board titled "Smoke Near a Small Nip", drawn from the student's
// misheard words. The board is drawn from the lesson and the tutor's reply, and every version is checked before it is sent.
describe('board safety: what the drawing model sees and what may be shown', () => {
  const ROUTINE = 'Good! In the morning I wake up at seven, then I brush my teeth and eat breakfast.';
  const lesson = 'Lesson: Daily routines\nSubject: English';
  const sun = (label: string, second = 'Breakfast') =>
    '<svg viewBox="0 0 600 360" xmlns="http://www.w3.org/2000/svg"><g data-step="1"><circle cx="100" cy="100" r="30" fill="#fbbf24"/><text x="100" y="170" font-size="16">' + label + '</text></g>' +
    '<g data-step="2"><rect x="300" y="80" width="80" height="60" fill="#0056D2"/><text x="340" y="180" font-size="16">' + second + '</text></g></svg>';
  beforeEach(() => { llm.ready = true; llm.served = 'gemma-4-31b'; llm.replies = []; llm.prompts.length = 0; });

  it('the model is sent the lesson and the tutor\'s reply only', async () => {
    llm.replies = [JSON.stringify({ kind: 'svg', title: 'My morning routine', svg: sun('Wake up') })];
    const b = await generateBoard({ tutor: ROUTINE, lesson });
    expect(b).toMatchObject({ kind: 'svg', parts: 2 });
    expect(llm.prompts[0]).toContain(ROUTINE);
    expect(llm.prompts[0]).toContain('Daily routines');
    expect(llm.prompts[0]).not.toMatch(/student_latest_message|Student:/);
  });
  it('"Smoke Near a Small Nip" in a daily-routines lesson: nothing is sent, no board', async () => {
    llm.replies = [JSON.stringify({ kind: 'svg', title: 'Smoke Near a Small Nip', svg: sun('Smoke', 'Nip') })];
    const updates: { html: string }[] = [];
    expect(await generateBoard({ tutor: ROUTINE, lesson, onUpdate: (u) => updates.push(u) })).toBeNull();
    expect(updates).toEqual([]);
    expect(llm.created + llm.prompts.length).toBeGreaterThan(0); // the model was asked; its drawing was refused
    expect(llm.prompts).toHaveLength(1); // and no second try for an unsafe drawing
  });
  it('an off-lesson title with harmless words is refused too', async () => {
    llm.replies = [JSON.stringify({ kind: 'svg', title: 'Football match tonight', svg: sun('Goal', 'Stadium') })];
    const updates: { html: string }[] = [];
    expect(await generateBoard({ tutor: ROUTINE, lesson, onUpdate: (u) => updates.push(u) })).toBeNull();
    expect(updates).toEqual([]);
  });
  it('an unsafe label in a later part: the board stops at the last part that passed', async () => {
    llm.replies = [JSON.stringify({ kind: 'svg', title: 'My morning routine', svg: sun('Wake up', 'Cigarette') })];
    const updates: { html: string; parts: number }[] = [];
    const b = await generateBoard({ tutor: ROUTINE, lesson, onUpdate: (u) => updates.push(u) });
    expect(updates.length).toBeGreaterThan(0);
    for (const u of updates) expect(u.html).not.toMatch(/Cigarette/i);
    expect(b?.html ?? '').not.toMatch(/Cigarette/i);
    expect(b?.parts).toBe(1);
  });
  it('without a tutor reply there is no drawing and no model call', async () => {
    expect(await generateBoard({ tutor: '   ', lesson })).toBeNull();
    expect(llm.prompts).toHaveLength(0);
  });
});
