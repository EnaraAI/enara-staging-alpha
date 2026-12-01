import { randomUUID } from 'crypto';
import { AppError } from '../../middleware/errorHandler';
import { Assessment } from '../../models/Assessment';
import { CourseInstance } from '../../models/CourseInstance';
import { Curriculum } from '../../models/Curriculum';
import { LearningObjective } from '../../models/LearningObjective';
import { generateAssessmentDraft } from '../../services/educatorAi';
import { logger } from '../../utils/logging';
import { SaSpec, type ISaSpec } from '../models';

// Table of specifications (Saudi pack PR 3, docs/saudi/SAUDI_PACK.md): the standard two-way table, topics (the subject's learning
// objectives) down the side and the Bloom levels تذكر، فهم، تطبيق، تحليل، تركيب، تقويم across the top. Items in a cell = topic weight
// x level weight x total items (rounded so the table adds up exactly: largest remainders). The generator fills each cell from the
// school's own questions that carry that objective and Bloom level (every question has a revised Bloom level, models/Assessment.ts);
// when the teacher asks, the cells still short are drafted through the AI gateway (one call per topic). Whatever is still missing
// is a coverage warning. The result is a draft test for the teacher to review.
export type Actor = { id: string; role: string };
// Order and names of the columns. Stored levels are the revised taxonomy (1 remember ... 6 create): تركيب = create (6), تقويم = evaluate (5).
export const SPEC_LEVELS: { level: number; label: string }[] = [
  { level: 1, label: 'تذكر' }, { level: 2, label: 'فهم' }, { level: 3, label: 'تطبيق' }, { level: 4, label: 'تحليل' }, { level: 6, label: 'تركيب' }, { level: 5, label: 'تقويم' },
];
/** An editable starting point for the level weights (no official distribution exists; ENARA default). */
export const DEFAULT_LEVEL_WEIGHTS: Record<number, number> = { 1: 20, 2: 25, 3: 25, 4: 15, 6: 5, 5: 10 };
const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');

export interface SpecTopic { objectiveId: string; title: string; weight: number }
export interface SpecLevel { level: number; weight: number }

/** The table: items per cell (topic x level), exact totals by largest remainders. Pure. */
export function computeTable(topics: SpecTopic[], levels: SpecLevel[], total: number) {
  const tw = topics.reduce((s, t) => s + t.weight, 0); const lw = levels.reduce((s, l) => s + l.weight, 0);
  const cells = topics.map((t) => levels.map((l) => ({ objectiveId: t.objectiveId, level: l.level, exact: tw && lw ? (t.weight / tw) * (l.weight / lw) * total : 0, items: 0 })));
  const flat = cells.flat();
  // Row (topic) and column (level) totals first, each by largest remainders; then the cells: floors, and the remaining items one by
  // one to the cell with the largest remainder whose row and column are both still under their totals (then row only, then any).
  const apportion = (shares: number[]) => {
    const exact = shares.map((x) => x * total); const out = exact.map((x) => Math.floor(x + 1e-9));
    let r = total - out.reduce((a, b) => a + b, 0);
    for (const i of exact.map((x, k) => ({ k, f: x - Math.floor(x + 1e-9) })).filter((x) => shares[x.k] > 0).sort((a, b) => b.f - a.f || a.k - b.k).map((x) => x.k)) { if (r <= 0) break; out[i] += 1; r -= 1; }
    return out;
  };
  const rowT = tw && lw ? apportion(topics.map((t) => t.weight / tw)) : topics.map(() => 0);
  const colT = tw && lw ? apportion(levels.map((l) => l.weight / lw)) : levels.map(() => 0);
  for (const c of flat) c.items = Math.floor(c.exact + 1e-9);
  const rowSum = (i: number) => cells[i].reduce((s, c) => s + c.items, 0);
  const colSum = (j: number) => cells.reduce((s, row) => s + row[j].items, 0);
  for (let left = (tw && lw ? total : 0) - flat.reduce((s, c) => s + c.items, 0); left > 0; left--) {
    const all = cells.flatMap((row, i) => row.map((c, j) => ({ c, i, j, r: c.exact - c.items }))).filter((x) => x.c.exact > 0);
    const pick = (xs: typeof all) => xs.sort((a, b) => b.r - a.r || a.i - b.i || a.j - b.j)[0];
    const best = pick(all.filter((x) => rowSum(x.i) < rowT[x.i] && colSum(x.j) < colT[x.j])) ?? pick(all.filter((x) => rowSum(x.i) < rowT[x.i])) ?? pick(all);
    if (!best) break;
    best.c.items += 1;
  }
  return {
    cells: cells.map((row) => row.map((c) => ({ objectiveId: c.objectiveId, level: c.level, items: c.items, exact: Math.round(c.exact * 100) / 100 }))),
    rowTotals: cells.map((row) => row.reduce((s, c) => s + c.items, 0)),
    colTotals: levels.map((_, j) => cells.reduce((s, row) => s + row[j].items, 0)),
    total: flat.reduce((s, c) => s + c.items, 0),
    topicPct: topics.map((t) => (tw ? Math.round((t.weight / tw) * 1000) / 10 : 0)),
    levelPct: levels.map((l) => (lw ? Math.round((l.weight / lw) * 1000) / 10 : 0)),
  };
}

