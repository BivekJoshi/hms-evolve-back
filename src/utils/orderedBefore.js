import { ApiError } from './ApiError.js';
import { sayDay } from './localTime.js';

/** What was ordered before and isn't done, of a test or an examination. */
export const beforeSelect = { name: true, order: { select: { status: true, createdAt: true, orderedBy: { select: { name: true } } } } };

/** Each in a few words. `stands` puts the status of an order into words. */
export const sayBefore = (rows, stands) => rows.map(({ name, order }) => `${name} (${order.orderedBy.name}, ${sayDay(order.createdAt)}, ${stands[order.status]})`);

/**
 * Ordering it again is mostly a second click, but not always: a second blood culture,
 * tomorrow's chest X-ray, one that was never paid for. So it is refused once, and done
 * when they say so (saidAnyway). `each` is from sayBefore().
 */
export function orderedBefore(each) {
  return ApiError.conflict(`Already ordered for this patient: ${each.join(', ')}.`, { code: 'ALREADY_ORDERED' });
}
