import { Request, Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { CourseInstance } from '../models/CourseInstance';
import { Curriculum } from '../models/Curriculum';
import { LessonPicture } from '../models/LessonPicture';
import { recordAudit } from '../services/auditTrail';
import { accessibilityOn, studentAccessibility } from '../services/accessibility';
import { speakForStudent, warmA11yVoice } from '../services/a11yVoice';
import {
  checkPicture, descriptionFromBody, draftDescription, isPictureId, newPictureId, pictureDraftAvailable, pictureView,
} from '../services/pictureDescriptions';
import { loadClassForStaff } from '../services/learningAccess';

// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md; switch LMS_ACCESSIBILITY_ENABLED, 404 everywhere while off).
// Lesson pictures and their descriptions: the director (workspace admin) for any class of their school, a teacher for the classes
// they teach (a picture belongs to a lesson of a class's curriculum); the academic manager reads. Each change is audited.
// Read aloud in ENARA's voice: a student with enaraVoice on asks for one sentence at a time (services/a11yVoice.ts).

const tenantOf = (req: AuthRequest): string => {
  const id = req.user?.institutionId;
  if (!id) throw new AppError('This account is not attached to a school', 403, 'NO_INSTITUTION');
  return id;
};
const notFound = () => new AppError('Picture not found', 404, 'PICTURE_NOT_FOUND');
const canWrite = (role?: string) => role === 'admin' || role === 'teacher';

type ClassRow = { id: string; courseName: string; curriculumId?: string; institutionId?: string };

// GET /api/accessibility/pictures: each class in reach, its lessons and their pictures; how many pictures have no description.
export const getLessonPictures = asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = tenantOf(req);
  const user = req.user!;
  const classes = (await CourseInstance.find({ institutionId, curriculumId: { $nin: [null, ''] }, ...(user.role === 'teacher' ? { instructorIds: user.id } : {}) })
    .select('id courseName curriculumId institutionId').sort({ courseName: 1 }).limit(200).lean()) as ClassRow[];
  const curriculumIds = [...new Set(classes.map((c) => c.curriculumId!).filter(Boolean))];
  const curricula = await Curriculum.find({ id: { $in: curriculumIds }, institutionId }).select('id name chapters.id chapters.title').lean();
  const byId = new Map(curricula.map((c) => [c.id, c]));
  const pictures = await LessonPicture.find({ institutionId, curriculumId: { $in: curriculumIds } })
    .select('id curriculumId chapterId description descriptionSource aiDraftedAt updatedAt').sort({ createdAt: 1 }).limit(2000).lean();
  const ofChapter = new Map<string, ReturnType<typeof pictureView>[]>();
  for (const p of pictures) {
    const k = `${p.curriculumId}|${p.chapterId}`;
    ofChapter.set(k, [...(ofChapter.get(k) ?? []), pictureView(p)]);
  }
  const out = classes.filter((c) => byId.has(c.curriculumId!)).map((c) => {
    const cur = byId.get(c.curriculumId!)!;
    return {
      id: c.id,
      name: c.courseName,
      curriculumId: cur.id,
      lessons: (cur.chapters ?? []).map((ch) => ({ id: ch.id, title: ch.title, pictures: ofChapter.get(`${cur.id}|${ch.id}`) ?? [] })),
    };
  });
  // A curriculum shared by two classes is counted once.
  const missing = pictures.filter((p) => !p.description).length;
  res.json({ canEdit: canWrite(user.role), aiAvailable: pictureDraftAvailable(), missing, classes: out });
});

// POST /api/accessibility/classes/:id/lessons/:lessonId/pictures (multipart: picture, optional description)
export const addLessonPicture = asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = tenantOf(req);
  if (!canWrite(req.user?.role)) throw new AppError('Access denied', 403, 'FORBIDDEN');
  const cls = await loadClassForStaff(req, String(req.params.id));
  if (cls.institutionId !== institutionId || !cls.curriculumId) throw new AppError('Class not found', 404, 'CLASS_NOT_FOUND');
  const chapterId = String(req.params.lessonId);
  const cur = await Curriculum.findOne({ id: cls.curriculumId, institutionId, 'chapters.id': chapterId }).select('id').lean();
  if (!cur) throw new AppError('Lesson not found', 404, 'LESSON_NOT_FOUND');
  const file = (req as AuthRequest & { file?: Express.Multer.File }).file;
  const { mime } = checkPicture(file);
  const description = (req.body as { description?: unknown })?.description === undefined ? '' : descriptionFromBody(req.body);
  const count = await LessonPicture.countDocuments({ institutionId, curriculumId: cur.id, chapterId });
  if (count >= 20) throw new AppError('A lesson can have at most 20 pictures', 409, 'TOO_MANY_PICTURES');
  const id = newPictureId();
  await LessonPicture.create({
    id, institutionId, curriculumId: cur.id, chapterId, mime, size: file!.size, data: file!.buffer,
    description, descriptionSource: description ? 'teacher' : '', createdBy: req.user!.id, updatedBy: req.user!.id,
  });
  await recordAudit('lesson_picture_added', req.user, { institutionId, type: 'lesson_picture', id }, { curriculumId: cur.id, chapterId, classId: cls.id, described: Boolean(description) });
  if (description) await recordAudit('picture_description_changed', req.user, { institutionId, type: 'lesson_picture', id }, { from: '', to: description, source: 'teacher' });
  const saved = await LessonPicture.findOne({ id }).select('-data').lean();
  res.status(201).json(pictureView(saved!));
});

