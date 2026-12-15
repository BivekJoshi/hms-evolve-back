import { Prisma } from '@prisma/client';
import multer from 'multer';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

/** 404 handler for unmatched routes. */
export const notFound = (req, res, next) => {
  next(ApiError.notFound(`Not Found - ${req.originalUrl}`));
};

/**
 * Central error handler. Turns thrown errors, including known Prisma errors,
 * into a consistent `{ success: false, message }` JSON response.
 */
// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || err.status || 500;
  let message = err.message || 'Internal Server Error';
  const details = err.details && typeof err.details === 'object' ? err.details : {};

  if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Request body is not valid JSON';
  } else if (err instanceof multer.MulterError) {
    statusCode = 400;
    message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `The file is larger than ${env.uploads.maxFileMb} MB. Upload a smaller file.`
        : 'Upload one file at a time, in the "file" field';
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    switch (err.code) {
      case 'P2002': {
        const target = err.meta?.target;
        const fields = (Array.isArray(target) ? target : [target]).filter(Boolean).join(', ');
        statusCode = 409;
        message = fields ? `A record with this ${fields} already exists` : 'This record already exists';
        break;
      }
      case 'P2025':
        statusCode = 404;
        message = 'Resource not found';
        break;
      default:
        statusCode = 400;
    }
  } else if (err instanceof Prisma.PrismaClientValidationError) {
    statusCode = 400;
    message = 'Invalid data provided';
  }

  if (statusCode >= 500) {
    console.error(err);
    if (env.isProd) message = 'Internal Server Error';
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...details,
    ...(env.isProd ? {} : { stack: err.stack }),
  });
};
