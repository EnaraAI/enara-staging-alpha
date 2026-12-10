import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { ENARA } from '../lib/env';
import { login } from '../lib/enara';

// Scenario 70: curriculum fixes 15 and 18 on lms-test.
//   1. A save names the revision it started from: a second save from the same old copy is refused (409)
//      and the first person's work stays. A removed file can't come back from an old copy.
//   2. Course material: the upload says up front what works (PDF or audio, up to 50 MB); a Word file
//      and a file over 50 MB are refused before anything is uploaded. A PDF over 4.5 MB gets a
//      direct-to-storage link (or the server says to use the normal upload when storage is off).
// Synthetic curriculum; deleted at the end. Nothing is uploaded.
const RUN = Date.now();
let ctx: APIRequestContext | undefined;
async function raw(method: string, path: string, token: string, body?: unknown) {
  ctx ??= await request.newContext({ baseURL: ENARA, ignoreHTTPSErrors: true, timeout: 60_000 });
  const r = await ctx.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data: body });
  return { status: r.status(), body: await r.json().catch(() => ({})) as any };
}

test.describe.serial('70 · Curriculum safe save and course uploads', () => {
  test('a save from an old copy is refused and the newer work stays', async () => {
    const admin = await login('admin.a');
    const made = await raw('POST', '/api/curriculums', admin, { name: `Safe save ${RUN}`, summary: 'E2E synthetic curriculum', chapters: [{ title: 'Lesson 1', description: 'Cells' }] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const cur = made.body.curriculum ?? made.body;
    try {
      expect(cur.revision).toBe(0);
      const first = await raw('PATCH', `/api/curriculums/${cur.id}`, admin, { revision: 0, summary: 'Saved first' });
      expect(first.status).toBe(200);
      expect(first.body.revision).toBe(1);
      const late = await raw('PATCH', `/api/curriculums/${cur.id}`, admin, { revision: 0, summary: 'Saved from an old copy' });
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('CURRICULUM_CHANGED');
      const now = await raw('GET', `/api/curriculums/${cur.id}`, admin);
      expect((now.body.curriculum ?? now.body).summary).toBe('Saved first');
      // An upload path that is not on this curriculum is never added by a save.
      const chapterId = (now.body.curriculum ?? now.body).chapters[0].id;
      const ghost = await raw('PATCH', `/api/curriculums/${cur.id}`, admin, { revision: 1, chapters: [{ id: chapterId, title: 'Lesson 1', uploads: ['/uploads/removed-file.pdf'], description: 'Cells' }] });
      expect(ghost.status).toBe(200);
      expect(ghost.body.chapters[0].uploads).toEqual([]);
    } finally {
      await raw('DELETE', `/api/curriculums/${cur.id}`, admin);
    }
  });

  test('course material: clear limits, checked before anything is uploaded', async () => {
    const admin = await login('admin.a');
    const classes = await raw('GET', '/api/course-instances', admin);
    expect(classes.status).toBe(200);
    const course = (classes.body as any[])[0];
    test.skip(!course, 'School A has no class on lms-test');
    const base = `/api/upload/course/${encodeURIComponent(course.id)}/file-uploads`;
    const word = await raw('POST', base, admin, { fileName: 'notes.docx', size: 1000 });
    expect(word.status).toBe(415);
    expect(word.body.error.message).toMatch(/PDF or an audio file.*50 MB/);
    const huge = await raw('POST', base, admin, { fileName: 'big.pdf', size: 51 * 1024 * 1024 });
    expect(huge.status).toBe(413);
    const pdf = await raw('POST', base, admin, { fileName: 'unit.pdf', size: 6 * 1024 * 1024 });
    expect([200, 409, 503]).toContain(pdf.status);
    if (pdf.status === 200) expect(pdf.body).toMatchObject({ contentType: 'application/pdf', uploadUrl: expect.any(String) });
    if (pdf.status === 503) expect(pdf.body.error.code).toBe('UPLOAD_STORAGE_UNAVAILABLE');
    if (pdf.status === 409) expect(pdf.body.error.code).toBe('DOCUMENT_SAFETY_GATE');
  });
});
