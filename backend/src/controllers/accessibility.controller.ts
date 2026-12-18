import { NextFunction, Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { AccessibilityProfile, TEXT_SIZES, WAIT_SECONDS, type AccessibilitySettings } from '../models/AccessibilityProfile';
import { CourseInstance } from '../models/CourseInstance';
import { Student } from '../models/Student';
import { recordAudit } from '../services/auditTrail';
import { accessibilityOn, cleanSettings, effectiveSettings, settingsFromBody, studentAccessibility, writeDecision } from '../services/accessibility';
import { classStudentIds, loadClassForStaff, resolveStudentForRead } from '../services/learningAccess';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md; switch LMS_ACCESSIBILITY_ENABLED, 404 everywhere while off).
// Writes: the director (workspace admin, 'admin') for any student or class of their school; a teacher for the students and
// classes they teach. Reads: the same, plus the academic manager (read only). Students never write: their own route is
// GET /api/me/accessibility (read only). The tenant always comes from the signed-in account; another school's records,
// and for a teacher another class's, are "not found". Each change is audited.

export function requireAccessibility(_req: AuthRequest, _res: Response, next: NextFunction): void {
  if (!accessibilityOn()) return next(new AppError('Not found', 404, 'NOT_FOUND'));
  next();
}

const tenantOf = (req: AuthRequest): string => {
  const id = req.user?.institutionId;
  if (!id) throw new AppError('This account is not attached to a school', 403, 'NO_INSTITUTION');
  return id;
};

type ClassRow = { id: string; courseName: string; batchId?: string; studentIds?: string[]; institutionId?: string; instructorIds?: string[] };

// GET /api/accessibility: the classes and students this account may see, each class's and each student's own settings, and the
// settings in effect for each student.
export const getAccessibilityOverview = asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = tenantOf(req);
  const user = req.user!;
  const isTeacher = user.role === 'teacher';
  const classes = (await CourseInstance.find({ institutionId, ...(isTeacher ? { instructorIds: user.id } : {}) })
    .select('id courseName batchId studentIds institutionId instructorIds').sort({ courseName: 1 }).limit(500).lean()) as ClassRow[];
  const profiles = await AccessibilityProfile.find({ institutionId }).select('scope targetId settings').lean();
  const classProfile = new Map(profiles.filter((p) => p.scope === 'class').map((p) => [p.targetId, cleanSettings(p.settings)]));
  const studentProfile = new Map(profiles.filter((p) => p.scope === 'student').map((p) => [p.targetId, cleanSettings(p.settings)]));

  // Rosters: the classes shown, and any other class of the school with settings (a teacher's student may be in it).
  const shown = new Set(classes.map((c) => c.id));
  const others = [...classProfile.keys()].filter((id) => !shown.has(id));
  const otherClasses = others.length ? ((await CourseInstance.find({ institutionId, id: { $in: others } }).select('id courseName batchId studentIds institutionId').lean()) as ClassRow[]) : [];
  const roster = new Map<string, string[]>();
  for (const c of [...classes, ...otherClasses]) roster.set(c.id, await classStudentIds(c));
  const classesOf = new Map<string, string[]>();
  for (const [classId, ids] of roster) for (const id of ids) classesOf.set(id, [...(classesOf.get(id) ?? []), classId]);

  const studentFilter = isTeacher ? { institutionId, id: { $in: [...new Set(classes.flatMap((c) => roster.get(c.id) ?? []))] } } : { institutionId };
  const students = await Student.find(studentFilter).select('id name').sort({ name: 1 }).limit(5000).lean();
  res.json({
    canEdit: user.role === 'admin' || isTeacher,
    values: { textSize: TEXT_SIZES, extraWaitSeconds: WAIT_SECONDS },
    classes: classes.map((c) => ({ id: c.id, name: c.courseName, studentCount: roster.get(c.id)?.length ?? 0, settings: classProfile.get(c.id) ?? null })),
    students: students.map((s) => {
      const mine = classesOf.get(s.id) ?? [];
      return {
        id: s.id,
        name: s.name,
        classIds: mine.filter((id) => shown.has(id)),
        settings: studentProfile.get(s.id) ?? null,
        effective: effectiveSettings(studentProfile.get(s.id), mine.map((id) => classProfile.get(id))),
      };
    }),
  });
});

async function saveProfile(req: AuthRequest, scope: 'student' | 'class', targetId: string, institutionId: string, settings: AccessibilitySettings | null) {
  const where = { institutionId, scope, targetId };
  const before = await AccessibilityProfile.findOne(where).select('settings').lean();
  if (settings) {
    await AccessibilityProfile.updateOne(where, { $set: { settings, updatedBy: req.user!.id, updatedByRole: req.user!.role, updatedAt: new Date() } }, { upsert: true });
  } else {
    await AccessibilityProfile.deleteOne(where);
  }
  await recordAudit('accessibility_profile_changed', req.user, { institutionId, type: scope === 'student' ? 'student' : 'class', id: targetId }, {
    scope, from: cleanSettings(before?.settings), to: settings,
  });
}

// PUT /api/accessibility/students/:id { settings: {...} | null }
export const setStudentAccessibility = asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = tenantOf(req);
  const settings = settingsFromBody(req.body);
  const id = String(req.params.id);
  if (writeDecision(req.user?.role, true) === 'forbidden') throw new AppError('Access denied', 403, 'FORBIDDEN');
  // Tenant first, then (teachers) one of their classes: resolveStudentForRead answers "not found" otherwise.
  const student = await resolveStudentForRead(req, id);
  if (student.institutionId !== institutionId) throw new AppError('Student not found', 404, 'STUDENT_NOT_FOUND');
  await saveProfile(req, 'student', student.id, institutionId, settings);
  res.json({ id: student.id, settings });
});

// PUT /api/accessibility/classes/:id { settings: {...} | null } (a CourseInstance id)
export const setClassAccessibility = asyncHandler(async (req: AuthRequest, res: Response) => {
  const institutionId = tenantOf(req);
  const settings = settingsFromBody(req.body);
  if (writeDecision(req.user?.role, true) === 'forbidden') throw new AppError('Access denied', 403, 'FORBIDDEN');
  const cls = await loadClassForStaff(req, String(req.params.id));
  if (cls.institutionId !== institutionId) throw new AppError('Class not found', 404, 'CLASS_NOT_FOUND');
  await saveProfile(req, 'class', cls.id, institutionId, settings);
  res.json({ id: cls.id, settings });
});

// GET /api/me/accessibility (students): the settings in effect, read only, and the screen language. There is no student write.
export const getMyAccessibility = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!accessibilityOn()) throw new AppError('Not found', 404, 'NOT_FOUND');
  const user = req.user!;
  const eff = await studentAccessibility(user.studentId, user.institutionId);
  const me = user.studentId ? await Student.findOne({ id: user.studentId }).select('uiLanguage').lean() : null;
  res.json({
    enabled: true,
    locked: true,
    uiLanguage: (me as { uiLanguage?: string } | null)?.uiLanguage === 'ar' ? 'ar' : 'en',
    settings: eff?.settings ?? null,
    source: eff?.source ?? 'none',
  });
});
