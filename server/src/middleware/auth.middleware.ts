import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db, users } from '../models/index.ts';
import { adminAuth } from '../../../src/lib/firebase-admin.ts';
import { verifySignedToken } from '../../../src/server/crypto.ts';
import { SERVER_CONFIG } from '../config/env.ts';

export interface AuthenticatedUser {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: 'admin' | 'seller' | 'buyer';
  status: string;
  preferredLang: string;
  preferredCurrency: string;
}

export interface AuthedRequest extends Request {
  authUser?: AuthenticatedUser;
}

export async function resolveUserFromRequest(req: Request): Promise<AuthenticatedUser | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;

  // 1. Server-signed HMAC session token
  const session = verifySignedToken(token, 'session');
  if (session) {
    const userId = Number(session.sub);
    if (Number.isInteger(userId)) {
      const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      const u = rows[0];
      if (u && u.status === 'active') {
        return {
          id: u.id,
          uid: u.uid,
          email: u.email,
          fullName: u.fullName,
          role: u.role as AuthenticatedUser['role'],
          status: u.status,
          preferredLang: u.preferredLang,
          preferredCurrency: u.preferredCurrency,
        };
      }
    }
    return null;
  }

  // 2. Fallback to Firebase ID Token verification
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email) return null;
    const email = decoded.email.toLowerCase();
    const role = SERVER_CONFIG.adminEmails.has(email) ? 'admin' : 'buyer';
    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    let userRow = existing[0];
    if (!userRow) {
      const [inserted] = await db
        .insert(users)
        .values({
          uid: decoded.uid,
          email,
          fullName: decoded.name || email.split('@')[0],
          role,
          status: 'active',
        })
        .onConflictDoUpdate({
          target: users.uid,
          set: { email, updatedAt: new Date() },
        })
        .returning();
      userRow = inserted;
    }
    if (userRow.status !== 'active') return null;
    return {
      id: userRow.id,
      uid: userRow.uid,
      email: userRow.email,
      fullName: userRow.fullName,
      role: userRow.role as AuthenticatedUser['role'],
      status: userRow.status,
      preferredLang: userRow.preferredLang,
      preferredCurrency: userRow.preferredCurrency,
    };
  } catch {
    return null;
  }
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return res.status(401).json({ error: 'Authentification requise.' });
  }
  req.authUser = user;
  next();
}

export function requireRole(...roles: Array<'admin' | 'seller' | 'buyer'>) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentification requise.' });
    }
    if (!roles.includes(req.authUser.role) && req.authUser.role !== 'admin') {
      return res.status(403).json({ error: 'Permissions insuffisantes.' });
    }
    next();
  };
}
