// sa-book-load (owner go, 7 Dec 2026): puts the lesson texts ocr.py made into the Saudi demo school's English course on
// lms-test.enara.app ONLY (seed saudi-v13: curriculum CUR-SA-ENG7S2, trial class 7T, learner tester01@). It signs in as the school's
// English teacher (her password is the GitHub secret SEED_USER_PASSWORD, through the environment only) and uses the ordinary teacher
// route for lesson documents (POST /api/documents: the rights confirmation, the school's safety gate, text extraction into passages).
// A re-run first deletes the earlier copies of the same files, so each lesson keeps exactly one. Then the $0 check: tester01@ signs in
// (HTTP status only), sees the English course and its lessons, and every lesson has passages. Prints counts only: never the book's
// text, a token or a password. test.enara.app is frozen: every call is checked to be on lms-test.enara.app (lib.mjs assertSiteUrl).
// No AI calls. Usage: node load.mjs book.json TEXT_DIR   (or: node load.mjs book.json --check-only)
import { readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, assertSiteUrl } from '../lib.mjs';

const [bookPath, textDir] = process.argv.slice(2);
const book = JSON.parse(readFileSync(bookPath, 'utf8'));
const checkOnly = textDir === '--check-only';
const password = process.env.SEED_USER_PASSWORD;
if (!password) throw new Error('SEED_USER_PASSWORD is not set');
const scrub = (s) => String(s).split(password).join('***').replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>');
const summary = (s) => { console.log(scrub(s)); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${scrub(s)}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, { method = 'GET', token, json, form } = {}) {
  const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) };
  const r = await fetch(assertSiteUrl(`${SITE}${path}`), { method, headers, body: json ? JSON.stringify(json) : form, signal: AbortSignal.timeout(120_000) });
  const body = await r.json().catch(() => null);
  return { status: r.status, body };
}

async function signIn(email) {
  const r = await api('/api/auth/login', { method: 'POST', json: { email, password } });
  if (r.status !== 200 || typeof r.body?.token !== 'string') return { status: r.status };
  if (process.env.GITHUB_ACTIONS) process.stdout.write(`::add-mask::${r.body.token}\n`);
  return { status: r.status, token: r.body.token };
}

const fileName = (l) => `${book.curriculumId}-${l.id}.txt`;
const lessonId = (l) => `${book.curriculumId}-${l.id}`;

async function documents(token) {
  const r = await api(`/api/documents?curriculumId=${encodeURIComponent(book.curriculumId)}`, { token });
  if (r.status !== 200) throw new Error(`documents list: HTTP ${r.status}`);
  return r.body.documents ?? [];
}

async function load(token) {
  // Earlier copies of these files (a re-run) go first.
  const names = new Set(book.lessons.map(fileName));
  for (const d of await documents(token)) {
    if (!names.has(d.fileName)) continue;
    const r = await api(`/api/documents/${encodeURIComponent(d.uploadId)}`, { method: 'DELETE', token });
    if (r.status !== 204) throw new Error(`delete an earlier copy: HTTP ${r.status}`);
  }
  for (const l of book.lessons) {
    const text = readFileSync(join(textDir, fileName(l)));
    const form = new FormData();
    form.append('file', new Blob([text], { type: 'text/plain' }), fileName(l));
    form.append('curriculumId', book.curriculumId);
    form.append('lessonId', lessonId(l));
    form.append('rightsAttested', 'true');
    const r = await api('/api/documents', { method: 'POST', token, form });
    if (r.status !== 201) throw new Error(`upload ${l.id}: HTTP ${r.status} ${r.body?.error?.code ?? r.body?.code ?? ''}`);
    console.log(`${l.id}: uploaded (${text.length} bytes), extraction ${r.body.document?.extractionStatus}, passages ${r.body.document?.chunkCount ?? 0}`);
  }
}

// Every lesson's document done with passages; extraction runs two files per upload, so the rest are nudged with the retry route.
async function passagesByLesson(token) {
  for (let round = 0; round < 8; round++) {
    const docs = (await documents(token)).filter((d) => book.lessons.some((l) => fileName(l) === d.fileName));
    const pending = docs.filter((d) => d.extractionStatus !== 'done');
    if (!pending.length || round === 7) return docs;
    for (const d of pending.slice(0, 2)) await api(`/api/documents/${encodeURIComponent(d.uploadId)}/retry`, { method: 'POST', token });
    await sleep(3000);
  }
  return [];
}

async function main() {
  const teacher = await signIn(book.teacher);
  if (!teacher.token) throw new Error(`teacher sign-in: HTTP ${teacher.status}`);
  if (!checkOnly) await load(teacher.token);
  const docs = await passagesByLesson(teacher.token);
  const per = book.lessons.map((l) => ({ id: l.id, doc: docs.find((d) => d.fileName === fileName(l) && d.lessonId === lessonId(l)) }));
  const loaded = per.filter((x) => x.doc?.extractionStatus === 'done' && (x.doc.chunkCount ?? 0) > 0);
  const passages = loaded.reduce((n, x) => n + x.doc.chunkCount, 0);
  for (const x of per) console.log(`${x.id}: ${x.doc ? `${x.doc.extractionStatus}, ${x.doc.chunkCount ?? 0} passages, scan ${x.doc.malwareScan}` : 'no document'}`);

  // The $0 check, as the learner.
  const learner = await signIn(book.learner);
  summary(`- tester sign-in \`${book.learner}\`: HTTP ${learner.status}`);
  let courseLine = 'not checked';
  let ok = Boolean(learner.token);
  if (learner.token) {
    const courses = await api('/api/me/courses', { token: learner.token });
    const english = (courses.body ?? []).find?.((c) => c.curriculumId === book.curriculumId);
    ok &&= courses.status === 200 && Boolean(english) && english.lessonsCount === book.lessons.length;
    courseLine = english ? `"${english.title}" (subject ${english.subject}), ${english.lessonsCount} lessons` : `HTTP ${courses.status}, English course not found`;
  }
  ok &&= loaded.length === book.lessons.length;
  summary(`- course seen by the tester: ${courseLine}`);
  summary(`- lessons with their text loaded: ${loaded.length}/${book.lessons.length} (${passages} passages)`);
  if (!ok) { process.exitCode = 1; summary('- RESULT: not ready'); } else summary('- RESULT: ready');
}

main().catch((e) => { console.error(scrub(e?.message ?? e)); process.exitCode = 1; });
