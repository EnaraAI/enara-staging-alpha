import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Outcome map step 2 (OUTCOME_MAP_MULTI_PLAN): outcome lists per curriculum and the picker. Pure unit tests (no Mongo, no network,
// no AI): the run is checked with in-memory stand-ins for its models, a fake embedder and a fake AI caller.

const store = vi.hoisted(() => ({
  objectives: [] as Record<string, unknown>[],
  curricula: [] as Record<string, unknown>[],
  schools: [] as Record<string, unknown>[],
  linkWrites: [] as { f: Record<string, unknown>; u: Record<string, Record<string, unknown>> }[],
  decisionWrites: [] as { f: Record<string, unknown>; u: Record<string, Record<string, unknown>> }[],
}));
const chain = (rows: () => unknown[]) => {
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'sort', 'limit']) c[m] = () => c;
  c.lean = () => Promise.resolve(rows());
  return c;
};
vi.mock('../src/models/LearningObjective', () => ({ LearningObjective: { find: () => chain(() => store.objectives) } }));
vi.mock('../src/models/Curriculum', () => ({ Curriculum: { find: () => chain(() => store.curricula) } }));
vi.mock('../src/models/Institution', () => ({ Institution: { find: () => chain(() => store.schools) } }));
vi.mock('../src/models/OutcomeLink', () => ({
  OUTCOME_FRAMEWORK: 'nafs2026',
  ObjectiveOutcomeLink: { updateOne: async (f: never, u: never) => { store.linkWrites.push({ f, u }); }, deleteMany: async () => ({}), find: () => chain(() => []) },
  OutcomeMapDecision: { find: () => chain(() => []), aggregate: async () => [{ usd: 0 }], updateOne: async (f: never, u: never) => { store.decisionWrites.push({ f, u }); } },
  ItemSkillFlag: { aggregate: async () => [] },
}));
vi.mock('../src/services/engineV2', () => ({ engineV2: () => true }));

import { CEFR_KEY, NAFS_KEY, frameworkOutcomes, getFramework, listFrameworks, loadCefr, outcomesOf, registerFramework, resetFrameworksForTests } from '../src/services/outcomeMap/frameworks';
import { cefrLevelIn, pickFramework, programmeOf, unitKeyOf, type Picked } from '../src/services/outcomeMap/pick';
import { canonicalSubject, curriculumKeyOf } from '../src/services/outcomeMap/scope';
import { SYSTEM_PROMPT } from '../src/services/outcomeMap/aiStep';
import { candidatesOf, nafsCandidates, promptFor, runOutcomeMap } from '../src/services/outcomeMap/run';
import type { EmbedClient } from '../src/examIntegrity/mishkat/embedClient';

afterEach(() => resetFrameworksForTests());

describe('the registry', () => {
  it('lists nafs2026 and cefr with source and status, and eg-national with no outcomes yet', () => {
    const byKey = Object.fromEntries(listFrameworks().map((f) => [f.key, f]));
    expect(byKey.nafs2026).toMatchObject({ source: 'official', status: 'active', language: 'ar' });
    expect(byKey.cefr).toMatchObject({ source: 'official-draft', status: 'draft', language: 'en' });
    expect(byKey['eg-national']).toMatchObject({ status: 'empty' });
    expect(frameworkOutcomes('eg-national')).toEqual([]);
  });
  it('NAFS: 149 outcomes, the same codes and passages the NAFS-only code used', () => {
    const nafs = frameworkOutcomes(NAFS_KEY);
    expect(nafs.length).toBe(149);
    expect(new Set(nafs.map((o) => o.level))).toEqual(new Set(['3', '6', '9']));
    const math3 = nafsCandidates('math', 3);
    expect(math3[0]).toMatchObject({ code: '3-4-1-1-1', subject: 'math', grade: 3 });
    expect(math3[0].passage.startsWith(math3[0].text)).toBe(true);
    expect(math3.length).toBe(13);
  });
  it('CEFR: the ENARA outcome bank, English, A1-A2', () => {
    const cefr = loadCefr();
    expect(cefr.length).toBe(95);
    expect(outcomesOf(CEFR_KEY, 'english', 'A1').length).toBe(49);
    expect(outcomesOf(CEFR_KEY, 'english', 'A2').length).toBe(46);
    expect(outcomesOf(CEFR_KEY, 'english', 'B1')).toEqual([]);
    const c = cefr.find((o) => o.code === 'EN-C-A1-RD-very-short-texts')!;
    expect(c).toMatchObject({ subject: 'english', level: 'A1' });
    expect(c.text).toMatch(/^Can identify a name, number, time or place/);
    expect(c.passage).toBe(`reading: ${c.text}`);
    expect(new Set(cefr.map((o) => o.code)).size).toBe(95);
  });
});

