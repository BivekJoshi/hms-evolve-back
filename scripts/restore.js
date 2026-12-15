import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../src/config/env.js';
import { pgEnv } from './pgEnv.js';

/**
 * npm run db:restore -- <backup folder> [database]
 *
 * Puts a backup into the database in DATABASE_URL, or another one on the same
 * server when its name is given, and the files into UPLOAD_DIR.
 * The database must be empty and existing files are kept, so this can't destroy
 * anything: to replace a damaged database, create a new one and name it.
 */

const [folder, database = pgEnv(env.databaseUrl).PGDATABASE] = process.argv.slice(2);
const options = { env: { ...pgEnv(env.databaseUrl), PGDATABASE: database }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] };

async function restore() {
  if (!folder) throw new Error('Say which backup: npm run db:restore -- backups/2026-12-15T09-00-00');
  if (path.resolve(folder).endsWith('.partial')) throw new Error('This backup was interrupted. Choose another.');
  const dump = path.resolve(folder, 'database.dump');
  await fs.access(dump).catch(() => {
    throw new Error(`There is no backup in ${path.resolve(folder)}`);
  });

  const tables = execFileSync('psql', ['-XtAc', "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"], options);
  if (Number(tables) !== 0) throw new Error(`The database ${database} is not empty. Create a new one and add its name after the folder.`);

  // The files first: if that fails the database is still empty, and this can be run again.
  const uploads = path.resolve(folder, 'uploads');
  if (await fs.access(uploads).then(() => true, () => false)) {
    await fs.cp(uploads, path.resolve(env.uploads.dir), { recursive: true, force: false });
  }
  // All of it or nothing.
  execFileSync(
    'pg_restore',
    ['--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction', `--dbname=${database}`, dump],
    options,
  );
  console.log(`Restored into ${database}. Once DATABASE_URL names it, run "npm run db:deploy" in case the app is newer than the backup.`);
}

try {
  await restore();
} catch (error) {
  console.error(`The database was not restored: ${error.message}`);
  process.exitCode = 1;
}
