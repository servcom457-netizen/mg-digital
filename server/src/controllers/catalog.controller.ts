import type { Request, Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import {
  categories,
  contactMessages,
  db,
  orderItems,
  orders,
  products,
  reports,
  reviews,
  stores,
} from '../models/index.ts';
import { resolveUserFromRequest } from '../middleware/auth.middleware.ts';
import { isValidEmail, sanitizeText } from '../../../src/shared/commerce.ts';

export async function listProducts(req: Request, res: Response) {
  try {
    const q = String(req.query.q || '').trim();
    const categorySlug = String(req.query.category || '').trim();
    const sort = String(req.query.sort || 'popular');

    const allProducts = await db
      .select({
        id: products.id,
        title: products.title,
        slug: products.slug,
        description: products.description,
        priceUsdCents: products.priceUsdCents,
        coverUrl: products.coverUrl,
        fileName: products.fileName,
        fileSizeBytes: products.fileSizeBytes,
        productType: products.productType,
        salesCount: products.salesCount,
        ratingAvgScaled: products.ratingAvgScaled,
        reviewsCount: products.reviewsCount,
        status: products.status,
        createdAt: products.createdAt,
        storeId: stores.id,
        storeSlug: stores.slug,
        storeName: stores.name,
        storeVerified: stores.isVerified,
        storeStatus: stores.status,
        categoryId: categories.id,
        categorySlug: categories.slug,
        categoryNameFr: categories.nameFr,
        categoryNameEn: categories.nameEn,
        categoryNameHt: categories.nameHt,
      })
      .from(products)
      .innerJoin(stores, eq(products.storeId, stores.id))
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(and(eq(products.status, 'published'), eq(stores.status, 'active')))
      .orderBy(
        sort === 'price_asc'
          ? products.priceUsdCents
          : sort === 'price_desc'
            ? desc(products.priceUsdCents)
            : sort === 'newest'
              ? desc(products.createdAt)
              : desc(products.salesCount)
      );

    const filtered = allProducts.filter((p) => {
      if (categorySlug && categorySlug !== 'all' && p.categorySlug !== categorySlug) {
        return false;
      }
      if (q) {
        const needle = q.toLowerCase();
        return (
          p.title.toLowerCase().includes(needle) ||
          p.description.toLowerCase().includes(needle) ||
          p.storeName.toLowerCase().includes(needle)
        );
      }
      return true;
    });

    res.json({ products: filtered });
  } catch (err) {
    console.error('Products list error:', err);
    res.status(500).json({ error: 'Erreur lors du chargement du catalogue.' });
  }
}

export async function getProductDetail(req: Request, res: Response) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ error: 'Identifiant produit invalide.' });
    }

    const rows = await db
      .select({
        id: products.id,
        title: products.title,
        slug: products.slug,
        description: products.description,
        priceUsdCents: products.priceUsdCents,
        coverUrl: products.coverUrl,
        fileName: products.fileName,
        fileMimeType: products.fileMimeType,
        fileSizeBytes: products.fileSizeBytes,
        productType: products.productType,
        salesCount: products.salesCount,
        ratingAvgScaled: products.ratingAvgScaled,
        reviewsCount: products.reviewsCount,
        status: products.status,
        createdAt: products.createdAt,
        storeId: stores.id,
        storeSlug: stores.slug,
        storeName: stores.name,
        storeTagline: stores.tagline,
        storeAvatarUrl: stores.avatarUrl,
        storeVerified: stores.isVerified,
        categoryId: categories.id,
        categorySlug: categories.slug,
        categoryNameFr: categories.nameFr,
        categoryNameEn: categories.nameEn,
        categoryNameHt: categories.nameHt,
      })
      .from(products)
      .innerJoin(stores, eq(products.storeId, stores.id))
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(eq(products.id, id))
      .limit(1);

    const product = rows[0];
    if (!product || product.status === 'removed') {
      return res.status(404).json({ error: 'Produit introuvable.' });
    }

    const productReviews = await db
      .select()
      .from(reviews)
      .where(eq(reviews.productId, id))
      .orderBy(desc(reviews.createdAt));

    res.json({ product, reviews: productReviews });
  } catch (err) {
    console.error('Product detail error:', err);
    res.status(500).json({ error: 'Erreur lors du chargement du produit.' });
  }
}