describe('the picker', () => {
  const ar = (title = 'هدف') => ({ id: 'o', title, language: 'ar' as const });
  const en = (title = 'Objective', extra: Record<string, unknown> = {}) => ({ id: 'o', title, language: 'en' as const, ...extra });

  it('Saudi NAFS cases are unchanged (grades 3, 6, 9; bands; Arabic as reading)', () => {
    expect(pickFramework(ar(), { level: 'الصف السادس الابتدائي', courseName: 'العلوم' }, { country: 'SA' })).toEqual({ ok: true, framework: 'nafs2026', subject: 'science', level: '6', grade: 6, nafsGrade: 6, nafsSubject: 'science' });
    expect(pickFramework(ar(), { level: 'الصف الثالث المتوسط', courseName: 'لغتي' }, { country: 'SA' })).toMatchObject({ ok: true, framework: 'nafs2026', nafsSubject: 'reading', nafsGrade: 9 });
    expect(pickFramework(ar(), { level: 'G7', courseName: 'Math' }, { country: 'SA', gradeBands: true })).toMatchObject({ ok: true, framework: 'nafs2026', nafsSubject: 'math', nafsGrade: 9, grade: 7 });
    expect(pickFramework(ar(), { level: 'G7', courseName: 'Math' }, { country: 'SA' })).toEqual({ ok: false, waiting: 'no_list_yet:nafs2026:math:g7', subject: 'math', level: 'g7' });
    expect(pickFramework({ ...ar(), curriculumKey: 'sa-moe' }, { level: 'G3', courseName: 'الرياضيات' }, {})).toMatchObject({ ok: true, framework: 'nafs2026' });
  });
  it('Saudi subjects outside NAFS, KG and grades 10-12 wait for a Saudi list', () => {
    expect(pickFramework(ar(), { level: 'G7', courseName: 'الدراسات الإسلامية' }, { country: 'SA' })).toMatchObject({ ok: false, waiting: 'no_list_yet:sa-moe:islamic' });
    expect(pickFramework(ar(), { level: 'G7', courseName: 'Social Studies' }, { country: 'SA' })).toMatchObject({ ok: false, waiting: 'no_list_yet:sa-moe:social' });
    expect(pickFramework(en(), { level: 'G7', courseName: 'English Language Arts' }, { country: 'SA' })).toMatchObject({ ok: false, waiting: 'no_list_yet:sa-moe:english' });
    expect(pickFramework(ar(), { level: 'KG 2', courseName: 'Math' }, { country: 'SA' })).toEqual({ ok: false, waiting: 'no_list_yet:sa-moe:math', subject: 'math', level: 'kg' });
    expect(pickFramework(ar(), { level: 'Grade 11', courseName: 'Physics' }, { country: 'SA' })).toMatchObject({ ok: false, waiting: 'no_list_yet:sa-moe:physics', level: 'g11' });
    expect(pickFramework(ar(), { courseName: 'الرياضيات' }, { country: 'SA' })).toMatchObject({ ok: false, waiting: 'no_grade' });
  });
  it('English with a CEFR level goes to cefr, in any country; B1 and up wait for the bank to grow', () => {
    expect(pickFramework(en(), { level: 'A2', courseName: 'English' }, { country: 'EG' })).toEqual({ ok: true, framework: 'cefr', subject: 'english', level: 'A2' });
    expect(pickFramework(en('x', { subjectKey: 'english', level: 'A1' }), null, { country: 'SA' })).toMatchObject({ ok: true, framework: 'cefr', level: 'A1' });
    expect(pickFramework(en(), { level: 'Grade 7', courseName: 'English Language Arts', name: 'ELA Level A2' }, { country: 'SA' })).toMatchObject({ ok: true, framework: 'cefr', level: 'A2' });
    expect(pickFramework(en(), { level: 'B1', courseName: 'English' }, { country: 'EG' })).toEqual({ ok: false, waiting: 'no_list_yet:cefr:english:B1', subject: 'english', level: 'B1' });
    expect(pickFramework(en(), { level: 'A2', courseName: 'Cambridge English' }, { country: 'EG' })).toMatchObject({ ok: true, framework: 'cefr' });
    // The seeded CEFR bank objectives (curriculumKey cefr).
    const seeded = en('Can choose a or an', { curriculumKey: 'cefr', level: 'A1', subjectKey: 'english', code: 'EN-F-A1-GR-article-a-an' });
    const p = pickFramework(seeded, null, {});
    expect(p).toMatchObject({ ok: true, framework: 'cefr', level: 'A1' });
    expect(unitKeyOf(seeded, p as Picked)).toBe('ck:cefr:A1:english:EN-F-A1-GR-article-a-an');
    // English with no CEFR level follows its country's curriculum.
    expect(pickFramework(en(), { level: 'Grade 2', courseName: 'English' }, { country: 'EG' })).toEqual({ ok: false, waiting: 'no_list_yet:eg-national:english', subject: 'english', level: 'g2' });
  });
  it('Egyptian subjects wait for the Egyptian list', () => {
    expect(pickFramework(ar(), { level: 'Grade 4', courseName: 'Math' }, { country: 'EG' })).toEqual({ ok: false, waiting: 'no_list_yet:eg-national:math', subject: 'math', level: 'g4' });
    expect(pickFramework(ar(), { level: 'Grade', courseName: 'Science' }, { country: 'EG' })).toMatchObject({ ok: false, waiting: 'no_list_yet:eg-national:science' });
    expect(pickFramework(ar(), { level: 'Grade 5', courseName: 'اللغة العربية' }, { country: 'EG' })).toMatchObject({ ok: false, waiting: 'no_list_yet:eg-national:arabic' });
    expect(pickFramework(ar(), { level: 'Grade 6', courseName: 'Social Studies' }, { country: 'EG' })).toMatchObject({ ok: false, waiting: 'no_list_yet:eg-national:social' });
    expect(pickFramework({ ...ar(), curriculumKey: 'eg-national', subjectKey: 'geography', level: 'G12' }, null, {})).toMatchObject({ ok: false, waiting: 'no_list_yet:eg-national:social' });
  });
  it('AP and IGCSE wait for their own lists, even in a Saudi school', () => {
    expect(pickFramework(en(), { level: 'Grade 11', courseName: 'AP Biology' }, { country: 'SA' })).toEqual({ ok: false, waiting: 'no_list_yet:ap-biology', subject: 'biology', level: 'g11' });
    expect(pickFramework(en(), { level: 'Grade 10', courseName: 'Cambridge IGCSE Physics' }, { country: 'SA' })).toMatchObject({ ok: false, waiting: 'no_list_yet:igcse-physics' });
    expect(pickFramework(en(), { level: 'Grade 10', courseName: 'IGCSE Chemistry' }, { country: 'SA' })).toMatchObject({ ok: false, waiting: 'no_list_yet:igcse-chemistry' });
    expect(programmeOf(en(), { courseName: 'Happy approach' })).toBeNull();
  });
  it('never says "outside": a school with no country and no key waits as unknown', () => {
    expect(pickFramework(ar(), { level: 'Grade 3', courseName: 'Math' }, {})).toMatchObject({ ok: false, waiting: 'no_list_yet:unknown:math' });
    expect(pickFramework(ar(), { level: 'Grade 3', courseName: 'Math' }, { country: 'AE' })).toMatchObject({ ok: false, waiting: 'no_list_yet:ae-national:math' });
    expect(pickFramework(ar(), null, { country: 'EG' })).toMatchObject({ ok: false, waiting: 'no_subject' });
  });
  it('a new list plugs in by registration (later: eg-national, ap-biology, extracted lists)', () => {
    registerFramework({
      ...getFramework('eg-national')!, status: 'draft', source: 'extracted',
      load: () => [{ code: 'EG-M-G4-1', text: 'Place value to millions', passage: 'Place value to millions', subject: 'math', level: 'g4' }],
    });
    expect(pickFramework(ar(), { level: 'Grade 4', courseName: 'Math' }, { country: 'EG' })).toEqual({ ok: true, framework: 'eg-national', subject: 'math', level: 'g4' });
    expect(pickFramework(ar(), { level: 'Grade 2', courseName: 'Math' }, { country: 'EG' })).toMatchObject({ ok: false, waiting: 'no_list_yet:eg-national:math:g2' });
    registerFramework({ key: 'ap-biology', name: 'AP Biology', source: 'extracted', status: 'draft', language: 'en', aiLabel: 'AP Biology learning objectives', document: 'test', load: () => [{ code: 'AP-BIO-1', text: 't', passage: 't', subject: 'biology', level: '' }] });
    expect(pickFramework(en(), { level: 'Grade 11', courseName: 'AP Biology' }, { country: 'SA' })).toEqual({ ok: true, framework: 'ap-biology', subject: 'biology', level: '' });
  });
  it('reads CEFR levels and subjects in English and Arabic', () => {
    expect([cefrLevelIn('A2'), cefrLevelIn('English B1'), cefrLevelIn('Level A2+'), cefrLevelIn('pre-a1'), cefrLevelIn('Grade 2'), cefrLevelIn('ENR-SA.ENG.G7')]).toEqual(['A2', 'B1', 'A2', 'Pre-A1', null, null]);
    expect(['MATH', 'SCI', 'ARB', 'ENG', 'SOC', 'ISL', 'Computer Science', 'Social Science', 'العلوم الشرعية', 'English Language Arts', 'AP Biology'].map(canonicalSubject))
      .toEqual(['math', 'science', 'arabic', 'english', 'social', 'islamic', 'digital', 'social', 'islamic', 'english', 'biology']);
  });
});