async function curriculaInScope(actor: Actor, institutionId: string) {
  const own = actor.role === 'teacher' ? (await CourseInstance.find({ institutionId, instructorIds: actor.id }).select('curriculumId').lean()).map((c) => c.curriculumId).filter(Boolean) as string[] : null;
  return Curriculum.find({ institutionId, ...(own ? { id: { $in: own } } : {}) }).select('id name courseName').lean();
}

/** The subjects a person may build for, each with its objectives and the default weights. */
export async function specOptions(actor: Actor, institutionId: string) {
  const curricula = await curriculaInScope(actor, institutionId);
  const objectives = await LearningObjective.find({ institutionId, curriculumId: { $in: curricula.map((c) => c.id) }, status: 'approved' }).select('id curriculumId code title').sort({ code: 1 }).lean();
  return {
    levels: SPEC_LEVELS.map((l) => ({ ...l, weight: DEFAULT_LEVEL_WEIGHTS[l.level] })),
    subjects: curricula.map((c) => ({ curriculumId: c.id, name: c.courseName || c.name, topics: objectives.filter((o) => o.curriculumId === c.id).map((o) => ({ objectiveId: o.id, title: o.title, weight: 1 })) })),
    note: 'أوزان المستويات قيم افتراضية قابلة للتعديل من المعلم.',
  };
}

/** Checks a spec from the request against the school's objectives. */
async function checked(actor: Actor, institutionId: string, raw: Record<string, unknown>) {
  const curricula = await curriculaInScope(actor, institutionId);
  const cur = curricula.find((c) => c.id === raw.curriculumId);
  if (!cur) throw bad('اختر مادة من موادك');
  const title = typeof raw.title === 'string' ? raw.title.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 120) : '';
  if (!title) throw bad('عنوان الاختبار مطلوب');
  const total = Number(raw.totalItems);
  if (!Number.isInteger(total) || total < 1 || total > 100) throw bad('عدد الأسئلة من 1 إلى 100');
  const objs = await LearningObjective.find({ institutionId, curriculumId: cur.id }).select('id title').lean();
  const topics = (Array.isArray(raw.topics) ? raw.topics : []).slice(0, 30).map((t, i) => {
    const o = (t ?? {}) as Record<string, unknown>;
    const obj = objs.find((x) => x.id === o.objectiveId);
    const w = Number(o.weight);
    if (!obj) throw bad(`الموضوع ${i + 1}: هدف غير موجود في هذه المادة`);
    if (!Number.isFinite(w) || w < 0 || w > 1000) throw bad(`الموضوع ${i + 1}: وزن غير صالح`);
    return { objectiveId: obj.id, title: obj.title, weight: Math.round(w * 100) / 100 };
  }).filter((t) => t.weight > 0);
  if (!topics.length) throw bad('أعطِ موضوعاً واحداً على الأقل وزناً أكبر من صفر');
  if (new Set(topics.map((t) => t.objectiveId)).size !== topics.length) throw bad('موضوع مكرر في الجدول');
  const levels = SPEC_LEVELS.map((l) => {
    const found = (Array.isArray(raw.levels) ? raw.levels : []).find((x) => Number((x as Record<string, unknown>)?.level) === l.level) as Record<string, unknown> | undefined;
    const w = Number(found?.weight ?? 0);
    if (!Number.isFinite(w) || w < 0 || w > 1000) throw bad(`مستوى ${l.label}: وزن غير صالح`);
    return { level: l.level, weight: Math.round(w * 100) / 100 };
  });
  if (!levels.some((l) => l.weight > 0)) throw bad('أعطِ مستوى واحداً على الأقل وزناً أكبر من صفر');
  return { curriculumId: cur.id, subject: cur.courseName || cur.name, title, totalItems: total, topics, levels };
}

