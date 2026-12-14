// Saudi demo (14 Dec 2026) read-only checks on lms-test.enara.app ONLY (test.enara.app is frozen and never called). No Anthropic.
//   node checks.mjs caps   SA-RIYADH-DEMO's caps and today's spend (POST /api/maintenance/ai-budget {action:"status"}: read only, the
//                          raise action is never sent), the environment test-spend counters (release-exposure scan: read only) and
//                          the test-spend cap (saudi-mishkat-sim sim-errors of the 2 Dec run: read only).
//   node checks.mjs turn   ONE real live-tutor turn as a 7A Riyadh seed learner (test-session route, never a demo account the demo
//                          uses), through /api/avatar/session + /api/avatar/query-stream like the browser; timings only; session ended.
// The maintenance token is only in the environment and the Authorization header; it is never printed. Times in Cairo, 12-hour.
import { appendFileSync } from 'node:fs';

const SITE = 'https://lms-test.enara.app';
const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
if (!token) { console.error('LMSTEST_MAINTENANCE_TOKEN is not set'); process.exit(1); }
const say = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n\n`); };
const cairo = (d = new Date()) => d.toLocaleTimeString('en-US', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit' });
const site = (path, init = {}) => fetch(`${SITE}${path}`, { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 120_000) });
const maint = async (path, body) => {
  const r = await site(`/api/maintenance${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const what = process.argv[2];

if (what === 'caps') {
  const day = new Date().toISOString().slice(0, 10);
  const b = await maint('/ai-budget', { action: 'status' });
  if (b.status !== 200) say(`CAPS ai-budget status: HTTP ${b.status}`);
  for (const s of b.body.schools ?? []) {
    say(`CAPS ${s.institutionId} at ${cairo()}: budget row ${s.budget}, enforced ${s.enforced}, paused ${s.paused}, caps ${JSON.stringify(s.before)}, ` +
      `today $${s.spend.today.committedUsd} (of which unknown-cost $${s.spend.today.unknownUsd}), month $${s.spend.month.committedUsd}, top learner today $${s.spend.topUserTodayUsd}`);
  }
  const counters = ['test_spend:__environment__', 'test_spend:lms-test-ai-2026-12', 'test_spend:lms-test-ai-2026-11', 'test_spend:lms-test-ai', `SA-RIYADH-DEMO:day:${day}`];
  const scan = await maint('/release-exposure', { action: 'scan', counters, since: `${day}T00:00:00Z` });
  say(`TESTSPEND counters (scan, read only): HTTP ${scan.status} ${JSON.stringify(scan.body.counters ?? scan.body.error ?? '')}`);
  const sim = await maint('/saudi-mishkat-sim', { action: 'sim-errors', run: '20261202154326' });
  const ts = (sim.body.counters ?? []).filter((c) => String(c.id).startsWith('test_spend:'));
  say(`TESTSPEND cap $${sim.body.testSpendCapUsd ?? '?'} (HTTP ${sim.status}); counters ${JSON.stringify(ts.map((c) => ({ id: c.id, committedUsd: c.committedUsd, unknownUsd: c.unknownUsd, alerts: c.alerts })))}`);
  process.exit(b.status === 200 ? 0 : 1);
}

if (what === 'turn') {
  // 7A learners other than student01 (the demo's own learner), first one the test-session route accepts (it refuses any account
  // a person has signed in with).
  const LEARNERS = ['student12', 'student11', 'student10', 'student09', 'student08'].map((n) => `${n}@riyadh.school.enara.app`);
  let session; let who;
  for (const email of LEARNERS) {
    const r = await site('/api/maintenance/test-session', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, minutes: 10 }) });
    const j = await r.json().catch(() => ({}));
    console.log(`test-session ${email.split('@')[0]}: HTTP ${r.status} ${j.code ?? j.error?.code ?? ''}`);
    if (r.ok && j.token) { session = j.token; who = email.split('@')[0]; break; }
  }
  if (!session) { say('TURN FAILED: no test session'); process.exit(1); }
  const api = (path, init = {}) => site(path, { ...init, headers: { Authorization: `Bearer ${session}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
  const list = await (await api('/api/me/courses')).json().catch(() => []);
  const courses = Array.isArray(list) ? list : (list?.courses ?? []);
  const course = courses.find((c) => /arab|لغتي|عربي/i.test(`${c.name ?? ''} ${c.title ?? ''} ${c.subject ?? ''}`)) ?? courses[0];
  if (!course) { say(`TURN FAILED: ${who} has no course`); process.exit(1); }
  const courseId = String(course.id ?? course.courseId);
  const tree = await (await api(`/api/me/courses/${encodeURIComponent(courseId)}`)).json().catch(() => null);
  const lesson = (tree?.modules ?? []).flatMap((m) => m.lessons ?? [])[0];
  const t0 = Date.now();
  const start = await api('/api/avatar/session', { method: 'POST', body: JSON.stringify({ course_id: courseId, lesson_id: lesson?.id, subject: String(course.subject ?? ''), lesson_title: lesson?.title ?? String(course.name ?? ''), preferred_language: 'arabic' }) });
  const sj = await start.json().catch(() => ({}));
  const startMs = Date.now() - t0;
  if (!sj.session_id) {
    say(`TURN live call FAILED at ${cairo()} (${who}): session start HTTP ${start.status} ${sj.code ?? sj.error?.code ?? ''} ${typeof sj.message === 'string' ? sj.message.slice(0, 120) : ''}`);
    // The text tutor (same tutor model, no video): one turn, so the model's latency is still measured.
    const cs = await api('/api/me/tutor/sessions', { method: 'POST', body: JSON.stringify({ courseId, lessonId: lesson?.id }) });
    const cj = await cs.json().catch(() => ({}));
    const tid = cj.id ?? cj.session?.id;
    if (!tid) { say(`TURN text chat FAILED: session HTTP ${cs.status} ${cj.code ?? ''}`); process.exit(1); }
    const t1 = Date.now();
    const r = await api(`/api/me/tutor/sessions/${encodeURIComponent(tid)}/messages/stream`, { method: 'POST', timeoutMs: 180_000, body: JSON.stringify({ text: 'مرحبًا، أنا جاهز للدرس.' }) });
    let raw = ''; let firstTok = null; const dec = new TextDecoder();
    if (r.body) for await (const c of r.body) { raw += dec.decode(c, { stream: true }); if (firstTok === null && raw.includes('"type":"token"')) firstTok = Date.now() - t1; }
    const total = Date.now() - t1;
    const ev = raw.split('\n').filter((l) => l.startsWith('data: ')).map((l) => { try { return JSON.parse(l.slice(6)); } catch { return {}; } });
    const done = ev.find((e) => e.type === 'done'); const err = ev.find((e) => e.type === 'error');
    const text = done?.assistantMessage?.text ?? ev.filter((e) => e.type === 'token').map((e) => e.delta).join('');
    say(`TURN text chat ${done && text ? 'OK' : 'FAILED'} at ${cairo()} (${who}, ${course.name ?? course.title}, Arabic): HTTP ${r.status}, first words ${firstTok ?? '-'} ms, whole reply ${total} ms, ${String(text ?? '').length} chars, model ${done?.meta?.model ?? done?.assistantMessage?.meta?.model ?? '?'}${err ? `, error ${err.code}` : ''}`);
    await api(`/api/me/tutor/sessions/${encodeURIComponent(tid)}`, { method: 'DELETE' }).catch(() => undefined);
    process.exit(1); // the live call is what the demo uses: still a failure
  }
  let ok = false;
  try {
    const t1 = Date.now();
    const r = await api('/api/avatar/query-stream', { method: 'POST', timeoutMs: 180_000, body: JSON.stringify({ session_id: sj.session_id, messages: [{ role: 'user', content: 'مرحبًا، أنا جاهز للدرس.' }], language: 'arabic', speak: true, avatar: true }) });
    const headersMs = Date.now() - t1;
    let firstText = null; let raw = '';
    if (r.body) {
      const dec = new TextDecoder();
      for await (const c of r.body) { raw += dec.decode(c, { stream: true }); if (firstText === null && /"content"\s*:\s*"[^"]/.test(raw)) firstText = Date.now() - t1; }
    }
    const totalMs = Date.now() - t1;
    let content = ''; const errs = [];
    for (const line of raw.split('\n').map((l) => l.trim()).filter(Boolean)) {
      try { const d = JSON.parse(line); if (d.content) content += d.content; if (d.error || d.code) errs.push(d.code ?? d.error); } catch { /* not JSON */ }
    }
    ok = r.status === 200 && content.length > 0;
    say(`TURN ${ok ? 'OK' : 'FAILED'} at ${cairo()} (${who}, ${course.name ?? course.title}, Arabic): session start ${startMs} ms (provider ${sj.provider}, teacher room ${sj.avatar_room ? 'yes' : 'no'}), ` +
      `reply headers ${headersMs} ms, first words ${firstText ?? '-'} ms, whole reply ${totalMs} ms, ${content.length} chars${errs.length ? `, errors ${JSON.stringify(errs).slice(0, 120)}` : ''}`);
  } finally {
    await api(`/api/avatar/session/${encodeURIComponent(sj.session_id)}`, { method: 'DELETE' }).catch(() => undefined);
  }
  process.exit(ok ? 0 : 1);
}
console.error('usage: node checks.mjs caps | turn'); process.exit(2);
