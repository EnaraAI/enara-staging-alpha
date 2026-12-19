import { beforeEach, describe, expect, it, vi } from 'vitest';

// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md): the new settings, ENARA-voice read aloud (cache, cost guard, fallback),
// lesson picture descriptions (validation, the AI draft at most once). No database and no provider: the three collections are
// in-memory stand-ins below, and the voice and the picture-reading model are fakes. The routes are covered by
// e2e/tests/91-accessibility-week2.spec.ts.

type Row = Record<string, any>;
const db = vi.hoisted(() => ({ speech: [] as Row[], usage: [] as Row[], pictures: [] as Row[] }));

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === '$or') return (v as Row[]).some((w) => matches(row, w));
    if (v && typeof v === 'object' && !Buffer.isBuffer(v)) {
      if ('$lte' in v) return (row[k] ?? 0) <= v.$lte;
      if ('$exists' in v) return (k in row && row[k] !== undefined) === v.$exists;
    }
    return (row[k] ?? null) === v;
  });
}
const lean = <T,>(v: T) => ({ lean: async () => v, select: () => ({ lean: async () => v }) });
function fakeModel(list: () => Row[], unique?: string[]) {
  return {
    findOneAndUpdate: (where: Row, update: Row, opts: Row = {}) => {
      const rows = list();
      let row = rows.find((r) => matches(r, where));
      if (!row && opts.upsert) {
        const plain = Object.fromEntries(Object.entries(where).filter(([, v]) => !(v && typeof v === 'object')));
        if (unique && rows.some((r) => unique.every((u) => r[u] === plain[u]))) {
          return { lean: async () => { throw Object.assign(new Error('E11000'), { code: 11000 }); } };
        }
        row = { ...plain };
        rows.push(row);
      }
      if (row) {
        for (const [k, v] of Object.entries(update.$inc ?? {})) row[k] = (row[k] ?? 0) + (v as number);
        Object.assign(row, update.$set ?? {});
      }
      return lean(row ? { ...row } : null);
    },
    updateOne: async (where: Row, update: Row, opts: Row = {}) => {
      const rows = list();
      let row = rows.find((r) => matches(r, where));
      if (!row && opts.upsert) { row = { ...where, ...(update.$setOnInsert ?? {}) }; rows.push(row); return { upsertedCount: 1 }; }
      if (row) {
        for (const [k, v] of Object.entries(update.$inc ?? {})) row[k] = (row[k] ?? 0) + (v as number);
        Object.assign(row, update.$set ?? {});
      }
      return { modifiedCount: row ? 1 : 0 };
    },
    exists: async (where: Row) => (list().some((r) => matches(r, where)) ? { _id: 1 } : null),
    findOne: (where: Row) => lean(list().find((r) => matches(r, where)) ?? null),
  };
}
vi.mock('../src/models/A11ySpeech', () => ({ A11ySpeech: fakeModel(() => db.speech), A11ySpeechUsage: fakeModel(() => db.usage, ['studentId', 'day']) }));
vi.mock('../src/models/LessonPicture', async (orig) => ({ ...(await orig<object>()), LessonPicture: fakeModel(() => db.pictures) }));

import { NO_SETTINGS, type AccessibilitySettings } from '../src/models/AccessibilityProfile';
import { cleanSettings, combineClassSettings, settingsFromBody } from '../src/services/accessibility';
import { DAILY_NEW_CHARS, speakForStudent, speechKey, speechLang, speechText } from '../src/services/a11yVoice';
import { checkPicture, cleanDraft, descriptionFromBody, draftDescription, pictureView } from '../src/services/pictureDescriptions';

const full = (over: Partial<AccessibilitySettings> = {}): AccessibilitySettings => ({ ...NO_SETTINGS, ...over });
const week1Only = () => {
  const { enaraVoice, pictureDescriptions, voiceCommands, symbolBoard, ...rest } = NO_SETTINGS;
  void enaraVoice; void pictureDescriptions; void voiceCommands; void symbolBoard;
  return rest;
};

beforeEach(() => {
  db.speech.length = 0;
  db.usage.length = 0;
  db.pictures.length = 0;
});

describe('settings: the four week 2 switches', () => {
  it('are saved when sent, and read as off when left out (a page from before week 2)', () => {
    expect(settingsFromBody({ settings: full({ enaraVoice: true, symbolBoard: true }) })).toEqual(full({ enaraVoice: true, symbolBoard: true }));
    expect(settingsFromBody({ settings: { ...week1Only(), readAloud: true } })).toEqual(full({ readAloud: true }));
  });
  it('must be true or false when sent', () => {
    for (const bad of ['true', 1, null]) {
      expect(() => settingsFromBody({ settings: { ...NO_SETTINGS, voiceCommands: bad } })).toThrow(/voiceCommands must be true or false/);
    }
  });
  it('a week 1 row reads them as off; several classes give each one if any class has it', () => {
    expect(cleanSettings(week1Only() as AccessibilitySettings)).toEqual(NO_SETTINGS);
    expect(combineClassSettings([full({ pictureDescriptions: true }), full({ voiceCommands: true })])).toEqual(full({ pictureDescriptions: true, voiceCommands: true }));
  });
});

