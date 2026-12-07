import path from 'node:path';

export const SERVER_CONFIG = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  appUrl: process.env.APP_URL || 'http://localhost:3000',
  storageRoot: path.resolve(process.cwd(), 'storage', 'products'),
  uploadDir: path.resolve(process.cwd(), 'storage', 'uploads'),
  distDir: path.resolve(process.cwd(), 'dist'),
  clientAssetsDir: path.resolve(process.cwd(), 'client', 'src', 'assets'),
  adminEmails: new Set(['wdesrosin@gmail.com']),
} as const;
