import { ApiError } from '../utils/ApiError.js';
import { isId } from '../utils/readBody.js';

/**
 * Answer 404 for an id in the URL that can't be one ("abc", or too large for the
 * column) before it reaches the database. Use: `router.param('planId', idParam)`.
 */
export const idParam = (req, res, next, value) => next(isId(Number(value)) ? undefined : ApiError.notFound());
