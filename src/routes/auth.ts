import { HttpError, jwtSecret, maxMonitors, type Env } from "../env";
import { ACCESS_TTL_SECONDS, bumpTokenVersion, consumeEmailChange, consumeEmailVerification, consumePasswordReset, decryptTotpSecret, encryptTotpSecret, generateApiKey, hashPassword, issueEmailChange, issueEmailVerification, issuePasswordReset, issueRefreshToken, loadUser, needsRehash, rateLimitAuth, readCookie, refreshCookieHeader, revokeAllRefreshTokens, revokeRefreshToken, rotateRefreshToken, sha256Hex, signJwt, verifyJwt, verifyPassword, REFRESH_COOKIE, REFRESH_TTL_MS } from "../auth";
import { incidentOut, iso, monitorOut, projectOut, type MonitorRow, type ProjectRow } from "../db";
import { generateBackupCodes, generateTotpSecret, matchTotpCounter, normalizeBackupCode, otpauthUri } from "../totp";
import { newId, nowMs } from "../db";
import { json, obj, optString, reqString, type Ctx, type Handler } from "../http";
import { sendTransactionalEmail } from "../mail";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function sendVerificationEmail(ctx: Ctx, userId: string, email: string): Promise<void> {
  const raw = await issueEmailVerification(ctx.env, userId);
  const origin = new URL(ctx.request.url).origin;
  await sendTransactionalEmail(
    ctx.env,
    email,
    "[Pingtron] Confirme seu email",
    [
      "Bem-vindo ao Pingtron! Confirme seu email para ativar todos os recursos da conta:",
      "",
      `${origin}/verify-email?token=${raw}`,
      "",
      "O link expira em 7 dias. Se você não criou esta conta, ignore este email.",
    ].join("\n"),
  );
}

async function issueSession(ctx: Ctx, userId: string, tokenVersion?: number) {
  const tv = tokenVersion ?? (await ctx.env.DB.prepare("SELECT token_version FROM users WHERE id = ?").bind(userId).first<{ token_version: number | null }>())?.token_version ?? 0;
  const access = await signJwt({ sub: userId, tv: Number(tv) }, jwtSecret(ctx.env), ACCESS_TTL_SECONDS);
  const refresh = await issueRefreshToken(ctx.env, userId);
  return {
    access,
    headers: { "Set-Cookie": refreshCookieHeader(ctx.env, ctx.request, refresh, Math.floor(REFRESH_TTL_MS / 1000)) },
  };
}

export const register: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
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

  await sendVerificationEmail(ctx, userId, email).catch((err) => console.error("email de confirmação falhou", err));

  const session = await issueSession(ctx, userId);
  return json(
    { access_token: session.access, refresh_token_note: "refresh vai no cookie HttpOnly; use também o corpo em clientes API", api_key: apiKey.raw, user: { id: userId, email, email_verified: false } },
    201,
    session.headers,
  );
};

export const login: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const email = reqString(body, "email", 254).toLowerCase();
  const password = reqString(body, "password", 200);

  const user = await ctx.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<any>();
  // Timing equalization: unknown emails still pay a PBKDF2 verification so
  // response time doesn't reveal whether the account exists.
  const DUMMY_HASH = "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const valid = user ? await verifyPassword(password, user.password_hash as string) : (await verifyPassword(password, DUMMY_HASH), false);
  if (!user || !valid) throw new HttpError(401, "Credenciais inválidas", "invalid_credentials");

  if (ctx.env.REQUIRE_EMAIL_VERIFICATION === "1" && !user.email_verified_at) {
    throw new HttpError(403, "Confirme seu email antes de entrar. Verifique sua caixa de entrada ou peça um novo link em Configurações.", "email_not_verified");
  }

  if (needsRehash(user.password_hash as string, ctx.env)) {
    await ctx.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .bind(await hashPassword(password, ctx.env), user.id as string)
      .run();
  }

  // Second factor: password OK isn't enough — hand back a short-lived
  // MFA token; the session is only issued after the TOTP/backup code check.
  if (user.totp_enabled_at && user.totp_secret) {
    const mfaToken = await signJwt({ sub: user.id as string, purpose: "mfa", tv: Number(user.token_version ?? 0) }, jwtSecret(ctx.env), 300);
    return json({ requires_totp: true, mfa_token: mfaToken });
  }

  const session = await issueSession(ctx, user.id as string);
  return json({ access_token: session.access, user: { id: user.id, email: user.email, email_verified: !!user.email_verified_at } }, 200, session.headers);
};

