import app from './app.js';
import { env } from './config/env.js';
import prisma from './lib/prisma.js';

async function start() {
  try {
    await prisma.$connect();
  } catch (error) {
    console.error('Could not connect to PostgreSQL. Check DATABASE_URL in .env.');
    console.error(error.message);
    process.exit(1);
  }

  app.listen(env.port, () => {
    console.log(`Server running on http://localhost:${env.port} (${env.nodeEnv})`);
  });
}

start();
