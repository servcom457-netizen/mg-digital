import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import {
  db,
  downloadTokens,
  orderItems,
  orders,
  paymentTransactions,
  products,
  refunds,
  stores,
} from '../models/index.ts';
import { resolveUserFromRequest } from '../middleware/auth.middleware.ts';
import { SERVER_CONFIG } from '../config/env.ts';
import {
  confirmOrderPayment,
  createPaymentIntent,
  generateReference,
  getPaymentGatewayStatus,
  signToken,
  verifySignedToken,
  verifyWebhookHmac,
} from '../services/index.ts';
import {
  CURRENCY_RATES,
  calculateCommissionSplit,
  calculateProviderFeeUsdCents,
  convertUsdCentsToCurrencyCents,
  isValidEmail,
  sanitizeText,
  type Currency,
  type PaymentMethod,
} from '../../../src/shared/commerce.ts';

export async function createOrder(req: Request, res: Response) {
  try {
    const buyerName = sanitizeText(String(req.body?.buyerName || ''), 100);
    const buyerEmail = String(req.body?.buyerEmail || '').trim().toLowerCase();
    const currency = (['USD', 'HTG', 'EUR'].includes(req.body?.currency) ? req.body.currency : 'USD') as Currency;
    const paymentMethod = req.body?.paymentMethod as PaymentMethod;
    const productIds: number[] = Array.isArray(req.body?.productIds)
      ? req.body.productIds.map(Number).filter(Number.isInteger)
      : [];

    if (!buyerName || !isValidEmail(buyerEmail)) {
      return res.status(400).json({ error: 'Nom complet et email valide requis.' });
    }
    if (!['moncash', 'natcash', 'paypal', 'usdt_bep20'].includes(paymentMethod)) {
      return res.status(400).json({ error: 'Mode de paiement invalide.' });
    }
    if (productIds.length === 0) {
      return res.status(400).json({ error: 'Votre panier est vide.' });
    }

    const uniqueIds = Array.from(new Set(productIds));
    const foundProducts = await db
      .select({
        id: products.id,
        title: products.title,
        priceUsdCents: products.priceUsdCents,
        status: products.status,
        storeId: stores.id,
        ownerId: stores.ownerId,
      })
      .from(products)
      .innerJoin(stores, eq(products.storeId, stores.id))
      .where(sql`${products.id} IN (${sql.join(uniqueIds.map((id) => sql`${id}`), sql`, `)})`);

    const validProducts = foundProducts.filter((p) => p.status === 'published');
    if (validProducts.length !== uniqueIds.length) {
      return res.status(400).json({ error: 'Un ou plusieurs produits ne sont plus disponibles.' });
    }

    const gateway = await getPaymentGatewayStatus(paymentMethod);
    if (!gateway.isEnabled) {
      return res.status(400).json({ error: 'Ce mode de paiement est temporairement désactivé.' });
    }

    const subtotalUsdCents = validProducts.reduce((acc, p) => acc + p.priceUsdCents, 0);
    const platformFeeUsdCents = validProducts.reduce(
      (acc, p) => acc + calculateCommissionSplit(p.priceUsdCents).platformCommissionUsdCents,
      0
    );
    const providerFeeUsdCents = calculateProviderFeeUsdCents(
      subtotalUsdCents,
      gateway.feePercentScaled,
      gateway.feeFixedUsdCents
    );
    const totalUsdCents = subtotalUsdCents + providerFeeUsdCents;
    const totalDisplayCents = convertUsdCentsToCurrencyCents(totalUsdCents, currency);

    const orderNumber = generateReference('MGD');
    const paymentReference = generateReference(paymentMethod.toUpperCase().slice(0, 4));
    const authUser = await resolveUserFromRequest(req);

    const [order] = await db
      .insert(orders)
      .values({
        orderNumber,
        buyerUserId: authUser?.id ?? null,
        buyerEmail,
        buyerName,
        currency,
        exchangeRateScaled: Math.round((CURRENCY_RATES[currency] ?? 1) * 10000),
        subtotalUsdCents,
        platformFeeUsdCents,
        providerFeeUsdCents,
        totalUsdCents,
        totalDisplayCents,
        paymentMethod,
        paymentStatus: 'pending',
        paymentReference,
      })
      .returning();

    for (const p of validProducts) {
      const split = calculateCommissionSplit(p.priceUsdCents);
      await db.insert(orderItems).values({
        orderId: order.id,
        productId: p.id,
        storeId: p.storeId,
        sellerUserId: p.ownerId,
        productTitle: p.title,
        grossUsdCents: split.grossUsdCents,
        platformCommissionUsdCents: split.platformCommissionUsdCents,
        sellerNetUsdCents: split.sellerNetUsdCents,
      });
    }

    await db.insert(paymentTransactions).values({
      orderId: order.id,
      provider: paymentMethod,
      environment: gateway.mode,
      idempotencyKey: paymentReference,
      amountUsdCents: totalUsdCents,
      providerFeeUsdCents,
      status: 'initiated',
    });

    const paymentIntent = await createPaymentIntent({
      orderNumber: order.orderNumber,
      paymentReference,
      provider: paymentMethod,
      totalUsdCents,
      providerFeeUsdCents,
      currency,
      totalDisplayCents,
    });

    res.status(201).json({ order, paymentIntent });
  } catch (err) {
    console.error('Create order error:', err);
    res.status(500).json({ error: 'Impossible de créer la commande.' });
  }
}

