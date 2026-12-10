import mongoose from 'mongoose';
import { queueCurriculumProcessing } from '../services/curriculumExtraction';
import { withLiveGroupCounts } from '../services/groupCounts';
import { sanitizeLanguageSpec } from '../services/languageTeachingContext';
import { unsignUploadPath } from '../utils/uploadSigning';
import { ownerFromName, ownUploadsOnly, resolveUpload, schoolSlug, storedUploadName } from '../services/uploadAccess';
import { Response } from 'express';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { Curriculum } from '../models/Curriculum';
import { Batch } from '../models/Batch';
import { CourseInstance } from '../models/CourseInstance';
import { CurriculumChunk, CurriculumFileJob } from '../models/CurriculumChunk';
import { syncAssignedBatches, syncGroupCurricula } from '../services/curriculumLinks';
import { hasPermission } from '../auth/permissions';
import { isDocumentSafetyRequired } from '../services/documentSafety';
import { readAttestation, registerDocument } from '../services/documents';
import { claimDirectUpload, discardDirectUpload, issueDirectUpload } from '../services/directUpload';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { getConfig } from '../config/env';
import {
  assertSameInstitution,
  resolveWriteInstitutionId,
  scopedFilter,
} from '../auth/authorization';
import {
  generateCurriculumId,
  generateChapterId,
  formatDate,
  buildDeploymentLink,
} from '../utils/idGenerator';
import { toPlainObject } from '../utils/serialize';
import {
  ensurePlainObject,
  escapeRegex,
  getOptionalId,
  getOptionalString,
  getOptionalStringArray,
  getPagination,
  getRequiredString,
  rejectMongoOperators,
} from '../utils/validation';
import {
  hasVideoSignature,
  MAX_VIDEO_BYTES,
  sanitizeFileName,
  validateUploadFile,
  VIDEO_TYPES,
} from '../utils/uploadSecurity';
import {
  createDirectUploadUrl,
  deleteUpload,
  inspectUpload,
  isRemoteUploadStorage,
  saveUpload,
} from '../services/uploadStorage';

function toCurriculumResponse(doc: InstanceType<typeof Curriculum>) {
  const plain = toPlainObject(doc) as Record<string, unknown>;
  // The saved link holds the address the site had when the course was
  // published (once a hosting address): always give the current one.
  if (plain.deploymentLink) plain.deploymentLink = buildDeploymentLink(String(plain.id));
  return plain;
}

// Who may see or change a curriculum (P1). School content managers (admins)
// keep the full school scope. Everyone else (teachers) reads what they wrote
// or what is linked to a class they teach, and writes only what they wrote.
export async function curriculumScope(req: AuthRequest, extra: Record<string, unknown>, mode: 'read' | 'write'): Promise<Record<string, unknown>> {
  const base = scopedFilter(req, extra);
  if (hasPermission(req, 'content:manage_school')) return base;
  const userId = req.user!.id;
  if (mode === 'write') return { ...base, createdBy: userId };
  const linked = (await CourseInstance.find({ institutionId: req.user!.institutionId, instructorIds: userId }).select('curriculumId').lean())
    .map((c) => c.curriculumId)
    .filter(Boolean) as string[];
  return { ...base, $and: [{ $or: [{ createdBy: userId }, { id: { $in: linked } }] }] };
}

export const listCurriculums = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { search, type, status } = req.query;
  const filter: Record<string, unknown> = await curriculumScope(req, {}, 'read');
  const { limit, skip } = getPagination(req.query);

  if (type && type !== 'All Types') filter.type = type;
  if (status && status !== 'All Status') filter.status = String(status).toLowerCase();

  let query = Curriculum.find(filter).sort({ updatedAt: -1 });

  if (search) {
    const s = escapeRegex(String(search).slice(0, 80));
    query = Curriculum.find({
      ...filter,
      $or: [
        { name: { $regex: s, $options: 'i' } },
        { id: { $regex: s, $options: 'i' } },
        { courseName: { $regex: s, $options: 'i' } },
        { type: { $regex: s, $options: 'i' } },
      ],
    }).sort({ updatedAt: -1 });
  }

  const curriculums = await query.skip(skip).limit(limit);
  res.json(curriculums.map(toCurriculumResponse));
});

export const getCurriculum = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'read'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  res.json(toCurriculumResponse(curriculum));
});

