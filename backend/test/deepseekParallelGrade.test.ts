// liveParallelGrade (latency fix Part 1, owner 9 Dec 2026): in the live call the grading call runs at the same time as the streamed
// reply instead of before it. The model's own hidden line is the record; the grade fills in when the line is missing, stops a
// later sentence that gives the answer away, and a disagreement is logged.
import { describe, expect, it } from 'vitest';
import { gradedReply, type ChatCall } from '../src/services/deepseekTutor';

const parts = { gradeFirst: true, answerCheck: true, examples: false, replyChecks: true, tuning: true, fast: true, parallel: true };
const sys = 'HIDDEN GRADING LINE (every reply, any subject): [[assess';
const msgs = [{ role: 'assistant' as const, content: 'What gas do plants give out?' }, { role: 'user' as const, content: 'carbon dioxide' }];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const u = { input_tokens: 1, output_tokens: 1 };

function fake(opts: { gradeMs: number; grade: string; reply: string[]; everyMs?: number }) {
  const log: { kind: 'grade' | 'reply'; start: number; end?: number }[] = [];
  const call: ChatCall = async (q) => {
    const e: { kind: 'grade' | 'reply'; start: number; end?: number } = { kind: q.json ? 'grade' : 'reply', start: Date.now() };
    log.push(e);
    if (q.json) { await sleep(opts.gradeMs); e.end = Date.now(); return { text: opts.grade, finish: 'end_turn', usage: u }; }
    for (const d of opts.reply) { await sleep(opts.everyMs ?? 10); if (q.onDelta!(d) === false) break; }
    e.end = Date.now();
    return { text: '', finish: 'end_turn', usage: u };
  };
  return { call, log };
}

describe('liveParallelGrade', () => {
  it('the reply starts at once, alongside the grading call; its own hidden line goes first, before the grade is back', async () => {
    const f = fake({ gradeMs: 300, grade: '{"verdict":"INCORRECT","relevance":"ACTIVE_ITEM","next":"SAME_ITEM","expected":"oxygen"}', reply: ['[[assess verdict=INCORRECT relevance=ACTIVE_ITEM next=SAME_ITEM]]\n', 'Not quite. ', 'That gas goes in. ', 'Which gas comes out?'] });
    const out: { t: number; text: string }[] = [];
    const t0 = Date.now();
    const r = await gradedReply({ system: sys, messages: msgs, maxTokens: 300, parts, call: f.call, onText: (text) => out.push({ t: Date.now(), text }) });
    const [g, rep] = [f.log.find((x) => x.kind === 'grade')!, f.log.find((x) => x.kind === 'reply')!];
    expect(Math.abs(rep.start - g.start)).toBeLessThan(50); // at the same time, not one after the other
    expect(out[0].text).toBe('[[assess verdict=INCORRECT relevance=ACTIVE_ITEM next=SAME_ITEM]]\n');
    expect(out[1].text).toBe('Not quite. ');
    expect(out[1].t - t0).toBeLessThan(200); // the first sentence long before the grade (300 ms)
    expect(r.text).toBe('[[assess verdict=INCORRECT relevance=ACTIVE_ITEM next=SAME_ITEM]]\nNot quite. That gas goes in. Which gas comes out?');
    expect(r.meta.timings).toMatchObject({ parallel: true, ownLine: true, gradeDisagree: false });
    expect(r.meta.grade?.verdict).toBe('INCORRECT');
  });

  it('the reply has no hidden line: its sentences wait for the grade, whose line goes first (today\'s speed, never no record)', async () => {
    const f = fake({ gradeMs: 150, grade: '{"verdict":"CORRECT","relevance":"ACTIVE_ITEM","next":"NEW_ITEM"}', reply: ['Yes, well done. ', 'Next: what do roots take in?'] });
    const out: { t: number; text: string }[] = [];
    const t0 = Date.now();
    const r = await gradedReply({ system: sys, messages: msgs, maxTokens: 300, parts, call: f.call, onText: (text) => out.push({ t: Date.now(), text }) });
    expect(out[0].text).toBe('[[assess verdict=CORRECT relevance=ACTIVE_ITEM next=NEW_ITEM]]\n');
    expect(out[1].t - t0).toBeGreaterThanOrEqual(140);
    expect(out.slice(1).map((x) => x.text).join('')).toBe('Yes, well done. Next: what do roots take in?');
    expect(r.meta.timings.ownLine).toBeUndefined();
  });

  it('a sentence after the grade is back that gives the expected answer away ends the reply with "try again"; a disagreement is logged', async () => {
    const f = fake({ gradeMs: 20, everyMs: 40, grade: '{"verdict":"INCORRECT","relevance":"ACTIVE_ITEM","next":"SAME_ITEM","expected":"oxygen"}', reply: ['[[assess verdict=CORRECT relevance=ACTIVE_ITEM next=SAME_ITEM]]', 'Hmm. ', 'Plants give out oxygen. ', 'Bye.'] });
    const out: string[] = [];
    const r = await gradedReply({ system: sys, messages: msgs, maxTokens: 300, parts, call: f.call, onText: (t) => out.push(t) });
    expect(out.join('')).not.toMatch(/oxygen/);
    expect(out.join('')).toMatch(/Try the same task again\./);
    expect(r.meta.timings).toMatchObject({ cut: true, gradeDisagree: true });
  });

  it('a question needs no grading call; the grading call failing still leaves the reply and its own line', async () => {
    let grades = 0;
    const call: ChatCall = async (q) => {
      if (q.json) { grades++; throw new Error('grade down'); }
      for (const d of ['[[assess verdict=NOT_EVALUATED relevance=NO_ACTIVE_ITEM next=SAME_ITEM]] ', 'Good question. ', 'Try again: which gas?']) q.onDelta!(d);
      return { text: '', finish: 'end_turn', usage: u };
    };
    const q1 = await gradedReply({ system: sys, messages: [msgs[0], { role: 'user', content: 'what does give out mean?' }], maxTokens: 300, parts, call, onText: () => undefined });
    expect(grades).toBe(0);
    expect(q1.meta.timings.skippedGrade).toBe(true);
    const q2 = await gradedReply({ system: sys, messages: msgs, maxTokens: 300, parts, call, onText: () => undefined });
    expect(grades).toBe(1);
    expect(q2.text).toBe('[[assess verdict=NOT_EVALUATED relevance=NO_ACTIVE_ITEM next=SAME_ITEM]]\nGood question. Try again: which gas?');
  });

  it('without parallel (the text chat), grade-first as before: the reply call starts after the grade', async () => {
    const f = fake({ gradeMs: 100, grade: '{"verdict":"INCORRECT","relevance":"ACTIVE_ITEM","next":"SAME_ITEM"}', reply: ['Not quite. '] });
    await gradedReply({ system: sys, messages: msgs, maxTokens: 300, parts: { ...parts, parallel: false }, call: f.call, onText: () => undefined });
    expect(f.log.find((x) => x.kind === 'reply')!.start).toBeGreaterThanOrEqual(f.log.find((x) => x.kind === 'grade')!.end!);
  });
});

