import { Router } from 'express';
import { login, logout, requestPasswordReset, confirmPasswordReset } from './US-01_acceso-por-rol.controller';
import { authenticate } from '../../shared/middlewares/authenticate';

const router = Router();

router.post('/login', login);
router.post('/logout', authenticate, logout);
router.post('/password-reset-request', requestPasswordReset);
router.post('/password-reset', confirmPasswordReset);

export default router;
