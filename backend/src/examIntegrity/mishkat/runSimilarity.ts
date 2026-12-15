import { Assessment, AssessmentVersion } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { Assignment } from '../../models/Assignment';
import { Student } from '../../models/Student';
import { logger, serializeError } from '../../utils/logging';
import { raiseFlag } from '../flagStore';
import type { FlagRoute } from '../models';
import { embedConfig, httpEmbedClient, type EmbedClient } from './embedClient';
import { integritySchools, MISHKAT_SOURCE } from './runMcq';
import { comparePairs, sharedMaterial, type PairResult, type SimilarityThresholds, type Strength } from './similarity';
import { wordCount } from './text';

// semantic_similarity, live (anti-cheating track B, step 6; numbers: docs/lms/ANTI_CHEAT_ACCURACY.md "semantic_similarity"). Daily,
// for each class test with a written answer submitted in the last days, in schools with exam integrity on:
//   1. each written question's answers (each student's latest submitted attempt) are split by language (Arabic script or not);
//   2. the answers are embedded by our own service (embedClient.ts) and every pair of classmates is compared (similarity.ts):
//      how far their closeness stands above what each usually reaches with the rest of the class, plus shared rare wording;
//   3. a pair past its length band's threshold raises one flag on each student's attempt (source 'mishkat'), naming no one in the
//      reason; the partner, the question and the numbers are in the evidence. Never any answer text.
// English: high for answers of 40+ words, medium for 15-39 words; under 15 words never (short answers converge by themselves).
// Arabic catches only near-identical answers (owner decision: option (a)), so it is worded that way.
// The teacher decides per assignment: "Alert me when two written answers are nearly identical" (Assignment.similarityAlerts, on by
// default). Off: nothing of that assignment is embedded or judged, in either language.
// Nothing here changes a grade or tells the student anything; the flags go to the teacher and the director only.

export const SIM_VERSION = 'sim-e5s-v1';
export type SimLang = 'en' | 'ar';
/** Where each language's flags go (models.ts FLAG_ROUTES), or 'off': not judged at all, nothing is embedded. Arabic: the owner chose
 *  option (a), near-identical answers only (docs/lms/ANTI_CHEAT_ACCURACY.md; thresholds 0.29 at 40+ words, 0.23 at 15-39). */
export const ROUTES: Record<SimLang, FlagRoute | 'off'> = { en: 'flag_teacher', ar: 'flag_teacher' };

export const SIM_CONFIG = {
  /** Assignments with a written answer submitted in this many days are judged again (a late answer changes the class's pairs). */
  sweepDays: 2,
  /** Answers of a language needed to judge a question: the "rest of the class" baseline needs a few. */
  minAnswers: 6,
  /** At most this many answers per question are compared (a class, not a year group). */
  maxAnswers: 200,
  /** Thresholds per language (research/anti-cheat/thresholds.json, measured on the test half; step 4). */
  thresholds: {
    en: { rareWeight: 0.25, bands: [{ minWords: 15, maxWords: 39, medium: 0.33 }, { minWords: 40, high: 0.08 }] },
    ar: { rareWeight: 0.25, bands: [{ minWords: 15, maxWords: 39, medium: 0.23 }, { minWords: 40, high: 0.29 }] },
  } satisfies Record<SimLang, SimilarityThresholds>,
};

const WRITTEN = new Set(['short-answer', 'open-response']);
const AR_LETTER = /[؀-ۿ]/u;
const LETTER = /\p{L}/u;

/** 'ar' when more than 30% of the letters are Arabic (as the accuracy test), else 'en'; null with no letters. */
export function langOf(text: string): SimLang | null {
  let letters = 0, ar = 0;
  for (const ch of text) if (LETTER.test(ch)) { letters++; if (AR_LETTER.test(ch)) ar++; }
  if (!letters) return null;
  return ar / letters > 0.3 ? 'ar' : 'en';
}

type Q = { id: string; type?: string; text?: string; modelAnswer?: string; correctAnswer?: string | number; acceptedAnswers?: string[] };
type AttemptRow = { id: string; studentId: string; assessmentId: string; assessmentTitle?: string; assignmentId?: string; subject?: string;
  submittedAt?: Date; answers?: { questionId: string; studentAnswer?: string | number }[] };

export interface SimGroup { questionId: string; questionNumber: number; lang: SimLang; shared: string[]; answers: { id: string; studentId: string; text: string }[] }

/** The written questions' answer groups of one test: each student's latest submitted attempt, one group per question and language,
 *  languages whose route is 'off' left out. Answer ids are attempt ids. Pure. */