export async function getOrderByNumber(req: Request, res: Response) {
  try {
    const orderNumber = req.params.orderNumber.trim();
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.orderNumber, orderNumber))
      .limit(1);
    const order = rows[0];
    if (!order) {
      return res.status(404).json({ error: 'Commande introuvable.' });
    }

    const items = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));

    const paymentIntent =
      order.paymentStatus !== 'confirmed'
        ? await createPaymentIntent({
            orderNumber: order.orderNumber,
            paymentReference: order.paymentReference,
            provider: order.paymentMethod as PaymentMethod,
            totalUsdCents: order.totalUsdCents,
            providerFeeUsdCents: order.providerFeeUsdCents,
            currency: order.currency as Currency,
            totalDisplayCents: order.totalDisplayCents,
          })
        : null;

    let downloadLinks: Array<{ productId: number; productTitle: string; token: string; expiresAt: string; downloadsLeft: number }> = [];
    if (order.paymentStatus === 'confirmed') {
      const tokens = await db
        .select()
        .from(downloadTokens)
        .where(eq(downloadTokens.orderId, order.id));

      downloadLinks = tokens.map((t) => {
        const item = items.find((i) => i.productId === t.productId);
        return {
          productId: t.productId,
          productTitle: item?.productTitle ?? 'Fichier numérique',
          token: signToken(
            { sub: String(order.id), purpose: 'download', meta: { productId: t.productId, tokenHash: t.tokenHash } },
            48 * 3600
          ),
          expiresAt: t.expiresAt.toISOString(),
          downloadsLeft: Math.max(0, t.maxDownloads - t.downloadCount),
        };
      });
    }

    res.json({ order, items, paymentIntent, downloadLinks });
  } catch (err) {
    console.error('Order lookup error:', err);
    res.status(500).json({ error: 'Erreur lors de la consultation de la commande.' });
  }
}