async function consumeBackupCode(env: Env, userId: string, code: string): Promise<boolean> {
  const normalized = normalizeBackupCode(code);
  if (normalized.length < 6) return false;
  const hash = await sha256Hex(normalized);
  const row = await env.DB.prepare("SELECT code_hash FROM totp_backup_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
    .bind(userId, hash)
    .first<{ code_hash: string }>();
  if (!row) return false;
  await env.DB.prepare("UPDATE totp_backup_codes SET used_at = ? WHERE user_id = ? AND code_hash = ?")
    .bind(nowMs(), userId, hash)
    .run();
  return true;
}

type SecondFactorMatch = { kind: "totp"; counter: number } | { kind: "backup" };

/** Matches a TOTP code (replay-safe: counter must exceed the last consumed
 *  one) or a single-use backup code. */
async function matchSecondFactor(env: Env, user: any, code: string): Promise<SecondFactorMatch | null> {
  if (!user.totp_secret) return null;
  if (/^\d{6}$/.test(code.replace(/\s+/g, ""))) {
    let counter: number | null;
    try {
      counter = await matchTotpCounter(await decryptTotpSecret(env, user.totp_secret), code);
    } catch {
      return null;
    }
    if (counter === null || counter <= Number(user.last_totp_counter ?? -1)) return null;
    return { kind: "totp", counter };
  }
  return (await consumeBackupCode(env, user.id as string, code)) ? { kind: "backup" } : null;
}

async function recordTotpCounter(env: Env, userId: string, match: SecondFactorMatch): Promise<void> {
  if (match.kind !== "totp") return;
  await env.DB.prepare("UPDATE users SET last_totp_counter = ? WHERE id = ?").bind(match.counter, userId).run();
}

/** Second step of login for 2FA users: MFA token + TOTP/backup code → session. */
export const loginTotp: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const mfaToken = reqString(body, "mfa_token", 2000);
  const code = reqString(body, "code", 32);
  const payload = await verifyJwt(mfaToken, jwtSecret(ctx.env));
  if (!payload || payload.purpose !== "mfa" || typeof payload.sub !== "string") {
    throw new HttpError(401, "Sessão de autenticação expirada. Faça login novamente.", "invalid_token");
  }
  const user = await loadUser(ctx.env, payload.sub);
  if (Number(payload.tv ?? 0) !== Number(user.token_version ?? 0)) {
    throw new HttpError(401, "Sessão de autenticação expirada. Faça login novamente.", "invalid_token");
  }
  const match = user.totp_enabled_at ? await matchSecondFactor(ctx.env, user, code) : null;
  if (!match) {
    throw new HttpError(401, "Código inválido", "invalid_totp");
  }
  await recordTotpCounter(ctx.env, user.id, match);
  const session = await issueSession(ctx, user.id);
  return json({ access_token: session.access, user: { id: user.id, email: user.email, email_verified: !!user.email_verified_at } }, 200, session.headers);
};

/** Starts 2FA setup: stores a pending (not yet enabled) encrypted secret. */
export const setupTotp: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const user = await loadUser(ctx.env, ctx.userId!);
  if (user.totp_enabled_at) return json({ enabled: true });
  const secret = generateTotpSecret();
  const encrypted = await encryptTotpSecret(ctx.env, secret);
  await ctx.env.DB.prepare("UPDATE users SET totp_secret = ? WHERE id = ?").bind(encrypted, user.id).run();
  const backupCodes = generateBackupCodes(8);
  await ctx.env.DB.prepare("DELETE FROM totp_backup_codes WHERE user_id = ?").bind(user.id).run();
  for (const code of backupCodes) {
    await ctx.env.DB.prepare("INSERT INTO totp_backup_codes (user_id, code_hash, used_at, created_at) VALUES (?, ?, NULL, ?)")
      .bind(user.id, await sha256Hex(normalizeBackupCode(code)), nowMs())
      .run();
  }
  return json({ enabled: false, secret, otpauth_uri: otpauthUri(secret, user.email), backup_codes: backupCodes });
};