describe('read aloud in ENARA voice: the spoken text', () => {
  it('drops markup and links, keeps the words; Arabic digits become fusha words', () => {
    expect(speechText('**Hello** <b>class</b> [the map](https://x.test/a) #1', 'en')).toBe('Hello class the map 1');
    expect(speechText('عندي 3 كتب', 'ar')).not.toMatch(/3/);
    expect(speechText(42, 'en')).toBe('');
  });
  it('language: as asked, else Arabic when the text has Arabic letters', () => {
    expect(speechLang('ar', 'hello')).toBe('ar');
    expect(speechLang(undefined, 'مرحبا')).toBe('ar');
    expect(speechLang('fr', 'hello')).toBe('en');
  });
  it('one cache key per language and text', () => {
    expect(speechKey('Hello', 'en')).toBe(speechKey('Hello', 'en'));
    expect(speechKey('Hello', 'en')).not.toBe(speechKey('Hello', 'ar'));
    expect(speechKey('Hello', 'en')).not.toBe(speechKey('Hello.', 'en'));
  });
});

const mp3 = (bytes: number[]) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(bytes)); c.close(); } });

describe('read aloud in ENARA voice: made once, then from the cache', () => {
  it('a new sentence is made by our voice, cached, and the next student gets it from the cache (no second call)', async () => {
    const synth = vi.fn(async () => mp3([1, 2, 3]));
    const deps = { voiceOn: () => true, synth };
    const first = await speakForStudent({ studentId: 's1', text: 'The cat sat.', lang: 'en' }, deps);
    expect(first).toMatchObject({ cached: false, mime: 'audio/mpeg' });
    expect([...first.audio]).toEqual([1, 2, 3]);
    expect(synth).toHaveBeenCalledTimes(1);
    expect(synth.mock.calls[0][1]).toMatchObject({ language: 'english', format: 'mp3_22050_32' });
    const again = await speakForStudent({ studentId: 's2', text: 'The cat sat.', lang: 'en' }, deps);
    expect(again.cached).toBe(true);
    expect([...again.audio]).toEqual([1, 2, 3]);
    expect(synth).toHaveBeenCalledTimes(1);
    // Only the new sentence counts against the allowance, for the student who asked first.
    expect(db.usage).toEqual([expect.objectContaining({ studentId: 's1', chars: 'The cat sat.'.length })]);
  });
  it('a cached sentence plays even when the voice is off', async () => {
    await speakForStudent({ studentId: 's1', text: 'Hello.', lang: 'en' }, { voiceOn: () => true, synth: async () => mp3([9]) });
    const out = await speakForStudent({ studentId: 's1', text: 'Hello.', lang: 'en' }, { voiceOn: () => false, synth: vi.fn() });
    expect(out.cached).toBe(true);
  });
  it('voice off or failing: 503 (the browser uses the device voice), nothing cached, the allowance given back', async () => {
    await expect(speakForStudent({ studentId: 's1', text: 'Hi.', lang: 'en' }, { voiceOn: () => false, synth: vi.fn() })).rejects.toMatchObject({ statusCode: 503, code: 'VOICE_UNAVAILABLE' });
    await expect(speakForStudent({ studentId: 's1', text: 'Hi.', lang: 'en' }, { voiceOn: () => true, synth: async () => { throw new Error('cold'); } })).rejects.toMatchObject({ statusCode: 503 });
    expect(db.speech).toHaveLength(0);
    expect(db.usage[0]?.chars ?? 0).toBe(0);
  });
  it('the daily allowance of new characters: over it, 429 and no call', async () => {
    db.usage.push({ studentId: 's1', day: new Date().toISOString().slice(0, 10), chars: DAILY_NEW_CHARS - 5 });
    const synth = vi.fn(async () => mp3([1]));
    await expect(speakForStudent({ studentId: 's1', text: 'Too long now.', lang: 'en' }, { voiceOn: () => true, synth })).rejects.toMatchObject({ statusCode: 429, code: 'VOICE_DAILY_LIMIT' });
    expect(synth).not.toHaveBeenCalled();
  });
  it('empty or too long text: 400', async () => {
    const deps = { voiceOn: () => true, synth: vi.fn() };
    await expect(speakForStudent({ studentId: 's1', text: '  ', lang: 'en' }, deps)).rejects.toMatchObject({ statusCode: 400 });
    await expect(speakForStudent({ studentId: 's1', text: 'a'.repeat(401), lang: 'en' }, deps)).rejects.toMatchObject({ statusCode: 400 });
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
describe('lesson pictures: the picture and its description', () => {
  it('png, jpg or webp only (type and first bytes), up to 2 MB', () => {
    expect(checkPicture({ originalname: 'map.png', mimetype: 'image/png', size: PNG.length, buffer: PNG })).toEqual({ mime: 'image/png' });
    expect(() => checkPicture(undefined)).toThrow(/Choose a picture/);
    expect(() => checkPicture({ originalname: 'map.png', mimetype: 'image/png', size: 3 * 1024 * 1024, buffer: PNG })).toThrow(/2 MB/);
    expect(() => checkPicture({ originalname: 'map.gif', mimetype: 'image/gif', size: 6, buffer: Buffer.from('GIF89a') })).toThrow(/PNG, JPG or WebP/);
    expect(() => checkPicture({ originalname: 'map.png', mimetype: 'image/png', size: 4, buffer: Buffer.from('%PDF') })).toThrow();
  });
  it('a description is one trimmed line of at most 600 characters; "" clears it', () => {
    expect(descriptionFromBody({ description: '  A red\n apple  ' })).toBe('A red apple');
    expect(descriptionFromBody({ description: '' })).toBe('');
    expect(() => descriptionFromBody({ description: 'x'.repeat(601) })).toThrow(/600/);
    expect(() => descriptionFromBody({})).toThrow(/description is required/);
  });
  it('a picture with no description is flagged', () => {
    expect(pictureView({ id: 'p', chapterId: 'c', description: '', descriptionSource: '', aiDraftedAt: null })).toMatchObject({ missing: true, url: '/api/accessibility-public/lesson-picture/p' });
    expect(pictureView({ id: 'p', chapterId: 'c', description: 'A map', descriptionSource: 'teacher', aiDraftedAt: null })).toMatchObject({ missing: false, source: 'teacher' });
  });
  it('the AI draft is cleaned of "Image of" and markup', () => {
    expect(cleanDraft('Image of **a triangle** with sides 3, 4 and 5.')).toBe('a triangle with sides 3, 4 and 5.');
  });
});

describe('lesson pictures: the AI draft, at most once per picture', () => {
  const pic = (over: Row = {}) => ({ id: 'p1', institutionId: 'A', curriculumId: 'cur', chapterId: 'ch', mime: 'image/png', data: PNG, description: '', descriptionSource: '', aiDraftedAt: null, ...over });
  const params = { pictureId: 'p1', institutionId: 'A', userId: 't1', lang: 'en' as const, context: 'Shapes' };

  it('no picture-reading model: 503, nothing sent', async () => {
    db.pictures.push(pic());
    const ask = vi.fn();
    await expect(draftDescription(params, { available: () => false, ask })).rejects.toMatchObject({ statusCode: 503, code: 'AI_UNAVAILABLE' });
    expect(ask).not.toHaveBeenCalled();
  });
  it('drafted once and saved as the AI\'s; a second press sends nothing (409)', async () => {
    db.pictures.push(pic());
    const ask = vi.fn(async () => 'A right triangle with sides labelled 3, 4 and 5.');
    const saved = await draftDescription(params, { available: () => true, ask });
    expect(saved).toMatchObject({ description: 'A right triangle with sides labelled 3, 4 and 5.', descriptionSource: 'ai' });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toMatchObject({ mime: 'image/png', lang: 'en', institutionId: 'A' });
    // Cleared by the teacher later: still never sent again.
    db.pictures[0].description = '';
    await expect(draftDescription(params, { available: () => true, ask })).rejects.toMatchObject({ statusCode: 409, code: 'ALREADY_DESCRIBED' });
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it('a picture the teacher already described is never sent', async () => {
    db.pictures.push(pic({ description: 'The teacher wrote this' }));
    const ask = vi.fn();
    await expect(draftDescription(params, { available: () => true, ask })).rejects.toMatchObject({ statusCode: 409 });
    expect(ask).not.toHaveBeenCalled();
  });
  it('another school\'s picture: 404', async () => {
    db.pictures.push(pic({ institutionId: 'B' }));
    await expect(draftDescription(params, { available: () => true, ask: vi.fn() })).rejects.toMatchObject({ statusCode: 404 });
  });
  it('a model failure releases the claim (the teacher can try again)', async () => {
    db.pictures.push(pic());
    await expect(draftDescription(params, { available: () => true, ask: async () => { throw new Error('overloaded'); } })).rejects.toMatchObject({ statusCode: 502 });
    expect(db.pictures[0].aiDraftedAt).toBeNull();
    const saved = await draftDescription(params, { available: () => true, ask: async () => 'A square.' });
    expect(saved?.description).toBe('A square.');
  });
});
