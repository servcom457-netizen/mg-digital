import { mkdirSync } from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { generateReference } from '../../../src/server/crypto.ts';
import { SERVER_CONFIG } from '../config/env.ts';

mkdirSync(SERVER_CONFIG.uploadDir, { recursive: true });
mkdirSync(SERVER_CONFIG.storageRoot, { recursive: true });

export const uploadDigitalProductFile = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, SERVER_CONFIG.uploadDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10);
      cb(null, `${Date.now()}-${generateReference('FILE')}${ext}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});
