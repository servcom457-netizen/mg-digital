import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { categories, db, paymentConfigs } from '../models/index.ts';
import { getPaymentGatewayStatus } from '../services/index.ts';
import { CURRENCY_RATES, type PaymentMethod } from '../../../src/shared/commerce.ts';

export function getHealth(_req: Request, res: Response) {
  res.json({ status: 'ok', platform: 'Masseillan Global Digital' });
}

export async function getBootstrap(_req: Request, res: Response) {
  try {
    const cats = await db
      .select()
      .from(categories)
      .where(eq(categories.isActive, true))
      .orderBy(categories.sortOrder);

    const gwConfigs = await db.select().from(paymentConfigs);
    const safeGateways = await Promise.all(
      gwConfigs.map(async (g) => {
        const live = await getPaymentGatewayStatus(g.provider as PaymentMethod);
        return {
          provider: live.provider,
          displayName: live.displayName,
          isEnabled: live.isEnabled,
          mode: live.mode,
          isConfigured: live.isConfigured,
          publicIdentifier: live.publicIdentifier,
          feePercentScaled: live.feePercentScaled,
          feeFixedUsdCents: live.feeFixedUsdCents,
          instructions: live.instructions,
        };
      })
    );

    res.json({
      categories: cats,
      paymentGateways: safeGateways,
      rates: CURRENCY_RATES,
    });
  } catch (err) {
    console.error('Bootstrap error:', err);
    res.status(500).json({ error: 'Impossible de charger la configuration.' });
  }
}
