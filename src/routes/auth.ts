import { HttpError, jwtSecret, maxMonitors } from "../env";
import { ACCESS_TTL_SECONDS, generateApiKey, hashPassword, issueRefreshToken, loadUser, needsRehash, rateLimitAuth, readCookie, refreshCookieHeader, revokeRefreshToken, rotateRefreshToken, signJwt, verifyPassword, REFRESH_COOKIE, REFRESH_TTL_MS } from "../auth";
import { newId, nowMs } from "../db";
import { json, obj, optString, reqString, type Ctx, type Handler } from "../http";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function issueSession(ctx: Ctx, userId: string) {
  const access = await signJwt({ sub: userId }, jwtSecret(ctx.env), ACCESS_TTL_SECONDS);
  const refresh = await issueRefreshToken(ctx.env, userId);
  return {
    access,
    headers: { "Set-Cookie": refreshCookieHeader(ctx.env, ctx.request, refresh, Math.floor(REFRESH_TTL_MS / 1000)) },
  };
}

export const register: Handler = async (ctx) => {
  rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const email = reqString(body, "email", 254).toLowerCase();
  const password = reqString(body, "password", 200);
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "Email inválido", "validation");
  if (password.length < 8) throw new HttpError(400, "Senha deve ter pelo menos 8 caracteres", "validation");

  const existing = await ctx.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) throw new HttpError(409, "Email já cadastrado", "conflict");

  const userId = newId();
  const apiKey = await generateApiKey();
  const passwordHash = await hashPassword(password, ctx.env);
  await ctx.env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, api_key_hash, api_key_prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(userId, email, passwordHash, apiKey.hash, apiKey.prefix, nowMs())
    .run();

  const session = await issueSession(ctx, userId);
  return json(
    { access_token: session.access, refresh_token_note: "refresh vai no cookie HttpOnly; use também o corpo em clientes API", api_key: apiKey.raw, user: { id: userId, email } },
    201,
    session.headers,
  );
};

export const login: Handler = async (ctx) => {
  rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const email = reqString(body, "email", 254).toLowerCase();
  const password = reqString(body, "password", 200);

  const user = await ctx.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<any>();
  const valid = user ? await verifyPassword(password, user.password_hash as string) : false;
  if (!user || !valid) throw new HttpError(401, "Credenciais inválidas", "invalid_credentials");

  if (needsRehash(user.password_hash as string, ctx.env)) {
    await ctx.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .bind(await hashPassword(password, ctx.env), user.id as string)
      .run();
  }

  const session = await issueSession(ctx, user.id as string);
  return json({ access_token: session.access, user: { id: user.id, email: user.email } }, 200, session.headers);
};

export const refresh: Handler = async (ctx) => {
  const body = (ctx.body && typeof ctx.body === "object" ? ctx.body : {}) as Record<string, unknown>;
  const raw = (typeof body.refresh_token === "string" ? body.refresh_token : null) ?? readCookie(ctx.request, REFRESH_COOKIE);
  if (!raw) throw new HttpError(401, "Refresh token ausente", "unauthenticated");

  const { userId, raw: newRaw } = await rotateRefreshToken(ctx.env, raw);
  const access = await signJwt({ sub: userId }, jwtSecret(ctx.env), ACCESS_TTL_SECONDS);
  return json({ access_token: access }, 200, {
    "Set-Cookie": refreshCookieHeader(ctx.env, ctx.request, newRaw, Math.floor(REFRESH_TTL_MS / 1000)),
  });
};

export const logout: Handler = async (ctx) => {
  const body = (ctx.body && typeof ctx.body === "object" ? ctx.body : {}) as Record<string, unknown>;
  const raw = (typeof body.refresh_token === "string" ? body.refresh_token : null) ?? readCookie(ctx.request, REFRESH_COOKIE);
  if (raw) await revokeRefreshToken(ctx.env, raw);
  return json({ ok: true }, 200, {
    "Set-Cookie": refreshCookieHeader(ctx.env, ctx.request, "", 0),
  });
};

export const me: Handler = async (ctx) => {
  const user = await loadUser(ctx.env, ctx.userId!);
  return json({
    id: user.id,
    email: user.email,
    created_at: new Date(user.created_at).toISOString(),
    api_key_prefix: user.api_key_prefix,
    has_api_key: !!user.api_key_hash,
  });
};

export const rotateApiKey: Handler = async (ctx) => {
  const apiKey = await generateApiKey();
  await ctx.env.DB.prepare("UPDATE users SET api_key_hash = ?, api_key_prefix = ? WHERE id = ?")
    .bind(apiKey.hash, apiKey.prefix, ctx.userId!)
    .run();
  return json({ api_key: apiKey.raw, api_key_prefix: apiKey.prefix, warning: "Guarde esta chave: ela não será exibida novamente (só o prefixo)." });
};

export const usage: Handler = async (ctx) => {
  const row = await ctx.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM monitors WHERE user_id = ?) AS monitors,
       (SELECT COUNT(*) FROM projects WHERE user_id = ?) AS projects,
       (SELECT COUNT(*) FROM checks WHERE user_id = ? AND checked_at >= ?) AS checks_24h,
       (SELECT COUNT(*) FROM incidents WHERE user_id = ? AND resolved = 0) AS open_incidents`,
  )
    .bind(ctx.userId, ctx.userId, ctx.userId, nowMs() - 24 * 60 * 60 * 1000, ctx.userId)
    .first<any>();
  return json({
    monitors: Number(row?.monitors ?? 0),
    monitors_limit: maxMonitors(ctx.env),
    projects: Number(row?.projects ?? 0),
    open_incidents: Number(row?.open_incidents ?? 0),
    checks_24h: Number(row?.checks_24h ?? 0),
  });
};
