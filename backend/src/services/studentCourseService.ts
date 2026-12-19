import { Curriculum } from '../models/Curriculum';
import { enrolledClassFilter } from './enrollment';
import { shadowCompare, shadowOn } from './enrollmentShadow';
import { readsFromEnrollments, studentClassFilter, type ReadFeature } from './enrollmentReads';
import { CourseInstance } from '../models/CourseInstance';
import { LessonProgress } from '../models/LessonProgress';
import { Student } from '../models/Student';
import { AppError } from '../middleware/errorHandler';
import { STUDENT_VISIBLE_COURSE_FILTER } from './courseVisibility';
import { requestMemo } from '../utils/callContext';
import { resolveUploads } from './uploadAccess';
import { isVideoFileName } from '../utils/uploadSecurity';

export async function getStudentOrThrow(studentId: string) {
  const student = await requestMemo(`student:${studentId}`, () => Student.findOne({ id: studentId }).exec());
  if (!student) throw new AppError('Student profile not found', 404);
  return student;
}

// The classes a student is in. `feature` names the step 5 switch that decides
// where membership is read from: the student app (default) or, for "may this
// teacher read this student", teacher_rosters.
export function getEnrolledInstances(studentId: string, feature: ReadFeature = 'student_app') {
  const fromEnrollments = readsFromEnrollments(feature);
  return requestMemo(`enrolled:${studentId}:${fromEnrollments ? 'enrollments' : 'old'}`, () => readEnrolledInstances(studentId, fromEnrollments));
}

async function readEnrolledInstances(studentId: string, fromEnrollments: boolean) {
  const student = await getStudentOrThrow(studentId);
  const institutionFilter = student.institutionId ? { institutionId: student.institutionId } : {};
  // Multi-class step 5: read from class_enrollments when the feature is switched on.
  if (fromEnrollments) {
    // Enrollments always belong to a school: a student without one has none.
    const enrolled = student.institutionId ? await studentClassFilter(studentId, student.institutionId) : null;
    if (!enrolled) return CourseInstance.find({ id: { $in: [] } }).exec();
    return CourseInstance.find({ ...institutionFilter, ...STUDENT_VISIBLE_COURSE_FILTER, ...enrolled })
      .sort({ createdAt: -1 })
      .limit(100)
      .exec();
  }
  const filter: Record<string, unknown>[] = [{ studentIds: studentId }];
  if (student.batchId) {
    filter.push({ batchId: student.batchId });
  }
  const instances = await CourseInstance.find({
    ...institutionFilter,
    ...STUDENT_VISIBLE_COURSE_FILTER,
    $or: filter,
  })
    .sort({ createdAt: -1 })
    .limit(100)
    .exec();
  // Multi-class step 4: compare with class_enrollments; the old answer is returned.
  if (shadowOn()) {
    await shadowCompare('student_classes', { studentId, institutionId: student.institutionId }, instances.map((i) => i.id), async () => {
      const enrolled = await enrolledClassFilter(studentId, student.institutionId);
      if (!enrolled) return [];
      const rows = await CourseInstance.find({ ...institutionFilter, ...STUDENT_VISIBLE_COURSE_FILTER, ...enrolled })
        .sort({ createdAt: -1 })
        .limit(100)
        .select('id')
        .lean();
      return rows.map((r) => r.id);
    });
  }
  return instances;
}

export async function getVisibleCurriculumIdsForStudent(studentId: string): Promise<string[]> {
  const instances = await getEnrolledInstances(studentId);
  return [...new Set(instances.map((instance) => instance.curriculumId).filter(Boolean))] as string[];
}

function guessSubject(title: string, courseName?: string): string {
  const source = `${title} ${courseName || ''}`.toLowerCase();
  if (source.includes('math') || source.includes('algebra')) return 'Mathematics';
  if (source.includes('physic') || source.includes('mechanic')) return 'Physics';
  if (source.includes('chem') || source.includes('bio') || source.includes('science')) return 'Science';
  if (source.includes('english')) return 'English';
  return 'General';
}

