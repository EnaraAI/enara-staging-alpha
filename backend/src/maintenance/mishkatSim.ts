// Mishkat simulation on lms-test (Saudi pack PR 17): many synthetic Arabic answers from simulated learners, graded through the real
// path (autoGrading.processAttempt: v3b, Mishkat, the merge guard) in the demo school SA-RIYADH-DEMO, under load like the end of a
// lesson. Run only by .github/workflows/sa-mishkat-sim.yml on a push to its own branch (src/scripts/saMishkatSim.ts).
//   - Simulated learners are their own Student records (STU-SA-SIM-*, reserved .invalid email, no user account, no parent link, no
//     class roster), so no real or demo learner's record is touched and no email can be sent.
//   - One held, closed assessment and assignment per class (grade), with the class's engine questions (language rubric of the item's
//     type, essay or short_answer, exactly as a teacher's) and one unanswered padding question, so a single answered question is never
//     near the pass mark (that flag belongs to whole attempts, not to one answer).
//   - Each grading is its own attempt (answer id and pass number in the id): a repeated answer is graded again as a new attempt.
//   - Nothing is changed but the two AI-grading switches, which the cleanup step puts back (mishkatCheck.cleanupCheck).
// Output: scores, criterion ids, flags, timings and ledger rows; never a token or the answer text.
import mongoose from 'mongoose';
import { Assessment, AssessmentVersion, type IQuestion } from '../models/Assessment';
import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { Assignment } from '../models/Assignment';
import { Institution } from '../models/Institution';
import { Student } from '../models/Student';
import { checkEngineQuestion } from '../assessment/questionBridge';
import { questionPoints } from '../services/assessmentVersions';
import { forgetFeatureFlags } from '../services/featureFlags';
import { CHECK_FLAGS } from './mishkatCheck';

export const SIM_ID = /^[A-Za-z0-9_-]{1,40}$/;
export const SIM_RUN = /^\d{14}$/;
const PAD_ID = 'msim-padding';
const asId = (run: string, cls: string) => `AS-MSIM-${run}-${cls}`;
const asgId = (run: string, cls: string) => `ASG-MSIM-${run}-${cls}`;
export const simStudentId = (id: string) => `STU-SA-SIM-${id}`;
export const simAttemptId = (run: string, answerId: string, pass: number) => `ATT-MSIM-${run}-${answerId}-P${pass}`;

export interface SimQuestion { id: string; type: 'essay' | 'short_answer'; text: string }
export interface SimClass { key: string; label: string; questions: SimQuestion[] }
export interface SimStudent { id: string; classKey: string; name?: string }

function engineQuestion(q: SimQuestion): IQuestion {
  const checked = checkEngineQuestion({ id: q.id, type: 'engine', text: q.text, engine: { type: q.type, domain: 'language', language: 'ar' } } as never);
  if (!checked.ok) throw new Error(`question ${q.id}: ${checked.problems.join('; ')}`);
  return { id: q.id, type: 'engine', text: q.text, explanation: '', source: 'manual', objectiveIds: [], engine: checked.engine, rubric: checked.rubric, points: checked.points } as unknown as IQuestion;
}
const padding = (): IQuestion => ({ id: PAD_ID, type: 'multiple-choice', text: 'سؤال إضافي للمحاكاة — لا يُجاب', options: ['أ', 'ب'], correctAnswer: 'أ', explanation: '', points: 30, source: 'manual', objectiveIds: [] } as unknown as IQuestion);

/** Problems with the input, in plain words; empty when it is usable. */
export function checkSimInput(classes: SimClass[], students: SimStudent[]): string[] {
  const p: string[] = [];
  if (!classes.length || classes.length > 8) p.push('classes: 1 to 8');
  for (const c of classes) {
    if (!SIM_ID.test(c.key)) p.push(`class key ${c.key}`);
    if (!c.questions?.length || c.questions.length > 40) p.push(`class ${c.key}: 1 to 40 questions`);
    for (const q of c.questions ?? []) {
      if (!SIM_ID.test(q.id) || q.id === PAD_ID) p.push(`question id ${q.id}`);
      if (q.type !== 'essay' && q.type !== 'short_answer') p.push(`question ${q.id}: type`);
      if (typeof q.text !== 'string' || !q.text.trim() || q.text.length > 2000) p.push(`question ${q.id}: text`);
    }
  }
  if (students.length > 400) p.push('students: at most 400');
  for (const s of students) if (!SIM_ID.test(s.id) || !classes.some((c) => c.key === s.classKey)) p.push(`student ${s.id}`);
  return p;
}

