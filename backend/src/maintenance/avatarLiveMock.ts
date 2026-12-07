import { randomBytes } from 'crypto';
import { Router, type Request, type Response } from 'express';
import { mockAiOn } from '../saudi/nafs/nafsModel';
import { GatewayError, gatewayConfig, interruptRoom, joinAvatarRoom, nextTeacherStartAt, startTeacher, stopRoom, teacherState, type GatewayConfig, type TeacherState } from '../services/avatarGateway';
import { LiveGestures } from '../services/liveGestures';
import { LiveSpeech } from '../services/liveSpeech';
import { SentenceSplitter } from '../services/sentenceSplitter';
import { LiveBoard, renderBoardSpec, type BoardSpec } from '../services/smartBoard';

// E2E only (scenario 66, switch avatarLiveTutor): two stand-ins in this same container. Like the other stand-ins they exist only
// with LMS_E2E_MOCK_AI=true AND a local test database (*.local), so they can never run on lms-test. Nothing leaves the stack.
//
// /__e2e/avatar-gateway: the avatar gateway (F; CONTRACT_AVATAR_LIVE_TUTOR.md and F's answers A1-A6): GET /api/join (no token),
//   POST /api/speak ("avs", "avx:stop", or one sentence: bearer required), POST /api/interrupt (bearer required). It records every
//   request (GET /calls; the audio as its byte count and whether it is MP3, never the audio itself; the client's port, to see one
//   kept-alive connection) and can be
//   told to fail (POST /mode {mode: "ok" | "error" | "slow", duration_s}).
//
// /__e2e/avatar-live: the live call's server side with that gateway, built from the SAME parts as avatar.controller.ts: the gateway
//   client (services/avatarGateway.ts), the per-sentence speech with its room path and fallback (services/liveSpeech.ts) and the
//   gesture tags (services/liveGestures.ts). The "model" is a script and each sentence's "TTS" is 0.25 s of silence (PCM for the
//   browser, a stand-in MP3 for the room). POST /session
//   (a room joined, the teacher brought in as the lesson opens), /query-stream, /session/:id/interrupt, /session/:id/avatar-teacher,
//   DELETE /session/:id ("avx:stop").

// ---------------------------------------------------------------------------------------------------------------------
// The gateway stand-in.
interface GatewayCall { at: number; method: string; path: string; auth: 'ok' | 'missing' | 'wrong'; body: Record<string, unknown> | null; status: number; port: number | null }
const gateway = { calls: [] as GatewayCall[], mode: 'ok' as 'ok' | 'error' | 'slow', avs: 'ok' as 'ok' | 'busy' | 'limited', durationS: 0.5 };

const off = (_req: Request, res: Response, next: () => void) => {
  if (!mockAiOn()) { res.status(404).end(); return; }
  next();
};

function audioInfo(b64: unknown): { bytes: number; mp3: boolean } {
  const buf = Buffer.from(typeof b64 === 'string' ? b64 : '', 'base64');
  const mp3 = buf.length >= 3 && (buf.subarray(0, 3).toString() === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0));
  return { bytes: buf.length, mp3 };
}