type PoolQ = { key: string; text: string; type: string; options?: string[]; correctAnswer?: unknown; acceptedAnswers?: string[]; explanation?: string; points?: number; topic?: string; objectiveId: string; level: number; difficulty?: number; source?: string; from: string };
/** The school's own questions for a subject, each with one objective and a Bloom level (the spec's own drafts excluded). */
async function pool(institutionId: string, curriculumId: string, exclude?: string): Promise<PoolQ[]> {
  // Tests built from a table (AS-SPEC-*) are not a source: their AI drafts are not reviewed yet, and they would copy each other.
  const tests = await Assessment.find({ institutionId, curriculumId, id: { $not: /^AS-SPEC-/, ...(exclude ? { $ne: exclude } : {}) } }).select('id lifecycle questions').lean();
  const seen = new Set<string>(); const out: PoolQ[] = [];
  for (const t of tests) for (const q of t.questions ?? []) {
    const oid = q.objectiveIds?.[0]; const level = q.cognitiveLevel;
    if (!oid || !level || q.type === 'engine' || q.type === 'open-response' || (q.source === 'ai' && t.lifecycle !== 'published')) continue;
    const key = q.text.replace(/\s+/g, ' ').trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, text: q.text, type: q.type, options: q.options, correctAnswer: q.correctAnswer, acceptedAnswers: q.acceptedAnswers, explanation: q.explanation, points: q.points, topic: q.topic, objectiveId: oid, level, difficulty: q.difficulty, source: q.source, from: t.id });
  }
  return out;
}

const view = (s: ISaSpec) => ({ id: s.id, title: s.title, subject: s.subject, curriculumId: s.curriculumId, totalItems: s.totalItems, topics: s.topics, levels: s.levels, assessmentId: s.assessmentId ?? null, build: s.build ?? null, updatedAt: s.updatedAt ?? null });

/** The table and how many of the school's questions fit each cell (before saving). */
export async function previewSpec(actor: Actor, institutionId: string, raw: Record<string, unknown>, exclude?: string) {
  const s = await checked(actor, institutionId, raw);
  const table = computeTable(s.topics, s.levels, s.totalItems);
  const p = await pool(institutionId, s.curriculumId, exclude);
  const available = s.topics.map((t) => s.levels.map((l) => p.filter((q) => q.objectiveId === t.objectiveId && q.level === l.level).length));
  return { ...s, labels: SPEC_LEVELS, table, available, warnings: coverageWarnings(s.topics, s.levels, table.cells, available, 'available') };
}

/** Plain-language warnings: cells the questions cannot fill, topics or levels that the rounding left empty. */
export function coverageWarnings(topics: SpecTopic[], levels: SpecLevel[], cells: { items: number }[][], have: number[][], mode: 'available' | 'filled'): string[] {
  const label = (lv: number) => SPEC_LEVELS.find((x) => x.level === lv)?.label ?? String(lv);
  const w: string[] = [];
  topics.forEach((t, i) => levels.forEach((l, j) => {
    const need = cells[i][j].items; const got = have[i]?.[j] ?? 0;
    if (need > got) w.push(`«${t.title}» × ${label(l.level)}: ${mode === 'available' ? 'يتوفر' : 'تمّ'} ${got} من ${need}`);
  }));
  topics.forEach((t, i) => { if (t.weight > 0 && cells[i].every((c) => !c.items)) w.push(`الموضوع «${t.title}» لم يحصل على أي سؤال بعد التقريب؛ زد عدد الأسئلة أو وزنه`); });
  levels.forEach((l, j) => { if (l.weight > 0 && cells.every((row) => !row[j].items)) w.push(`مستوى ${label(l.level)} لم يحصل على أي سؤال بعد التقريب`); });
  return w;
}

