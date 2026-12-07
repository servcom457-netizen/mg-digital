import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { auditLogs, db, stores, users, wallets } from '../models/index.ts';
import type { AuthedRequest } from '../middleware/auth.middleware.ts';
import { adminAuth } from '../../../src/lib/firebase-admin.ts';
import { SERVER_CONFIG } from '../config/env.ts';
import {
  generateReference,
  hashPassword,
  sha256Hex,
  signToken,
  verifyPassword,
} from '../services/index.ts';
import { isValidEmail, sanitizeText, slugifyText } from '../../../src/shared/commerce.ts';

export async function register(req: Request, res: Response) {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const fullName = sanitizeText(String(req.body?.fullName || ''), 120);
    const requestedRole = req.body?.role === 'seller' ? 'seller' : 'buyer';
    const storeNameInput = sanitizeText(String(req.body?.storeName || ''), 100);

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Adresse email invalide.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' });
    }
    if (!fullName) {
      return res.status(400).json({ error: 'Le nom complet est requis.' });
    }

    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing[0]) {
      return res.status(409).json({ error: 'Un compte existe déjà avec cet email.' });
    }

    const finalRole = SERVER_CONFIG.adminEmails.has(email) ? 'admin' : requestedRole;
    const uid = `local_${generateReference('USR').toLowerCase()}`;

    const [newUser] = await db
      .insert(users)
      .values({
        uid,
        email,
        passwordHash: hashPassword(password),
        fullName,
        role: finalRole,
        status: 'active',
      })
      .returning();

    let createdStore = null;
    if (finalRole === 'seller' || finalRole === 'admin') {
      const baseName = storeNameInput || `Boutique ${fullName}`;
      let slug = slugifyText(baseName) || `store-${newUser.id}`;
      const slugExists = await db.select().from(stores).where(eq(stores.slug, slug)).limit(1);
      if (slugExists[0]) {
        slug = `${slug}-${newUser.id}`;
      }
      const [store] = await db
        .insert(stores)
        .values({
          ownerId: newUser.id,
          slug,
          name: baseName,
          tagline: 'Produits numériques & ressources créatives',
          bio: `Bienvenue sur la boutique officielle de ${fullName}.`,
          accentColor: '#2563EB',
          bannerUrl: '/src/assets/images/hero_digital_creator_1794684627453.jpg',
          avatarUrl: '/src/assets/images/product_ebook_mastery_1794684628002.jpg',
        })
        .returning();
      createdStore = store;

      await db.insert(wallets).values({
        userId: newUser.id,
        availableUsdCents: 0,
        pendingUsdCents: 0,
        totalEarnedUsdCents: 0,
        totalWithdrawnUsdCents: 0,
      });
    }

    await db.insert(auditLogs).values({
      actorUserId: newUser.id,
      actorEmail: newUser.email,
      action: 'USER_REGISTERED',
      targetType: 'user',
      targetId: String(newUser.id),
      details: { role: finalRole, storeSlug: createdStore?.slug ?? null },
      ipAddress: req.ip || '',
    });

    const token = signToken({ sub: String(newUser.id), role: newUser.role, purpose: 'session' }, 7 * 24 * 3600);
    res.status(201).json({
      token,
      user: {
        id: newUser.id,
        email: newUser.email,
        fullName: newUser.fullName,
        role: newUser.role,
        preferredLang: newUser.preferredLang,
        preferredCurrency: newUser.preferredCurrency,
      },
      store: createdStore,
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Erreur lors de la création du compte.' });
  }
}

export async function login(req: Request, res: Response) {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: 'Email et mot de passe requis.' });
    }

    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    const user = rows[0];
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: 'Identifiants invalides.' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ error: 'Ce compte est actuellement suspendu.' });
    }

    const storeRows = await db.select().from(stores).where(eq(stores.ownerId, user.id)).limit(1);
    const token = signToken({ sub: String(user.id), role: user.role, purpose: 'session' }, 7 * 24 * 3600);

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        preferredLang: user.preferredLang,
        preferredCurrency: user.preferredCurrency,
      },
      store: storeRows[0] ?? null,
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Erreur de connexion.' });
  }
}

export async function loginWithGoogle(req: Request, res: Response) {
  try {
    const idToken = String(req.body?.idToken || '');
    const requestedRole = req.body?.role === 'seller' ? 'seller' : 'buyer';
    if (!idToken) {
      return res.status(400).json({ error: 'Jeton Google manquant.' });
    }
    const decoded = await adminAuth.verifyIdToken(idToken);
    if (!decoded.email) {
      return res.status(400).json({ error: 'Email Google introuvable.' });
    }
    const email = decoded.email.toLowerCase();
    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    let user = existing[0];

    if (!user) {
      const finalRole = SERVER_CONFIG.adminEmails.has(email) ? 'admin' : requestedRole;
      const [inserted] = await db
        .insert(users)
        .values({
          uid: decoded.uid,
          email,
          fullName: decoded.name || email.split('@')[0],
          role: finalRole,
          status: 'active',
        })
        .returning();
      user = inserted;

      if (finalRole === 'seller' || finalRole === 'admin') {
        const slug = slugifyText(user.fullName) || `store-${user.id}`;
        await db.insert(stores).values({
          ownerId: user.id,
          slug: `${slug}-${user.id}`,
          name: `Boutique ${user.fullName}`,
          tagline: 'Boutique créateur Masseillan Global Digital',
          bannerUrl: '/src/assets/images/hero_digital_creator_1794684627453.jpg',
          avatarUrl: '/src/assets/images/product_ebook_mastery_1794684628002.jpg',
        });
        await db.insert(wallets).values({ userId: user.id });
      }
    }

    if (user.status !== 'active') {
      return res.status(403).json({ error: 'Ce compte est suspendu.' });
    }

    const storeRows = await db.select().from(stores).where(eq(stores.ownerId, user.id)).limit(1);
    const token = signToken({ sub: String(user.id), role: user.role, purpose: 'session' }, 7 * 24 * 3600);

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        preferredLang: user.preferredLang,
        preferredCurrency: user.preferredCurrency,
      },
      store: storeRows[0] ?? null,
    });
  } catch (err) {
    console.error('Google auth error:', err);
    res.status(401).json({ error: 'Vérification Google échouée.' });
  }
}

