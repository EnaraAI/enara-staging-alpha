// Knowledge tracing service (plan §2 "Wiring", §1d-§1e): turns LearningEvidence into kt_ledger rows and kt_mastery_state.
// The numbers come from engine.ts only; this file does the database work.
//
// - Incremental: new evidence for a (learner, skill) after its last evidence is applied on top of the state (row kind 'evidence',
//   replay_run_id 'live').
// - Late or re-graded evidence (earlier than the skill's last evidence): the learner and skill are replayed from the evidence's
//   occurred_at under a fresh replay_run_id. The late evidence gets its 'evidence' row; every later evidence gets a 'replay' row.
//   The state then equals what in-order processing would have produced.
// - Invalidated evidence: an 'invalidation' row (fresh replay_run_id, so two invalidations never collide), then the same replay
//   without it.
// - ktReplay rebuilds the state from the ledger alone; a test checks it equals the incremental result exactly.
// Order is (occurred_at, source_evidence_id). Everything is per learner and skill. Nothing here throws into a student's action:
// the caller (evidenceProcessor) wraps it.
import { randomUUID } from 'crypto';
import { LearningEvidence } from '../../models/LearningEvidence';
import { LearningObjective } from '../../models/LearningObjective';
import { KtLearnerProfile, KtLedgerRow, KtMasteryState, KtSkillParams, LIVE_RUN, type IKtLedgerRow, type IKtMasteryState } from '../../models/KtLedger';
import { KT_THRESHOLDS, applyEvidence, blameSplit, guessEffective, initialState, isReview, masteryNow, tEffective, updateForgetFactor, type MasteryRule, type SkillState } from './engine';
import { ktTuning, ruleFor } from './config';
import { inputsFor, type KtInput } from './evidenceInputs';
import { KT_ENGINE_MODES, KT_PARAM_VERSION, resolveParams, type KtEngineMode, type KtParams } from './params';

export const UNASSIGNED_SUBJECT = 'unassigned';

/**
 * KT_ENGINE = off | shadow | on (default off); KT_ENGINE_ON_SCHOOLS = school ids that are 'on' while the rest follow KT_ENGINE.
 * off everywhere wins. Set on lms-test only (deploy/lms-test.flags.json); test.enara.app never has it.
 */