export const createCurriculum = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const {
    chapters,
    status = 'draft',
  } = body;

  const name = getRequiredString(body, 'name', { max: 160 });
  const summary = getRequiredString(body, 'summary', { max: 4000 });
  const courseName = getOptionalString(body, 'courseName', { max: 160 }) || '';
  const type = getOptionalString(body, 'type', { max: 80 }) || 'National';
  const level = getOptionalString(body, 'level', { max: 80 }) || '';
  const languages = getOptionalStringArray(body, 'languages', { maxItems: 12, maxLength: 40 }) || ['English'];
  const description = getOptionalString(body, 'description', { max: 8000 }) || '';
  const institutionId = resolveWriteInstitutionId(
    req,
    getOptionalId(body, 'institutionId') || getOptionalId(body, 'schoolId')
  );

  // Deploying is a school-wide action; authors create drafts.
  if (status === 'deployed' && !hasPermission(req, 'content:manage_school')) {
    throw new AppError('Deploying a curriculum school-wide needs content management rights', 403, 'FORBIDDEN');
  }
  if (status === 'deployed' && (!Array.isArray(chapters) || chapters.length === 0)) {
    throw new AppError('At least one chapter is required to deploy');
  }

  const id = generateCurriculumId();
  const normalizedChapters = Array.isArray(chapters)
    ? chapters.slice(0, 100).map((raw) => {
        const ch = ensurePlainObject(raw, 'chapter');
        return {
          id: getOptionalId(ch, 'id') || generateChapterId(),
          title: getOptionalString(ch, 'title', { max: 160 }) || '',
          uploads: getOptionalStringArray(ch, 'uploads', { maxItems: 100, maxLength: 512 }) || [],
          description: getOptionalString(ch, 'description', { max: 4000 }) || '',
          enaraSectionId: getOptionalId(ch, 'enaraSectionId'),
          // Language courses: optional structured lesson facts (ltc-v1), cleaned and capped.
          languageSpec: sanitizeLanguageSpec(ch.languageSpec),
        };
      })
    : [];

  // Only this school's own files may be attached (P22: no foreign /uploads/ paths).
  for (const ch of normalizedChapters) ch.uploads = await ownUploadsOnly(institutionId, ch.uploads);

  const curriculum = await Curriculum.create({
    id,
    institutionId,
    name,
    courseName,
    type,
    level,
    languages,
    summary,
    description,
    lastUpdated: formatDate(),
    subjectsCount: normalizedChapters.length,
    assignedBatches: [],
    chapters: normalizedChapters,
    status,
    deploymentLink: status === 'deployed' ? buildDeploymentLink(id) : undefined,
    createdBy: req.user!.id,
  });

  res.status(201).json(toCurriculumResponse(curriculum));
});

export const updateCurriculum = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);

  // Issue 15: a save names the revision it started from. If someone saved in
  // between, nothing is written and the editor is told to reload.
  const expected = body.revision;
  if (expected !== undefined) {
    if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) {
      throw new AppError('revision must be a whole number', 400, 'VALIDATION_ERROR');
    }
    if (expected !== (curriculum.revision || 0)) throw curriculumChanged();
  }

  const allowed = [
    'name',
    'courseName',
    'type',
    'level',
    'languages',
    'summary',
    'description',
    'chapters',
  ] as const;

  // Uploaded files (/uploads/…) are added only through the upload routes. A
  // save may keep, reorder, move or remove the files this curriculum lists now,
  // never add one: so a removed file can't come back from an old copy of the
  // form (issue 15), and another school's file can never be attached (P22).
  // Web links are not stored files and may be added here as before.
  if (Array.isArray(body.chapters)) {
    const listed = new Set(curriculum.chapters.flatMap((c) => c.uploads || []));
    for (const raw of body.chapters as unknown[]) {
      if (raw && typeof raw === 'object' && Array.isArray((raw as { uploads?: unknown }).uploads)) {
        const ch = raw as { uploads: unknown[] };
        ch.uploads = [...new Set(ch.uploads.filter((u): u is string => typeof u === 'string' && (!u.startsWith('/uploads/') || listed.has(u))))];
      }
    }
  }
  // Lesson quizzes change only through PUT …/chapters/:chapterId/quiz: keep each
  // chapter's saved quiz and ignore any quiz sent here.
  if (Array.isArray(body.chapters)) {
    const quizzes = new Map(curriculum.chapters.map((c) => [c.id, c.quiz]));
    body.chapters = (body.chapters as unknown[]).map((raw) => {
      if (!raw || typeof raw !== 'object') return raw;
      const { quiz: _ignored, ...rest } = raw as Record<string, unknown>;
      // Language lesson specs are cleaned and capped like on create (ltc-v1).
      if ('languageSpec' in rest) rest.languageSpec = sanitizeLanguageSpec(rest.languageSpec);
      const kept = typeof rest.id === 'string' ? quizzes.get(rest.id) : undefined;
      return kept && kept.questions?.length ? { ...rest, quiz: kept } : rest;
    });
  }
  for (const key of allowed) {
    if (body[key] !== undefined) {
      (curriculum as unknown as Record<string, unknown>)[key] = body[key];
    }
  }

  if (body.chapters && Array.isArray(body.chapters)) {
    curriculum.subjectsCount = body.chapters.length;
  }

  curriculum.lastUpdated = formatDate();
  // Written only if the revision is still the one read above (no race between
  // the check and the write).
  // A curriculum saved before revisions existed has none stored: that counts as 0.
  if (expected !== undefined) curriculum.$where = { revision: expected === 0 ? { $in: [0, null] } : expected };
  try {
    await curriculum.save();
  } catch (error) {
    if (error instanceof mongoose.Error.DocumentNotFoundError) throw curriculumChanged();
    throw error;
  }
  void queueCurriculumProcessing(curriculum);
  res.json(toCurriculumResponse(curriculum));
});