export function similarityGroups(questions: Q[], attempts: AttemptRow[], routes: Record<SimLang, FlagRoute | 'off'> = ROUTES): SimGroup[] {
  const latest = new Map<string, AttemptRow>();
  for (const a of attempts) {
    const prev = latest.get(a.studentId);
    if (!prev || (a.submittedAt?.getTime() ?? 0) > (prev.submittedAt?.getTime() ?? 0)) latest.set(a.studentId, a);
  }
  const out: SimGroup[] = [];
  questions.forEach((q, i) => {
    if (!WRITTEN.has(q.type ?? '')) return;
    const shared = [q.text, q.modelAnswer, typeof q.correctAnswer === 'string' ? q.correctAnswer : undefined, ...(q.acceptedAnswers ?? [])].filter((s): s is string => !!s && !!s.trim());
    const by: Record<SimLang, SimGroup['answers']> = { en: [], ar: [] };
    for (const a of latest.values()) {
      const x = (a.answers ?? []).find((y) => y.questionId === q.id);
      const text = typeof x?.studentAnswer === 'string' ? x.studentAnswer.trim() : '';
      if (!text || wordCount(text) === 0) continue;
      const lang = langOf(text);
      if (lang) by[lang].push({ id: a.id, studentId: a.studentId, text });
    }
    for (const lang of ['en', 'ar'] as const) {
      if (routes[lang] === 'off' || by[lang].length < SIM_CONFIG.minAnswers) continue;
      out.push({ questionId: q.id, questionNumber: i + 1, lang, shared, answers: by[lang].slice(0, SIM_CONFIG.maxAnswers) });
    }
  });
  return out;
}

// ---------- reason (fusha and English); the partner is never named in it

export function simReason(lang: SimLang, questionNumber: number): { ar: string; en: string } {
  if (lang === 'ar') {
    // Arabic catches only near-identical answers (option (a)): say exactly that.
    return {
      ar: `إجابته المكتوبة عن السؤال ${questionNumber} شبه مطابقة لإجابة أحد زملاء الصف عن السؤال نفسه.`,
      en: `The written answer to question ${questionNumber} is near-identical to a classmate's answer to the same question.`,
    };
  }
  return {
    ar: `إجابته المكتوبة عن السؤال ${questionNumber} قريبة في معناها من إجابة أحد زملاء الصف عن السؤال نفسه قربًا أكبر بكثير مما تكون عليه إجابات هذا الصف عادةً.`,
    en: `The written answer to question ${questionNumber} is much closer in meaning to a classmate's answer to the same question than answers in this class usually are to each other.`,
  };
}

export interface SimHit { group: SimGroup; pair: PairResult }

/** Embeds the groups (one call per batch of texts) and returns every pair past its threshold. */
export async function judgeGroups(groups: SimGroup[], client: EmbedClient): Promise<SimHit[]> {
  const texts = groups.flatMap((g) => g.answers.map((a) => a.text));
  if (!texts.length) return [];
  const vecs = await client.embed(texts);
  if (vecs.length !== texts.length) throw new Error(`embed returned ${vecs.length} vectors for ${texts.length} texts`);
  const hits: SimHit[] = [];
  let k = 0;
  for (const g of groups) {
    const answers = g.answers.map((a) => ({ ...a, vec: vecs[k++] }));
    for (const pair of comparePairs(answers, sharedMaterial(g.shared), SIM_CONFIG.thresholds[g.lang])) if (pair.strength) hits.push({ group: g, pair });
  }
  return hits;
}

const RANK: Record<Strength, number> = { high: 0, medium: 1, low: 2 };
const r3 = (x: number) => Math.round(x * 1000) / 1000;

async function questionsOf(assessmentId: string, version?: number): Promise<Q[]> {
  const pick = 'questions.id questions.type questions.text questions.modelAnswer questions.correctAnswer questions.acceptedAnswers';
  const doc = version
    ? (await AssessmentVersion.findOne({ assessmentId, version }).select(pick).lean()) ?? (await Assessment.findOne({ id: assessmentId }).select(pick).lean())
    : await Assessment.findOne({ id: assessmentId }).select(pick).lean();
  return (doc?.questions ?? []) as Q[];
}

