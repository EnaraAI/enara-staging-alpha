// fushaTashkeel (owner, 6 Dec 2026): when the tutor speaks formal Arabic (fusha), the text sent to the voice is fully diacritised.
// What the learner reads (the call's text lines, the captions, the stored reply) is shown without tashkeel, except in kids mode.
// The prompt asks the model for the tashkeel; a sentence with under half of its vowels marked is logged and still spoken.
// Egyptian and English turns are unchanged. Switch off: today's call.
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { displayArabic, lowTashkeel, stripTashkeel, tashkeelCoverage, TASHKEEL_LINE } from '../src/services/tashkeel';
import { numberWords, speakFushaNumbers } from '../src/services/fushaNumbers';

const FULL = 'تَتَبَخَّرُ الْمِيَاهُ مِنَ الْبِحَارِ بِفِعْلِ حَرَارَةِ الشَّمْسِ.';
const BARE = 'تتبخر المياه من البحار بفعل حرارة الشمس.';

describe('tashkeel helpers', () => {
  it('displayArabic: the tashkeel removed for reading, kept in kids mode; letters, tatweel, punctuation and English untouched', () => {
    expect(stripTashkeel(FULL)).toBe(BARE);
    expect(displayArabic(FULL)).toBe(BARE);
    expect(displayArabic(FULL, { kids: true })).toBe(FULL);
    expect(displayArabic('Plants need water, ٣ أشياء: مـاء.')).toBe('Plants need water, ٣ أشياء: مـاء.');
    expect(displayArabic('ذٰلِكَ كِتَابٌ')).toBe('ذلك كتاب');
  });

  it('coverage: a fully vowelled sentence is near 1 (alif, long vowels and the sun-letter lam need no mark), a bare one 0', () => {
    expect(tashkeelCoverage(FULL).coverage).toBeGreaterThan(0.9);
    expect(tashkeelCoverage('هَلْ تَعْرِفُ مَا هِيَ الدَّوْرَةُ الْمَائِيَّةُ؟').coverage).toBeGreaterThan(0.9);
    expect(tashkeelCoverage(BARE).coverage).toBe(0);
    expect(tashkeelCoverage('Plants need water.')).toEqual({ coverage: 1, letters: 0 });
  });

  it('the guard: under 50% is low; very short pieces and English never are', () => {
    expect(lowTashkeel(FULL).low).toBe(false);
    expect(lowTashkeel(BARE).low).toBe(true);
    expect(lowTashkeel('تَتَبخر المياه مِن البحار بفعل حرارة الشمس.').low).toBe(true); // a few marks only
    expect(lowTashkeel('نعم').low).toBe(false);
    expect(lowTashkeel('What else do they need?').low).toBe(false);
  });

  it('the prompt line asks for full tashkeel with case endings and keeps the tags', () => {
    expect(TASHKEEL_LINE).toMatch(/FULL tashkeel/);
    expect(TASHKEEL_LINE).toMatch(/case ending/);
    expect(TASHKEEL_LINE).toMatch(/\[g:\.\.\.\] and \[b:\.\.\.\]/);
  });
});

