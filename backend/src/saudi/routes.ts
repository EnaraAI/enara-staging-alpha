import { Router, type NextFunction, type Response } from 'express';
import multer from 'multer';
import { authMiddleware, requireRole, type AuthRequest } from '../middleware/auth.middleware';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { getConfig } from '../config/env';
import { Institution } from '../models/Institution';
import { ensurePlainObject, rejectMongoOperators } from '../utils/validation';
import { defaultSaConfig, loadSaConfig, MADRASATI_LESSON_KEYS, saveSaConfig, SA_SOURCES, PLAN_LABELS } from './config';
import { saFeatureOn, saFeatures, saPackOnAnywhere, type SaFeature } from './flags';
import * as importer from './import/importer';

// Saudi pack routes (/api/sa; docs/saudi/SAUDI_PACK.md). Every route 404s unless the pack (and the route's feature) is on for the
// caller's school (LMS_SA_*_SCHOOLS). Staff only: teachers and academic managers read, the school admin edits; an ENARA admin
// names the school with ?institutionId=.
export type SaActor = { id: string; role: string; institutionId?: string };
const h = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) => asyncHandler(fn as never);
const notFound = () => new AppError('Route not found', 404, 'NOT_FOUND');

export const actorOf = (req: AuthRequest): SaActor => ({ id: req.user!.id, role: req.user!.role, institutionId: req.user!.institutionId });

/** The school a request acts on: the caller's own, or (ENARA admin) the one named in the query or body. */
export function schoolOf(req: AuthRequest): string {
  const u = req.user!;
  if (u.role === 'enara-admin') {
    const q = req.query.institutionId ?? (req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>).institutionId : undefined);
    if (typeof q !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(q)) throw new AppError('institutionId is required', 400, 'VALIDATION_ERROR');
    return q;
  }
  if (!u.institutionId) throw notFound();
  return u.institutionId;
}

/** Route guard: the feature must be on for the school the request acts on (404 otherwise, as if the route did not exist). */
export function requireSa(feature: SaFeature) {
  return (req: AuthRequest, _res: Response, next: NextFunction) => {
    try { next(saFeatureOn(feature, schoolOf(req)) ? undefined : notFound()); } catch (e) { next(e); }
  };
}

export const body = (req: AuthRequest) => { const b = ensurePlainObject(req.body); rejectMongoOperators(b); return b; };

export const saRoutes = Router();
saRoutes.use((_req, _res, next) => next(saPackOnAnywhere() ? undefined : notFound()), authMiddleware, requireRole('teacher', 'academic_manager', 'admin', 'enara-admin'));

// Which Saudi features are on for the school, and the school's name (the app's header and tabs).
saRoutes.get('/status', requireSa('pack'), h(async (req, res) => {
  const id = schoolOf(req);
  const inst = await Institution.findOne({ id }).select('id name country').lean();
  if (!inst) throw notFound();
  const { config } = await loadSaConfig(id);
  res.json({ school: { id: inst.id, name: inst.name, logoDataUrl: config.logoDataUrl ?? null }, features: saFeatures(id), role: req.user!.role });
}));

saRoutes.get('/config', requireSa('pack'), h(async (req, res) => {
  const { config, saved } = await loadSaConfig(schoolOf(req));
  const canEdit = req.user!.role === 'admin' || req.user!.role === 'enara-admin';
  res.json({ config, saved, canEdit, defaults: defaultSaConfig(), sources: SA_SOURCES, planLabels: PLAN_LABELS, madrasatiLessonKeys: MADRASATI_LESSON_KEYS });
}));

saRoutes.put('/config', requireSa('pack'), requireRole('admin', 'enara-admin'), h(async (req, res) => {
  const b = body(req);
  const config = await saveSaConfig(schoolOf(req), b.config, req.user!.id);
  res.json({ config, saved: true });
}));

