// lms-ai-test-cap (7 Dec 2026): after the deploy, ONE text tutor turn on lms-test.enara.app as a Saudi seed learner (tester01 when the
// test-session route allows it, else a 7A seed learner), English course. Passes when the tutor answers (no AI_TEST_SPEND_CAP).
// The tutor's main model is our own Gemma on Modal (no Anthropic spend). Token from the pipeline secret, never printed.
// test.enara.app is frozen and never called.
const SITE = 'https://lms-test.enara.app';
const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
if (!token) { console.error('LMSTEST_MAINTENANCE_TOKEN is not set'); process.exit(1); }
const LEARNERS = ['tester01@riyadh.school.enara.app', 'student01@riyadh.school.enara.app', 'student02@riyadh.school.enara.app'];
const site = (path, init = {}) => fetch(`${SITE}${path}`, { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 120_000) });
let session; let who;
for (const email of LEARNERS) {
  const r = await site('/api/maintenance/test-session', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, minutes: 10 }) });
  const j = await r.json().catch(() => ({}));
  console.log(`test-session ${email.split('@')[0]}: HTTP ${r.status} ${j.code ?? j.error?.code ?? ''}`);
  if (r.ok && j.token) { session = j.token; who = email.split('@')[0]; break; }
}
if (!session) { console.log('VERIFY FAILED: no test session for a Saudi seed learner'); process.exit(1); }
const api = (path, init = {}) => site(path, { ...init, headers: { Authorization: `Bearer ${session}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
const list = await (await api('/api/me/courses')).json().catch(() => []);
const courses = Array.isArray(list) ? list : (list?.courses ?? []);
const course = courses.find((c) => /english|super ?goal/i.test(`${c.name ?? ''} ${c.title ?? ''} ${c.subject ?? ''}`)) ?? courses[0];
console.log(`learner ${who}: ${courses.length} courses; using ${course ? (course.name ?? course.title ?? '?') : 'none'}`);
const s = await api('/api/me/tutor/sessions', { method: 'POST', body: JSON.stringify({ courseId: course ? String(course.id ?? course.courseId) : undefined, title: 'ai-test-cap check' }) });
const sj = await s.json().catch(() => ({}));
const sid = sj.id ?? sj._id ?? sj.session?.id ?? sj.sessionId;
console.log(`tutor session: HTTP ${s.status} ${sid ? 'created' : JSON.stringify(sj).slice(0, 200)}`);
if (!sid) process.exit(1);
const t0 = Date.now();
const m = await api(`/api/me/tutor/sessions/${encodeURIComponent(sid)}/messages`, { method: 'POST', timeoutMs: 180_000, body: JSON.stringify({ text: 'Hello! What is the English word for "كتاب"?' }) });
const mj = await m.json().catch(() => ({}));
const code = mj.code ?? mj.error?.code ?? '';
const reply = String(mj.reply ?? mj.text ?? mj.message?.text ?? mj.aiMessage?.text ?? mj.response ?? '');
console.log(`tutor turn: HTTP ${m.status} ${code} in ${Date.now() - t0} ms; reply ${reply.length} chars: ${reply.slice(0, 120).replace(/\s+/g, ' ')}`);
if (!reply) console.log(`body keys: ${Object.keys(mj).join(',')}`);
await api(`/api/me/tutor/sessions/${encodeURIComponent(sid)}`, { method: 'DELETE' }).catch(() => undefined);
const ok = m.ok && code !== 'AI_TEST_SPEND_CAP';
console.log(`VERIFY ${ok ? 'OK' : 'FAILED'}`);
process.exit(ok ? 0 : 1);
// run 2026-12-07T13:02:11Z
