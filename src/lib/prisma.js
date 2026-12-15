import { PrismaClient } from '@prisma/client';
import { env } from '../config/env.js';

/**
 * Times are stored as UTC without a zone, and PostgreSQL reads such a time in the
 * connection's own zone when a hand-written query compares it with a moment. On a
 * server set to Nepal time that is 5:45 off, so the connection is always UTC.
 */
function inUtc(databaseUrl) {
  const url = new URL(databaseUrl);
  url.searchParams.set('options', [url.searchParams.get('options'), '-c TimeZone=UTC'].filter(Boolean).join(' '));
  url.search = url.search.replaceAll('+', '%20'); // Prisma reads "+" as a plus, not a space
  return url.toString();
}

const prisma = new PrismaClient({
  datasourceUrl: inUtc(env.databaseUrl),
  log: env.isProd ? ['error'] : ['warn', 'error'],
});

export default prisma;
