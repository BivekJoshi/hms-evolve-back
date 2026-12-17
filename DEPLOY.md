# Installing HMS Evolve

For the person setting up the server. Written for Ubuntu 24.04.

There are two kinds of installation, and the steps are the same except where marked:

- **Shared:** one online server for many hospitals. Each registers itself, sees only its own records, and gets an address of its own from its name: Star Hospital is at `star.hms.example.com`, with its web page, its sign-in and its work. The web page is online as soon as you approve the hospital.
- **Own server:** one hospital, online or on a computer in the building. Sign-up closes after that hospital. Its address opens the sign-in page, or the hospital's web page once its admin puts it online.

Caddy (the web server) answers browsers over https, shows the pages and passes `/api` to the app. The app and the database only talk to this machine.

## Before you start

- **Address.** Online: a domain name that points to the server. In the hospital: a name for this computer on your network, such as `hms.hospital.lan`.
- **Shared server: one more DNS record**, so that the hospitals' addresses lead here too: `*.hms.example.com`, pointing to the same server.
- **https is required.** Without it, browsers drop the sign-in cookie and nobody can sign in.
- **Programs.** Node.js 22 in `/usr/bin/node`, PostgreSQL 16 or newer, and [Caddy](https://caddyserver.com/docs/install).
- **Another disk for backups**, such as a second drive mounted at `/mnt/backup`.

## 1. Folders and user

```sh
sudo useradd --system --home-dir /srv/hms --shell /usr/sbin/nologin hms
sudo mkdir -p /srv/hms /var/lib/hms/uploads /mnt/backup/hms
sudo chown -R hms:hms /srv/hms /var/lib/hms /mnt/backup/hms
sudo chmod 755 /srv/hms
sudo chmod 700 /var/lib/hms /mnt/backup/hms
```

Copy `HMS-Backend` and `HMS-Frontend` into `/srv/hms`, owned by `hms`. Leave out `node_modules`, `.env`, `uploads` and `dist`.

## 2. Database

```sh
sudo -u postgres createuser --pwprompt hms
sudo -u postgres createdb --owner hms hms
```

## 3. Settings

Copy `.env.example` to `.env` in `HMS-Backend`, fill it in, then run `sudo chmod 600 .env`. For a real hospital these matter most:

| Setting | Value |
|---|---|
| `NODE_ENV` | `production` |
| `SINGLE_HOSPITAL` | `true` on a hospital's own server, `false` on the shared one |
| `CLIENT_URL` | The site's full address, starting with `https://` |
| `DATABASE_URL` | `postgresql://hms:PASSWORD@localhost:5432/hms?schema=public` |
| `JWT_SECRET` | A new one: `openssl rand -base64 48`. Keep a copy somewhere safe, apart from the backups: with another one, everyone who uses two-step sign-in has to set it up again |
| `UPLOAD_DIR` | `/var/lib/hms/uploads` |
| `BACKUP_DIR` | `/mnt/backup/hms` |
| `SMTP_…`, `MAIL_FROM` | Your email provider's settings. Without them, password reset links reach nobody. See the note below |
| `BACKUP_ALERT_EMAIL` | Who should hear when a backup fails |
| `SEED_SUPERADMIN_…` | The first platform admin, with a strong password |

**Email on a hospital's own server.** Anyone who manages that computer can read this file, the email password included. Don't use the shared server's password there. Create a separate app password, or better a separate address, for each hospital. Then one can be switched off without stopping email for the others.

## 4. App

```sh
cd /srv/hms/HMS-Backend
sudo -u hms npm ci --omit=dev
sudo -u hms npm run db:deploy
sudo -u hms npm run db:seed
sudo -u hms npm run mail:check -- you@example.com

cd /srv/hms/HMS-Frontend
sudo -u hms npm ci
# Own server only:
echo 'VITE_SINGLE_HOSPITAL=true' | sudo -u hms tee .env.production.local
# Shared server only, with your own address, as in CLIENT_URL but without https://:
echo 'VITE_SITE_DOMAIN=hms.example.com' | sudo -u hms tee .env.production.local
sudo -u hms npm run build

sudo cp /srv/hms/HMS-Backend/deploy/hms*.service /srv/hms/HMS-Backend/deploy/hms-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now hms hms-backup.timer
curl http://127.0.0.1:5000/api/health
```

The last command should answer `"status":"ok"`. If not: `sudo journalctl -u hms -n 50`.

After `db:seed`, delete `SEED_SUPERADMIN_PASSWORD` from `.env`.

## 5. Web server

Put your address in `deploy/Caddyfile`. On a shared server, also remove the `#` where the file says so. Then:

```sh
sudo cp /srv/hms/HMS-Backend/deploy/Caddyfile /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

**Online:** Caddy gets the https certificate itself. Ports 80 and 443 must be open. Keep 5000 and 5432 closed to the outside.

**Shared server:** a hospital's address gets its certificate the first time someone opens it, which takes a few seconds. Caddy asks the app first, so only the addresses of registered hospitals get one. Let's Encrypt gives at most 50 a week for one domain.

**In the hospital:** remove the `#` before `tls internal` in the Caddyfile. Then, on every computer that will use the app, install this file from the server as a trusted root certificate: `/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt`. Until then the browser shows a warning.

## 6. First hospital

1. Sign in as the platform admin, open **Plans** and add at least one. A hospital can't finish its verification without a plan.
2. Sign out. Register the hospital at `/signup`, with its admin's email and a password.
3. You are now at the hospital's own address, on a shared server. As the hospital's admin, fill in the verification, upload the documents, choose the plan and submit.
4. Sign in as the platform admin again, open **Verifications** and approve it.

Do this right after installing. On an own server, the first hospital to register is the only one.

Then ask for a password reset to see that email arrives, make a backup, and practise restoring it, as below.

## Backups

A backup is made every night at 2:00, and kept for `BACKUP_KEEP_DAYS` days. Make one now with:

```sh
sudo systemctl start hms-backup
sudo journalctl -u hms-backup -n 5
```

- Backups hold patients' records and are **not encrypted**. Keep the disk locked away, or encrypt it.
- A second disk in the same building doesn't help after a fire or theft. Copy the newest folder somewhere else regularly.
- Keep a copy of `.env` in a safe place. Backups don't include it.

### Restoring

Restoring only works into an empty database, so it can't overwrite anything. Practise it every few months, because a backup nobody has restored may not work:

```sh
sudo -u postgres createdb --owner hms hms_restored
cd /srv/hms/HMS-Backend
sudo -u hms env UPLOAD_DIR=/var/lib/hms/uploads-restored npm run db:restore -- /mnt/backup/hms/2026-12-15T02-00-00 hms_restored
```

After a real loss, put the new database and uploads folder in `.env`, run `npm run db:deploy`, and restart the app. Everything entered after that backup is gone.

## New versions

```sh
sudo systemctl start hms-backup                  # a backup first
# copy the new code over the old one, keeping .env
cd /srv/hms/HMS-Backend && sudo -u hms npm ci --omit=dev && sudo -u hms npm run db:deploy
cd /srv/hms/HMS-Frontend && sudo -u hms npm ci && sudo -u hms npm run build
sudo systemctl restart hms
```

The app finishes the requests it is working on before it stops. Staff should reload their page afterwards.