/** Confirms setup with a live code; only then is 2FA enforced at login. */
export const enableTotp: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const code = reqString(obj(ctx.body), "code", 32);
  const user = await loadUser(ctx.env, ctx.userId!);
  if (!user.totp_secret) throw new HttpError(400, "Inicie a configuração do 2FA primeiro", "validation");
  let secret: string;
  try {
    secret = await decryptTotpSecret(ctx.env, user.totp_secret);
  } catch {
    throw new HttpError(500, "Segredo 2FA inválido. Refaça a configuração.", "totp_secret_invalid");
  }
  const counter = await matchTotpCounter(secret, code);
  if (counter === null || counter <= Number(user.last_totp_counter ?? -1)) {
    throw new HttpError(401, "Código inválido", "invalid_totp");
  }
  // Deliberately NOT recording the counter here: replay protection starts
  // at first login, so the activation code can still be used to log in
  // within the same 30s window (the enable endpoint is already behind a
  // full authenticated session).
  await ctx.env.DB.prepare("UPDATE users SET totp_enabled_at = ? WHERE id = ?").bind(nowMs(), user.id).run();
  return json({ ok: true, enabled: true });
};

/** Disables 2FA (requires current password + a valid code when enabled). */
export const disableTotp: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const password = reqString(body, "password", 200);
  const user = await loadUser(ctx.env, ctx.userId!);
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new HttpError(401, "Senha inválida", "invalid_credentials");
  }
  if (user.totp_enabled_at) {
    const code = typeof body.code === "string" ? body.code : "";
    if (!(await matchSecondFactor(ctx.env, user, code))) throw new HttpError(401, "Código inválido", "invalid_totp");
  }
  await ctx.env.DB.prepare("UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, last_totp_counter = NULL WHERE id = ?").bind(user.id).run();
  await ctx.env.DB.prepare("DELETE FROM totp_backup_codes WHERE user_id = ?").bind(user.id).run();
  return json({ ok: true, enabled: false });
};

export const refresh: Handler = async (ctx) => {
  const body = (ctx.body && typeof ctx.body === "object" ? ctx.body : {}) as Record<string, unknown>;
  const raw = (typeof body.refresh_token === "string" ? body.refresh_token : null) ?? readCookie(ctx.request, REFRESH_COOKIE);
  if (!raw) throw new HttpError(401, "Refresh token ausente", "unauthenticated");

  const { userId, raw: newRaw } = await rotateRefreshToken(ctx.env, raw);
  const tvRow = await ctx.env.DB.prepare("SELECT token_version FROM users WHERE id = ?").bind(userId).first<{ token_version: number | null }>();
  const access = await signJwt({ sub: userId, tv: Number(tvRow?.token_version ?? 0) }, jwtSecret(ctx.env), ACCESS_TTL_SECONDS);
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
    email_verified: !!user.email_verified_at,
    email_verified_at: user.email_verified_at ? new Date(user.email_verified_at).toISOString() : null,
    two_factor_enabled: !!user.totp_enabled_at,
    has_password: user.password_hash.startsWith("pbkdf2$"),
  });
};

export const rotateApiKey: Handler = async (ctx) => {
  const apiKey = await generateApiKey();
  await ctx.env.DB.prepare("UPDATE users SET api_key_hash = ?, api_key_prefix = ? WHERE id = ?")
    .bind(apiKey.hash, apiKey.prefix, ctx.userId!)
    .run();
  return json({ api_key: apiKey.raw, api_key_prefix: apiKey.prefix, warning: "Guarde esta chave: ela não será exibida novamente (só o prefixo)." });
};

const MIN_PASSWORD_LENGTH = 8;

function assertPassword(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new HttpError(400, `Senha deve ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres`, "validation");
  }
  if (password.length > 200) throw new HttpError(400, "Senha excede 200 caracteres", "validation");
}

