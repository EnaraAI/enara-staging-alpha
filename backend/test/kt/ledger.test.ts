import fs from 'fs';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './helpers';

// Knowledge tracing PR 3: the ledger writer, the projection and replay. Real local MongoDB, synthetic school, no AI provider.
// - idempotent reprocessing; several skills on one answer (blame split)
// - late evidence replays from its occurred_at (fresh replay_run_id) and equals in-order processing exactly
// - two invalidations of the same learner and skill never collide
// - the rebuild from the ledger equals the incremental state exactly, including the out-of-order case
// - the evidence processor writes the ledger in shadow mode and nothing when off
// - backfill dry run writes nothing; the report has tagging coverage per subject
// - PDPL: the ledger is anonymised, the state deleted, and only ktErasure.ts writes kt_ledger raw

type Models = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let M: Models;
let svc: typeof import('../../src/services/kt/ktService');
const SCHOOL = 'kt-ledger-school';
const DAY = 86_400_000;
const t0 = new Date('2026-10-01T09:00:00Z').getTime();
const at = (d: number) => new Date(t0 + d * DAY);
let n = 0;

beforeAll(async () => {
  await startDb('ledger');
  process.env.KT_ENGINE = 'shadow';
  M = {
    ...(await import('../../src/models/KtLedger')),
    ...(await import('../../src/models/LearningEvidence')),
    ...(await import('../../src/models/LearningEvent')),
    ...(await import('../../src/models/LearningObjective')),
    ...(await import('../../src/models/Assessment')),
    ...(await import('../../src/models/Institution')),
  };
  svc = await import('../../src/services/kt/ktService');
  await M.KtLedgerRow.createIndexes();
  await M.KtMasteryState.createIndexes();
  for (const [id, subjectId, pre] of [['sk-a', 'math', []], ['sk-b', 'math', ['sk-a']], ['sk-c', 'sci-physics', []]] as const) {
    await M.LearningObjective.create({ id, institutionId: SCHOOL, curriculumId: 'cur', code: id, title: id, subjectId, status: 'approved', prerequisiteObjectiveIds: pre });
  }
  await M.Assessment.collection.insertOne({
    id: 'asm-1', institutionId: SCHOOL, subject: 'Mathematics', title: 'Quiz', questions: [
      { id: 'q-mcq', type: 'multiple-choice', text: 'x', options: ['a', 'b', 'c', 'd'], objectiveIds: ['sk-a'] },
      { id: 'q-tf', type: 'true-false', text: 'x', objectiveIds: ['sk-a'] },
      { id: 'q-open', type: 'open-response', text: 'x', objectiveIds: ['sk-a', 'sk-b'] },
      { id: 'q-untagged', type: 'multiple-choice', text: 'x', options: ['a', 'b'] },
    ],
  });
  await M.Assessment.collection.insertOne({ id: 'asm-2', institutionId: SCHOOL, subject: 'Physics', title: 'Quiz 2', questions: [{ id: 'p1', type: 'short-answer', text: 'x', objectiveIds: ['sk-c'] }, { id: 'p2', type: 'short-answer', text: 'x' }] });
});
afterAll(async () => { delete process.env.KT_ENGINE; await stopDb(); });

/** One answer: a source event and one evidence row per objective. Returns the evidence ids. */
async function answer(studentId: string, o: { day: number; objectives: string[]; correct?: boolean; score?: number; q?: string; gradedBy?: 'rule' | 'ai' }) {
  n += 1;
  const eventId = `le-${n}`;
  await M.LearningEvent.create({ id: eventId, studentId, institutionId: SCHOOL, type: 'question_answered', source: 'assessment', verified: true, gradedBy: o.gradedBy ?? 'rule', refs: { assessmentId: 'asm-1', questionId: o.q ?? 'q-mcq' }, objectiveIds: o.objectives, at: at(o.day), outcome: { correct: o.correct }, processing: { evidence: 'done', attempts: 1 } });
  const ids: string[] = [];
  for (const objectiveId of o.objectives) {
    const id = `ev-${n}-${objectiveId}`;
    const score = o.score ?? (o.correct ? 1 : 0);
    await M.LearningEvidence.create({ id, institutionId: SCHOOL, studentId, objectiveId, sourceEventId: eventId, evidenceType: 'independent_assessment', result: score >= 1 ? 'correct' : score <= 0 ? 'incorrect' : 'partially_correct', normalizedScore: score, assistanceLevel: 'none', reliabilityWeight: 1, evidenceVersion: 'evidence-v3', occurredAt: at(o.day), recordedAt: new Date() });
    ids.push(id);
  }
  return ids;
}

