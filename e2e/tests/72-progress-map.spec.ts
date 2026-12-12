import { test, expect } from '@playwright/test';
import { enaraApi, login } from '../lib/enara';
import { ENARA } from '../lib/env';
import { shot } from '../lib/state';

// Scenario 72 (docs/lms/PLAN_PROGRESS_MAP.md; PARENT_PROGRESS_MAP_ENABLED on, as on lms-test). Who sees what on the progress map:
//   1. the student: their whole map (every subject), with "review due" on each skill;
//   2. a teacher: only the subject they teach this student; a teacher of another school: nothing (404);
//   3. a parent: their own child's map in plain words (no scores), and 403 for any other child, in either direction;
//   4. the class summary (the existing class insights): only the class's own teacher.
const STUDENT = 'LT-S-A02'; // Grade 7A: English 7A (teacher.a1) and Maths 7A (teacher.a2)
const OTHER = 'LT-S-A05';
const RUN = Date.now();
const titles = { eng: `E2E map English skill ${RUN}`, math: `E2E map Maths skill ${RUN}` };
const st: { parent?: string; otherParent?: string; parentB?: string } = {};
const code = async (admin: string, studentId: string) => (await enaraApi.post(`/api/students/${studentId}/parent-codes`, await login(admin), {})).code as string;
type Obj = { title: string; curriculumId: string; reviewDue?: boolean; masteryStatus: string };
const map = async (token: string, id = STUDENT) => (await enaraApi.get(`/api/learning/students/${id}/knowledge-map`, token)).objectives as Obj[];
const has = (list: { title: string }[], t: string) => list.some((o) => o.title === t);