export async function saveSpec(actor: Actor, institutionId: string, raw: Record<string, unknown>, id?: string) {
  const s = await checked(actor, institutionId, raw);
  if (id) {
    const doc = await mySpec(actor, institutionId, id);
    Object.assign(doc, s, { updatedBy: actor.id });
    await doc.save();
    return view(doc.toObject() as ISaSpec);
  }
  const doc = await SaSpec.create({ id: `sas_${randomUUID().replace(/-/g, '')}`, institutionId, ...s, createdBy: actor.id });
  return view(doc.toObject() as ISaSpec);
}

async function mySpec(actor: Actor, institutionId: string, id: string) {
  const doc = await SaSpec.findOne({ id: String(id).slice(0, 80), institutionId, ...(actor.role === 'teacher' ? { createdBy: actor.id } : {}) });
  if (!doc) throw new AppError('Spec not found', 404, 'NOT_FOUND');
  return doc;
}

export async function listSpecs(actor: Actor, institutionId: string) {
  const rows = await SaSpec.find({ institutionId, ...(actor.role === 'teacher' ? { createdBy: actor.id } : {}) }).sort({ updatedAt: -1 }).limit(50).lean();
  return { specs: rows.map((r) => view(r as unknown as ISaSpec)) };
}

export async function getSpec(actor: Actor, institutionId: string, id: string) {
  const doc = await mySpec(actor, institutionId, id);
  const s = doc.toObject() as ISaSpec;
  const prev = await previewSpec(actor, institutionId, s as unknown as Record<string, unknown>, s.assessmentId);
  const test = s.assessmentId ? await Assessment.findOne({ institutionId, id: s.assessmentId }).select('id title lifecycle questions').lean() : null;
  return { spec: view(s), ...prev, test: test ? { id: test.id, title: test.title, lifecycle: test.lifecycle, questions: (test.questions ?? []).map((q) => ({ id: q.id, text: q.text, type: q.type, options: q.options ?? [], objectiveId: q.objectiveIds?.[0] ?? null, level: q.cognitiveLevel ?? null, source: q.source ?? null })) } : null };
}

