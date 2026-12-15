import { createHash, randomUUID } from 'node:crypto';
import { Assessment } from '../models/Assessment';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { BankItem } from '../models/BankItem';
import { LearningObjective } from '../models/LearningObjective';
import { ReviewItem } from '../models/ReviewItem';
import { logger, serializeError } from '../utils/logging';
import { ExamIntegrityFlag } from './models';

// Step 8 (docs/lms/ANTI_CHEAT.md "Confirmation questions"): after an unexpected_correct flag, two short typed questions the learner has
// never seen, on the skill of the right answer the model expected least, are put in the learner's review queue like any other
// review question (nothing says why). The result is stored on the flag: at the flag level it is evidence only; at the review level
// (route trigger_confirmation) the flag goes to the teacher only when both are wrong. No AI: the questions come from the school's
// own tests (questions linked to the objective, in tests the learner never took) or from approved numeric bank items.

export const CONFIRM_KEY = 'integrity-confirm';
const keyOf = (flagId: string, n: number) => `${CONFIRM_KEY}:${flagId}:${n}`;
export const isConfirmKey = (sourceKey: string | null | undefined) => typeof sourceKey === 'string' && sourceKey.startsWith(`${CONFIRM_KEY}:`);
const flagIdOf = (sourceKey: string) => sourceKey.split(':')[1] ?? '';

/** A typed answer the review queue marks by exact match (trimmed, any case): short, one line. */
const exactAnswer = (v: unknown): string | null => {
  const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : '';
  return s && s.length <= 60 && !/\n/.test(s) ? s : null;
};
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export interface ConfirmItem { reviewItemId: string; from: 'test' | 'bank'; assessmentId?: string; questionId?: string; bankItemId?: string }
export interface ConfirmAnswer { reviewItemId: string; correct: boolean; at: string }
export interface Confirmation {
  state: 'starting' | 'sent' | 'both_wrong' | 'not_both_wrong' | 'skipped';
  objectiveId?: string | null;
  items?: ConfirmItem[];
  answers?: ConfirmAnswer[];
  right?: number;
  bothWrong?: boolean;
  why?: 'no_objective' | 'too_few_questions';
  found?: number;
  sentAt?: string;
  answeredAt?: string;
}

interface Candidate { from: 'test' | 'bank'; text: string; answer: string; explanation?: string; assessmentId?: string; questionId?: string; bankItemId?: string }

/** Unseen typed questions on the objective: from the school's published tests the learner never took (not the flagged one), then approved
 *  numeric bank items with the objective's code. None that repeats a question of the flagged test, and none already in the queue. */
export async function confirmationCandidates(p: { studentId: string; institutionId: string; objectiveId: string; assessmentId: string }): Promise<Candidate[]> {
  const [taken, current, objective, queued] = await Promise.all([
    AssessmentAttempt.distinct('assessmentId', { studentId: p.studentId }),
    Assessment.findOne({ id: p.assessmentId }).select('questions.text').lean(),
    LearningObjective.findOne({ id: p.objectiveId }).select('id code institutionId').lean(),
    ReviewItem.distinct('sourceKey', { studentId: p.studentId }),
  ]);
  const seenText = new Set(((current?.questions ?? []) as { text?: string }[]).map((q) => norm(String(q.text ?? ''))));
  const skip = new Set([...taken.map(String), p.assessmentId]);
  const queuedKeys = new Set(queued.map(String));
  const out: Candidate[] = [];
  const add = (c: Candidate) => {
    const t = norm(c.text);
    if (!t || seenText.has(t)) return;
    seenText.add(t);
    out.push(c);
  };

  // Published tests only: a draft may still hold unchecked (e.g. AI-made) answers, and an archived one was put away by its teacher.
  const tests = await Assessment.find({ institutionId: p.institutionId, 'questions.objectiveIds': p.objectiveId, id: { $nin: [...skip] }, lifecycle: { $nin: ['draft', 'archived'] } })
    .select('id questions.id questions.type questions.text questions.correctAnswer questions.objectiveIds questions.explanation').limit(200).lean();
  for (const a of tests) {
    for (const q of (a.questions ?? []) as { id: string; type?: string; text?: string; correctAnswer?: unknown; objectiveIds?: string[]; explanation?: string }[]) {
      const answer = exactAnswer(q.correctAnswer);
      if (q.type !== 'short-answer' || !answer || !(q.objectiveIds ?? []).includes(p.objectiveId) || queuedKeys.has(`${a.id}:${q.id}`)) continue;
      add({ from: 'test', text: String(q.text ?? ''), answer, explanation: q.explanation, assessmentId: a.id, questionId: q.id });
    }
  }
  if (objective?.code) {
    const bank = await BankItem.find({ objective_code: objective.code, type: 'numeric', review_status: 'approved', school_id: { $in: [null, p.institutionId] } })
      .select('id stem answer_key').limit(200).lean();
    for (const b of bank) {
      const key = (b.answer_key ?? {}) as { value?: unknown; unit?: unknown; accept_equivalent_expression?: unknown };
      const answer = typeof key.value === 'number' && !key.unit && !key.accept_equivalent_expression ? exactAnswer(key.value) : null;
      if (answer) add({ from: 'bank', text: b.stem, answer, bankItemId: b.id });
    }
  }
  return out;
}

/** The same learner and flag always get the same pick (a re-run never changes it); different flags get different ones. */
const order = (flagId: string, c: Candidate) => createHash('sha1').update(`${flagId}|${c.assessmentId ?? ''}|${c.questionId ?? ''}|${c.bankItemId ?? ''}|${c.text}`).digest('hex');