// PR 1: Noor / Madrasati import (LMS_SA_IMPORT_SCHOOLS). Teachers and school admins import; academic managers read and export.
const writers = requireRole('teacher', 'admin', 'enara-admin');
// A static import (PR 1b): Vercel's file tracing then bundles the Excel libraries (read-excel-file, write-excel-file) on its own.
const imp = async () => importer;
saRoutes.post('/import/preview', requireSa('import'), writers, h(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await (await imp()).previewImport(actorOf(req), schoolOf(req), body(req)));
}));
saRoutes.post('/import/confirm', requireSa('import'), writers, h(async (req, res) => {
  res.status(201).json(await (await imp()).confirmImport(actorOf(req), schoolOf(req), body(req)));
}));
// PR 2: test analysis and group plans (LMS_SA_ANALYSIS_SCHOOLS). Teachers (their classes) and school admins draft, edit and
// approve plans; academic managers read the reports.
const ana = () => import('./analysis/analysis');
const plans = () => import('./analysis/plans');
const classParam = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : 'all');
saRoutes.get('/analysis', requireSa('analysis'), h(async (req, res) => { res.json(await (await ana()).listAnalysable(actorOf(req), schoolOf(req))); }));
saRoutes.get('/analysis/:assessmentId', requireSa('analysis'), h(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await (await ana()).analyseTest(actorOf(req), schoolOf(req), String(req.params.assessmentId).slice(0, 80), classParam(req.query.classId)));
}));
saRoutes.post('/analysis/:assessmentId/plans', requireSa('analysis'), writers, h(async (req, res) => {
  const b = body(req);
  res.status(201).json(await (await plans()).draftPlan(actorOf(req), schoolOf(req), String(req.params.assessmentId).slice(0, 80), classParam(b.classId), b.kind));
}));
saRoutes.put('/plans/:id', requireSa('analysis'), writers, h(async (req, res) => { res.json(await (await plans()).updatePlan(actorOf(req), schoolOf(req), String(req.params.id), body(req).content)); }));
saRoutes.post('/plans/:id/approve', requireSa('analysis'), writers, h(async (req, res) => { res.json(await (await plans()).approvePlan(actorOf(req), schoolOf(req), String(req.params.id))); }));