export const avatarGatewayMock = Router();
avatarGatewayMock.use(off);
avatarGatewayMock.all('/api/:op', (req: Request, res: Response) => {
  const expected = (process.env.AVATAR_FACTORY_TOKEN ?? '').trim();
  const header = req.headers.authorization;
  const auth: GatewayCall['auth'] = !header ? 'missing' : expected && header === `Bearer ${expected}` ? 'ok' : 'wrong';
  const raw = (req.body && typeof req.body === 'object' ? req.body : null) as Record<string, unknown> | null;
  const body = raw && 'audio_b64' in raw ? { ...Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'audio_b64')), audio: audioInfo(raw.audio_b64) } : raw;
  const call: GatewayCall = { at: Date.now(), method: req.method, path: `/api/${req.params.op}`, auth, body, status: 200, port: req.socket.remotePort ?? null };
  gateway.calls.push(call);
  const send = (status: number, json: unknown) => { call.status = status; res.status(status).json(json); };
  if (req.params.op === 'join' && req.method === 'GET') return send(200, { url: 'wss://live.e2e.invalid', room: `av-${randomBytes(6).toString('hex')}`, token: 'e2e-viewer-token' });
  if (req.method !== 'POST') return send(405, {});
  const sentence = req.params.op === 'speak' && raw && 'seq' in raw;
  if ((sentence || req.params.op === 'interrupt') && auth !== 'ok') return send(401, { error: 'unauthorized' });
  if (req.params.op === 'interrupt') return send(200, { ok: true });
  if (req.params.op !== 'speak') return send(404, {});
  if (!sentence && raw?.clip === 'avs' && gateway.avs === 'busy') return send(503, { error: 'all 3 teachers are busy' });
  if (!sentence && raw?.clip === 'avs' && gateway.avs === 'limited') return send(429, { error: 'too many starts for this room' });
  if (!sentence) return send(200, { ok: true });
  if (gateway.mode === 'error') return send(500, { error: 'worker down' });
  const answer = () => send(200, { ok: true, seq: raw!.seq, duration_s: gateway.durationS, queue_depth: 0 });
  if (gateway.mode === 'slow') { setTimeout(answer, 2600); return; }
  answer();
});
avatarGatewayMock.get('/calls', (_req: Request, res: Response) => { res.json({ calls: gateway.calls }); });
avatarGatewayMock.post('/mode', (req: Request, res: Response) => {
  const b = (req.body ?? {}) as { mode?: string; duration_s?: number; avs?: string };
  if (b.mode === 'ok' || b.mode === 'error' || b.mode === 'slow') gateway.mode = b.mode;
  if (b.avs === 'ok' || b.avs === 'busy' || b.avs === 'limited') gateway.avs = b.avs;
  if (typeof b.duration_s === 'number' && b.duration_s > 0 && b.duration_s <= 30) gateway.durationS = b.duration_s;
  res.json({ mode: gateway.mode, avs: gateway.avs, duration_s: gateway.durationS });
});
avatarGatewayMock.post('/reset', (_req: Request, res: Response) => {
  gateway.calls = []; gateway.mode = 'ok'; gateway.avs = 'ok'; gateway.durationS = 0.5;
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------------------------------------------------
// The live call stand-in.
const SCRIPTS: Record<'opening' | 'en' | 'ar' | 'long' | 'short', string[]> = {
  opening: ['[g:explain] Hello! Today we learn how plants make their food. [g:ask] Are you ready?'],
  en: ['[g:point] Look at the picture of the leaf', ' on the screen. [g:count] First, the roots take in water. [g:co', 'unt] Second, the leaves take in sunlight. [g:a', 'sk] What do plants make?'],
  ar: ['[g:pr', 'aise] أحسنت، سؤالك ممتاز جدًا. ', '[g:count] أولًا تمتص الجذور الماء، ثانيًا تمتص الأوراق ضوء الشمس. [g:', 'ask] ماذا تصنع النباتات؟'],
  long: ['[g:explain] Photosynthesis happens in the leaves. ', '[g:explain] Light gives the plant energy. ', '[g:explain] Water comes up from the roots. ', '[g:explain] Air goes in through tiny holes. ', '[g:ask] Can you tell me one of them?'],
  short: ['[g:encourage] Good question, let us look again.'],
};
const SILENCE_BYTES = 8000; // 0.25 s, 16 kHz 16-bit mono PCM
// The room's "MP3" (an ID3 tag and padding; the stand-in gateway only checks the format): 1000 bytes = 0.25 s at 32 kbps.
const FAKE_MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(997)]);
interface LiveState { gw: GatewayConfig; room: string; seq: number; epoch: number; starts: number; startedAt: number; teacher?: TeacherState }
// The teacher start, as the live call does it (avatar.controller.ts bringTeacher): its outcome kept for the retry rule.
const bringTeacher = async (s: LiveState) => {
  let error: unknown;
  try { await startTeacher(s.gw, s.room); } catch (e) { error = e ?? new Error('start failed'); }
  s.teacher = teacherState(error);
  if (s.teacher !== 'ok') console.warn('[e2e avatar] teacher', s.teacher);
};
const live = new Map<string, LiveState>();

