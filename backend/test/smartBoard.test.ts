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
        create: async () => ({
          model: llm.served,
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: llm.replies.shift() ?? '{"kind":"none"}' }],
        }),
      },
    };
  },
}));
vi.mock('../src/services/aiGateway', async (orig) => ({
  ...(await orig<typeof import('../src/services/aiGateway')>()),
  meteredMessage: (_meta: unknown, call: () => Promise<unknown>) => call(),
}));

import { LiveBoard, renderBoardSpec, boardPrompt, type BoardSpec } from '../src/services/smartBoard';
import { generateBoard } from '../src/services/avatarVisuals';

const plain = (svg: string) => svg;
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
    expect(boardPrompt('none')).not.toContain('[b:next]');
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
    expect(await generateBoard({ question: 'How does rain form?' })).toBeNull();
    expect(llm.created).toBe(0);
    expect(anthropicCalls.n).toBe(0);
  });

  it('drawn by Gemma: its parts, the model and the time are reported', async () => {
    llm.replies = [JSON.stringify({ kind: 'steps', title: 'Water cycle', items: ['The sun heats the sea', 'Vapour rises', 'Clouds form', 'Rain falls'] })];
    const b = await generateBoard({ question: 'How does rain form?' });
    expect(b).toMatchObject({ kind: 'steps', parts: 4, model: 'gemma-4-31b', fallback: false });
    expect(typeof b!.ms).toBe('number');
    expect(anthropicCalls.n).toBe(0);
  });

  it('served by the fallback: reported as fallback', async () => {
    llm.served = 'deepseek-chat';
    llm.replies = [JSON.stringify({ kind: 'timeline', title: 'Events', items: [{ when: '1798', text: 'Expedition' }, { when: '1801', text: 'Withdrawal' }] })];
    const b = await generateBoard({ question: 'Timeline please' });
    expect(b).toMatchObject({ kind: 'timeline', model: 'deepseek-chat', fallback: true });
    expect(anthropicCalls.n).toBe(0);
  });
});
