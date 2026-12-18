// methodBandit step 2: the reward job (owner approved 18 Dec 2026, shadow only; docs/tutor/METHOD_BANDIT_PLAN.md §3 and
// "The algorithm (formulas)" step 5). Fills rewards on shadow rows from the stored turn markers (codes only, never text).
//
// Immediate part: graded answers on the decision's target objective, in the decision's own session, from replies carrying
// meta.teaching.decisionId = the decision. The FIRST such reply is skipped: it is written in the same turn the decision was
// made, and its verdict grades the learner's answer to the item set BEFORE the new method was used. The next 1-2 graded
// replies count. y = 1 only for right with hint level 0 and no answer released (practiceTurn has no hint data: right = 1).
// The part is taken once 2 items are found, or once the row is SESSION_SETTLE_MS old with at least 1 (the session is over).
// Later part: the student's next graded answer on that objective in a LATER session, at least 1 day after the decision.
// p_hat: the mastery estimate at decision (PedagogicalDecision.masteryAtDecision), else 0.5; the same p_hat is used for the
// later part (no estimate at review time is stored).
// No part after 14 days: no_data. Both parts, or one part at 14 days: done, and the stats are credited once.

import { combineReward, rewardParts, type GradedItem } from './methodBandit';
import { MethodBanditLog, MethodBanditStat, type IMethodBanditLog } from '../models/MethodBandit';
import { PedagogicalDecision } from '../models/PedagogicalDecision';
import { TutorMessage } from '../models/TutorMessage';
import { logger, serializeError } from '../utils/logging';

const DAY = 86_400_000;
export const LATER_MIN_MS = DAY;
export const NO_DATA_AFTER_MS = 14 * DAY;
export const SESSION_SETTLE_MS = 2 * 3_600_000;
const RIGHT = new Set(['CORRECT', 'CORRECT_WITH_EQUIVALENT_FORMULATION']);
const WRONG = new Set(['INCORRECT', 'PARTIALLY_CORRECT']);

type Meta = {
  teaching?: { decisionId?: string; objectiveId?: string };
  languageTurn?: { objectiveId?: string; answeringCheck?: boolean; assessment?: { verdict?: string }; hintLevel?: number; answerReleased?: boolean };
  practiceTurn?: { objectiveId?: string; answeringCheck?: boolean; assessment?: { verdict?: string } };
};

/** One stored reply as a graded item on `objectiveId`, or null (not graded, not a check answer, or another objective). */
export function gradedOutcome(meta: Meta | undefined, objectiveId: string): 0 | 1 | null {
  const lt = meta?.languageTurn;
  const v = lt?.assessment?.verdict;
  if (lt && lt.answeringCheck && v && (RIGHT.has(v) || WRONG.has(v)) && (lt.objectiveId ?? meta?.teaching?.objectiveId) === objectiveId) {
    return RIGHT.has(v) && (lt.hintLevel ?? 0) === 0 && !lt.answerReleased ? 1 : 0;
  }
  const pt = meta?.practiceTurn;
  const pv = pt?.assessment?.verdict;
  if (pt && pt.answeringCheck && pv && (RIGHT.has(pv) || WRONG.has(pv)) && (pt.objectiveId ?? meta?.teaching?.objectiveId) === objectiveId) {
    return RIGHT.has(pv) ? 1 : 0;
  }
  return null;
}

const MARKER_FIELDS = 'timestamp meta.teaching.decisionId meta.teaching.objectiveId meta.languageTurn.objectiveId meta.languageTurn.answeringCheck meta.languageTurn.assessment meta.languageTurn.hintLevel meta.languageTurn.answerReleased meta.practiceTurn';

async function immediateItems(log: IMethodBanditLog, pHat: number, now: Date): Promise<GradedItem[] | undefined> {
  if (!log.tutorSessionId) return undefined;
  const msgs = await TutorMessage.find({ sessionId: log.tutorSessionId, role: 'ai', timestamp: { $gt: log.at }, 'meta.teaching.decisionId': log.decisionId })
    .sort({ timestamp: 1 }).limit(12).select(MARKER_FIELDS).lean();
  const items = msgs.slice(1)
    .map((m) => gradedOutcome(m.meta as Meta | undefined, log.objectiveId))
    .filter((y): y is 0 | 1 => y !== null)
    .slice(0, 2)
    .map((y) => ({ y, pHat }));
  const old = now.getTime() - new Date(log.at).getTime() >= SESSION_SETTLE_MS;
  return items.length >= 2 || (items.length >= 1 && old) ? items : undefined;
}