const STATE_FIELDS = ['p_mastery', 'p_previous', 'l0', 'half_life', 'last_evidence_at', 'evidence_count', 'opportunities', 'opportunities_since_mastered', 'unaided_free_response_ok', 'last_source_evidence_id'] as const;
const pick = (s: Record<string, unknown> | null | undefined) => (s ? Object.fromEntries(STATE_FIELDS.map((k) => [k, s[k] instanceof Date ? (s[k] as Date).toISOString() : s[k]])) : null);
const stateOf = async (learner: string, skill: string) => pick(await M.KtMasteryState.findOne({ learner_id: learner, skill_id: skill }).lean());
async function rebuilt(learner: string, skill: string) {
  const m = await svc.ktReplay({ learnerId: learner, skillId: skill });
  return pick(m.get(`${learner}|${skill}`) as never);
}

describe('incremental writes', () => {
  it('applies new evidence once: rows, state, p_before / p_after on every row; reprocessing adds nothing', async () => {
    await answer('stu-1', { day: 0, objectives: ['sk-a'], correct: true });
    await answer('stu-1', { day: 1, objectives: ['sk-a'], correct: false, q: 'q-tf' });
    const r1 = await svc.syncLearner('stu-1', { institutionId: SCHOOL });
    expect(r1).toMatchObject({ applied: 2, late: 0, invalidated: 0 });
    const rows = await M.KtLedgerRow.find({ learner_id: 'stu-1' }).sort({ occurred_at: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows.map((r: { item_format: string }) => r.item_format)).toEqual(['mcq', 'true_false']);
    expect(rows[0].params.G).toBe(0.25);
    expect(rows[1].params.G).toBe(0.5);
    expect(rows[0].p_before).toBeCloseTo(0.2, 12);
    expect(rows[1].p_before).toBeLessThanOrEqual(rows[0].p_after); // forgetting toward L0 over a day
    expect(rows.every((r: { kind: string; replay_run_id: string; subject_id: string }) => r.kind === 'evidence' && r.replay_run_id === 'live' && r.subject_id === 'math')).toBe(true);
    const s = await M.KtMasteryState.findOne({ learner_id: 'stu-1', skill_id: 'sk-a' }).lean();
    expect(s.p_mastery).toBe(rows[1].p_after);
    expect(s.evidence_count).toBe(2);
    const r2 = await svc.syncLearner('stu-1', { institutionId: SCHOOL });
    expect(r2).toMatchObject({ applied: 0 });
    expect(await M.KtLedgerRow.countDocuments({ learner_id: 'stu-1' })).toBe(2);
    expect(await rebuilt('stu-1', 'sk-a')).toEqual(await stateOf('stu-1', 'sk-a'));
  });

  it('one wrong answer on two skills splits the blame by 1 - P(L); a right one credits both fully', async () => {
    await answer('stu-2', { day: 0, objectives: ['sk-a'], correct: true });
    await answer('stu-2', { day: 0.1, objectives: ['sk-a'], correct: true });
    await svc.syncLearner('stu-2', { institutionId: SCHOOL });
    await answer('stu-2', { day: 0.2, objectives: ['sk-a', 'sk-b'], correct: false, q: 'q-open' });
    await svc.syncLearner('stu-2', { institutionId: SCHOOL });
    const wrong = await M.KtLedgerRow.find({ learner_id: 'stu-2', source_evidence_id: /^ev-\d+-sk-[ab]$/, occurred_at: at(0.2) }).lean();
    const byskill = Object.fromEntries(wrong.map((r: { skill_id: string; blame: number }) => [r.skill_id, r.blame]));
    expect(byskill['sk-a'] + byskill['sk-b']).toBeCloseTo(1, 12);
    expect(byskill['sk-b']).toBeGreaterThan(byskill['sk-a']); // sk-a was stronger, so sk-b takes more of the blame
    expect(wrong.every((r: { item_format: string; params: { G: number } }) => r.item_format === 'free_response' && r.params.G === 0.02)).toBe(true);
    // sk-b started from L0_eff (its prerequisite sk-a was below 0.95)
    const b = await M.KtLedgerRow.findOne({ learner_id: 'stu-2', skill_id: 'sk-b' }).lean();
    expect(b.params.L0).toBeLessThan(0.2);
    // ...and learns at T_eff (prerequisite-scaled), stored on the row so a rebuild reproduces it; sk-a has no prerequisite
    expect(b.params.T).toBeLessThan(0.1);
    expect(wrong.find((r: { skill_id: string }) => r.skill_id === 'sk-a').params.T).toBe(0.1);
    await answer('stu-2', { day: 0.3, objectives: ['sk-a', 'sk-b'], correct: true, q: 'q-open' });
    await svc.syncLearner('stu-2', { institutionId: SCHOOL });
    const right = await M.KtLedgerRow.find({ learner_id: 'stu-2', occurred_at: at(0.3) }).lean();
    expect(right.map((r: { blame: number }) => r.blame)).toEqual([1, 1]);
  });

  it('an AI-graded answer carries confidence 0.8', async () => {
    await answer('stu-ai', { day: 0, objectives: ['sk-c'], score: 0.5, gradedBy: 'ai' });
    await svc.syncLearner('stu-ai', { institutionId: SCHOOL });
    const r = await M.KtLedgerRow.findOne({ learner_id: 'stu-ai' }).lean();
    expect(r).toMatchObject({ confidence: 0.8, score: 0.5, subject_id: 'sci-physics' });
  });
});

describe('out of order and invalidation', () => {
  it('late evidence replays from its occurred_at and equals in-order processing exactly; the rebuild equals both', async () => {
    // Learner A gets day 0 and day 10, then a late day 5 answer. Learner B gets the same answers in time order.
    await answer('stu-late', { day: 0, objectives: ['sk-a'], correct: true });
    await answer('stu-late', { day: 10, objectives: ['sk-a'], correct: true });
    await svc.syncLearner('stu-late', { institutionId: SCHOOL });
    const [late] = await answer('stu-late', { day: 5, objectives: ['sk-a'], correct: false, q: 'q-tf' });
    const r = await svc.syncLearner('stu-late', { institutionId: SCHOOL });
    expect(r).toMatchObject({ late: 1, applied: 0 });
    await answer('stu-order', { day: 0, objectives: ['sk-a'], correct: true });
    await answer('stu-order', { day: 5, objectives: ['sk-a'], correct: false, q: 'q-tf' });
    await answer('stu-order', { day: 10, objectives: ['sk-a'], correct: true });
    await svc.syncLearner('stu-order', { institutionId: SCHOOL });
    const a = await stateOf('stu-late', 'sk-a');
    const b = await stateOf('stu-order', 'sk-a');
    const { last_source_evidence_id: la, ...restA } = a!;
    const { last_source_evidence_id: lb, ...restB } = b!;
    expect(restA).toEqual(restB);
    expect(String(la)).toMatch(/sk-a$/);
    expect(String(lb)).toMatch(/sk-a$/);
    expect(await rebuilt('stu-late', 'sk-a')).toEqual(a);
    expect(await rebuilt('stu-order', 'sk-a')).toEqual(b);
    // The late answer has its own evidence row; the day-10 answer got a replay row under a fresh run id.
    const lateRow = await M.KtLedgerRow.findOne({ source_evidence_id: late, kind: 'evidence' }).lean();
    expect(lateRow.replay_run_id).toBe('live');
    const replay = await M.KtLedgerRow.find({ learner_id: 'stu-late', kind: 'replay' }).lean();
    expect(replay).toHaveLength(1);
    expect(replay[0].replay_run_id).toMatch(/^run_/);
    expect(replay[0].occurred_at.toISOString()).toBe(at(10).toISOString());
    // The replay row's numbers equal the in-order learner's day-10 row.
    const orderRow = await M.KtLedgerRow.findOne({ learner_id: 'stu-order', occurred_at: at(10) }).lean();
    expect(replay[0].p_after).toBe(orderRow.p_after);
  });

  it('two invalidations never collide; the state then equals in-order processing without the invalidated answers', async () => {
    const [e1] = await answer('stu-inv', { day: 0, objectives: ['sk-a'], correct: true });
    const [e2] = await answer('stu-inv', { day: 1, objectives: ['sk-a'], correct: false, q: 'q-tf' });
    const [e3] = await answer('stu-inv', { day: 2, objectives: ['sk-a'], correct: false });
    await answer('stu-inv', { day: 3, objectives: ['sk-a'], correct: true });
    await svc.syncLearner('stu-inv', { institutionId: SCHOOL });
    const { invalidateEvidence } = await import('../../src/services/evidenceProcessor');
    await invalidateEvidence(e2, 'teacher-1', 'regraded');
    await invalidateEvidence(e3, 'teacher-1', 'wrong key');
    const inv = await M.KtLedgerRow.find({ learner_id: 'stu-inv', kind: 'invalidation' }).lean();
    expect(inv).toHaveLength(2);
    expect(new Set(inv.map((r: { replay_run_id: string }) => r.replay_run_id)).size).toBe(2);
    expect(inv[0].note).toMatch(/^teacher-1: /);
    // Reference: the same learner without the two invalidated answers.
    await answer('stu-inv-ref', { day: 0, objectives: ['sk-a'], correct: true });
    await answer('stu-inv-ref', { day: 3, objectives: ['sk-a'], correct: true });
    await svc.syncLearner('stu-inv-ref', { institutionId: SCHOOL });
    const { last_source_evidence_id: _a, ...a } = (await stateOf('stu-inv', 'sk-a'))!;
    const { last_source_evidence_id: _b, ...b } = (await stateOf('stu-inv-ref', 'sk-a'))!;
    void _a; void _b;
    expect(a).toEqual(b);
    expect(await rebuilt('stu-inv', 'sk-a')).toEqual(await stateOf('stu-inv', 'sk-a'));
    // Nothing was edited: the invalidated answers' evidence rows are still there.
    expect(await M.KtLedgerRow.countDocuments({ source_evidence_id: { $in: [e1, e2, e3] }, kind: 'evidence' })).toBe(3);
    // Syncing again changes nothing.
    expect(await svc.syncLearner('stu-inv', { institutionId: SCHOOL })).toMatchObject({ applied: 0, invalidated: 0 });
  });

  it('the rebuild of every learner and skill equals the incremental state, and writing it changes nothing', async () => {
    const all = await svc.ktReplay({});
    expect(all.size).toBeGreaterThan(5);
    for (const [k, doc] of all) {
      const [learner, skill] = k.split('|');
      expect(pick(doc as never), k).toEqual(await stateOf(learner, skill));
    }
    const before = await M.KtMasteryState.find({}).sort({ learner_id: 1, skill_id: 1 }).lean();
    await svc.ktReplay({ write: true });
    const after = await M.KtMasteryState.find({}).sort({ learner_id: 1, skill_id: 1 }).lean();
    expect(after.map(pick)).toEqual(before.map(pick));
  });
});

describe('wiring and switch', () => {
  it('KT_ENGINE off: nothing is written; shadow: the evidence processor writes the ledger after the evidence', async () => {
    await M.Institution.create({ id: SCHOOL, name: 'KT school', features: { learning_intelligence_enabled: true, mastery_tracking_enabled: true } });
    (await import('../../src/services/featureFlags')).forgetFeatureFlags(); // the school was read (and cached) before it existed
    expect(svc.ktMode(SCHOOL, { KT_ENGINE: 'off', KT_ENGINE_ON_SCHOOLS: SCHOOL } as never)).toBe('off');
    expect(svc.ktMode(SCHOOL, { KT_ENGINE: 'shadow', KT_ENGINE_ON_SCHOOLS: `x,${SCHOOL}` } as never)).toBe('on');
    expect(svc.ktMode('other', { KT_ENGINE: 'shadow', KT_ENGINE_ON_SCHOOLS: SCHOOL } as never)).toBe('shadow');
    expect(svc.ktMode(SCHOOL, {} as never)).toBe('off');
    expect(svc.ktMode(SCHOOL, { KT_ENGINE: 'bogus' } as never)).toBe('off');
    const { processPendingEvidence } = await import('../../src/services/evidenceProcessor');
    const event = (id: string, studentId: string) => ({ id, studentId, institutionId: SCHOOL, type: 'question_answered', source: 'assessment', verified: true, gradedBy: 'rule', refs: { assessmentId: 'asm-1', questionId: 'q-mcq' }, objectiveIds: ['sk-a'], at: at(20), outcome: { correct: true }, processing: { evidence: 'pending', attempts: 0 } });
    process.env.KT_ENGINE = 'off';
    await M.LearningEvent.create(event('le-off', 'stu-off'));
    await processPendingEvidence({ studentId: 'stu-off' });
    expect(await M.LearningEvidence.countDocuments({ studentId: 'stu-off' })).toBe(1);
    expect(await M.KtLedgerRow.countDocuments({ learner_id: 'stu-off' })).toBe(0);
    process.env.KT_ENGINE = 'shadow';
    await M.LearningEvent.create(event('le-on', 'stu-wired'));
    await processPendingEvidence({ studentId: 'stu-wired' });
    expect(await M.KtLedgerRow.countDocuments({ learner_id: 'stu-wired', kind: 'evidence' })).toBe(1);
    expect(await M.KtMasteryState.countDocuments({ learner_id: 'stu-wired' })).toBe(1);
  });
});

describe('backfill', () => {
  it('the dry run counts and writes nothing; the real run applies; the report has tagging coverage per subject', async () => {
    const { ktBackfill } = await import('../../src/services/kt/backfill');
    const before = await M.KtLedgerRow.countDocuments({});
    const dry = await ktBackfill({ dryRun: true, institutionId: SCHOOL, report: true });
    expect(dry.evidenceToApply).toBeGreaterThanOrEqual(1); // stu-off's evidence was written while KT was off
    expect(await M.KtLedgerRow.countDocuments({})).toBe(before);
    const math = dry.coverage!.bySubject.find((c) => c.subject === 'Mathematics')!;
    expect(math).toEqual({ subject: 'Mathematics', items: 4, tagged: 3, share: 0.75 });
    expect(dry.coverage!.bySubject.find((c) => c.subject === 'Physics')).toEqual({ subject: 'Physics', items: 2, tagged: 1, share: 0.5 });
    expect(dry.coverage!.overall).toEqual({ subject: 'all', items: 6, tagged: 4, share: 0.667 });
    const real = await ktBackfill({ dryRun: false, institutionId: SCHOOL, report: true });
    expect(real.applied).toBe(dry.evidenceToApply);
    expect(real.size!.ledgerRows).toBeGreaterThan(before);
    const again = await ktBackfill({ dryRun: true, institutionId: SCHOOL });
    expect(again.evidenceToApply).toBe(0);
  });
});

describe('PDPL', () => {
  it('anonymises the learner in kt_ledger (quotes dropped) and deletes the state', async () => {
    const { anonymiseKtLedger } = await import('../../src/services/kt/ktErasure');
    const rows = await M.KtLedgerRow.countDocuments({ learner_id: 'stu-1' });
    const r = await anonymiseKtLedger('stu-1');
    expect(r.anonymised.kt_ledger).toBe(rows);
    expect(r.removed.kt_mastery_state).toBe(1);
    expect(await M.KtLedgerRow.countDocuments({ learner_id: 'stu-1' })).toBe(0);
    expect(await M.KtMasteryState.countDocuments({ learner_id: 'stu-1' })).toBe(0);
    const anon = await M.KtLedgerRow.find({ anonymised: true }).lean();
    expect(anon).toHaveLength(rows);
    expect(new Set(anon.map((x: { learner_id: string }) => x.learner_id)).size).toBe(1);
    expect(anon[0].learner_id).toMatch(/^anon-kt-/);
    expect(await anonymiseKtLedger('nobody')).toEqual({ anonymised: {}, removed: {} });
  });
  it('studentErasure calls it, and only services/kt/ktErasure.ts touches the raw kt_ledger collection', () => {
    const src = path.join(__dirname, '../../src');
    const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []));
    const raw = /KtLedgerRow\s*\.\s*collection\b|collection\(\s*['"]kt_ledger['"]/;
    const hits = files(src).filter((f) => raw.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(src, f));
    expect(hits).toEqual([path.join('services', 'kt', 'ktErasure.ts')]);
    expect(fs.readFileSync(path.join(src, 'services/studentErasure.ts'), 'utf8')).toMatch(/anonymiseKtLedger\(sid\)/);
  });
});
