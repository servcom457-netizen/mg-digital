import express from 'express';
import {
  createProductReview,
  createReport,
  getProductDetail,
  getStoreBySlug,
  listProducts,
  listStores,
  submitContactMessage,
} from '../controllers/catalog.controller.ts';

export function createCatalogRouter() {
  const router = express.Router();

  router.get('/products', listProducts);
  router.get('/products/:id', getProductDetail);
  router.post('/products/:id/reviews', createProductReview);
  router.post('/reports', createReport);
  router.get('/stores', listStores);
  router.get('/stores/:slug', getStoreBySlug);
  router.post('/contact', submitContactMessage);

  return router;
}