async function laterItem(log: IMethodBanditLog, pHat: number): Promise<GradedItem | undefined> {
  const o = log.objectiveId;
  const msgs = await TutorMessage.find({
    studentId: log.studentId,
    role: 'ai',
    ...(log.tutorSessionId ? { sessionId: { $ne: log.tutorSessionId } } : {}),
    timestamp: { $gte: new Date(new Date(log.at).getTime() + LATER_MIN_MS) },
    $or: [{ 'meta.languageTurn.objectiveId': o }, { 'meta.practiceTurn.objectiveId': o }, { 'meta.teaching.objectiveId': o }],
  }).sort({ timestamp: 1 }).limit(50).select(MARKER_FIELDS).lean();
  for (const m of msgs) {
    const y = gradedOutcome(m.meta as Meta | undefined, o);
    if (y !== null) return { y, pHat };
  }
  return undefined;
}

export interface SettleResult { checked: number; done: number; partial: number; noData: number; credited: number; failed: number }

/** Settles pending/partial shadow rows of one school (optionally one student), oldest first. */
export async function settleRewards(p: { institutionId: string; studentId?: string; limit?: number; now?: Date }): Promise<SettleResult> {
  const out: SettleResult = { checked: 0, done: 0, partial: 0, noData: 0, credited: 0, failed: 0 };
  const now = p.now ?? new Date();
  const limit = Math.max(1, Math.min(200, Math.floor(p.limit ?? 50)));
  const logs = await MethodBanditLog.find({ institutionId: p.institutionId, ...(p.studentId ? { studentId: p.studentId } : {}), status: { $in: ['pending', 'partial'] } })
    .sort({ at: 1 }).limit(limit).lean();
  if (!logs.length) return out;
  const decisions = await PedagogicalDecision.find({ id: { $in: [...new Set(logs.map((l) => l.decisionId))] } }).select('id masteryAtDecision').limit(limit).lean();
  const pHatOf = new Map(decisions.map((d) => [d.id, typeof d.masteryAtDecision === 'number' ? d.masteryAtDecision : 0.5]));
  for (const log of logs) {
    out.checked++;
    try {
      const pHat = pHatOf.get(log.decisionId) ?? 0.5;
      const parts = rewardParts(
        log.rewardNow === undefined ? await immediateItems(log, pHat, now) : undefined,
        log.rewardLater === undefined ? await laterItem(log, pHat) : undefined,
      );
      const rNow = log.rewardNow ?? parts.now;
      const rLater = log.rewardLater ?? parts.later;
      const expired = now.getTime() - new Date(log.at).getTime() >= NO_DATA_AFTER_MS;
      const r = combineReward(rNow, rLater);
      let status: IMethodBanditLog['status'];
      if (rNow !== undefined && rLater !== undefined) status = 'done';
      else if (expired) status = r === null ? 'no_data' : 'done';
      else status = r === null ? 'pending' : 'partial';
      if (status === 'pending' || (status === 'partial' && log.status === 'partial' && log.rewardNow === rNow && log.rewardLater === rLater)) continue;
      const set: Record<string, unknown> = { status, ...(rNow !== undefined ? { rewardNow: rNow } : {}), ...(rLater !== undefined ? { rewardLater: rLater } : {}), ...(r !== null ? { reward: r } : {}) };
      if (status === 'done' || status === 'no_data') set.rewardedAt = now;
      // Only a row still open is changed, so two jobs racing on one row credit it once.
      const res = await MethodBanditLog.updateOne({ id: log.id, status: { $in: ['pending', 'partial'] } }, { $set: set });
      if (!res.modifiedCount) continue;
      if (status === 'partial') { out.partial++; continue; }
      if (status === 'no_data') { out.noData++; continue; }
      out.done++;
      // Credit the arm ACTUALLY TAUGHT, which in shadow mode is the rules' pick, never the bandit's pick: the stats must learn
      // what happened after the method the learner really got. Crediting the bandit's untaught pick would tie that method to
      // outcomes it never caused. (Credited once, when the row is done, so a partial reward is never counted twice.)
      const inc = { $inc: { S: r!, F: 1 - r! } };
      await MethodBanditStat.bulkWrite([
        { updateOne: { filter: { institutionId: p.institutionId, scope: 'cluster', key: log.clusterKey, arm: log.rulePick }, update: inc, upsert: true } },
        { updateOne: { filter: { institutionId: p.institutionId, scope: 'learner', key: log.studentId, arm: log.rulePick }, update: { ...inc, $set: { studentId: log.studentId } }, upsert: true } },
      ], { ordered: false });
      out.credited++;
    } catch (error) {
      out.failed++;
      logger.warn('method_bandit_reward_failed', { logId: log.id, error: serializeError(error) });
    }
  }
  return out;
}