function curriculumChanged() {
  return new AppError('Someone else saved this curriculum while you were editing. Your changes were not saved: close it, open it again, and redo them.', 409, 'CURRICULUM_CHANGED');
}

// PUT /api/curriculums/:id/chapters/:chapterId/quiz { questions: [{ text, options, correctAnswer, explanation? }] }
// Sets the lesson's practice quiz; an empty list removes it.
export const MAX_QUIZ_QUESTIONS = 10;
export function parseChapterQuiz(body: unknown) {
  const b = ensurePlainObject(body);
  if (!Array.isArray(b.questions)) throw new AppError('questions must be a list', 400, 'VALIDATION_ERROR');
  if (b.questions.length > MAX_QUIZ_QUESTIONS) throw new AppError(`A lesson quiz has at most ${MAX_QUIZ_QUESTIONS} questions`, 400, 'VALIDATION_ERROR');
  return b.questions.map((raw, i) => {
    const q = ensurePlainObject(raw, `question ${i + 1}`);
    const text = getRequiredString(q, 'text', { max: 500 });
    const options = getOptionalStringArray(q, 'options', { maxItems: 6, maxLength: 200 }) || [];
    const clean = options.map((o) => o.trim()).filter(Boolean);
    if (clean.length < 2) throw new AppError(`Question ${i + 1} needs at least 2 options`, 400, 'VALIDATION_ERROR');
    const correctAnswer = q.correctAnswer;
    if (typeof correctAnswer !== 'number' || !Number.isInteger(correctAnswer) || correctAnswer < 0 || correctAnswer >= clean.length) {
      throw new AppError(`Question ${i + 1}: correctAnswer must be the index of one of its options`, 400, 'VALIDATION_ERROR');
    }
    return {
      id: getOptionalId(q, 'id') || `q${i + 1}-${randomUUID().slice(0, 8)}`,
      text,
      options: clean,
      correctAnswer,
      explanation: getOptionalString(q, 'explanation', { max: 500 }) || '',
    };
  });
}

export const setChapterQuiz = asyncHandler(async (req: AuthRequest, res: Response) => {
  rejectMongoOperators(ensurePlainObject(req.body));
  const questions = parseChapterQuiz(req.body);
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  const chapter = curriculum.chapters.find((ch) => ch.id === req.params.chapterId);
  if (!chapter) throw new AppError('Chapter not found', 404);
  chapter.quiz = questions.length ? { questions } : undefined;
  curriculum.markModified('chapters');
  curriculum.lastUpdated = formatDate();
  await curriculum.save();
  res.json(toCurriculumResponse(curriculum));
});