export async function buildCourseTree(studentId: string, courseId: string) {
  const instances = await getEnrolledInstances(studentId);
  const instance = instances.find((i) => i.courseId === courseId || i.id === courseId);
  if (!instance) throw new AppError('Course not found or not enrolled', 404);

  const curriculum = instance.curriculumId
    ? await Curriculum.findOne({
        id: instance.curriculumId,
        ...(instance.institutionId ? { institutionId: instance.institutionId } : {}),
      }).lean() // lms-speed-5: plain objects (no document hydration of the whole curriculum)
    : null;

  const progress = await LessonProgress.find({
    studentId,
    ...(instance.institutionId ? { institutionId: instance.institutionId } : {}),
    courseId: instance.courseId,
  }).select('lessonId status').lean();
  const completedIds = new Set(
    progress.filter((p) => p.status === 'completed').map((p) => p.lessonId)
  );

  // Course materials list only originals a learner may download: scanned
  // clean, or lesson media (P22, owner decision 2026-11-01). Unscanned,
  // pending, failed or removed documents are left out entirely.
  const allUploads = (curriculum?.chapters || []).flatMap((c) => c.uploads || []);
  const info = await resolveUploads(allUploads);
  const offered = new Set(allUploads.filter((u) => !u.startsWith('/uploads/') || info.get(u)?.eligibility.downloadable));
  const chapters = (curriculum?.chapters || []).map((c) => ({ ...(typeof (c as any).toObject === 'function' ? (c as any).toObject() : c), uploads: (c.uploads || []).filter((u: string) => offered.has(u)) }));
  const lessons = chapters.map((chapter, idx) => {
    const isCompleted = completedIds.has(chapter.id);
    const prevCompleted = idx === 0 || completedIds.has(chapters[idx - 1].id);
    let status: 'completed' | 'active' | 'locked' = 'locked';
    if (isCompleted) status = 'completed';
    else if (prevCompleted) status = 'active';

    // The lesson video is the chapter's first uploaded MP4/WebM; it plays in the
    // lesson instead of being listed as a download. Paths are signed on the way out.
    const uploads: string[] = chapter.uploads || [];
    const videoUrl = uploads.find((u) => u.startsWith('/uploads/') && isVideoFileName(u));
    const quiz = chapter.quiz?.questions?.length
      ? { questions: chapter.quiz.questions.map((q: any) => ({ id: q.id, text: q.text, options: q.options, correctAnswer: q.correctAnswer, explanation: q.explanation || '' })) }
      : undefined;

    return {
      id: chapter.id,
      title: chapter.title,
      duration: 'Varies',
      status,
      order: idx + 1,
      content: chapter.description || '',
      materials: uploads.filter((u) => u !== videoUrl),
      description: chapter.description || '',
      enaraSectionId: chapter.enaraSectionId,
      ...(videoUrl ? { videoUrl } : {}),
      ...(quiz ? { quiz } : {}),
    };
  });

  const lessonVideos = new Set(lessons.map((l) => (l as { videoUrl?: string }).videoUrl).filter(Boolean) as string[]);

  // Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md): the lesson's pictures with their descriptions (alt text), only while
  // the switch is on (off: the lesson is exactly as before).
  if (instance.curriculumId && instance.institutionId && lessons.length) {
    const { accessibilityOn } = await import('./accessibility');
    if (accessibilityOn()) {
      const { lessonPicturesFor } = await import('./pictureDescriptions');
      const pics = await lessonPicturesFor(instance.institutionId, instance.curriculumId);
      for (const l of lessons) (l as { pictures?: unknown }).pictures = pics.get(l.id) ?? [];
    }
  }

  if (lessons.length > 0 && !lessons.some((l) => l.status === 'active')) {
    const firstIncomplete = lessons.find((l) => l.status !== 'completed');
    if (firstIncomplete) firstIncomplete.status = 'active';
  }

  const completedLessons = lessons.filter((l) => l.status === 'completed').length;
  const moduleStatus =
    completedLessons === lessons.length && lessons.length > 0
      ? 'completed'
      : completedLessons > 0
        ? 'active'
        : 'active';

  return {
    id: instance.courseId,
    instanceId: instance.id,
    subject: guessSubject(instance.courseName, curriculum?.courseName),
    title: instance.courseName,
    academicYear: instance.academicYear,
    batchId: instance.batchId,
    curriculumId: instance.curriculumId,
    curriculumSummary: curriculum?.summary,
    enaraCourseId: curriculum?.enaraCourseId,
    progressPct:
      lessons.length === 0 ? 0 : Math.round((completedLessons / lessons.length) * 100),
    modules: [
      {
        id: `${instance.courseId}_module`,
        title: curriculum?.name || 'Course Lessons',
        status: moduleStatus,
        lessonsCount: lessons.length,
        completedLessons,
        lessons,
        materials: chapters.flatMap((c) => c.uploads || []).filter((u: string) => !lessonVideos.has(u)),
        explanation:
          curriculum?.summary ||
          `Welcome to ${instance.courseName}. Your AI tutor is ready to help.`,
      },
    ],
  };
}
