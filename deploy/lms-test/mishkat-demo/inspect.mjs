// Read only (owner's submission, 15 Dec 2026): the grading of tester01's attempt on the Mishkat demo exam, as the 7T teacher sees it.
// GET calls only: no release, regrade or change. Nothing secret is printed. lms-test.enara.app only.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../lib.mjs';
const OUT = process.env.MK_OUT || 'out';
mkdirSync(OUT, { recursive: true });
const PW = process.env.SEED_USER_PASSWORD;
const TEACHER = 'reem.alharbi@riyadh.school.enara.app';
const ATTEMPT = process.env.MK_ATTEMPT; const ASG = process.env.MK_ASSIGNMENT;
const say = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const site = (path, init = {}) => fetch(assertSiteUrl(`${SITE}${path}`), { redirect: 'manual', ...init, signal: AbortSignal.timeout(60_000) });
const r = await site('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: TEACHER, password: PW }) });
const { token } = await r.json();
const get = async (p) => { const x = await site(p, { headers: { Authorization: `Bearer ${token}` } }); return { status: x.status, body: await x.json().catch(() => null) }; };
const out = { at: new Date().toISOString() };
const rev = await get(`/api/grading/attempts/${ATTEMPT}`);
out.reviewStatus = rev.status;
const at = rev.body?.attempt ?? {};
out.attempt = { gradingStatus: at.gradingStatus, status: at.status, submittedAt: at.submittedAt, totalPoints: at.totalPoints, maxPoints: at.maxPoints, score: at.score, gradingRuns: at.gradingRuns, gradingError: at.gradingError, exceptionReason: at.exceptionReason, nextGradingAt: at.nextGradingAt, updatedAt: at.updatedAt, history: (at.history ?? []).map((h) => ({ at: h.at, by: h.by, action: h.action, questionId: h.questionId, to: h.to, reason: h.reason })) };
out.items = (rev.body?.items ?? []).map((i) => ({
  q: i.question?.id, points: i.answer?.points, max: i.answer?.maxPoints, grader: i.answer?.grader, engine: i.answer?.engine, mishkat: i.answer?.mishkat, flagged: i.answer?.flagged, flagReasons: i.answer?.flagReasons, confidence: i.answer?.confidence,
  criteria: (i.answer?.criteria ?? []).map((c) => ({ code: c.code, points: c.points, max: c.max, scoredBy: c.scoredBy, modelPoints: c.modelPoints, reason: (c.reason ?? '').slice(0, 160) })),
  evaluations: (i.evaluations ?? []).map((e) => ({ points: e.points, status: e.status, modelName: e.modelName, createdAt: e.createdAt })),
  answerChars: String(i.answer?.studentAnswer ?? '').length,
}));
const q = await get(`/api/grading/queue?assignmentId=${encodeURIComponent(ASG)}`);
out.queueStatus = q.status;
out.queue = JSON.stringify(q.body).slice(0, 3000);
writeFileSync(join(OUT, 'inspect.json'), JSON.stringify(out, null, 2));
say(`attempt ${out.attempt.gradingStatus} ${out.attempt.totalPoints}/${out.attempt.maxPoints}; runs ${out.attempt.gradingRuns}; queue ${q.status}`);
for (const i of out.items) say(`${i.q}: ${i.points}/${i.max} grader=${i.grader} engine=${i.engine ?? '-'} mishkat=${i.mishkat?.status ?? '-'}${i.mishkat?.reason ? `(${i.mishkat.reason})` : ''} ${i.mishkat?.ms ?? ''}ms flags=${(i.flagReasons ?? []).join(',')}`);
