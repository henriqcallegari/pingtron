import { describe, expect, it } from "vitest";
import { createApp, createMonitor, jsonInit, readJson, registerUser } from "./helpers/app";
import { base32Encode, hotp, totpAt, verifyTotp } from "../src/totp";
import { queueAndSend } from "../src/alerts";

describe("TOTP primitives (RFC 4226 vectors)", () => {
  const secret = new TextEncoder().encode("12345678901234567890");

  it("hotp matches RFC 4226 test vectors", async () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    for (let counter = 0; counter < expected.length; counter++) {
      expect(await hotp(secret, counter)).toBe(expected[counter]);
    }
    expect(base32Encode(secret)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });

  it("verifyTotp accepts ±1 window and rejects garbage", async () => {
    const b32 = base32Encode(secret);
    const now = Date.now();
    expect(await verifyTotp(b32, await totpAt(b32, now - 30_000), now)).toBe(true);
    expect(await verifyTotp(b32, await totpAt(b32, now), now)).toBe(true);
    expect(await verifyTotp(b32, await totpAt(b32, now + 30_000), now)).toBe(true);
    expect(await verifyTotp(b32, "000000", now)).toBe(false);
    expect(await verifyTotp(b32, "abcdef", now)).toBe(false);
  });
});

describe("2FA login flow", () => {
  it("setup → enable → login requires code; backup code works once", async () => {
    const app = createApp();
    const { auth } = await registerUser(app, "totp@pingtron.test");

    const setup = await readJson(await app.fetch("/api/v1/me/2fa/setup", jsonInit("POST", {}, auth)));
    expect(setup.enabled).toBe(false);
    expect(setup.secret).toBeTruthy();
    expect(setup.otpauth_uri).toContain("otpauth://totp/");
    expect(setup.backup_codes).toHaveLength(8);

    const badEnable = await app.fetch("/api/v1/me/2fa/enable", jsonInit("POST", { code: "000000" }, auth));
    expect(badEnable.status).toBe(401);

    const goodCode = await totpAt(setup.secret, Date.now());
    const enable = await app.fetch("/api/v1/me/2fa/enable", jsonInit("POST", { code: goodCode }, auth));
    expect(enable.status).toBe(200);
    const me = await readJson(await app.fetch("/api/v1/me", { headers: auth }));
    expect(me.two_factor_enabled).toBe(true);

    // Password login now returns an MFA challenge instead of a session.
    const login = await readJson(
      await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "totp@pingtron.test", password: "senha-teste-123" })),
    );
    expect(login.requires_totp).toBe(true);
    expect(login.access_token).toBeUndefined();
    expect(login.mfa_token).toBeTruthy();

    const wrong = await app.fetch(
      "/api/v1/auth/login/totp",
      jsonInit("POST", { mfa_token: login.mfa_token, code: "000000" }),
    );
    expect(wrong.status).toBe(401);

    const right = await readJson(
      await app.fetch("/api/v1/auth/login/totp", jsonInit("POST", { mfa_token: login.mfa_token, code: await totpAt(setup.secret, Date.now()) })),
    );
    expect(right.access_token).toBeTruthy();

    // Backup code: works once, then replay fails.
    const login2 = await readJson(
      await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "totp@pingtron.test", password: "senha-teste-123" })),
    );
    const backup = setup.backup_codes[0] as string;
    const withBackup = await app.fetch("/api/v1/auth/login/totp", jsonInit("POST", { mfa_token: login2.mfa_token, code: backup }));
    expect(withBackup.status).toBe(200);

    const login3 = await readJson(
      await app.fetch("/api/v1/auth/login", jsonInit("POST", { email: "totp@pingtron.test", password: "senha-teste-123" })),
    );
    const replay = await app.fetch("/api/v1/auth/login/totp", jsonInit("POST", { mfa_token: login3.mfa_token, code: backup }));
    expect(replay.status).toBe(401);
  });
});

describe("PagerDuty channel", () => {
  it("enqueues trigger/resolve to Events API v2 with dedup key", async () => {
    const app = createApp();
    const { auth } = await registerUser(app, "pd@pingtron.test");
    const monitor = await createMonitor(app, auth, {
      name: "Serviço PD",
      type: "http",
      target: "https://example.com",
      alert_enabled: true,
      pagerduty_routing_key: "routing-key-123",
    });
    const row = app.d1.queryOne<any>("SELECT * FROM monitors WHERE id = ?", monitor.id)!;
    expect(row.pagerduty_routing_key).toBe("routing-key-123");

    const calls: Array<{ url: string; body: any }> = [];
    const fetchFn = (async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 202 });
    }) as unknown as typeof fetch;

    const now = Date.now();
    expect(await queueAndSend(app.env, row, "down", now, undefined, { fetchFn })).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://events.pagerduty.com/v2/enqueue");
    expect(calls[0].body.routing_key).toBe("routing-key-123");
    expect(calls[0].body.event_action).toBe("trigger");
    expect(calls[0].body.dedup_key).toBe(`pingtron-${monitor.id}`);
    expect(calls[0].body.payload.severity).toBe("critical");
    expect(calls[0].body.payload.summary).toContain("Serviço PD");

    await queueAndSend(app.env, row, "recovered", now + 60_000, 300, { fetchFn });
    expect(calls[1].body.event_action).toBe("resolve");
    expect(calls[1].body.dedup_key).toBe(`pingtron-${monitor.id}`);

    await queueAndSend(app.env, row, "slow", now + 120_000, undefined, { fetchFn });
    expect(calls[2].body.payload.severity).toBe("warning");
  });
});
