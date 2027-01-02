import { HttpError, jwtSecret, type Env } from "./env";
import { newId, nowMs, type UserRow } from "./db";
import { clientIp, type Ctx } from "./http";

// ---------- encoding helpers ----------
const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(str: string): Uint8Array {
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

// ---------- password hashing (PBKDF2-SHA256, iterations stored per hash) ----------
export function defaultIterations(env: Env): number {
  const n = Number(env.PASSWORD_PBKDF2_ITERATIONS ?? "");
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : 100_000;
}

export async function hashPassword(password: string, env: Env): Promise<string> {
  const iterations = defaultIterations(env);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return `pbkdf2$${iterations}$${b64urlEncode(salt)}$${b64urlEncode(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const [scheme, iterStr, saltB64, hashB64] = stored.split("$");
    if (scheme !== "pbkdf2" || !iterStr || !saltB64 || !hashB64) return false;
    const iterations = Number(iterStr);
    const salt = b64urlDecode(saltB64);
    const expected = b64urlDecode(hashB64);
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
    return timingSafeEqual(new Uint8Array(bits), expected);
  } catch {
    return false;
  }
}

export function needsRehash(stored: string, env: Env): boolean {
  const iter = Number(stored.split("$")[1] ?? 0);
  return !Number.isFinite(iter) || iter < defaultIterations(env);
}

// ---------- JWT (HS256) ----------
const ACCESS_TTL_SECONDS = 15 * 60;

export async function signJwt(payload: Record<string, unknown>, secret: string, ttlSeconds: number): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64urlEncode(enc.encode(JSON.stringify({ ...payload, iat: now, exp: now + ttlSeconds })));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64urlEncode(new Uint8Array(sig))}`;
}

export async function verifyJwt(token: string, secret: string): Promise<Record<string, unknown> | null> {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts as [string, string, string];
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("HMAC", key, b64urlDecode(sig), enc.encode(`${header}.${body}`));
    if (!ok) return null;
    const payload = JSON.parse(dec.decode(b64urlDecode(body))) as Record<string, unknown>;
    if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---------- refresh tokens (opaque, hashed at rest, rotating) ----------
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const REFRESH_COOKIE = "pt_refresh";

export async function issueRefreshToken(env: Env, userId: string): Promise<string> {
  const raw = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await sha256Hex(raw);
  const now = nowMs();
  await env.DB.prepare(
    "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(newId(), userId, hash, now + REFRESH_TTL_MS, now)
    .run();
  return raw;
}

export function refreshCookieHeader(env: Env, request: Request, rawToken: string, maxAgeSeconds: number): string {
  const hostname = new URL(request.url).hostname;
  const secure = request.url.startsWith("https:") || hostname === "localhost" || hostname === "127.0.0.1";
  void env;
  return [
    `${REFRESH_COOKIE}=${rawToken}`,
    "Path=/api/v1/auth",
    "HttpOnly",
    "SameSite=Strict",
    maxAgeSeconds > 0 ? `Max-Age=${maxAgeSeconds}` : "Max-Age=0",
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

// Rotate: returns new raw token or throws. Reuse of a revoked token revokes all user tokens.
export async function rotateRefreshToken(env: Env, rawToken: string): Promise<{ userId: string; raw: string }> {
  const hash = await sha256Hex(rawToken);
  const row = await env.DB.prepare("SELECT * FROM refresh_tokens WHERE token_hash = ?")
    .bind(hash)
    .first<{ user_id: string; expires_at: number; revoked_at: number | null }>();
  if (!row) throw new HttpError(401, "Refresh token inválido", "invalid_refresh_token");
  const now = nowMs();
  if (row.revoked_at !== null) {
    // Token reuse after rotation => possible theft. Kill every session of the user.
    await env.DB.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
      .bind(now, row.user_id)
      .run();
    throw new HttpError(401, "Refresh token reutilizado; sessões encerradas", "refresh_token_reuse");
  }
  if (row.expires_at < now) throw new HttpError(401, "Refresh token expirado", "invalid_refresh_token");
  await env.DB.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ?").bind(now, hash).run();
  const raw = await issueRefreshToken(env, row.user_id);
  return { userId: row.user_id, raw };
}

export async function revokeRefreshToken(env: Env, rawToken: string): Promise<void> {
  const hash = await sha256Hex(rawToken);
  await env.DB.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL")
    .bind(nowMs(), hash)
    .run();
}

// ---------- password reset (opaque token, hashed at rest, single use, 1h TTL) ----------
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

export async function issuePasswordReset(env: Env, userId: string): Promise<string> {
  const raw = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const now = nowMs();
  // Invalidate any previous pending tokens for this user.
  await env.DB.prepare("UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL")
    .bind(now, userId)
    .run();
  await env.DB.prepare(
    "INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(newId(), userId, await sha256Hex(raw), now + PASSWORD_RESET_TTL_MS, now)
    .run();
  return raw;
}

/** Consome o token (marca used_at) e retorna o userId; lança se inválido/expirado/usado. */
export async function consumePasswordReset(env: Env, rawToken: string): Promise<string> {
  const hash = await sha256Hex(rawToken);
  const row = await env.DB.prepare("SELECT * FROM password_resets WHERE token_hash = ?")
    .bind(hash)
    .first<{ user_id: string; expires_at: number; used_at: number | null }>();
  if (!row || row.used_at !== null) throw new HttpError(401, "Token de redefinição inválido", "invalid_token");
  const now = nowMs();
  if (row.expires_at < now) throw new HttpError(401, "Token de redefinição expirado", "invalid_token");
  await env.DB.prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ?").bind(now, hash).run();
  return row.user_id;
}

// ---------- email verification (opaque token, hashed at rest, 7d TTL) ----------
export const EMAIL_VERIFICATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Issues (replacing any pending) verification token; returns the raw token. */
export async function issueEmailVerification(env: Env, userId: string): Promise<string> {
  const raw = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const now = nowMs();
  await env.DB.prepare(
    `INSERT INTO email_verifications (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at, created_at = excluded.created_at`,
  )
    .bind(userId, await sha256Hex(raw), now + EMAIL_VERIFICATION_TTL_MS, now)
    .run();
  return raw;
}

/** Consumes the token and marks the user verified; throws if invalid/expired. */
export async function consumeEmailVerification(env: Env, rawToken: string): Promise<string> {
  const hash = await sha256Hex(rawToken);
  const row = await env.DB.prepare("SELECT user_id, expires_at FROM email_verifications WHERE token_hash = ?")
    .bind(hash)
    .first<{ user_id: string; expires_at: number }>();
  if (!row) throw new HttpError(401, "Token de confirmação inválido", "invalid_token");
  const now = nowMs();
  if (row.expires_at < now) {
    await env.DB.prepare("DELETE FROM email_verifications WHERE user_id = ?").bind(row.user_id).run();
    throw new HttpError(401, "Token de confirmação expirado. Peça um novo em Configurações.", "invalid_token");
  }
  await env.DB.prepare("UPDATE users SET email_verified_at = ? WHERE id = ?").bind(now, row.user_id).run();
  await env.DB.prepare("DELETE FROM email_verifications WHERE user_id = ?").bind(row.user_id).run();
  return row.user_id;
}

// ---------- TOTP secret at rest (AES-GCM, key derived from JWT_SECRET) ----------
async function totpKey(env: Env): Promise<CryptoKey> {
  const material = await crypto.subtle.digest("SHA-256", enc.encode(`Pingtron/TOTP/v1:${jwtSecret(env)}`));
  return crypto.subtle.importKey("raw", material, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptTotpSecret(env: Env, secretBase32: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await totpKey(env), enc.encode(secretBase32));
  return `v1.${b64urlEncode(iv)}.${b64urlEncode(new Uint8Array(ct))}`;
}

export async function decryptTotpSecret(env: Env, stored: string): Promise<string> {
  const [version, ivB64, ctB64] = stored.split(".");
  if (version !== "v1" || !ivB64 || !ctB64) throw new Error("segredo TOTP inválido");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64urlDecode(ivB64) as BufferSource }, await totpKey(env), b64urlDecode(ctB64) as BufferSource);
  return dec.decode(pt);
}

// ---------- email change (token sent to the NEW address, 24h TTL) ----------
export const EMAIL_CHANGE_TTL_MS = 24 * 60 * 60 * 1000;

export async function issueEmailChange(env: Env, userId: string, newEmail: string): Promise<string> {
  const raw = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const now = nowMs();
  await env.DB.prepare(
    `INSERT INTO email_changes (user_id, new_email, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET new_email = excluded.new_email, token_hash = excluded.token_hash,
       expires_at = excluded.expires_at, created_at = excluded.created_at`,
  )
    .bind(userId, newEmail, await sha256Hex(raw), now + EMAIL_CHANGE_TTL_MS, now)
    .run();
  return raw;
}

/** Consumes a change token and returns {userId, newEmail}; throws if invalid/expired.
 *  Does NOT apply the change — the caller checks uniqueness first. */
export async function consumeEmailChange(env: Env, rawToken: string): Promise<{ userId: string; newEmail: string }> {
  const hash = await sha256Hex(rawToken);
  const row = await env.DB.prepare("SELECT user_id, new_email, expires_at FROM email_changes WHERE token_hash = ?")
    .bind(hash)
    .first<{ user_id: string; new_email: string; expires_at: number }>();
  if (!row) throw new HttpError(401, "Token de troca de email inválido", "invalid_token");
  if (row.expires_at < nowMs()) {
    await env.DB.prepare("DELETE FROM email_changes WHERE user_id = ?").bind(row.user_id).run();
    throw new HttpError(401, "Token de troca de email expirado. Peça um novo em Configurações.", "invalid_token");
  }
  await env.DB.prepare("DELETE FROM email_changes WHERE user_id = ?").bind(row.user_id).run();
  return { userId: row.user_id, newEmail: row.new_email };
}

/** Invalida access tokens já emitidos (incrementa token_version). */
export async function bumpTokenVersion(env: Env, userId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT token_version FROM users WHERE id = ?")
    .bind(userId)
    .first<{ token_version: number | null }>();
  const next = Number(row?.token_version ?? 0) + 1;
  await env.DB.prepare("UPDATE users SET token_version = ? WHERE id = ?").bind(next, userId).run();
  return next;
}

/** Revoga todas as sessões (refresh tokens) do usuário. */
export async function revokeAllRefreshTokens(env: Env, userId: string): Promise<void> {
  await env.DB.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
    .bind(nowMs(), userId)
    .run();
}

// ---------- API keys (personal, for external integrations) ----------
export async function generateApiKey(): Promise<{ raw: string; hash: string; prefix: string }> {
  const raw = `ptk_${b64urlEncode(crypto.getRandomValues(new Uint8Array(32)))}`;
  return { raw, hash: await sha256Hex(raw), prefix: raw.slice(0, 12) };
}

// ---------- authentication middleware ----------
export async function authenticate(ctx: Ctx): Promise<string> {
  const header = ctx.request.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new HttpError(401, "Não autenticado", "unauthenticated");

  if (token.startsWith("ptk_")) {
    const hash = await sha256Hex(token);
    const user = await ctx.env.DB.prepare("SELECT id FROM users WHERE api_key_hash = ?")
      .bind(hash)
      .first<{ id: string }>();
    if (!user) throw new HttpError(401, "API key inválida", "unauthenticated");
    return user.id;
  }

  const payload = await verifyJwt(token, jwtSecret(ctx.env));
  const sub = payload?.sub;
  if (!payload || typeof sub !== "string") throw new HttpError(401, "Token inválido ou expirado", "unauthenticated");
  // Tokens emitidos antes de uma troca/reset de senha têm token_version menor.
  const user = await ctx.env.DB.prepare("SELECT token_version FROM users WHERE id = ?")
    .bind(sub)
    .first<{ token_version: number | null }>();
  if (!user) throw new HttpError(401, "Token inválido ou expirado", "unauthenticated");
  const payloadVersion = typeof payload.tv === "number" ? payload.tv : 0;
  if (payloadVersion !== Number(user.token_version ?? 0)) {
    throw new HttpError(401, "Sessão encerrada. Entre novamente.", "unauthenticated");
  }
  return sub;
}

export async function loadUser(env: Env, userId: string): Promise<UserRow> {
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first<UserRow>();
  if (!user) throw new HttpError(401, "Usuário não encontrado", "unauthenticated");
  return user;
}

// ---------- persistent (D1) rate limiter for auth endpoints ----------
// Previous in-isolate Map reset whenever the isolate was recycled, making
// the limit effectively per-PoP-per-isolate. D1 survives across isolates;
// rows are pruned hourly by runCleanup. Fail-open on DB errors (locking
// everyone out on a transient D1 blip would be worse than a missed limit).
export async function rateLimitAuth(ctx: Ctx): Promise<void> {
  const now = Date.now();
  try {
    const path = new URL(ctx.request.url).pathname;
    const key = await sha256Hex(`${clientIp(ctx.request)}:${path}`);
    const row = await ctx.env.DB.prepare("SELECT count, window_start FROM auth_rate_limits WHERE key = ?")
      .bind(key)
      .first<{ count: number; window_start: number }>();
    if (!row || now - row.window_start > 60_000) {
      await ctx.env.DB.prepare(
        `INSERT INTO auth_rate_limits (key, count, window_start) VALUES (?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET count = 1, window_start = excluded.window_start`,
      )
        .bind(key, now)
        .run();
      return;
    }
    const count = Number(row.count) + 1;
    await ctx.env.DB.prepare("UPDATE auth_rate_limits SET count = ? WHERE key = ?").bind(count, key).run();
    if (count > 20) throw new HttpError(429, "Muitas tentativas. Tente novamente em instantes.", "rate_limited");
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error("rate limiter falhou (fail-open)", err);
  }
}

export { ACCESS_TTL_SECONDS };
