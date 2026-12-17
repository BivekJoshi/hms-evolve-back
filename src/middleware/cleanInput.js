import express from 'express';
import { ApiError } from '../utils/ApiError.js';

/**
 * Text pasted from other programs can hold a character nobody sees: a NUL, or half of an
 * emoji. The database refuses to store it, so it is left out and the rest is saved.
 */
const cleanText = (value) => (typeof value === 'string' ? value.replaceAll('\0', '').toWellFormed() : value);

/** Reads a JSON body. */
export const readJson = express.json({ limit: '1mb', reviver: (key, value) => cleanText(value) });

/** The words that came with a file (middleware/upload.js), and its name. */
export function cleanForm(req) {
  for (const [field, value] of Object.entries(req.body ?? {})) req.body[field] = cleanText(value);
  if (req.file) req.file.originalname = cleanText(req.file.originalname);
}

/** Nobody means an address with a NUL in it. And every handler finds a body, if only an empty one. */
export function checkRequest(req, res, next) {
  if (req.url.includes('%00')) return next(ApiError.notFound());
  req.body ??= {};
  next();
}