describe('fusha numbers for the voice (speakFushaNumbers)', () => {
  it('whole numbers: fully vowelled, in the case asked (nominative by default)', () => {
    expect(numberWords(0)).toBe('صِفْرٌ');
    expect(numberWords(2)).toBe('اثْنَانِ');
    expect(numberWords(2, 'gen')).toBe('اثْنَيْنِ');
    expect(numberWords(7, 'acc')).toBe('سَبْعَةً');
    expect(numberWords(1, 'acc')).toBe('وَاحِدًا');
    expect(numberWords(12)).toBe('اثْنَا عَشَرَ');
    expect(numberWords(12, 'acc')).toBe('اثْنَيْ عَشَرَ');
    expect(numberWords(15, 'gen')).toBe('خَمْسَةَ عَشَرَ');
    expect(numberWords(20, 'gen')).toBe('عِشْرِينَ');
    expect(numberWords(60, 'acc')).toBe('سِتِّينَ');
    expect(numberWords(365)).toBe('ثَلَاثُمِئَةٍ وَخَمْسَةٌ وَسِتُّونَ');
    expect(numberWords(365, 'gen')).toBe('ثَلَاثِمِئَةٍ وَخَمْسَةٍ وَسِتِّينَ');
    expect(numberWords(200, 'acc')).toBe('مِئَتَيْنِ');
    expect(numberWords(800)).toBe('ثَمَانِمِئَةٍ');
    expect(numberWords(1000)).toBe('أَلْفٌ');
    expect(numberWords(3000)).toBe('ثَلَاثَةُ آلَافٍ');
    expect(numberWords(11000)).toBe('أَحَدَ عَشَرَ أَلْفًا');
    expect(numberWords(300000)).toBe('ثَلَاثُمِئَةِ أَلْفٍ');
    expect(numberWords(2026)).toBe('أَلْفَانِ وَسِتَّةٌ وَعِشْرُونَ');
    expect(numberWords(2_500_000)).toBe('مِلْيُونَانِ وَخَمْسُمِئَةِ أَلْفٍ');
  });

  it('sentences: digits and + − × ÷ = % as words, the maths cases after each operator, the rest untouched', () => {
    expect(speakFushaNumbers('كُلَّ 365 يَوْمًا.')).toBe('كُلَّ ثَلَاثِمِئَةٍ وَخَمْسَةٍ وَسِتِّينَ يَوْمًا.');
    expect(speakFushaNumbers('س + 3 = 7')).toBe('س زَائِدُ ثَلَاثَةٍ يُسَاوِي سَبْعَةً');
    expect(speakFushaNumbers('7 − 3 = 4')).toBe('سَبْعَةٌ نَاقِصُ ثَلَاثَةٍ يُسَاوِي أَرْبَعَةً');
    expect(speakFushaNumbers('7-3')).toBe('سَبْعَةٌ نَاقِصُ ثَلَاثَةٍ');
    expect(speakFushaNumbers('3 × 4 = 12')).toBe('ثَلَاثَةٌ فِي أَرْبَعَةٍ يُسَاوِي اثْنَيْ عَشَرَ');
    expect(speakFushaNumbers('12 ÷ 4 = 3')).toBe('اثْنَا عَشَرَ عَلَى أَرْبَعَةٍ يُسَاوِي ثَلَاثَةً');
    expect(speakFushaNumbers('نَجَحَ 50% مِنَ الطُّلَّابِ.')).toBe('نَجَحَ خَمْسُونَ فِي الْمِئَةِ مِنَ الطُّلَّابِ.');
    expect(speakFushaNumbers('س = −2')).toBe('س يُسَاوِي سَالِبُ اثْنَيْنِ');
    expect(speakFushaNumbers('3.5')).toBe('ثَلَاثَةٌ فَاصِلَةٌ خَمْسَةٌ');
    expect(speakFushaNumbers('0.05')).toBe('صِفْرٌ فَاصِلَةٌ صِفْرٌ خَمْسَةٌ');
    expect(speakFushaNumbers('ثَمَنُهُ 1,500 رِيَالٍ')).toBe('ثَمَنُهُ أَلْفٌ وَخَمْسُمِئَةٍ رِيَالٍ');
    expect(speakFushaNumbers('٣ + ٤ = ٧')).toBe('ثَلَاثَةٌ زَائِدُ أَرْبَعَةٍ يُسَاوِي سَبْعَةً');
    expect(speakFushaNumbers('فِي 10 أَيَّامٍ')).toBe('فِي عَشَرَةٍ أَيَّامٍ'); // genitive after a preposition (the construct form is not attempted)
    // After stripMarkdownForSpeech (× and ÷ already "ضرب" / "على"): operators again between two numbers only.
    expect(speakFushaNumbers('3 ضرب 4')).toBe('ثَلَاثَةٌ فِي أَرْبَعَةٍ');
    expect(speakFushaNumbers('اعْتَمِدْ عَلَى نَفْسِكَ - هَذَا مُهِمٌّ.')).toBe('اعْتَمِدْ عَلَى نَفْسِكَ - هَذَا مُهِمٌّ.');
    expect(speakFushaNumbers('لَا أَرْقَامَ هُنَا.')).toBe('لَا أَرْقَامَ هُنَا.');
  });
});

