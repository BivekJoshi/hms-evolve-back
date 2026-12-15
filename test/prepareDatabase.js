import './env.js';
import { execFileSync } from 'node:child_process';

/** Create the test database if needed and bring it up to the latest migration. */
execFileSync('npx', ['--no-install', 'prisma', 'migrate', 'deploy'], { stdio: ['ignore', 'ignore', 'inherit'] });
