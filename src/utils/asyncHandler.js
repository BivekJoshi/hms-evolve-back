/**
 * Wrap an async route handler so any thrown error / rejected promise is
 * forwarded to Express's error middleware. No try/catch in every controller.
 */
export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