describe('the number takes its case from the words before it (the eval\'s examples)', () => {
  // Coordinator, 6 Dec 2026: after a definite noun the number is in apposition and takes the noun's case; after أَنَّ / إِنَّ it is accusative.
  it('the five voiced examples of the 50-sentence eval', () => {
    expect(speakFushaNumbers('اَلْعَدَدُ الْأَوَّلِيُّ هُوَ عَدَدٌ طَبِيعِيٌّ أَكْبَرُ مِنْ 1، وَلَا يَقْبَلُ الْقِسْمَةَ إِلَّا عَلَى نَفْسِهِ وَعَلَى الْعَدَدِ 1 فَقَطْ.'))
      .toBe('اَلْعَدَدُ الْأَوَّلِيُّ هُوَ عَدَدٌ طَبِيعِيٌّ أَكْبَرُ مِنْ وَاحِدٍ، وَلَا يَقْبَلُ الْقِسْمَةَ إِلَّا عَلَى نَفْسِهِ وَعَلَى الْعَدَدِ وَاحِدٍ فَقَطْ.');
    expect(speakFushaNumbers('لِنَجِدْ جَذْرَ العَدَدِ 49، نَبْحَثُ عَنْ عَدَدٍ إِذَا ضَرَبْنَاهُ فِي نَفْسِهِ كَانَ النَّاتِجُ 49.'))
      .toBe('لِنَجِدْ جَذْرَ العَدَدِ تِسْعَةٍ وَأَرْبَعِينَ، نَبْحَثُ عَنْ عَدَدٍ إِذَا ضَرَبْنَاهُ فِي نَفْسِهِ كَانَ النَّاتِجُ تِسْعَةٌ وَأَرْبَعُونَ.');
    const noNumbers = ['الدَّوْرَةُ الْمَائِيَّةُ هِيَ رِحْلَةُ الْمَاءِ الْمُسْتَمِرَّةُ بَيْنَ الْأَرْضِ وَالسَّمَاءِ.', 'تَسْتَخْدِمُ النَّبَاتَاتُ ضَوْءَ الشَّمْسِ لِصُنْعِ غِذَائِهَا عَبْرَ عَمَلِيَّةٍ تُسَمَّى التَّمْثِيلَ الضَّوْئِيَّ.'];
    for (const t of noNumbers) expect(speakFushaNumbers(t)).toBe(t);
    expect(speakFushaNumbers('يَعْنِي أَنَّ 50 بِالمِئَةِ هِيَ 50 مِنْ كُلِّ 100.')).toBe('يَعْنِي أَنَّ خَمْسِينَ بِالمِئَةِ هِيَ خَمْسُونَ مِنْ كُلِّ مِئَةٍ.');
  });
  it('apposition after a definite noun in each case; إِنَّ; a noun without an ending or an indefinite one changes nothing', () => {
    expect(speakFushaNumbers('لِلْعَدَدِ 7')).toBe('لِلْعَدَدِ سَبْعَةٍ');
    expect(speakFushaNumbers('رَأَيْتُ الْعَدَدَ 7')).toBe('رَأَيْتُ الْعَدَدَ سَبْعَةً');
    expect(speakFushaNumbers('الْعَدَدُ 7 فَرْدِيٌّ')).toBe('الْعَدَدُ سَبْعَةٌ فَرْدِيٌّ');
    expect(speakFushaNumbers('إِنَّ 3 عَدَدٌ أَوَّلِيٌّ')).toBe('إِنَّ ثَلَاثَةً عَدَدٌ أَوَّلِيٌّ');
    expect(speakFushaNumbers('العدد 7')).toBe('العدد سَبْعَةٌ');
    expect(speakFushaNumbers('عَدَدٍ 7')).toBe('عَدَدٍ سَبْعَةٌ');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The live call (ENARA's own voice, inline speech): the model and the voice are stand-ins that record what they get.
const mocks = vi.hoisted(() => ({ stream: vi.fn(), synth: vi.fn(), queries: [] as string[], logs: [] as { msg: string; meta: unknown }[] }));
vi.mock('../src/services/elevenlabsVoice', () => ({
  isElevenLabsVoiceConfigured: () => true,
  isElevenLabsVoiceUsable: async () => true,
  isVoiceRefusal: () => false,
  elevenLabsSttModel: () => 'scribe_v2_realtime',
  createTranscriptionToken: async () => 'scribe-token',
  synthesizeSpeech: mocks.synth,
}));
vi.mock('../src/services/directTutorModel', () => ({
  isDirectTutorModelConfigured: () => true,
  streamDirectTutorModel: mocks.stream,
  curriculumFromCourse: vi.fn(),
  SHOW_VISUAL_MARKER: '[SHOW]',
}));
vi.mock('../src/utils/logging', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/utils/logging')>();
  return { ...real, logger: { ...real.logger, info: (msg: string, meta?: unknown) => { mocks.logs.push({ msg, meta }); } } };
});

let mongo: MongoMemoryServer;
let app: ReturnType<typeof import('../src/app').createApp>;
let signAccessToken: typeof import('../src/auth/jwt').signAccessToken;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: mongo.getUri(), JWT_SECRET: 'test-jwt-secret-32-characters-minimum', JWT_EXPIRES_IN: '1h', JWT_ISSUER: 'enara-backend',
    JWT_AUDIENCE: 'enara-platform', INGEST_HMAC_SECRET: 'test-hmac-secret-32-characters-minimum', CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    ENARA_ORCHESTRATOR_URL: 'http://127.0.0.1:9999', ENARA_API_KEY: 'test-orchestrator-key', AI_ENGINE_URL: 'http://127.0.0.1:9998', AWS_S3_BUCKET: 'test-bucket',
    TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
  });
  (await import('../src/config/env')).resetConfigForTests();
  ({ signAccessToken } = await import('../src/auth/jwt'));
  await mongoose.connect(mongo.getUri());
  app = (await import('../src/app')).createApp();
  const { Student } = await import('../src/models/Student');
  await Student.create({ id: 'stu-tk', name: 'Learner', email: 'tk@x.test', grade: 'Grade 8', institutionId: 'inst' });
  await Student.create({ id: 'stu-kid', name: 'Kid', email: 'kid@x.test', grade: 'Grade 2', institutionId: 'inst', uiMode: 'kids' });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queries = []; mocks.logs = [];
  mocks.synth.mockImplementation(async () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(800).fill(1)); c.close(); } }));
});