// POST /api/curriculums/:id/chapters/:chapterId/quiz/generate { count?: 3-10 }
// An AI draft of the lesson's practice quiz, written for young learners from the
// chapter's title, description and the passages of its approved documents. Not
// saved: the teacher reviews it and saves it with PUT …/quiz. Needs the school's
// AI assessment drafts (ai_assessment_authoring_enabled); uses its AI credits.
export const generateChapterQuiz = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body ?? {});
  rejectMongoOperators(body);
  const rawCount = body.count === undefined ? 5 : body.count;
  if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount < 3 || rawCount > MAX_QUIZ_QUESTIONS) {
    throw new AppError(`count must be a whole number from 3 to ${MAX_QUIZ_QUESTIONS}`, 400, 'VALIDATION_ERROR');
  }
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  const chapter = curriculum.chapters.find((ch) => ch.id === req.params.chapterId);
  if (!chapter) throw new AppError('Chapter not found', 404);
  if (!(chapter.description || '').trim() && !(chapter.uploads || []).length) {
    throw new AppError('Add a chapter description or upload the lesson documents first, so the quiz has something to come from', 400, 'CHAPTER_EMPTY');
  }
  const { isFeatureEnabled } = await import('../services/featureFlags');
  if (!(await isFeatureEnabled(curriculum.institutionId, 'ai_assessment_authoring_enabled'))) {
    throw new AppError('AI drafts are not enabled for your school', 404, 'FEATURE_DISABLED');
  }
  const { generateAssessmentDraft } = await import('../services/educatorAi');
  const draft = await generateAssessmentDraft({
    institutionId: curriculum.institutionId,
    curriculumId: curriculum.id,
    courseName: curriculum.courseName,
    lessonId: chapter.id,
    objectiveIds: [],
    brief: [
      `A short practice quiz for young learners (ages 5 to 12) at the end of the lesson "${chapter.title}".`,
      'Ask only about this lesson. Use simple words and short sentences. Each question has one clearly right answer.',
      'Give a one-sentence, friendly explanation of the right answer.',
      chapter.description ? `Lesson description: ${chapter.description}` : '',
    ].filter(Boolean).join(' '),
    language: 'en',
    difficulty: 'Easy',
    counts: { 'multiple-choice': rawCount, 'true-false': 0, 'short-answer': 0, 'open-response': 0 },
    allowOpen: false,
  });
  // The generator names the right option by its text; the quiz stores its index.
  const questions = (draft.questions as Array<{ type: string; text: string; options?: string[]; correctAnswer?: string; explanation?: string }>)
    .map((q) => {
      const options = q.type === 'true-false' ? ['True', 'False'] : (q.options || []).map((o) => o.slice(0, 200));
      const correctAnswer = options.findIndex((o) => o === String(q.correctAnswer).slice(0, 200));
      return { text: q.text.slice(0, 500), options, correctAnswer, explanation: (q.explanation || '').slice(0, 500) };
    })
    .filter((q) => q.options.length >= 2 && q.options.length <= 6 && q.correctAnswer >= 0)
    .slice(0, MAX_QUIZ_QUESTIONS);
  if (!questions.length) throw new AppError('The AI draft had no usable questions. Please try again.', 502, 'DRAFT_EMPTY');
  res.json({ questions, sources: draft.sources });
});

export const deployCurriculum = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(scopedFilter(req, { id: req.params.id }));
  if (!curriculum) throw new AppError('Curriculum not found', 404);

  if (!curriculum.name || !curriculum.summary) {
    throw new AppError('Name and summary are required to deploy');
  }
  if (curriculum.chapters.length === 0) {
    throw new AppError('At least one chapter is required to deploy');
  }

  curriculum.status = 'deployed';
  curriculum.deploymentLink = buildDeploymentLink(curriculum.id);
  curriculum.lastUpdated = formatDate();
  await curriculum.save();

  res.json(toCurriculumResponse(curriculum));
});

