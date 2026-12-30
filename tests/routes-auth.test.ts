import { describe, expect, it } from "vitest";
import { createApp, jsonInit, readJson, registerUser } from "./helpers/app";

describe("auth routes (register/login/refresh/logout)", () => {
  it("register returns 201 with access token + api key; session works", async () => {
    const app = createApp();
    const u = await registerUser(app, "ana@exemplo.com");
    expect(u.accessToken).toBeTruthy();
    expect(u.apiKey).toMatch(/^ptk_/);

    const me = await app.fetch("/api/v1/me", { headers: u.auth });
    expect(me.status).toBe(200);
    const meBody = await readJson(me);
    expect(meBody.email).toBe("ana@exemplo.com");
    expect(meBody.has_api_key).toBe(true);
  });

  it("register rejects duplicate email (409) and short password (400)", async () => {
    const app = createApp();
    await registerUser(app, "dup@exemplo.com");
    const dup = await app.fetch("/api/v1/auth/register", jsonInit("POST", { email: "dup@exemplo.com", password: "outra-senha-123" }));
    expect(dup.status).toBe(409);
    const short = await app.fetch("/api/v1/auth/register", jsonInit("POST", { email: "curto@exemplo.com", password: "curta" }));
    expect(short.status).toBe(400);
  });

  it("login rejects wrong password (401) and issues a fresh session", async () => {
    const app = createApp();
    await registerUser(app, "bob@exemplo.com");
    const bad = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "bob@exemplo.com", password: "errada-123" }));
    expect(bad.status).toBe(401);

    const good = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "bob@exemplo.com", password: "senha-teste-123" }));
    expect(good.status).toBe(200);
    const data = await readJson(good);
    expect(data.access_token).toBeTruthy();
    expect(good.headers.get("set-cookie")).toContain("pt_refresh=");
  });

  it("refresh rotation: reusing an old refresh token revokes all sessions", async () => {
    const app = createApp();
    const u = await registerUser(app, "carol@exemplo.com");
    const login = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "carol@exemplo.com", password: "senha-teste-123" }));
    const cookie1 = login.headers.get("set-cookie") ?? "";
    const refresh1 = cookie1.match(/pt_refresh=([^;]+)/)?.[1];
    expect(refresh1).toBeTruthy();

    // First rotation with the current refresh token.
    const r1 = await app.fetch("/api/v1/auth/refresh", {
      method: "POST",
      headers: { Cookie: `pt_refresh=${refresh1}` },
    });
    expect(r1.status).toBe(200);
    const cookie2 = r1.headers.get("set-cookie") ?? "";
    const refresh2 = cookie2.match(/pt_refresh=([^;]+)/)?.[1];
    expect(refresh2).toBeTruthy();
    expect(refresh2).not.toBe(refresh1);

    // Reuse of the revoked token -> 401 and kills every live session.
    const reuse = await app.fetch("/api/v1/auth/refresh", {
      method: "POST",
      headers: { Cookie: `pt_refresh=${refresh1}` },
    });
    expect(reuse.status).toBe(401);

    // The second (still valid) refresh token was also revoked by the reuse detection.
    const after = await app.fetch("/api/v1/auth/refresh", {
      method: "POST",
      headers: { Cookie: `pt_refresh=${refresh2}` },
    });
    expect(after.status).toBe(401);
    void u;
  });

  it("logout revokes the refresh token", async () => {
    const app = createApp();
    await registerUser(app, "dave@exemplo.com");
    const login = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "dave@exemplo.com", password: "senha-teste-123" }));
    const cookie = login.headers.get("set-cookie") ?? "";
    const refresh = cookie.match(/pt_refresh=([^;]+)/)?.[1];
    const access = (await readJson(login)).access_token;

    const out = await app.fetch("/api/v1/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${access}`, Cookie: `pt_refresh=${refresh}` },
    });
    expect(out.status).toBe(200);

    const again = await app.fetch("/api/v1/auth/refresh", {
      method: "POST",
      headers: { Cookie: `pt_refresh=${refresh}` },
    });
    expect(again.status).toBe(401);
  });

  it("unauthenticated access to /me is 401; API key authenticates", async () => {
    const app = createApp();
    const u = await registerUser(app, "erin@exemplo.com");
    const noAuth = await app.fetch("/api/v1/me");
    expect(noAuth.status).toBe(401);

    const withKey = await app.fetch("/api/v1/me", { headers: { Authorization: `Bearer ${u.apiKey}` } });
    expect(withKey.status).toBe(200);
    expect((await readJson(withKey)).email).toBe("erin@exemplo.com");
  });

  it("rotate API key invalidates the previous key", async () => {
    const app = createApp();
    const u = await registerUser(app, "frank@exemplo.com");
    const rot = await app.fetch("/api/v1/me/api-key/rotate", jsonInit("POST", {}, u.auth));
    expect(rot.status).toBe(200);
    const newKey = (await readJson(rot)).api_key;
    expect(newKey).toMatch(/^ptk_/);
    expect(newKey).not.toBe(u.apiKey);

    const oldKeyRes = await app.fetch("/api/v1/me", { headers: { Authorization: `Bearer ${u.apiKey}` } });
    expect(oldKeyRes.status).toBe(401);
    const newKeyRes = await app.fetch("/api/v1/me", { headers: { Authorization: `Bearer ${newKey}` } });
    expect(newKeyRes.status).toBe(200);
  });
});

