import { test, expect } from '@playwright/test';
import { enaraApi, maintenance } from '../lib/enara';
import { secrets } from '../lib/env';

// Scenario 82: device flags (anti-cheating track C step 6, docs/lms/EXAM_DEVICE_FLAGS.md; LMS_EXAM_DEVICE_FLAGS_ENABLED on, as on
// lms-test). In the Saudi demo school (exam integrity on), four learners of 7A take one science quiz; their exam pages' events are
// sent as the app sends them (POST /api/me/exam-integrity/events, one browser id per device):
//   student02 works from a laptop and a phone at the same time, back and forth, answering on both  -> two_places (medium)
//   student03 and student04 use one tablet at the same time, each signed in in turn                 -> same_device on both, naming each other
//   student05 starts on a laptop, then finishes on a phone (one move: a resume)                     -> nothing
// Flags go to the teacher and the director only, with their reason in Arabic and English, source 'device'; the grades do not change.
const D = 'riyadh.school.enara.app';
const SCIENCE = `fahad.alshehri@${D}`;
const DIRECTOR = `admin@${D}`;
const CLASS = 'CLS-SA-7A-SCI';
const STAMP = Date.now() % 100000;
const S = (n: number) => ({ email: `student${String(n).padStart(2, '0')}@${D}`, id: `STU-SA-${String(n).padStart(3, '0')}` });
const TWO_PLACES = S(2);
const TABLET_A = S(3);
const TABLET_B = S(4);
const RESUME = S(5);

const sessions = new Map<string, string>();
async function token(email: string): Promise<string> {
  const known = sessions.get(email);
  if (known) return known;
  const r = await enaraApi.post<{ token: string }>('/api/auth/login', '', { email, password: secrets.enaraPassword });
  sessions.set(email, r.token);
  return r.token;
}

const QUESTIONS = ['q1', 'q2', 'q3', 'q4'];
type Stretch = { device: string; from: number; to: number; framed?: boolean };
/** The events of stretches of work (seconds from `base`): a question opened, then answered, every 5 s, one page per device. */
function batches(attemptId: string, base: number, stretches: Stretch[]) {
  const byDevice = new Map<string, { framed: boolean; events: { type: string; at: number; seq: number; questionId: string }[] }>();
  for (const s of stretches) {
    const d = byDevice.get(s.device) ?? { framed: s.framed === true, events: [] };
    for (let t = s.from, i = 0; t <= s.to; t += 5, i += 1) {
      d.events.push({ type: i % 2 ? 'question_answered' : 'question_opened', at: base + t * 1000, seq: d.events.length, questionId: QUESTIONS[Math.floor(i / 2) % QUESTIONS.length] });
    }
    byDevice.set(s.device, d);
  }
  return [...byDevice.entries()].map(([device, d]) => ({ attemptId, device, pageId: `page-${device}`, sentAt: Date.now(), framed: d.framed, events: d.events }));
}

async function startQuiz(student: { email: string }, assignmentId: string) {
  const t = await token(student.email);
  const started = await enaraApi.post(`/api/me/assignments/${assignmentId}/attempts`, t, {});
  return { t, attemptId: (started.attempt ?? started).id as string, startedAt: Date.now() };
}
async function send(t: string, list: ReturnType<typeof batches>) {
  for (const b of list) {
    const r = await enaraApi.post<{ enabled: boolean; recorded: number; dropped: number }>('/api/me/exam-integrity/events', t, b);
    expect(r.enabled).toBe(true);
    expect(r.dropped).toBe(0);
  }
}
const submit = (t: string, assignmentId: string, attemptId: string) =>
  enaraApi.post(`/api/me/assignments/${assignmentId}/attempts/${attemptId}/submit`, t, { answers: { q1: 'الماء', q2: 'الأكسجين', q3: 'الماء', q4: 'الشمس' } });

type StaffView = { attempt: { studentId: string }; flags: { type: string; source: string; strength: string; reason: { ar: string; en: string }; evidence: Record<string, any> }[] };
const deviceFlags = async (who: string, attemptId: string) =>
  ((await enaraApi.get<StaffView>(`/api/exam-integrity/attempts/${attemptId}`, await token(who))).flags ?? []).filter((f) => f.source === 'device');

