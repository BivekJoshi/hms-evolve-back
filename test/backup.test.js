import './env.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pgEnv } from '../scripts/pgEnv.js';
import { newHospital, newPatient, startApp, stopApp } from './helpers.js';

const url = new URL(process.env.DATABASE_URL);
url.pathname = url.pathname.replace(/_test$/, '_restore_test');
const RESTORED_URL = url.toString();

let folder;

const sql = (databaseUrl, text) =>
  execFileSync('psql', ['-XtAq', '-v', 'ON_ERROR_STOP=1', '-c', text], { env: pgEnv(databaseUrl), encoding: 'utf8', stdio: 'pipe' }).trim();

/** One of the commands, run the way a person runs it. */
function run(script, args = [], vars = {}) {
  const { status, stdout, stderr } = spawnSync('node', [`scripts/${script}.js`, ...args], {
    encoding: 'utf8',
    env: { ...process.env, BACKUP_DIR: path.join(folder, 'backups'), UPLOAD_DIR: path.join(folder, 'uploads'), ...vars },
  });
  return { status, output: stdout + stderr };
}

const backups = async () => (await fs.readdir(path.join(folder, 'backups'))).sort();

/** Every table with how many rows it has. */
const rowCounts = (databaseUrl) =>
  sql(databaseUrl, `SELECT relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I', relname), false, true, '')))[1]
    FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace ORDER BY relname`);

const dropRestored = () => sql(process.env.DATABASE_URL, `DROP DATABASE IF EXISTS "${url.pathname.slice(1)}"`);

before(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'hms-backup-'));
  dropRestored();
  await startApp();
});
after(async () => {
  dropRestored();
  await fs.rm(folder, { recursive: true });
  await stopApp();
});

test('a backup brings back every record, file and database rule, and never overwrites anything', async () => {
  const { admin } = await newHospital();
  const patient = await newPatient(admin, { name: 'Sita Rai' });
  const paid = await admin.post(`/hospital/deposits/${patient.id}`, { treatment: 500, method: 'CASH', requestKey: crypto.randomUUID() });
  assert.equal(paid.status, 201, paid.message);
  await fs.mkdir(path.join(folder, 'uploads/kyb/1'), { recursive: true });
  await fs.writeFile(path.join(folder, 'uploads/kyb/1/card.png'), 'a card');

  const made = run('backup');
  assert.equal(made.status, 0, made.output);
  const [name] = await backups();
  const backup = path.join(folder, 'backups', name);
  assert.equal((await fs.stat(backup)).mode & 0o077, 0, 'nobody else on the machine can read it');

  const full = run('restore', [backup]);
  assert.equal(full.status, 1);
  assert.match(full.output, /not empty/);

  sql(process.env.DATABASE_URL, `CREATE DATABASE "${url.pathname.slice(1)}"`);
  const elsewhere = { UPLOAD_DIR: path.join(folder, 'restored') };
  const restored = run('restore', [backup, url.pathname.slice(1)], elsewhere);
  assert.equal(restored.status, 0, restored.output);
  assert.equal(rowCounts(RESTORED_URL), rowCounts(process.env.DATABASE_URL));
  assert.equal(sql(RESTORED_URL, 'SELECT name FROM patients'), 'Sita Rai');
  assert.equal(await fs.readFile(path.join(folder, 'restored/kyb/1/card.png'), 'utf8'), 'a card');
  assert.throws(() => sql(RESTORED_URL, 'UPDATE deposit_entries SET amount = 1'), 'deposits still can\'t be altered');

  assert.equal(run('restore', [path.join(folder, 'missing')], elsewhere).status, 1);
});

test('old backups go only after a new one is made, and unchanged files are shared', async () => {
  const dir = path.join(folder, 'backups');
  const [last] = await backups();
  await fs.mkdir(path.join(dir, '2020-01-01T01-00-00'));
  await fs.mkdir(path.join(dir, '2020-01-02T01-00-00.partial'));
  await fs.mkdir(path.join(dir, 'someone-elses-folder'));

  const failed = run('backup', [], { DATABASE_URL: RESTORED_URL.replace('_restore_test', '_nowhere') });
  assert.equal(failed.status, 1);
  assert.match(failed.output, /The backup failed/);
  assert.ok((await backups()).includes('2020-01-01T01-00-00'), 'a failed backup deletes nothing');

  await new Promise((resolve) => setTimeout(resolve, 1000)); // names go down to the second
  assert.equal(run('backup').status, 0);
  const names = await backups();
  assert.ok(!names.some((name) => name.startsWith('2020')));
  assert.ok(names.includes('someone-elses-folder'));
  const newest = names.findLast((name) => /^\d/.test(name) && !name.endsWith('.partial'));
  assert.notEqual(newest, last);
  const [first, second] = await Promise.all([last, newest].map((name) => fs.stat(path.join(dir, name, 'uploads/kyb/1/card.png'))));
  assert.equal(first.ino, second.ino);
});

test('the app does not start in production without the site\'s address, and says when its port is taken', async () => {
  const start = (vars) =>
    spawnSync('node', ['src/server.js'], { encoding: 'utf8', timeout: 8000, env: { ...process.env, JWT_SECRET: 'x'.repeat(40), ...vars } });
  assert.match(start({ NODE_ENV: 'production', CLIENT_URL: 'http://hospital.example' }).stderr, /CLIENT_URL must be/);

  const taken = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => taken.once('listening', resolve));
  const { status, stderr, stdout } = start({ HOST: '127.0.0.1', PORT: String(taken.address().port) });
  taken.close();
  assert.equal(status, 1);
  assert.match(stderr, /already in use/);
  assert.doesNotMatch(stdout, /Server running/);
});
