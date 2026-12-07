import type { Response } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import {
  auditLogs,
  categories,
  db,
  orders,
  paymentConfigs,
  products,
  refunds,
  reports,
  stores,
  users,
  wallets,
  walletTransactions,
  withdrawals,
} from '../models/index.ts';
import type { AuthedRequest } from '../middleware/auth.middleware.ts';
import { sanitizeText, slugifyText } from '../../../src/shared/commerce.ts';

export async function getAdminOverview(_req: AuthedRequest, res: Response) {
  try {
    const allUsers = await db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        status: users.status,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt));

    const allStores = await db.select().from(stores).orderBy(desc(stores.createdAt));
    const allProducts = await db
      .select({
        id: products.id,
        title: products.title,
        priceUsdCents: products.priceUsdCents,
        salesCount: products.salesCount,
        status: products.status,
        storeName: stores.name,
        categoryName: categories.nameFr,
      })
      .from(products)
      .innerJoin(stores, eq(products.storeId, stores.id))
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .orderBy(desc(products.createdAt));

    const allOrders = await db.select().from(orders).orderBy(desc(orders.createdAt));
    const allWithdrawals = await db
      .select({
        id: withdrawals.id,
        sellerUserId: withdrawals.sellerUserId,
        sellerEmail: users.email,
        sellerName: users.fullName,
        amountUsdCents: withdrawals.amountUsdCents,
        payoutMethod: withdrawals.payoutMethod,
        payoutDestination: withdrawals.payoutDestination,
        status: withdrawals.status,
        payoutReference: withdrawals.payoutReference,
        adminNote: withdrawals.adminNote,
        requestedAt: withdrawals.requestedAt,
        processedAt: withdrawals.processedAt,
      })
      .from(withdrawals)
      .innerJoin(users, eq(withdrawals.sellerUserId, users.id))
      .orderBy(desc(withdrawals.requestedAt));

    const allRefunds = await db.select().from(refunds).orderBy(desc(refunds.createdAt));
    const allReports = await db.select().from(reports).orderBy(desc(reports.createdAt));
    const allCats = await db.select().from(categories).orderBy(categories.sortOrder);
    const gwConfigs = await db.select().from(paymentConfigs);
    const logs = await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(50);

    const confirmedOrders = allOrders.filter((o) => o.paymentStatus === 'confirmed');
    const pendingOrders = allOrders.filter(
      (o) => o.paymentStatus === 'pending' || o.paymentStatus === 'awaiting_confirmation'
    );
    const failedOrders = allOrders.filter((o) => o.paymentStatus === 'failed');

    const grossRevenueUsdCents = confirmedOrders.reduce((acc, o) => acc + o.subtotalUsdCents, 0);
    const totalCommissionUsdCents = confirmedOrders.reduce((acc, o) => acc + o.platformFeeUsdCents, 0);

    res.json({
      kpis: {
        totalUsers: allUsers.length,
        totalSellers: allUsers.filter((u) => u.role === 'seller' || u.role === 'admin').length,
        totalBuyers: allUsers.filter((u) => u.role === 'buyer').length,
        totalProducts: allProducts.filter((p) => p.status !== 'removed').length,
        totalSales: confirmedOrders.length,
        grossRevenueUsdCents,
        totalCommissionUsdCents,
        pendingTransactions: pendingOrders.length,
        confirmedTransactions: confirmedOrders.length,
        failedTransactions: failedOrders.length,
        pendingWithdrawals: allWithdrawals.filter((w) => w.status === 'pending').length,
      },
      users: allUsers,
      stores: allStores,
      products: allProducts,
      categories: allCats,
      orders: allOrders,
      withdrawals: allWithdrawals,
      refunds: allRefunds,
      reports: allReports,
      paymentConfigs: gwConfigs,
      auditLogs: logs,
    });
  } catch (err) {
    console.error('Admin overview error:', err);
    res.status(500).json({ error: 'Erreur lors du chargement de la console administrateur.' });
  }
}

