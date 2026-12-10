import { Router, Response } from 'express';
import multer from 'multer';
import { uploadToS3 } from '../services/s3Service';
import { submitFileToEngine } from '../services/ingestionService';
import { isDocumentSafetyRequired } from '../services/documentSafety';
import { authenticateUserOrApiKey, AuthRequest, requireRole } from '../middleware/auth.middleware';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { CourseInstance } from '../models/CourseInstance';
import { COURSE_UPLOAD_ROLES } from '../auth/roles';
import { currentUser, hasSameInstitution } from '../auth/authorization';
import { getOptionalId, getRequiredId, rejectMongoOperators } from '../utils/validation';
import { COURSE_UPLOAD_HINT, MAX_UPLOAD_BYTES, courseUploadContentType, toEngineContentType, validateUploadFile } from '../utils/uploadSecurity';
import { checkUploadRequest, claimDirectUpload, discardDirectUpload, issueDirectUpload } from '../services/directUpload';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

async function resolveAuthorizedCourseUpload(req: AuthRequest, courseId: string) {
  const user = currentUser(req);
  const course = await CourseInstance.findOne({
    $or: [{ id: courseId }, { courseId }],
  });
  if (!course) throw new AppError('Course not found', 404, 'COURSE_NOT_FOUND');

  if (user.role === 'enara-admin') return course;

  if (!hasSameInstitution(req, course)) {
    throw new AppError('Course not found', 404, 'COURSE_NOT_FOUND');
  }

  if (user.role === 'teacher' && !course.instructorIds.includes(user.id)) {
    throw new AppError('Course upload permission required', 403, 'UPLOAD_FORBIDDEN');
  }

  return course;
}

// The checks and hand-off every course upload shares: scope, type, storage, engine.
async function ingestCourseFile(req: AuthRequest, course: Awaited<ReturnType<typeof resolveAuthorizedCourseUpload>>, file: Express.Multer.File) {
  const uploadInfo = validateUploadFile(file);
  const engineContentType = toEngineContentType(uploadInfo);

  const requestedSchoolId = getOptionalId(req.body, 'schoolId') || getOptionalId(req.body, 'institutionId');
  const resolvedInstitutionId = course.institutionId || req.user?.institutionId || requestedSchoolId;
  if (!resolvedInstitutionId) {
    throw new AppError('Course institution scope is required', 400, 'INSTITUTION_SCOPE_REQUIRED');
  }
  if (requestedSchoolId && requestedSchoolId !== resolvedInstitutionId) {
    throw new AppError('Upload institution does not match course', 403, 'TENANT_SCOPE_VIOLATION');
  }
  if (req.user?.role !== 'enara-admin' && req.user?.institutionId !== resolvedInstitutionId) {
    throw new AppError('Upload institution does not match requester', 403, 'TENANT_SCOPE_VIOLATION');
  }

  const s3Key = await uploadToS3(file.buffer, uploadInfo.safeFileName, course.courseId, engineContentType);

  const result = await submitFileToEngine({
    schoolId: resolvedInstitutionId,
    courseId: course.courseId,
    instructorId: req.user!.id,
    assetId: course.id,
    s3Key,
    modality: uploadInfo.modality,
    fileName: uploadInfo.safeFileName,
    fileSize: file.size,
    createdByUserId: req.user!.id,
  });

  return { success: true, s3Key, eventId: result.eventId, ingestionId: result.ingestionId };
}

// Documents safety gate (P2): such schools upload through Documents, where
// files are attested and scanned before anything processes them.
async function assertNoSafetyGate(req: AuthRequest, course: Awaited<ReturnType<typeof resolveAuthorizedCourseUpload>>) {
  if (await isDocumentSafetyRequired(course.institutionId || req.user?.institutionId)) {
    throw new AppError('Upload this file from Documents, where it is checked before processing', 409, 'DOCUMENT_SAFETY_GATE');
  }
}

router.post(
  '/course/:courseId',
  authenticateUserOrApiKey('curriculum:ingest'),
  requireRole(...COURSE_UPLOAD_ROLES),
  upload.single('file'),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    rejectMongoOperators(req.body);
    const courseId = getRequiredId(req.params, 'courseId');
    const course = await resolveAuthorizedCourseUpload(req, courseId);
    await assertNoSafetyGate(req, course);
    res.status(202).json(await ingestCourseFile(req, course, req.file as Express.Multer.File));
  })
);

// Direct course uploads: the browser PUTs the file straight to storage, so
// files over the hosting platform's 4.5 MB request limit work. Step 1: a signed URL.
router.post(
  '/course/:courseId/file-uploads',
  authenticateUserOrApiKey('curriculum:ingest'),
  requireRole(...COURSE_UPLOAD_ROLES),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    rejectMongoOperators(req.body);
    const course = await resolveAuthorizedCourseUpload(req, getRequiredId(req.params, 'courseId'));
    const body = (req.body ?? {}) as Record<string, unknown>;
    // A wrong type or size gets its plain reason first, whatever the school's settings.
    checkUploadRequest(body.fileName, body.size, courseUploadContentType, COURSE_UPLOAD_HINT);
    await assertNoSafetyGate(req, course);
    res.json(await issueDirectUpload(course.institutionId || req.user?.institutionId, body.fileName, body.size, courseUploadContentType, COURSE_UPLOAD_HINT));
  })
);

// Step 2: read the stored file back, run the same checks as a normal course
// upload, hand it to the engine, then remove the temporary copy.
router.post(
  '/course/:courseId/file-uploads/complete',
  authenticateUserOrApiKey('curriculum:ingest'),
  requireRole(...COURSE_UPLOAD_ROLES),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    rejectMongoOperators(req.body);
    const course = await resolveAuthorizedCourseUpload(req, getRequiredId(req.params, 'courseId'));
    await assertNoSafetyGate(req, course);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { storedName, file } = await claimDirectUpload(course.institutionId || req.user?.institutionId, body.storedName, body.fileName, courseUploadContentType);
    try {
      res.status(202).json(await ingestCourseFile(req, course, file as Express.Multer.File));
    } finally {
      await discardDirectUpload(storedName);
    }
  })
);

export default router;
