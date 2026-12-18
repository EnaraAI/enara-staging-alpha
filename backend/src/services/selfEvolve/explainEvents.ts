// Self-evolving loop 3 (switch explainCards; docs/tutor/SELF_EVOLVING_PLAN.md §3), step 1: find the tutor replies that explained a
// mistake, and whether they worked. In one session, a tutor reply that graded the learner's check answer on objective O as wrong is
// the reply that answered the mistake (the candidate explanation). The learner's NEXT graded check answer on O in the same session
// is its outcome: y = 1 when right with no hint and no answer released (methodBanditReward.gradedOutcome), else 0.
// Shadow only: ids, codes and the outcome are stored (explain_events); the reply text stays in the school's own tutor messages and
// nothing is shown to anyone. The later steps (a cleaned, checked card; teacher approval; reuse) are separate PRs.
import { ExplainEvent, SelfEvolveRun, type IExplainEvent } from '../../models/SelfEvolve';
import { LearningObjective } from '../../models/LearningObjective';
import { PedagogicalDecision } from '../../models/PedagogicalDecision';
import { TutorMessage } from '../../models/TutorMessage';
import { gradedOutcome } from '../methodBanditReward';
import { objectiveKeyOf } from './keys';

export const EVENT_VERSION = 'explain-v1';
export const WINDOW_DAYS = 3;

type Meta = {
  teaching?: { decisionId?: string; objectiveId?: string; primary?: string };
  languageTurn?: { objectiveId?: string; answeringCheck?: boolean; assessment?: { verdict?: string }; hintLevel?: number; answerReleased?: boolean; diagnosis?: string; ageBand?: string };
  practiceTurn?: { objectiveId?: string; answeringCheck?: boolean; assessment?: { verdict?: string } };
};
export interface Msg { id: string; sessionId: string; studentId: string; institutionId?: string; timestamp: Date; meta?: Meta }

/** The objective a reply's grading line is about. */
const objectiveOf = (m: Meta | undefined): string | undefined => m?.languageTurn?.objectiveId ?? m?.practiceTurn?.objectiveId ?? m?.teaching?.objectiveId;

export type Pending = Omit<IExplainEvent, 'objectiveKey' | 'pHat' | 'eventVersion'> & { decisionId?: string };

/** The events in one session's replies (sorted by time). Pure; exported for tests. */
export function sessionEvents(msgs: Msg[]): Pending[] {
  const out: Pending[] = [];
  const waiting = new Map<string, Msg>();
  for (const m of msgs) {
    const o = objectiveOf(m.meta);
    if (!o) continue;
    const y = gradedOutcome(m.meta as never, o);
    if (y === null) continue;
    const prev = waiting.get(o);
    if (prev) {
      const pm = prev.meta ?? {};
      out.push({
        messageId: prev.id, sessionId: prev.sessionId, ...(prev.institutionId ? { institutionId: prev.institutionId } : {}), studentId: prev.studentId, objectiveId: o,
        errorCode: (pm.languageTurn?.diagnosis || 'unknown').slice(0, 120), ...(pm.teaching?.primary ? { method: pm.teaching.primary } : {}),
        ...(pm.languageTurn?.ageBand ? { ageBand: pm.languageTurn.ageBand } : {}), turnKind: pm.languageTurn ? 'language' : 'practice',
        y, at: new Date(prev.timestamp), ...(pm.teaching?.decisionId ? { decisionId: pm.teaching.decisionId } : {}),
      });
      waiting.delete(o);
    }
    if (y === 0) waiting.set(o, m);
  }
  return out;
}

export interface ExplainResult { scanned: number; sessions: number; events: number; inserted: number; worked: number; dryRun: boolean; ms: number }

/** The nightly job over the last WINDOW_DAYS days. Inserts new events only (one per reply); never changes a stored one. */
export async function runExplainEvents(opts: { institutionId?: string; days?: number; dryRun?: boolean; now?: Date; limit?: number } = {}): Promise<ExplainResult> {
  const t0 = Date.now();
  const now = opts.now ?? new Date();
  const dryRun = opts.dryRun === true;
  const since = new Date(now.getTime() - Math.max(1, Math.min(30, opts.days ?? WINDOW_DAYS)) * 86_400_000);
  const msgs = await TutorMessage.find({
    role: 'ai', timestamp: { $gte: since }, ...(opts.institutionId ? { institutionId: opts.institutionId } : {}),
    $or: [{ 'meta.languageTurn.answeringCheck': true }, { 'meta.practiceTurn.answeringCheck': true }],
  }).sort({ timestamp: 1 }).limit(Math.min(50_000, opts.limit ?? 20_000))
    .select('id sessionId studentId institutionId timestamp meta.teaching.decisionId meta.teaching.objectiveId meta.teaching.primary meta.languageTurn.objectiveId meta.languageTurn.answeringCheck meta.languageTurn.assessment meta.languageTurn.hintLevel meta.languageTurn.answerReleased meta.languageTurn.diagnosis meta.languageTurn.ageBand meta.practiceTurn')
    .lean();
  const bySession = new Map<string, Msg[]>();
  for (const m of msgs as unknown as Msg[]) { const l = bySession.get(m.sessionId) ?? []; l.push(m); bySession.set(m.sessionId, l); }
  const pending: Pending[] = [];
  for (const l of bySession.values()) pending.push(...sessionEvents(l));
  const decisions = await PedagogicalDecision.find({ id: { $in: [...new Set(pending.map((p) => p.decisionId).filter(Boolean))] } }).select('id masteryAtDecision').lean();
  const pHatOf = new Map(decisions.map((d) => [d.id, typeof d.masteryAtDecision === 'number' ? d.masteryAtDecision : 0.5]));
  const objs = await LearningObjective.find({ id: { $in: [...new Set(pending.map((p) => p.objectiveId))] } }).select('id curriculumKey level subjectKey code title description language').lean();
  const keyOf = new Map(objs.map((o) => [o.id, objectiveKeyOf(o as never)]));
  const rows: IExplainEvent[] = pending.map(({ decisionId, ...p }) => ({
    ...p, ...(keyOf.get(p.objectiveId) ? { objectiveKey: keyOf.get(p.objectiveId) } : {}), pHat: decisionId ? pHatOf.get(decisionId) ?? 0.5 : 0.5, eventVersion: EVENT_VERSION,
  }));
  let inserted = 0;
  if (!dryRun && rows.length) {
    const r = await ExplainEvent.bulkWrite(rows.map((row) => ({ updateOne: { filter: { messageId: row.messageId }, update: { $setOnInsert: row }, upsert: true } })), { ordered: false });
    inserted = r.upsertedCount ?? 0;
  }
  const out: ExplainResult = { scanned: msgs.length, sessions: bySession.size, events: rows.length, inserted, worked: rows.filter((r) => r.y === 1).length, dryRun, ms: Date.now() - t0 };
  if (!dryRun) await SelfEvolveRun.updateOne({ job: 'explainEvents' }, { $set: { lastRunAt: now, lastResult: out } }, { upsert: true });
  return out;
}
