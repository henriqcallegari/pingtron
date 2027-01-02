import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, registerUser, type TestApp } from "./helpers/app";

afterEach(() => vi.unstubAllGlobals());

function googleEnv(app: TestApp) {
  app.env.GOOGLE_CLIENT_ID = "google-client-id";
  app.env.GOOGLE_CLIENT_SECRET = "google-client-secret";
}

async function startState(app: TestApp, provider: string): Promise<string> {
  const res = await app.fetch(`/api/v1/auth/oauth/${provider}/start`);
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get("location")!);
  expect(loc.searchParams.get("client_id")).toBeTruthy();
  expect(loc.searchParams.get("redirect_uri")).toContain(`/api/v1/auth/oauth/${provider}/callback`);
  return loc.searchParams.get("state")!;
}

function stubGoogle(profile: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: any, init: any) => {
      const u = String(url);
      if (u.includes("oauth2.googleapis.com/token")) {
        expect(String(init.body)).toContain("grant_type=authorization_code");
        return new Response(JSON.stringify({ access_token: "g-token" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("openidconnect.googleapis.com/v1/userinfo")) {
        return new Response(JSON.stringify(profile), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`unexpected fetch ${u}`);
    }),
  );
}

describe("OAuth login (Google/GitHub)", () => {
  it("unconfigured provider returns 503 on start", async () => {
    const app = createApp();
    const res = await app.fetch("/api/v1/auth/oauth/google/start");
    expect(res.status).toBe(503);
  });

  it("Google: callback creates account once and reuses it on second login", async () => {
    const app = createApp();
    googleEnv(app);
    stubGoogle({ sub: "g-123", email: "Novo@Exemplo.com", email_verified: true, name: "Novo" });

    for (let i = 0; i < 2; i++) {
      const state = await startState(app, "google");
      const cb = await app.fetch(`/api/v1/auth/oauth/google/callback?code=abc&state=${state}`);
      expect(cb.status).toBe(302);
      expect(cb.headers.get("location")).toContain("/auth/success#token=");
      expect(cb.headers.get("set-cookie")).toContain("pt_refresh");
    }
    const users = app.d1.query<any>("SELECT * FROM users WHERE email = ?", "novo@exemplo.com");
    expect(users).toHaveLength(1);
    expect(users[0].email_verified_at).toBeTruthy();
    expect(users[0].password_hash).toBe("oauth-no-password");
    expect(app.d1.query("SELECT * FROM oauth_accounts WHERE provider = 'google'")).toHaveLength(1);
  });

  it("Google: verified email links to the existing password account", async () => {
    const app = createApp();
    googleEnv(app);
    const { userId } = await registerUser(app, "dono@exemplo.com");
    stubGoogle({ sub: "g-999", email: "dono@exemplo.com", email_verified: true });

    const state = await startState(app, "google");
    const cb = await app.fetch(`/api/v1/auth/oauth/google/callback?code=abc&state=${state}`);
    expect(cb.status).toBe(302);
    expect(app.d1.query("SELECT * FROM users")).toHaveLength(1);
    const link = app.d1.queryOne<any>("SELECT * FROM oauth_accounts WHERE provider = 'google'")!;
    expect(link.user_id).toBe(userId);
  });

  it("GitHub: private email resolved via /user/emails (verified primary)", async () => {
    const app = createApp();
    app.env.GITHUB_CLIENT_ID = "gh-id";
    app.env.GITHUB_CLIENT_SECRET = "gh-secret";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const u = String(url);
        if (u.includes("github.com/login/oauth/access_token")) {
          return new Response(JSON.stringify({ access_token: "gh-token" }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (u.endsWith("/user/emails")) {
          return new Response(
            JSON.stringify([
              { email: "second@exemplo.com", primary: false, verified: true },
              { email: "primary@exemplo.com", primary: true, verified: true },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.endsWith("/user")) {
          return new Response(JSON.stringify({ id: 4242, login: "dev", email: null, name: "Dev" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        throw new Error(`unexpected fetch ${u}`);
      }),
    );

    const state = await startState(app, "github");
    const cb = await app.fetch(`/api/v1/auth/oauth/github/callback?code=xyz&state=${state}`);
    expect(cb.status).toBe(302);
    const users = app.d1.query<any>("SELECT * FROM users");
    expect(users).toHaveLength(1);
    expect(users[0].email).toBe("primary@exemplo.com");
  });

  it("bad state is rejected with redirect to login error", async () => {
    const app = createApp();
    googleEnv(app);
    const cb = await app.fetch("/api/v1/auth/oauth/google/callback?code=abc&state=forged");
    expect(cb.status).toBe(302);
    expect(cb.headers.get("location")).toContain("/login?error=oauth_state_invalid");
  });
});
