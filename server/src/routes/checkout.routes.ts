import express from 'express';
import {
  createOrder,
  downloadDigitalProduct,
  getBuyerOrders,
  getOrderByNumber,
  handleGatewayWebhook,
  requestRefund,
  verifyOrderPayment,
} from '../controllers/checkout.controller.ts';

export function createCheckoutRouter() {
  const router = express.Router();

  router.post('/orders', createOrder);
  router.get('/orders/:orderNumber', getOrderByNumber);
  router.post('/orders/:orderNumber/verify-payment', verifyOrderPayment);
  router.post('/webhooks/:provider', handleGatewayWebhook);
  router.get('/download/:token', downloadDigitalProduct);
  router.get('/buyer/orders', getBuyerOrders);
  router.post('/refunds', requestRefund);

  return router;
}