export async function forgotPassword(req: Request, res: Response) {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Adresse email invalide.' });
    }
    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    const user = rows[0];

    let devResetCode: string | undefined;
    if (user) {
      const rawCode = generateReference('RST');
      await db
        .update(users)
        .set({
          resetTokenHash: sha256Hex(rawCode),
          resetTokenExpiresAt: new Date(Date.now() + 3600 * 1000),
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));

      await db.insert(auditLogs).values({
        actorUserId: user.id,
        actorEmail: user.email,
        action: 'PASSWORD_RESET_REQUESTED',
        targetType: 'user',
        targetId: String(user.id),
        details: {},
        ipAddress: req.ip || '',
      });

      if (!SERVER_CONFIG.isProduction) {
        devResetCode = rawCode;
      }
    }

    res.json({
      message: 'Si cet email existe, un code de réinitialisation valable 1 heure a été généré.',
      sandboxResetCode: devResetCode,
    });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Erreur lors de la demande de réinitialisation.' });
  }
}

export async function resetPassword(req: Request, res: Response) {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (!isValidEmail(email) || !code || newPassword.length < 8) {
      return res.status(400).json({ error: 'Paramètres de réinitialisation invalides (min 8 caractères).' });
    }

    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    const user = rows[0];
    if (
      !user ||
      !user.resetTokenHash ||
      !user.resetTokenExpiresAt ||
      user.resetTokenExpiresAt.getTime() < Date.now() ||
      user.resetTokenHash !== sha256Hex(code)
    ) {
      return res.status(400).json({ error: 'Code de réinitialisation invalide ou expiré.' });
    }

    await db
      .update(users)
      .set({
        passwordHash: hashPassword(newPassword),
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id));

    res.json({ message: 'Mot de passe mis à jour avec succès.' });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Erreur lors de la réinitialisation.' });
  }
}

export async function getMe(req: AuthedRequest, res: Response) {
  const user = req.authUser!;
  const storeRows = await db.select().from(stores).where(eq(stores.ownerId, user.id)).limit(1);
  res.json({ user, store: storeRows[0] ?? null });
}

export async function updateMe(req: AuthedRequest, res: Response) {
  try {
    const user = req.authUser!;
    const fullName = req.body?.fullName ? sanitizeText(String(req.body.fullName), 120) : user.fullName;
    const preferredLang = ['fr', 'en', 'ht'].includes(req.body?.preferredLang)
      ? String(req.body.preferredLang)
      : user.preferredLang;
    const preferredCurrency = ['USD', 'HTG', 'EUR'].includes(req.body?.preferredCurrency)
      ? String(req.body.preferredCurrency)
      : user.preferredCurrency;

    const [updated] = await db
      .update(users)
      .set({ fullName, preferredLang, preferredCurrency, updatedAt: new Date() })
      .where(eq(users.id, user.id))
      .returning();

    res.json({
      user: {
        id: updated.id,
        email: updated.email,
        fullName: updated.fullName,
        role: updated.role,
        preferredLang: updated.preferredLang,
        preferredCurrency: updated.preferredCurrency,
      },
    });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Impossible de mettre à jour le profil.' });
  }
}

export async function upgradeToSeller(req: AuthedRequest, res: Response) {
  try {
    const user = req.authUser!;
    const storeName = sanitizeText(String(req.body?.storeName || `Boutique ${user.fullName}`), 100);
    const existingStore = await db.select().from(stores).where(eq(stores.ownerId, user.id)).limit(1);
    if (existingStore[0]) {
      return res.json({ store: existingStore[0], user });
    }

    let slug = slugifyText(storeName) || `store-${user.id}`;
    const conflict = await db.select().from(stores).where(eq(stores.slug, slug)).limit(1);
    if (conflict[0]) slug = `${slug}-${user.id}`;

    const [store] = await db
      .insert(stores)
      .values({
        ownerId: user.id,
        slug,
        name: storeName,
        tagline: 'Nouvelle boutique créateur',
        bio: `Produits numériques proposés par ${user.fullName}.`,
        bannerUrl: '/src/assets/images/hero_digital_creator_1794684627453.jpg',
        avatarUrl: '/src/assets/images/product_ebook_mastery_1794684628002.jpg',
      })
      .returning();

    if (user.role === 'buyer') {
      await db.update(users).set({ role: 'seller', updatedAt: new Date() }).where(eq(users.id, user.id));
    }

    const existingWallet = await db.select().from(wallets).where(eq(wallets.userId, user.id)).limit(1);
    if (!existingWallet[0]) {
      await db.insert(wallets).values({ userId: user.id });
    }

    const updatedToken = signToken(
      { sub: String(user.id), role: user.role === 'admin' ? 'admin' : 'seller', purpose: 'session' },
      7 * 24 * 3600
    );

    res.json({
      token: updatedToken,
      store,
      user: { ...user, role: user.role === 'admin' ? 'admin' : 'seller' },
    });
  } catch (err) {
    console.error('Upgrade to seller error:', err);
    res.status(500).json({ error: 'Impossible de créer votre boutique.' });
  }
}