/** A picture this account may change: its school's, and for a teacher one of a class they teach. */
async function pictureForStaff(req: AuthRequest, id: string) {
  const institutionId = tenantOf(req);
  if (!isPictureId(id)) throw notFound();
  const pic = await LessonPicture.findOne({ id, institutionId }).select('-data').lean();
  if (!pic) throw notFound();
  if (req.user!.role === 'teacher' && !(await CourseInstance.exists({ institutionId, curriculumId: pic.curriculumId, instructorIds: req.user!.id }))) throw notFound();
  return { pic, institutionId };
}

// PUT /api/accessibility/pictures/:id { description } ("" clears: the picture is flagged again)
export const setPictureDescription = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!canWrite(req.user?.role)) throw new AppError('Access denied', 403, 'FORBIDDEN');
  const description = descriptionFromBody(req.body);
  const { pic, institutionId } = await pictureForStaff(req, String(req.params.id));
  const saved = await LessonPicture.findOneAndUpdate(
    { id: pic.id, institutionId },
    { $set: { description, descriptionSource: description ? 'teacher' : '', updatedBy: req.user!.id } },
    { new: true, projection: { data: 0 } },
  ).lean();
  await recordAudit('picture_description_changed', req.user, { institutionId, type: 'lesson_picture', id: pic.id }, { from: pic.description || '', to: description, source: description ? 'teacher' : '' });
  res.json(pictureView(saved!));
});

// POST /api/accessibility/pictures/:id/draft { lang: 'ar' | 'en' }: the AI's description, once per picture.
export const draftPictureDescription = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!canWrite(req.user?.role)) throw new AppError('Access denied', 403, 'FORBIDDEN');
  const { pic, institutionId } = await pictureForStaff(req, String(req.params.id));
  const lang = (req.body as { lang?: unknown })?.lang === 'ar' ? 'ar' : 'en';
  const cur = await Curriculum.findOne({ id: pic.curriculumId, institutionId }).select('name chapters.id chapters.title').lean();
  const lesson = cur?.chapters?.find((c) => c.id === pic.chapterId)?.title ?? '';
  const saved = await draftDescription({ pictureId: pic.id, institutionId, userId: req.user!.id, lang, context: [cur?.name, lesson].filter(Boolean).join(' · ') });
  await recordAudit('picture_description_changed', req.user, { institutionId, type: 'lesson_picture', id: pic.id }, { from: '', to: saved?.description ?? '', source: 'ai' });
  res.json(pictureView(saved!));
});

// DELETE /api/accessibility/pictures/:id
export const removeLessonPicture = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!canWrite(req.user?.role)) throw new AppError('Access denied', 403, 'FORBIDDEN');
  const { pic, institutionId } = await pictureForStaff(req, String(req.params.id));
  await LessonPicture.deleteOne({ id: pic.id, institutionId });
  await recordAudit('lesson_picture_removed', req.user, { institutionId, type: 'lesson_picture', id: pic.id }, { curriculumId: pic.curriculumId, chapterId: pic.chapterId, description: pic.description || '' });
  res.status(204).end();
});

// GET /api/accessibility-public/lesson-picture/:id: the picture's bytes, by its unguessable id (an <img> sends no sign-in header).
export const getLessonPictureImage = asyncHandler(async (req: Request, res: Response) => {
  if (!accessibilityOn()) throw new AppError('Not found', 404, 'NOT_FOUND');
  const id = String(req.params.id);
  if (!isPictureId(id)) throw notFound();
  const pic = await LessonPicture.findOne({ id }).select('mime data').lean();
  if (!pic) throw notFound();
  const d = pic.data as unknown as Buffer | { buffer: Buffer };
  res.setHeader('Content-Type', pic.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(Buffer.isBuffer(d) ? d : Buffer.from(d.buffer));
});

/** The signed-in student's ENARA-voice setting is on (404 while the switch is off; 403 when the setting is off). */
async function requireEnaraVoice(req: AuthRequest): Promise<string> {
  if (!accessibilityOn()) throw new AppError('Not found', 404, 'NOT_FOUND');
  const user = req.user!;
  const eff = await studentAccessibility(user.studentId, user.institutionId);
  if (!user.studentId || !eff?.settings?.enaraVoice) throw new AppError("Read aloud in ENARA's voice is not switched on for this student", 403, 'FORBIDDEN');
  return user.studentId;
}

// POST /api/me/accessibility/speech { text, lang }: one sentence's MP3 in ENARA's voice (cached), or 503 (the browser's voice reads it).
export const speakForMe = asyncHandler(async (req: AuthRequest, res: Response) => {
  const studentId = await requireEnaraVoice(req);
  const body = (req.body ?? {}) as { text?: unknown; lang?: unknown };
  const out = await speakForStudent({ studentId, text: body.text, lang: body.lang });
  res.setHeader('Content-Type', out.mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Speech-Cache', out.cached ? 'hit' : 'miss');
  res.send(out.audio);
});

// POST /api/me/accessibility/speech/warm: a lesson page opened; wake the voice (does not wait).
export const warmMySpeech = asyncHandler(async (req: AuthRequest, res: Response) => {
  await requireEnaraVoice(req);
  warmA11yVoice();
  res.status(204).end();
});