export function ktMode(institutionId?: string | null, env: NodeJS.ProcessEnv = process.env): KtEngineMode {
  const base = (KT_ENGINE_MODES as readonly string[]).includes(String(env.KT_ENGINE ?? '').trim()) ? (String(env.KT_ENGINE).trim() as KtEngineMode) : 'off';
  if (base === 'off') return 'off';
  const on = String(env.KT_ENGINE_ON_SCHOOLS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return institutionId && on.includes(institutionId) ? 'on' : base;
}

type SkillInfo = { id: string; subjectId: string; params: KtParams; prerequisites: { objectiveId: string; strength: number }[]; skillType: string; fitVersion?: string };

async function skillsById(ids: string[]): Promise<Map<string, SkillInfo>> {
  const rows = await LearningObjective.find({ id: { $in: [...new Set(ids)] } }).select('id subjectId subjectKey kt prerequisites prerequisiteObjectiveIds skillType').lean();
  // Fitted per-skill parameters (switch fittedParams, off by default): they replace the defaults; a skill's own kt params still win.
  const fits = ktTuning().fittedParams ? new Map((await KtSkillParams.find({ skill_id: { $in: rows.map((o) => o.id) } }).lean()).map((f) => [f.skill_id, f])) : new Map();
  return new Map(rows.map((o) => [o.id, {
    id: o.id,
    subjectId: o.subjectId || o.subjectKey || UNASSIGNED_SUBJECT,
    params: resolveParams({ ...(fits.has(o.id) ? { L0: fits.get(o.id)!.L0, T: fits.get(o.id)!.T, S: fits.get(o.id)!.S, H: fits.get(o.id)!.H } : {}), ...(o.kt ?? {}) }, { youngest: o.kt?.youngest === true, defaultH: ktTuning().defaultH }),
    ...(fits.has(o.id) ? { fitVersion: fits.get(o.id)!.fit_version } : {}),
    prerequisites: o.prerequisites?.length ? o.prerequisites : (o.prerequisiteObjectiveIds ?? []).map((objectiveId) => ({ objectiveId, strength: 1 })),
    skillType: o.skillType ?? 'recognition',
  }]));
}

const toEngine = (s: IKtMasteryState, hFactor = 1): SkillState => ({
  hFactor: hFactor === 1 ? undefined : hFactor,
  p: s.p_mastery, pPrevious: s.p_previous ?? null, l0: s.l0, halfLife: s.half_life, lastAt: new Date(s.last_evidence_at),
  evidenceCount: s.evidence_count, opportunities: s.opportunities, opportunitiesSinceMastered: s.opportunities_since_mastered,
  unaidedFreeResponseOk: Boolean(s.unaided_free_response_ok),
  mastered: typeof s.mastered === 'boolean' ? s.mastered : undefined, masteredAt: s.mastered_at ? new Date(s.mastered_at) : null,
  unaidedCorrectDays: s.unaided_correct_days ?? [], rightStreak: s.right_streak ?? 0,
});

const before = (a: { at: Date; id: string }, b: { at: Date; id: string }) => a.at.getTime() < b.at.getTime() || (a.at.getTime() === b.at.getTime() && a.id < b.id);

function stateDoc(learnerId: string, institutionId: string | null | undefined, subjectId: string, skillId: string, s: SkillState, lastId: string, paramVersion: string): Omit<IKtMasteryState, 'createdAt' | 'updatedAt'> {
  return {
    learner_id: learnerId, institution_id: institutionId ?? null, subject_id: subjectId, skill_id: skillId, p_mastery: s.p, p_previous: s.pPrevious,
    l0: s.l0, half_life: s.halfLife, last_evidence_at: s.lastAt!, evidence_count: s.evidenceCount, opportunities: s.opportunities,
    opportunities_since_mastered: s.opportunitiesSinceMastered, unaided_free_response_ok: s.unaidedFreeResponseOk, param_version: paramVersion,
    mastered: Boolean(s.mastered), mastered_at: s.masteredAt ?? null, unaided_correct_days: s.unaidedCorrectDays ?? [], right_streak: s.rightStreak ?? 0,
    last_source_evidence_id: lastId,
  };
}

async function saveState(doc: ReturnType<typeof stateDoc>) {
  await KtMasteryState.updateOne({ learner_id: doc.learner_id, skill_id: doc.skill_id }, { $set: doc }, { upsert: true });
}

/** One ledger row's engine input (what a rebuild replays). */
type RowInput = { id: string; at: Date; score: number; confidence: number; support: number; guess: number; blame: number; errorCause: IKtLedgerRow['error_cause']; freeResponse: boolean; T: number; S: number; L0: number; H0: number; F?: number };

const rowInput = (r: Pick<IKtLedgerRow, 'source_evidence_id' | 'occurred_at' | 'score' | 'confidence' | 'support' | 'blame' | 'error_cause' | 'free_response' | 'params'>): RowInput => ({
  id: r.source_evidence_id, at: new Date(r.occurred_at), score: r.score, confidence: r.confidence, support: r.support, guess: r.params.G,
  blame: r.blame ?? 1, errorCause: r.error_cause, freeResponse: Boolean(r.free_response), T: r.params.T, S: r.params.S, L0: r.params.L0, H0: r.params.H0 ?? r.params.H, F: r.params.F,
});

/** Runs a skill's inputs in order from a fresh state with the given starting level and half-life. Pure. */
export function runInputs(inputs: RowInput[], l0: number, h0: number, rule?: MasteryRule) {
  const t = ktTuning();
  const sorted = [...inputs].sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
  let state: SkillState = { ...initialState({ L0: l0, T: 0.1, S: 0.1, H: h0 }), l0, p: l0 };
  const steps: { input: RowInput; pBefore: number; pAfter: number; hBefore: number; hAfter: number; used: { L0: number; T: number; G: number; S: number; H: number } }[] = [];
  for (const x of sorted) {
    state = { ...state, hFactor: x.F && x.F !== 1 ? x.F : undefined }; // the learner's forgetting factor used live, from the row
    // The stored T is already T_eff (prerequisite-scaled at the time), so a replay reproduces it without the prerequisites.
    const r = applyEvidence(state, { L0: l0, T: x.T, S: x.S, H: h0 }, { at: x.at, score: x.score, confidence: x.confidence, support: x.support, formatGuess: x.guess, blame: x.blame, errorCause: x.errorCause, freeResponse: x.freeResponse }, [], { rule: rule ?? ruleFor('recognition', t), sticky: t.sticky });
    // The first evidence must not re-derive L0 from prerequisites: l0 is fixed for the skill.
    steps.push({ input: x, pBefore: r.pBefore, pAfter: r.pAfter, hBefore: r.halfLifeBefore, hAfter: r.halfLifeAfter, used: r.used });
    state = r.state;
  }
  return { state, steps };
}

function rowFor(input: KtInput, skill: SkillInfo, step: { pBefore: number; pAfter: number; hBefore: number; hAfter: number; used: { L0: number; T: number; G: number; S: number; H: number } }, blame: number, kind: IKtLedgerRow['kind'], run: string, h0: number): Partial<IKtLedgerRow> {
  return {
    learner_id: input.studentId, institution_id: input.institutionId ?? null, subject_id: skill.subjectId, skill_id: skill.id, source: input.source,
    item_format: input.format, item_key: input.itemKey ?? null, score: input.score, confidence: input.confidence, support: input.support, blame,
    error_cause: 'concept', occurred_at: input.occurredAt, recorded_at: new Date(), extractor_version: input.extractorVersion, param_version: KT_PARAM_VERSION,
    params: { ...step.used, H0: h0 }, p_before: step.pBefore, p_after: step.pAfter, half_life_before: step.hBefore, half_life_after: step.hAfter,
    source_evidence_id: input.evidenceId, kind, replay_run_id: run, free_response: input.format === 'free_response' || undefined, fit_version: skill.fitVersion,
  };
}

/** Live 'evidence' rows of a learner and skill that are not invalidated, as engine inputs. */
async function liveInputs(learnerId: string, skillId: string, paramVersion = KT_PARAM_VERSION) {
  const [rows, inval] = await Promise.all([
    KtLedgerRow.find({ learner_id: learnerId, skill_id: skillId, param_version: paramVersion, kind: 'evidence', replay_run_id: LIVE_RUN }).lean(),
    KtLedgerRow.find({ learner_id: learnerId, skill_id: skillId, param_version: paramVersion, kind: 'invalidation' }).select('source_evidence_id').lean(),
  ]);
  const gone = new Set(inval.map((r) => r.source_evidence_id));
  return rows.filter((r) => !gone.has(r.source_evidence_id));
}

/**
 * Replays one learner and skill from `from` under a fresh replay run. `trigger` (late evidence) gets its own 'evidence' row; the
 * other evidence at or after `from` gets 'replay' rows. The state is recomputed from all valid evidence and saved.
 */
async function replaySkill(learnerId: string, institutionId: string | null | undefined, skill: SkillInfo, from: Date, current: IKtMasteryState, trigger?: { input: KtInput; blame: number; T?: number; F?: number }) {
  const run = `run_${randomUUID().replace(/-/g, '')}`;
  const rows = await liveInputs(learnerId, skill.id);
  const h0 = rows[0]?.params.H0 ?? rows[0]?.params.H ?? skill.params.H;
  const inputs = rows.map(rowInput);
  if (trigger) inputs.push({ id: trigger.input.evidenceId, at: trigger.input.occurredAt, score: trigger.input.score, confidence: trigger.input.confidence, support: trigger.input.support, guess: typeof skill.params.G === 'number' ? skill.params.G : trigger.input.guess, blame: trigger.blame, errorCause: 'concept', freeResponse: trigger.input.format === 'free_response', T: trigger.T ?? skill.params.T, S: skill.params.S, L0: current.l0, H0: h0, F: trigger.F });
  const { state, steps } = runInputs(inputs, current.l0, h0, ruleFor(skill.skillType));
  const byId = new Map(rows.map((r) => [r.source_evidence_id, r]));
  const writes: Partial<IKtLedgerRow>[] = [];
  for (const st of steps) {
    if (st.input.at.getTime() < from.getTime()) continue;
    const isTrigger = trigger && st.input.id === trigger.input.evidenceId;
    if (isTrigger) { writes.push(rowFor(trigger!.input, skill, st, trigger!.blame, 'evidence', LIVE_RUN, h0)); continue; }
    const r = byId.get(st.input.id)!;
    writes.push({ ...r, _id: undefined, event_id: undefined, createdAt: undefined, recorded_at: new Date(), kind: 'replay', replay_run_id: run, p_before: st.pBefore, p_after: st.pAfter, half_life_before: st.hBefore, half_life_after: st.hAfter, params: { ...st.used, H0: h0 } } as Partial<IKtLedgerRow>);
  }
  for (const w of writes) for (const k of ['_id', 'event_id', 'createdAt']) delete (w as Record<string, unknown>)[k];
  if (writes.length) await KtLedgerRow.insertMany(writes, { ordered: true });
  const last = steps[steps.length - 1];
  if (last) await saveState(stateDoc(learnerId, institutionId ?? current.institution_id, skill.subjectId, skill.id, state, last.input.id, KT_PARAM_VERSION));
  else await KtMasteryState.updateOne({ learner_id: learnerId, skill_id: skill.id }, { $set: { ...stateDoc(learnerId, institutionId ?? current.institution_id, skill.subjectId, skill.id, { ...initialState({ L0: current.l0, T: 0.1, S: 0.1, H: h0 }), l0: current.l0, p: current.l0, lastAt: current.last_evidence_at }, '', KT_PARAM_VERSION), evidence_count: 0, opportunities: 0 } });
  return { run, rows: writes.length };
}

export interface SyncResult { applied: number; late: number; invalidated: number; skipped: number }

/**
 * Brings one learner's ledger and state up to date with their LearningEvidence: new evidence in time order (late evidence by
 * replay), then invalidations. Idempotent: evidence already in the ledger is skipped.
 */
export async function syncLearner(studentId: string, opts: { institutionId?: string | null; force?: boolean } = {}): Promise<SyncResult | null> {
  const result: SyncResult = { applied: 0, late: 0, invalidated: 0, skipped: 0 };
  const evidence = await LearningEvidence.find({ studentId }).select('id sourceEventId studentId institutionId objectiveId occurredAt evidenceType result normalizedScore assistanceLevel itemKey evidenceVersion invalidatedAt invalidatedBy invalidationReason').lean();
  if (!evidence.length) return result;
  if (!opts.force && ktMode(opts.institutionId ?? evidence[0].institutionId) === 'off') return null;
  const ledger = await KtLedgerRow.find({ learner_id: studentId, param_version: KT_PARAM_VERSION, kind: { $in: ['evidence', 'invalidation'] } }).select('source_evidence_id skill_id kind replay_run_id').lean();
  const applied = new Set(ledger.filter((r) => r.kind === 'evidence' && r.replay_run_id === LIVE_RUN).map((r) => `${r.source_evidence_id}|${r.skill_id}`));
  const invalidatedRows = new Set(ledger.filter((r) => r.kind === 'invalidation').map((r) => `${r.source_evidence_id}|${r.skill_id}`));
  const fresh = evidence.filter((e) => !e.invalidatedAt && !applied.has(`${e.id}|${e.objectiveId}`));
  const toInvalidate = evidence.filter((e) => e.invalidatedAt && applied.has(`${e.id}|${e.objectiveId}`) && !invalidatedRows.has(`${e.id}|${e.objectiveId}`));
  if (!fresh.length && !toInvalidate.length) return result;

  const inputs = await inputsFor(fresh);
  result.skipped = fresh.length - inputs.length;
  const skills = await skillsById([...inputs.map((i) => i.objectiveId), ...toInvalidate.map((e) => e.objectiveId)]);
  const prereqIds = [...skills.values()].flatMap((s) => s.prerequisites.map((p) => p.objectiveId));
  const prereqSkills = await skillsById(prereqIds);
  const states = new Map<string, IKtMasteryState>((await KtMasteryState.find({ learner_id: studentId }).lean()).map((s) => [s.skill_id, s as IKtMasteryState]));
  // Per-learner forgetting (switch): the factor in force, updated by each review below and saved at the end.
  const tuning0 = ktTuning();
  // learnerForgetting: the factor is used in decisions; learnerForgettingShadow: it is learned and logged only (decisions use 1).
  const learnFactor = tuning0.learnerForgetting || tuning0.learnerForgettingShadow;
  const profile = learnFactor ? await KtLearnerProfile.findOne({ learner_id: studentId }).lean() : null;
  let learned = profile?.forget_factor ?? 1;
  let hFactor = tuning0.learnerForgetting ? learned : 1;
  let reviews = profile?.reviews ?? 0;

  // One answer (source event) may evidence several skills: blame for its wrong part is split across them.
  const groups = new Map<string, KtInput[]>();
  for (const i of inputs) groups.set(i.sourceEventId, [...(groups.get(i.sourceEventId) ?? []), i]);
  const ordered = [...groups.values()].sort((a, b) => a[0].occurredAt.getTime() - b[0].occurredAt.getTime() || (a[0].evidenceId < b[0].evidenceId ? -1 : 1));
  for (const group of ordered) {
    const at = group[0].occurredAt;
    const pNow = (skillId: string) => {
      const s = states.get(skillId);
      return s ? masteryNow(toEngine(s, hFactor), at) : (skills.get(skillId) ?? prereqSkills.get(skillId))?.params.L0 ?? resolveParams({}).L0;
    };
    const known = group.filter((i) => skills.has(i.objectiveId));
    result.skipped += group.length - known.length;
    const blame = blameSplit(known.map((i) => ({ id: i.objectiveId, p: pNow(i.objectiveId) })));
    for (const input of known) {
      const skill = skills.get(input.objectiveId)!;
      const share = input.score >= 1 ? 1 : blame.get(skill.id) ?? 1;
      const stored = states.get(skill.id);
      // A state whose evidence was all invalidated keeps its starting level but starts again (as a rebuild does).
      const current = stored && stored.evidence_count > 0 ? stored : undefined;
      // Prerequisite mastery now: scales T (T_eff) at every evidence, and sets L0_eff at the first.
      const tuning = ktTuning();
      const prereqNow = skill.prerequisites
        .filter((p) => !tuning.prereqEvidencedOnly || (states.get(p.objectiveId)?.evidence_count ?? 0) > 0)
        .map((p) => ({ p: pNow(p.objectiveId), strength: p.strength }));
      if (current && before({ at: input.occurredAt, id: input.evidenceId }, { at: new Date(current.last_evidence_at), id: current.last_source_evidence_id ?? '' })) {
        await replaySkill(studentId, input.institutionId, skill, input.occurredAt, current, { input, blame: share, T: tuning.tScaling ? tEffective(skill.params.T, prereqNow) : skill.params.T, F: hFactor !== 1 ? hFactor : undefined });
        const s = await KtMasteryState.findOne({ learner_id: studentId, skill_id: skill.id }).lean();
        if (s) states.set(skill.id, s);
        result.late += 1;
        continue;
      }
      const prereqs = current || stored ? [] : prereqNow;
      const h0 = stored ? (await firstH0(studentId, skill.id)) ?? skill.params.H : skill.params.H;
      const prev = current ? toEngine(current, hFactor) : stored ? { ...initialState({ ...skill.params, H: h0 }), l0: stored.l0, p: stored.l0 } : null;
      // A review updates the learner's forgetting factor (the outcome against what the current factor predicted); this
      // evidence still decays with the factor in force before it.
      if (learnFactor && prev && isReview(prev, { at: input.occurredAt, support: input.support, confidence: input.confidence })) {
        const pDec = masteryNow({ ...prev, hFactor: learned }, input.occurredAt); // predicted under the learned factor
        const g = Math.min(guessEffective(typeof skill.params.G === 'number' ? skill.params.G : input.guess, 0), 1 - skill.params.S);
        const predicted = pDec * (1 - skill.params.S) + (1 - pDec) * g;
        learned = updateForgetFactor(learned, predicted, input.score >= KT_THRESHOLDS.successScore, reviews);
        reviews += 1;
        if (tuning.learnerForgetting) hFactor = learned;
      }
      const r = applyEvidence(prev, skill.params, { at: input.occurredAt, score: input.score, confidence: input.confidence, support: input.support, formatGuess: input.guess, blame: share, errorCause: 'concept', freeResponse: input.format === 'free_response' }, prereqs, { tPrerequisites: tuning.tScaling ? prereqNow : undefined, rule: ruleFor(skill.skillType, tuning), sticky: tuning.sticky });
      try {
        await KtLedgerRow.create(rowFor(input, skill, { pBefore: r.pBefore, pAfter: r.pAfter, hBefore: r.halfLifeBefore, hAfter: r.halfLifeAfter, used: r.used }, share, 'evidence', LIVE_RUN, h0));
      } catch (error) {
        if ((error as { code?: number }).code === 11000) { result.skipped += 1; continue; } // another worker applied it
        throw error;
      }
      const doc = stateDoc(studentId, input.institutionId, skill.subjectId, skill.id, r.state, input.evidenceId, KT_PARAM_VERSION);
      await saveState(doc);
      states.set(skill.id, doc as IKtMasteryState);
      result.applied += 1;
    }
  }

  if (learnFactor && (learned !== (profile?.forget_factor ?? 1) || reviews !== (profile?.reviews ?? 0))) {
    await KtLearnerProfile.updateOne({ learner_id: studentId }, { $set: { forget_factor: learned, reviews } }, { upsert: true });
  }

  // Invalidations: one row each (fresh run id), then a replay of that learner and skill from the evidence's time.
  for (const e of toInvalidate) {
    const skill = skills.get(e.objectiveId);
    const current = states.get(e.objectiveId) ?? (await KtMasteryState.findOne({ learner_id: studentId, skill_id: e.objectiveId }).lean());
    if (!skill || !current) continue;
    const run = `run_${randomUUID().replace(/-/g, '')}`;
    const live = await KtLedgerRow.findOne({ source_evidence_id: e.id, skill_id: e.objectiveId, kind: 'evidence', replay_run_id: LIVE_RUN, param_version: KT_PARAM_VERSION }).lean();
    if (!live) continue;
    const pNowValue = masteryNow(toEngine(current), new Date());
    const { _id, event_id, createdAt, ...rest } = live as IKtLedgerRow & { _id?: unknown };
    void _id; void event_id; void createdAt;
    await KtLedgerRow.create({ ...rest, kind: 'invalidation', replay_run_id: run, recorded_at: new Date(), p_before: pNowValue, p_after: pNowValue, note: `${e.invalidatedBy ?? 'system'}: ${String(e.invalidationReason ?? '').slice(0, 200)}` });
    await replaySkill(studentId, e.institutionId, skill, new Date(e.occurredAt), current);
    const s = await KtMasteryState.findOne({ learner_id: studentId, skill_id: skill.id }).lean();
    if (s) states.set(skill.id, s);
    result.invalidated += 1;
  }
  return result;
}

async function firstH0(learnerId: string, skillId: string): Promise<number | undefined> {
  const r = await KtLedgerRow.findOne({ learner_id: learnerId, skill_id: skillId, kind: 'evidence', replay_run_id: LIVE_RUN }).select('params').lean();
  return r?.params.H0 ?? r?.params.H;
}

/**
 * ktReplay (plan §1e): rebuilds kt_mastery_state from the ledger alone, for one learner and/or skill or for everyone. write: false
 * returns the rebuilt states without saving them (the rebuild check). Invalidated evidence is left out.
 */
export async function ktReplay(opts: { learnerId?: string; skillId?: string; paramVersion?: string; write?: boolean } = {}) {
  const paramVersion = opts.paramVersion ?? KT_PARAM_VERSION;
  const filter: Record<string, unknown> = { param_version: paramVersion, kind: { $in: ['evidence', 'invalidation'] } };
  if (opts.learnerId) filter.learner_id = opts.learnerId;
  if (opts.skillId) filter.skill_id = opts.skillId;
  const rows = await KtLedgerRow.find(filter).lean();
  const gone = new Set(rows.filter((r) => r.kind === 'invalidation').map((r) => `${r.learner_id}|${r.skill_id}|${r.source_evidence_id}`));
  const pairs = new Map<string, IKtLedgerRow[]>();
  for (const r of rows) {
    if (r.kind !== 'evidence' || r.replay_run_id !== LIVE_RUN) continue;
    const k = `${r.learner_id}|${r.skill_id}`;
    pairs.set(k, [...(pairs.get(k) ?? []), r]);
  }
  const out = new Map<string, ReturnType<typeof stateDoc>>();
  const types = await skillsById([...new Set([...pairs.values()].map((l) => l[0].skill_id))]);
  for (const [k, list] of pairs) {
    const valid = list.filter((r) => !gone.has(`${r.learner_id}|${r.skill_id}|${r.source_evidence_id}`));
    const first = list[0];
    if (!valid.length) continue;
    const { state, steps } = runInputs(valid.map(rowInput), first.params.L0, first.params.H0 ?? first.params.H, ruleFor(types.get(first.skill_id)?.skillType));
    const doc = stateDoc(first.learner_id, first.institution_id, first.subject_id, first.skill_id, state, steps[steps.length - 1].input.id, paramVersion);
    out.set(k, doc);
    if (opts.write) await saveState(doc);
  }
  return out;
}

/** Applies KT to a learner after their evidence changed, when the school's mode is shadow or on. Never throws. */
export async function syncLearnerSafely(studentId: string, institutionId?: string | null): Promise<SyncResult | null> {
  try {
    if (ktMode(institutionId) === 'off') return null;
    return await syncLearner(studentId, { institutionId });
  } catch (error) {
    const { logger, serializeError } = await import('../../utils/logging');
    logger.warn('kt_sync_failed', { studentId, error: serializeError(error) });
    return null;
  }
}