/** The school's AI grading on (previous values returned), the simulated learners, and per class a held assessment and assignment. */
export async function simSetup(school: string, teacherId: string, run: string, classes: SimClass[], students: SimStudent[]) {
  const problems = checkSimInput(classes, students);
  if (problems.length) return { error: problems.slice(0, 10).join('; ') };
  const inst = await Institution.collection.findOne({ id: school }, { projection: { features: 1 } });
  if (!inst) return { error: 'the Saudi demo school is not seeded' };
  const features = (inst.features ?? {}) as Record<string, unknown>;
  const previous = Object.fromEntries(CHECK_FLAGS.map((f) => [f, typeof features[f] === 'boolean' ? features[f] : null]));
  const now = new Date();
  for (const [i, s] of students.entries()) {
    const id = simStudentId(s.id);
    const cls = classes.find((c) => c.key === s.classKey)!;
    await Student.collection.updateOne({ id }, { $setOnInsert: { id, name: s.name || `طالب محاكاة ${i + 1}`, email: `sim-${s.id.toLowerCase()}@mishkat-sim.invalid`, institutionId: school, batchId: `GRP-SA-SIM-${cls.key}`,
      grade: cls.label, uiMode: 'standard', uiLanguage: 'ar', learningGoal: 'school', status: 'on track', progress: 0, avgScore: 0, origin: 'live', createdAt: now, updatedAt: now } }, { upsert: true });
  }
  for (const c of classes) {
    const questions = [...c.questions.map(engineQuestion), padding()];
    const title = `محاكاة مشكاة (تجريبي) — ${c.label} — ليس اختبارًا للطلاب`;
    const totalPoints = questions.reduce((n, q) => n + questionPoints(q), 0);
    await Assignment.deleteMany({ id: asgId(run, c.key) });
    await AssessmentVersion.deleteMany({ assessmentId: asId(run, c.key) });
    await Assessment.deleteMany({ id: asId(run, c.key) });
    await Assessment.create({ id: asId(run, c.key), title, subject: 'لغتي', description: title, institutionId: school, duration: 20, status: 'completed', difficulty: 'Medium', assessmentKind: 'practice',
      lifecycle: 'published', publishedVersion: 1, hasUnpublishedChanges: false, maxAttempts: 10, answerReveal: 'never', questions, createdBy: teacherId, language: 'ar', origin: 'live' });
    await AssessmentVersion.create({ assessmentId: asId(run, c.key), institutionId: school, version: 1, title, subject: 'لغتي', duration: 20, questions, totalPoints, publishedBy: teacherId, publishedAt: now });
    await Assignment.create({ id: asgId(run, c.key), institutionId: school, assessmentId: asId(run, c.key), assessmentVersion: 1, title, classId: `CLS-SA-SIM-${c.key}`, state: 'closed', opensAt: now, dueAt: now,
      timeZone: 'Asia/Riyadh', latePolicy: 'not_accepted', maxAttempts: 10, releasePolicy: 'manual', answerReveal: 'never', tutorPolicy: 'hints_only', assessmentKind: 'practice', format: 'written', extensions: [],
      createdBy: teacherId, history: [{ at: now, by: teacherId, action: 'published' }], origin: 'live' });
  }
  await Institution.collection.updateOne({ id: school }, { $set: Object.fromEntries(CHECK_FLAGS.map((f) => [`features.${f}`, true])) });
  forgetFeatureFlags(school);
  return { run, previous, classes: classes.map((c) => ({ key: c.key, label: c.label, questions: c.questions.length })), students: students.length, startedAt: now.toISOString() };
}

