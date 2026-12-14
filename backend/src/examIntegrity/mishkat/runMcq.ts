import { Assessment, AssessmentVersion } from '../../models/Assessment';
import { AssessmentAttempt } from '../../models/AssessmentAttempt';
import { Assignment } from '../../models/Assignment';
import { logger, serializeError } from '../../utils/logging';
import { raiseFlag } from '../flagStore';
import { EXAM_INTEGRITY_FLAG } from '../switch';
import { mcqPairs, type McqExamInput, type McqPair, type McqThresholds } from './mcqCopying';

// mcq_copying, live (anti-cheating track B, step 5; numbers: docs/lms/ANTI_CHEAT_ACCURACY.md "Pooling"). Daily, for each class with
// a test submitted in the last days, in schools with exam integrity on:
//   1. the class's last tests (assignments) with multiple-choice questions are put together, up to POOL_TESTS of them: one 10-20
//      question quiz is too short to show copying, while a pair who sit together week after week leaves evidence that adds up;
//   2. every pair of classmates is judged on the questions both answered (mcqCopying.ts, the joint model, Bonferroni over the class's
//      pairs): many IDENTICAL WRONG answers, beyond what the class's own answer patterns make likely;
//   3. a pair past a threshold raises one flag on each of the two students' latest attempt in the pool (source 'mishkat'), naming
//      no one in the reason; the partner and the matching questions are in the evidence for the teacher.
// Accuracy (real classes, 8 quizzes pooled, test half): high 5 of 182,439 innocent pairs; copying on every quiz caught 45% at high,
// 54% at medium; one quiz alone catches almost nothing. Nothing here changes a grade or tells the student anything.

export const MISHKAT_SOURCE = 'mishkat';
export const MCQ_VERSION = 'mcq-joint-pool-v1';
export const MCQ_CONFIG = {
  /** Tests of the class put together (newest first). */
  poolTests: 8,
  /** Only tests given in this many days before the newest one count. */
  poolDays: 120,
  /** At least this many multiple-choice questions in the pool, and this many students with answers. */
  minQuestions: 20,
  minClassSize: 10,
  /** Classes with a test submitted in this many days are re-judged each day. */
  sweepDays: 7,
  /** At most this many of the class's candidate assignments are looked at, newest first, to fill the pool. */
  scanAssignments: 200,
  thresholds: {
    alpha: 1,
    model: 'joint',
    levels: [
      { strength: 'high', minSame: 5, maxP: 1e-4 },
      { strength: 'medium', minSame: 4, maxP: 1e-3 },
    ],
  } satisfies McqThresholds,
};

const listOf = (v: unknown) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
export const integritySchools = (env: NodeJS.ProcessEnv = process.env) => listOf(env[EXAM_INTEGRITY_FLAG]);

type Q = { id: string; type?: string; options?: string[]; correctAnswer?: string | number };
type AttemptRow = { id: string; studentId: string; institutionId?: string; assessmentId: string; assessmentTitle?: string; assignmentId?: string; subject?: string;
  submittedAt?: Date; answers?: { questionId: string; studentAnswer?: string | number }[] };

export interface PoolTest { assignmentId: string; assessmentId: string; title: string; subject: string | null; at: Date; questions: Q[]; attempts: AttemptRow[] }

/** The pooled exam of a class's tests: items "<assignment>:<question>", multiple-choice questions with a key only, each student's
 * latest submitted attempt per test. Pure. */
export function poolExam(tests: PoolTest[]): McqExamInput & { latest: Map<string, AttemptRow & { at: number }> } {
  const items: string[] = [];
  const correct: Record<string, string> = {};
  const options: Record<string, number> = {};
  const answers = new Map<string, Record<string, string>>();
  const latest = new Map<string, AttemptRow & { at: number }>();
  for (const t of tests) {
    const mcq = t.questions.filter((q) => q.type === 'multiple-choice' && q.correctAnswer !== undefined && q.correctAnswer !== null && String(q.correctAnswer) !== '');
    if (!mcq.length) continue;
    for (const q of mcq) { const k = `${t.assignmentId}:${q.id}`; items.push(k); correct[k] = String(q.correctAnswer); options[k] = Math.max(2, q.options?.length ?? 4); }
    const byStudent = new Map<string, AttemptRow>();
    for (const a of t.attempts) {
      const prev = byStudent.get(a.studentId);
      if (!prev || (a.submittedAt?.getTime() ?? 0) > (prev.submittedAt?.getTime() ?? 0)) byStudent.set(a.studentId, a);
    }
    const ids = new Set(mcq.map((q) => q.id));
    for (const [sid, a] of byStudent) {
      const m = answers.get(sid) ?? {};
      for (const x of a.answers ?? []) {
        if (!ids.has(x.questionId) || x.studentAnswer === undefined || x.studentAnswer === null || String(x.studentAnswer) === '') continue;
        m[`${t.assignmentId}:${x.questionId}`] = String(x.studentAnswer);
      }
      answers.set(sid, m);
      const at = a.submittedAt?.getTime() ?? t.at.getTime();
      const cur = latest.get(sid);
      if (!cur || at > cur.at) latest.set(sid, { ...a, at });
    }
  }
  const students = [...answers.entries()].filter(([, m]) => Object.keys(m).length > 0).map(([id, m]) => ({ id, studentId: id, answers: m }));
  return { items, correct, options, students, latest };
}

