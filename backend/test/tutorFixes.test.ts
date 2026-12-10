// Tutor fixes T5, T7, T8, T10: the live-call search reports whether the
// learner's words matched anything (so the out-of-scope check only runs after
// a real search), Arabic PDF lines keep English terms readable, Arabic words
// with "و/ب/ل/ال" in front still match, PowerPoint slides are read, and a file
// moved to another lesson moves its passages with it.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { deflateRawSync } from 'zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixRtlLine, syncCurriculumJobs } from '../src/services/curriculumExtraction';
import { arabicStem, searchTerms } from '../src/services/textSearch';
import { pptxSlides } from '../src/utils/pptxText';
import { liveCallSearch } from '../src/services/liveSources';
import { CurriculumChunk, CurriculumFileJob } from '../src/models/CurriculumChunk';
import type { RetrievedSource } from '../src/services/curriculumRetrieval';

// A minimal ZIP writer (deflated entries) for building test .pptx files.
function zip(files: Record<string, string>) {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const data = deflateRawSync(raw);
    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(nameBuf.length, 28); dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dirBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dirBuf, end]);
}
const slide = (...paras: string[]) => `<p:sld><p:cSld><p:spTree>${paras.map((p) => `<a:p><a:r><a:t>${p}</a:t></a:r></a:p>`).join('')}</p:spTree></p:cSld></p:sld>`;

describe('T7: Arabic PDF lines and Arabic search words', () => {
  it('puts English words and numbers back the right way inside a reversed Arabic line', () => {
    // Visual order as a PDF gives it (left to right on the page): the
    // English run reads forwards, the Arabic letters are backwards and in
    // presentation forms.
    const rev = (t: string) => [...t].reverse().join('');
    const visual = `Unit 3 Photosynthesis ${rev('الوحدة الثالثة عن البناء الضوئي')}`.replace(/ا/g, 'ﺍ');
    const fixed = fixRtlLine(visual);
    expect(fixed).toBe('الوحدة الثالثة عن البناء الضوئي Unit 3 Photosynthesis');
  });
  it('leaves non-PDF-form lines alone', () => {
    expect(fixRtlLine('Unit 3 الوحدة')).toBe('Unit 3 الوحدة');
  });
  it('"والماء", "بالماء", "للماء" and "الماء" search the same', () => {
    for (const w of ['والماء', 'بالماء', 'للماء', 'الماء', 'فالماء']) expect(searchTerms(w)).toContain('ماء');
    // A leading "و" that may belong to the word keeps both forms.
    expect(arabicStem('وقتها')).toEqual(['وقتها', 'قتها']);
    expect(arabicStem('وزن')).toEqual(['وزن']);
    expect(searchTerms('Photosynthesis')).toEqual(['photosynthesis']);
  });
});

describe('T8: PowerPoint slides', () => {
  it('reads each slide in order, labelled with its title, with speaker notes', () => {
    const file = zip({
      'ppt/slides/slide2.xml': slide('Water cycle', 'Evaporation &amp; condensation'),
      'ppt/slides/slide1.xml': slide('Introduction', 'What is water?'),
      'ppt/slides/slide10.xml': slide('Review'),
      'ppt/notesSlides/notesSlide1.xml': slide('1', 'Ask the class first.'),
      'ppt/media/image1.png': 'not text',
    });
    const slides = pptxSlides(file);
    expect(slides.map((s) => s.label)).toEqual(['Slide 1: Introduction', 'Slide 2: Water cycle', 'Slide 10: Review']);
    expect(slides[0].text).toBe('Introduction\n\nWhat is water?\n\nNotes: Ask the class first.');
    expect(slides[1].text).toContain('Evaporation & condensation');
  });
  it('a file with no slides is refused plainly', () => {
    expect(() => pptxSlides(zip({ 'word/document.xml': '<w:document/>' }))).toThrow(/no slides/);
    expect(() => pptxSlides(Buffer.from('not a zip'))).toThrow();
  });
});

describe('T5: the live call reports what the search found', () => {
  const scope = { institutionId: 'inst', curriculumId: 'CUR', lessonId: 'L1' };
  const src = (n: number): RetrievedSource => ({ n, chunkId: `c${n}`, text: `t${n}`, fileName: 'f', fileUrl: '/uploads/f', lessonId: 'L1', score: 1 });
  const allowed = async () => true;
  const prev = process.env.ENARA_ENGINE_V2;
  beforeAll(() => { process.env.ENARA_ENGINE_V2 = 'avatarSources'; });
  afterAll(() => { if (prev === undefined) delete process.env.ENARA_ENGINE_V2; else process.env.ENARA_ENGINE_V2 = prev; });

  it('lesson fallback passages are not counted as a match', async () => {
    const out = await liveCallSearch({ ...scope, query: 'football scores' }, { search: async () => [], lesson: async () => [src(1)], allowed });
    expect(out).toMatchObject({ matched: 0, searched: true });
    expect(out.sources.length).toBe(1);
  });
  it('a real match is counted; an empty turn is not a search; an error is not a search', async () => {
    expect(await liveCallSearch({ ...scope, query: 'water' }, { search: async () => [src(1), src(2)], allowed })).toMatchObject({ matched: 2, searched: true });
    expect(await liveCallSearch({ ...scope, query: '' }, { search: async () => [], lesson: async () => [src(1)], allowed })).toMatchObject({ searched: false });
    expect(await liveCallSearch({ ...scope, query: 'water' }, { search: async () => { throw new Error('db down'); }, allowed })).toEqual({ sources: [], matched: 0, searched: false });
  });
});

describe('T10: a file moved to another lesson', () => {
  let mongo: MongoMemoryServer;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  it('moves its job and its passages to the new lesson', async () => {
    const base = { id: 'CUR', institutionId: 'inst' };
    await syncCurriculumJobs({ ...base, chapters: [{ id: 'L1', uploads: ['/uploads/a.pdf'] }, { id: 'L2', uploads: [] }] } as never);
    await CurriculumChunk.create({ id: 'k1', institutionId: 'inst', curriculumId: 'CUR', lessonId: 'L1', fileUrl: '/uploads/a.pdf', fileName: 'a.pdf',
      chunkIndex: 0, text: 'x', contentHash: 'h', extractionVersion: 'test' });
    await syncCurriculumJobs({ ...base, chapters: [{ id: 'L1', uploads: [] }, { id: 'L2', uploads: ['/uploads/a.pdf?v=2'] }] } as never);
    const job = await CurriculumFileJob.findOne({ curriculumId: 'CUR', fileUrl: '/uploads/a.pdf' }).lean();
    expect(job).toMatchObject({ lessonId: 'L2' });
    expect(job?.status).not.toBe('removed');
    expect((await CurriculumChunk.findOne({ id: 'k1' }).lean())?.lessonId).toBe('L2');
  });
});