/** Judges one class test and raises its flags: one per attempt, its strongest pair first; all its pairs in the evidence. */
export async function runSimilarityForAssignment(assignmentId: string, institutionId: string, client: EmbedClient,
  routes: Record<SimLang, FlagRoute | 'off'> = ROUTES): Promise<{ judged: boolean; skipped?: string; groups: number; pairs: number; raised: number }> {
  const as = await Assignment.findOne({ id: assignmentId, institutionId }).select('id classId assessmentId assessmentVersion similarityAlerts').lean();
  if (!as) return { judged: false, skipped: 'no_assignment', groups: 0, pairs: 0, raised: 0 };
  // The teacher's option (on unless turned off): off = nothing is read, embedded or judged for this assignment.
  if (as.similarityAlerts === false) return { judged: false, skipped: 'alerts_off', groups: 0, pairs: 0, raised: 0 };
  const questions = await questionsOf(as.assessmentId, as.assessmentVersion);
  if (!questions.some((q) => WRITTEN.has(q.type ?? ''))) return { judged: false, skipped: 'no_written_questions', groups: 0, pairs: 0, raised: 0 };
  const attempts = await AssessmentAttempt.find({ assignmentId, institutionId, status: 'submitted' })
    .select('id studentId assessmentId assessmentTitle assignmentId subject submittedAt answers.questionId answers.studentAnswer').lean() as unknown as AttemptRow[];
  const groups = similarityGroups(questions, attempts, routes);
  if (!groups.length) return { judged: false, skipped: 'too_few_answers', groups: 0, pairs: 0, raised: 0 };
  const hits = await judgeGroups(groups, client);
  const byAttempt = new Map(attempts.map((a) => [a.id, a]));
  const per = new Map<string, { hit: SimHit; partner: { attemptId: string; studentId: string } }[]>();
  for (const h of hits) {
    const { pair } = h;
    per.set(pair.a, [...(per.get(pair.a) ?? []), { hit: h, partner: { attemptId: pair.b, studentId: pair.studentB } }]);
    per.set(pair.b, [...(per.get(pair.b) ?? []), { hit: h, partner: { attemptId: pair.a, studentId: pair.studentA } }]);
  }
  // The classmate's name for the teacher's evidence (the reason never names anyone).
  const partnerIds = [...new Set([...per.values()].flatMap((l) => l.map((x) => x.partner.studentId)))];
  const names = new Map((await Student.find({ id: { $in: partnerIds } }).select('id name').lean()).map((s) => [s.id, s.name ?? null]));
  let raised = 0;
  for (const [attemptId, list] of per) {
    const attempt = byAttempt.get(attemptId);
    if (!attempt) continue;
    list.sort((x, y) => RANK[x.hit.pair.strength!] - RANK[y.hit.pair.strength!] || y.hit.pair.score - x.hit.pair.score);
    const top = list[0];
    const route = routes[top.hit.group.lang];
    if (route === 'off') continue;
    await raiseFlag({
      institutionId, studentId: attempt.studentId, attemptId, assessmentId: attempt.assessmentId, assignmentId, classId: as.classId ?? null,
      subject: attempt.subject ?? null, assessmentTitle: attempt.assessmentTitle ?? null, type: 'semantic_similarity', source: MISHKAT_SOURCE,
      strength: top.hit.pair.strength!, route, score: Math.max(0, Math.min(1, top.hit.pair.score)),
      reason: simReason(top.hit.group.lang, top.hit.group.questionNumber),
      evidence: {
        partnerStudentId: top.partner.studentId,
        partnerName: names.get(top.partner.studentId) ?? null,
        pairs: list.slice(0, 10).map(({ hit: { group: g, pair: p }, partner }) => ({
          questionId: g.questionId, questionNumber: g.questionNumber, lang: g.lang, partnerStudentId: partner.studentId, partnerName: names.get(partner.studentId) ?? null,
          partnerAttemptId: partner.attemptId,
          strength: p.strength, score: r3(p.score), cos: r3(p.cos), excess: r3(p.excess), margin: r3(p.margin), rareExcess: r3(p.rareExcess), sharedPhrases: r3(p.lex),
          words: p.words, classAnswers: g.answers.length,
        })),
        encoder: client.model, thresholds: SIM_CONFIG.thresholds[top.hit.group.lang].bands,
      },
      detectorVersion: SIM_VERSION,
    });
    raised += 1;
  }
  return { judged: true, groups: groups.length, pairs: hits.length, raised };
}

export interface SimRun { assignments: number; judged: number; pairs: number; raised: number; skipped: Record<string, number>; failed: number; stoppedEarly?: boolean; notConfigured?: boolean }

/** Daily: every class test with an answer submitted in the last days, in schools with exam integrity on. */
export async function sweepSimilarity(opts: { now?: Date; budgetMs?: number; env?: NodeJS.ProcessEnv; client?: EmbedClient } = {}): Promise<SimRun> {
  const out: SimRun = { assignments: 0, judged: 0, pairs: 0, raised: 0, skipped: {}, failed: 0 };
  const schools = integritySchools(opts.env);
  if (!schools.length) return out;
  const cfg = opts.client ? null : embedConfig(opts.env);
  const client = opts.client ?? (cfg ? httpEmbedClient(cfg) : null);
  if (!client) return { ...out, notConfigured: true };
  const started = Date.now();
  const since = new Date((opts.now ?? new Date()).getTime() - SIM_CONFIG.sweepDays * 86_400_000);
  const recent = await AssessmentAttempt.aggregate<{ _id: { assignmentId: string; institutionId: string } }>([
    { $match: { institutionId: { $in: schools }, status: 'submitted', submittedAt: { $gte: since }, assignmentId: { $nin: [null, ''] } } },
    { $group: { _id: { assignmentId: '$assignmentId', institutionId: '$institutionId' } } },
  ]);
  for (const { _id } of recent) {
    if (opts.budgetMs !== undefined && Date.now() - started > opts.budgetMs) { out.stoppedEarly = true; break; }
    out.assignments += 1;
    try {
      const r = await runSimilarityForAssignment(_id.assignmentId, _id.institutionId, client);
      if (r.judged) out.judged += 1; else out.skipped[r.skipped!] = (out.skipped[r.skipped!] ?? 0) + 1;
      out.pairs += r.pairs; out.raised += r.raised;
    } catch (error) {
      out.failed += 1;
      logger.warn('exam_integrity_similarity_failed', { assignmentId: _id.assignmentId, error: serializeError(error) });
    }
  }
  return out;
}