export const avatarLiveMock = Router();
avatarLiveMock.use(off);
avatarLiveMock.post('/session', async (req: Request, res: Response) => {
  const gw = gatewayConfig();
  if (!gw) { res.status(503).json({ error: 'AVATAR_GATEWAY_URL is not set in this stack' }); return; }
  const sessionId = String((req.body as { session_id?: string })?.session_id || 'av-e2e-live');
  const room = await joinAvatarRoom(gw);
  const state: LiveState = { gw, room: room.room, seq: 0, epoch: 0, starts: 1, startedAt: Date.now() };
  live.set(sessionId, state);
  // As the lesson opens (not at the first reply): the teacher is brought in.
  void bringTeacher(state);
  res.json({ session_id: sessionId, provider: 'video', speech: 'server', fallback_reason: null, pronunciation: false, avatar_room: { url: room.url, token: room.token } });
});
avatarLiveMock.post('/session/:id/interrupt', async (req: Request, res: Response) => {
  const s = live.get(String(req.params.id));
  if (s) { s.epoch++; await interruptRoom(s.gw, s.room).catch(() => undefined); }
  res.status(204).end();
});
avatarLiveMock.post('/session/:id/avatar-teacher', async (req: Request, res: Response) => {
  const s = live.get(String(req.params.id));
  if (!s) { res.status(404).end(); return; }
  // The same rule as the live call: 60 s after the last start (10 minutes after a 429), at most TEACHER_MAX_STARTS a call.
  const next = nextTeacherStartAt({ at: s.startedAt, state: s.teacher, starts: s.starts });
  if (next === null || Date.now() < next) { res.status(429).end(); return; }
  s.starts++; s.startedAt = Date.now();
  void bringTeacher(s);
  res.status(204).end();
});
avatarLiveMock.delete('/session/:id', async (req: Request, res: Response) => {
  const s = live.get(String(req.params.id));
  live.delete(String(req.params.id));
  if (s) await stopRoom(s.gw, s.room).catch(() => undefined);
  res.status(204).end();
});
avatarLiveMock.post('/query-stream', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { session_id?: string; kind?: string; avatar?: boolean; messages?: { role?: string; content?: string }[] };
  const last = [...(Array.isArray(body.messages) ? body.messages : [])].reverse().find((m) => m?.role === 'user')?.content ?? '';
  const script = body.kind === 'opening' ? SCRIPTS.opening : /[؀-ۿ]/.test(last) ? SCRIPTS.ar : /photosynthesis/i.test(last) ? SCRIPTS.long : /plants/i.test(last) ? SCRIPTS.en : SCRIPTS.short;
  const state = live.get(String(body.session_id || 'av-e2e-live'));
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Enara-Speech', 'inline');
  res.flushHeaders();
  let closed = false;
  const epoch = state?.epoch ?? 0;
  const gestures = new LiveGestures(body.kind === 'turn' || !body.kind ? last : '');
  const speech = new LiveSpeech({
    write: (line) => res.write(JSON.stringify(line) + '\n'),
    closed: () => closed,
    synthesize: async (_sentence, format) => new ReadableStream<Uint8Array>({
      start(c) {
        if (format === 'mp3') c.enqueue(new Uint8Array(FAKE_MP3));
        else { c.enqueue(new Uint8Array(SILENCE_BYTES / 2)); c.enqueue(new Uint8Array(SILENCE_BYTES / 2)); }
        c.close();
      },
    }),
    gesture: (written) => gestures.next(written),
    avatar: body.avatar === true && state
      ? { gw: state.gw, room: state.room, nextSeq: async () => (state.epoch === epoch ? state.seq++ : null), onFallback: (info: { reason: GatewayError['reason'] | 'error' }) => console.warn('[e2e avatar] fallback', info.reason) }
      : null,
  });
  res.on('close', () => { closed = true; speech.wake(); });
  const splitter = new SentenceSplitter();
  async function* model() { for (const piece of script) { await new Promise((r) => setTimeout(r, 30)); yield piece; } }
  for await (const text of gestures.wrap(model())) {
    res.write(JSON.stringify({ content: text }) + '\n');
    for (const sentence of splitter.push(text)) speech.say(sentence);
  }
  for (const sentence of splitter.flush()) speech.say(sentence);
  await speech.end();
  res.end();
});