/** One grading: a new submitted attempt with only this answer, then the real grading path; the per-answer record and its ledger rows. */
export async function simGrade(school: string, p: { run: string; classKey: string; answerId: string; questionId: string; studentId: string; text: string; pass: number }) {
  const version = await AssessmentVersion.findOne({ assessmentId: asId(p.run, p.classKey), version: 1 }).lean();
  if (!version) return { error: 'no simulation assessment for this run and class (setup first)' };
  const questions = version.questions as IQuestion[];
  const q = questions.find((x) => x.id === p.questionId && x.type === 'engine');
  if (!q) return { error: `question ${p.questionId} is not in class ${p.classKey}` };
  const id = simAttemptId(p.run, p.answerId, p.pass);
  const now = new Date();
  const answers = questions.map((x) => ({ questionId: x.id, questionText: x.text, studentAnswer: x.id === q.id ? p.text : '', correctAnswer: '', isCorrect: false, explanation: '', points: 0, maxPoints: questionPoints(x) }));
  await AssessmentAttempt.create({ id, assessmentId: asId(p.run, p.classKey), assessmentTitle: version.title, subject: 'لغتي', studentId: simStudentId(p.studentId), institutionId: school, status: 'submitted', answers,
    startedAt: now, submittedAt: now, assignmentId: asgId(p.run, p.classKey), assessmentVersion: 1, gradingStatus: 'grading_queued', history: [{ at: now, by: 'maintenance', action: 'submitted' }], origin: 'live' });
  const { processAttempt } = await import('../services/autoGrading');
  const started = Date.now();
  const outcome = await processAttempt(id);
  const gradeMs = Date.now() - started;
  const a = await AssessmentAttempt.findOne({ id }).lean();
  const x = a?.answers.find((y) => y.questionId === q.id);
  const ledger = await mongoose.connection.collection('usage_ledger').find({ institutionId: school, 'refs.attemptId': id })
    .project({ _id: 0, modelName: 1, attempt: 1, status: 1, errorCode: 1, costInternal: 1, costStatus: 1, units: 1 }).toArray();
  const m = x?.mishkat as { status?: string; reason?: string; ms?: number; version?: string } | undefined;
  return {
    answerId: p.answerId, pass: p.pass, attemptId: id, classKey: p.classKey, questionId: q.id, type: (q.engine as { type?: string })?.type, outcome, gradeMs,
    gradingStatus: a?.gradingStatus, gradingError: a?.gradingError, points: x?.points, maxPoints: x?.maxPoints, grader: x?.grader, engine: x?.engine ?? null,
    flagged: x?.flagged ?? false, flagReasons: x?.flagReasons ?? [],
    mishkat: m ? { status: m.status === 'used' || m.status === 'unchanged' ? 'ok' : m.reason === 'timeout' ? 'timeout' : 'unavailable', detail: m.status, ...(m.reason ? { reason: m.reason } : {}), ms: m.ms ?? null, version: m.version ?? null } : { status: 'not_asked' },
    criteria: (x?.criteria ?? []).map((c: Record<string, unknown>) => ({ code: c.code, points: c.points, max: c.max, scoredBy: c.scoredBy ?? 'model', ...(c.modelPoints !== undefined ? { modelPoints: c.modelPoints } : {}), ...(c.reason && c.scoredBy !== 'mishkat' ? { reason: c.reason } : {}) })),
    ledger: { calls: ledger.length, costUsd: ledger.reduce((n, r) => n + (typeof r.costInternal === 'number' ? r.costInternal : 0), 0), statuses: ledger.map((r) => r.status),
      errors: ledger.filter((r) => r.status !== 'ok').map((r) => `${r.modelName}#${r.attempt}:${r.errorCode ?? r.status}`) },
  };
}

const pctl = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

/** Why the run's model calls failed (read only): ledger rows by model, attempt, status and error code, the same from ai_calls over the
 *  run's time span (with latency), and failures per minute. Codes and counts only; no text. */