const users: Record<string, string> = {};
async function auth(studentId: string) {
  if (!users[studentId]) {
    const { User } = await import('../src/models/User');
    users[studentId] = (await User.create({ email: `${studentId}@enara.ai`, password: 'x', role: 'student', name: 'L', institutionId: 'inst', studentId }))._id.toString();
  }
  return `Bearer ${signAccessToken({ id: users[studentId], email: `${studentId}@enara.ai`, role: 'student', institutionId: 'inst', studentId })}`;
}
async function withSwitch<T>(value: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ENARA_ENGINE_V2;
  process.env.ENARA_ENGINE_V2 = value;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev; }
}
async function call(studentId: string, said: string, pieces: string[], opts: { speak?: boolean } = {}) {
  const start = await request(app).post('/api/avatar/session').set('Authorization', await auth(studentId)).send({ subject: 'Science', lesson_title: 'The water cycle', preferred_language: 'arabic' });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const id = start.body.session_id as string;
  mocks.stream.mockImplementationOnce(async function* (p: { query: string }) { mocks.queries.push(p.query); for (const piece of pieces) { await new Promise((r) => setTimeout(r, 2)); yield piece; } });
  const res = await request(app).post('/api/avatar/query-stream').set('Authorization', await auth(studentId))
    .send({ session_id: id, language: 'arabic', speak: opts.speak ?? true, messages: [{ role: 'user', content: said }] });
  expect(res.status).toBe(200);
  const lines = res.text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  const { TutorMessage } = await import('../src/models/TutorMessage');
  const stored = (await TutorMessage.find({ sessionId: id }).lean()) as unknown as { role: string; text: string }[];
  return {
    id,
    lines,
    content: lines.filter((l) => typeof l.content === 'string').map((l) => l.content).join(''),
    says: lines.filter((l) => typeof l.say === 'string').map((l) => l.say as string),
    // Each sentence's voice is requested as soon as it is complete (after a database count): the requests may finish in any order.
    voiced: mocks.synth.mock.calls.map((c) => c[0] as string).sort(),
    stored: stored.find((m) => m.role === 'ai')?.text,
  };
}
// The learner writes formal Arabic (arabicRegister: fusha); the model answers with full tashkeel.
const FUSHA_Q = 'ما هي الدورة المائية؟ أريد أن أفهم كيف تتبخر المياه من البحار';
const EGY_Q = 'ازاي المية بتتبخر من البحر؟ مش فاهم خالص عايز اعرف';
const SECOND = ' ثُمَّ يَتَكَاثَفُ الْبُخَارُ فِي السَّمَاءِ.';
const ON = 'arabicRegister,fushaTashkeel';