export async function updateUserStatus(req: AuthedRequest, res: Response) {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status === 'suspended' ? 'suspended' : 'active';
    const [updated] = await db
      .update(users)
      .set({ status, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    await db.insert(auditLogs).values({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: `USER_${status.toUpperCase()}`,
      targetType: 'user',
      targetId: String(id),
      details: { status },
      ipAddress: req.ip || '',
    });
    res.json({ user: updated });
  } catch {
    res.status(500).json({ error: 'Erreur mise à jour utilisateur.' });
  }
}

export async function updateStoreStatus(req: AuthedRequest, res: Response) {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status === 'suspended' ? 'suspended' : 'active';
    const isVerified = typeof req.body?.isVerified === 'boolean' ? req.body.isVerified : undefined;
    const [updated] = await db
      .update(stores)
      .set({
        status,
        ...(isVerified !== undefined ? { isVerified } : {}),
        updatedAt: new Date(),
      })
      .where(eq(stores.id, id))
      .returning();
    res.json({ store: updated });
  } catch {
    res.status(500).json({ error: 'Erreur mise à jour boutique.' });
  }
}

export async function moderateProduct(req: AuthedRequest, res: Response) {
  try {
    const id = Number(req.params.id);
    const status = ['published', 'draft', 'removed'].includes(req.body?.status)
      ? String(req.body.status)
      : 'removed';
    const [updated] = await db
      .update(products)
      .set({ status, updatedAt: new Date() })
      .where(eq(products.id, id))
      .returning();
    await db.insert(auditLogs).values({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: `PRODUCT_STATUS_${status.toUpperCase()}`,
      targetType: 'product',
      targetId: String(id),
      details: { status },
      ipAddress: req.ip || '',
    });
    res.json({ product: updated });
  } catch {
    res.status(500).json({ error: 'Erreur modération produit.' });
  }
}

export async function createCategory(req: AuthedRequest, res: Response) {
  try {
    const nameFr = sanitizeText(String(req.body?.nameFr || ''), 80);
    const nameEn = sanitizeText(String(req.body?.nameEn || nameFr), 80);
    const nameHt = sanitizeText(String(req.body?.nameHt || nameFr), 80);
    if (!nameFr) return res.status(400).json({ error: 'Nom requis.' });

    const [cat] = await db
      .insert(categories)
      .values({
        slug: slugifyText(nameFr),
        nameFr,
        nameEn,
        nameHt,
        description: sanitizeText(String(req.body?.description || ''), 300),
        sortOrder: Number(req.body?.sortOrder || 20),
        isActive: true,
      })
      .returning();
    res.status(201).json({ category: cat });
  } catch {
    res.status(500).json({ error: 'Erreur création catégorie.' });
  }
}