/** Troca a senha do usuário logado. Exige a senha atual; revoga todas as
 *  sessões (refresh) e a API key — é preciso entrar de novo. */
export const changePassword: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const current = reqString(body, "current_password", 200);
  const next = reqString(body, "new_password", 200);
  assertPassword(next);
  const user = await loadUser(ctx.env, ctx.userId!);
  const valid = await verifyPassword(current, user.password_hash);
  if (!valid) throw new HttpError(401, "Senha atual inválida", "invalid_credentials");
  await ctx.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
    .bind(await hashPassword(next, ctx.env), user.id)
    .run();
  await bumpTokenVersion(ctx.env, user.id);
  await revokeAllRefreshTokens(ctx.env, user.id);
  await ctx.env.DB.prepare("UPDATE users SET api_key_hash = NULL, api_key_prefix = NULL WHERE id = ?")
    .bind(user.id)
    .run();
  return json({ ok: true }, 200, { "Set-Cookie": refreshCookieHeader(ctx.env, ctx.request, "", 0) });
};

/** Solicita reset: sempre responde ok (não revela se o e-mail existe).
 *  Se o usuário existir, gera token (hasheado, 1h, uso único) e tenta enviar
 *  por e-mail; sem binding de e-mail o envio é pulado (log). */
export const requestPasswordReset: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const emailRaw = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const user = EMAIL_RE.test(emailRaw)
    ? await ctx.env.DB.prepare("SELECT id, email FROM users WHERE email = ?").bind(emailRaw).first<{ id: string; email: string }>()
    : null;
  if (user) {
    const raw = await issuePasswordReset(ctx.env, user.id);
    const origin = new URL(ctx.request.url).origin;
    await sendTransactionalEmail(
      ctx.env,
      user.email,
      "[Pingtron] Redefina sua senha",
      [
        "Recebemos um pedido para redefinir a senha da sua conta Pingtron.",
        "",
        `Acesse ${origin}/reset-password?token=${raw} para escolher uma nova senha.`,
        "O link expira em 1 hora e só pode ser usado uma vez.",
        "Se você não pediu isso, ignore este e-mail — sua senha não será alterada.",
      ].join("\n"),
    );
  }
  return json({ ok: true });
};

/** Consome o token e redefine a senha; revoga sessões e a API key. */
export const resetPassword: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const token = reqString(body, "token", 500);
  const next = reqString(body, "new_password", 200);
  assertPassword(next);
  const userId = await consumePasswordReset(ctx.env, token);
  // The reset link was sent to the account email — consuming it proves
  // control of that mailbox, so also mark the email verified. (Otherwise
  // enabling REQUIRE_EMAIL_VERIFICATION would lock unverified users out
  // with no self-recovery path, since resend requires a session.)
  await ctx.env.DB.prepare("UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?")
    .bind(await hashPassword(next, ctx.env), nowMs(), userId)
    .run();
  await bumpTokenVersion(ctx.env, userId);
  await revokeAllRefreshTokens(ctx.env, userId);
  await ctx.env.DB.prepare("UPDATE users SET api_key_hash = NULL, api_key_prefix = NULL WHERE id = ?")
    .bind(userId)
    .run();
  return json({ ok: true });
};

/** Exclui a conta e tudo que pertence ao usuário (exige a senha atual).
 *  D1 sem garantia de FK cascade: apaga filhos explicitamente antes do user. */
export const deleteAccount: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const password = reqString(body, "password", 200);
  const user = await loadUser(ctx.env, ctx.userId!);
  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) throw new HttpError(401, "Senha inválida", "invalid_credentials");
  const db = ctx.env.DB;
  const monitorIds = await db
    .prepare("SELECT id FROM monitors WHERE user_id = ?")
    .bind(user.id)
    .all<{ id: string }>();
  for (const { id } of monitorIds.results) {
    await db.prepare("DELETE FROM checks WHERE monitor_id = ?").bind(id).run();
    await db.prepare("DELETE FROM incidents WHERE monitor_id = ?").bind(id).run();
    await db.prepare("DELETE FROM alert_deliveries WHERE monitor_id = ?").bind(id).run();
    await db.prepare("DELETE FROM maintenance_windows WHERE monitor_id = ?").bind(id).run();
  }
  await db.prepare("DELETE FROM monitors WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM maintenance_windows WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM projects WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM project_members WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM oauth_accounts WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM totp_backup_codes WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM email_verifications WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM refresh_tokens WHERE user_id = ?").bind(user.id).run();
  await db.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
  return json({ ok: true }, 200, { "Set-Cookie": refreshCookieHeader(ctx.env, ctx.request, "", 0) });
};

