// Mastery export (knowledge tracing Phase 1, PR 5; docs/specs/knowledge-tracing-phase1-plan.md §4).
// The one way skill mastery leaves ENARA for any LMS. The mastery engine produces MasteryExportRecords; each LMS gets an adapter
// that translates them (Moodle competencies, Classroom grades and a report link, Canvas outcomes, ...). The engine never imports from
// integrations/, and nothing in this file names a vendor: vendors live in adapters/ and presets/, as for LmsProvider (types.ts).
// Phase 1 ships the interface, validation, batching and the registry only. No adapter is registered and nothing is pushed to any LMS;
// the Moodle adapter is Phase 2 and registers here like any other.
import type { LmsProviderKind } from './types';

/** What a parent, teacher or LMS sees for one skill (spec "Reporting"): the four states, never a raw model detail. */
export const MASTERY_STATES = ['mastered', 'learning', 'due', 'not_started'] as const;
export type MasteryState = (typeof MASTERY_STATES)[number];

export const MASTERY_TRENDS = ['up', 'steady', 'down', 'new'] as const;
export type MasteryTrend = (typeof MASTERY_TRENDS)[number];

/** A curriculum code on a skill, e.g. { framework: 'CEFR', code: 'B1.2' } or { framework: 'EG-NC', code: 'SCI.8.2.1' }. */
export interface CurriculumCode {
  framework: string;
  code: string;
}

/**
 * One learner's mastery of one skill, as exported. Ids only: no names, emails or answer text leave ENARA through this interface
 * (the evidence stays in ENARA behind evidenceUrl, which needs an ENARA sign-in).
 */
export interface MasteryExportRecord {
  institutionId: string;
  /** ENARA learner id. The adapter maps it to its own user id (e.g. through the roster links it already keeps). */
  learnerId: string;
  skillId: string;
  subjectId: string;
  curriculumCodes: CurriculumCode[];
  state: MasteryState;
  /** P(L) after forgetting, 0-1; null when the skill has no evidence (state not_started). */
  pMastery: number | null;
  trend: MasteryTrend;
  evidenceCount: number;
  /** ISO time of the latest evidence, or null. */
  lastEvidenceAt: string | null;
  /** https link to the skill's evidence in ENARA (opens after an ENARA sign-in). */
  evidenceUrl: string;
  /** The knowledge-tracing parameter version the number came from, so a re-fit can be told apart from learning. */
  paramVersion: string;
  /** ISO time the record was produced. */
  exportedAt: string;
}

/** Where a batch goes: one LMS connection, and optionally one course/context in it. */
export interface MasteryExportTarget {
  platformId: string;
  institutionId: string;
  contextId?: string;
}

/** What a target can take. An adapter reports it; callers never switch on a vendor name. */
export interface MasteryExportCapabilities {
  /** Skill-level results (Moodle competencies, Canvas outcomes, Blackboard goals). */
  skillResults: boolean;
  /** A grade per skill or course in the gradebook. */
  grades: boolean;
  /** A link back to the ENARA skill report. */
  reportLink: boolean;
}

/** One result per record, in the same order. `error` is a short code (http_503, unmapped_skill, unknown_learner...), never a body. */
export type MasteryPushResult =
  | { ok: true }
  | { ok: false; retryable: boolean; error: string; retryAfterSeconds?: number };

export interface MasteryExportAdapter {
  readonly kind: LmsProviderKind;
  capabilities(target: MasteryExportTarget): MasteryExportCapabilities;
  /** Must return exactly one result per record, in order, and must not throw for a failure it can describe (return ok:false). */
  push(target: MasteryExportTarget, records: readonly MasteryExportRecord[]): Promise<MasteryPushResult[]>;
}

// ------------------------------------------------------------------------------------------------ validation

const RECORD_KEYS = new Set(['institutionId', 'learnerId', 'skillId', 'subjectId', 'curriculumCodes', 'state', 'pMastery', 'trend', 'evidenceCount', 'lastEvidenceAt', 'evidenceUrl', 'paramVersion', 'exportedAt']);
const ID = /^[A-Za-z0-9_.:@-]{1,128}$/;
const isIso = (v: unknown) => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