describe('keys', () => {
  it('NAFS keys are exactly as before', () => {
    const o = { id: 'a', title: 'يُحدِّد القيمة المنزلية', language: 'ar' as const };
    const p = pickFramework(o, { level: 'G3', courseName: 'الرياضيات' }, { country: 'SA' }) as Picked;
    expect(unitKeyOf(o, p)).toBe(curriculumKeyOf(o, { nafsGrade: 3, subject: 'math' }));
    // Snapshots taken from the NAFS-only code on lms-test-live (before lists existed).
    expect(unitKeyOf(o, p)).toBe('tx:g3:math:bacb0c5c14030eacdf575364');
    const mixed = { id: 'b', title: 'Add numbers', language: 'en' as const, translations: { ar: { title: 'جمع الأعداد' } } };
    expect(unitKeyOf(mixed, pickFramework(mixed, { level: 'G6', courseName: 'الرياضيات' }, { country: 'SA' }) as Picked)).toBe('tx:g6:math:ba891abf78634a35d9ba60bc');
    const seeded = { id: 'c', curriculumKey: 'sa-moe', level: 'G3', subjectKey: 'math', code: 'M1', title: 'x' };
    expect(unitKeyOf(seeded, pickFramework(seeded, null, {}) as Picked)).toBe('ck:sa-moe:G3:math:M1');
  });
  it('other lists hash the text in the list language, under their own prefix', () => {
    const o = { id: 'e', title: 'Can say hello', language: 'en' as const, translations: { ar: { title: 'يقول مرحبا' } } };
    const p = pickFramework(o, { level: 'A1', courseName: 'English' }, { country: 'EG' }) as Picked;
    const k = unitKeyOf(o, p);
    expect(k).toMatch(/^tx:cefr:A1:english:[0-9a-f]{24}$/);
    expect(k).toBe(unitKeyOf({ ...o, translations: undefined }, p));
  });
});