/** Builds the draft test to the table: the school's questions first, then (useAi) one AI draft call per topic still short. */
export async function buildFromSpec(actor: Actor, institutionId: string, id: string, opts: { useAi?: boolean } = {}) {
  const doc = await mySpec(actor, institutionId, id);
  const s = doc.toObject() as ISaSpec;
  const table = computeTable(s.topics, s.levels, s.totalItems);
  const p = await pool(institutionId, s.curriculumId, s.assessmentId);
  const used = new Set<string>();
  const chosen: (PoolQ & { want: number })[] = [];
  const filled = s.topics.map(() => s.levels.map(() => 0));
  s.topics.forEach((t, i) => s.levels.forEach((l, j) => {
    const need = table.cells[i][j].items;
    for (const q of p.filter((x) => x.objectiveId === t.objectiveId && x.level === l.level && !used.has(x.key)).slice(0, need)) { used.add(q.key); chosen.push({ ...q, want: l.level }); filled[i][j] += 1; }
  }));
  let aiAdded = 0; const aiProblems: string[] = [];
  if (opts.useAi) {
    for (const [i, t] of s.topics.entries()) {
      const short = s.levels.map((l, j) => ({ level: l.level, n: table.cells[i][j].items - filled[i][j] })).filter((x) => x.n > 0);
      const n = short.reduce((a, x) => a + x.n, 0);
      if (!n) continue;
      const brief = `اكتب ${n} أسئلة اختيار من متعدد بالعربية الفصحى عن «${t.title}» بهذا الترتيب: ${short.map((x) => `${x.n} على مستوى ${SPEC_LEVELS.find((l) => l.level === x.level)!.label}`).join('، ')}.`;
      try {
        const d = await generateAssessmentDraft({ institutionId, curriculumId: s.curriculumId, objectiveIds: [t.objectiveId], brief, language: 'ar', difficulty: 'Medium', counts: { 'multiple-choice': n, 'true-false': 0, 'short-answer': 0, 'open-response': 0 }, allowOpen: false });
        const wants = short.flatMap((x) => Array(x.n).fill(x.level) as number[]);
        d.questions.slice(0, n).forEach((q, k) => {
          const level = wants[k]; const j = s.levels.findIndex((l) => l.level === level);
          const qq = q as unknown as { text: string; type: string; options?: string[]; correctAnswer?: unknown; explanation?: string; points?: number; difficulty?: number };
          chosen.push({ key: `ai:${k}:${qq.text}`, text: qq.text, type: qq.type, options: qq.options, correctAnswer: qq.correctAnswer, explanation: qq.explanation, points: qq.points, objectiveId: t.objectiveId, level, difficulty: qq.difficulty, source: 'ai', from: 'ai', want: level });
          filled[i][j] += 1; aiAdded += 1;
        });
      } catch (e) {
        const { aiNotice } = await import('../analysis/plans');
        aiProblems.push(aiNotice(e) ?? `تعذّرت صياغة أسئلة «${t.title}» بالذكاء الاصطناعي`);
        logger.info('sa_spec_ai_unavailable', { institutionId, code: (e as { code?: string }).code ?? 'error' });
      }
    }
  }
  // Questions grouped by level, in the table's order of topics.
  const order = (q: PoolQ) => SPEC_LEVELS.findIndex((l) => l.level === q.level) * 100 + s.topics.findIndex((t) => t.objectiveId === q.objectiveId);
  const questions = chosen.sort((a, b) => order(a) - order(b)).map((q, k) => ({
    id: `q${k + 1}`, type: q.type, text: q.text, ...(q.options?.length ? { options: q.options } : {}), correctAnswer: q.correctAnswer as string, ...(q.acceptedAnswers?.length ? { acceptedAnswers: q.acceptedAnswers } : {}),
    explanation: q.explanation ?? '', points: q.points ?? 1, ...(q.topic ? { topic: q.topic } : {}), objectiveIds: [q.objectiveId], cognitiveLevel: q.level, ...(q.difficulty ? { difficulty: q.difficulty } : {}), source: (q.source === 'ai' ? 'ai' : 'manual') as 'ai' | 'manual',
  }));
  const warnings = [...coverageWarnings(s.topics, s.levels, table.cells, filled, 'filled'), ...aiProblems];
  const assessmentId = s.assessmentId ?? `AS-SPEC-${randomUUID().slice(0, 8)}`;
  const set = { title: s.title, subject: s.subject, institutionId, curriculumId: s.curriculumId, questions, lifecycle: 'draft', publishedVersion: 0, hasUnpublishedChanges: true, status: 'upcoming', assessmentKind: 'teacher_exam', language: 'ar', duration: Math.max(10, questions.length * 3), updatedBy: actor.id };
  const existing = await Assessment.findOne({ institutionId, id: assessmentId });
  if (existing && existing.lifecycle !== 'draft') throw new AppError('الاختبار المبني من هذا الجدول منشور؛ أنشئ جدولاً جديداً', 409, 'TEST_PUBLISHED');
  if (existing) { Object.assign(existing, set); await existing.save(); } else await Assessment.create({ id: assessmentId, createdBy: actor.id, ...set });
  const build = { at: new Date(), filled: filled.flat().reduce((a, b) => a + b, 0), total: table.total, aiAdded, coveragePct: table.total ? Math.round((filled.flat().reduce((a, b) => a + b, 0) / table.total) * 1000) / 10 : 0, warnings: warnings.slice(0, 40) };
  doc.assessmentId = assessmentId; doc.build = build; doc.updatedBy = actor.id;
  await doc.save();
  return { assessmentId, ...build, filledCells: filled };
}
