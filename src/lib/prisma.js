import { PrismaClient } from '@prisma/client';
import { env } from '../config/env.js';

const prisma = new PrismaClient({
  log: env.isProd ? ['error'] : ['warn', 'error'],
});

export default prisma;
