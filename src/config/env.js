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

export const env = {
  nodeEnv,
  isProd,
  isDev: !isProd,
  port: Number(process.env.PORT) || 5000,
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  databaseUrl: process.env.DATABASE_URL,
  auth: {
    jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-do-not-use-in-production',
    expiresDays: Number(process.env.JWT_EXPIRES_DAYS) || 7,
    cookieName: 'hms_token',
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