// Deleting a curriculum takes it off every class that used it, and removes its
// course passages and file jobs, so students and the tutor stop seeing it.
// Teachers may delete only their own, and only while no class they don't teach uses it.
export const deleteCurriculum = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  const institutionId = curriculum.institutionId;
  const classes = await CourseInstance.find({ institutionId, curriculumId: curriculum.id }).select('id batchId instructorIds').lean();
  if (!hasPermission(req, 'content:manage_school') && classes.some((c) => !(c.instructorIds || []).includes(req.user!.id))) {
    throw new AppError('Another teacher\'s class uses this curriculum. Ask your school admin to delete it.', 409, 'CURRICULUM_IN_USE');
  }

  await CourseInstance.updateMany({ institutionId, curriculumId: curriculum.id }, { $unset: { curriculumId: 1 } });
  await Batch.updateMany({ institutionId, curriculumId: curriculum.id }, { $unset: { curriculumId: 1 } });
  await CurriculumChunk.deleteMany({ institutionId, curriculumId: curriculum.id });
  await CurriculumFileJob.updateMany({ institutionId, curriculumId: curriculum.id, status: { $ne: 'removed' } }, { $set: { status: 'removed', detail: 'Curriculum deleted' } });
  await Curriculum.deleteOne({ institutionId, id: curriculum.id });
  await syncGroupCurricula(institutionId, classes.map((c) => c.batchId));
  res.json({ message: 'Curriculum deleted', unlinkedClasses: classes.length });
});

export const assignBatchToCurriculum = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const batchId = getRequiredString(body, 'batchId', { max: 128 });

  const curriculum = await Curriculum.findOne(scopedFilter(req, { id: req.params.id }));
  if (!curriculum) throw new AppError('Curriculum not found', 404);

  const batch = await Batch.findOne(scopedFilter(req, { id: batchId }));
  if (!batch) throw new AppError('Batch not found', 404);
  assertSameInstitution(req, batch);

  // A group follows one curriculum: drop it from the previous one's list.
  if (batch.curriculumId && batch.curriculumId !== curriculum.id) {
    await Curriculum.updateOne(scopedFilter(req, { id: batch.curriculumId }), { $pull: { assignedBatches: batch.name } });
  }
  batch.curriculumId = curriculum.id;
  await batch.save();

  if (!curriculum.assignedBatches.includes(batch.name)) {
    curriculum.assignedBatches.push(batch.name);
    curriculum.lastUpdated = formatDate();
    await curriculum.save();
  }

  res.json({
    curriculum: toCurriculumResponse(curriculum),
    batch: batch.toObject(),
  });
});

export const unassignBatchFromCurriculum = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(scopedFilter(req, { id: req.params.id }));
  if (!curriculum) throw new AppError('Curriculum not found', 404);

  const batch = await Batch.findOne(scopedFilter(req, { id: req.params.batchId }));
  if (!batch) throw new AppError('Batch not found', 404);

  // Only a group that follows this curriculum is let go: never clear another curriculum's link.
  if (batch.curriculumId === curriculum.id) {
    batch.curriculumId = undefined;
    await batch.save();
  }

  curriculum.assignedBatches = curriculum.assignedBatches.filter((n) => n !== batch.name);
  curriculum.lastUpdated = formatDate();
  await curriculum.save();

  res.json({
    curriculum: toCurriculumResponse(curriculum),
    batch: batch.toObject(),
  });
});

export const uploadChapterFile = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);

  const chapterId = req.params.chapterId;
  const chapter = curriculum.chapters.find((ch) => ch.id === chapterId);
  if (!chapter) throw new AppError('Chapter not found', 404);

  const file = req.file as Express.Multer.File | undefined;
  if (!file) throw new AppError('No file uploaded', 400, 'UPLOAD_REQUIRED');
  // Documents safety gate (P2): attested, scanned uploads only.
  if (await isDocumentSafetyRequired(curriculum.institutionId)) {
    const job = await registerDocument({ curriculum, chapterId: String(chapterId), file, uploadedBy: req.user!.id, attested: readAttestation((req.body as Record<string, unknown>)?.rightsAttested) });
    res.json({ upload: job.fileUrl, uploadId: job.id, curriculum: toCurriculumResponse(curriculum) });
    return;
  }
  const uploadInfo = validateUploadFile(file);

  const storedName = storedUploadName(curriculum.institutionId, uploadInfo.safeFileName);
  await saveUpload(storedName, file.buffer, file.mimetype);

  const fileUrl = `/uploads/${storedName}`;
  chapter.uploads.push(fileUrl);
  curriculum.lastUpdated = formatDate();
  await curriculum.save();

  void queueCurriculumProcessing(curriculum);
  res.json({ upload: fileUrl, curriculum: toCurriculumResponse(curriculum) });
});

// Lesson files (PDF, Word, PowerPoint, text) uploaded straight to storage, so
// files over the platform's 4.5 MB request limit work. Step 1: a signed URL.
export const requestChapterFileUpload = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  if (!curriculum.chapters.some((ch) => ch.id === req.params.chapterId)) throw new AppError('Chapter not found', 404);
  const { fileName, size } = (req.body ?? {}) as { fileName?: string; size?: number };
  res.json(await issueDirectUpload(curriculum.institutionId, fileName, size));
});