// ---------- reason (fusha and English); the partner is never named in it

/** "في 7 أسئلة" / "في سؤالين" / "في 12 سؤالًا". */
function inQuestionsAr(n: number): string {
  if (n === 1) return 'في سؤالٍ واحد';
  if (n === 2) return 'في سؤالين';
  return n <= 10 ? `في ${n} أسئلة` : `في ${n} سؤالًا`;
}
/** "من أصل 40 سؤالًا" (the pool always has 20 or more). */
const outOfAr = (n: number) => (n <= 10 ? `من أصل ${n} أسئلة` : `من أصل ${n} سؤالًا`);
function testsAr(n: number): string {
  if (n === 1) return 'في هذا الاختبار';
  if (n === 2) return 'في آخر اختبارين للصف';
  return n <= 10 ? `في آخر ${n} اختبارات للصف` : `في آخر ${n} اختبارًا للصف`;
}
/** "1 in 10,000" as a round power of ten at or above the chance. */
function oneIn(p: number): number {
  const e = Math.floor(-Math.log10(Math.max(p, 1e-12)));
  return 10 ** Math.min(12, Math.max(1, e));
}
const fmt = (n: number) => n.toLocaleString('en-US');

export function mcqReason(same: number, both: number, tests: number, pAdj: number): { ar: string; en: string } {
  const k = oneIn(pAdj);
  return {
    ar: `تطابقت إجاباته الخاطئة مع إجابات أحد زملاء الصف ${inQuestionsAr(same)} ${outOfAr(both)} من أسئلة الاختيار من متعدد التي أجاب عنها كلاهما، ${testsAr(tests)}. واحتمال حدوث هذا التطابق مصادفةً أقل من 1 في ${fmt(k)}.`,
    en: `Gave the same wrong answer as a classmate on ${same} of the ${both} multiple-choice questions both answered${tests === 1 ? ' in this test' : ` in the class's last ${tests} tests`}. The chance of this by coincidence is below 1 in ${fmt(k)}.`,
  };
}

// ---------- the class's pool, from the database

async function questionsOf(assessmentId: string, version?: number): Promise<Q[]> {
  const pick = 'questions.id questions.type questions.options questions.correctAnswer';
  const doc = version
    ? (await AssessmentVersion.findOne({ assessmentId, version }).select(pick).lean()) ?? (await Assessment.findOne({ id: assessmentId }).select(pick).lean())
    : await Assessment.findOne({ id: assessmentId }).select(pick).lean();
  return ((doc?.questions ?? []) as Q[]).map((q) => ({ id: q.id, type: q.type, options: q.options, correctAnswer: q.correctAnswer }));
}

/** The class's assignments that can hold a class test, as a database filter, so the newest-first scan is not used up by ones that
 *  never can: drafts, assignments narrowed to a single learner (one student's own work) and spoken-exam formats. (Self-paced tests
 *  are not assignments, so they are never in a class's pool.) An empty or missing studentIds means the whole class. */
export const poolCandidateFilter = (classId: string, institutionId: string) => ({
  classId, institutionId,
  state: { $ne: 'draft' },
  format: { $nin: ['conversation', 'english_conversation'] },
  studentIds: { $not: { $size: 1 } },
});

export async function classPool(classId: string, institutionId: string): Promise<PoolTest[]> {
  // Filter first, then count: assignments without multiple-choice questions or with fewer than 2 submitted attempts are skipped as
  // the scan goes, and only the pool's own limits (POOL_TESTS, POOL_DAYS) or the scan cap stop it.
  const cursor = Assignment.find(poolCandidateFilter(classId, institutionId)).sort({ opensAt: -1 }).limit(MCQ_CONFIG.scanAssignments)
    .select('id assessmentId assessmentVersion title opensAt').lean().cursor();
  const out: PoolTest[] = [];
  let newest: number | null = null;
  for await (const as of cursor) {
    if (out.length >= MCQ_CONFIG.poolTests) break;
    const at = new Date(as.opensAt ?? 0);
    if (newest !== null && newest - at.getTime() > MCQ_CONFIG.poolDays * 86_400_000) break;
    const questions = await questionsOf(as.assessmentId, as.assessmentVersion);
    if (!questions.some((q) => q.type === 'multiple-choice')) continue;
    const attempts = await AssessmentAttempt.find({ assignmentId: as.id, institutionId, status: 'submitted' })
      .select('id studentId institutionId assessmentId assessmentTitle assignmentId subject submittedAt answers.questionId answers.studentAnswer').lean() as unknown as AttemptRow[];
    if (new Set(attempts.map((a) => a.studentId)).size < 2) continue;
    newest ??= at.getTime();
    out.push({ assignmentId: as.id, assessmentId: as.assessmentId, title: as.title, subject: attempts[0]?.subject ?? null, at, questions, attempts });
  }
  await cursor.close();
  return out;
}

