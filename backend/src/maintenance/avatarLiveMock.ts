import { randomBytes } from 'crypto';
import { Router, type Request, type Response } from 'express';
import { mockAiOn } from '../saudi/nafs/nafsModel';
import { GatewayError, gatewayConfig, interruptRoom, joinAvatarRoom, startTeacher, stopRoom, type GatewayConfig } from '../services/avatarGateway';
import { LiveGestures } from '../services/liveGestures';
import { LiveSpeech } from '../services/liveSpeech';
import { SentenceSplitter } from '../services/sentenceSplitter';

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
const gateway = { calls: [] as GatewayCall[], mode: 'ok' as 'ok' | 'error' | 'slow', durationS: 0.5 };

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
  if (!sentence) return send(200, { ok: true });
  if (gateway.mode === 'error') return send(500, { error: 'worker down' });
  const answer = () => send(200, { ok: true, seq: raw!.seq, duration_s: gateway.durationS, queue_depth: 0 });
  if (gateway.mode === 'slow') { setTimeout(answer, 2600); return; }
  answer();
});
avatarGatewayMock.get('/calls', (_req: Request, res: Response) => { res.json({ calls: gateway.calls }); });
avatarGatewayMock.post('/mode', (req: Request, res: Response) => {
  const b = (req.body ?? {}) as { mode?: string; duration_s?: number };
  if (b.mode === 'ok' || b.mode === 'error' || b.mode === 'slow') gateway.mode = b.mode;
  if (typeof b.duration_s === 'number' && b.duration_s > 0 && b.duration_s <= 30) gateway.durationS = b.duration_s;
  res.json({ mode: gateway.mode, duration_s: gateway.durationS });
});
avatarGatewayMock.post('/reset', (_req: Request, res: Response) => {
  gateway.calls = []; gateway.mode = 'ok'; gateway.durationS = 0.5;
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
interface LiveState { gw: GatewayConfig; room: string; seq: number; epoch: number }
const live = new Map<string, LiveState>();

export const avatarLiveMock = Router();
avatarLiveMock.use(off);
avatarLiveMock.post('/session', async (req: Request, res: Response) => {
  const gw = gatewayConfig();
  if (!gw) { res.status(503).json({ error: 'AVATAR_GATEWAY_URL is not set in this stack' }); return; }
  const sessionId = String((req.body as { session_id?: string })?.session_id || 'av-e2e-live');
  const room = await joinAvatarRoom(gw);
  live.set(sessionId, { gw, room: room.room, seq: 0, epoch: 0 });
  // As the lesson opens (not at the first reply): the teacher is brought in.
  void startTeacher(gw, room.room).catch(() => undefined);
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
  void startTeacher(s.gw, s.room).catch(() => undefined);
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
