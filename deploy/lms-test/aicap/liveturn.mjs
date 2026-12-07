// lms-ai-test-cap (7 Dec 2026): ONE live-call turn on lms-test.enara.app as a Saudi seed learner, the way the browser does it
// (POST /api/avatar/session, then /api/avatar/query-stream, NDJSON lines), English. Prints each line's kind and sizes (no secrets),
// then ends the session. test.enara.app is frozen and never called.
const SITE = 'https://lms-test.enara.app';
const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
if (!token) { console.error('LMSTEST_MAINTENANCE_TOKEN is not set'); process.exit(1); }
const LEARNERS = ['tester01@riyadh.school.enara.app', 'hassan.shaker@school.enara.app'];
const site = (path, init = {}) => fetch(`${SITE}${path}`, { redirect: 'manual', ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 120_000) });
let session; let who;
for (const email of LEARNERS) {
  const r = await site('/api/maintenance/test-session', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, minutes: 10 }) });
  const j = await r.json().catch(() => ({}));
  console.log(`test-session ${email.split('@')[0]}: HTTP ${r.status} ${j.code ?? j.error?.code ?? ''}`);
  if (r.ok && j.token) { session = j.token; who = email.split('@')[0]; break; }
}
if (!session) process.exit(1);
const api = (path, init = {}) => site(path, { ...init, headers: { Authorization: `Bearer ${session}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
const list = await (await api('/api/me/courses')).json().catch(() => []);
const courses = Array.isArray(list) ? list : (list?.courses ?? []);
console.log(`courses: ${courses.map((c) => `${c.name ?? c.title}|${c.subject ?? ''}`).join(' ; ')}`);
const course = courses.find((c) => /english|super ?goal|إنجليزي/i.test(`${c.name ?? ''} ${c.title ?? ''} ${c.subject ?? ''}`)) ?? courses[0];
const courseId = String(course.id ?? course.courseId);
const tree = await (await api(`/api/me/courses/${encodeURIComponent(courseId)}`)).json().catch(() => null);
const lesson = (tree?.modules ?? []).flatMap((m) => m.lessons ?? [])[0];
console.log(`course ${course.name ?? course.title}; lesson ${lesson?.title ?? 'none'}`);
const t0 = Date.now();
const start = await api('/api/avatar/session', { method: 'POST', body: JSON.stringify({ course_id: courseId, lesson_id: lesson?.id, subject: String(course.subject ?? ''), lesson_title: lesson?.title ?? String(course.name ?? ''), preferred_language: 'english' }) });
const sj = await start.json().catch(() => ({}));
console.log(`session start: HTTP ${start.status} in ${Date.now() - t0} ms; keys ${Object.keys(sj).join(',')}; provider ${sj.provider ?? sj.mode ?? ''} ${sj.code ?? sj.error?.code ?? ''} ${typeof sj.message === 'string' ? sj.message.slice(0, 160) : ''}`);
const sid = sj.session_id;
if (!sid) process.exit(1);
async function turn(text, extra = {}) {
  const t1 = Date.now();
  const r = await api('/api/avatar/query-stream', { method: 'POST', timeoutMs: 180_000, body: JSON.stringify({ session_id: sid, messages: text ? [{ role: 'user', content: text }] : [], language: 'english', speak: true, avatar: true, ...extra }) });
  console.log(`query-stream ${JSON.stringify(extra)} "${text}": HTTP ${r.status} speech ${r.headers.get('X-Enara-Speech')} first byte ${Date.now() - t1} ms`);
  const raw = await r.text();
  let content = ''; const kinds = {};
  for (const line of raw.split('\n').map((l) => l.trim()).filter(Boolean)) {
    let d; try { d = JSON.parse(line); } catch { console.log(`non-JSON line: ${line.slice(0, 200)}`); continue; }
    for (const k of Object.keys(d)) kinds[k] = (kinds[k] ?? 0) + 1;
    if (d.content) content += d.content;
    if (d.error || d.code || d.message || d.fallback || d.voice_down) console.log(`line: ${JSON.stringify(d).slice(0, 300)}`);
  }
  console.log(`  ${Date.now() - t1} ms; line keys ${JSON.stringify(kinds)}; spoken ${content.length} chars: ${content.slice(0, 200).replace(/\s+/g, ' ')}`);
  return content.length;
}
const n0 = await turn('', { kind: 'opening' });
const n = n0 + (await turn('Hello! My name is Hassan.'));
await api(`/api/avatar/session/${encodeURIComponent(sid)}`, { method: 'DELETE' }).catch(() => undefined);
console.log(`LIVETURN ${n > 0 ? 'OK' : 'FAILED'} (${who})`);
process.exit(n > 0 ? 0 : 1);