// Step 2: the same checks and attachment as a normal lesson upload.
export const completeChapterFileUpload = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  const chapter = curriculum.chapters.find((ch) => ch.id === req.params.chapterId);
  if (!chapter) throw new AppError('Chapter not found', 404);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { storedName, file } = await claimDirectUpload(curriculum.institutionId, body.storedName, body.fileName);
  try {
    if (await isDocumentSafetyRequired(curriculum.institutionId)) {
      const job = await registerDocument({ curriculum, chapterId: String(req.params.chapterId), file, uploadedBy: req.user!.id, attested: readAttestation(body.rightsAttested), storedName });
      res.json({ upload: job.fileUrl, uploadId: job.id, curriculum: toCurriculumResponse(curriculum) });
      return;
    }
    validateUploadFile(file);
  } catch (error) {
    await discardDirectUpload(storedName);
    throw error;
  }
  const fileUrl = `/uploads/${storedName}`;
  chapter.uploads.push(fileUrl);
  curriculum.lastUpdated = formatDate();
  await curriculum.save();
  void queueCurriculumProcessing(curriculum);
  res.json({ upload: fileUrl, curriculum: toCurriculumResponse(curriculum) });
});

// Step 1 of a lesson video upload: a signed URL the browser PUTs the (already
// compressed) video to. Step 2, completeChapterVideoUpload, checks it and attaches it.
export const requestChapterVideoUpload = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!isRemoteUploadStorage()) {
    throw new AppError('Video storage is not configured', 503, 'UPLOAD_STORAGE_UNAVAILABLE');
  }
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  if (!curriculum.chapters.some((ch) => ch.id === req.params.chapterId)) {
    throw new AppError('Chapter not found', 404);
  }

  const { fileName, size } = req.body as { fileName?: string; size?: number };
  const safeFileName = sanitizeFileName(String(fileName || 'video.mp4'));
  const contentType = VIDEO_TYPES[path.extname(safeFileName).toLowerCase()];
  if (!contentType) throw new AppError('Only MP4 or WebM videos are allowed', 415, 'UPLOAD_TYPE_NOT_ALLOWED');
  if (!Number.isFinite(size) || Number(size) <= 0 || Number(size) > MAX_VIDEO_BYTES) {
    throw new AppError('Video must be 1 GB or smaller', 413, 'UPLOAD_SIZE_NOT_ALLOWED');
  }

  const storedName = storedUploadName(curriculum.institutionId, safeFileName);
  const uploadUrl = await createDirectUploadUrl(storedName, contentType);
  res.json({ uploadUrl, storedName, contentType });
});

export const completeChapterVideoUpload = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  const chapter = curriculum.chapters.find((ch) => ch.id === req.params.chapterId);
  if (!chapter) throw new AppError('Chapter not found', 404);

  const storedName = path.basename(String((req.body as { storedName?: string }).storedName || ''));
  // The name must be one this school was given (P22): never another school's object.
  if (ownerFromName(storedName) !== schoolSlug(curriculum.institutionId)) throw new AppError('Unknown video upload', 400, 'VALIDATION_ERROR');
  const extension = path.extname(storedName).toLowerCase();
  if (!VIDEO_TYPES[extension]) throw new AppError('Unknown video upload', 400, 'VALIDATION_ERROR');

  const stored = await inspectUpload(storedName);
  if (!stored) throw new AppError('Video was not uploaded', 400, 'UPLOAD_REQUIRED');
  if (stored.size > MAX_VIDEO_BYTES || !hasVideoSignature(extension, stored.head)) {
    await deleteUpload(storedName);
    throw new AppError('File is not a valid video', 415, 'UPLOAD_SIGNATURE_MISMATCH');
  }

  const fileUrl = `/uploads/${storedName}`;
  if (!chapter.uploads.includes(fileUrl)) chapter.uploads.push(fileUrl);
  curriculum.lastUpdated = formatDate();
  await curriculum.save();

  void queueCurriculumProcessing(curriculum);
  res.json({ upload: fileUrl, size: stored.size, curriculum: toCurriculumResponse(curriculum) });
});

