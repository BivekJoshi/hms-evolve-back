import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../src/config/env.js';
import { sendMail } from '../src/lib/mailer.js';
import { OFFSET_MINUTES } from '../src/utils/localTime.js';
import { pgEnv } from './pgEnv.js';

/**
 * npm run db:backup
 *
 * Copies the database and the uploaded files to <BACKUP_DIR>/<date and time in Nepal>/
 * and deletes backups older than BACKUP_KEEP_DAYS. A folder still named ".partial"
 * was interrupted and can't be restored. `npm run db:restore` puts one back.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const BACKUP_NAME = /^(\d{4}-\d{2}-\d{2})T\d{2}-\d{2}-\d{2}(\.partial)?$/;

const exists = (target) => fs.access(target).then(() => true, () => false);

/** An uploaded file never changes, so one the last backup has is shared with it and takes no more space. */
async function copyUploads(from, to, lastBackup) {
  if (!(await exists(from))) return;
  const entries = await fs.readdir(from, { recursive: true, withFileTypes: true });
  for (const entry of entries.filter((item) => item.isFile())) {
    const source = path.join(entry.parentPath, entry.name);
    const name = path.relative(from, source);
    const target = path.join(to, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.link(path.join(lastBackup, 'uploads', name), target);
    } catch {
      await fs.copyFile(source, target); // not in the last backup, or a disk without links
    }
  }
}

async function backUp() {
  process.umask(0o077); // patients' data: readable only by whoever runs this
  const dir = path.resolve(env.backup.dir);
  await fs.mkdir(dir, { recursive: true });
  const earlier = (await fs.readdir(dir)).filter((name) => BACKUP_NAME.test(name)).sort();
  const last = earlier.findLast((name) => !name.endsWith('.partial'));

  const now = Date.now();
  const name = new Date(now + OFFSET_MINUTES * 60_000).toISOString().slice(0, 19).replaceAll(':', '-');
  const finished = path.join(dir, name);
  const working = `${finished}.partial`;
  await fs.mkdir(working);

  // The database first: every file it names was saved before it was.
  const dump = path.join(working, 'database.dump');
  execFileSync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--file=${dump}`], {
    env: pgEnv(env.databaseUrl),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await copyUploads(path.resolve(env.uploads.dir), path.join(working, 'uploads'), path.join(dir, last ?? ''));
  await fs.rename(working, finished);

  // Only now that there is a new one.
  const old = earlier.filter((item) => now - Date.parse(item.match(BACKUP_NAME)[1]) > env.backup.keepDays * DAY_MS);
  for (const item of old) await fs.rm(path.join(dir, item), { recursive: true });

  const { size } = await fs.stat(path.join(finished, 'database.dump'));
  console.log(`Backed up to ${finished} (database ${Math.ceil(size / 1024)} KB). Deleted ${old.length} old.`);
}

try {
  await backUp();
} catch (error) {
  console.error(`The backup failed: ${error.message}`);
  if (env.backup.alertEmail) {
    await sendMail({
      to: env.backup.alertEmail,
      subject: 'HMS Evolve: the backup failed',
      text: `The backup on the server did not finish, so there is no new copy of the data.\n\n${error.message}`,
    });
  }
  process.exitCode = 1;
}
process.exit();