export async function createProductReview(req: Request, res: Response) {
  try {
    const productId = Number(req.params.id);
    const authorName = sanitizeText(String(req.body?.authorName || ''), 80);
    const authorEmail = String(req.body?.authorEmail || '').trim().toLowerCase();
    const rating = Number(req.body?.rating || 5);
    const comment = sanitizeText(String(req.body?.comment || ''), 1000);

    if (!Number.isInteger(productId) || !authorName || !isValidEmail(authorEmail) || !comment) {
      return res.status(400).json({ error: 'Veuillez renseigner votre nom, email et commentaire.' });
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'Note invalide (1 à 5).' });
    }

    const authUser = await resolveUserFromRequest(req);

    const confirmedPurchase = await db
      .select({ orderId: orders.id })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.buyerEmail, authorEmail),
          eq(orders.paymentStatus, 'confirmed'),
          eq(orderItems.productId, productId)
        )
      )
      .limit(1);

    const [created] = await db
      .insert(reviews)
      .values({
        productId,
        userId: authUser?.id ?? null,
        authorName,
        authorEmail,
        rating,
        comment,
        isVerifiedPurchase: Boolean(confirmedPurchase[0]),
      })
      .returning();

    const allReviews = await db.select().from(reviews).where(eq(reviews.productId, productId));
    const avgScaled = Math.round(
      (allReviews.reduce((acc, r) => acc + r.rating, 0) / allReviews.length) * 100
    );

    await db
      .update(products)
      .set({
        ratingAvgScaled: avgScaled,
        reviewsCount: allReviews.length,
        updatedAt: new Date(),
      })
      .where(eq(products.id, productId));

    res.status(201).json({ review: created });
  } catch (err) {
    console.error('Create review error:', err);
    res.status(500).json({ error: 'Impossible d’enregistrer votre avis.' });
  }
}

export async function createReport(req: Request, res: Response) {
  try {
    const productId = req.body?.productId ? Number(req.body.productId) : null;
    const storeId = req.body?.storeId ? Number(req.body.storeId) : null;
    const reporterEmail = String(req.body?.reporterEmail || '').trim().toLowerCase();
    const reason = sanitizeText(String(req.body?.reason || ''), 120);
    const details = sanitizeText(String(req.body?.details || ''), 1200);

    if (!isValidEmail(reporterEmail) || !reason || !details) {
      return res.status(400).json({ error: 'Email, motif et détails requis.' });
    }

    const [created] = await db
      .insert(reports)
      .values({
        productId,
        storeId,
        reporterEmail,
        reason,
        details,
        status: 'open',
      })
      .returning();

    res.status(201).json({ report: created });
  } catch (err) {
    console.error('Report error:', err);
    res.status(500).json({ error: 'Erreur lors du signalement.' });
  }
}

export async function listStores(_req: Request, res: Response) {
  try {
    const storeRows = await db
      .select()
      .from(stores)
      .where(eq(stores.status, 'active'))
      .orderBy(desc(stores.isVerified), stores.id);

    const allProducts = await db
      .select({
        storeId: products.storeId,
        salesCount: products.salesCount,
      })
      .from(products)
      .where(eq(products.status, 'published'));

    const enriched = storeRows.map((s) => {
      const storeProducts = allProducts.filter((p) => p.storeId === s.id);
      return {
        ...s,
        productsCount: storeProducts.length,
        totalSales: storeProducts.reduce((acc, p) => acc + p.salesCount, 0),
      };
    });

    res.json({ stores: enriched });
  } catch (err) {
    console.error('Stores list error:', err);
    res.status(500).json({ error: 'Erreur lors du chargement des boutiques.' });
  }
}

export async function getStoreBySlug(req: Request, res: Response) {
  try {
    const slug = req.params.slug.trim().toLowerCase();
    const rows = await db.select().from(stores).where(eq(stores.slug, slug)).limit(1);
    const store = rows[0];
    if (!store || store.status !== 'active') {
      return res.status(404).json({ error: 'Boutique introuvable.' });
    }

    const storeProducts = await db
      .select({
        id: products.id,
        title: products.title,
        slug: products.slug,
        description: products.description,
        priceUsdCents: products.priceUsdCents,
        coverUrl: products.coverUrl,
        fileName: products.fileName,
        fileSizeBytes: products.fileSizeBytes,
        productType: products.productType,
        salesCount: products.salesCount,
        ratingAvgScaled: products.ratingAvgScaled,
        reviewsCount: products.reviewsCount,
        categorySlug: categories.slug,
        categoryNameFr: categories.nameFr,
        categoryNameEn: categories.nameEn,
        categoryNameHt: categories.nameHt,
      })
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(and(eq(products.storeId, store.id), eq(products.status, 'published')))
      .orderBy(desc(products.salesCount));

    res.json({ store, products: storeProducts });
  } catch (err) {
    console.error('Store detail error:', err);
    res.status(500).json({ error: 'Erreur lors du chargement de la boutique.' });
  }
}

export async function submitContactMessage(req: Request, res: Response) {
  try {
    const name = sanitizeText(String(req.body?.name || ''), 100);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const subject = sanitizeText(String(req.body?.subject || ''), 150);
    const message = sanitizeText(String(req.body?.message || ''), 2000);

    if (!name || !isValidEmail(email) || !subject || !message) {
      return res.status(400).json({ error: 'Tous les champs du formulaire sont obligatoires.' });
    }

    const [saved] = await db
      .insert(contactMessages)
      .values({ name, email, subject, message, status: 'new' })
      .returning();

    res.status(201).json({ contactMessage: saved });
  } catch (err) {
    console.error('Contact error:', err);
    res.status(500).json({ error: 'Impossible d’envoyer votre message.' });
  }
}
