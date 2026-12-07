import express from 'express';
import { getBootstrap, getHealth } from '../controllers/health.controller.ts';
import { apiNotFoundHandler } from '../middleware/error.middleware.ts';
import { ensureSeeded } from '../services/index.ts';
import { createAdminRouter } from './admin.routes.ts';
import { createAuthRouter } from './auth.routes.ts';
import { createCatalogRouter } from './catalog.routes.ts';
import { createCheckoutRouter } from './checkout.routes.ts';
import { createSellerRouter } from './seller.routes.ts';

export function createApiRouter() {
  const router = express.Router();

  router.use(async (_req, _res, next) => {
    try {
      await ensureSeeded();
      next();
    } catch (err) {
      next(err);
    }
  });

  router.get('/health', getHealth);
  router.get('/bootstrap', getBootstrap);

  router.use('/auth', createAuthRouter());
  router.use('/', createCatalogRouter());
  router.use('/', createCheckoutRouter());
  router.use('/seller', createSellerRouter());
  router.use('/admin', createAdminRouter());

  router.use(apiNotFoundHandler);

  return router;
}
