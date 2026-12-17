import multer from 'multer';
import { env } from '../config/env.js';
import { cleanForm } from './cleanInput.js';

/**
 * One file in memory, under the size limit. Held in memory so its type can be
 * checked from its bytes before anything touches the disk (lib/documentFile.js).
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.uploads.maxFileMb * 1024 * 1024, files: 1 },
  defParamCharset: 'utf8', // as browsers send a file's name: otherwise a Nepali one arrives as "à¤¦à¤°"
});

const receiveFile = upload.single('file');

export const receiveDocument = (req, res, next) =>
  receiveFile(req, res, (error) => {
    if (!error) cleanForm(req);
    next(error);
  });