export const removeChapterUpload = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);

  const chapter = curriculum.chapters.find((ch) => ch.id === req.params.chapterId);
  if (!chapter) throw new AppError('Chapter not found', 404);

  const uploadPath = typeof req.query.uploadPath === 'string' ? unsignUploadPath(req.query.uploadPath) : '';
  if (!uploadPath || !uploadPath.startsWith('/uploads/')) {
    throw new AppError('uploadPath query parameter is required', 400, 'VALIDATION_ERROR');
  }
  const listed = chapter.uploads.includes(uploadPath);
  chapter.uploads = chapter.uploads.filter((u) => u !== uploadPath);

  // Delete the stored object only if it was in this lesson and belongs to
  // this school (P22); never a file named by another school's path.
  if (listed && (await resolveUpload(uploadPath)).owner === schoolSlug(curriculum.institutionId)) {
    await deleteUpload(path.basename(uploadPath));
  }

  curriculum.lastUpdated = formatDate();
  await curriculum.save();
  void queueCurriculumProcessing(curriculum);

  res.json(toCurriculumResponse(curriculum));
});

export const getBatchesForAssignment = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(scopedFilter(req, { id: req.params.id }));
  if (!curriculum) throw new AppError('Curriculum not found', 404);

  const batches = await Batch.find(scopedFilter(req, {})).sort({ name: 1 }).limit(100);
  // Multi-class S4: live counts while multi-class is on (no read while off).
  const live = await withLiveGroupCounts(batches.map((b) => ({ id: b.id, institutionId: b.institutionId, studentCount: b.studentCount })));
  const result = batches.map((b, i) => ({
    id: b.id,
    name: b.name,
    studentCount: live[i].studentCount,
    academicYear: b.academicYear,
    groupId: b.groupId,
    curriculumId: b.curriculumId,
    isAssigned: b.curriculumId === curriculum.id,
  }));

  res.json(result);
});

// GET /api/curriculums/:id/files: each lesson file and whether the tutor can
// read it yet, in plain states the Curriculum page shows next to the file.
const FILE_STATE: Record<string, string> = {
  done: 'ready', pending: 'reading', processing: 'reading', failed: 'failed',
  no_text: 'no_text', unsupported: 'unsupported', blocked: 'blocked',
};
export const listCurriculumFiles = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'read'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  const jobs = await CurriculumFileJob.find({ institutionId: curriculum.institutionId, curriculumId: curriculum.id, status: { $ne: 'removed' } })
    .select('fileUrl lessonId status detail scanDetail chunkCount').lean();
  const byUrl = new Map(jobs.map((j) => [j.fileUrl, j]));
  const files = curriculum.chapters.flatMap((ch) => (ch.uploads || []).map((u) => {
    const fileUrl = u.split('?')[0];
    const job = byUrl.get(fileUrl);
    return {
      lessonId: ch.id,
      upload: u,
      state: job ? FILE_STATE[job.status] ?? job.status : 'not_read',
      detail: job ? job.scanDetail ?? job.detail ?? null : null,
      passages: job?.chunkCount ?? null,
    };
  }));
  res.json({ files });
});

// ---- Publishing to classes (simple flow) ---------------------------------
// A class (CourseInstance) is the one place that says which curriculum its
// students get. The curriculum's group list (assignedBatches) and each group's
// curriculumId are kept in step from the classes, never set on their own.

// Classes this user may publish to: a teacher's own classes; every class of
// the school for a school content manager. Archived classes are left out.
async function publishableClasses(req: AuthRequest, institutionId: string | undefined) {
  const manager = hasPermission(req, 'content:manage_school');
  return CourseInstance.find({
    ...scopedFilter(req, {}),
    institutionId,
    archivedAt: { $exists: false },
    ...(manager ? {} : { instructorIds: req.user!.id }),
  }).sort({ courseName: 1 }).limit(500).lean();
}

function publishIfDraft(curriculum: InstanceType<typeof Curriculum>) {
  if (curriculum.status === 'deployed') return;
  if (!curriculum.name || !curriculum.summary || !curriculum.chapters.length) {
    throw new AppError('Add a name, a summary and at least one lesson before publishing', 400, 'CURRICULUM_INCOMPLETE');
  }
  curriculum.status = 'deployed';
  curriculum.deploymentLink = buildDeploymentLink(curriculum.id);
}

