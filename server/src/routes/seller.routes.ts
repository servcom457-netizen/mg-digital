import express from 'express';
import {
  createSellerProduct,
  deleteSellerProduct,
  getSellerOverview,
  requestSellerWithdrawal,
  updateSellerProduct,
  updateSellerStore,
} from '../controllers/seller.controller.ts';
import { requireAuth, requireRole } from '../middleware/auth.middleware.ts';
import { uploadDigitalProductFile } from '../middleware/upload.middleware.ts';

export function createSellerRouter() {
  const router = express.Router();

  router.use(requireAuth, requireRole('seller', 'admin'));

  router.get('/overview', getSellerOverview);
  router.put('/store', updateSellerStore);
  router.post('/products', uploadDigitalProductFile.single('file'), createSellerProduct);
  router.patch('/products/:id', updateSellerProduct);
  router.delete('/products/:id', deleteSellerProduct);
  router.post('/withdrawals', requestSellerWithdrawal);

  return router;
}
