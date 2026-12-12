const DEV_JWT_SECRET = 'dev-goldygoals-secret-change-in-production-min-32-chars';

function parseCorsOrigin(raw: string | undefined): boolean | string[] {
  if (!raw || raw === 'true' || raw === '*') return true;
  if (raw === 'false') return false;
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  dbPath: process.env.DB_PATH ?? './goldygoals.db',
  uploadsDir: process.env.UPLOADS_DIR ?? './uploads',
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES ?? 2 * 1024 * 1024),
  jwtSecret: process.env.JWT_SECRET ?? DEV_JWT_SECRET,
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL ?? '15m',
  refreshTokenDays: Number(process.env.REFRESH_TOKEN_DAYS ?? 30),
  adminEmail: process.env.ADMIN_EMAIL ?? 'admin@goldygoals.local',
  adminPassword: process.env.ADMIN_PASSWORD ?? 'Admin1234!',
  adminName: process.env.ADMIN_NAME ?? 'Platform Admin',
  corsOrigin: parseCorsOrigin(process.env.CORS_ORIGIN),
  trustProxy: process.env.TRUST_PROXY === 'true',
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 30),
};

export function validateProductionConfig(): void {
  if (config.nodeEnv === 'production') {
    if (config.jwtSecret === DEV_JWT_SECRET || config.jwtSecret.length < 32) {
      throw new Error('JWT_SECRET must be set to a strong secret (>= 32 characters) in production');
    }
  }
}