export interface McqRun { classes: number; judged: number; pairs: number; raised: number; skipped: Record<string, number>; failed: number; stoppedEarly?: boolean }

/** Judges one class and raises its flags. */
export async function runMcqForClass(classId: string, institutionId: string): Promise<{ judged: boolean; skipped?: string; pairs: number; raised: number }> {
  const tests = await classPool(classId, institutionId);
  const exam = poolExam(tests);
  if (exam.items.length < MCQ_CONFIG.minQuestions) return { judged: false, skipped: 'too_few_questions', pairs: 0, raised: 0 };
  if (exam.students.length < MCQ_CONFIG.minClassSize) return { judged: false, skipped: 'too_few_students', pairs: 0, raised: 0 };
  const pairs = mcqPairs(exam, MCQ_CONFIG.thresholds).filter((p) => p.strength);
  // Per student: their flagged pairs, strongest first.
  const per = new Map<string, McqPair[]>();
  for (const p of pairs) for (const s of [p.a, p.b]) per.set(s, [...(per.get(s) ?? []), p]);
  const rank = { high: 0, medium: 1, low: 2 } as const;
  const testIds = tests.filter((t) => exam.items.some((i) => i.startsWith(`${t.assignmentId}:`)));
  let raised = 0;
  for (const [sid, list] of per) {
    list.sort((x, y) => rank[x.strength!] - rank[y.strength!] || x.pAdj - y.pAdj);
    const top = list[0];
    const attempt = exam.latest.get(sid);
    if (!attempt) continue;
    const partner = top.a === sid ? top.b : top.a;
    const testsWith = new Set(top.items.map((i) => i.split(':')[0]));
    const nTests = testIds.length;
    await raiseFlag({
      institutionId, studentId: sid, attemptId: attempt.id, assessmentId: attempt.assessmentId, assignmentId: attempt.assignmentId ?? null, classId,
      subject: attempt.subject ?? null, assessmentTitle: attempt.assessmentTitle ?? null, type: 'mcq_copying', source: MISHKAT_SOURCE,
      strength: top.strength!, score: Math.min(1, -Math.log10(Math.max(top.pAdj, 1e-12)) / 8),
      reason: mcqReason(top.sameWrong, top.bothWrong, nTests, top.pAdj),
      evidence: {
        partners: list.slice(0, 5).map((p) => ({ studentId: p.a === sid ? p.b : p.a, strength: p.strength, sameWrong: p.sameWrong, bothAnswered: p.bothWrong, expected: Math.round(p.expected * 100) / 100, pAdjusted: p.pAdj })),
        partnerStudentId: partner,
        sameWrongQuestions: top.items.slice(0, 40).map((i) => { const [assignmentId, questionId] = i.split(':'); return { assignmentId, questionId }; }),
        pooledTests: testIds.map((t) => ({ assignmentId: t.assignmentId, title: t.title, at: t.at.toISOString(), withSameWrong: testsWith.has(t.assignmentId) })),
        pooledQuestions: exam.items.length, classStudents: exam.students.length, model: 'joint', thresholds: MCQ_CONFIG.thresholds.levels,
      },
      detectorVersion: MCQ_VERSION,
    });
    raised += 1;
  }
  return { judged: true, pairs: pairs.length, raised };
}

/** Daily: every class with a test submitted in the last days, in schools with exam integrity on. */
export async function sweepMcqCopying(opts: { now?: Date; budgetMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<McqRun> {
  const schools = integritySchools(opts.env);
  const out: McqRun = { classes: 0, judged: 0, pairs: 0, raised: 0, skipped: {}, failed: 0 };
  if (!schools.length) return out;
  const started = Date.now();
  const since = new Date((opts.now ?? new Date()).getTime() - MCQ_CONFIG.sweepDays * 86_400_000);
  const assignmentIds = await AssessmentAttempt.distinct('assignmentId', { institutionId: { $in: schools }, status: 'submitted', submittedAt: { $gte: since }, assignmentId: { $nin: [null, ''] } });
  const classes = await Assignment.find({ id: { $in: assignmentIds } }).select('classId institutionId').lean();
  const seen = new Set<string>();
  for (const c of classes) {
    const key = `${c.institutionId}|${c.classId}`;
    if (!c.classId || seen.has(key)) continue;
    seen.add(key);
    if (opts.budgetMs !== undefined && Date.now() - started > opts.budgetMs) { out.stoppedEarly = true; break; }
    out.classes += 1;
    try {
      const r = await runMcqForClass(c.classId, c.institutionId);
      if (r.judged) out.judged += 1; else out.skipped[r.skipped!] = (out.skipped[r.skipped!] ?? 0) + 1;
      out.pairs += r.pairs; out.raised += r.raised;
    } catch (error) {
      out.failed += 1;
      logger.warn('exam_integrity_mcq_failed', { classId: c.classId, error: serializeError(error) });
    }
  }
  return out;
}
