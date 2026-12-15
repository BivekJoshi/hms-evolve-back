import multer from 'multer';
import { env } from '../config/env.js';

/**
 * One file in memory, under the size limit. Held in memory so its type can be
 * checked from its bytes before anything touches the disk (lib/documentFile.js).
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.uploads.maxFileMb * 1024 * 1024, files: 1 },
});

export const receiveDocument = upload.single('file');
