import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Import this first in every test file. Points the app at a separate database,
 * the one in .env with "_test" added, so tests never touch real data.
 */
dotenv.config({ quiet: true });

const url = new URL(process.env.DATABASE_URL);
if (!url.pathname.endsWith('_test')) url.pathname += '_test';

process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'test';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.SMTP_HOST = ''; // emails are printed, never sent
process.env.UPLOAD_DIR = path.join(os.tmpdir(), 'hms-evolve-test-uploads');
