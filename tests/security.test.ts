import { describe, expect, it, vi } from "vitest";
import { createApp, jsonInit, readJson, registerUser, runCron } from "./helpers/app";
import { totpAt } from "../src/totp";
import { checkHttp } from "../src/checks";

describe("security hardening", () => {
  it("API responses carry security headers and no-store", async () => {
    const app = createApp();
    const res = await app.fetch("/api/v1/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("auth rate limit persists in D1 and kicks in after 20/min per path", async () => {
    const app = createApp();
    await registerUser(app, "rl@pingtron.test");
    let lastStatus = 0;
    for (let i = 0; i < 21; i++) {
      const res = await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "rl@pingtron.test", password: "wrong-password" }));
      lastStatus = res.status;
      if (i < 20) expect(lastStatus).toBe(401);
    }
    expect(lastStatus).toBe(429);
    const rows = app.d1.query<any>("SELECT * FROM auth_rate_limits");
    expect(rows.length).toBeGreaterThan(0);
  });

  it("webhook URLs pointing at private/metadata hosts are rejected on monitor save", async () => {
    const app = createApp();
    const { auth } = await registerUser(app, "ssrf@pingtron.test");
    const base = { name: "X", type: "http", target: "https://example.com" };

    const meta = await app.fetch("/api/v1/monitors", jsonInit("POST", { ...base, slack_webhook_url: "https://169.254.169.254/latest/meta-data" }, auth));
    expect(meta.status).toBe(400);
    const loop = await app.fetch("/api/v1/monitors", jsonInit("POST", { ...base, webhook_url: "http://127.0.0.1:8787/hook" }, auth));
    expect(loop.status).toBe(400);
    const ok = await app.fetch("/api/v1/monitors", jsonInit("POST", { ...base, slack_webhook_url: "https://hooks.slack.com/services/T000/B000/XXXX" }, auth));
    expect(ok.status).toBe(201);
  });

  it("TOTP code cannot be replayed after a successful login", async () => {
    const app = createApp();
    const { auth } = await registerUser(app, "replay@pingtron.test");
    const setup = await readJson(await app.fetch("/api/v1/me/2fa/setup", jsonInit("POST", {}, auth)));
    const enableCode = await totpAt(setup.secret, Date.now());
    expect((await app.fetch("/api/v1/me/2fa/enable", jsonInit("POST", { code: enableCode }, auth))).status).toBe(200);

    const login1 = await readJson(await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "replay@pingtron.test", password: "senha-teste-123" })));
    const code = await totpAt(setup.secret, Date.now());
    const ok = await app.fetch("/api/v1/auth/login/totp", jsonInit("POST", { mfa_token: login1.mfa_token, code }));
    expect(ok.status).toBe(200);

    const login2 = await readJson(await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "replay@pingtron.test", password: "senha-teste-123" })));
    const replay = await app.fetch("/api/v1/auth/login/totp", jsonInit("POST", { mfa_token: login2.mfa_token, code }));
    expect(replay.status).toBe(401);
  });

  it("daily cleanup purges used/expired reset tokens and stale rate limits", async () => {
    const app = createApp();
    const { userId } = await registerUser(app, "clean@pingtron.test");
    const now = Date.now();
    await app.env.DB.prepare(
      "INSERT INTO password_resets (id, user_id, token_hash, expires_at, used_at, created_at) VALUES (?, ?, 'h1', ?, ?, ?)",
    )
      .bind("r1", userId, now - 1000, now - 1000, now - 2000)
      .run();
    await app.env.DB.prepare("INSERT INTO auth_rate_limits (key, count, window_start) VALUES ('k-old', 5, ?)")
      .bind(now - 2 * 60 * 60 * 1000)
      .run();
    await app.env.DB.prepare("INSERT INTO auth_rate_limits (key, count, window_start) VALUES ('k-new', 1, ?)")
      .bind(now)
      .run();

    await runCron(app, "30 3 * * *");

    expect(app.d1.query("SELECT id FROM password_resets WHERE id = 'r1'")).toHaveLength(0);
    expect(app.d1.query("SELECT key FROM auth_rate_limits WHERE key = 'k-old'")).toHaveLength(0);
    expect(app.d1.query("SELECT key FROM auth_rate_limits WHERE key = 'k-new'")).toHaveLength(1);
  });

  it("CORS: foreign origins get no ACAO; same-origin is reflected", async () => {
    const app = createApp();
    const evil = await app.fetch("/api/v1/health", { headers: { Origin: "https://evil.example" } });
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    const same = await app.fetch("/api/v1/health", { headers: { Origin: "http://localhost" } });
    expect(same.headers.get("access-control-allow-origin")).toBe("http://localhost");
    const pre = await app.fetch("/api/v1/monitors", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" } });
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("oversized JSON bodies are rejected with 413", async () => {
    const app = createApp();
    const res = await app.fetch(
      "/api/v1/auth/login",
      jsonInit("POST", { email: "a@b.com", password: "x".repeat(8), pad: "y".repeat(101_000) }),
    );
    expect(res.status).toBe(413);
  });

  it("HTTP redirects are re-validated: private targets blocked, public followed", async () => {
    const monitor: any = {
      id: "m1", user_id: "u1", name: "x", type: "http", target: "https://example.com/start",
      timeout_seconds: 5, http_method: "GET", headers_json: "{}", body_text: null,
      expected_status_min: 200, expected_status_max: 399, keyword: null,
    };

    const toPrivate = vi.fn(async () => new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/latest/meta-data" } })) as unknown as typeof fetch;
    const blocked = await checkHttp(monitor, { fetchFn: toPrivate });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("SSRF");

    const seen: string[] = [];
    const toPublic = vi.fn(async (url: any) => {
      seen.push(String(url));
      if (String(url).includes("/start")) return new Response(null, { status: 302, headers: { Location: "/final" } });
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const followed = await checkHttp(monitor, { fetchFn: toPublic });
    expect(followed.ok).toBe(true);
    expect(seen[1]).toBe("https://example.com/final");
  });
});
