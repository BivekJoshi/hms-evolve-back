import app from './app.js';
import { env } from './config/env.js';
import prisma from './lib/prisma.js';

const STOP_WITHIN_MS = 10_000;

function fail(message, error) {
  console.error(message);
  if (error) console.error(error.message);
  process.exit(1);
}

async function start() {
  try {
    await prisma.$connect();
  } catch (error) {
    fail('Could not connect to PostgreSQL. Check DATABASE_URL in .env.', error);
  }

  const server = app.listen(env.port, env.host, (error) => {
    if (error?.code === 'EADDRINUSE') fail(`Port ${env.port} is already in use. Is the server running already?`);
    if (error) fail('The server could not start.', error);
    console.log(`Server running on http://localhost:${env.port} (${env.nodeEnv})`);
  });

  // Asked to stop: answer the requests already here, a payment for example, then leave.
  const stop = () => {
    setTimeout(() => process.exit(1), STOP_WITHIN_MS).unref();
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

start();
