import type { Env } from "./env";

export type OAuthProvider = "google" | "github";

export interface OAuthConfig {
  clientId?: string;
  clientSecret?: string;
  authorizeUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  emailsUrl?: string;
  scope: string;
}

export function oauthConfig(env: Env, provider: OAuthProvider): OAuthConfig {
  if (provider === "google") {
    return {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
      scope: "openid email profile",
    };
  }
  return {
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    userinfoUrl: "https://api.github.com/user",
    emailsUrl: "https://api.github.com/user/emails",
    scope: "read:user user:email",
  };
}

export interface OAuthProfile {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export async function exchangeCode(
  cfg: OAuthConfig,
  provider: OAuthProvider,
  code: string,
  redirectUri: string,
): Promise<string> {
  const form = new URLSearchParams({
    code,
    client_id: cfg.clientId ?? "",
    client_secret: cfg.clientSecret ?? "",
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  const res = await fetch(cfg.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
  });
  if (!res.ok) throw new Error(`token endpoint HTTP ${res.status}`);
  const data = (await res.json()) as { access_token?: string; error?: string };
  if (!data.access_token) throw new Error(`token endpoint: ${data.error ?? "sem access_token"}`);
  void provider;
  return data.access_token;
}

export async function fetchProfile(cfg: OAuthConfig, provider: OAuthProvider, accessToken: string): Promise<OAuthProfile> {
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: "application/json", "User-Agent": "Pingtron" };
  const res = await fetch(cfg.userinfoUrl, { headers });
  if (!res.ok) throw new Error(`userinfo HTTP ${res.status}`);
  const u = (await res.json()) as Record<string, unknown>;

  if (provider === "google") {
    return {
      sub: String(u.sub ?? ""),
      email: typeof u.email === "string" ? u.email : null,
      emailVerified: u.email_verified === true,
      name: typeof u.name === "string" ? u.name : null,
    };
  }

  // GitHub: /user email may be null (private); fall back to /user/emails.
  let email = typeof u.email === "string" ? u.email : null;
  let emailVerified = false;
  if (cfg.emailsUrl) {
    const eres = await fetch(cfg.emailsUrl, { headers });
    if (eres.ok) {
      const emails = (await eres.json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
      const pick = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified) ?? emails.find((e) => e.primary);
      if (pick) {
        email = pick.email;
        emailVerified = pick.verified === true;
      }
    }
  }
  return {
    sub: String(u.id ?? ""),
    email,
    emailVerified,
    name: typeof u.name === "string" ? u.name : typeof u.login === "string" ? u.login : null,
  };
}
