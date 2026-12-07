import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import { db, createPool } from '../../../src/db/index.ts';
import {
  auditLogs,
  categories,
  contactMessages,
  downloadTokens,
  orderItems,
  orders,
  paymentConfigs,
  paymentTransactions,
  products,
  refunds,
  reports,
  reviews,
  stores,
  users,
  wallets,
  walletTransactions,
  withdrawals,
} from '../../../src/db/schema.ts';

export {
  db,
  createPool,
  auditLogs,
  categories,
  contactMessages,
  downloadTokens,
  orderItems,
  orders,
  paymentConfigs,
  paymentTransactions,
  products,
  refunds,
  reports,
  reviews,
  stores,
  users,
  wallets,
  walletTransactions,
  withdrawals,
};

export type UserModel = InferSelectModel<typeof users>;
export type NewUserModel = InferInsertModel<typeof users>;
export type StoreModel = InferSelectModel<typeof stores>;
export type CategoryModel = InferSelectModel<typeof categories>;
export type ProductModel = InferSelectModel<typeof products>;
export type OrderModel = InferSelectModel<typeof orders>;
export type OrderItemModel = InferSelectModel<typeof orderItems>;
export type PaymentTransactionModel = InferSelectModel<typeof paymentTransactions>;
export type WalletModel = InferSelectModel<typeof wallets>;
export type WalletTransactionModel = InferSelectModel<typeof walletTransactions>;
export type WithdrawalModel = InferSelectModel<typeof withdrawals>;
export type DownloadTokenModel = InferSelectModel<typeof downloadTokens>;
export type ReviewModel = InferSelectModel<typeof reviews>;
export type ReportModel = InferSelectModel<typeof reports>;
export type RefundModel = InferSelectModel<typeof refunds>;
export type PaymentConfigModel = InferSelectModel<typeof paymentConfigs>;
export type AuditLogModel = InferSelectModel<typeof auditLogs>;
export type ContactMessageModel = InferSelectModel<typeof contactMessages>;