describe('liveParallelGrade: end-to-end streaming of a rewritten reply', () => {
  it('a first sentence that fails the opening check is rewritten STREAMED: its first sentence goes out before the rewrite ends, without waiting for the grade', async () => {
    const out: { t: number; text: string }[] = [];
    let replies = 0;
    const call: ChatCall = async (q) => {
      if (q.json) { await sleep(400); return { text: '{"verdict":"INCORRECT","relevance":"ACTIVE_ITEM","next":"SAME_ITEM","expected":"oxygen"}', finish: 'end_turn', usage: u }; }
      replies++;
      const pieces = replies === 1 ? ['[[assess verdict=INCORRECT relevance=ACTIVE_ITEM next=SAME_ITEM]] ', 'V = πr²h. ', 'More.'] : ['Not quite. ', 'Which gas ', 'comes out? ', 'Think of the leaf.'];
      for (const d of pieces) { await sleep(60); if (q.onDelta!(d) === false) break; }
      return { text: '', finish: 'end_turn', usage: u };
    };
    const t0 = Date.now();
    const r = await gradedReply({ system: 'NOT IN THE COURSE MATERIALS ... HIDDEN GRADING LINE (every reply, any subject): [[assess', messages: [{ role: 'user', content: 'how do i find the volume of a cylinder?' }], maxTokens: 300, parts, call, onText: (text) => out.push({ t: Date.now() - t0, text }) });
    expect(replies).toBe(2);
    expect(out[0].text).toMatch(/^\[\[assess/);
    const first = out.find((x) => x.text === 'Not quite. ')!;
    expect(first.t).toBeLessThan(400); // before the grade (400 ms) and before the rewrite ended
    expect(out.map((x) => x.text).join('')).not.toMatch(/πr²h/);
    expect(r.meta.regenerated.length).toBeGreaterThan(0);
  });

  it('the rewrite still stops at a sentence that gives the expected answer away', async () => {
    let replies = 0;
    const call: ChatCall = async (q) => {
      if (q.json) return { text: '{"verdict":"INCORRECT","relevance":"ACTIVE_ITEM","next":"SAME_ITEM","expected":"oxygen"}', finish: 'end_turn', usage: u };
      replies++;
      const pieces = replies === 1 ? ['V = πr²h. '] : ['Not quite. ', 'Plants give out oxygen. ', 'Bye.'];
      for (const d of pieces) { await sleep(30); if (q.onDelta!(d) === false) break; }
      return { text: '', finish: 'end_turn', usage: u };
    };
    const out: string[] = [];
    await gradedReply({ system: 'NOT IN THE COURSE MATERIALS ... HIDDEN GRADING LINE (every reply, any subject): [[assess', messages: [msgs[0], { role: 'user', content: 'carbon dioxide' }], maxTokens: 300, parts, call, onText: (t) => out.push(t) });
    expect(out.join('')).not.toMatch(/oxygen/);
    expect(out.join('')).toMatch(/Not quite\. +Try the same task again\./);
  });
});
