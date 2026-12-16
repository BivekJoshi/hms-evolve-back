# HMS Evolve: backend

Express, Prisma and PostgreSQL. The pages are in `HMS-Frontend`.

## Start on your own computer

1. `npm ci`
2. Copy `.env.example` to `.env` and fill it in.
3. `npm run db:deploy` creates the tables.
4. `npm run db:seed` creates the first platform admin, from `SEED_SUPERADMIN_*`.
5. `npm run dev`

## Commands

| Command | What it does |
|---|---|
| `npm test` | Runs the tests on a separate database: the name in `DATABASE_URL` with `_test` added |
| `npm run db:deploy` | Applies new database changes |
| `npm run db:backup` | Copies the database and uploaded files to `BACKUP_DIR` |
| `npm run db:restore -- <folder> <database>` | Puts a backup into a new, empty database |
| `npm run mail:check -- you@example.com` | Sends a test email |
| `npm run two-step:off -- you@example.com` | Turns two-step sign-in off for an admin who lost their phone and recovery codes |

To install it for a hospital, see [DEPLOY.md](DEPLOY.md).