test.describe.serial('82 · device flags: two places at once, one device for two students, and nothing for a resume', () => {
  const st: { assignmentId?: string; attempts: Record<string, string> } = { attempts: {} };

  test('the flags are raised for the teacher and the director, in Arabic and English; a resume raises nothing', async () => {
    test.setTimeout(300_000);
    await maintenance('POST', '/full-seed', { action: 'run-saudi', password: secrets.enaraPassword });
    const teacher = await token(SCIENCE);
    const title = `اختبار قصير: المادة وحالاتها (${STAMP})`;
    const mc = (id: string, text: string, answer: string, wrong: string[]) => ({ id, type: 'multiple-choice', text, options: [answer, ...wrong], correctAnswer: answer, points: 1, explanation: '' });
    const created = await enaraApi.post('/api/assessments', teacher, {
      title, subject: 'العلوم', curriculumId: 'CUR-SA-SCI', assessmentKind: 'quiz', difficulty: 'Easy', duration: 15, status: 'active', maxAttempts: 1, answerReveal: 'after-submit',
      instructions: 'اختبار قصير لسيناريو الاختبار الآلي.',
      questions: [
        mc('q1', 'ما المادة التي تتجمد عند صفر درجة مئوية؟', 'الماء', ['الحديد', 'الزيت', 'الملح']),
        mc('q2', 'ما الغاز الذي نتنفسه لنعيش؟', 'الأكسجين', ['الهيليوم', 'النيتروجين', 'الأرغون']),
        mc('q3', 'ما المادة التي تغلي عند مئة درجة مئوية؟', 'الماء', ['الذهب', 'الرمل', 'الزجاج']),
        mc('q4', 'ما مصدر الضوء في النهار؟', 'الشمس', ['القمر', 'المصباح', 'النجوم']),
      ],
    });
    const assessmentId = (created.assessment ?? created).id as string;
    await enaraApi.post(`/api/assessments/${assessmentId}/publish`, teacher, {});
    const asg = await enaraApi.post('/api/assignments', teacher, {
      classId: CLASS, studentIds: [TWO_PLACES.id, TABLET_A.id, TABLET_B.id, RESUME.id], assessmentId, title,
      dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), maxAttempts: 1, releasePolicy: 'auto',
    });
    st.assignmentId = (asg.assignment ?? asg).id as string;
    const id = st.assignmentId!;

    // The server keeps events from 2 minutes before the start to 1 minute ahead: each story fits in that window.
    // student02: laptop, phone, laptop, phone, each 20 s, 5 s apart, answering on both.
    const two = await startQuiz(TWO_PLACES, id);
    const base = two.startedAt - 100_000;
    await send(two.t, batches(two.attemptId, base, [
      { device: `e2e-laptop-${STAMP}`, from: 0, to: 20 }, { device: `e2e-phone-${STAMP}`, from: 25, to: 45 },
      { device: `e2e-laptop-${STAMP}`, from: 50, to: 70 }, { device: `e2e-phone-${STAMP}`, from: 75, to: 95 },
    ]));
    // student03 and student04: one tablet, each in turn, at the same time.
    const a = await startQuiz(TABLET_A, id);
    const b = await startQuiz(TABLET_B, id);
    const tablet = `e2e-tablet-${STAMP}`;
    const tb = Math.min(a.startedAt, b.startedAt) - 100_000;
    await send(a.t, batches(a.attemptId, tb, [{ device: tablet, from: 0, to: 20 }, { device: tablet, from: 60, to: 80 }]));
    await send(b.t, batches(b.attemptId, tb, [{ device: tablet, from: 30, to: 50 }, { device: tablet, from: 90, to: 110 }]));
    // student05: the laptop for a while, then the phone to the end (one move).
    const r = await startQuiz(RESUME, id);
    const rb = r.startedAt - 100_000;
    await send(r.t, batches(r.attemptId, rb, [{ device: `e2e-laptop5-${STAMP}`, from: 0, to: 60 }, { device: `e2e-phone5-${STAMP}`, from: 70, to: 140 }]));

    for (const x of [two, a, b, r]) await submit(x.t, id, x.attemptId);
    st.attempts = { two: two.attemptId, a: a.attemptId, b: b.attemptId, resume: r.attemptId };

    // two_places on student02, for the teacher.
    await expect.poll(async () => (await deviceFlags(SCIENCE, two.attemptId)).map((f) => `${f.type}:${f.strength}`), { timeout: 60_000 }).toEqual(['two_places:medium']);
    const [tp] = await deviceFlags(SCIENCE, two.attemptId);
    expect(tp.reason.ar).toContain('من جهازين في الوقت نفسه');
    expect(tp.reason.ar).toContain('من كلا الجهازين');
    expect(tp.reason.en).toContain('This attempt was worked on from 2 devices at the same time');
    expect(tp.evidence).toMatchObject({ returns: 2, answeredFromBoth: true });
    expect(JSON.stringify(tp.evidence)).not.toContain('الماء'); // facts only, never an answer

    // same_device on both tablet learners, each naming the other.
    await expect.poll(async () => (await deviceFlags(SCIENCE, a.attemptId)).map((f) => `${f.type}:${f.strength}`), { timeout: 60_000 }).toEqual(['same_device:high']);
    await expect.poll(async () => (await deviceFlags(SCIENCE, b.attemptId)).map((f) => `${f.type}:${f.strength}`), { timeout: 60_000 }).toEqual(['same_device:high']);
    const [fa] = await deviceFlags(SCIENCE, a.attemptId);
    const [fb] = await deviceFlags(DIRECTOR, b.attemptId);
    expect(fa.evidence.partners.map((p: { studentId: string }) => p.studentId)).toEqual([TABLET_B.id]);
    expect(fb.evidence.partners.map((p: { studentId: string }) => p.studentId)).toEqual([TABLET_A.id]);
    expect(fa.reason.ar).toContain('استُخدم الجهاز نفسه في هذه المحاولة وفي محاولة طالبٍ آخر في الاختبار نفسه');
    expect(fa.reason.en).toContain("The same device was used for this attempt and for another student's attempt at the same test");

    // The resume: nothing (the checks did run: give them the same time as the others).
    expect(await deviceFlags(SCIENCE, r.attemptId)).toEqual([]);
  });

  test('the learners see no flag and their grades are their own answers', async () => {
    for (const s of [TWO_PLACES, TABLET_A, TABLET_B, RESUME]) {
      const t = await token(s.email);
      const attemptId = s === TWO_PLACES ? st.attempts.two : s === TABLET_A ? st.attempts.a : s === TABLET_B ? st.attempts.b : st.attempts.resume;
      await expect.poll(async () => (await enaraApi.get<{ released?: boolean }>(`/api/me/assignments/${st.assignmentId}/attempts/${attemptId}/result`, t)).released, { timeout: 90_000 }).toBe(true);
      const result = await enaraApi.get<Record<string, unknown>>(`/api/me/assignments/${st.assignmentId}/attempts/${attemptId}/result`, t);
      expect(result.score).toBe(100);
      expect(JSON.stringify(result)).not.toMatch(/two_places|same_device|integrity|flag/i);
    }
  });
});
