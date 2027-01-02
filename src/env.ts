export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  JWT_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  ENVIRONMENT?: string;
  PASSWORD_PBKDF2_ITERATIONS?: string;
  CHECK_RETENTION_DAYS?: string;
  MAX_MONITORS_PER_USER?: string;
  CRON_SECRET?: string;
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  REQUIRE_EMAIL_VERIFICATION?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  ALLOWED_ORIGINS?: string;
  // Cloudflare Email Service binding (optional, see wrangler.toml). Typed loosely
  // on purpose: the binding only exists when configured, and code feature-checks it.
  EMAIL?: { send(message: unknown): Promise<void> };
}

export const MAX_MONITORS_DEFAULT = 50;
export const CHECKS_PER_RUN_CAP = 40; // stays under the free 50 subrequests/invocation
export const CHECK_CONCURRENCY = 5; // free plan: 6 simultaneous open connections

export function maxMonitors(env: Env): number {
  const n = Number(env.MAX_MONITORS_PER_USER ?? "");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : MAX_MONITORS_DEFAULT;
}

export function jwtSecret(env: Env): string {
  if (!env.JWT_SECRET) throw new HttpError(500, "JWT_SECRET não configurado no servidor");
  return env.JWT_SECRET;
}

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = "error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}
