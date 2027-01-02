import { HttpError, jwtSecret } from "../env";
import {
  ACCESS_TTL_SECONDS,
  generateApiKey,
  hashPassword,
  issueRefreshToken,
  loadUser,
  rateLimitAuth,
  refreshCookieHeader,
  signJwt,
  verifyJwt,
  REFRESH_TTL_MS,
} from "../auth";
import { newId, nowMs, iso } from "../db";
import { json, obj, reqString, type Handler } from "../http";
import { exchangeCode, fetchProfile, oauthConfig, type OAuthProvider } from "../oauth";

function parseProvider(raw: string): OAuthProvider {
  if (raw !== "google" && raw !== "github") throw new HttpError(404, "Provedor OAuth não encontrado", "not_found");
  return raw;
}

function configuredOr503(ctx: { env: Parameters<typeof oauthConfig>[0] }, provider: OAuthProvider) {
  const cfg = oauthConfig(ctx.env, provider);
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new HttpError(503, `Login com ${provider === "google" ? "Google" : "GitHub"} não está configurado no servidor`, "oauth_not_configured");
  }
  return cfg;
}

export const oauthStart: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const provider = parseProvider(ctx.params.provider!);
  const cfg = configuredOr503(ctx, provider);
  const origin = new URL(ctx.request.url).origin;
  const state = await signJwt(
    { purpose: "oauth_state", provider, nonce: crypto.randomUUID() },
    jwtSecret(ctx.env),
    600,
  );
  const url = new URL(cfg.authorizeUrl);
  url.searchParams.set("client_id", cfg.clientId!);
  url.searchParams.set("redirect_uri", `${origin}/api/v1/auth/oauth/${provider}/callback`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", cfg.scope);
  url.searchParams.set("state", state);
  if (provider === "google") url.searchParams.set("access_type", "offline");
  return Response.redirect(url.toString(), 302);
};

async function issueSessionAndRedirect(ctx: { env: Parameters<typeof oauthConfig>[0]; request: Request }, userId: string): Promise<Response> {
  const origin = new URL(ctx.request.url).origin;
  const user = await loadUser(ctx.env, userId);
  const access = await signJwt({ sub: userId, tv: Number(user.token_version ?? 0) }, jwtSecret(ctx.env), ACCESS_TTL_SECONDS);
  const refresh = await issueRefreshToken(ctx.env, userId);
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${origin}/auth/success#token=${encodeURIComponent(access)}`,
      "Set-Cookie": refreshCookieHeader(ctx.env, ctx.request, refresh, Math.floor(REFRESH_TTL_MS / 1000)),
    },
  });
}

function failRedirect(ctx: { request: Request }, error: string): Response {
  const origin = new URL(ctx.request.url).origin;
  return Response.redirect(`${origin}/login?error=${encodeURIComponent(error)}`, 302);
}

export const oauthCallback: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const provider = parseProvider(ctx.params.provider!);
  const url = new URL(ctx.request.url);
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const payload = state ? await verifyJwt(state, jwtSecret(ctx.env)) : null;
  if (!code || !payload || payload.purpose !== "oauth_state" || payload.provider !== provider) {
    return failRedirect(ctx, "oauth_state_invalid");
  }

  try {
    const cfg = configuredOr503(ctx, provider);
    const origin = new URL(ctx.request.url).origin;
    const redirectUri = `${origin}/api/v1/auth/oauth/${provider}/callback`;
    const accessToken = await exchangeCode(cfg, provider, code, redirectUri);
    const profile = await fetchProfile(cfg, provider, accessToken);
    if (!profile.sub || !profile.email) return failRedirect(ctx, "oauth_profile_incomplete");

    const email = profile.email.toLowerCase();
    let userId = (await ctx.env.DB.prepare("SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_sub = ?")
      .bind(provider, profile.sub)
      .first<{ user_id: string } | null>())?.user_id;

    if (!userId) {
      const existing = await ctx.env.DB.prepare("SELECT id, email_verified_at FROM users WHERE email = ?")
        .bind(email)
        .first<{ id: string; email_verified_at: number | null }>();
      if (existing) {
        // Auto-link only when the provider verified ownership of the email.
        if (!profile.emailVerified) return failRedirect(ctx, "oauth_email_not_verified");
        userId = existing.id;
      } else {
        userId = newId();
        const apiKey = await generateApiKey();
        const now = nowMs();
        await ctx.env.DB.prepare(
          "INSERT INTO users (id, email, password_hash, api_key_hash, api_key_prefix, email_verified_at, created_at) VALUES (?, ?, 'oauth-no-password', ?, ?, ?, ?)",
        )
          .bind(userId, email, apiKey.hash, apiKey.prefix, profile.emailVerified ? now : null, now)
          .run();
      }
      await ctx.env.DB.prepare(
        "INSERT INTO oauth_accounts (id, user_id, provider, provider_sub, email, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
        .bind(newId(), userId, provider, profile.sub, email, nowMs())
        .run();
    }

    return await issueSessionAndRedirect(ctx, userId);
  } catch (err) {
    if (err instanceof HttpError && err.code === "oauth_not_configured") throw err;
    console.error("oauth callback falhou", err);
    return failRedirect(ctx, "oauth_failed");
  }
};

export const listOAuthAccounts: Handler = async (ctx) => {
  const res = await ctx.env.DB.prepare("SELECT provider, email, created_at FROM oauth_accounts WHERE user_id = ? ORDER BY created_at ASC")
    .bind(ctx.userId!)
    .all<{ provider: string; email: string | null; created_at: number }>();
  return json(res.results.map((r) => ({ provider: r.provider, email: r.email, created_at: iso(r.created_at) })));
};

export const unlinkOAuth: Handler = async (ctx) => {
  const provider = parseProvider(ctx.params.provider!);
  const user = await loadUser(ctx.env, ctx.userId!);
  if (!user.password_hash.startsWith("pbkdf2$")) {
    throw new HttpError(400, "Defina uma senha antes de desvincular a conta social", "validation");
  }
  const res = await ctx.env.DB.prepare("DELETE FROM oauth_accounts WHERE user_id = ? AND provider = ?")
    .bind(user.id, provider)
    .run();
  if (Number(res.meta?.changes ?? 0) === 0) throw new HttpError(404, "Conta não vinculada", "not_found");
  return json({ ok: true });
};

/** Sets a first password for OAuth-only accounts (which have no usable hash). */
export const setPassword: Handler = async (ctx) => {
  const body = obj(ctx.body);
  const next = reqString(body, "new_password", 200);
  if (next.length < 8) throw new HttpError(400, "Senha deve ter pelo menos 8 caracteres", "validation");
  const user = await loadUser(ctx.env, ctx.userId!);
  if (user.password_hash.startsWith("pbkdf2$")) {
    throw new HttpError(409, "Você já tem senha. Use 'Trocar senha'.", "conflict");
  }
  await ctx.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
    .bind(await hashPassword(next, ctx.env), user.id)
    .run();
  return json({ ok: true });
};
