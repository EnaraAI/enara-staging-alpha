import { Router } from 'express';
import { getAccessibilityOverview, requireAccessibility, setClassAccessibility, setStudentAccessibility } from '../controllers/accessibility.controller';
import { authMiddleware, requireRole } from '../middleware/auth.middleware';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md; LMS_ACCESSIBILITY_ENABLED, 404 while off). The director (workspace
// admin) and teachers write (teachers only for their own classes and students); the academic manager reads. Students have no
// route here: they read their own settings at GET /api/me/accessibility.
const router = Router();
router.use(requireAccessibility, authMiddleware);
router.get('/', requireRole('admin', 'teacher', 'academic_manager'), getAccessibilityOverview);
router.put('/students/:id', requireRole('admin', 'teacher'), setStudentAccessibility);
router.put('/classes/:id', requireRole('admin', 'teacher'), setClassAccessibility);
export default router;