describe('the run per list (embeddings only by default; the AI prompt names the list)', () => {
  const a1 = candidatesOf('cefr', 'english', 'A1');
  const idx = new Map(a1.map((c, i) => [c.passage, i]));
  const dim = a1.length + 1;
  const fakeEmbed: EmbedClient = {
    model: 'fake-e5',
    embed: async (texts) => texts.map((t) => {
      const v = new Float32Array(dim); v[dim - 1] = 1;
      if (idx.has(t)) { v[idx.get(t)!] = 1; return v; }
      for (const m of t.matchAll(/near:(\S+?)@([\d.]+)/g)) v[a1.findIndex((c) => c.code === m[1])] = Number(m[2]);
      return v;
    }),
  };
  const obj = (id: string, title: string) => ({ id, institutionId: 'EG1', curriculumId: 'CUR1', title, language: 'en' });
  beforeEach(() => {
    Object.assign(store, { objectives: [], curricula: [{ id: 'CUR1', level: 'A1', courseName: 'English' }, { id: 'CUR2', level: 'Grade 4', courseName: 'Math' }], schools: [{ id: 'EG1', country: 'EG' }], linkWrites: [], decisionWrites: [] });
  });

  it('links Egyptian A1 English to CEFR, writes the list key, counts waiting objectives, and calls no AI by default', async () => {
    const [c0, c1] = a1;
    store.objectives = [obj('o1', `near:${c0.code}@1`), obj('u1', `near:${c0.code}@1 near:${c1.code}@1`), { ...obj('m1', 'Place value'), curriculumId: 'CUR2' }];
    const ai = vi.fn();
    const r = await runOutcomeMap({ dryRun: false }, { embed: fakeEmbed, ai, prices: { input: 1, output: 4 } });
    expect(ai).not.toHaveBeenCalled();
    expect(r.useAi).toBe(false);
    expect(r.ai.status).toBe('not_requested');
    expect(r.waiting).toEqual({ 'no_list_yet:eg-national:math': 1 });
    expect(r.byFramework.cefr).toMatchObject({ keys: 2, evaluated: 2, appliedByEmbedding: 1, unclear: 1 });
    expect(r.ai.wouldSend).toBe(1);
    expect(store.linkWrites).toHaveLength(1);
    expect(store.linkWrites[0].f).toMatchObject({ framework: 'cefr', outcomeCode: c0.code });
    expect(store.linkWrites[0].u.$set).toMatchObject({ subject: 'english', level: 'A1', method: 'embedding' });
    expect(store.linkWrites[0].u.$set.nafsGrade).toBeUndefined();
    expect(store.decisionWrites[0].f).toMatchObject({ framework: 'cefr' });
  });

  it('with useAi the CEFR prompt names CEFR; the NAFS prompt stays word for word', async () => {
    const [c0, c1] = a1;
    store.objectives = [obj('u1', `near:${c0.code}@1 near:${c1.code}@1`)];
    const ai = vi.fn(async () => ({ text: `{"codes":["${c1.code}"],"confidence":0.9}`, inputTokens: 100, outputTokens: 20, model: 'ds' }));
    const r = await runOutcomeMap({ dryRun: false, useAi: true }, { embed: fakeEmbed, ai, prices: { input: 1, output: 4 }, env: {} as NodeJS.ProcessEnv });
    expect(ai).toHaveBeenCalledTimes(1);
    const [system] = ai.mock.calls[0] as unknown as [string];
    expect(system).toMatch(/CEFR/);
    expect(system).toMatch(/outcomes are in English/);
    expect(system).not.toMatch(/NAFS/);
    expect(r.byFramework.cefr.appliedByAi).toBe(1);
    expect(promptFor('nafs2026')).toBe(SYSTEM_PROMPT);
  });

  it('the framework filter runs one list only', async () => {
    store.objectives = [obj('o1', `near:${a1[0].code}@1`)];
    const r = await runOutcomeMap({ framework: 'nafs2026' }, { embed: fakeEmbed });
    expect(r.skipped).toEqual({ other_framework: 1 });
    expect(r.evaluated).toBe(0);
  });
});
