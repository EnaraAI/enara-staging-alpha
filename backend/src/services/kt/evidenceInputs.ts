// Knowledge tracing: what one LearningEvidence row means to the engine (plan §2.4): score s, confidence c, support h, item format
// and guess, source. Phase 1 evidence is quiz, assessment, diagnostic and spaced-review answers (evidence-v3); tutor turns are not
// evidence until Phase 2. Formats come from the question the answer was for; unknown formats fall back to multiple choice.
import { Assessment } from '../../models/Assessment';
import { LearningEvent } from '../../models/LearningEvent';
import type { ILearningEvidence } from '../../models/LearningEvidence';
import { ReviewItem } from '../../models/ReviewItem';
import { ItemFormat } from '../../models/KtSubject';
import type { KtSource } from '../../models/KtLedger';
import { ITEM_FORMAT_SEED } from '../../data/kt/itemFormats';
import { SUPPORT_BY_ASSISTANCE, guessFor, type ItemFormatDef } from './params';

/** The confidence of an AI-graded answer when the grader's own is not stored: the evidence policy's AI weight (evidence-v3). */
export const AI_GRADED_CONFIDENCE = 0.8;

export interface KtInput {
  evidenceId: string;
  sourceEventId: string;
  studentId: string;
  institutionId?: string | null;
  objectiveId: string;
  occurredAt: Date;
  score: number;
  confidence: number;
  support: number;
  format: string;
  guess: number;
  source: KtSource;
  itemKey?: string | null;
  extractorVersion: string;
}

type EvidenceRow = Pick<ILearningEvidence, 'id' | 'sourceEventId' | 'studentId' | 'institutionId' | 'objectiveId' | 'occurredAt' | 'evidenceType' | 'result' | 'normalizedScore' | 'assistanceLevel' | 'itemKey' | 'evidenceVersion'>;

const SOURCE_BY_TYPE: Record<string, KtSource> = {
  independent_assessment: 'assessment',
  guided_practice: 'quiz',
  diagnostic: 'diagnostic',
  retention_review: 'review',
  teacher_verified: 'teacher',
};

export const scoreOf = (e: Pick<EvidenceRow, 'normalizedScore' | 'result'>): number | null =>
  e.result === 'inconclusive' ? null : typeof e.normalizedScore === 'number' ? e.normalizedScore : e.result === 'correct' ? 1 : e.result === 'partially_correct' ? 0.5 : 0;

/** Maps a question to an item format id and its option count. */
export function formatOfQuestion(q: { type?: string; options?: unknown[]; engine?: { type?: string; options?: unknown } | null } | undefined): { format: string; options?: number } {
  if (!q) return { format: 'mcq' };
  const n = (v: unknown) => (Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v as object).length : undefined);
  switch (q.type) {
    case 'multiple-choice': return { format: 'mcq', options: n(q.options) };
    case 'true-false': return { format: 'true_false' };
    case 'short-answer': return { format: 'fill_blank' };
    case 'open-response': return { format: 'free_response' };
    case 'engine': {
      const t = String(q.engine?.type ?? '').toLowerCase().replace(/[-\s]/g, '_');
      const opts = n(q.engine?.options);
      if (t === 'mcq' || t === 'multiple_choice') return { format: 'mcq', options: opts };
      if (['true_false', 'matching', 'ordering', 'dropdown', 'numeric', 'fill_blank'].includes(t)) return { format: t, options: opts };
      return { format: 'free_response' };
    }
    default: return { format: 'mcq', options: n(q.options) };
  }
}

let formatCache: { at: number; byId: Map<string, ItemFormatDef> } | null = null;
async function formats(): Promise<Map<string, ItemFormatDef>> {
  if (formatCache && Date.now() - formatCache.at < 60_000) return formatCache.byId;
  const rows = await ItemFormat.find({}).lean().catch(() => []);
  const byId = new Map<string, ItemFormatDef>(ITEM_FORMAT_SEED.map((f) => [f.id, f]));
  for (const r of rows) byId.set(r.id, { id: r.id, name: r.name, defaultGuess: r.defaultGuess, guessRule: r.guessRule });
  formatCache = { at: Date.now(), byId };
  return byId;
}
export function forgetFormatCache() { formatCache = null; }

/** Engine inputs for a batch of evidence rows (inconclusive rows are left out). */
export async function inputsFor(rows: EvidenceRow[]): Promise<KtInput[]> {
  const usable = rows.filter((r) => scoreOf(r) !== null);
  if (!usable.length) return [];
  const events = await LearningEvent.find({ id: { $in: [...new Set(usable.map((r) => r.sourceEventId))] } }).select('id gradedBy refs').lean();
  const eventById = new Map(events.map((e) => [e.id, e]));
  const assessmentIds = [...new Set(events.map((e) => e.refs?.assessmentId).filter((x): x is string => Boolean(x)))];
  const reviewIds = [...new Set(events.map((e) => e.refs?.reviewItemId).filter((x): x is string => Boolean(x)))];
  const [assessments, reviews, fmt] = await Promise.all([
    assessmentIds.length ? Assessment.find({ id: { $in: assessmentIds } }).select('id questions.id questions.type questions.options questions.engine.type questions.engine.options').lean() : [],
    reviewIds.length ? ReviewItem.find({ id: { $in: reviewIds } }).select('id options').lean() : [],
    formats(),
  ]);
  const questionOf = (assessmentId?: string, questionId?: string) =>
    (assessments as { id: string; questions?: { id: string }[] }[]).find((a) => a.id === assessmentId)?.questions?.find((q) => q.id === questionId) as Parameters<typeof formatOfQuestion>[0];
  return usable.map((r) => {
    const ev = eventById.get(r.sourceEventId);
    let f: { format: string; options?: number } = { format: 'mcq' };
    if (ev?.refs?.questionId) f = formatOfQuestion(questionOf(ev.refs.assessmentId, ev.refs.questionId));
    else if (ev?.refs?.reviewItemId) {
      const ri = (reviews as { id: string; options?: string[] }[]).find((x) => x.id === ev.refs!.reviewItemId);
      f = ri?.options?.length ? { format: 'mcq', options: ri.options.length } : { format: 'fill_blank' };
    }
    const def = fmt.get(f.format) ?? fmt.get('mcq');
    return {
      evidenceId: r.id,
      sourceEventId: r.sourceEventId,
      studentId: r.studentId,
      institutionId: r.institutionId ?? null,
      objectiveId: r.objectiveId,
      occurredAt: new Date(r.occurredAt),
      score: scoreOf(r)!,
      confidence: ev?.gradedBy === 'ai' ? AI_GRADED_CONFIDENCE : 1,
      support: SUPPORT_BY_ASSISTANCE[r.assistanceLevel] ?? 0,
      format: def?.id ?? 'mcq',
      guess: guessFor(def, f.options),
      source: SOURCE_BY_TYPE[r.evidenceType] ?? 'quiz',
      itemKey: r.itemKey ?? null,
      extractorVersion: r.evidenceVersion,
    };
  });
}
