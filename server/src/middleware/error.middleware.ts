import type { NextFunction, Request, Response } from 'express';

export function apiNotFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: 'Point de terminaison API introuvable.' });
}

export function apiErrorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  const message = err instanceof Error ? err.message : 'Erreur interne du serveur.';
  console.error('Unhandled API error:', err);
  if (res.headersSent) return;
  res.status(500).json({
    error: process.env.NODE_ENV === 'production' ? 'Erreur interne du serveur.' : message,
  });
}