/** Starts the confirmation for an unexpected_correct flag, once. Never throws into the caller (the rules run). */
export async function startConfirmation(flagId: string): Promise<Confirmation | null> {
  try {
    // Claim it: only the first run for this flag goes on (the submit path and the daily sweep can meet).
    const flag = await ExamIntegrityFlag.findOneAndUpdate(
      { id: flagId, type: 'unexpected_correct', route: { $in: ['flag_teacher', 'trigger_confirmation'] }, confirmation: null },
      { $set: { confirmation: { state: 'starting' } } },
      { new: true, lean: true },
    );
    if (!flag) return null;
    const e = (flag.evidence ?? {}) as { confirm?: { questions?: number; objectiveId?: string | null; objectiveTitle?: string | null } };
    const wanted = Math.max(1, Math.min(5, Number(e.confirm?.questions ?? 2)));
    const objectiveId = e.confirm?.objectiveId ?? null;
    const finish = async (confirmation: Confirmation, action: string) => {
      await ExamIntegrityFlag.updateOne({ id: flagId }, {
        $set: { confirmation },
        $push: { history: { at: new Date(), by: 'system:confirmation', action, to: confirmation.state } },
      });
      return confirmation;
    };
    if (!objectiveId) return await finish({ state: 'skipped', why: 'no_objective', objectiveId: null }, 'confirmation_skipped');

    const found = await confirmationCandidates({ studentId: flag.studentId, institutionId: flag.institutionId, objectiveId, assessmentId: flag.assessmentId });
    if (found.length < wanted) return await finish({ state: 'skipped', why: 'too_few_questions', found: found.length, objectiveId }, 'confirmation_skipped');
    const picks = [...found].sort((a, b) => order(flagId, a).localeCompare(order(flagId, b))).slice(0, wanted);

    const now = new Date();
    const items: ConfirmItem[] = [];
    for (const [i, c] of picks.entries()) {
      const id = `rev-${randomUUID()}`;
      await ReviewItem.updateOne(
        { studentId: flag.studentId, sourceKey: keyOf(flagId, i + 1) },
        {
          $setOnInsert: {
            id, institutionId: flag.institutionId, topic: e.confirm?.objectiveTitle ?? '', question: c.text, answer: c.answer,
            explanation: c.explanation ?? '', intervalDays: 1, streak: 0, dueAt: now,
          },
        },
        { upsert: true },
      );
      const row = await ReviewItem.findOne({ studentId: flag.studentId, sourceKey: keyOf(flagId, i + 1) }).select('id').lean();
      items.push({ reviewItemId: row?.id ?? id, from: c.from, ...(c.assessmentId ? { assessmentId: c.assessmentId, questionId: c.questionId } : { bankItemId: c.bankItemId }) });
    }
    return await finish({ state: 'sent', objectiveId, items, answers: [], sentAt: now.toISOString() }, 'confirmation_sent');
  } catch (error) {
    logger.warn('exam_integrity_confirmation_failed', { flagId, error: serializeError(error) });
    return null;
  }
}

/** A confirmation question was answered (from the review queue). When all are answered: both wrong or not; a review-level flag then
 *  goes to the teacher only if both were wrong. Never throws into the caller (the learner's review answer). */
export async function recordConfirmationAnswer(sourceKey: string, reviewItemId: string, correct: boolean, tries = 3): Promise<Confirmation | null> {
  try {
    const flagId = flagIdOf(sourceKey);
    const flag = await ExamIntegrityFlag.findOne({ id: flagId }).select('id route confirmation').lean();
    const c = (flag?.confirmation ?? null) as Confirmation | null;
    if (!flag || !c || c.state !== 'sent' || !(c.items ?? []).some((i) => i.reviewItemId === reviewItemId)) return null;
    if ((c.answers ?? []).some((a) => a.reviewItemId === reviewItemId)) return c; // the first answer counts
    const at = new Date();
    const answers = [...(c.answers ?? []), { reviewItemId, correct, at: at.toISOString() }];
    const done = answers.length >= (c.items ?? []).length;
    const right = answers.filter((a) => a.correct).length;
    const next: Confirmation = done
      ? { ...c, answers, right, bothWrong: right === 0, state: right === 0 ? 'both_wrong' : 'not_both_wrong', answeredAt: at.toISOString() }
      : { ...c, answers };
    const toTeacher = done && right === 0 && flag.route === 'trigger_confirmation';
    const history = [
      ...(done ? [{ at, by: 'system:confirmation', action: 'confirmation_answered', to: next.state }] : []),
      ...(toTeacher ? [{ at, by: 'system:confirmation', action: 'route_changed', from: 'trigger_confirmation', to: 'flag_teacher' }] : []),
    ];
    // Only if nobody changed it meanwhile (two answers at once): the other write wins and this answer is re-read next time.
    const res = await ExamIntegrityFlag.updateOne(
      { id: flagId, 'confirmation.state': 'sent', 'confirmation.answers': { $size: (c.answers ?? []).length } },
      { $set: { confirmation: next, ...(toTeacher ? { route: 'flag_teacher' } : {}) }, ...(history.length ? { $push: { history: { $each: history } } } : {}) },
    );
    if (!res.modifiedCount) {
      const again = await ExamIntegrityFlag.findOne({ id: flagId }).select('confirmation').lean();
      const ac = again?.confirmation as Confirmation | null;
      if (tries > 1 && ac && ac.state === 'sent' && !(ac.answers ?? []).some((a) => a.reviewItemId === reviewItemId)) return recordConfirmationAnswer(sourceKey, reviewItemId, correct, tries - 1);
      return ac;
    }
    return next;
  } catch (error) {
    logger.warn('exam_integrity_confirmation_answer_failed', { sourceKey, error: serializeError(error) });
    return null;
  }
}