/** Problems with one record (empty when valid). Unknown keys are refused, so nothing personal can be added by mistake. */
export function validateMasteryRecord(r: unknown): string[] {
  const out: string[] = [];
  if (!r || typeof r !== 'object' || Array.isArray(r)) return ['not_an_object'];
  const rec = r as Record<string, unknown>;
  for (const k of Object.keys(rec)) if (!RECORD_KEYS.has(k)) out.push(`unknown_field:${k}`);
  for (const k of ['institutionId', 'learnerId', 'skillId', 'subjectId'] as const) if (typeof rec[k] !== 'string' || !ID.test(rec[k] as string)) out.push(`bad_${k}`);
  if (!Array.isArray(rec.curriculumCodes) || rec.curriculumCodes.length > 20
    || !rec.curriculumCodes.every((c) => c && typeof c === 'object' && typeof (c as CurriculumCode).framework === 'string' && typeof (c as CurriculumCode).code === 'string'
      && (c as CurriculumCode).framework.length > 0 && (c as CurriculumCode).framework.length <= 40 && (c as CurriculumCode).code.length > 0 && (c as CurriculumCode).code.length <= 80)) out.push('bad_curriculumCodes');
  if (!MASTERY_STATES.includes(rec.state as MasteryState)) out.push('bad_state');
  if (!MASTERY_TRENDS.includes(rec.trend as MasteryTrend)) out.push('bad_trend');
  const p = rec.pMastery;
  if (p !== null && !(typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1)) out.push('bad_pMastery');
  if (!Number.isInteger(rec.evidenceCount) || (rec.evidenceCount as number) < 0) out.push('bad_evidenceCount');
  if (rec.lastEvidenceAt !== null && !isIso(rec.lastEvidenceAt)) out.push('bad_lastEvidenceAt');
  if (typeof rec.evidenceUrl !== 'string' || rec.evidenceUrl.length > 500 || !/^https:\/\/[^\s]+$/.test(rec.evidenceUrl)) out.push('bad_evidenceUrl');
  if (typeof rec.paramVersion !== 'string' || !ID.test(rec.paramVersion)) out.push('bad_paramVersion');
  if (!isIso(rec.exportedAt)) out.push('bad_exportedAt');
  // The four states must agree with the evidence: no evidence means not_started and no number, and the other way round.
  if (out.length === 0) {
    const none = rec.evidenceCount === 0;
    if (none !== (rec.state === 'not_started')) out.push('state_evidence_mismatch');
    if (none !== (p === null)) out.push('pMastery_evidence_mismatch');
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ the registry

// Same rule as the LMS provider registry: no stub adapters for platforms we do not ship. Empty in Phase 1.
const BUILT_IN: readonly MasteryExportAdapter[] = [];
const adapters = new Map<string, MasteryExportAdapter>(BUILT_IN.map((a) => [a.kind, a]));

export function registerMasteryAdapter(adapter: MasteryExportAdapter): void {
  if (!adapter || typeof adapter.kind !== 'string' || !adapter.kind) throw new Error('mastery adapter needs a kind');
  if (adapters.has(adapter.kind)) throw new Error(`mastery adapter registered twice: ${adapter.kind}`);
  adapters.set(adapter.kind, adapter);
}

export function getMasteryAdapter(kind: LmsProviderKind): MasteryExportAdapter | undefined {
  return adapters.get(kind);
}

export function listMasteryAdapters(): MasteryExportAdapter[] {
  return [...adapters.values()];
}

/** Tests only: back to the built-in adapters. */
export function resetMasteryAdaptersForTests(): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('test only');
  adapters.clear();
  for (const a of BUILT_IN) adapters.set(a.kind, a);
}

// ------------------------------------------------------------------------------------------------ export

export const MASTERY_EXPORT_BATCH = 200;

export interface MasteryExportSummary {
  sent: number;
  failed: number;
  retryable: number;
  /** Records refused before any push, with their problems (indexes into the input). */
  invalid: { index: number; problems: string[] }[];
  /** Per input record: the push result, or null when it was invalid and never sent. */
  results: (MasteryPushResult | null)[];
}

/**
 * Validates, batches and pushes records through the adapter registered for `kind`. Invalid records are never sent. The engine calls
 * only this; adapters stay thin. A batch whose push throws, or returns the wrong number of results, counts as one retryable failure
 * for each of its records (the adapter broke its contract; nothing is assumed sent).
 */
export async function exportMastery(kind: LmsProviderKind, target: MasteryExportTarget, records: readonly MasteryExportRecord[]): Promise<MasteryExportSummary> {
  const adapter = getMasteryAdapter(kind);
  if (!adapter) throw new Error(`no mastery adapter for ${kind}`);
  const summary: MasteryExportSummary = { sent: 0, failed: 0, retryable: 0, invalid: [], results: records.map(() => null) };
  const valid: number[] = [];
  records.forEach((r, i) => {
    const problems = validateMasteryRecord(r);
    if (problems.length === 0 && r.institutionId !== target.institutionId) problems.push('wrong_institution');
    if (problems.length) summary.invalid.push({ index: i, problems }); else valid.push(i);
  });
  for (let b = 0; b < valid.length; b += MASTERY_EXPORT_BATCH) {
    const idx = valid.slice(b, b + MASTERY_EXPORT_BATCH);
    const batch = idx.map((i) => Object.freeze({ ...records[i], curriculumCodes: records[i].curriculumCodes.map((c) => ({ ...c })) }));
    let results: MasteryPushResult[];
    try {
      results = await adapter.push(target, batch);
      if (!Array.isArray(results) || results.length !== batch.length) throw new Error('result_count');
    } catch {
      results = batch.map(() => ({ ok: false, retryable: true, error: 'adapter_error' }));
    }
    results.forEach((res, j) => {
      summary.results[idx[j]] = res;
      if (res.ok) summary.sent++;
      else { summary.failed++; if (res.retryable) summary.retryable++; }
    });
  }
  return summary;
}