// ---------------------------------------------------------------------------------------------------------------------
// smartScreen (scenario 67): the board's reply stream, with the graphics generator mocked. The tutor's board tags, their removal
// and each sentence's reveal are the REAL ones (services/smartBoard.ts LiveBoard, services/liveSpeech.ts); the drawing is a fixed
// spec rendered by the REAL board page (renderBoardSpec) instead of the tutor model. POST /board-stream answers like /query-stream
// (ENARA's own voice, inline audio); GET /board-artifact is the session's drawing (as GET /api/avatar/artifact/:id).
// plants: the tutor writes NO board tags (as the real model did on 7 Dec 2026); the board still counts up 1, 2, 3 with the sentences
// after the first, and arrives on the reply stream ({"boardPage"}: the title, then 2 parts, one board id) like the real streamed
// drawing; the last version (all 3 parts) comes through the polling, as after a reply.
const PLANT_SVG = '<svg viewBox="0 0 600 300" width="100%" xmlns="http://www.w3.org/2000/svg"><rect width="600" height="300" fill="#ffffff"/>' +
  '<g data-step="1"><circle cx="90" cy="70" r="36" fill="#fbbf24"/><text x="90" y="135" font-size="16" text-anchor="middle">Sunlight</text></g>' +
  '<g data-step="2"><path d="M300 260 L300 150" stroke="#15803d" stroke-width="6"/><text x="300" y="285" font-size="16" text-anchor="middle">Water</text></g>' +
  '<g data-step="3"><ellipse cx="300" cy="130" rx="60" ry="26" fill="#22c55e"/><text x="470" y="130" font-size="16" text-anchor="middle">Sugar made</text></g></svg>';
const plantPage = (upto: number, rev: number) => renderBoardSpec(
  { kind: 'svg', title: 'How plants make food', rtl: false, svg: upto ? PLANT_SVG.replace(/<g data-step="(\d)">[\s\S]*?<\/g>/g, (g, n) => (Number(n) <= upto ? g : '')) : '<svg viewBox="0 0 600 300" xmlns="http://www.w3.org/2000/svg"></svg>' } as BoardSpec,
  (svg) => svg, { pictures: new Map(), id: 'plants-1', rev }).html;