/** Confirma o email do cadastro a partir do token enviado por email. */
export const verifyEmail: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const token = reqString(obj(ctx.body), "token", 500);
  await consumeEmailVerification(ctx.env, token);
  return json({ ok: true, email_verified: true });
};

/** Reenvia o email de confirmação (usuário autenticado). */
export const resendVerification: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const user = await loadUser(ctx.env, ctx.userId!);
  if (user.email_verified_at) return json({ ok: true, email_verified: true });
  await sendVerificationEmail(ctx, user.id, user.email).catch((err) => console.error("reenvio de confirmação falhou", err));
  return json({ ok: true, email_verified: false });
};

/** Starts an email change: confirmation token goes to the NEW address. */
export const requestEmailChange: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const body = obj(ctx.body);
  const newEmail = reqString(body, "new_email", 254).toLowerCase();
  if (!EMAIL_RE.test(newEmail)) throw new HttpError(400, "Email inválido", "validation");
  const user = await loadUser(ctx.env, ctx.userId!);
  if (newEmail === user.email) throw new HttpError(400, "O novo email é o mesmo atual", "validation");
  const taken = await ctx.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(newEmail).first<{ id: string }>();
  if (taken) throw new HttpError(409, "Este email já está em uso por outra conta", "conflict");

  const raw = await issueEmailChange(ctx.env, user.id, newEmail);
  const origin = new URL(ctx.request.url).origin;
  await sendTransactionalEmail(
    ctx.env,
    newEmail,
    "[Pingtron] Confirme a troca de email",
    [
      "Você (ou alguém com acesso à conta) pediu para trocar o email da conta Pingtron para este endereço.",
      "",
      `${origin}/verify-email-change?token=${raw}`,
      "",
      "O link expira em 24 horas. Se não foi você, ignore este email — nada será alterado.",
    ].join("\n"),
  ).catch((err) => console.error("email de troca falhou", err));
  // Security notice to the CURRENT address.
  await sendTransactionalEmail(
    ctx.env,
    user.email,
    "[Pingtron] Pedido de troca de email",
    "Foi solicitada a troca do email da sua conta Pingtron. Se não foi você, ignore o email de confirmação enviado ao novo endereço e considere trocar sua senha.",
  ).catch(() => undefined);
  return json({ ok: true, pending_email: newEmail });
};

/** Confirms an email change (token was sent to the new address). */
export const confirmEmailChange: Handler = async (ctx) => {
  await rateLimitAuth(ctx);
  const token = reqString(obj(ctx.body), "token", 500);
  const { userId, newEmail } = await consumeEmailChange(ctx.env, token);
  const taken = await ctx.env.DB.prepare("SELECT id FROM users WHERE email = ? AND id != ?").bind(newEmail, userId).first<{ id: string }>();
  if (taken) throw new HttpError(409, "Este email já está em uso por outra conta", "conflict");
  await ctx.env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?").bind(newEmail, nowMs(), userId).run();
  return json({ ok: true, email: newEmail });
};

/** LGPD portability/access export: the caller's own data as structured JSON.
 *  Secrets/hashes are never included. Raw checks are opt-in (?include_checks=1, cap 5k rows). */