export async function simErrors(school: string, run: string) {
  const rows = await mongoose.connection.collection('usage_ledger').find({ institutionId: school, 'refs.attemptId': { $regex: `^ATT-MSIM-${run}-` } })
    .project({ _id: 0, feature: 1, modelName: 1, attempt: 1, status: 1, errorCode: 1, createdAt: 1 }).toArray();
  const count = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((m, k) => { m[k] = (m[k] ?? 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  const ledger = count(rows.map((r) => `${r.feature}|${r.modelName}|attempt ${r.attempt}|${r.status}|${r.errorCode ?? '-'}`));
  const times = rows.map((r) => new Date(r.createdAt as Date).getTime()).filter(Number.isFinite);
  if (!times.length) return { rows: 0, ledger: [], aiCalls: [], perMinute: [] };
  const from = new Date(Math.min(...times) - 60_000), to = new Date(Math.max(...times) + 60_000);
  const calls = await mongoose.connection.collection('ai_calls').find({ institutionId: school, createdAt: { $gte: from, $lte: to } })
    .project({ _id: 0, feature: 1, modelName: 1, status: 1, errorCode: 1, latencyMs: 1 }).toArray();
  const groups = new Map<string, number[]>();
  for (const c of calls) { const k = `${c.feature}|${c.modelName}|${c.status}|${c.errorCode ?? '-'}`; groups.set(k, [...(groups.get(k) ?? []), typeof c.latencyMs === 'number' ? c.latencyMs : 0]); }
  const aiCalls = [...groups.entries()].map(([k, ms]) => ({ key: k, n: ms.length, msP50: pctl(ms, 50), msP95: pctl(ms, 95), msMax: Math.max(...ms) })).sort((a, b) => b.n - a.n);
  const perMinute = count(rows.filter((r) => r.status !== 'ok').map((r) => new Date(r.createdAt as Date).toISOString().slice(11, 16))).sort((a, b) => a[0].localeCompare(b[0]));
  return { rows: rows.length, from, to, ledger, aiCalls, perMinute, ...(await simRefusals(school, run)) };
}

/** Gradings refused before any provider call leave no ledger row: the run's failed grading proposals by their stored error (the first
 *  60 characters, which name the code), and the spend counters that can refuse a call (the test-spend cap and the school's own), in
 *  US dollars. Read only. */
async function simRefusals(school: string, run: string) {
  const props = await mongoose.connection.collection('grading_proposals').find({ institutionId: school, attemptId: { $regex: `^ATT-MSIM-${run}-` } })
    .project({ _id: 0, status: 1, error: 1, createdAt: 1 }).toArray();
  const by = new Map<string, { n: number; first: string; last: string }>();
  for (const p of props) {
    const k = `${p.status}|${String(p.error ?? '-').slice(0, 60)}`;
    const t = new Date(p.createdAt as Date).toISOString().slice(11, 19);
    const g = by.get(k) ?? { n: 0, first: t, last: t };
    g.n++; if (t < g.first) g.first = t; if (t > g.last) g.last = t;
    by.set(k, g);
  }
  const usd = (m: unknown) => (typeof m === 'number' ? Math.round(m) / 1e6 : null);
  const counters = await mongoose.connection.collection('budget_counters').find({ $or: [{ _id: { $regex: '^test_spend:' } }, { institutionId: school }] } as never)
    .project({ committedMicros: 1, settledMicros: 1, unknownMicros: 1, alerts: 1 }).toArray();
  const { getConfig } = await import('../config/env');
  const cap = getConfig().aiTestSpend;
  return {
    proposals: [...by.entries()].map(([k, g]) => ({ key: k, ...g })).sort((a, b) => b.n - a.n),
    testSpendCapUsd: cap?.capUsd ?? null,
    counters: counters.map((c) => ({ id: String(c._id), committedUsd: usd(c.committedMicros), settledUsd: usd(c.settledMicros), unknownUsd: usd(c.unknownMicros), alerts: c.alerts ?? [] })),
  };
}

/** The run's whole v3b spend so far, from the ledger (attempt ids of this run). */
export async function simSpend(school: string, run: string) {
  const rows = await mongoose.connection.collection('usage_ledger').find({ institutionId: school, feature: 'ai_grading', 'refs.attemptId': { $regex: `^ATT-MSIM-${run}-` } })
    .project({ _id: 0, costInternal: 1, status: 1 }).toArray();
  return { calls: rows.length, costUsd: rows.reduce((n, r) => n + (typeof r.costInternal === 'number' ? r.costInternal : 0), 0), notOk: rows.filter((r) => r.status !== 'ok').length };
}