describe('the live call with fushaTashkeel', () => {
  it('a fusha turn: the prompt asks for tashkeel; the voice gets it in full; the text lines, captions and stored reply are shown without it', async () => {
    await withSwitch(ON, async () => {
      const r = await call('stu-tk', FUSHA_Q, [FULL, SECOND]);
      expect(mocks.queries[0]).toContain('Modern Standard Arabic (fusha)');
      expect(mocks.queries[0]).toContain(TASHKEEL_LINE);
      expect(r.voiced).toEqual([FULL, SECOND.trim()].sort());
      expect(r.says).toEqual([BARE, stripTashkeel(SECOND.trim())]);
      expect(r.content).toBe(stripTashkeel(FULL + SECOND));
      expect(r.stored).toBe(stripTashkeel(FULL + SECOND).trim());
      expect(mocks.logs.some((l) => l.msg === 'tashkeel_low')).toBe(false);
      expect(mocks.logs.find((l) => l.msg === 'avatar_turn_timing')?.meta).toMatchObject({ fusha: true, tashkeelLow: 0 });
    });
  });

  it('numbers and maths symbols: the voice gets fusha words, the caption and text keep the digits', async () => {
    await withSwitch(ON, async () => {
      const MATHS = 'إِذَا كَانَ س + 3 = 7، فَإِنَّ س = 4.';
      const r = await call('stu-tk', FUSHA_Q, [MATHS]);
      // (the long sentence is spoken in two pieces, cut at the comma)
      expect(r.voiced).toEqual(['إِذَا كَانَ س زَائِدُ ثَلَاثَةٍ يُسَاوِي سَبْعَةً،', 'فَإِنَّ س يُسَاوِي أَرْبَعَةً.'].sort());
      expect(r.says.join(' ')).toBe(stripTashkeel(MATHS));
      expect(r.content).toBe(stripTashkeel(MATHS));
    });
    // Not a fusha turn: today's speech (digits as written).
    await withSwitch(ON, async () => {
      mocks.synth.mockClear();
      const r = await call('stu-tk', EGY_Q, ['3 + 4 = 7']);
      expect(r.voiced).toEqual(['3 + 4 = 7']);
    });
  });

  it('the speech cap counts each sentence as written: without tashkeel, numbers not read out (the same speech time as any call)', async () => {
    const { AvatarSession } = await import('../src/models/AvatarSession');
    const spoken = async (id: string) => ((await AvatarSession.findOne({ id }).lean()) as unknown as { spokenChars?: number }).spokenChars;
    await withSwitch(ON, async () => {
      const MATHS = 'إِذَا كَانَ س + 3 = 7، فَإِنَّ س = 4.';
      const r = await call('stu-tk', FUSHA_Q, [MATHS]);
      const plain = stripTashkeel('إِذَا كَانَ س + 3 = 7،').length + stripTashkeel('فَإِنَّ س = 4.').length;
      expect(await spoken(r.id)).toBe(plain);
      expect(r.voiced.join('').length).toBeGreaterThan(2 * plain); // what the voice got: tashkeel and the numbers as words
    });
    // The video tutor's own voice (Anam asks for each sentence): counted the same way.
    await withSwitch(ON, async () => {
      const r = await call('stu-tk', FUSHA_Q, [FULL], { speak: false });
      const before = (await spoken(r.id)) ?? 0;
      const s = await request(app).post('/api/avatar/speak').set('Authorization', await auth('stu-tk')).send({ session_id: r.id, text: FULL, language: 'arabic' });
      expect(s.status).toBe(200);
      expect((await spoken(r.id)) ?? 0).toBe(before + BARE.length);
    });
  });

  it('kids mode: the learner reads the tashkeel too', async () => {
    await withSwitch(ON, async () => {
      const r = await call('stu-kid', FUSHA_Q, [FULL]);
      expect(r.voiced).toEqual([FULL]);
      expect(r.says).toEqual([FULL]);
      expect(r.content).toBe(FULL);
      expect(r.stored).toBe(FULL);
    });
  });

  it('the guard: a fusha sentence with too few marks is logged and still spoken as written', async () => {
    await withSwitch(ON, async () => {
      const r = await call('stu-tk', FUSHA_Q, [BARE]);
      expect(r.voiced).toEqual([BARE]);
      const low = mocks.logs.filter((l) => l.msg === 'tashkeel_low');
      expect(low).toHaveLength(1);
      expect(low[0].meta).toMatchObject({ coverage: 0, letters: 27 });
      expect(JSON.stringify(low[0].meta)).not.toContain('البحار'); // no reply text in the log
    });
  });

  it('the video tutor\'s own voice (no inline speech): the text lines are what it speaks, so they keep the tashkeel', async () => {
    await withSwitch(ON, async () => {
      const r = await call('stu-tk', FUSHA_Q, [FULL], { speak: false });
      expect(r.content).toBe(FULL);
      expect(r.stored).toBe(BARE);
    });
  });

  it('an Egyptian turn and the switch off: no tashkeel line, nothing stripped', async () => {
    await withSwitch(ON, async () => {
      const r = await call('stu-tk', EGY_Q, [FULL]);
      expect(mocks.queries[0]).toContain('Egyptian Arabic');
      expect(mocks.queries[0]).not.toContain(TASHKEEL_LINE);
      expect(r.content).toBe(FULL);
      expect(r.says).toEqual([FULL]);
    });
    await withSwitch('arabicRegister', async () => {
      const r = await call('stu-tk', FUSHA_Q, [FULL]);
      expect(mocks.queries[0]).not.toContain(TASHKEEL_LINE);
      expect(r.says).toEqual([FULL]);
      expect(r.stored).toBe(FULL);
      expect(mocks.logs.find((l) => l.msg === 'avatar_turn_timing')?.meta).not.toHaveProperty('fusha');
    });
  });

  it('not part of "all"', async () => {
    await withSwitch('all', async () => {
      const r = await call('stu-tk', FUSHA_Q, [FULL]);
      expect(mocks.queries[0]).not.toContain(TASHKEEL_LINE);
    });
  });
});
