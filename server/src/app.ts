import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { SERVER_CONFIG } from './config/env.ts';
import { apiErrorHandler } from './middleware/error.middleware.ts';
import { securityHeadersMiddleware } from './middleware/security.middleware.ts';
import { createApiRouter } from './routes/index.ts';

export async function createExpressApp() {
  const app = express();

  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Mount modular API routes
  app.use('/api', createApiRouter());
  app.use('/api', apiErrorHandler);

  if (SERVER_CONFIG.isProduction) {
    if (existsSync(SERVER_CONFIG.clientAssetsDir)) {
      app.use('/src/assets', express.static(SERVER_CONFIG.clientAssetsDir));
    }
    app.use(express.static(SERVER_CONFIG.distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(SERVER_CONFIG.distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  return app;
}