export async function verifyOrderPayment(req: Request, res: Response) {
  try {
    const orderNumber = req.params.orderNumber.trim();
    const txReference = sanitizeText(String(req.body?.transactionHashOrId || ''), 120);

    const rows = await db.select().from(orders).where(eq(orders.orderNumber, orderNumber)).limit(1);
    const order = rows[0];
    if (!order) {
      return res.status(404).json({ error: 'Commande introuvable.' });
    }

    const gateway = await getPaymentGatewayStatus(order.paymentMethod as PaymentMethod);

    if (gateway.mode === 'production' && !gateway.isConfigured) {
      return res.status(409).json({
        status: 'awaiting_configuration',
        error: `Le module ${gateway.displayName} est en mode production mais ses identifiants API serveur ne sont pas encore configurés.`,
      });
    }

    if (order.paymentMethod === 'usdt_bep20') {
      if (!/^0x[a-fA-F0-9]{16,64}$/.test(txReference)) {
        return res.status(400).json({
          error:
            'Veuillez saisir un hash de transaction BEP20 valide (commençant par 0x). Une capture d’écran ne suffit jamais.',
        });
      }

      if (gateway.mode === 'production' && process.env.BSCSCAN_API_KEY) {
        const url = `https://api.bscscan.com/api?module=transaction&action=gettxreceiptstatus&txhash=${encodeURIComponent(
          txReference
        )}&apikey=${encodeURIComponent(process.env.BSCSCAN_API_KEY)}`;
        const bscRes = await fetch(url);
        const bscJson = (await bscRes.json()) as { status?: string; result?: { status?: string } };
        if (bscJson.result?.status !== '1') {
          return res.status(402).json({
            error: 'Transaction non confirmée sur BNB Smart Chain (BEP20). Vérification on-chain requise.',
          });
        }
      }
    } else if (gateway.mode === 'production') {
      return res.status(202).json({
        status: 'awaiting_webhook',
        message: `Vérification API ${gateway.displayName} en attente de confirmation webhook sécurisé.`,
      });
    }

    const externalTxId =
      txReference ||
      `${order.paymentMethod.toUpperCase()}-SANDBOX-${generateReference('TX')}`;

    const result = await confirmOrderPayment({
      orderId: order.id,
      externalTxId,
      provider: order.paymentMethod as PaymentMethod,
      webhookVerified: gateway.mode === 'production',
      confirmationsCount: order.paymentMethod === 'usdt_bep20' ? 12 : 1,
      metadata: {
        mode: gateway.mode,
        verifiedAt: new Date().toISOString(),
      },
    });

    res.json({
      confirmed: true,
      environment: gateway.mode,
      ...result,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erreur de vérification';
    console.error('Verify payment error:', err);
    res.status(400).json({ error: msg });
  }
}

export async function handleGatewayWebhook(req: Request, res: Response) {
  try {
    const provider = req.params.provider as PaymentMethod;
    if (!['moncash', 'natcash', 'paypal', 'usdt_bep20'].includes(provider)) {
      return res.status(404).json({ error: 'Unknown provider' });
    }

    const secretMap: Record<PaymentMethod, string | undefined> = {
      moncash: process.env.MONCASH_WEBHOOK_SECRET,
      natcash: process.env.NATCASH_WEBHOOK_SECRET,
      paypal: process.env.PAYPAL_WEBHOOK_ID,
      usdt_bep20: process.env.BSCSCAN_API_KEY,
    };
    const secret = secretMap[provider] || '';
    const signature = String(req.headers['x-webhook-signature'] || '');
    const rawBody = JSON.stringify(req.body || {});

    if (!secret || !verifyWebhookHmac(rawBody, signature, secret)) {
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }

    const paymentReference = String(req.body?.paymentReference || '');
    const externalTxId = String(req.body?.transactionId || '');
    if (!paymentReference || !externalTxId) {
      return res.status(400).json({ error: 'Missing paymentReference or transactionId' });
    }

    const orderRows = await db
      .select()
      .from(orders)
      .where(eq(orders.paymentReference, paymentReference))
      .limit(1);
    const order = orderRows[0];
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const settled = await confirmOrderPayment({
      orderId: order.id,
      externalTxId,
      provider,
      webhookVerified: true,
      metadata: req.body as Record<string, unknown>,
    });

    res.json({ received: true, alreadyConfirmed: settled.alreadyConfirmed });
  } catch (err) {
    console.error('Webhook processing error:', err);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
}

export async function downloadDigitalProduct(req: Request, res: Response) {
  try {
    const token = req.params.token;
    const decoded = verifySignedToken(token, 'download');
    if (!decoded || !decoded.meta?.tokenHash || !decoded.meta?.productId) {
      return res.status(403).json({ error: 'Lien de téléchargement expiré ou invalide.' });
    }

    const tokenHash = String(decoded.meta.tokenHash);
    const productId = Number(decoded.meta.productId);

    const rows = await db
      .select()
      .from(downloadTokens)
      .where(eq(downloadTokens.tokenHash, tokenHash))
      .limit(1);
    const record = rows[0];
    if (!record || record.expiresAt.getTime() < Date.now() || record.downloadCount >= record.maxDownloads) {
      return res.status(403).json({ error: 'Limite de téléchargements atteinte ou lien expiré.' });
    }

    const prodRows = await db.select().from(products).where(eq(products.id, productId)).limit(1);
    const product = prodRows[0];
    if (!product) {
      return res.status(404).json({ error: 'Fichier introuvable.' });
    }

    await db
      .update(downloadTokens)
      .set({ downloadCount: sql`${downloadTokens.downloadCount} + 1` })
      .where(eq(downloadTokens.id, record.id));

    await db
      .update(orderItems)
      .set({ downloadCount: sql`${orderItems.downloadCount} + 1` })
      .where(and(eq(orderItems.orderId, record.orderId), eq(orderItems.productId, product.id)));

    const uploadCandidate = path.join(SERVER_CONFIG.uploadDir, product.fileStorageKey);
    const seedCandidate = path.join(SERVER_CONFIG.storageRoot, product.fileStorageKey);
    const targetPath = existsSync(uploadCandidate) ? uploadCandidate : seedCandidate;

    if (!existsSync(targetPath)) {
      const fallback = `MASSEILLAN GLOBAL DIGITAL\nProduit: ${product.title}\nLicence acheteur: ${record.buyerEmail}\n`;
      writeFileSync(seedCandidate, fallback, 'utf8');
    }

    const content = readFileSync(existsSync(uploadCandidate) ? uploadCandidate : seedCandidate);
    res.setHeader('Content-Disposition', `attachment; filename="${product.fileName.replace(/"/g, '')}"`);
    res.setHeader('Content-Type', product.fileMimeType || 'application/octet-stream');
    res.send(content);
  } catch (err) {
    console.error('Download error:', err);
    res.status(500).json({ error: 'Erreur lors du téléchargement.' });
  }
}

export async function getBuyerOrders(req: Request, res: Response) {
  try {
    const authUser = await resolveUserFromRequest(req);
    const emailParam = String(req.query.email || '').trim().toLowerCase();

    const targetEmail = authUser?.email || (isValidEmail(emailParam) ? emailParam : '');
    if (!targetEmail) {
      return res.status(400).json({ error: 'Connexion ou email requis pour consulter vos commandes.' });
    }

    const userOrders = await db
      .select()
      .from(orders)
      .where(
        authUser
          ? or(eq(orders.buyerUserId, authUser.id), eq(orders.buyerEmail, authUser.email))
          : eq(orders.buyerEmail, targetEmail)
      )
      .orderBy(desc(orders.createdAt));

    const enriched = await Promise.all(
      userOrders.map(async (ord) => {
        const items = await db.select().from(orderItems).where(eq(orderItems.orderId, ord.id));
        let downloadLinks: Array<{ productId: number; productTitle: string; token: string; expiresAt: string }> = [];
        if (ord.paymentStatus === 'confirmed') {
          const tokens = await db
            .select()
            .from(downloadTokens)
            .where(eq(downloadTokens.orderId, ord.id));
          downloadLinks = tokens.map((t) => ({
            productId: t.productId,
            productTitle: items.find((i) => i.productId === t.productId)?.productTitle ?? 'Produit',
            token: signToken(
              { sub: String(ord.id), purpose: 'download', meta: { productId: t.productId, tokenHash: t.tokenHash } },
              48 * 3600
            ),
            expiresAt: t.expiresAt.toISOString(),
          }));
        }
        return { ...ord, items, downloadLinks };
      })
    );

    res.json({ orders: enriched });
  } catch (err) {
    console.error('Buyer orders error:', err);
    res.status(500).json({ error: 'Impossible de récupérer vos commandes.' });
  }
}

export async function requestRefund(req: Request, res: Response) {
  try {
    const orderNumber = String(req.body?.orderNumber || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const reason = sanitizeText(String(req.body?.reason || ''), 1000);

    if (!orderNumber || !isValidEmail(email) || !reason) {
      return res.status(400).json({ error: 'Numéro de commande, email et motif requis.' });
    }

    const rows = await db.select().from(orders).where(eq(orders.orderNumber, orderNumber)).limit(1);
    const order = rows[0];
    if (!order || order.buyerEmail !== email) {
      return res.status(404).json({ error: 'Commande introuvable pour cet email.' });
    }

    const [refund] = await db
      .insert(refunds)
      .values({
        orderId: order.id,
        requestedByEmail: email,
        reason,
        amountUsdCents: order.totalUsdCents,
        status: 'pending',
      })
      .returning();

    res.status(201).json({ refund });
  } catch (err) {
    console.error('Refund request error:', err);
    res.status(500).json({ error: 'Impossible d’enregistrer la demande de remboursement.' });
  }
}