// PR 3: table of specifications (LMS_SA_SPEC_SCHOOLS). Teachers (their subjects) and school admins build; academic managers read.
const spec = () => import('./spec/spec');
saRoutes.get('/spec/options', requireSa('spec'), h(async (req, res) => { res.json(await (await spec()).specOptions(actorOf(req), schoolOf(req))); }));
saRoutes.post('/spec/preview', requireSa('spec'), h(async (req, res) => { res.json(await (await spec()).previewSpec(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.get('/spec', requireSa('spec'), h(async (req, res) => { res.json(await (await spec()).listSpecs(actorOf(req), schoolOf(req))); }));
saRoutes.post('/spec', requireSa('spec'), writers, h(async (req, res) => { res.status(201).json(await (await spec()).saveSpec(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.get('/spec/:id', requireSa('spec'), h(async (req, res) => { res.json(await (await spec()).getSpec(actorOf(req), schoolOf(req), String(req.params.id))); }));
saRoutes.put('/spec/:id', requireSa('spec'), writers, h(async (req, res) => { res.json(await (await spec()).saveSpec(actorOf(req), schoolOf(req), body(req), String(req.params.id))); }));
saRoutes.post('/spec/:id/build', requireSa('spec'), writers, h(async (req, res) => { res.json(await (await spec()).buildFromSpec(actorOf(req), schoolOf(req), String(req.params.id), { useAi: body(req).useAi === true })); }));

// PR 4: lesson plans on the school's template (LMS_SA_LESSONS_SCHOOLS). Teachers write their own; the school admin reads them.
const les = () => import('./lessons/lessons');
saRoutes.get('/lessons/options', requireSa('lessons'), h(async (req, res) => { res.json(await (await les()).lessonOptions(actorOf(req), schoolOf(req))); }));
saRoutes.get('/lessons', requireSa('lessons'), h(async (req, res) => { res.json(await (await les()).listLessons(actorOf(req), schoolOf(req))); }));
saRoutes.post('/lessons', requireSa('lessons'), writers, h(async (req, res) => { res.status(201).json(await (await les()).createLesson(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.get('/lessons/:id', requireSa('lessons'), h(async (req, res) => { res.json(await (await les()).getLesson(actorOf(req), schoolOf(req), String(req.params.id))); }));
saRoutes.put('/lessons/:id', requireSa('lessons'), writers, h(async (req, res) => { res.json(await (await les()).updateLesson(actorOf(req), schoolOf(req), String(req.params.id), body(req))); }));
saRoutes.post('/lessons/:id/save', requireSa('lessons'), writers, h(async (req, res) => { res.json(await (await les()).saveLessonVersion(actorOf(req), schoolOf(req), String(req.params.id))); }));

// PR 5: the parent report and its WhatsApp share (LMS_SA_PARENTS_SCHOOLS). Teachers (their classes) and school admins.
const rep = () => import('./parentReport/report');
/** The site the link points to: the host the teacher is on when it is this site (lms-test or saudi.enara.app), else APP_URL. */
export function linkOrigin(req: AuthRequest): string {
  const app = new URL(getConfig().appUrl);
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim().toLowerCase();
  return host && (host === app.host || /^(lms-test|saudi)\.enara\.app$/.test(host)) ? `https://${host}` : app.origin;
}
saRoutes.get('/parent-report', requireSa('parents'), h(async (req, res) => { res.json({ students: await (await rep()).studentsInScope(actorOf(req), schoolOf(req)) }); }));
saRoutes.get('/parent-report/:studentId', requireSa('parents'), h(async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(await (await rep()).reportForStaff(actorOf(req), schoolOf(req), String(req.params.studentId).slice(0, 80))); }));
saRoutes.get('/parent-report/:studentId/shares', requireSa('parents'), h(async (req, res) => { res.json(await (await rep()).listShares(actorOf(req), schoolOf(req), String(req.params.studentId).slice(0, 80))); }));
saRoutes.post('/parent-report/:studentId/share', requireSa('parents'), writers, h(async (req, res) => { res.status(201).json(await (await rep()).shareReport(actorOf(req), schoolOf(req), String(req.params.studentId).slice(0, 80), body(req), linkOrigin(req))); }));
saRoutes.post('/parent-report/shares/:shareId/revoke', requireSa('parents'), writers, h(async (req, res) => { res.json(await (await rep()).revokeShare(actorOf(req), schoolOf(req), String(req.params.shareId))); }));

// PR 6: behaviour notes (LMS_SA_BEHAVIOUR_SCHOOLS). Teachers note the learners of their classes; the principal (school admin) and the
// student counsellors named in the settings see the whole school's report.
const beh = () => import('./behaviour/notes');
saRoutes.get('/behaviour/catalog', requireSa('behaviour'), h(async (req, res) => { res.json(await (await beh()).behaviourCatalog(actorOf(req), schoolOf(req))); }));
saRoutes.get('/behaviour/report', requireSa('behaviour'), h(async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(await (await beh()).periodicReport(actorOf(req), schoolOf(req), req.query as Record<string, unknown>)); }));
saRoutes.get('/behaviour/students', requireSa('behaviour'), h(async (req, res) => { const { studentsInScope } = await rep(); res.json({ students: req.user!.role === 'teacher' || req.user!.role === 'admin' || req.user!.role === 'enara-admin' ? await studentsInScope(actorOf(req), schoolOf(req)) : [] }); }));
saRoutes.get('/behaviour/students/:studentId', requireSa('behaviour'), h(async (req, res) => { res.json(await (await beh()).studentBehaviour(actorOf(req), schoolOf(req), String(req.params.studentId).slice(0, 80), req.query as Record<string, unknown>)); }));
saRoutes.post('/behaviour/notes', requireSa('behaviour'), requireRole('teacher', 'admin'), h(async (req, res) => { res.status(201).json(await (await beh()).addNote(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.delete('/behaviour/notes/:id', requireSa('behaviour'), requireRole('teacher', 'admin', 'enara-admin'), h(async (req, res) => { res.json(await (await beh()).deleteNote(actorOf(req), schoolOf(req), String(req.params.id))); }));
saRoutes.get('/staff', requireSa('behaviour'), requireRole('admin', 'enara-admin'), h(async (req, res) => { res.json(await (await beh()).staffList(schoolOf(req))); }));

// PR 7: the teacher performance file (LMS_SA_PORTFOLIO_SCHOOLS). A teacher's own file; the school admin reads any teacher's.
const pf = () => import('./portfolio/portfolio');
saRoutes.get('/portfolio', requireSa('portfolio'), requireRole('teacher', 'admin', 'enara-admin'), h(async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(await (await pf()).portfolio(actorOf(req), schoolOf(req), req.query as Record<string, unknown>)); }));
saRoutes.get('/portfolio/teachers', requireSa('portfolio'), requireRole('admin', 'enara-admin'), h(async (req, res) => { res.json(await (await pf()).teachers(schoolOf(req))); }));
saRoutes.post('/portfolio/items', requireSa('portfolio'), requireRole('teacher', 'admin'), h(async (req, res) => { res.status(201).json(await (await pf()).addItem(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.delete('/portfolio/items/:id', requireSa('portfolio'), requireRole('teacher', 'admin'), h(async (req, res) => { res.json(await (await pf()).deleteItem(actorOf(req), schoolOf(req), String(req.params.id))); }));
saRoutes.get('/portfolio/items/:id/file', requireSa('portfolio'), requireRole('teacher', 'admin', 'enara-admin'), h(async (req, res) => {
  const f = await (await pf()).itemFile(actorOf(req), schoolOf(req), String(req.params.id));
  const ext = f.mime === 'application/pdf' ? 'pdf' : f.mime === 'image/png' ? 'png' : 'jpg';
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `inline; filename="evidence.${ext}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(f.body);
}));

// PR 8: time saved (LMS_SA_TIMESAVED_SCHOOLS). Teachers record their task times and answer the monthly question; the school
// admin sees the school's dashboard and exports it.
const tm = () => import('./time/time');
saRoutes.post('/time/start', requireSa('timesaved'), requireRole('teacher', 'admin'), h(async (req, res) => { res.status(201).json(await (await tm()).startTask(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.post('/time/:id/done', requireSa('timesaved'), requireRole('teacher', 'admin'), h(async (req, res) => { res.json(await (await tm()).finishTask(actorOf(req), schoolOf(req), String(req.params.id))); }));
saRoutes.get('/time/survey', requireSa('timesaved'), h(async (req, res) => { res.json(await (await tm()).surveyState(actorOf(req), schoolOf(req))); }));
saRoutes.post('/time/survey', requireSa('timesaved'), requireRole('teacher'), h(async (req, res) => { res.json(await (await tm()).answerSurvey(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.get('/time/dashboard', requireSa('timesaved'), requireRole('teacher', 'admin', 'enara-admin'), h(async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(await (await tm()).dashboard(actorOf(req), schoolOf(req), req.query as Record<string, unknown>)); }));
saRoutes.get('/time/export.csv', requireSa('timesaved'), requireRole('admin', 'enara-admin'), h(async (req, res) => {
  const f = await (await tm()).exportCsv(actorOf(req), schoolOf(req), req.query as Record<string, unknown>);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(f.body);
}));

// PR 11: the school's textbook structure (LMS_SA_CURRICULUM_SCHOOLS). Teachers and the school admin enter, draft (from a table of
// contents) and confirm it; academic managers read it.
const cur = () => import('./curriculum/curriculum');
saRoutes.get('/curriculum', requireSa('curriculum'), h(async (req, res) => { res.json(await (await cur()).listBooks(actorOf(req), schoolOf(req))); }));
saRoutes.post('/curriculum/toc', requireSa('curriculum'), writers, h(async (req, res) => { res.json(await (await cur()).draftFromToc(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.post('/curriculum', requireSa('curriculum'), writers, h(async (req, res) => { res.status(201).json(await (await cur()).saveBook(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.get('/curriculum/:id', requireSa('curriculum'), h(async (req, res) => { res.json(await (await cur()).getBook(actorOf(req), schoolOf(req), String(req.params.id))); }));
saRoutes.post('/curriculum/:id/confirm', requireSa('curriculum'), writers, h(async (req, res) => { res.json(await (await cur()).confirmBook(actorOf(req), schoolOf(req), String(req.params.id))); }));

// PR 12: NAFS-style practice (LMS_SA_NAFS_SCHOOLS). Teachers and the school admin draft (AI), write, check, approve items and build a
// practice test from approved ones; academic managers read. «تدريب على نمط نافس — ليست أسئلة رسمية».
const nafs = () => import('./nafs/nafs');
saRoutes.get('/nafs/options', requireSa('nafs'), h(async (req, res) => { res.json(await (await nafs()).nafsOptions(actorOf(req), schoolOf(req))); }));
saRoutes.get('/nafs/items', requireSa('nafs'), h(async (req, res) => { res.json(await (await nafs()).listItems(actorOf(req), schoolOf(req), req.query as Record<string, unknown>)); }));
saRoutes.post('/nafs/items/generate', requireSa('nafs'), writers, h(async (req, res) => { res.status(201).json(await (await nafs()).generateItems(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.post('/nafs/items', requireSa('nafs'), writers, h(async (req, res) => { res.status(201).json(await (await nafs()).saveItem(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.put('/nafs/items/:id', requireSa('nafs'), writers, h(async (req, res) => { res.json(await (await nafs()).saveItem(actorOf(req), schoolOf(req), body(req), String(req.params.id))); }));
// PR 14: a teacher's image for an item (multipart "image" + "alt"; png/jpg/webp up to 2 MB).
const itemImageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 3 } });
saRoutes.post('/nafs/items/:id/image', requireSa('nafs'), writers, (req, res, next) => itemImageUpload.single('image')(req, res, (e: unknown) => next(e && (e as { code?: string }).code === 'LIMIT_FILE_SIZE' ? new AppError('حجم الصورة أكبر من 2 ميغابايت', 413, 'UPLOAD_SIZE_NOT_ALLOWED') : e)),
  h(async (req, res) => { res.json(await (await nafs()).setItemImage(actorOf(req), schoolOf(req), String(req.params.id), (req as AuthRequest & { file?: Express.Multer.File }).file, (req.body as { alt?: unknown })?.alt)); }));
saRoutes.delete('/nafs/items/:id/image', requireSa('nafs'), writers, h(async (req, res) => { res.json(await (await nafs()).removeItemImage(actorOf(req), schoolOf(req), String(req.params.id))); }));
saRoutes.post('/nafs/items/:id/review', requireSa('nafs'), writers, h(async (req, res) => { res.json(await (await nafs()).reviewItem(actorOf(req), schoolOf(req), String(req.params.id), body(req).decision)); }));
saRoutes.get('/nafs/official', requireSa('nafs'), h(async (req, res) => { res.json((await nafs()).officialItems(actorOf(req), req.query as Record<string, unknown>)); }));
saRoutes.get('/nafs/balance', requireSa('nafs'), h(async (req, res) => { res.json(await (await nafs()).suggestBalance(actorOf(req), schoolOf(req), req.query as Record<string, unknown>)); }));
saRoutes.post('/nafs/practice', requireSa('nafs'), writers, h(async (req, res) => { res.status(201).json(await (await nafs()).buildPractice(actorOf(req), schoolOf(req), body(req))); }));
saRoutes.get('/nafs/readiness', requireSa('nafs'), h(async (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(await (await nafs()).readiness(actorOf(req), schoolOf(req), req.query as Record<string, unknown>)); }));

saRoutes.get('/import', requireSa('import'), h(async (req, res) => { res.json(await (await imp()).listImports(actorOf(req), schoolOf(req))); }));
saRoutes.get('/import/:id', requireSa('import'), h(async (req, res) => { res.json(await (await imp()).importDetail(actorOf(req), schoolOf(req), String(req.params.id))); }));
saRoutes.get('/import/:id/export', requireSa('import'), h(async (req, res) => {
  const f = await (await imp()).exportImport(actorOf(req), schoolOf(req), String(req.params.id));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(f.body);
}));

// PR 5: the parent's view of a shared report, by its signed, expiring link (no sign-in). 404 for anything not valid.
export const saPublicRoutes = Router();
saPublicRoutes.use((_req, _res, next) => next(saPackOnAnywhere() ? undefined : notFound()));
// PR 14: a question image (unguessable id; public like the official-form crops, so <img> loads it in the player and the LMS iframe).
saPublicRoutes.get('/question-image/:id', h(async (req, res) => {
  const img = await (await nafs()).questionImage(String(req.params.id));
  if (!img) throw notFound();
  res.setHeader('Content-Type', img.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(img.body);
}));
saPublicRoutes.get('/report/:token', h(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.json(await (await rep()).reportByToken(String(req.params.token).slice(0, 200)));
}));
