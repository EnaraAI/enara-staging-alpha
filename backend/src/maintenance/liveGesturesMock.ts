import { Router, type Request, type Response } from 'express';
import { mockAiOn } from '../saudi/nafs/nafsModel';
import { LiveGestures } from '../services/liveGestures';
import { SentenceSplitter } from '../services/sentenceSplitter';
import { stripMarkdownForSpeech } from '../services/speechText';

// E2E only (scenario 65, switch avatarGestures): a stand-in for the live call's reply stream at /__e2e/live-gestures/query-stream.
// It exists only with LMS_E2E_MOCK_AI=true AND a local test database (*.local), like the other stand-ins, so it can never run on
// lms-test. This stack has no tutor model and no voice, so a scripted "model" writes [g:NAME] tags cut mid-way across chunks
// (plus an unknown tag and a missing one), and the reply goes through the SAME code as the live call
// (avatar.controller.ts streamAvatarAnswer, inline speech): LiveGestures.wrap removes the tags from the model stream, the text
// is sent as {content}, SentenceSplitter cuts the sentences, each is sent as {say, s, gesture} with 0.1 s of silence as its
// audio, then {said}. The browser's real live call code shows and speaks it.

const SCRIPTS: Record<'opening' | 'nudge' | 'en' | 'ar', string[]> = {
  opening: ['[g:expl', 'ain] Hello! Today we learn how plants make their food. [', 'g:ask] Are you ready to start?'],
  nudge: ['[g:encou', 'rage] Take your time, you can do this.'],
  en: ['[g:point] Look at the picture of the leaf', ' on the screen. [g:cou', 'nt] First, the roots take in water. [g:co', 'unt] Second, the leaves take in sunlight. [g:pr',
    'aise] Well done for asking such a good question! [g:dan', 'ce] Plants also need air. They make sugar from all three. [g:a', 'sk] What do plants make?'],
  ar: ['[g:pr', 'aise] أحسنت، سؤالك ممتاز جدًا. ', '[g:count] أولًا تمتص الجذور الماء، ثانيًا تمتص الأوراق ضوء الشمس. [g:e', 'ncourage] لا بأس إن بدا ذلك صعبًا، حاول مرة أخرى. [g:', 'ask] ماذا تصنع النباتات؟'],
};
const SILENCE = Buffer.alloc(3200).toString('base64'); // 0.1 s, 16 kHz 16-bit mono PCM

const router = Router();
router.use((_req: Request, res: Response, next) => {
  if (!mockAiOn()) { res.status(404).end(); return; }
  next();
});
router.post('/query-stream', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { kind?: string; messages?: { role?: string; content?: string }[] };
  const last = [...(Array.isArray(body.messages) ? body.messages : [])].reverse().find((m) => m?.role === 'user')?.content ?? '';
  const script = body.kind === 'opening' ? SCRIPTS.opening : body.kind === 'nudge' ? SCRIPTS.nudge : /[؀-ۿ]/.test(last) ? SCRIPTS.ar : SCRIPTS.en;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Enara-Speech', 'inline');
  res.flushHeaders();
  const gestures = new LiveGestures(body.kind === 'turn' || !body.kind ? last : '');
  const splitter = new SentenceSplitter();
  let n = 0;
  const sayInline = (written: string) => {
    const sentence = stripMarkdownForSpeech(written);
    if (!sentence) return;
    const gesture = gestures.next(written);
    const s = n++;
    res.write(JSON.stringify({ say: sentence, s, gesture }) + '\n');
    res.write(JSON.stringify({ audio: SILENCE, s }) + '\n');
    res.write(JSON.stringify({ said: s }) + '\n');
  };
  async function* model() { for (const piece of script) { await new Promise((r) => setTimeout(r, 30)); yield piece; } }
  for await (const text of gestures.wrap(model())) {
    res.write(JSON.stringify({ content: text }) + '\n');
    for (const sentence of splitter.push(text)) sayInline(sentence);
  }
  for (const sentence of splitter.flush()) sayInline(sentence);
  res.end();
});

export default router;
