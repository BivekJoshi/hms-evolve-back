import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
}

// A production deploy must never sign sessions with a guessable key.
if (isProd && (process.env.JWT_SECRET || '').length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production.');
}

/** `https://app.example.com/` -> `https://app.example.com`: exactly what browsers send as Origin. */
const clientUrl = new URL(process.env.CLIENT_URL || 'http://localhost:5173').origin;

export const env = {
  nodeEnv,
  isProd,
  isDev: !isProd,
  port: Number(process.env.PORT) || 5000,
  clientUrl,
  // How many reverse proxies (nginx, a load balancer) sit in front of the app.
  // Wrong, and every visitor seems to come from the proxy's own address.
  trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? (isProd ? 1 : 0)),
  databaseUrl: process.env.DATABASE_URL,
  auth: {
    jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-do-not-use-in-production',
    expiresDays: Number(process.env.JWT_EXPIRES_DAYS) || 7,
    cookieName: 'hms_token',
  },
  // Outgoing email. Without SMTP_HOST nothing is sent (lib/mailer.js).
  mail: {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
  },
  uploads: {
    dir: process.env.UPLOAD_DIR || 'uploads',
    maxFileMb: Number(process.env.UPLOAD_MAX_FILE_MB) || 5,
  },
  seed: {
    superAdminEmail: process.env.SEED_SUPERADMIN_EMAIL,
    superAdminPassword: process.env.SEED_SUPERADMIN_PASSWORD,
    superAdminName: process.env.SEED_SUPERADMIN_NAME || 'Platform Admin',
  },
};

export default env;
