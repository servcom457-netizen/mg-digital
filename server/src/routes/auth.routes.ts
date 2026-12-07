import express from 'express';
import {
  forgotPassword,
  getMe,
  login,
  loginWithGoogle,
  register,
  resetPassword,
  updateMe,
  upgradeToSeller,
} from '../controllers/auth.controller.ts';
import { requireAuth } from '../middleware/auth.middleware.ts';

export function createAuthRouter() {
  const router = express.Router();

  router.post('/register', register);
  router.post('/login', login);
  router.post('/google', loginWithGoogle);
  router.post('/forgot-password', forgotPassword);
  router.post('/reset-password', resetPassword);
  router.get('/me', requireAuth, getMe);
  router.patch('/me', requireAuth, updateMe);
  router.post('/upgrade-to-seller', requireAuth, upgradeToSeller);

  return router;
}
