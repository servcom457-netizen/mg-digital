import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import {
  auditLogs,
  db,
  orderItems,
  orders,
  products,
  reviews,
  stores,
  wallets,
  walletTransactions,
  withdrawals,
} from '../models/index.ts';
import type { AuthedRequest } from '../middleware/auth.middleware.ts';
import { SERVER_CONFIG } from '../config/env.ts';
import { isValidBep20Address, sanitizeText, slugifyText } from '../../../src/shared/commerce.ts';

export async function getSellerOverview(req: AuthedRequest, res: Response) {
  try {
    const user = req.authUser!;
    const storeRows = await db.select().from(stores).where(eq(stores.ownerId, user.id)).limit(1);
    const store = storeRows[0] || null;

    const walletRows = await db.select().from(wallets).where(eq(wallets.userId, user.id)).limit(1);
    const wallet = walletRows[0] || {
      availableUsdCents: 0,
      pendingUsdCents: 0,
      totalEarnedUsdCents: 0,
      totalWithdrawnUsdCents: 0,
    };

    const sellerProducts = store
      ? await db
          .select({
            id: products.id,
            title: products.title,
            slug: products.slug,
            description: products.description,
            priceUsdCents: products.priceUsdCents,
            coverUrl: products.coverUrl,
            fileName: products.fileName,
            productType: products.productType,
            salesCount: products.salesCount,
            ratingAvgScaled: products.ratingAvgScaled,
            reviewsCount: products.reviewsCount,
            status: products.status,
            categoryId: products.categoryId,
            createdAt: products.createdAt,
          })
          .from(products)
          .where(eq(products.storeId, store.id))
          .orderBy(desc(products.createdAt))
      : [];

    const sales = await db
      .select({
        id: orderItems.id,
        orderNumber: orders.orderNumber,
        buyerName: orders.buyerName,
        buyerEmail: orders.buyerEmail,
        paymentMethod: orders.paymentMethod,
        paymentStatus: orders.paymentStatus,
        productTitle: orderItems.productTitle,
        grossUsdCents: orderItems.grossUsdCents,
        platformCommissionUsdCents: orderItems.platformCommissionUsdCents,
        sellerNetUsdCents: orderItems.sellerNetUsdCents,
        createdAt: orderItems.createdAt,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(eq(orderItems.sellerUserId, user.id))
      .orderBy(desc(orderItems.createdAt));

    const walletHistory = walletRows[0]
      ? await db
          .select()
          .from(walletTransactions)
          .where(eq(walletTransactions.walletId, walletRows[0].id))
          .orderBy(desc(walletTransactions.createdAt))
      : [];

    const sellerWithdrawals = await db
      .select()
      .from(withdrawals)
      .where(eq(withdrawals.sellerUserId, user.id))
      .orderBy(desc(withdrawals.requestedAt));

    const productIds = sellerProducts.map((p) => p.id);
    const sellerReviews =
      productIds.length > 0
        ? await db
            .select()
            .from(reviews)
            .where(sql`${reviews.productId} IN (${sql.join(productIds.map((id) => sql`${id}`), sql`, `)})`)
            .orderBy(desc(reviews.createdAt))
        : [];

    res.json({
      store,
      wallet,
      products: sellerProducts,
      sales,
      walletHistory,
      withdrawals: sellerWithdrawals,
      reviews: sellerReviews,
    });
  } catch (err) {
    console.error('Seller overview error:', err);
    res.status(500).json({ error: 'Erreur lors du chargement de l’espace vendeur.' });
  }
}

export async function updateSellerStore(req: AuthedRequest, res: Response) {
  try {
    const user = req.authUser!;
    const name = sanitizeText(String(req.body?.name || ''), 100);
    const slugInput = slugifyText(String(req.body?.slug || name));
    const tagline = sanitizeText(String(req.body?.tagline || ''), 180);
    const bio = sanitizeText(String(req.body?.bio || ''), 1500);
    const accentColor = /^#[0-9a-fA-F]{6}$/.test(String(req.body?.accentColor || ''))
      ? String(req.body.accentColor)
      : '#2563EB';
    const country = sanitizeText(String(req.body?.country || 'HT'), 4);

    if (!name || !slugInput) {
      return res.status(400).json({ error: 'Nom et URL de boutique requis.' });
    }

    const existingSlug = await db.select().from(stores).where(eq(stores.slug, slugInput)).limit(1);
    if (existingSlug[0] && existingSlug[0].ownerId !== user.id) {
      return res.status(409).json({ error: 'Cette URL de boutique est déjà utilisée.' });
    }

    const [updated] = await db
      .update(stores)
      .set({
        name,
        slug: slugInput,
        tagline,
        bio,
        accentColor,
        country,
        updatedAt: new Date(),
      })
      .where(eq(stores.ownerId, user.id))
      .returning();

    res.json({ store: updated });
  } catch (err) {
    console.error('Update store error:', err);
    res.status(500).json({ error: 'Impossible de mettre à jour la boutique.' });
  }
}

export async function createSellerProduct(req: AuthedRequest, res: Response) {
  try {
    const user = req.authUser!;
    const storeRows = await db.select().from(stores).where(eq(stores.ownerId, user.id)).limit(1);
    const store = storeRows[0];
    if (!store) {
      return res.status(400).json({ error: 'Veuillez d’abord créer votre boutique.' });
    }

    const title = sanitizeText(String(req.body?.title || ''), 160);
    const description = sanitizeText(String(req.body?.description || ''), 3000);
    const priceUsd = Number(req.body?.priceUsd || 0);
    const categoryId = Number(req.body?.categoryId || 0);
    const productType = sanitizeText(String(req.body?.productType || 'ebook_pdf'), 50);
    const coverUrl =
      sanitizeText(String(req.body?.coverUrl || ''), 400) ||
      '/src/assets/images/product_ebook_mastery_1794684628002.jpg';

    if (!title || !description || !Number.isFinite(priceUsd) || priceUsd < 1 || !Number.isInteger(categoryId)) {
      return res.status(400).json({ error: 'Titre, description, catégorie et prix (>= $1) requis.' });
    }

    const priceUsdCents = Math.round(priceUsd * 100);
    const uploadedFile = req.file;
    let fileStorageKey = '';
    let fileName = sanitizeText(String(req.body?.fileName || `${slugifyText(title)}.txt`), 120);
    let fileMimeType = 'text/plain';
    let fileSizeBytes = 512;

    if (uploadedFile) {
      fileStorageKey = uploadedFile.filename;
      fileName = uploadedFile.originalname;
      fileMimeType = uploadedFile.mimetype;
      fileSizeBytes = uploadedFile.size;
    } else {
      const generatedKey = `${Date.now()}-${slugifyText(title)}.txt`;
      const content = `${title}\n\n${description}\n\nPublié par ${store.name} sur Masseillan Global Digital.\n`;
      writeFileSync(path.join(SERVER_CONFIG.storageRoot, generatedKey), content, 'utf8');
      fileStorageKey = generatedKey;
      fileSizeBytes = Buffer.byteLength(content, 'utf8');
    }

    const [created] = await db
      .insert(products)
      .values({
        storeId: store.id,
        categoryId,
        title,
        slug: slugifyText(title) || `product-${Date.now()}`,
        description,
        priceUsdCents,
        coverUrl,
        fileName,
        fileMimeType,
        fileSizeBytes,
        fileStorageKey,
        productType,
        status: 'published',
      })
      .returning();

    res.status(201).json({ product: created });
  } catch (err) {
    console.error('Create product error:', err);
    res.status(500).json({ error: 'Erreur lors de la création du produit.' });
  }
}

export async function updateSellerProduct(req: AuthedRequest, res: Response) {
  try {
    const user = req.authUser!;
    const id = Number(req.params.id);
    const storeRows = await db.select().from(stores).where(eq(stores.ownerId, user.id)).limit(1);
    const store = storeRows[0];
    if (!store) return res.status(404).json({ error: 'Boutique introuvable.' });

    const existing = await db.select().from(products).where(eq(products.id, id)).limit(1);
    if (!existing[0] || (existing[0].storeId !== store.id && user.role !== 'admin')) {
      return res.status(403).json({ error: 'Accès refusé.' });
    }

    const title = req.body?.title ? sanitizeText(String(req.body.title), 160) : existing[0].title;
    const description = req.body?.description
      ? sanitizeText(String(req.body.description), 3000)
      : existing[0].description;
    const priceUsdCents = req.body?.priceUsd
      ? Math.max(100, Math.round(Number(req.body.priceUsd) * 100))
      : existing[0].priceUsdCents;
    const status =
      req.body?.status && ['published', 'draft'].includes(req.body.status)
        ? String(req.body.status)
        : existing[0].status;

    const [updated] = await db
      .update(products)
      .set({ title, description, priceUsdCents, status, updatedAt: new Date() })
      .where(eq(products.id, id))
      .returning();

    res.json({ product: updated });
  } catch (err) {
    console.error('Update product error:', err);
    res.status(500).json({ error: 'Impossible de modifier le produit.' });
  }
}

export async function deleteSellerProduct(req: AuthedRequest, res: Response) {
  try {
    const user = req.authUser!;
    const id = Number(req.params.id);
    const storeRows = await db.select().from(stores).where(eq(stores.ownerId, user.id)).limit(1);
    const store = storeRows[0];

    const existing = await db.select().from(products).where(eq(products.id, id)).limit(1);
    if (!existing[0] || (!store && user.role !== 'admin') || (store && existing[0].storeId !== store.id && user.role !== 'admin')) {
      return res.status(403).json({ error: 'Accès refusé.' });
    }

    await db
      .update(products)
      .set({ status: 'removed', updatedAt: new Date() })
      .where(eq(products.id, id));

    res.json({ deleted: true });
  } catch (err) {
    console.error('Delete product error:', err);
    res.status(500).json({ error: 'Impossible de supprimer le produit.' });
  }
}

export async function requestSellerWithdrawal(req: AuthedRequest, res: Response) {
  try {
    const user = req.authUser!;
    const amountUsd = Number(req.body?.amountUsd || 0);
    const payoutMethod = String(req.body?.payoutMethod || '');
    const payoutDestination = sanitizeText(String(req.body?.payoutDestination || ''), 160);

    if (!Number.isFinite(amountUsd) || amountUsd < 5) {
      return res.status(400).json({ error: 'Montant minimum de retrait : $5.00 USD.' });
    }
    if (!['moncash', 'natcash', 'paypal', 'usdt_bep20', 'bank_transfer'].includes(payoutMethod)) {
      return res.status(400).json({ error: 'Méthode de retrait invalide.' });
    }
    if (payoutMethod === 'usdt_bep20' && !isValidBep20Address(payoutDestination)) {
      return res.status(400).json({ error: 'Adresse BEP20 invalide (doit commencer par 0x + 40 caractères hex).' });
    }
    if (!payoutDestination) {
      return res.status(400).json({ error: 'Destination de paiement requise.' });
    }

    const amountUsdCents = Math.round(amountUsd * 100);

    const created = await db.transaction(async (tx) => {
      const walletRows = await tx.select().from(wallets).where(eq(wallets.userId, user.id)).limit(1);
      const wallet = walletRows[0];
      if (!wallet || wallet.availableUsdCents < amountUsdCents) {
        throw new Error('Solde disponible insuffisant pour ce retrait.');
      }

      await tx
        .update(wallets)
        .set({
          availableUsdCents: sql`${wallets.availableUsdCents} - ${amountUsdCents}`,
          pendingUsdCents: sql`${wallets.pendingUsdCents} + ${amountUsdCents}`,
          updatedAt: new Date(),
        })
        .where(eq(wallets.id, wallet.id));

      const [withdrawal] = await tx
        .insert(withdrawals)
        .values({
          sellerUserId: user.id,
          walletId: wallet.id,
          amountUsdCents,
          payoutMethod,
          payoutDestination,
          status: 'pending',
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUserId: user.id,
        actorEmail: user.email,
        action: 'WITHDRAWAL_REQUESTED',
        targetType: 'withdrawal',
        targetId: String(withdrawal.id),
        details: { amountUsdCents, payoutMethod },
        ipAddress: req.ip || '',
      });

      return withdrawal;
    });

    res.status(201).json({ withdrawal: created });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erreur lors de la demande de retrait.';
    res.status(400).json({ error: msg });
  }
}
