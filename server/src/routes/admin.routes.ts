import express from 'express';
import {
  createCategory,
  getAdminOverview,
  moderateProduct,
  processRefund,
  processWithdrawal,
  resolveReport,
  updatePaymentConfig,
  updateStoreStatus,
  updateUserStatus,
} from '../controllers/admin.controller.ts';
import { requireAuth, requireRole } from '../middleware/auth.middleware.ts';

export function createAdminRouter() {
  const router = express.Router();

  router.use(requireAuth, requireRole('admin'));

  router.get('/overview', getAdminOverview);
  router.patch('/users/:id/status', updateUserStatus);
  router.patch('/stores/:id/status', updateStoreStatus);
  router.patch('/products/:id/status', moderateProduct);
  router.post('/categories', createCategory);
  router.patch('/withdrawals/:id', processWithdrawal);
  router.patch('/refunds/:id', processRefund);
  router.patch('/reports/:id', resolveReport);
  router.patch('/payment-configs/:provider', updatePaymentConfig);

  return router;
}
