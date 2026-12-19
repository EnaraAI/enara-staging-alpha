import { Router } from 'express';
import { getAccessibilityOverview, requireAccessibility, setClassAccessibility, setStudentAccessibility } from '../controllers/accessibility.controller';
import { addLessonPicture, draftPictureDescription, getLessonPictureImage, getLessonPictures, removeLessonPicture, setPictureDescription } from '../controllers/accessibilityWeek2.controller';
import { authMiddleware, requireRole } from '../middleware/auth.middleware';
import { photoUpload } from '../utils/uploadSecurity';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md; LMS_ACCESSIBILITY_ENABLED, 404 while off). The director (workspace
// admin) and teachers write (teachers only for their own classes and students); the academic manager reads. Students have no
// route here: they read their own settings at GET /api/me/accessibility.
// Week 2 (docs/accessibility/WEEK2_NOTES.md): lesson pictures and their descriptions, same roles.
const router = Router();
router.use(requireAccessibility, authMiddleware);
router.get('/', requireRole('admin', 'teacher', 'academic_manager'), getAccessibilityOverview);
router.put('/students/:id', requireRole('admin', 'teacher'), setStudentAccessibility);
router.put('/classes/:id', requireRole('admin', 'teacher'), setClassAccessibility);
router.get('/pictures', requireRole('admin', 'teacher', 'academic_manager'), getLessonPictures);
router.post('/classes/:id/lessons/:lessonId/pictures', requireRole('admin', 'teacher'), photoUpload.single('picture'), addLessonPicture);
router.put('/pictures/:id', requireRole('admin', 'teacher'), setPictureDescription);
router.post('/pictures/:id/draft', requireRole('admin', 'teacher'), draftPictureDescription);
router.delete('/pictures/:id', requireRole('admin', 'teacher'), removeLessonPicture);
export default router;

// Week 2: a lesson picture's bytes by its unguessable id, with no sign-in (an <img> sends no header), like the Saudi pack's
// question images. 404 while the switch is off.
export const accessibilityPublicRoutes = Router();
accessibilityPublicRoutes.get('/lesson-picture/:id', getLessonPictureImage);