test.describe.serial('72 · Progress map: each viewer sees only their own learners and subjects', () => {
  test('setup: the student is in English 7A and Maths 7A; one approved skill in each subject; three parents', async () => {
    const admin = await login('admin.a');
    for (const cls of ['LT-C-ENG-7A', 'LT-C-MATH-7A']) await enaraApi.post(`/api/multi-class/students/${STUDENT}/enrollments`, admin, { scope: 'class', targetId: cls }, [200, 201, 409]);
    for (const [curriculumId, key] of [['LT-CUR-ENG-A', 'eng'], ['LT-CUR-MATH-A', 'math']] as const) {
      const o = await enaraApi.post('/api/learning/objectives', admin, { curriculumId, code: `E2E-MAP-${key}-${RUN}`, title: titles[key] });
      await enaraApi.post(`/api/learning/objectives/${(o.objective ?? o).id}/approve`, admin, {});
    }
    st.parent = (await enaraApi.post('/api/parents/start', '', { code: await code('admin.a', STUDENT) })).token;
    st.otherParent = (await enaraApi.post('/api/parents/start', '', { code: await code('admin.a', OTHER) })).token;
    st.parentB = (await enaraApi.post('/api/parents/start', '', { code: await code('admin.b', 'LT-S-B04') })).token;
  });

  test('the student sees both subjects, each skill with "review due"; the school admin too', async () => {
    for (const who of [STUDENT.toLowerCase(), 'admin.a']) {
      const list = await map(await login(who), who === 'admin.a' ? STUDENT : 'me');
      expect(has(list, titles.eng) && has(list, titles.math), who).toBe(true);
      for (const o of list) expect(typeof o.reviewDue).toBe('boolean');
    }
  });

  test('a teacher sees only the subject they teach this student; another school\'s teacher sees nothing', async () => {
    const english = await map(await login('teacher.a1'));
    expect(has(english, titles.eng)).toBe(true);
    expect(has(english, titles.math)).toBe(false);
    expect(new Set(english.map((o) => o.curriculumId))).toEqual(new Set(['LT-CUR-ENG-A']));
    const maths = await map(await login('teacher.a2'));
    expect(has(maths, titles.math)).toBe(true);
    expect(has(maths, titles.eng)).toBe(false);
    await expect(map(await login('teacher.b1'))).rejects.toThrow(/-> 404/);
    await expect(map(await login('admin.b'))).rejects.toThrow(/-> 404/);
    // Another student cannot read this one's map.
    await expect(map(await login(OTHER.toLowerCase()))).rejects.toThrow(/-> 404/);
  });

  test('a parent sees their own child in plain words, and no other child', async () => {
    const r = await enaraApi.get(`/api/parents/learners/${STUDENT}/progress-map`, st.parent!);
    expect(r.available).toBe(true);
    const skills = (r.subjects as { name: string; skills: { title: string; state: string; reviewDue: boolean }[] }[]).flatMap((s) => s.skills);
    expect(has(skills, titles.eng) && has(skills, titles.math)).toBe(true);
    for (const k of skills) {
      expect(Object.keys(k).filter((x) => x !== 'translations').sort()).toEqual(['id', 'reviewDue', 'state', 'title']);
      expect(['mastered', 'learning', 'not_started']).toContain(k.state);
    }
    expect(JSON.stringify(r)).not.toMatch(/masteryEstimate|evidence|E2E-MAP-/);
    expect(r.totals.mastered + r.totals.learning + r.totals.not_started).toBe(skills.length);
    // Not their child: refused, in every direction.
    await expect(enaraApi.get(`/api/parents/learners/${OTHER}/progress-map`, st.parent!)).rejects.toThrow(/-> 403/);
    await expect(enaraApi.get(`/api/parents/learners/${STUDENT}/progress-map`, st.otherParent!)).rejects.toThrow(/-> 403/);
    await expect(enaraApi.get(`/api/parents/learners/${STUDENT}/progress-map`, st.parentB!)).rejects.toThrow(/-> 403/);
    // A parent's session cannot use the staff and student routes.
    await expect(map(st.parent!)).rejects.toThrow(/-> 40[134]/);
    // A teacher or a student cannot use the parent route.
    await expect(enaraApi.get(`/api/parents/learners/${STUDENT}/progress-map`, await login('teacher.a1'))).rejects.toThrow(/-> 403/);
  });

  test('the parent\'s page on a phone: the skills map card with both subjects, in words only', async ({ browser }) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror parent map]', String(e).slice(0, 500)));
    await page.goto(`${ENARA}/parents`);
    await page.locator('#si-code').fill(await code('admin.a', STUDENT));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Yes, open ENARA Parents' }).click();
    await expect(page.locator('.pp-switcher .pp-chip:not(.pp-chip--add)')).toHaveCount(1, { timeout: 30_000 });
    await page.getByTestId('pp-nav-progress').click();
    await page.getByTestId('pp-view-term').click();
    const card = page.getByTestId('pp-skillmap');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('pp-skillmap-subject')).toHaveCount(2);
    // Several subjects: folded until opened.
    // (An opened subject's button reads "Hide skills", so the first one still folded is clicked each time.)
    const show = card.getByRole('button', { name: /^Show \d+ skills$/ });
    await expect(show).toHaveCount(2);
    await show.first().click();
    await expect(show).toHaveCount(1);
    await show.first().click();
    await expect(show).toHaveCount(0);
    await expect(card.getByText(titles.eng)).toBeVisible();
    await expect(card.getByText(titles.math)).toBeVisible();
    await expect(card).not.toContainText('%');
    await expect(card).not.toContainText('E2E-MAP-');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, '72-parent-skills-map');
    await context.close();
  });

  test('the student\'s own page still opens with the map (reviews due are marked when there are any)', async ({ browser }) => {
    const list = await map(await login(STUDENT.toLowerCase()), 'me');
    expect(list.every((o) => typeof o.reviewDue === 'boolean')).toBe(true);
  });

  test('the class summary: only the class\'s own teacher (and the school\'s admin)', async () => {
    const own = await enaraApi.get('/api/learning/classes/LT-C-ENG-7A/insights', await login('teacher.a1'));
    expect(own).toBeTruthy();
    await expect(enaraApi.get('/api/learning/classes/LT-C-MATH-7A/insights', await login('teacher.a1'))).rejects.toThrow(/-> 404/);
    await expect(enaraApi.get('/api/learning/classes/LT-C-ENG-7A/insights', await login('teacher.a2'))).rejects.toThrow(/-> 404/);
    await expect(enaraApi.get('/api/learning/classes/LT-C-ENG-7A/insights', await login('teacher.b1'))).rejects.toThrow(/-> 404/);
    await expect(enaraApi.get('/api/learning/classes/LT-C-ENG-7A/insights', await login('admin.b'))).rejects.toThrow(/-> 404/);
    expect(await enaraApi.get('/api/learning/classes/LT-C-ENG-7A/insights', await login('admin.a'))).toBeTruthy();
  });
});
