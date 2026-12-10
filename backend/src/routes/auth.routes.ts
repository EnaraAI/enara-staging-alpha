import { Router } from 'express';
import { changePassword, confirmPasswordResetHandler, createUser, demoLogin, login, logout, register, requestPasswordResetHandler, completeTour, session } from '../controllers/auth.controller';
import { authMiddleware, requireRole } from '../middleware/auth.middleware';

const router = Router();

router.post('/login', login);
router.post('/logout', authMiddleware, logout);
router.post('/tour/complete', authMiddleware, completeTour);
router.get('/session', authMiddleware, session);
router.post('/register', register);
router.post('/demo-login', demoLogin);
router.post('/password-reset/request', requestPasswordResetHandler);
router.post('/password-reset/confirm', confirmPasswordResetHandler);
router.post('/password/change', authMiddleware, changePassword);
router.post('/users', authMiddleware, requireRole('admin', 'enara-admin'), createUser);

export default router;