// Links the curriculum to `add` and takes it off `remove` (class ids the
// caller may publish to), then keeps groups and the curriculum list in step.
async function linkClasses(req: AuthRequest, curriculum: InstanceType<typeof Curriculum>, add: string[], remove: string[]) {
  const institutionId = curriculum.institutionId;
  const allowed = new Map((await publishableClasses(req, institutionId)).map((c) => [c.id, c]));
  for (const id of [...add, ...remove]) if (!allowed.has(id)) throw new AppError('Class not found', 404, 'CLASS_NOT_FOUND');
  if (add.length) publishIfDraft(curriculum);
  const previous = add.map((id) => allowed.get(id)!.curriculumId).filter((c) => c && c !== curriculum.id);
  const unlinked = remove.filter((id) => allowed.get(id)!.curriculumId === curriculum.id);
  if (add.length) await CourseInstance.updateMany({ institutionId, id: { $in: add } }, { $set: { curriculumId: curriculum.id } });
  if (unlinked.length) await CourseInstance.updateMany({ institutionId, id: { $in: unlinked }, curriculumId: curriculum.id }, { $unset: { curriculumId: 1 } });
  const batches = [...add, ...unlinked].map((id) => allowed.get(id)!.batchId);
  await syncGroupCurricula(institutionId, batches, add.length ? curriculum.id : undefined);
  await syncAssignedBatches(institutionId, [curriculum.id, ...previous]);
  curriculum.lastUpdated = formatDate();
  await curriculum.save();
  return (await Curriculum.findOne({ institutionId, id: curriculum.id }))!;
}

async function classRows(req: AuthRequest, curriculumId: string, institutionId: string | undefined) {
  const classes = await publishableClasses(req, institutionId);
  const batchNames = new Map((await Batch.find({ institutionId, id: { $in: classes.map((c) => c.batchId) } }).select('id name').lean()).map((b) => [b.id, b.name]));
  const otherIds = [...new Set(classes.map((c) => c.curriculumId).filter((c): c is string => Boolean(c) && c !== curriculumId))];
  const otherNames = new Map((await Curriculum.find({ institutionId, id: { $in: otherIds } }).select('id name').lean()).map((c) => [c.id, c.name]));
  return classes.map((c) => ({
    id: c.id,
    courseName: c.courseName,
    batchId: c.batchId,
    batchName: batchNames.get(c.batchId) || null,
    academicYear: c.academicYear,
    curriculumId: c.curriculumId || null,
    curriculumName: c.curriculumId === curriculumId ? null : (c.curriculumId && otherNames.get(c.curriculumId)) || null,
    linked: c.curriculumId === curriculumId,
  }));
}

// GET /api/curriculums/:id/classes: the classes this user may publish to, and
// which of them use this curriculum now.
export const listCurriculumClasses = asyncHandler(async (req: AuthRequest, res: Response) => {
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'read'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  res.json({ classes: await classRows(req, curriculum.id, curriculum.institutionId) });
});

// PUT /api/curriculums/:id/classes { classIds }: "Publish to these classes".
// Publishes a draft, links the chosen classes, and takes it off the caller's
// other classes that used it. Sending the same list twice changes nothing.
export const setCurriculumClasses = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const picked = getOptionalStringArray(body, 'classIds', { maxItems: 200, maxLength: 120 });
  if (!picked) throw new AppError('classIds is required', 400, 'VALIDATION_ERROR');
  const classIds = [...new Set(picked)];
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  const current = (await publishableClasses(req, curriculum.institutionId)).filter((c) => c.curriculumId === curriculum.id).map((c) => c.id);
  const saved = await linkClasses(req, curriculum, classIds, current.filter((id) => !classIds.includes(id)));
  res.json({ curriculum: toCurriculumResponse(saved), classes: await classRows(req, saved.id, saved.institutionId) });
});

// POST /api/curriculums/:id/publish-to-class { classId } (P1): publishes to one
// more class, keeping the others. Teachers: own curriculum, own class only.
export const publishCurriculumToClass = asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = ensurePlainObject(req.body);
  rejectMongoOperators(body);
  const classId = getRequiredString(body, 'classId', { max: 120 });
  const curriculum = await Curriculum.findOne(await curriculumScope(req, { id: req.params.id }, 'write'));
  if (!curriculum) throw new AppError('Curriculum not found', 404);
  const saved = await linkClasses(req, curriculum, [classId], []);
  res.json({ classId, curriculumId: saved.id, curriculum: toCurriculumResponse(saved) });
});