export async function processWithdrawal(req: AuthedRequest, res: Response) {
  try {
    const id = Number(req.params.id);
    const action = String(req.body?.status || '');
    const payoutReference = sanitizeText(String(req.body?.payoutReference || ''), 120);
    const adminNote = sanitizeText(String(req.body?.adminNote || ''), 300);

    if (!['approved', 'paid', 'rejected'].includes(action)) {
      return res.status(400).json({ error: 'Action retrait invalide.' });
    }
    if (action === 'paid' && !payoutReference) {
      return res.status(400).json({ error: 'Une référence de paiement réelle est requise pour marquer payé.' });
    }

    const updated = await db.transaction(async (tx) => {
      const rows = await tx.select().from(withdrawals).where(eq(withdrawals.id, id)).limit(1);
      const wd = rows[0];
      if (!wd) throw new Error('Demande introuvable.');
      if (wd.status === 'paid' || wd.status === 'rejected') {
        throw new Error('Cette demande a déjà été clôturée.');
      }

      if (action === 'paid') {
        await tx
          .update(wallets)
          .set({
            pendingUsdCents: sql`GREATEST(0, ${wallets.pendingUsdCents} - ${wd.amountUsdCents})`,
            totalWithdrawnUsdCents: sql`${wallets.totalWithdrawnUsdCents} + ${wd.amountUsdCents}`,
            updatedAt: new Date(),
          })
          .where(eq(wallets.id, wd.walletId));

        await tx.insert(walletTransactions).values({
          walletId: wd.walletId,
          withdrawalId: wd.id,
          type: 'withdrawal_debit',
          amountUsdCents: -wd.amountUsdCents,
          commissionUsdCents: 0,
          description: `Versement effectué (${wd.payoutMethod}) · Réf: ${payoutReference}`,
        });
      } else if (action === 'rejected') {
        await tx
          .update(wallets)
          .set({
            pendingUsdCents: sql`GREATEST(0, ${wallets.pendingUsdCents} - ${wd.amountUsdCents})`,
            availableUsdCents: sql`${wallets.availableUsdCents} + ${wd.amountUsdCents}`,
            updatedAt: new Date(),
          })
          .where(eq(wallets.id, wd.walletId));
      }

      const [result] = await tx
        .update(withdrawals)
        .set({
          status: action,
          payoutReference: payoutReference || wd.payoutReference,
          adminNote,
          processedAt: new Date(),
        })
        .where(eq(withdrawals.id, id))
        .returning();

      await tx.insert(auditLogs).values({
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: `WITHDRAWAL_${action.toUpperCase()}`,
        targetType: 'withdrawal',
        targetId: String(id),
        details: { payoutReference, adminNote },
        ipAddress: req.ip || '',
      });

      return result;
    });

    res.json({ withdrawal: updated });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur traitement retrait.' });
  }
}

export async function processRefund(req: AuthedRequest, res: Response) {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status === 'processed' ? 'processed' : req.body?.status === 'rejected' ? 'rejected' : 'approved';
    const adminNote = sanitizeText(String(req.body?.adminNote || ''), 300);

    const [updated] = await db
      .update(refunds)
      .set({ status, adminNote, processedAt: new Date() })
      .where(eq(refunds.id, id))
      .returning();

    if (updated && status === 'processed') {
      await db
        .update(orders)
        .set({ paymentStatus: 'refunded', updatedAt: new Date() })
        .where(eq(orders.id, updated.orderId));
    }

    res.json({ refund: updated });
  } catch {
    res.status(500).json({ error: 'Erreur traitement remboursement.' });
  }
}

export async function resolveReport(req: AuthedRequest, res: Response) {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status === 'dismissed' ? 'dismissed' : 'resolved';
    const adminResolution = sanitizeText(String(req.body?.adminResolution || ''), 300);
    const [updated] = await db
      .update(reports)
      .set({ status, adminResolution, resolvedAt: new Date() })
      .where(eq(reports.id, id))
      .returning();
    res.json({ report: updated });
  } catch {
    res.status(500).json({ error: 'Erreur mise à jour signalement.' });
  }
}

export async function updatePaymentConfig(req: AuthedRequest, res: Response) {
  try {
    const provider = req.params.provider;
    const isEnabled = typeof req.body?.isEnabled === 'boolean' ? req.body.isEnabled : true;
    const mode = req.body?.mode === 'production' ? 'production' : 'sandbox';
    const publicIdentifier = sanitizeText(String(req.body?.publicIdentifier || ''), 160);
    const instructions = sanitizeText(String(req.body?.instructions || ''), 500);
    const feePercentScaled = Number.isInteger(req.body?.feePercentScaled)
      ? Math.max(0, Number(req.body.feePercentScaled))
      : undefined;

    const [updated] = await db
      .update(paymentConfigs)
      .set({
        isEnabled,
        mode,
        publicIdentifier,
        instructions,
        ...(feePercentScaled !== undefined ? { feePercentScaled } : {}),
        updatedAt: new Date(),
      })
      .where(eq(paymentConfigs.provider, provider))
      .returning();

    await db.insert(auditLogs).values({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'PAYMENT_CONFIG_UPDATED',
      targetType: 'payment_config',
      targetId: provider,
      details: { isEnabled, mode },
      ipAddress: req.ip || '',
    });

    res.json({ config: updated });
  } catch {
    res.status(500).json({ error: 'Erreur configuration paiement.' });
  }
}
