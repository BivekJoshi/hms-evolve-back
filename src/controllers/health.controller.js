import prisma from '../lib/prisma.js';
import { asyncHandler } from '../utils/asyncHandler.js';

/** GET /api/health: for whatever watches the server. Fails when the database can't be reached. */
export const getHealth = asyncHandler(async (req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