const BOARD_SCRIPTS: Record<'en' | 'ar' | 'answer' | 'opening' | 'plants', { text: string[]; spec?: BoardSpec; streamed?: boolean }> = {
  plants: {
    streamed: true,
    text: ['Plants make their own food and I will draw it for you. ', 'First, the leaves catch the sunlight. ', 'Then the roots bring up the water. ', 'Now the leaf makes sugar from them. ', 'What does the plant need first?'],
  },
  opening: { text: ['Hello! Today we learn about the world around us. ', 'What would you like to see?'] },
  en: {
    spec: { kind: 'steps', title: 'The water cycle', rtl: false, items: ['The sun heats the sea', 'Water vapour rises', 'Vapour cools into clouds', 'Rain falls back down'] } as BoardSpec,
    text: ['Good question, let me draw it for you. ', '[b:next] First, the sun heats the water in the sea. ', '[b:next] The water ', 'turns into vapour and rises. ', '[b:next] High up, the vapour cools into clouds. ', '[b:next] Then the rain falls back down. ', 'Can you tell me the first step?'],
  },
  ar: {
    spec: { kind: 'timeline', title: 'الحملة الفرنسية على مصر', rtl: true, items: [{ when: '١٧٩٨', text: 'وصول الحملة إلى الإسكندرية' }, { when: '١٧٩٩', text: 'عودة نابليون إلى فرنسا' }, { when: '١٨٠١', text: 'خروج الحملة من مصر' }] } as BoardSpec,
    text: ['سؤال جميل، سأرسم لك خطًّا زمنيًّا. ', '[b:next] في عام ١٧٩٨ وصلت الحملة الفرنسية إلى الإسكندرية. ', 'انظر إلى السبورة لترى العام التالي. ', '[b:next] ثم خرجت الحملة من مصر عام ١٨٠١. ', 'ما العام الذي وصلت فيه الحملة؟'],
  },
  answer: { text: ['Well done, that is right! ', 'The sun heats the water first.'] },
};
let boardHtml: string | null = null;
avatarLiveMock.get('/board-artifact', (_req: Request, res: Response) => { res.json({ html: boardHtml }); });
avatarLiveMock.post('/board-reset', (_req: Request, res: Response) => { boardHtml = null; res.status(204).end(); });
avatarLiveMock.post('/board-stream', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { kind?: string; messages?: { role?: string; content?: string }[] };
  const last = [...(Array.isArray(body.messages) ? body.messages : [])].reverse().find((m) => m?.role === 'user')?.content ?? '';
  const script = body.kind === 'opening' ? BOARD_SCRIPTS.opening : /[؀-ۿ]/.test(last) ? BOARD_SCRIPTS.ar : /plant/i.test(last) ? BOARD_SCRIPTS.plants : /rain|water/i.test(last) ? BOARD_SCRIPTS.en : BOARD_SCRIPTS.answer;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Enara-Speech', 'inline');
  res.flushHeaders();
  let closed = false;
  if (script.spec) {
    // The generator, mocked: the drawing is ready at once; the board's polling picks it up while the first sentence plays.
    boardHtml = renderBoardSpec(script.spec, (svg) => svg, { pictures: new Map() }).html;
    res.write(JSON.stringify({ visual: 'drawing' }) + '\n');
  }
  if (script.streamed) {
    // The streamed drawing: the title at once, then the parts as they are written (the real generator's {"boardPage"} lines).
    res.write(JSON.stringify({ visual: 'drawing' }) + '\n');
    // On the reply: the title, then 2 parts; the whole drawing (version 3) only through the polling, so it reaches the board's
    // frame as a newer version of the drawing already there.
    boardHtml = plantPage(3, 3);
    for (const [upto, rev] of [[0, 1], [2, 2]]) res.write(JSON.stringify({ boardPage: plantPage(upto, rev), boardRev: rev }) + '\n');
  }
  const board = new LiveBoard();
  let n = 0;
  const speech = new LiveSpeech({
    write: (line) => res.write(JSON.stringify(line) + '\n'),
    closed: () => closed,
    // The first sentence of a drawn reply plays 4 s (the board's page arrives meanwhile), the others 1.5 s: 16 kHz 16-bit mono.
    synthesize: async () => {
      const seconds = (script.spec || script.streamed) && n++ === 0 ? 4 : 1.5;
      // In 0.1 s chunks: the browser paces a sentence by the audio it has already sent, so the next sentence starts on time.
      return new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < Math.round(seconds * 10); i++) c.enqueue(new Uint8Array(3200)); c.close(); } });
    },
    board: (written) => board.next(written),
    avatar: null,
  });
  res.on('close', () => { closed = true; speech.wake(); });
  const splitter = new SentenceSplitter();
  async function* model() { for (const piece of script.text) { await new Promise((r) => setTimeout(r, 30)); yield piece; } }
  for await (const text of board.wrap(model())) {
    res.write(JSON.stringify({ content: text }) + '\n');
    for (const sentence of splitter.push(text)) speech.say(sentence);
  }
  for (const sentence of splitter.flush()) speech.say(sentence);
  await speech.end();
  res.end();
});
