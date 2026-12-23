/**
 * Application error carrying an HTTP status code. Throw these from anywhere;
 * the central error handler turns them into a JSON response.
 */
export class ApiError extends Error {
  constructor(statusCode, message, details) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.success = false;
    if (details) this.details = details;
    if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
  }

  static badRequest(message, details) {
    return new ApiError(400, message, details);
  }
  static unauthorized(message = 'Unauthorized', details) {
    return new ApiError(401, message, details);
  }
  static forbidden(message = 'Forbidden', details) {
    return new ApiError(403, message, details);
  }
  static notFound(message = 'Resource not found', details) {
    return new ApiError(404, message, details);
  }
  static conflict(message = 'Conflict', details) {
    return new ApiError(409, message, details);
  }
  static tooManyRequests(message = 'Too many attempts', details) {
    return new ApiError(429, message, details);
  }
}