export const exportMyData: Handler = async (ctx) => {
  const user = await loadUser(ctx.env, ctx.userId!);
  const url = new URL(ctx.request.url);
  const includeChecks = url.searchParams.get("include_checks") === "1";

  const oauth = await ctx.env.DB.prepare("SELECT provider, email, created_at FROM oauth_accounts WHERE user_id = ? ORDER BY created_at ASC")
    .bind(user.id)
    .all<{ provider: string; email: string | null; created_at: number }>();

  const projectsRes = await ctx.env.DB.prepare(
    `SELECT p.*, CASE WHEN p.user_id = ? THEN 'owner' ELSE pm.role END AS access_role
       FROM projects p LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
      WHERE p.user_id = ? OR pm.user_id IS NOT NULL ORDER BY p.created_at ASC`,
  )
    .bind(user.id, user.id, user.id)
    .all<ProjectRow>();
  const projects = [];
  for (const p of projectsRes.results) {
    const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS c FROM monitors WHERE project_id = ?").bind(p.id).first<{ c: number }>();
    projects.push(projectOut(p, { monitors_count: Number(count?.c ?? 0) }));
  }

  const monitorsRes = await ctx.env.DB.prepare(
    `SELECT m.*, CASE WHEN m.user_id = ? OR p.user_id = ? THEN 'owner' ELSE pm.role END AS access_role
       FROM monitors m
       LEFT JOIN projects p ON p.id = m.project_id
       LEFT JOIN project_members pm ON pm.project_id = m.project_id AND pm.user_id = ?
      WHERE m.user_id = ? OR p.user_id = ? OR pm.user_id IS NOT NULL
      ORDER BY m.created_at ASC`,
  )
    .bind(user.id, user.id, user.id, user.id, user.id)
    .all<MonitorRow>();
  const monitors = monitorsRes.results.map((m) => monitorOut(m));

  const data: Record<string, unknown> = {
    exported_at: new Date().toISOString(),
    account: {
      id: user.id,
      email: user.email,
      email_verified: !!user.email_verified_at,
      email_verified_at: user.email_verified_at ? iso(user.email_verified_at) : null,
      two_factor_enabled: !!user.totp_enabled_at,
      has_password: user.password_hash.startsWith("pbkdf2$"),
      created_at: iso(user.created_at),
    },
    oauth_accounts: oauth.results.map((o) => ({ provider: o.provider, email: o.email, created_at: iso(o.created_at) })),
    projects,
    monitors,
  };

  const ids = monitorsRes.results.map((m) => m.id);
  if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(", ");
    const incidents = await ctx.env.DB.prepare(`SELECT * FROM incidents WHERE monitor_id IN (${placeholders}) ORDER BY started_at DESC LIMIT 1000`)
      .bind(...ids)
      .all<any>();
    data.incidents = incidents.results.map((i: any) => incidentOut(i));
    const summary = await ctx.env.DB.prepare(
      `SELECT monitor_id, COUNT(*) AS total, COALESCE(SUM(status),0) AS ok FROM checks WHERE monitor_id IN (${placeholders}) GROUP BY monitor_id`,
    )
      .bind(...ids)
      .all<{ monitor_id: string; total: number; ok: number }>();
    data.checks_summary = summary.results.map((s) => ({ monitor_id: s.monitor_id, total: Number(s.total), ok: Number(s.ok) }));
    if (includeChecks) {
      const checks = await ctx.env.DB.prepare(`SELECT monitor_id, status, response_time_ms, status_code, error, checked_at FROM checks WHERE monitor_id IN (${placeholders}) ORDER BY checked_at DESC LIMIT 5000`)
        .bind(...ids)
        .all<any>();
      data.checks = checks.results.map((c: any) => ({
        monitor_id: c.monitor_id,
        status: c.status === 1,
        response_time_ms: c.response_time_ms,
        status_code: c.status_code,
        error: c.error,
        checked_at: iso(c.checked_at),
      }));
    }
  }

  const windows = await ctx.env.DB.prepare("SELECT project_id, monitor_id, title, description, starts_at, ends_at, created_at FROM maintenance_windows WHERE user_id = ? ORDER BY starts_at DESC")
    .bind(user.id)
    .all<any>();
  data.maintenance_windows = windows.results.map((w: any) => ({
    project_id: w.project_id,
    monitor_id: w.monitor_id,
    title: w.title,
    description: w.description,
    starts_at: iso(w.starts_at),
    ends_at: iso(w.ends_at),
    created_at: iso(w.created_at),
  }));

  return json({ lgpd_export: data });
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