describe("account management (change password / delete / reset)", () => {
  it("change-password rejects wrong current password (401)", async () => {
    const app = createApp();
    const u = await registerUser(app, "gina@exemplo.com");
    const res = await app.fetch(
      "/api/v1/me/change-password",
      jsonInit("POST", { current_password: "errada-123", new_password: "nova-senha-456" }, u.auth),
    );
    expect(res.status).toBe(401);
  });

  it("change-password kills old access token + API key; new login works", async () => {
    const app = createApp();
    const u = await registerUser(app, "henry@exemplo.com");
    const res = await app.fetch(
      "/api/v1/me/change-password",
      jsonInit("POST", { current_password: "senha-teste-123", new_password: "nova-senha-456" }, u.auth),
    );
    expect(res.status).toBe(200);

    const oldAccess = await app.fetch("/api/v1/me", { headers: u.auth });
    expect(oldAccess.status).toBe(401);
    const oldKey = await app.fetch("/api/v1/me", { headers: { Authorization: `Bearer ${u.apiKey}` } });
    expect(oldKey.status).toBe(401);

    const loginOld = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "henry@exemplo.com", password: "senha-teste-123" }));
    expect(loginOld.status).toBe(401);
    const loginNew = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "henry@exemplo.com", password: "nova-senha-456" }));
    expect(loginNew.status).toBe(200);
  });

  it("password reset flow: request always 200; confirm consumes token once and kills sessions", async () => {
    const app = createApp();
    const u = await registerUser(app, "ivan@exemplo.com");

    const unknown = await app.fetch("/api/v1/auth/password-reset/request", jsonInit("POST", { email: "ninguem@exemplo.com" }));
    expect(unknown.status).toBe(200);

    const req = await app.fetch("/api/v1/auth/password-reset/request", jsonInit("POST", { email: "ivan@exemplo.com" }));
    expect(req.status).toBe(200);
    const rows = app.d1.query<{ token_hash: string }>("SELECT token_hash FROM password_resets WHERE user_id = ?", u.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);

    // The raw token is only in the e-mail (no binding in tests) — seed a known one via the same hashing path.
    const { issuePasswordReset } = await import("../src/auth");
    const raw = await issuePasswordReset(app.env, u.userId);
    const confirm = await app.fetch("/api/v1/auth/password-reset/confirm", jsonInit("POST", { token: raw, new_password: "resetada-789" }));
    expect(confirm.status).toBe(200);

    const reuse = await app.fetch("/api/v1/auth/password-reset/confirm", jsonInit("POST", { token: raw, new_password: "outra-12345" }));
    expect(reuse.status).toBe(401);

    const oldAccess = await app.fetch("/api/v1/me", { headers: u.auth });
    expect(oldAccess.status).toBe(401);
    const loginNew = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "ivan@exemplo.com", password: "resetada-789" }));
    expect(loginNew.status).toBe(200);
  });

  it("delete account requires the password and removes everything", async () => {
    const app = createApp();
    const u = await registerUser(app, "julia@exemplo.com");
    const projRes = await app.fetch("/api/v1/projects", jsonInit("POST", { name: "P" }, u.auth));
    const proj = await readJson(projRes);
    const monRes = await app.fetch(
      "/api/v1/monitors",
      jsonInit("POST", { name: "M", type: "http", target: "https://example.com", project_id: proj.id }, u.auth),
    );
    expect(monRes.status).toBe(201);

    const wrong = await app.fetch("/api/v1/me", jsonInit("DELETE", { password: "errada-123" }, u.auth));
    expect(wrong.status).toBe(401);

    const del = await app.fetch("/api/v1/me", jsonInit("DELETE", { password: "senha-teste-123" }, u.auth));
    expect(del.status).toBe(200);

    expect(app.d1.query("SELECT id FROM users WHERE id = ?", u.userId)).toHaveLength(0);
    expect(app.d1.query("SELECT id FROM monitors WHERE user_id = ?", u.userId)).toHaveLength(0);
    expect(app.d1.query("SELECT id FROM projects WHERE user_id = ?", u.userId)).toHaveLength(0);

    const login = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "julia@exemplo.com", password: "senha-teste-123" }));
    expect(login.status).toBe(401);
  });
});
