import { Prisma } from '@prisma/client';
import multer from 'multer';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

/** 404 handler for unmatched routes. */
export const notFound = (req, res, next) => {
  next(ApiError.notFound(`Not Found - ${req.originalUrl}`));
};

/**
 * The status and message for an error we expect, or null for anything else.
 * Only messages written for the user come from here: ours, and those Express
 * marks with `expose`.
 */
function describeExpected(err) {
  if (err.type === 'entity.parse.failed') return [400, 'Request body is not valid JSON'];
  if (err instanceof ApiError || err.expose === true) return [err.statusCode || err.status || 500, err.message];

  if (err instanceof multer.MulterError) {
    return err.code === 'LIMIT_FILE_SIZE'
      ? [400, `The file is larger than ${env.uploads.maxFileMb} MB. Upload a smaller file.`]
      : [400, 'Upload one file at a time, in the "file" field'];
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      const target = err.meta?.target;
      const fields = (Array.isArray(target) ? target : [target]).filter(Boolean).join(', ');
      return [409, fields ? `A record with this ${fields} already exists` : 'This record already exists'];
    }
    if (err.code === 'P2003') return [409, 'This is still linked to other records'];
    if (err.code === 'P2025') return [404, 'Resource not found'];
  }
  return null;
}

/**
 * The answer for an error nobody planned for. Its own message may hold file
 * paths or database details, so it goes to the log and never to the client.
 */
function describeUnexpected(err) {
  if (err instanceof Prisma.PrismaClientValidationError) return [400, 'Invalid data provided'];
  const status = err.statusCode || err.status || 500;
  if (status === 404) return [404, 'Not found'];
  return status < 500 ? [status, 'This request could not be processed'] : [500, 'Internal Server Error'];
}

/** Central error handler: every error leaves as `{ success: false, message, code? }`. */
// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, req, res, next) => {
  const expected = describeExpected(err);
  if (!expected) console.error(err);

  const [statusCode, message] = expected ?? describeUnexpected(err);
  res.status(statusCode).json({
    success: false,
    message,
    ...(err instanceof ApiError ? err.details : {}),
    ...(env.isDev && !expected ? { stack: err.stack } : {}),
  });
};
